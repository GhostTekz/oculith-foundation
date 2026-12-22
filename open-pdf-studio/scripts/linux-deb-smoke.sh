#!/usr/bin/env bash
set -euo pipefail

# STARTUP_SMOKE_OPEN_PDF=1: start it with a small generated PDF and wait for
# its page to be drawn (startup-smoke-pdf.sh must be beside this script).
package=${1:?"usage: linux-deb-smoke.sh <package.deb> [survival-seconds]"}
survival_seconds=${2:-10}

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  dbus-x11 libegl1 libgles2 xauth xvfb
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$package"

binary=/usr/bin/ocudraw-community
test -x "$binary"
test -x /usr/bin/ocudraw-community-pdfium-worker

linked=$(ldd "$binary")
if grep -q 'not found' <<<"$linked"; then
  printf '%s\n' "$linked" >&2
  exit 1
fi

opened=""
if [[ "${STARTUP_SMOKE_OPEN_PDF:-0}" == "1" ]]; then
  # Start it with a small generated PDF and wait until its page is drawn
  # (startup-smoke-pdf.sh, beside this script).
  # shellcheck source=startup-smoke-pdf.sh
  source "$(dirname -- "${BASH_SOURCE[0]}")/startup-smoke-pdf.sh"
  if ! startup_smoke_open_pdf /tmp/foundation-startup.log /tmp/foundation-smoke-data "$survival_seconds" \
      dbus-run-session -- xvfb-run -a "$binary"; then
    cat /tmp/foundation-startup.log >&2
    exit 1
  fi
  opened=", opened PDF drawn"
else
  set +e
  timeout --kill-after=5s "${survival_seconds}s" \
    dbus-run-session -- xvfb-run -a "$binary" >/tmp/foundation-startup.log 2>&1
  status=$?
  set -e

  if [[ $status -ne 124 ]]; then
    echo "Installed Foundation exited before the ${survival_seconds}s survival window (status $status)" >&2
    cat /tmp/foundation-startup.log >&2
    exit 1
  fi
fi

if grep -Eiq 'panicked at|PDFium initialisation failed|Could not create default EGL display' /tmp/foundation-startup.log; then
  cat /tmp/foundation-startup.log >&2
  exit 1
fi

echo "Installed Foundation DEB startup smoke passed${opened}"
