import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SECTION_IDS, blankPack, codeEdition, codeTables, hasTable, isTestData, packSummary, parsePack, readStored, setCodeTables, tableRow, tableRows, testMark, validatePack,
} from './code-tables.js';
import { TEST_PACK } from './code-tables.testhulp.mjs';

const pack = (more) => ({ format: 'oculith-table-pack', version: 1, edition: 'TEST 2000', ...more });
const breakers = (...rows) => pack({ small_conductor_ocpd: { table: null, rows } });
const errors = (raw) => { const r = validatePack(raw); assert.equal(r.ok, false); return r.errors.join('\n'); };

test('the blank file holds no value, names every section and is not usable until a row is filled', () => {
  const blank = blankPack();
  assert.deepEqual(Object.keys(blank).filter((k) => SECTION_IDS.includes(k)), SECTION_IDS);
  for (const id of SECTION_IDS) {
    assert.ok(blank[id].rows.length > 0, id);
    for (const row of blank[id].rows) for (const [k, v] of Object.entries(row)) if (typeof v === 'number') assert.ok(['temp_c', 'phase', 'volts'].includes(k), `${id} ${k}: a number that is not a key`);
  }
  blank.edition = 'TEST 2000';
  assert.match(errors(blank), /no values/);
  blank.small_conductor_ocpd.rows[0].amps = 16;
  const r = parsePack(JSON.stringify(blank));
  assert.equal(r.ok, true, r.errors?.join('\n'));
  assert.deepEqual(packSummary(r.pack).map((s) => [s.id, s.rows]), [['small_conductor_ocpd', 1]]);
});

test('a wrong file is refused with what is wrong and where, every problem at once', () => {
  assert.match(parsePack('{').errors[0], /not valid JSON/);
  assert.match(errors([]), /does not hold code tables/);
  assert.match(errors({ format: 'other' }), /"format" must be/);
  assert.match(errors(pack({})), /no values/);
  assert.match(errors({ ...breakers({ metal: 'cu', size: '12', amps: 22 }), edition: ' ' }), /"edition" is required/);
  assert.match(errors({ ...breakers({ metal: 'cu', size: '12', amps: 22 }), version: 2 }), /version/);
  assert.match(errors(pack({ colours: {} })), /Unknown section "colours"/);
  assert.match(errors({ ...breakers({ metal: 'cu', size: '12', amps: 22 }), test_data: 'yes' }), /"test_data" must be true or false/);
  const many = errors(breakers({ metal: 'gold', size: '12', amps: 22 }, { metal: 'cu', size: '12', amps: '22' }, { metal: 'cu', size: '10', amps: -1 },
    { metal: 'cu', size: '14', amps: 16 }, { metal: 'cu', size: '14', amps: 17 }, { metal: 'al', size: '12' }, 'x'));
  assert.match(many, /row 1: metal "gold" is not one of/);
  assert.match(many, /row 2: amps must be a number in A \(write it without quotes\)/);
  assert.match(many, /row 3: amps -1 is out of range/);
  assert.match(many, /row 5: duplicate metal \+ size cu \/ 14/);
  assert.match(many, /row 6: missing amps/);
  assert.match(many, /row 7: must be an object/);
  // Keys of Object.prototype are unknown, not accepted.
  assert.match(errors(breakers({ metal: 'cu', size: '12', amps: 22, constructor: 1 })), /unknown field "constructor"/);
  assert.match(errors(JSON.parse('{"format":"oculith-table-pack","version":1,"edition":"T","__proto__":{"a":1}}')), /Unknown section "__proto__"/);
});

test('a table for another program is left out and named; the rest is used', () => {
  const r = validatePack({ ...breakers({ metal: 'cu', size: '12', amps: 22 }), other_edition: 'O 1', other_table: { table: null, rows: [{ a: 1 }] } });
  assert.deepEqual(r.skipped, ['other_table']);
  assert.equal(r.pack.other_table, undefined);
  assert.match(errors(pack({ other_table: { table: null, rows: [{ a: 1 }] } })), /no values/);
});

test('made-up tables say so wherever their edition or a mark is shown', () => {
  setCodeTables({ pack: validatePack({ ...TEST_PACK, test_data: true }).pack, loadedAt: 'x' });
  assert.equal(isTestData(), true);
  assert.match(codeEdition(), /^TEST DATA, not real: /);
  assert.match(testMark(), /TEST DATA/);
  setCodeTables({ pack: TEST_PACK, loadedAt: 'x' });
  assert.equal(testMark(), '');
  setCodeTables(null);
});

test('demand steps start at zero, and a kitchen table at one unit', () => {
  assert.match(errors(pack({ demand_steps: { table: null, rows: [{ load: 'hotel', from_va: 500, percent: 50 }] } })), /"hotel" needs a row from 0 VA/);
  assert.match(errors(pack({ kitchen_demand: { table: null, rows: [{ units_min: 3, percent: 95 }] } })), /from 1 unit/);
});

test('the loaded tables are looked up by their keys, and nothing is there without them', () => {
  setCodeTables({ pack: TEST_PACK, loadedAt: 'x' });
  assert.equal(codeEdition(), 'TEST 2000');
  assert.equal(hasTable('ampacity'), false);
  assert.equal(tableRow('small_conductor_ocpd', 'cu', '12').amps, 22);
  assert.equal(tableRow('small_conductor_ocpd', 'cu', '8'), null);
  setCodeTables(null);
  assert.equal(codeTables(), null);
  assert.equal(codeEdition(), '');
  assert.equal(tableRow('small_conductor_ocpd', 'cu', '12'), null);
  assert.deepEqual(tableRows('small_conductor_ocpd'), []);
});

test('stored tables are checked again when read', () => {
  const kept = JSON.parse(JSON.stringify({ pack: TEST_PACK, loadedAt: '2000-01-01T00:00:00.000Z', confirmedAt: 'x' }));
  assert.deepEqual(readStored(kept).pack, TEST_PACK);
  kept.pack.small_conductor_ocpd.rows[0].amps = 'many';
  assert.equal(readStored(kept), null);
  assert.equal(readStored(null), null);
  assert.equal(readStored({ pack: TEST_PACK }), null);
});
