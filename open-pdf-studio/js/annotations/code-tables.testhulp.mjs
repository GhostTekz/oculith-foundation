// Made-up code tables for the tests. Every value is invented by the simple
// formulas below: near enough to real wire and conduit for the checks to
// behave as they do on a job, and not one taken from a code book. Never put
// a real table's values in a test.
import { SECTIONS, parsePack, setCodeTables } from './code-tables.js';

const r3 = (v) => Math.round(v * 1000) / 1000;
const circle = (d) => (Math.PI / 4) * d * d;

const TRADE_IN = { '1/2': 0.5, '3/4': 0.75, 1: 1, '1-1/4': 1.25, '1-1/2': 1.5, 2: 2, '2-1/2': 2.5, 3: 3, '3-1/2': 3.5, 4: 4 };
const WALL_SHARE = { emt: 1, imc: 0.97, rmc: 0.94, pvc40: 0.9, pvc80: 0.75, fmc: 0.95, lfmc: 0.93 };
const gaugeOf = (s) => (s.includes('/') ? 1 - Number(s[0]) : Number(s));
const cmilOf = (s) => (Number(s) >= 250 ? Number(s) * 1000 : (5 * 92 ** ((36 - gaugeOf(s)) / 39)) ** 2);
const strand = (s) => (Math.sqrt(cmilOf(s)) / 1000) * 1.14;
const SIZES = SECTIONS.conductor_areas.fields.size.allowed;
const BUILDING = SIZES.slice(SIZES.indexOf('14'));
const COMPACT_SIZES = SIZES.slice(SIZES.indexOf('8')).filter((s) => s !== '3' && s !== '800');
const WALL_IN = { thhn: 0.02, xhhw: 0.03, tw: 0.035, thw: 0.036, rhh_rhw_nocover: 0.05, rhh_rhw: 0.07 };
const wire = (s, wall) => r3(circle(strand(s) + 2 * wall * (1 + strand(s))));

const steps = (load, list) => list.map(([from_va, percent]) => ({ load, from_va, percent }));
const HP = SECTIONS.motor_fla.fields.hp.allowed;
const hpOf = (s) => s.split('-').reduce((n, p) => n + (p.includes('/') ? Number(p.split('/')[0]) / Number(p.split('/')[1]) : Number(p)), 0);
const r1 = (v) => Math.round(v * 10) / 10;

const RAW = {
  format: 'oculith-table-pack', version: 1, edition: 'TEST 2000', title: 'Made-up tables', prepared_by: 'Spark Electric', notes: null,
  raceway_areas: { table: 'Made up', rows: Object.entries(WALL_SHARE).flatMap(([raceway, share]) => Object.entries(TRADE_IN)
    .map(([trade_size, d]) => ({ raceway, trade_size, area_in2: r3(circle(d + 0.11) * share) }))) },
  conductor_areas: { table: 'Made up', rows: [
    ...Object.entries(WALL_IN).flatMap(([insulation, wall]) => BUILDING.map((size) => ({ insulation, size, area_in2: wire(size, wall) }))),
    ...SIZES.map((size) => ({ insulation: 'bare', size, area_in2: r3(circle(strand(size))) })),
  ] },
  compact_conductor_areas: { table: 'Made up', rows: Object.entries({ rhh: 'rhh_rhw_nocover', thw: 'thw', thhn: 'thhn', xhhw: 'xhhw' })
    .flatMap(([insulation, k]) => COMPACT_SIZES.map((size) => ({ insulation, size, area_in2: r3(wire(size, WALL_IN[k]) * 0.86) }))) },
  motor_fla: { table: 'Made up', rows: HP.flatMap((hp) => {
    const n = hpOf(hp);
    return [
      ...[208, 230, 460, 575].filter((v) => n <= 200 || v > 230).map((volts) => ({ phase: 3, hp, volts, amps: r1((n * 640) / volts + 0.4) })),
      ...(n <= 10 ? [115, 208, 230].map((volts) => ({ phase: 1, hp, volts, amps: r1((n * 1100) / volts + 1.3) })) : []),
    ];
  }) },
  small_conductor_ocpd: { table: 'Made up', rows: [['cu', '14', 16], ['cu', '12', 22], ['cu', '10', 32], ['al', '12', 17], ['al', '10', 27]]
    .map(([metal, size, amps]) => ({ metal, size, amps })) },
  demand_steps: { table: 'Made up', rows: [
    ...steps('dwelling', [[0, 100], [5000, 60], [90000, 30]]), ...steps('hospital', [[0, 80], [60000, 55]]),
    ...steps('hotel', [[0, 70], [25000, 60], [90000, 45]]), ...steps('warehouse', [[0, 100], [10000, 70]]),
    ...steps('receptacle', [[0, 100], [8000, 60]]),
  ] },
  kitchen_demand: { table: 'Made up', rows: [[1, 100], [3, 95], [4, 85], [5, 75], [6, 60]].map(([units_min, percent]) => ({ units_min, percent })) },
};

const read = parsePack(JSON.stringify(RAW));
if (!read.ok) throw new Error(read.errors.join('\n'));
export const TEST_PACK = read.pack;

/** Load the made-up tables (all of them, or only `sections`), and unload them. */
export function loadTestTables(...sections) {
  const pack = sections.length ? { ...TEST_PACK } : TEST_PACK;
  if (sections.length) for (const id of Object.keys(SECTIONS)) if (!sections.includes(id)) delete pack[id];
  setCodeTables({ pack, loadedAt: '2000-01-01T00:00:00.000Z' });
}
export const unloadTestTables = () => setCodeTables(null);

const rowOf = (id, match) => TEST_PACK[id].rows.find((r) => Object.entries(match).every(([k, v]) => r[k] === v));
/** The made-up inside area of a conduit, and area of a conductor by its insulation key. */
export const testConduit = (raceway, trade_size) => rowOf('raceway_areas', { raceway, trade_size }).area_in2;
export const testWire = (size, insulation = 'thhn', table = 'conductor_areas') => rowOf(table, { size, insulation }).area_in2;
export const testMotor = (phase, hp, volts) => rowOf('motor_fla', { phase, hp, volts }).amps;
