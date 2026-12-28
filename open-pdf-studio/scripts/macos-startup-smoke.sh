#!/usr/bin/env bash
set -euo pipefail

app_path="${1:?usage: macos-startup-smoke.sh /path/to/App.app}"
test -d "$app_path"

# STARTUP_SMOKE_OPEN_PDF=1: start the app with a small generated PDF and wait
# up to STARTUP_SMOKE_PAGE_SECONDS (90) for its page to be drawn
# (startup-smoke-pdf.sh, beside this script).
pdf_dir=""
pdf=""
if [[ "${STARTUP_SMOKE_OPEN_PDF:-0}" == "1" ]]; then
  # shellcheck source=startup-smoke-pdf.sh
  source "$(dirname -- "${BASH_SOURCE[0]}")/startup-smoke-pdf.sh"
  pdf_dir="$(mktemp -d)"
  pdf="$pdf_dir/startup-smoke.pdf"
  write_startup_smoke_pdf "$pdf"
fi

existing_diagnostics="$(find "$HOME/Library/Logs" "$HOME/Library/Application Support" -name startup-diagnostics.jsonl -type f -print -quit 2>/dev/null || true)"
baseline_lines=0
if [[ -n "$existing_diagnostics" ]]; then
  baseline_lines="$(wc -l < "$existing_diagnostics")"
fi

crash_baseline="$(mktemp)"
touch "$crash_baseline"
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  rm -f "$crash_baseline"
  if [[ -n "$pdf_dir" ]]; then rm -rf "$pdf_dir"; fi
}
trap cleanup EXIT

find_new_crash_report() {
  local reports="$HOME/Library/Logs/DiagnosticReports"
  if [[ ! -d "$reports" ]]; then return 0; fi
  find "$reports" -type f -newer "$crash_baseline" \
    \( -name 'Oculith Draw*.ips' -o -name 'Oculith Draw*.crash' \
       -o -name 'open-pdf-studio*.ips' -o -name 'open-pdf-studio*.crash' \) \
    -print -quit 2>/dev/null || true
}

assert_process_healthy() {
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "App process exited during startup smoke"
    local report
    report="$(find_new_crash_report)"
    if [[ -n "$report" ]]; then echo "Crash report: $report"; fi
    return 1
  fi
  local report
  report="$(find_new_crash_report)"
  if [[ -n "$report" ]]; then
    echo "New crash report detected: $report"
    return 1
  fi
}

if [[ -n "$pdf" ]]; then
  open "$app_path" --args "$pdf"
else
  open "$app_path"
fi
for _ in {1..30}; do
  pid="$(pgrep -f "$app_path/Contents/MacOS/" | head -n 1 || true)"
  if [[ -n "$pid" ]]; then break; fi
  sleep 1
done
if [[ -z "$pid" ]]; then
  echo "App process did not start"
  exit 1
fi

# A live process is insufficient: verify that WindowServer reports a sizeable,
# on-screen layer-zero window for this exact process. That needs a user
# session that owns the console, is unlocked and has a display; a runner on a
# headless or locked Mac has none, and no window is ever on screen there. The
# check exits 2 in that case and says why. With MACOS_SMOKE_ALLOW_NO_GUI=1
# (CI on a self-hosted Mac) the window check is then skipped with a warning
# and the readiness and survival checks below still run; otherwise it fails.
window_status=0
window_result="visible window"
swift - "$pid" <<'SWIFT' || window_status=$?
import CoreGraphics
import Foundation

let expectedPid = Int(CommandLine.arguments[1])!

