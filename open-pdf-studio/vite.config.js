import { defineConfig } from 'vite';
import solidPlugin from 'vite-plugin-solid';
import { pdfjsAssets } from './scripts/pdfjs-assets.mjs';
import { preloadMain } from './scripts/preload-main.mjs';
import { BUILD_TARGET, webviewFloor } from './scripts/webview-floor.mjs';
import { buildVersion } from './js/core/shown-version.js';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));
const edition = 'community';
// The installed Android title is also used by the WebView, including
// the splash shown before the first module is ready after an upgrade.
const mobileName = process.env.OCUDRAW_MOBILE === '1'
  ? JSON.parse(readFileSync('./src-tauri/tauri.android.conf.json', 'utf-8')).productName
  : null;

export default defineConfig({
  cacheDir: process.env.OCUDRAW_VITE_CACHE_DIR || undefined,
  // webviewFloor: the build fails when the bundle uses a feature newer than
  // the oldest Android System WebView the app starts on and nothing defines it.
  plugins: [solidPlugin(), pdfjsAssets(), preloadMain(), webviewFloor(), mobileName && {
    name: 'mobile-launch-title',
    transformIndexHtml(html) {
      return html.replace('<title>Oculith Draw</title>', `<title>${mobileName}</title>`)
        .replace('class="ls-eyebrow">Oculith Draw<', 'class="ls-eyebrow">Oculith<');
    },
  }],
  resolve: {
    alias: [
      // Add-ons load through the public plug-in host at startup.
      // PDF.js 6's modern build calls Map.prototype.getOrInsertComputed and
      // other recent APIs without fallbacks; the WebViews on older macOS and
      // Linux lack them. The legacy build ships the polyfills.
      { find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' },
    ],
  },
  define: {
    // The version the app shows: the release's when this build is one
    // (the release sets OCUDRAW_RELEASE_VERSION), else package.json's.
    '__APP_VERSION__': JSON.stringify(buildVersion(pkg.version, process.env.OCUDRAW_RELEASE_VERSION)),
    '__OCUDRAW_EDITION__': JSON.stringify(edition),
    'import.meta.env.OCUDRAW_MOBILE_NAME': JSON.stringify(mobileName),
  },
  server: {
    port: 3041,
    strictPort: true,
    // `::` accepts IPv4 and IPv6. The debug app loads http://localhost:3041,
    // and this host resolves ::1 before 127.0.0.1. A preview started with
    // --host 0.0.0.0 --port 3042 still overrides this.
    host: '::',
    fs: {
      // Sta /@fs/-requests binnen de hele repo toe (dev-project + workspace-
      // crates). Zonder dit weigert Vite o.a. de PDF.js-worker-URL met 403 in
      // een verse webview — het document laadt dan nooit (zie js/pdf/loader.js).
      allow: ['..'],
    },
    watch: {
      ignored: ['**/src-tauri/**'],
    },
    // Share the HTTP port. A fixed 3041 socket stays open when the preview
    // is started on 3042, and a normal GET there returns 426. localhost then
    // reaches that socket instead of the debug app.
    hmr: {
      protocol: 'ws',
      host: 'localhost',
    },
  },
  optimizeDeps: {
    // Alleen in de PDFium-worker van de webversie geïmporteerd (pdf/pdfium-web/):
    // vooraf bundelen, anders ontdekt de dev-server hem pas bij de eerste
    // render en herlaadt hij de pagina midden in het openen.
    include: ['@embedpdf/pdfium'],
  },
  build: {
    outDir: 'dist',
    // Written out (it is the bundler's default today) so that a bundler
    // update cannot raise it above the oldest WebView the app starts on.
    target: [...BUILD_TARGET],
    // OCULITH_SOURCEMAP=hidden (release-test builds): source maps beside the
    // bundle, unreferenced, to read profiles of the minified code.
    sourcemap: process.env.OCULITH_SOURCEMAP === 'hidden' ? 'hidden' : false,
    emptyOutDir: true,
    chunkSizeWarningLimit: 6000,
    // The PDF.js worker shim (js/pdf/pdfjs-worker-shim.js) reads the worker
    // to load from its own URL's query; a data: URL has none, so it stays a
    // file however small it is. The standard functions it loads first
    // (js/core/standard-additions.js) stay a file too: the worker imports
    // them by URL, and the page's content policy has no data: scripts.
    assetsInlineLimit: (filePath) => (/(?:pdfjs-worker-shim|standard-additions)\.js$/.test(filePath) ? false : undefined),
    rollupOptions: {
      output: {
        // Force .js extensions on entry chunks and dynamic-import chunks
        // so the web host serves them with the correct MIME type
        // (some hosts return application/octet-stream for .mjs).
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        // Same treatment for assets, but ONLY for .mjs files (don't touch
        // CSS, images, fonts, etc). PDF.js's worker is loaded via
        //   new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url)
        // which Vite handles as an asset import — without this, the
        // worker is emitted as `pdf.worker-HASH.mjs` and the web build
        // can't fetch it.
        assetFileNames: (assetInfo) => {
          const name = assetInfo.name || '';
          if (name.endsWith('.mjs')) {
            return 'assets/[name]-[hash].js';
          }
          return 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
});
