// Typing on a tablet: the text stays in view above the keyboard, and the
// keyboard matches the field.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  keyboardInset, visibleBand, revealDelta, clampIntoBand, stepTextSize, lengthInputMode, numberInputMode,
  TEXT_SIZES, REVEAL_MARGIN_DP,
} from './text-entry.js';

test('a window resized for the keyboard has no inset left to subtract', () => {
  assert.equal(keyboardInset({ innerHeight: 460 }), 0);
  assert.equal(keyboardInset({ innerHeight: 460, visualViewport: { height: 460, offsetTop: 0, scale: 1 } }), 0);
});

test('a keyboard over a window that kept its size is read from the visual viewport', () => {
  assert.equal(keyboardInset({ innerHeight: 800, visualViewport: { height: 460, offsetTop: 0, scale: 1 } }), 340);
  assert.equal(keyboardInset({ innerHeight: 800, visualViewport: { height: 400, offsetTop: 60, scale: 1 } }), 340);
});

test('a pinch-zoomed page is not a keyboard', () => {
  assert.equal(keyboardInset({ innerHeight: 800, visualViewport: { height: 400, offsetTop: 0, scale: 2 } }), 0);
});

test('the visible band ends above the keyboard and the bar on top of it', () => {
  const band = visibleBand({ innerHeight: 460 }, { top: 98, barHeight: 56 });
  assert.deepEqual(band, { top: 98 + REVEAL_MARGIN_DP, bottom: 460 - 56 - REVEAL_MARGIN_DP });
  const kept = visibleBand({ innerHeight: 800, visualViewport: { height: 460, offsetTop: 0, scale: 1 } }, { top: 98, barHeight: 56 });
  assert.equal(kept.bottom, band.bottom);
});

test('text under the keyboard scrolls up just enough; text in view stays put', () => {
  const band = { top: 110, bottom: 392 };
  assert.equal(revealDelta({ top: 607, bottom: 686 }, band), 294);
  assert.equal(revealDelta({ top: 200, bottom: 260 }, band), 0);
  assert.equal(revealDelta({ top: 60, bottom: 120 }, band), -50);
});

test('a box taller than the band shows the line being typed, else its top', () => {
  const band = { top: 100, bottom: 300 };
  assert.equal(revealDelta({ top: 250, bottom: 700 }, band), 150, 'top edge to the top of the band');
  assert.equal(revealDelta({ top: 250, bottom: 700 }, band, { top: 600, bottom: 620 }), 320, 'the caret line above the keyboard');
});

test('a note is moved the least that keeps all of it on screen', () => {
  const band = { top: 110, bottom: 392 };
  assert.deepEqual(clampIntoBand({ x: 471, y: 607 }, { w: 300, h: 240 }, band, 1280), { x: 471, y: 152 });
  assert.deepEqual(clampIntoBand({ x: 1200, y: 120 }, { w: 300, h: 240 }, band, 1280), { x: 972, y: 120 });
  assert.deepEqual(clampIntoBand({ x: -40, y: 20 }, { w: 300, h: 240 }, band, 1280), { x: 8, y: 110 });
  // Taller than the band: the top (where the text starts) wins.
  assert.equal(clampIntoBand({ x: 100, y: 300 }, { w: 300, h: 400 }, band, 1280).y, 110);
});

test('text size steps through the size list and stops at its ends', () => {
  assert.equal(stepTextSize(12, 1), 14);
  assert.equal(stepTextSize(12, -1), 11);
  assert.equal(stepTextSize(13, 1), 14);
  assert.equal(stepTextSize(13, -1), 12);
  assert.equal(stepTextSize(TEXT_SIZES.at(-1), 1), TEXT_SIZES.at(-1));
  assert.equal(stepTextSize(TEXT_SIZES[0], -1), TEXT_SIZES[0]);
});

test('feet and inches keep the full keyboard; metric lengths get the decimal pad', () => {
  assert.equal(lengthInputMode('ft'), 'text');
  assert.equal(lengthInputMode('in'), 'text');
  for (const unit of ['mm', 'cm', 'm']) assert.equal(lengthInputMode(unit), 'decimal');
});

test('a count gets the digits pad, a distance the decimal pad', () => {
  assert.equal(numberInputMode({ step: '1', min: '1' }), 'numeric');
  assert.equal(numberInputMode({ step: '1', min: null }), 'decimal', 'may be negative: needs the minus');
  assert.equal(numberInputMode({ step: 'any', min: '0' }), 'decimal');
  assert.equal(numberInputMode({}), 'decimal');
});

