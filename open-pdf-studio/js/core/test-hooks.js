// A small, read-mostly hook for the Android acceptance suites (accept/*.mjs,
// driven over the WebView's debugging port): run a command the way a menu
// item does, and read a summary of the open documents. It adds nothing a
// user cannot do from the menus; a release build has no debugging port to
// reach it from.
import { state } from './state.js';

function summary() {
  return {
    active: state.activeDocumentIndex,
    documents: state.documents.map((d) => ({
      name: d.fileName || null,
      page: d.currentPage,
      modified: !!d.modified,
      markups: (d.annotations || []).length,
      photos: (d.annotations || []).reduce((n, a) => n + (Array.isArray(a.capturePhotos) ? a.capturePhotos.length : 0), 0),
      types: [...new Set((d.annotations || []).map((a) => a.type))],
      // How many of each: markup types, photo pins ('photoPin') and the
      // photos per markup id (the photo placement checks).
      counts: (d.annotations || []).reduce((c, a) => {
        const k = a.issue?.look === 'photo' ? 'photoPin' : a.type;
        c[k] = (c[k] || 0) + 1;
        return c;
      }, {}),
      photosOn: Object.fromEntries((d.annotations || []).filter((a) => Array.isArray(a.capturePhotos) && a.capturePhotos.length)
        .map((a) => [a.id, a.capturePhotos.length])),
      selected: (d.selectedAnnotations || []).map((a) => a.id),
    })),
  };
}

export function installTestHooks() {
  if (typeof globalThis === 'undefined' || globalThis.__ocudrawTest) return;
  globalThis.__ocudrawTest = Object.freeze({
    run: (id, ...args) => import('../solid/commands/registry.js').then((m) => m.runCommand(id, ...args)),
    summary,
    // Open ▸ Add folder, as the Open panel does (the system folder picker).
    addPlace: async () => {
      const [{ openFolderDialog }, { addPlace }, { documentName, isContentUri }] = await Promise.all([
        import('./platform.js'), import('../stores/places.js'), import('./document-name.js'),
      ]);
      const folder = await openFolderDialog('Add folder');
      if (folder) addPlace(folder, isContentUri(folder) ? documentName(folder) : undefined);
      return folder || null;
    },
    places: () => import('../stores/places.js').then((m) => m.getSavedPlaces()),
    listPlace: (tree) => import('./platform.js').then((m) => m.listPdfFiles(tree)),
  });
}
