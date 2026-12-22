import { ok, strictEqual, deepStrictEqual } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';

const root = new URL('..', import.meta.url);
const sourcePath = (path) => new URL(path, root);
const preferencesSource = await readFile(sourcePath('js/types/preferences.ts'), 'utf8');
const constantsSource = await readFile(sourcePath('js/core/constants.ts'), 'utf8');
const storeSource = await readFile(sourcePath('js/solid/stores/parametricSymbolStore.js'), 'utf8');
const managerSource = await readFile(sourcePath('js/tools/manager.js'), 'utf8');
const creatorSource = await readFile(sourcePath('js/tools/annotation-creators.js'), 'utf8');

ok(preferencesSource.includes('parametricSymbolDefaults'),
  'voorkeurenschema bevat parametrische symboolwaarden');
ok(constantsSource.includes('parametricSymbolDefaults: {}'),
  'standaardvoorkeuren starten met lege parametrische symboolwaarden');
ok(storeSource.includes('export function resolveSymbolParams'),
  'store levert gevalideerde effectieve parameters');
ok(managerSource.includes("tool === 'parametricSymbol'"),
  'manager toont voor parametrische plaatsing eigenschappen');
ok(creatorSource.includes('pendingParams()'),
  'creator gebruikt actieve waarden in plaats van kale sjabloondefaults');

// Use the same state, bridge, properties store and tool manager as the app.
// The shared test hooks supply just the browser boundaries and TS support.
register('../js/core/app-test-hooks.mjs', import.meta.url, { data: {
  real: ['/js/bridge.ts'],
  stubs: ['/js/ui/chrome/status-bar.js', '/js/tools/tool-dispatcher.js'],
} });
register('../js/tools/lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../js/core/app-test-hooks.mjs');
installeerBrowserStubs();

// Hold only the manager's asynchronous showToolDefaults call. The real
// properties store evaluates the manager's guard after the tool has changed.
const moduleUrl = (source) => 'data:text/javascript,' + encodeURIComponent(source);
const properties = JSON.stringify(sourcePath('js/solid/stores/propertiesStore.js').href);
const delayedProperties = moduleUrl(`
  export * from ${properties};
  import { showToolDefaults as show } from ${properties};
  export async function showToolDefaults(...args) {
    const gate = globalThis.__managerDefaultsGate;
    gate.started.resolve();
    await gate.release.promise;
    const result = show(...args);
    gate.finished.resolve(result);
    return result;
  }
`);
register(moduleUrl(`
  export function resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/js/tools/manager.js') && specifier === '../solid/stores/propertiesStore.js') {
      return { url: ${JSON.stringify(delayedProperties)}, shortCircuit: true };
    }
    return next(specifier, context);
  }
`), import.meta.url);

const { state } = await import('../js/core/state.js');
const { registerTemplate } = await import('../js/symbols/registry.js');
const store = await import('../js/solid/stores/parametricSymbolStore.js');
const manager = await import('../js/tools/manager.js');
const panel = await import('../js/solid/stores/propertiesStore.js');
const creators = await import('../js/tools/annotation-creators.js');

registerTemplate({ id: 'door', params: [
  { key: 'width', type: 'number', default: 900, min: 100, max: 4000 },
  { key: 'showWall', type: 'boolean', default: false },
] });
registerTemplate({ id: 'window', params: [
  { key: 'width', type: 'number', default: 1200, min: 200, max: 6000 },
] });
state.documents = [{
  currentPage: 1, annotations: [], viewMode: 'single', pdfDoc: { numPages: 1 },
  selectedAnnotation: null, selectedAnnotations: [], scale: 1,
}];
state.activeDocumentIndex = 0;

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { resolve, promise };
}
async function requestDefaults() {
  const gate = { started: deferred(), release: deferred(), finished: deferred() };
  globalThis.__managerDefaultsGate = gate;
  manager.setTool('parametricSymbol');
  await gate.started.promise;
  return () => {
    gate.release.resolve();
    return gate.finished.promise;
  };
}

try {
  store.setPendingSymbolId('door');
  store.setPendingParams({ width: 1200, showWall: true });
  store.setPendingSymbolId('window');
  store.setPendingParams({ width: 1800 });

  deepStrictEqual(store.resolveSymbolParams('door'), { width: 1200, showWall: true },
    'elke sjabloon bewaart eigen gevalideerde waarden');
  strictEqual(store.resolveSymbolParams('window').width, 1800,
    'een tweede symbool gebruikt zijn eigen opgeslagen waarde');
  state.preferences.parametricSymbolDefaults.door.width = 'ongeldig';
  strictEqual(store.resolveSymbolParams('door').width, 900,
    'ongeldige numerieke waarden vallen terug op de sjabloonstandaard');

  store.setPendingSymbolId('wapeningsstaaf');
  store.setPendingParams({ markerAantal: 4, markerRichting: 'onder' });
  const show = await requestDefaults();
  strictEqual(await show(), true);
  strictEqual(panel.getCurrentAnnotation()?.id, '__tool-defaults__',
    'parametrische keuze toont een synthetisch eigenschappenobject');
  strictEqual(panel.getCurrentAnnotation().symbolId, 'wapeningsstaaf');
  strictEqual(panel.getCurrentAnnotation().params.markerAantal, 4);
  strictEqual(panel.getCurrentAnnotation().params.markerRichting, 'onder');
  manager.setTool('select');
  strictEqual(panel.getCurrentAnnotation(), null,
    'terugschakelen naar select ruimt het actuele synthetische object op');

  const realSelection = { id: 'annotatie-1', type: 'line' };
  panel.storeShowProperties(realSelection);
  manager.setTool('select');
  strictEqual(panel.getCurrentAnnotation(), realSelection,
    'select bewaart een werkelijk geselecteerd eigenschappenobject');

  panel.storeHideProperties();
  const releaseDefaults = await requestDefaults();
  manager.setTool('select');
  strictEqual(await releaseDefaults(), false);
  strictEqual(panel.getCurrentAnnotation(), null,
    'een vertraagde defaults-aanvraag mag na een toolwissel niet terugkeren');

  store.setPendingSymbolId('onbekend-sjabloon');
  strictEqual(
    creators.buildAnnotationProps('parametricSymbol', 10, 20, 10, 20, null),
    null,
    'een onbekend parametrisch sjabloon levert geen plaatsbare eigenschappen',
  );
  deepStrictEqual([...state.documents[0].annotations], [],
    'een onbekend parametrisch sjabloon muteert het document niet');
} finally {
  delete globalThis.__managerDefaultsGate;
}

console.log('PASS test-parametric-symbol-defaults');