test('the typing bar sets the size through the field the properties row shows', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../solid/components/TextEditOverlay.jsx', import.meta.url), 'utf8');
  assert.match(src, /key === 'fontSize' && \(ann\.type === 'textbox' \|\| ann\.type === 'callout'\) \? 'textFontSize' : key/);
  assert.match(src, /if \(editing && getCurrentAnnotation\(\) !== editing\) storeShowProperties\(editing\);/);
  const fields = readFileSync(new URL('../solid/components/properties-toolbar-fields.js', import.meta.url), 'utf8');
  assert.match(fields, /prop: PARAGRAPH_TYPES\.has\(type\) \? 'textFontSize' : 'fontSize'/);
});

test('on a tablet a text box opens with the caret at the end, not the whole text selected', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../solid/components/TextEditOverlay.jsx', import.meta.url), 'utf8');
  assert.match(src, /if \(tablet\) \{[\s\S]*range\.collapse\(false\)[\s\S]*\} else \{\s*try \{ document\.execCommand\('selectAll'/);
});

// The opening tag of the JSX element that holds `anchor`, read with braces
// and quotes balanced, so an arrow function's `>` does not end it early.
function openingTag(src, anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at >= 0, `anchor ${anchor} not found`);
  const start = src.lastIndexOf('<', at);
  let depth = 0;
  let quote = null;
  for (let i = start + 1; i < src.length; i += 1) {
    const c = src[i];
    if (quote) { if (c === quote && src[i - 1] !== '\\') quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    else if (c === '>' && depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`no end to the tag of ${anchor}`);
}

test('the keyboard may not change text or exact values: autocorrect, suggestions and capitals are off', async () => {
  // Chromium on Android: autocorrect="off" leaves out TYPE_TEXT_FLAG_AUTO_CORRECT,
  // autocomplete="off" sets TYPE_TEXT_FLAG_NO_SUGGESTIONS, autocapitalize="off"
  // leaves out TYPE_TEXT_FLAG_CAP_SENTENCES; spellcheck sets none of them.
  const { readFileSync } = await import('node:fs');
  const fields = [
    ['../solid/components/TextEditOverlay.jsx', 'class="inline-text-editor"', 'div'],
    ['../solid/components/PdfTextEditOverlay.jsx', 'class="pdf-text-editor"', 'div'],
    ['../solid/components/FindBar.jsx', 'class="find-input"', 'input'],
    ['../solid/components/tablet/TabletPropertiesPane.jsx', 'id={`tpp-size-${p.key}`}', 'input'],
    ['../solid/components/properties-panel/RacewayFields.jsx', 'data-rw-prop="tag"', 'input'],
    ['../solid/components/properties-panel/RacewayFields.jsx', 'data-rw-prop="gauge"', 'input'],
    ['../solid/components/properties-panel/BetonbalkSection.jsx', 'id="prop-bb-tagtekst"', 'input'],
    ['../solid/components/properties-panel/MeasurementSection.jsx', 'value={annotProps.opsRuimteNummer', 'input'],
    ['../solid/components/dialogs/ScaleEquationEditor.jsx', 'inputmode={lengthInputMode(form().paperUnit)}', 'input'],
    ['../solid/components/dialogs/ScaleEquationEditor.jsx', 'inputmode={lengthInputMode(form().realUnit)}', 'input'],
    ['../solid/components/dialogs/ScaleCheckDialog.jsx', 'id="scale-check-known"', 'input'],
  ];
  for (const [file, anchor, tag] of fields) {
    const el = openingTag(readFileSync(new URL(file, import.meta.url), 'utf8'), anchor);
    assert.match(el, new RegExp(`^<${tag}\\s`), `${file} ${anchor}: is a <${tag}>`);
    assert.match(el, /\sautocorrect="off"[\s/>]/, `${file} ${anchor}: autocorrect="off"`);
    assert.match(el, /\sautocomplete="off"[\s/>]/, `${file} ${anchor}: autocomplete="off"`);
    assert.match(el, /\sautocapitalize="off"[\s/>]/, `${file} ${anchor}: autocapitalize="off"`);
  }
  const editor = openingTag(readFileSync(new URL('../solid/components/TextEditOverlay.jsx', import.meta.url), 'utf8'), 'class="inline-text-editor"');
  assert.match(editor, /contenteditable="true"/);
});