var displayCount: UInt32 = 0
CGGetActiveDisplayList(0, nil, &displayCount)
let session = CGSessionCopyCurrentDictionary() as? [String: Any]
let onConsole = (session?["kCGSSessionOnConsoleKey"] as? Bool) ?? false
let locked = (session?["CGSSessionScreenIsLocked"] as? Bool) ?? false
var noGui: String? = nil
if session == nil {
  noGui = "no window server session for this user (the runner does not run in a GUI user session)"
} else if !onConsole {
  noGui = "the user session does not own the console"
} else if locked {
  noGui = "the screen is locked"
} else if displayCount == 0 {
  noGui = "no active display"
}
if let reason = noGui {
  print("No usable GUI session: \(reason)")
  exit(2)
}
for _ in 0..<30 {
  let windows = CGWindowListCopyWindowInfo(
    [.optionOnScreenOnly, .excludeDesktopElements],
    kCGNullWindowID
  ) as? [[String: Any]] ?? []
  let visible = windows.contains { window in
    let ownerPid = (window[kCGWindowOwnerPID as String] as? NSNumber)?.intValue
    let layer = (window[kCGWindowLayer as String] as? NSNumber)?.intValue
    guard ownerPid == expectedPid, layer == 0,
          let bounds = window[kCGWindowBounds as String] as? [String: Any],
          let width = (bounds["Width"] as? NSNumber)?.doubleValue,
          let height = (bounds["Height"] as? NSNumber)?.doubleValue else { return false }
    return width >= 400 && height >= 300
  }
  if visible { exit(0) }
  Thread.sleep(forTimeInterval: 1)
}
let own = (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? [])
  .filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.intValue == expectedPid }
fputs("No visible application window found (\(own.count) windows owned by the process, \(displayCount) displays)\n", stderr)
exit(1)
SWIFT
if [[ "$window_status" == 2 && "${MACOS_SMOKE_ALLOW_NO_GUI:-}" == 1 ]]; then
  echo "::warning::macOS startup smoke: visible-window check skipped, this runner has no usable GUI session"
  window_result="no window check (no GUI session)"
elif [[ "$window_status" != 0 ]]; then
  exit "$window_status"
fi

diagnostics=""
ready=false
for _ in {1..30}; do
  assert_process_healthy
  diagnostics="$(find "$HOME/Library/Logs" "$HOME/Library/Application Support" -name startup-diagnostics.jsonl -type f -print -quit 2>/dev/null || true)"
  first_new_line=1
  if [[ "$diagnostics" == "$existing_diagnostics" ]]; then
    first_new_line=$((baseline_lines + 1))
  fi
  if [[ -n "$diagnostics" ]] && tail -n "+$first_new_line" "$diagnostics" | grep -q '"phase":"frontend-ready"'; then
    ready=true
    break
  fi
  sleep 1
done

if [[ "$ready" != true ]]; then
  echo "Frontend readiness marker was not written"
  if [[ -n "$diagnostics" ]]; then tail -n 20 "$diagnostics"; fi
  exit 1
fi

# The app carries GEOS in its geos folder; an app that could not load it falls
# back quietly, so say so here.
if tail -n "+$first_new_line" "$diagnostics" | grep -q '"phase":"geometry-engine-missing"'; then
  echo "The app did not load GEOS from its geos folder"
  exit 1
fi

opened=""
if [[ -n "$pdf" && "$window_status" == 2 && "${MACOS_SMOKE_ALLOW_NO_GUI:-}" == 1 ]]; then
  # Without a window server the web view draws nothing, so no page can be
  # shown: the same limit as the visible-window check above, said the same way.
  echo "::warning::macOS startup smoke: opened-PDF page check skipped, this runner has no usable GUI session"
  opened=", opened PDF not checked (no GUI session)"
elif [[ -n "$pdf" ]]; then
  shown=false
  for ((second = 0; second < ${STARTUP_SMOKE_PAGE_SECONDS:-90}; second += 1)); do
    assert_process_healthy
    if tail -n "+$first_new_line" "$diagnostics" | startup_smoke_page_shown; then
      shown=true
      break
    fi
    sleep 1
  done
  if [[ "$shown" != true ]]; then
    echo "The page of the opened PDF was not drawn within ${STARTUP_SMOKE_PAGE_SECONDS:-90}s"
    tail -n 20 "$diagnostics"
    exit 1
  fi
  echo "The opened PDF's page was drawn about ${second}s after frontend-ready"
  opened=", opened PDF drawn"
fi

# A frontend-ready marker is only meaningful if the native process remains
# healthy afterwards. Catch immediate post-start crashes before accepting it.
survival_seconds=10
for ((second = 0; second < survival_seconds; second += 1)); do
  assert_process_healthy
  sleep 1
done
assert_process_healthy

echo "macOS startup smoke passed: ${window_result}, frontend-ready${opened}, and ${survival_seconds}s survival"
