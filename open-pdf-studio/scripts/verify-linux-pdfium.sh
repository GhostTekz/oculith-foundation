#!/usr/bin/env bash
set -euo pipefail

# bblanchon/pdfium-binaries release chromium/8218, asset pdfium-linux-x64.tgz.
# Source: https://github.com/bblanchon/pdfium-binaries/releases/tag/chromium%2F8218
# SHA-256 computed from the asset downloaded on 2026-12-31.
expected=56a043d7a70a28d990a6dad6a72c84f7587d41c5ed763c830da58e06e3fcbc3b
archive=${1:?Usage: verify-linux-pdfium.sh ARCHIVE}

printf '%s  %s\n' "$expected" "$archive" | sha256sum --check --status - || {
  echo "Linux PDFium checksum mismatch: $archive" >&2
  exit 1
}
