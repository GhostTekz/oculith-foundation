import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../../core/state.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { storeShowProperties, storeHideProperties, sectionVis } = await import('./propertiesStore.js');
const { STROKE_COLOR_TYPES } = await import('../../annotations/stroke-color-types.js');
const { fieldsForType } = await import('../components/properties-toolbar-fields.js');

const base = { page: 1, color: '#ff0000', strokeColor: '#ff0000', lineWidth: 2 };
const shapes = {
  box: { type: 'box', x: 100, y: 100, width: 80, height: 40 },
  circle: { type: 'circle', x: 100, y: 100, width: 80, height: 40 },
  polygon: { type: 'polygon', points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 180 }] },
  cloud: { type: 'cloud', points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 180 }, { x: 100, y: 180 }] },
};

function show(spec) {
  const a = createAnnotation({ ...base, ...spec });
  state.documents = [{ id: `outline-${spec.type}`, currentPage: 1, annotations: [a], selectedAnnotations: [a], selectedAnnotation: a }];
  state.activeDocumentIndex = 0;
  storeShowProperties(a);
  return a;
}

test('a single polygon or cloud shows its outline colour in the Properties pane, as a rectangle does', () => {
  for (const [name, spec] of Object.entries(shapes)) {
    show(spec);
    assert.equal(sectionVis.strokeColorGroup, true, `${name}: Stroke Color shown`);
    // Their plain Color group stays hidden: the outline colour is the stroke colour.
    assert.equal(sectionVis.colorGroup, false, `${name}: no second colour field`);
    storeHideProperties();
  }
});

test('the pane and the properties toolbar offer the outline colour for the same types', () => {
  for (const type of ['polygon', 'cloud', 'box', 'line', 'measureDistance', 'measureArea']) {
    assert.ok(STROKE_COLOR_TYPES.has(type), type);
  }
  for (const type of ['polygon', 'cloud']) {
    const line = fieldsForType(type).find((f) => f.id === 'lineColor');
    assert.equal(line?.prop, 'strokeColor', `${type}: the toolbar's line colour is strokeColor`);
  }
});
