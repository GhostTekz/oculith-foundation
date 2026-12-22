#!/usr/bin/env bash
set -euo pipefail

# STARTUP_SMOKE_OPEN_PDF=1: start it with a small generated PDF and wait for
# its page to be drawn (startup-smoke-pdf.sh must be beside this script).
appimage=${1:?"usage: linux-appimage-smoke.sh <appimage> [survival-seconds]"}
survival_seconds=${2:-10}

if [[ ! -f "$appimage" ]]; then
  echo "AppImage not found: $appimage" >&2
  exit 1
fi

appimage=$(cd -- "$(dirname -- "$appimage")" && pwd)/$(basename -- "$appimage")
if [[ ! -x "$appimage" ]]; then
  chmod +x "$appimage"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if ! (cd "$tmp" && "$appimage" --appimage-extract >extract.log 2>&1); then
  echo "AppImage extraction failed" >&2
  cat "$tmp/extract.log" >&2
  exit 1
fi

if ! find "$tmp/squashfs-root" -type f -name libpdfium.so -print -quit | grep -q .; then
  echo "libpdfium.so is missing from the AppImage" >&2
  exit 1
fi

# Display-stack libraries must come from the host. Bundled copies abort WebKit
# with "Could not create default EGL display: EGL_BAD_PARAMETER" on newer Mesa
# (issue #362). Keep in sync with LINUXDEPLOY_EXCLUDED_LIBRARIES in the workflows.
display_stack_libs=(libwayland-client.so libwayland-cursor.so libwayland-egl.so libwayland-server.so libxkbcommon.so libxcb-randr.so libxcb-render.so libxcb-shm.so libXau.so libXdmcp.so)
bundled_display_libs=()
for lib in "${display_stack_libs[@]}"; do
  while IFS= read -r hit; do
    bundled_display_libs+=("${hit#"$tmp/squashfs-root/"}")
  done < <(find "$tmp/squashfs-root" \( -type f -o -type l \) -name "${lib}*")
done
if (( ${#bundled_display_libs[@]} > 0 )); then
  echo "display-stack libraries are bundled in the AppImage (issue #362):" >&2
  printf '  %s\n' "${bundled_display_libs[@]}" >&2
  exit 1
fi

# A packed ELF can survive extraction but crash the dynamic loader before any
# application log is written. Check the bundled files before the timed launch.
python3 "$(dirname -- "${BASH_SOURCE[0]}")/check-appimage-elf.py" "$tmp/squashfs-root"

launcher=("$appimage")
# SMOKE_NO_DISPLAY_WRAPPERS=1 slaat xvfb-run/dbus-run-session over. De
# zelftest (linux-appimage-smoke.test.sh) gebruikt dit: zijn fake-AppImage
# heeft geen X nodig, en Xvfb-opstart kan langer duren dan het 1s-venster —
# dan wordt de fake gekilld vóór hij zijn foutregel print en keurt de smoke
# een GVFS-faal onterecht goed.
if [[ "${SMOKE_NO_DISPLAY_WRAPPERS:-0}" != "1" ]]; then
  if command -v xvfb-run >/dev/null 2>&1; then
    launcher=(xvfb-run -a "$appimage")
  fi
  if command -v dbus-run-session >/dev/null 2>&1; then
    launcher=(dbus-run-session -- "${launcher[@]}")
  fi
fi

opened=""
if [[ "${STARTUP_SMOKE_OPEN_PDF:-0}" == "1" ]]; then
  # Start it with a small generated PDF and wait until its page is drawn
  # (startup-smoke-pdf.sh, beside this script).
  # shellcheck source=startup-smoke-pdf.sh
  source "$(dirname -- "${BASH_SOURCE[0]}")/startup-smoke-pdf.sh"
  if ! startup_smoke_open_pdf "$tmp/startup.log" "$tmp/data" "$survival_seconds" \
      env APPIMAGE_EXTRACT_AND_RUN=1 "${launcher[@]}"; then
    cat "$tmp/startup.log" >&2
    exit 1
  fi
  opened=", opened PDF drawn"
else
  set +e
  APPIMAGE_EXTRACT_AND_RUN=1 timeout --kill-after=5s "${survival_seconds}s" \
    "${launcher[@]}" >"$tmp/startup.log" 2>&1
  status=$?
  set -e

  if [[ $status -ne 124 ]]; then
    echo "AppImage exited before the ${survival_seconds}s survival window (status $status)" >&2
    cat "$tmp/startup.log" >&2
    exit 1
  fi
fi

if grep -Eiq \
  'panicked at|Could not create default EGL display|PDFium initialisation failed|undefined symbol: g_task_set_static_name|Failed to load module: .*libgvfsdbus\.so' \
  "$tmp/startup.log"; then
  echo "forbidden startup diagnostic detected" >&2
  cat "$tmp/startup.log" >&2
  exit 1
fi

echo "AppImage startup smoke passed${opened}"
