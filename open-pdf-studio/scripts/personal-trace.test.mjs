// The source verifier refuses a tree that says whose machine it was written
// on: a path into a home folder, or the name of a machine. The paths below are
// put together at run time so this file passes the check it tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MACHINE_NAMES, fingerprint, personalTrace, termFinder } from './community-export-verify.mjs';

const unix = (...parts) => `/${parts.join('/')}`;
const windows = (sep, ...parts) => `C:${sep}${parts.join(sep)}`;

test('a path into a real home folder is found, in every spelling', () => {
  for (const line of [
    `const pdf = "${unix('home', 'jdoe', 'plans', 'A-101.pdf')}";`,
    `open ${unix('Users', 'jdoe', 'Desktop', 'set.pdf')}`,
    `link-arg=${windows('/', 'Users', 'jdoe', 'src', 'test.res')}`,
    `let p = r"${windows('\\', 'Users', 'jdoe', 'AppData', 'Local')}";`,
    `'${windows('\\\\', 'Users', 'jdoe', 'Desktop', 'quote.pdf')}'`,
    windows('\\', 'users', 'JDoe'),
    unix('home', 'j-doe_2'),
    // A stand-in earlier on the line does not hide a real name after it.
    `${unix('home', 'u', 'a.pdf')} ${unix('home', 'jdoe', 'a.pdf')}`,
  ]) assert.equal(personalTrace(line), 'home folder path', line);
});

test('stand-in users and other folders pass', () => {
  for (const line of [
    unix('home', 'u', 'plans', 'A-101.pdf'),
    unix('home', 'sam', '.config', 'Code'),
    unix('Users', 'sam', 'Library'),
    unix('home', 'a.pdf'),
    windows('\\', 'Users', 'x', 'AppData', 'Local'),
    windows('\\', 'users', 'A', 'appdata'),
    windows('\\', 'Users', 'O\'Neil', 'AppData'),
    windows('\\\\', 'Users', 'iemand', 'AppData'),
    windows('/', 'Users', 'reviewer', 'AppData'),
    windows('\\', 'Program Files', 'Reader'),
    windows('/', 'drawings', 'a.pdf'),
    'Left/Right/Home/End stay with the text box',
    '$HOME/.local/state and ~/Documents',
    `${unix('home')}/\${user}/plans`,
    '',
  ]) assert.equal(personalTrace(line), '', line);
});

test('machine names are found by fingerprint, whole and in any case', () => {
  assert.ok(MACHINE_NAMES.length > 0);
  for (const row of MACHINE_NAMES) assert.match(row[0], /^[0-9a-f]{16}$/);
  // The same finder over a made-up table: the real names are not written here.
  const finder = termFinder([[fingerprint('examplehost'), 11], [fingerprint('lab-pc'), 6, 3]]);
  assert.equal(finder('scp build.tar ExampleHost:/srv'), true);
  assert.equal(finder('runs-on: lab-pc'), true);
  assert.equal(finder('collab-pc'), false);
  assert.equal(finder('lab-pcs'), false);
  assert.equal(personalTrace('scp build.tar examplehost:/srv'), '');
});

test('this file and the verifier pass their own check', () => {
  for (const name of ['./personal-trace.test.mjs', './community-export-verify.mjs']) {
    const lines = readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8').split('\n');
    lines.forEach((line, index) => assert.equal(personalTrace(line), '', `${name}:${index + 1}`));
  }
});
