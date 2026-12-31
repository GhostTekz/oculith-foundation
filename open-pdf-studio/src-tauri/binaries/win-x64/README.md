# PDFium prebuilt binaries — Windows x64

## Provenance

- **Source:** https://github.com/bblanchon/pdfium-binaries
- **Release:** `chromium/8218`
- **Download URL:** https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F8218/pdfium-win-x64.tgz
- **Date pulled:** 2026-12-31

## Files

- `pdfium.dll` — PDFium DLL, dynamically linked at runtime by `pdfium-render`.
- `LICENSE` — BSD-3-Clause license from Google's PDFium project.

## SHA-256

```
11d98455fb929224ae006ee7ff4166acd8e251a76bd258938e8baf8a4458d710  pdfium.dll
```

## Hoe te updaten

1. Vind een recentere release op https://github.com/bblanchon/pdfium-binaries/releases
2. Download `pdfium-win-x64.tgz` en pak `bin/pdfium.dll` + `LICENSE` uit
3. Vervang de bestanden in deze directory
4. Update versie + datum + SHA-256 in deze README
5. Test met `cargo run --bin open-pdf-studio` dat de app nog start

## License

PDFium zelf is BSD-3-Clause (zie `LICENSE`). Oculith Draw is gebaseerd op
Open PDF Studio en draagt de LGPL-3.0-or-later licentie; behoud de PDFium-
attributie en de oorspronkelijke OpenAEC-attributie in distributies.

## Dev workflow

Voor `cargo run` / `npm run tauri:dev` moet `pdfium.dll` in
`open-pdf-studio/src-tauri/target/debug/` of `target/release/`
staan. De build-flow doet dat niet automatisch (Tauri's
`bundle.resources` werkt alleen tijdens `cargo tauri build`).

Eenvoudige workaround: kopieer de DLL handmatig na een fresh checkout:

```bash
cp open-pdf-studio/src-tauri/binaries/win-x64/pdfium.dll \
   open-pdf-studio/src-tauri/target/debug/
```

Een `build.rs` die dit automatisch doet kan in een latere refactor toegevoegd worden.
