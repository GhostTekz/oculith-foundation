// Eigenschappenpaneel (the external editor): het veld Laag voor één en meer markeringen, en
// Onderwerp, Auteur, Status en Opmerking bewerkbaar bij een meervoudige
// selectie. Gemengde waarden blijven leeg; een wijziging geldt voor alle
// markeringen en is één undo-stap. (Dat de laag van een markering opslaan en
// heropenen overleeft, toetst pdf/markup-layer-roundtrip.test.mjs.)

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url, { data: { stubs: ['/js/ui/panels/annotations-list.js'] } });
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();

const { state } = await import('../../core/state.js');
const undo = await import('../../core/undo-manager.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { addLayer, layerIdOf, getLayers, DEFAULT_LAYER_ID } = await import('../../annotations/annotatie-lagen.js');
const props = await import('./propertiesStore.js');

const vak = (over = {}) => createAnnotation({ type: 'box', page: 1, x: 10, y: 10, width: 40, height: 30, ...over });
const notitie = (text) => createAnnotation({ type: 'comment', page: 1, x: 20, y: 20, width: 20, height: 20, text });

function openen(annotations) {
  state.documents = [{
    id: `props-${Math.random().toString(36).slice(2, 8)}`, filePath: 'C:/p/in.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations,
    selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, measureScale: null,
    _annotationPagesReady: new Set([1]),
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

function selecteer(doc, anns) {
  doc.selectedAnnotations = anns;
  doc.selectedAnnotation = anns[0] || null;
  if (anns.length > 1) props.storeShowMultiSelection(doc.selectedAnnotations);
  else props.storeShowProperties(doc.selectedAnnotations[0]);
}

test('Laag bij een meervoudige selectie: gemengd is leeg, kiezen verplaatst alles in één undo-stap', async () => {
  const doc = openen([vak({ subject: 'A' }), vak({ subject: 'B' }), vak()]);
  const elek = addLayer(doc, { name: 'Elektra' }).layer;
  doc.annotations[1].layer = elek.id;
  selecteer(doc, [doc.annotations[0], doc.annotations[1]]);
  assert.equal(props.panelMode(), 'multi');
  assert.equal(props.panelLayerId(), '', 'gemengd: leeg');

  assert.equal(await props.setPanelLayer(elek.id), 1, 'alleen wat nog niet op de laag stond');
  assert.equal(layerIdOf(doc.annotations[0]), elek.id);
  assert.equal(layerIdOf(doc.annotations[2]), DEFAULT_LAYER_ID, 'niet geselecteerd');
  assert.equal(props.panelLayerId(), elek.id);
  assert.equal(doc.undoStack.length, 1);

  await undo.undo();
  const na = state.documents[0];
  assert.equal(layerIdOf(na.annotations[0]), DEFAULT_LAYER_ID);
  assert.equal(layerIdOf(na.annotations[1]), elek.id, 'stond er al op');
});

test('Laag bij één markering, en "Nieuwe laag…" maakt een laag en zet de markering erop', async () => {
  const doc = openen([vak()]);
  selecteer(doc, [doc.annotations[0]]);
  assert.equal(props.panelLayerId(), DEFAULT_LAYER_ID);
  const voor = getLayers(doc).length;
  const id = await props.setPanelLayer(props.NEW_LAYER_VALUE);
  assert.ok(typeof id === 'string' && id);
  assert.equal(getLayers(doc).length, voor + 1);
  assert.equal(layerIdOf(doc.annotations[0]), id);
  assert.equal(props.panelLayerId(), id);
  assert.equal(doc.undoStack.length, 1, 'het verplaatsen is één undo-stap');
});

test('Laag: niet voor een vergrendelde markering of de gereedschapsstandaarden', async () => {
  const doc = openen([vak({ locked: true })]);
  const a = addLayer(doc, { name: 'A' }).layer;
  selecteer(doc, [doc.annotations[0]]);
  assert.equal(await props.setPanelLayer(a.id), 0);
  assert.equal(layerIdOf(doc.annotations[0]), DEFAULT_LAYER_ID);
  props.storeShowProperties({ id: '__tool-defaults__', type: 'box' });
  assert.deepEqual(props.panelTargets(), []);
  assert.equal(props.panelLayerId(), '');
});

test('Onderwerp, Auteur en Status bij een meervoudige selectie: gemengd leeg, één undo-stap voor alle', async () => {
  const doc = openen([vak({ subject: 'A', author: 'Jan' }), vak({ subject: 'B', author: 'Jan' }), vak({ subject: 'C' })]);
  selecteer(doc, [doc.annotations[0], doc.annotations[1]]);
  assert.equal(props.annotProps.subject, '');
  assert.equal(props.annotProps.subjectMixed, true);
  assert.equal(props.annotProps.author, 'Jan');
  assert.equal(props.annotProps.authorMixed, false);

  props.updateAnnotProp('subject', 'Wand');
  assert.deepEqual(doc.annotations.map((a) => a.subject), ['Wand', 'Wand', 'C']);
  assert.equal(props.annotProps.subjectMixed, false, 'na bewerken niet meer gemengd');
  assert.equal(doc.undoStack.length, 1);
  props.updateAnnotProp('author', 'Piet');
  props.updateAnnotProp('status', 'accepted');
  assert.deepEqual(doc.annotations.slice(0, 2).map((a) => [a.author, a.status]), [['Piet', 'accepted'], ['Piet', 'accepted']]);
  assert.equal(doc.undoStack.length, 3, 'elke wijziging één stap, niet één per markering');

  await undo.undo();
  await undo.undo();
  await undo.undo();
  assert.deepEqual(state.documents[0].annotations.map((a) => a.subject), ['A', 'B', 'C']);
});

test('Opmerking (inhoud) bij meerdere notities: gedeelde tekst zichtbaar, gemengd leeg, bewerken geldt voor alle', () => {
  const doc = openen([notitie('Controleren'), notitie('Controleren'), notitie('Anders')]);
  selecteer(doc, [doc.annotations[0], doc.annotations[1]]);
  assert.equal(props.sectionVis.content, true);
  assert.equal(props.sectionVis.textGroup, true);
  assert.equal(props.annotProps.text, 'Controleren');
  assert.equal(props.annotProps.textMixed, false);
  selecteer(doc, [doc.annotations[1], doc.annotations[2]]);
  assert.equal(props.annotProps.text, '');
  assert.equal(props.annotProps.textMixed, true);
  props.updateAnnotProp('text', 'Akkoord');
  assert.deepEqual(doc.annotations.map((a) => a.text), ['Controleren', 'Akkoord', 'Akkoord']);
  assert.equal(doc.undoStack.length, 1);
  // Een mix met een vorm: geen inhoudsveld.
  doc.annotations.push(vak());
  selecteer(doc, [doc.annotations[0], doc.annotations[3]]);
  assert.equal(props.sectionVis.content, false);
});

test('het paneel en de eigenschappenbalk tonen de keuzelijst Laag; tekstvelden bij meer markeringen bij verlaten', async () => {
  const { readFileSync } = await import('node:fs');
  const lees = (pad) => readFileSync(new URL(pad, import.meta.url), 'utf8');
  const algemeen = lees('../components/properties-panel/GeneralSection.jsx');
  const balk = lees('../components/PropertiesToolbar.jsx');
  const veld = lees('../components/properties-panel/LayerField.jsx');
  assert.match(algemeen, /<LayerField id="prop-layer" \/>/);
  assert.match(balk, /<LayerField id="properties-toolbar-layer" \/>/);
  assert.match(veld, /setPanelLayer\(gekozen\)/);
  assert.match(veld, /NEW_LAYER_VALUE/);
  for (const k of ['subject', 'author', 'altText']) assert.match(algemeen, new RegExp(`textFieldHandlers\\('${k}'\\)`));
  assert.match(lees('../components/properties-panel/ContentSection.jsx'), /textFieldHandlers\('text'\)/);
  const nl = JSON.parse(lees('../../i18n/locales/nl/properties.json'));
  assert.equal(nl.general.layer, 'Laag');
});


test('outline colour edits keep markup list colour and stroke together, including undo and multi-selection', async () => {
  const doc = openen([vak({color:'#2e90fa',strokeColor:'#2e90fa',fillColor:'#98a2b3'}),vak({color:'#2e90fa',strokeColor:'#2e90fa',fillColor:'#98a2b3'})]);
  selecteer(doc,[doc.annotations[0]]);
  props.updateAnnotProp('strokeColor','#e66100');
  assert.equal(doc.annotations[0].color,'#e66100');
  assert.equal(doc.annotations[0].strokeColor,'#e66100');
  assert.equal(doc.annotations[0].fillColor,'#98a2b3');
  await undo.undo();
  assert.equal(doc.annotations[0].color,'#2e90fa');
  await undo.redo();
  selecteer(doc,[...doc.annotations]);
  props.updateAnnotProp('strokeColor','#ff8000');
  assert.ok(doc.annotations.every(a=>a.color==='#ff8000'&&a.strokeColor==='#ff8000'&&a.fillColor==='#98a2b3'));
  await undo.undo();
  assert.equal(doc.annotations[0].color,'#e66100');
  assert.equal(doc.annotations[1].color,'#2e90fa');
});

test('changing a text box border leaves its independent text colour intact', () => {
  const doc=openen([createAnnotation({type:'textbox',page:1,x:10,y:10,width:40,height:30,color:'#111111',strokeColor:'#2e90fa',textColor:'#111111'})]);
  selecteer(doc,[doc.annotations[0]]);
  props.updateAnnotProp('strokeColor','#e66100');
  assert.equal(doc.annotations[0].color,'#111111');
  assert.equal(doc.annotations[0].strokeColor,'#e66100');
});

test('display units apply to the selected measurements as one undo step and respect locks', async () => {
  const doc = openen([1, 2, 3].map((v) => createAnnotation({ type: 'measureDistance', page: 1,
    startX: 0, endX: 18 * v, startY: v, endY: v, measureUnit: 'ft', measureValue: v,
    measureText: v + ' ft', locked: v === 3 })));
  const texts = () => doc.annotations.map(a => a.measureText);
  selecteer(doc, doc.annotations.slice(0, 2));
  assert.equal(props.annotProps.allMeasurements, true);
  props.updateAnnotProp('measureDisplayUnit', 'in');
  assert.deepEqual(texts(), ['12"', '24"', '3 ft']);
  assert.equal(doc.undoStack.length, 1);
  await undo.undo();
  assert.deepEqual(texts(), ['1 ft', '2 ft', '3 ft']);
  assert.equal(doc.annotations[0].measureDisplayUnit, undefined);
  await undo.redo();
  assert.deepEqual(texts(), ['12"', '24"', '3 ft']);
  selecteer(doc, [...doc.annotations]);
  props.updateAnnotProp('measureDisplayUnit', 'mm');
  assert.deepEqual(texts(), ['12"', '24"', '3 ft']);
});

test('explicit markup Properties restores a hidden panel and preserves multi-selection on reopen', async () => {
  const panel = await import('../../ui/panels/properties-panel.js');
  const actions = await import('../components/panels/panelActions.js');
  const doc = openen([vak(), vak()]);
  actions.hidePanelById('properties');
  assert.equal(actions.panelShown('properties'), false);
  await panel.openMarkupProperties(doc.annotations[0]);
  assert.equal(actions.panelShown('properties'), true);
  assert.equal(doc.selectedAnnotation.id, doc.annotations[0].id);
  actions.togglePanel('properties');
  selecteer(doc, [...doc.annotations]);
  assert.equal(actions.panelShown('properties'), false);
  await panel.togglePropertiesPanel();
  assert.equal(actions.panelShown('properties'), true);
  assert.equal(doc.selectedAnnotations.length, 2);
  assert.equal(props.panelMode(), 'multi');
});

test('a caption alone cannot give the selection a physical length or allow a partial unit switch', () => {
  state.preferences.measureScale = null;
  const doc = openen([
    createAnnotation({ type: 'measureDistance', page: 1, startX: 0, endX: 180, startY: 5, endY: 5,
      measureText: "10'-0\"", measureValue: 10, measureUnit: 'FT' }),
    createAnnotation({ type: 'measureDistance', page: 1, startX: 0, endX: 40, startY: 10, endY: 10,
      measureText: "5'-0\"" }),
  ]);
  const [measured, caption] = doc.annotations;
  selecteer(doc, [caption]);
  assert.equal(props.canShowMeasurementUnits(), false);
  selecteer(doc, [measured, caption]);
  assert.equal(props.canShowMeasurementUnits(), false);
  assert.equal(props.updateAnnotProp('measureDisplayUnit', 'in'), false);
  assert.deepEqual(doc.annotations.map(a => a.measureText), ["10'-0\"", "5'-0\""]);
  assert.ok(doc.annotations.every(a => !a.measureDisplayUnit));
  assert.equal(caption.measureValue, undefined);
  assert.equal(doc.undoStack.length, 0);
  selecteer(doc, [measured]);
  assert.equal(props.canShowMeasurementUnits(), true);
  assert.equal(props.updateAnnotProp('measureDisplayUnit', 'in'), true);
  assert.equal(measured.measureText, '120"');
  assert.equal(measured.measureValue, 10);
  assert.equal(measured.measureUnit, 'FT');
  undo.flushPropertyChange();
});

test('a display choice on tool defaults needs no geometry or calibration', () => {
  const doc = openen([]);
  const tool = { type: 'measureDistance', id: '__tool-defaults__', measureText: 'sample', measureValue: 10, measureUnit: 'ft' };
  props.storeShowProperties(tool);
  assert.equal(props.canShowMeasurementUnits(), true);
  props.updateAnnotProp('measureDisplayUnit', 'in');
  assert.equal(tool.measureDisplayUnit, 'in');
  assert.equal(tool.measureText, 'sample');
  assert.equal(doc.annotations.length, 0);
  assert.equal(doc.undoStack.length, 0);
});
