#!/usr/bin/env bash
# Writes the small one-page PDF the start checks open: a US Letter page with
# a stroked frame and a filled rectangle, built here byte by byte (with a
# correct cross-reference table) so the checks need no PDF tool.
#
#   source startup-smoke-pdf.sh; write_startup_smoke_pdf <file.pdf>
#   bash startup-smoke-pdf.sh <file.pdf>
#
# The start checks (linux-appimage-smoke.sh, linux-deb-smoke.sh,
# macos-startup-smoke.sh) open it when STARTUP_SMOKE_OPEN_PDF=1 and wait up
# to STARTUP_SMOKE_PAGE_SECONDS (90) for the app to record that it drew the
# page (startup_smoke_page_shown).
#
# windows-startup-smoke.ps1 writes the same bytes; startup-smoke-pdf.test.mjs
# checks that both give the same file and that PDF.js reads its one page.

write_startup_smoke_pdf() {
  local out=${1:?"usage: write_startup_smoke_pdf <file.pdf>"}
  local LC_ALL=C
  local content='0 0 0 RG 4 w 72 72 468 648 re S 0.2 0.4 0.8 rg 144 288 324 216 re f'
  local objects=(
    '<< /Type /Catalog /Pages 2 0 R >>'
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>'
    "<< /Length ${#content} >>
stream
$content
endstream"
  )
  local pdf=$'%PDF-1.4\n'
  local offsets=() i
  for i in "${!objects[@]}"; do
    offsets+=("${#pdf}")
    pdf+="$((i + 1)) 0 obj
${objects[$i]}
endobj
"
  done
  local xref=${#pdf}
  # Each cross-reference entry is 20 bytes: it ends in a space and a line feed.
  local entry
  pdf+="xref
0 $(( ${#objects[@]} + 1 ))
"
  printf -v entry '%010d %05d f \n' 0 65535
  pdf+=$entry
  for i in "${offsets[@]}"; do
    printf -v entry '%010d %05d n \n' "$i" 0
    pdf+=$entry
  done
  pdf+="trailer
<< /Size $(( ${#objects[@]} + 1 )) /Root 1 0 R >>
startxref
$xref
%%EOF
"
  printf '%s' "$pdf" > "$out"
}

# startup_smoke_page_shown <diagnostics lines on stdin>: true when the app
# recorded that it drew a document's page (js/core/first-page-diagnostic.js).
startup_smoke_page_shown() {
  grep '"phase":"document-page-shown"' | grep -Eq '"detail":"(raster|vector)"'
}

# startup_smoke_open_pdf <log> <data dir> <survival seconds> <command...>:
# writes the PDF into <data dir>, starts <command...> <pdf> with
# OPDS_DATA_DIR=<data dir>, waits up to STARTUP_SMOKE_PAGE_SECONDS for the
# page to be drawn, then for <survival seconds> more in which the program
# must stay alive, and stops it. Output goes to <log>. Fails, saying why,
# when the program exits first or the page is not drawn in time.
startup_smoke_open_pdf() {
  local log=$1 data=$2 survival=$3
  shift 3
  local page_seconds=${STARTUP_SMOKE_PAGE_SECONDS:-90}
  mkdir -p "$data"
  local pdf="$data/startup-smoke.pdf"
  write_startup_smoke_pdf "$pdf"
  OPDS_DATA_DIR="$data" timeout --kill-after=5s "$((page_seconds + survival + 30))s" "$@" "$pdf" >"$log" 2>&1 &
  local pid=$! shown=no second status
  for ((second = 0; second < page_seconds; second += 1)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      status=0; wait "$pid" || status=$?
      echo "The program exited while opening the PDF, after ${second}s (status $status)" >&2
      return 1
    fi
    if find "$data" -name startup-diagnostics.jsonl -type f -exec cat {} + 2>/dev/null | startup_smoke_page_shown; then
      shown=yes
      break
    fi
    sleep 1
  done
  if [[ $shown != yes ]]; then
    kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
    echo "The page of the opened PDF was not drawn within ${page_seconds}s" >&2
    find "$data" -name startup-diagnostics.jsonl -type f -exec tail -n 20 {} + >&2 2>/dev/null || true
    return 1
  fi
  if find "$data" -name startup-diagnostics.jsonl -type f -exec cat {} + 2>/dev/null | grep -q '"phase":"geometry-engine-missing"'; then
    kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
    echo "The program did not load GEOS from its geos folder" >&2
    return 1
  fi
  echo "The opened PDF's page was drawn after about ${second}s"
  for ((second = 0; second < survival; second += 1)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      status=0; wait "$pid" || status=$?
      echo "The program exited ${second}s after it drew the page (status $status)" >&2
      return 1
    fi
    sleep 1
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  return 0
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  write_startup_smoke_pdf "$@"
fi
