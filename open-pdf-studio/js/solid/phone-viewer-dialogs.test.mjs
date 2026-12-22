// A phone runs the small viewer (MobileApp.jsx) instead of the desktop and
// tablet layout, so the dialog host that layout mounts is not there: the
// viewer mounts its own. Without it a question asked on a phone (the file
// changed on disk, a message, a choice) is stored and never shown, and the
// save or close that asked waits for ever. The rendered check, answers by
// tap, Escape and Back included: scripts/phone-viewer-dialogs-smoke.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

test('a phone gets the viewer, not the layout that mounts the dialog host', () => {
  const app = source('./App.jsx');
  assert.match(app, /if \(isMobile\(\) && isPhoneScreen\(\)\) \{\s*return <MobileApp \/>;/);
});

test('the phone viewer mounts the dialog host once', () => {
  const viewer = source('./MobileApp.jsx');
  assert.match(viewer, /^import DialogHost from '\.\/components\/DialogHost\.jsx';$/m);
  assert.equal(viewer.match(/<DialogHost \/>/g)?.length ?? 0, 1);
});

// The viewer's menu ran Save, Save As and About by events nothing listened
// to. It runs the registered commands now, the ones the desktop and tablet
// menus run: Save checks the file before it writes, Save As asks for a place.
test('the phone viewer menu runs the registered save, save-as, close and about commands', () => {
  const viewer = source('./MobileApp.jsx');
  const ran = [...viewer.matchAll(/runMenuCommand\('([\w.]+)'\)/g)].map((m) => m[1]).sort();
  // Print too, shown only where it is offered (phone-viewer-menu.test.mjs).
  assert.deepEqual(ran, ['file.close', 'file.print', 'file.save', 'file.saveAs', 'oculith.about']);
  const registered = source('./commands/registry.js') + source('./commands/oculith.js') + source('./commands/file.js');
  for (const id of ran) assert.ok(registered.includes(`id: '${id}'`), `${id} is a registered command`);
  assert.doesNotMatch(viewer, /new CustomEvent\('(save-document|save-document-as|show-about)'\)/);
});
