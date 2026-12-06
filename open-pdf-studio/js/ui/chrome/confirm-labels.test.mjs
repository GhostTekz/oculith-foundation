// The buttons of a confirmation name the action (confirm-labels.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { confirmLabels, askLabels, CONFIRM_VERBS } from './confirm-labels.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const common = (lang) => JSON.parse(read(`../../i18n/locales/${lang}/common.json`));

test('the confirming button carries the verb of the action, the other one is Cancel', () => {
  const en = common('en');
  const t = (key) => en[key];
  assert.deepEqual(confirmLabels({ confirm: 'delete' }, t), { confirm: 'Delete', cancel: 'Cancel' });
  assert.deepEqual(confirmLabels({ confirm: 'save' }, t), { confirm: 'Save', cancel: 'Cancel' });
  assert.deepEqual(confirmLabels({}, t), { confirm: 'OK', cancel: 'Cancel' }, 'no verb given: OK, never Yes');
  assert.deepEqual(confirmLabels({ confirm: 'yes' }, t), { confirm: 'OK', cancel: 'Cancel' }, 'Yes is not a verb');
});

test('every verb is a plain word in English and Dutch, and none is Yes or No', () => {
  for (const lang of ['en', 'nl']) {
    const all = common(lang);
    for (const verb of [...CONFIRM_VERBS, 'cancel']) {
      assert.equal(typeof all[verb], 'string', `${lang}: ${verb}`);
      assert.notEqual(all[verb], all.yes);
      assert.notEqual(all[verb], all.no);
    }
    for (const key of ['title', 'message', 'dontShowAgain']) assert.equal(typeof all.confirmDialog?.[key], 'string', `${lang}: confirmDialog.${key}`);
  }
});

test('the system\'s own box gets the action\'s name and Cancel', () => {
  assert.deepEqual(askLabels('Reset', 'Cancel'), { okLabel: 'Reset', cancelLabel: 'Cancel' });
  assert.deepEqual(askLabels('Clear Page', 'Cancel'), { okLabel: 'Clear Page', cancelLabel: 'Cancel' });
  assert.deepEqual(askLabels('Remove image…', 'Annuleren'), { okLabel: 'Remove image', cancelLabel: 'Annuleren' }, 'a button label has no ellipsis');
  assert.deepEqual(askLabels('', 'Cancel'), {}, 'no label: the system keeps its own');
  assert.deepEqual(askLabels('Open', ''), {});
});

