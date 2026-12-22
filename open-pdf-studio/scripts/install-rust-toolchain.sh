#!/usr/bin/env bash
# Installs a Rust toolchain with rustup for a CI job, retrying a failed
# download with backoff.
#
#   bash open-pdf-studio/scripts/install-rust-toolchain.sh [toolchain] [rustup flags...]
#   e.g. install-rust-toolchain.sh stable --target aarch64-linux-android
#
# The CI jobs used dtolnay/rust-toolchain, whose retry only covers
# "checksum failed" errors. A Windows build failed on the channel download
# itself (a DNS error on channel-rust-stable.toml.sha256) and the job ended
# there. This script retries any download or network failure, up to six
# attempts with 15, 30, 60, 120 and 240 s between them (at most 7 min 45 s
# of waiting), and fails at once on any other error, so a real fault (a bad
# toolchain name, a full disk) is not hidden or delayed.
#
# Besides the install it does what the CI jobs relied on from the action:
# installs rustup when the runner has none, makes the toolchain the default,
# sets CARGO_INCREMENTAL=0 and CARGO_TERM_COLOR=always for later steps and
# prints rustc's version.
#
# RUST_INSTALL_DELAYS (space separated seconds) overrides the waits; the
# unit test uses it. Its length + 1 is the number of attempts.
set -uo pipefail

toolchain="${1:-stable}"
if [[ $# -gt 0 ]]; then shift; fi
delays=(${RUST_INSTALL_DELAYS:-15 30 60 120 240})
attempts=$(( ${#delays[@]} + 1 ))
log="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/rust-install.XXXXXX")"
trap 'rm -f "$log"' EXIT

# A failure worth retrying: rustup's and curl's download and network errors.
download_failure() {
  grep -Eiq 'could not download|error downloading|failed to download|download failed|checksum failed|error sending request|dns error|could not resolve|timed out|timeout|connection (reset|refused|closed|aborted)|tls handshake|ssl|network|temporary failure|service unavailable|bad gateway|gateway time' "$log"
}

# run_retried <what> <command...>: runs the command, retrying download failures.
run_retried() {
  local what="$1"; shift
  local attempt
  for (( attempt = 1; attempt <= attempts; attempt++ )); do
    # A pipe, not process substitution: macOS runners may have bash 3.2.
    if "$@" 2>&1 | tee "$log"; then
      return 0
    fi
    if ! download_failure; then
      echo "::error::$what failed (not a download failure, not retried)" >&2
      return 1
    fi
    if (( attempt == attempts )); then
      echo "::error::$what failed on a download after $attempts attempts" >&2
      return 1
    fi
    local pause="${delays[$((attempt - 1))]}"
    echo "$what: download failed (attempt $attempt of $attempts); retrying in ${pause} s" >&2
    sleep "$pause"
  done
}

env_out() { if [[ -n "${GITHUB_ENV:-}" ]]; then echo "$1" >> "$GITHUB_ENV"; fi; }
path_out() { if [[ -n "${GITHUB_PATH:-}" ]]; then echo "$1" >> "$GITHUB_PATH"; fi; }

windows=no
case "${RUNNER_OS:-$(uname -s)}" in Windows|MINGW*|MSYS*|CYGWIN*) windows=yes ;; esac

if [[ $windows == yes && -z "${CARGO_HOME:-}" && -n "${USERPROFILE:-}" ]]; then
  export CARGO_HOME="$USERPROFILE\\.cargo"
  env_out "CARGO_HOME=$CARGO_HOME"
fi

if ! command -v rustup >/dev/null 2>&1; then
  if [[ $windows == yes ]]; then
    arch=x86_64
    case "${PROCESSOR_ARCHITECTURE:-}${RUNNER_ARCH:-}" in *ARM64*) arch=aarch64 ;; esac
    init="${RUNNER_TEMP:-.}/rustup-init.exe"
    run_retried 'rustup download' curl --proto '=https' --tlsv1.2 --retry 10 --retry-connrefused \
      --location --silent --show-error --fail "https://win.rustup.rs/$arch" --output "$init" || exit 1
    run_retried 'rustup setup' "$init" --default-toolchain none --no-modify-path -y || exit 1
    path_out "${CARGO_HOME:-$USERPROFILE\\.cargo}\\bin"
    export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
  else
    init="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/rustup-init.XXXXXX")"
    run_retried 'rustup download' curl --proto '=https' --tlsv1.2 --retry 10 --retry-connrefused \
      --location --silent --show-error --fail https://sh.rustup.rs --output "$init" || exit 1
    run_retried 'rustup setup' sh "$init" --default-toolchain none -y || exit 1
    rm -f "$init"
    path_out "${CARGO_HOME:-$HOME/.cargo}/bin"
    export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
  fi
fi

# rustup issue 3891: a rename across volumes fails on some runners.
export RUSTUP_PERMIT_COPY_RENAME=1
run_retried "rustup toolchain install $toolchain" \
  rustup toolchain install "$toolchain" "$@" --profile minimal --no-self-update || exit 1
rustup default "$toolchain" || exit 1

[[ -n "${CARGO_INCREMENTAL:-}" ]] || env_out CARGO_INCREMENTAL=0
[[ -n "${CARGO_TERM_COLOR:-}" ]] || env_out CARGO_TERM_COLOR=always
rustc "+$toolchain" --version --verbose
