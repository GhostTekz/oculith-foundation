# GEOS

The desktop app loads the GEOS C library from this folder when it starts:
`geos_c.dll` and `geos.dll` on Windows, `libgeos_c.1.dylib` and
`libgeos.3.14.1.dylib` on macOS, `libgeos_c.so.1` and `libgeos.so.3.14.1` on
Linux. They are unmodified GEOS 3.14.1, LGPL-2.1-only, built from the source at
<https://github.com/libgeos/geos/releases/tag/3.14.1>. The notice and the
license text are in `notices/third-party/` (`GEOS-NOTICE.txt`, `LGPL-2.1.txt`).

You may replace these files with your own build of GEOS 3.14 or a later 3.x.
Keep the file names and start the app again; About shows the version in use.
Without them the app works with its built-in geometry.

In a source checkout, `node scripts/geos-runtime.mjs` (from `open-pdf-studio/`)
builds the files. They are not in Git.