test('the in-app prompt has no Yes and No, and its words are translated', () => {
  const dialog = read('../../solid/components/dialogs/ConfirmDialog.jsx');
  assert.doesNotMatch(dialog, />\s*(Yes|No)\s*</);
  assert.doesNotMatch(dialog, /Don't show this again|'Are you sure\?'|'Confirm'/);
  assert.match(dialog, /\{labels\(\)\.confirm\}<\/button>/);
  assert.match(dialog, /\{labels\(\)\.cancel\}<\/button>/);
  // The confirming button stays first in the markup: the desktop order.
  assert.ok(dialog.indexOf('confirm-dialog-btn-yes') < dialog.indexOf('confirm-dialog-btn-no'));
  assert.match(dialog, /classList=\{\{ destructive: !!data\.destructive \}\}/);
});

test('every caller of the prompt names its action; deleting is marked destructive', () => {
  const callers = {
    '../../tools/keyboard-handlers.js': ["confirm: 'delete', destructive: true"],
    '../../solid/components/ContextMenu.jsx': ["confirm: 'delete',\n          destructive: true,", "confirm: 'delete',\n          destructive: true,"],
    '../../solid/components/left-panel/panels/AnnotationsPanel.jsx': ["confirm: 'delete',\n      destructive: true,"],
    '../../solid/components/left-panel/panels/LayersPanel.jsx': ["confirm: 'save',"],
  };
  for (const [file, marks] of Object.entries(callers)) {
    const src = read(file);
    const calls = src.split('showConfirm({').length - 1;
    assert.equal(calls, marks.length, `${file}: showConfirm calls`);
    let from = 0;
    for (const mark of marks) {
      const at = src.indexOf(mark, from);
      assert.ok(at >= 0, `${file}: ${mark}`);
      from = at + mark.length;
    }
  }
});

test('the questions the system\'s box asks on a tablet carry labels', () => {
  const sites = {
    '../../solid/commands/util.js': /dialog\.ask\(message, \{ title, kind: 'warning', \.\.\.labels \}\)/,
    '../../solid/commands/edit.js': /askLabels\(await t\('ribbon:comment\.clearPage'\), await t\('common:cancel'\)\)[\s\S]*askLabels\(await t\('ribbon:comment\.clearAll'\), await t\('common:cancel'\)\)/,
    '../../solid/components/preferences/PreferencesDialog.jsx': /\.\.\.askLabels\(tCommon\('reset'\), tCommon\('cancel'\)\)/,
    '../panels/bookmarks.js': /\.\.\.askLabels\(i18next\.t\('common:delete'\), i18next\.t\('common:cancel'\)\)/,
    '../../tools/tools/remove-image-tool.js': /\.\.\.askLabels\(t\('drawing\.removeImage', 'Remove image'\), i18next\.t\('common:cancel'\)\)/,
    '../../annotations/redaction.js': /\.\.\.askLabels\(i18next\.t\('common:apply'\), i18next\.t\('common:cancel'\)\)[\s\S]*\.\.\.askLabels\(i18next\.t\('common:apply'\), i18next\.t\('common:cancel'\)\)/,
    '../../pdf/remote-link-open.js': /\.\.\.askLabels\(i18next\.t\('common:open'\), i18next\.t\('common:cancel'\)\)/,
    '../../solid/commands/oculith.js': /\.\.\.askLabels\(i18next\.t\('common:commands\.exit'\), i18next\.t\('common:cancel'\)\)/,
  };
  for (const [file, pattern] of Object.entries(sites)) assert.match(read(file), pattern, file);
});

test('on a tablet the confirming button is last, 88 dp wide, and a destructive one is not the filled default', () => {
  const css = read('../../../styles/text-entry.css');
  assert.match(css, /html\.tablet-ui \.confirm-dialog-buttons \{\s*flex-direction: row-reverse;/);
  assert.match(css, /html\.tablet-ui \.modal-dialog \.confirm-dialog-buttons > button\.confirm-dialog-btn\[class\] \{\s*min-width: 88px !important;/);
  const rule = css.match(/html\.tablet-ui \.confirm-dialog-btn-yes\.destructive,\s*html\.tablet-ui \.confirm-dialog-btn-yes\.destructive:hover \{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /background: transparent;/);
  assert.match(rule, /color: var\(--ox-danger, #f87171\);/);
  assert.match(css, /html\.tablet-ui \.confirm-dialog-buttons\.confirm-dialog-destructive \{\s*gap: 24px;/);
  // The desktop sheet is untouched: no destructive rule outside the tablet's.
  assert.doesNotMatch(read('../../../styles/dialogs.css'), /destructive/);
});

test('"Don\'t show this again" shows only where a preference stands behind it', () => {
  const dialog = read('../../solid/components/dialogs/ConfirmDialog.jsx');
  assert.match(dialog, /<Show when=\{data\.preferenceKey\}>\s*<div class="confirm-dialog-checkbox"/);
  assert.equal(dialog.split('confirm-dialog-checkbox').length - 1, 1, 'the row exists once, inside that Show');
  // Ticked, it still turns the prompt off through that preference.
  assert.match(dialog, /if \(dontShow\(\) && data\.preferenceKey\) \{\s*state\.preferences\[data\.preferenceKey\] = false;\s*savePreferences\(\);/);
  // The callers: deleting has the preference, saving the layers as default has none.
  assert.match(read('../../tools/keyboard-handlers.js'), /showConfirm\(\{[^}]*preferenceKey: 'confirmBeforeDelete' \}\)/);
  const layers = read('../../solid/components/left-panel/panels/LayersPanel.jsx');
  const call = layers.slice(layers.indexOf('showConfirm({'), layers.indexOf('});', layers.indexOf('showConfirm({')));
  assert.doesNotMatch(call, /preferenceKey/);
});
