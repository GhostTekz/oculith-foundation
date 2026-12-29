#!/usr/bin/env bash
# Runs an app build, again when only its bundling failed on a download.
#
#   scripts/retry-bundle.sh npm run tauri build -- --bundles appimage
#
# Tauri fetches bundling tools while it bundles and does not retry: one 503
# threw away a finished build. A second run reuses what was compiled. Any
# other failure (a compile error, a missing file) ends at once with its own
# exit code.
set -uo pipefail
attempts=3
log=$(mktemp)
trap 'rm -f "$log"' EXIT
for ((attempt = 1; ; attempt++)); do
  "$@" 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}
  if [ "$status" -eq 0 ]; then exit 0; fi
  if [ "$attempt" -ge "$attempts" ]; then exit "$status"; fi
  # "failed to bundle project" with the reason on the same line.
  if ! grep -qiE 'failed to bundle project.*(http status: (408|429|5[0-9][0-9])|dns error|failed to lookup address|connection (reset|refused|closed)|timed out|error sending request)' "$log"; then exit "$status"; fi
  echo "::warning::Bundling failed on a download (attempt $attempt of $attempts); trying again."
  sleep $((attempt * ${RETRY_BUNDLE_WAIT:-20}))
done
