#!/usr/bin/env bash
# Builds the pinned GEOS release from source into a prefix, so
# `GEOS_PREFIX=<prefix> cargo test -p open-pdf-geos` runs the page-geometry
# tests against the same library version the areas were worked out with. A
# distribution package is often older (Ubuntu 22.04 has 3.10) and is not what
# the stored numbers were checked against.
#
# Usage: provide-geos.sh PREFIX
# Does nothing when PREFIX already holds this version (a restored CI cache).
set -euo pipefail

prefix="${1:?usage: provide-geos.sh PREFIX}"
version=3.14.1
sha256=3c20919cda9a505db07b5216baa980bacdaa0702da715b43f176fb07eff7e716

case "$(uname -s)" in
  Linux) library="libgeos_c.so" ;;
  Darwin) library="libgeos_c.dylib" ;;
  *) echo "provide-geos.sh: no build recipe for $(uname -s)" >&2; exit 1 ;;
esac

mkdir -p "$prefix"
prefix="$(cd "$prefix" && pwd)"
stamp="$prefix/geos-version.txt"
if [[ -f "$prefix/lib/$library" && "$(cat "$stamp" 2>/dev/null || true)" == "$version" ]]; then
  echo "GEOS $version is already in $prefix"
  exit 0
fi

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/geos-build.XXXXXX")"
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 3 -o "$work/geos.tar.bz2" "https://download.osgeo.org/geos/geos-$version.tar.bz2"
if command -v sha256sum >/dev/null; then
  echo "$sha256  $work/geos.tar.bz2" | sha256sum -c -
else
  echo "$sha256  $work/geos.tar.bz2" | shasum -a 256 -c -
fi
tar -xjf "$work/geos.tar.bz2" -C "$work"

cmake -S "$work/geos-$version" -B "$work/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="$prefix" \
  -DCMAKE_INSTALL_LIBDIR=lib \
  -DBUILD_SHARED_LIBS=ON \
  -DBUILD_TESTING=OFF \
  -DBUILD_DOCUMENTATION=OFF \
  -DBUILD_GEOSOP=OFF
jobs="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"
cmake --build "$work/build" --parallel "$jobs"
cmake --install "$work/build"

test -f "$prefix/lib/$library"
echo "$version" > "$stamp"
echo "GEOS $version installed in $prefix"
