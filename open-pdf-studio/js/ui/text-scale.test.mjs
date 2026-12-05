import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TEXT_SCALES, applyTextScale, effectiveTextScale, overrideRules, scaledFontSize, systemFontScale, textScaleFromFontScale,
} from './text-scale.js';

const style = (props, important = []) => ({
  getPropertyValue: (k) => props[k] ?? '',
  getPropertyPriority: (k) => (important.includes(k) ? 'important' : ''),
});
const rule = (selectorText, props, important) => ({ selectorText, style: style(props, important) });

test('the offered sizes and the system font scale', () => {
  assert.deepEqual(TEXT_SCALES, [100, 115, 130, 150]);
  // Android's font size steps.
  assert.equal(textScaleFromFontScale(0.85), 100);
  assert.equal(textScaleFromFontScale(1), 100);
  assert.equal(textScaleFromFontScale(1.15), 115);
  assert.equal(textScaleFromFontScale(1.149999), 115, 'float noise from the platform');
  assert.equal(textScaleFromFontScale(1.3), 130);
  assert.equal(textScaleFromFontScale(1.5), 150);
  assert.equal(textScaleFromFontScale(2), 150, 'capped at the largest offered size');
  assert.equal(textScaleFromFontScale(NaN), 100);
  assert.equal(effectiveTextScale(0, 1.3), 130, 'following the system');
  assert.equal(effectiveTextScale(115, 1.5), 115, 'a chosen size wins');
  assert.equal(effectiveTextScale(120, 1), 100, 'an unknown size follows the system');
  assert.equal(systemFontScale({ OcuSystemText: { fontScale: () => 1.3 } }), 1.3);
  assert.equal(systemFontScale({}), 1);
  assert.equal(systemFontScale({ OcuSystemText: { fontScale: () => { throw new Error('gone'); } } }), 1);
});

test('absolute font sizes are multiplied; relative ones follow their parent', () => {
  assert.equal(scaledFontSize('14px', 1.5), 'calc(14px * 1.5)');
  assert.equal(scaledFontSize('0.8125rem', 1.3), 'calc(0.8125rem * 1.3)');
  assert.equal(scaledFontSize('1.2em', 1.5), null);
  assert.equal(scaledFontSize('90%', 1.5), null);
  assert.equal(scaledFontSize('var(--ox-fs-md)', 1.5), null, 'tokens are scaled at their definition');
  assert.equal(scaledFontSize('', 1.5), null);
});

test('override rules keep selectors, media, priority; drawing text is left alone', () => {
  const rules = [
    rule('.wf-tab-label', { 'font-size': '14px' }),
    rule('.textLayer span', { 'font-size': '12px' }),
    rule('.annotationLayer .textWidgetAnnotation input', { 'font-size': '9px' }),
    rule('.pdf-text-editor', { 'font-size': '10px' }),
    rule('.tml-row', { 'font-size': 'var(--ox-fs-md, 14px)' }),
    rule('.pref-btn', { 'font-size': '13px' }, ['font-size']),
    { media: { mediaText: '(max-width: 760px)' }, cssRules: [rule('.launch h1', { 'font-size': '20px' }), rule('.textLayer', { 'font-size': '1px' })] },
    { conditionText: '(display: grid)', cssRules: [rule('.grid', { color: 'red' })] },
    { cssText: '@font-face {}' },
  ];
  assert.deepEqual(overrideRules(rules, 1.5), [
    '.wf-tab-label { font-size: calc(14px * 1.5); }',
    '.pref-btn { font-size: calc(13px * 1.5) !important; }',
    '@media (max-width: 760px) { .launch h1 { font-size: calc(20px * 1.5); } }',
  ]);
});

test('applying a size writes the tokens and one stylesheet; 100 % removes them', () => {
  const props = new Map();
  const head = { children: [], appendChild(el) { this.children.push(el); } };
  const doc = {
    documentElement: { dataset: {}, style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } },
    head,
    styleSheets: [{ cssRules: [rule('.tts-strip-label', { 'font-size': '12px' })] }, { get cssRules() { throw new Error('cross-origin'); } }],
    defaultView: { getComputedStyle: () => ({ getPropertyValue: (k) => (k === '--ox-fs-md' ? ' 0.8125rem' : '') }) },
    createElement: () => ({ remove() { head.children = head.children.filter((c) => c !== this); } }),
    getElementById: (id) => head.children.find((c) => c.id === id) || null,
  };
  applyTextScale(150, doc);
  assert.equal(doc.documentElement.dataset.textScale, '150');
  assert.equal(props.get('--ui-text-scale'), '1.5');
  assert.equal(props.get('--ox-fs-md'), 'calc(0.8125rem * 1.5)');
  assert.equal(head.children.length, 1);
  assert.equal(head.children[0].textContent, '.tts-strip-label { font-size: calc(12px * 1.5); }');
  applyTextScale(130, doc);
  assert.equal(head.children.length, 1, 'the earlier sheet is replaced, not stacked');
  assert.match(head.children[0].textContent, /\* 1\.3\)/u);
  applyTextScale(100, doc);
  assert.equal(head.children.length, 0);
  assert.equal(props.has('--ox-fs-md'), false);
  assert.equal(doc.documentElement.dataset.textScale, '100');
});
