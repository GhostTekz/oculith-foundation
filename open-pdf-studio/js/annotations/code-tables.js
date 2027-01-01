// A company's own code tables (docs/reference/editor/code-tables.md). The app
// ships none of the tables listed here. A company enters the values it needs
// from its own licensed code book in a JSON file, the same file the field
// calculators read, and loads it here; until then a conduit fill is an
// estimate from manufacturers' published dimensions (conduit-fill.js).
//
// Format `oculith-table-pack` version 1: a header (format, version, edition,
// title, prepared_by, notes) and optional sections, each { table, rows }. A
// row whose values are all null is not filled in and is skipped; a section
// without a filled row counts as absent. An error names the section, the row
// and the field. A section this program doesn't know is left out and named,
// so one file works in programs that use different tables.
//
// Sections belong to a set, a publication with its own edition. The editor has
// the electrical code; an add-on registers others (registerTableSet), whose
// edition is `<set>_edition` in a file that holds more than one set. A file
// with `test_data: true` holds made-up numbers: its edition says so wherever
// it is shown.
//
// The loaded tables are module state: solid/stores/codeTablesStore.js keeps
// them in the preferences and tells the panels when they change. Pure and
// without imports, so node tests it.

export const PACK_FORMAT = 'oculith-table-pack';
export const PACK_VERSION = 1;
/** The largest file read as code tables. */
export const MAX_PACK_BYTES = 2 * 1024 * 1024;

const SIZES = ['18', '16', '14', '12', '10', '8', '6', '4', '3', '2', '1', '1/0', '2/0', '3/0', '4/0',
  '250', '300', '350', '400', '500', '600', '700', '750', '800', '900', '1000'];
const TRADE = ['3/8', '1/2', '3/4', '1', '1-1/4', '1-1/2', '2', '2-1/2', '3', '3-1/2', '4', '5', '6'];
const RACEWAYS = ['emt', 'imc', 'rmc', 'pvc40', 'pvc80', 'fmc', 'lfmc', 'ent', 'lfnc_a', 'lfnc_b', 'type_a', 'eb'];
// rhh_rhw: with outer covering; rhh_rhw_nocover: without; bare: a bare stranded conductor.
const INSULATIONS = ['thhn', 'xhhw', 'rhh_rhw', 'rhh_rhw_nocover', 'thw', 'tw', 'bare'];
const COMPACT = ['rhh', 'thw', 'thhn', 'xhhw'];
const METALS = ['cu', 'al'];
const BOX_SIZES = ['18', '16', '14', '12', '10', '8', '6'];
const SMALL_SIZES = ['18', '16', '14', '12', '10'];
const MOTOR_HP = ['1/6', '1/4', '1/3', '1/2', '3/4', '1', '1-1/2', '2', '3', '5', '7-1/2', '10', '15', '20', '25',
  '30', '40', '50', '60', '75', '100', '125', '150', '200', '250', '300', '350', '400', '450', '500'];
const MOTOR_VOLTS = [110, 115, 120, 200, 208, 220, 230, 240, 440, 460, 480, 550, 575, 600, 2300, 4000, 4160];
const DEMAND_LOADS = ['dwelling', 'hospital', 'hotel', 'warehouse', 'receptacle'];

const key = (allowed, dflt) => ({ kind: 'key', allowed, dflt });
const value = (unit, max) => ({ kind: 'value', unit, max });
const bound = (unit, min, max, integer = false) => ({ kind: 'bound', unit, min, max, integer });
const optional = (unit, min, max) => ({ kind: 'optional', unit, min, max, integer: true });
/** Any number, zero and below too; null is a value not filled in. */
export const numberField = (unit, min, max) => ({ kind: 'number', unit, min, max });
export const keyField = key;
export const nameField = (hint) => ({ kind: 'name', hint });
const section = (title, fields, keys, values, use) => Object.freeze({ set: 'code', title, fields, keys, values, use });
const CALCULATORS = 'The field calculators';

/** The sets: title, and for a registered one what must hold for the whole file (`check(sections, errors, header)`). */
export const TABLE_SETS = { code: { title: 'Electrical code' } };

/**
 * The sections a file may hold: set, title, fields, the fields that identify a
 * row, those that hold its values and what they are used for. `whole`: every
 * row and value must be there (but the fields in `blankOk`), or the section is refused.
 */
export const SECTIONS = {
  raceway_areas: section('Raceway areas (Chapter 9, Table 4)',
    { raceway: key(RACEWAYS), trade_size: key(TRADE), area_in2: value('in²', 50) }, ['raceway', 'trade_size'], ['area_in2'], 'Conduit fill and the size a conduit needs'),
  conductor_areas: section('Conductor areas (Chapter 9, Table 5)',
    { insulation: key(INSULATIONS), size: key(SIZES), area_in2: value('in²', 5) }, ['insulation', 'size'], ['area_in2'], 'Conduit fill and the size a conduit needs'),
  compact_conductor_areas: section('Compact conductor areas (Chapter 9, Table 5A)',
    { insulation: key(COMPACT), size: key(SIZES), area_in2: value('in²', 5) }, ['insulation', 'size'], ['area_in2'], 'Fill with compact conductors'),
  conductor_resistance: section('Conductor resistance (Chapter 9, Table 8)',
    { metal: key(METALS), size: key(SIZES), stranding: key(['stranded', 'solid'], 'stranded'), coating: key(['uncoated', 'coated'], 'uncoated'),
      ohms_per_kft: value('Ω per 1000 ft', 20) }, ['metal', 'size', 'stranding', 'coating'], ['ohms_per_kft'], CALCULATORS),
  conductor_impedance: section('AC resistance and reactance (Chapter 9, Table 9)',
    { metal: key(METALS), size: key(SIZES), conduit: key(['pvc', 'aluminum', 'steel']), ac_ohms_per_kft: value('Ω per 1000 ft', 20),
      xl_ohms_per_kft: value('Ω per 1000 ft', 1) }, ['metal', 'size', 'conduit'], ['ac_ohms_per_kft', 'xl_ohms_per_kft'], CALCULATORS),
  support_spacing: section('Conduit support spacing (the support section of each conduit article)',
    { raceway: key(RACEWAYS), trade_size: key(TRADE), spacing_ft: value('ft', 100) }, ['raceway', 'trade_size'], ['spacing_ft'], 'Supports and straps of conduit'),
  box_allowances: section('Box fill allowances (Table 314.16(B))',
    { size: key(BOX_SIZES), volume_in3: value('in³', 20) }, ['size'], ['volume_in3'], CALCULATORS),
  box_volumes: section('Box volumes (Table 314.16(A))',
    { box: { kind: 'name' }, volume_in3: value('in³', 1000), ...Object.fromEntries(BOX_SIZES.map((s) => [`max_${s}`, optional('conductors', 0, 200)])) },
    ['box'], ['volume_in3'], CALCULATORS),
  ampacity: section('Ampacity (Table 310.16)',
    { metal: key(METALS), size: key(SIZES), temp_c: key([60, 75, 90]), amps: value('A', 2000) }, ['metal', 'size', 'temp_c'], ['amps'], CALCULATORS),
  ampacity_temp_correction: section('Ambient temperature correction (Table 310.15(B)(1))',
    { ambient_max_c: bound('°C', -50, 150), factor_60: value('×', 2), factor_75: value('×', 2), factor_90: value('×', 2) },
    ['ambient_max_c'], ['factor_60', 'factor_75', 'factor_90'], CALCULATORS),
  ampacity_adjustment: section('More than three conductors (Table 310.15(C)(1))',
    { conductors_min: bound('conductors', 1, 1000, true), conductors_max: optional('conductors', 1, 1000), percent: value('%', 100) },
    ['conductors_min'], ['percent'], CALCULATORS),
  motor_fla: section('Motor full-load current (Tables 430.248 and 430.250)',
    { phase: key([1, 3]), hp: key(MOTOR_HP), volts: key(MOTOR_VOLTS), amps: value('A', 5000) }, ['phase', 'hp', 'volts'], ['amps'], 'A motor’s current by its horsepower'),
  small_conductor_ocpd: section('Small conductor overcurrent protection (240.4(D))',
    { metal: key(METALS), size: key(SMALL_SIZES), amps: value('A', 100) }, ['metal', 'size'], ['amps'], 'Breakers against small wire'),
  demand_steps: section('Lighting and receptacle demand (Tables 220.42 and 220.44)',
    { load: key(DEMAND_LOADS), from_va: bound('VA', 0, 1e9), percent: value('%', 100) }, ['load', 'from_va'], ['percent'], 'Lighting and receptacle demand'),
  kitchen_demand: section('Kitchen equipment demand (Table 220.56)',
    { units_min: bound('units', 1, 1000, true), percent: value('%', 100) }, ['units_min'], ['percent'], 'Kitchen equipment demand'),
};
export const SECTION_IDS = Object.keys(SECTIONS);
const HEADER_TEXT = ['title', 'prepared_by', 'notes'];
const HEADER = ['format', 'version', 'edition', ...HEADER_TEXT, 'checked_by', 'test_data'];
const isHeader = (k) => HEADER.includes(k) || /^[a-z]+(?:_[a-z]+)*_edition$/.test(k);

/** Add a set of tables an add-on uses: { title, check }, and its sections by id. */
export function registerTableSet(set, { title, check }, sections) {
  TABLE_SETS[set] = { title, check };
  for (const [id, spec] of Object.entries(sections)) {
    if (Object.hasOwn(SECTIONS, id) && SECTIONS[id].set !== set) throw new Error(`Section ${id} is there already`);
    if (!SECTION_IDS.includes(id)) SECTION_IDS.push(id);
    SECTIONS[id] = Object.freeze({ ...spec, set });
  }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (a) => a.map((x) => (typeof x === 'string' ? `"${x}"` : String(x))).join(', ');
const quoted = (v) => (typeof v === 'string' ? ' (write it without quotes)' : '');
const numberIn = (v, f) => typeof v === 'number' && Number.isFinite(v) && (!f.integer || Number.isInteger(v)) && v >= f.min && v <= f.max;

/** One field of a row: { value } or { error }. */
function readField(name, f, v, filled) {
  if (f.kind === 'key') {
    if (v === undefined && f.dflt !== undefined) return { value: f.dflt };
    return f.allowed.includes(v) ? { value: v } : { error: `${name} ${JSON.stringify(v ?? null)} is not one of ${list(f.allowed)}.` };
  }
  if (f.kind === 'name') return typeof v === 'string' && v.trim() ? { value: v.trim() } : { error: `${name} must be a non-empty name.` };
  if (f.kind === 'value') {
    if (v === null) return { value: null };
    if (v === undefined) return { error: `missing ${name} (use null for a value not filled in).` };
    if (typeof v !== 'number' || !Number.isFinite(v)) return { error: `${name} must be a number in ${f.unit}${quoted(v)}.` };
    return v > 0 && v <= f.max ? { value: v } : { error: `${name} ${v} is out of range (more than 0, at most ${f.max} ${f.unit}).` };
  }
  if (f.kind === 'number' && v === undefined) return { error: `missing ${name} (use null for a value not filled in).` };
  if (f.kind === 'number' && v === null) return { value: null };
  if (v === null || v === undefined) {
    if (f.kind === 'optional') return { value: v };
    return filled ? { error: `${name} is needed when the row has values (a number in ${f.unit}).` } : { value: null };
  }
  return numberIn(v, f) ? { value: v }
    : { error: `${name} must be a ${f.integer ? 'whole number' : 'number'} from ${f.min} to ${f.max} ${f.unit}${quoted(v)}.` };
}

function readSection(id, raw, errors) {
  const spec = SECTIONS[id];
  if (!isObj(raw) || !Array.isArray(raw.rows)) { errors.push(`${id}: must be an object with "table" and a list of "rows".`); return null; }
  for (const k of Object.keys(raw)) if (k !== 'table' && k !== 'rows') errors.push(`${id}: unknown field "${k}" (only "table" and "rows").`);
  if (raw.table != null && typeof raw.table !== 'string') errors.push(`${id}: "table" must be text.`);
  const seen = new Set();
  const rows = [];
  raw.rows.forEach((row, i) => {
    const at = `${id} row ${i + 1}`;
    if (!isObj(row)) { errors.push(`${at}: must be an object.`); return; }
    const before = errors.length;
    const filled = spec.values.some((f) => row[f] != null);
    for (const k of Object.keys(row)) if (!Object.hasOwn(spec.fields, k)) errors.push(`${at}: unknown field "${k}" (expected ${list(Object.keys(spec.fields))}).`);
    const out = {};
    for (const [name, f] of Object.entries(spec.fields)) {
      const r = readField(name, f, row[name], filled);
      if (r.error) errors.push(`${at}: ${r.error}`); else if (r.value !== undefined) out[name] = r.value;
    }
    if (errors.length > before || (!filled && spec.keys.some((k) => out[k] === null))) return;
    const k = spec.keys.map((f) => String(out[f]).toLowerCase()).join(' / ');
    if (seen.has(k)) { errors.push(`${at}: duplicate ${spec.keys.join(' + ')} ${k}.`); return; }
    seen.add(k);
    if (!filled) return;
    if (spec.whole) for (const f of spec.values) if (out[f] === null && !spec.blankOk?.(f, out)) errors.push(`${at}: ${f} is blank (write 0 for a zero).`);
    rows.push(out);
  });
  if (!rows.length) return null;
  if (spec.whole) missingRows(id, rows, errors);
  if (id === 'ampacity_adjustment') checkRanges(rows, errors);
  if (id === 'demand_steps') {
    for (const load of new Set(rows.map((r) => r.load))) {
      if (!rows.some((r) => r.load === load && r.from_va === 0)) errors.push(`demand_steps: "${load}" needs a row from 0 VA.`);
    }
  }
  if (id === 'kitchen_demand' && !rows.some((r) => r.units_min === 1)) errors.push('kitchen_demand: needs a row from 1 unit.');
  return { table: typeof raw.table === 'string' ? raw.table : spec.title, rows };
}

/** A whole section has every row its keys can name. */
function missingRows(id, rows, errors) {
  const spec = SECTIONS[id];
  if (spec.keys.some((k) => spec.fields[k].kind !== 'key')) return;
  const have = new Set(rows.map((r) => spec.keys.map((k) => r[k]).join(' / ')));
  const all = spec.keys.reduce((acc, k) => acc.flatMap((a) => spec.fields[k].allowed.map((v) => [...a, v])), [[]]).map((a) => a.join(' / '));
  const missing = all.filter((k) => !have.has(k));
  if (missing.length) errors.push(`${id}: no values for ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''}. This table is used whole.`);
}

/** The adjustment rows as ranges: none overlapping, only the last one open-ended. */
function checkRanges(rows, errors) {
  const sorted = [...rows].sort((a, b) => a.conductors_min - b.conductors_min);
  sorted.forEach((r, i) => {
    const next = sorted[i + 1];
    const at = `ampacity_adjustment row from ${r.conductors_min}`;
    if (typeof r.conductors_max === 'number') {
      if (r.conductors_max < r.conductors_min) errors.push(`${at}: conductors_max ${r.conductors_max} is below conductors_min.`);
      else if (next && r.conductors_max >= next.conductors_min) errors.push(`${at}: conductors_max ${r.conductors_max} overlaps the row from ${next.conductors_min}.`);
    } else if (r.conductors_max === null && next) errors.push(`${at}: conductors_max is null ("and above"), but a row from ${next.conductors_min} follows.`);
  });
}

/** What a header key other than the known ones is: a section for another program ('skip'), or a mistake. */
const isOtherSection = (k, v) => /^[a-z][a-z0-9_]*$/.test(k) && isObj(v) && Array.isArray(v.rows);

/**
 * Check a parsed file: { ok: true, pack, skipped } or { ok: false, errors },
 * every problem at once. `skipped`: the sections this program has no use for.
 */
export function validatePack(raw) {
  if (!isObj(raw)) return { ok: false, errors: ['The file does not hold code tables (expected a JSON object).'] };
  if (raw.format !== PACK_FORMAT) return { ok: false, errors: [`"format" must be "${PACK_FORMAT}" (found ${JSON.stringify(raw.format ?? null)}).`] };
  const errors = [];
  const skipped = [];
  if (raw.version !== PACK_VERSION) errors.push(`"version" ${JSON.stringify(raw.version ?? null)} is not supported: this app reads version ${PACK_VERSION}.`);
  for (const k of Object.keys(raw)) {
    if (isHeader(k) || SECTION_IDS.includes(k)) continue;
    if (isOtherSection(k, raw[k])) skipped.push(k);
    else errors.push(`Unknown section "${k}" (expected ${list(SECTION_IDS)}).`);
  }
  const edition = typeof raw.edition === 'string' ? raw.edition.trim() : '';
  if (!edition) errors.push('"edition" is required: the code edition the values were read from.');
  const pack = { format: PACK_FORMAT, version: PACK_VERSION, edition };
  for (const k of HEADER_TEXT) {
    if (raw[k] != null && typeof raw[k] !== 'string') errors.push(`"${k}" must be text or null.`);
    pack[k] = typeof raw[k] === 'string' ? raw[k].trim() || null : null;
  }
  // Anything but a clear "no" to test_data is not taken for real values.
  if (raw.test_data != null && typeof raw.test_data !== 'boolean') errors.push('"test_data" must be true or false.');
  if (raw.test_data === true) pack.test_data = true;
  for (const k of Object.keys(raw)) {
    if (k !== 'checked_by' && (HEADER.includes(k) || !isHeader(k))) continue;
    if (raw[k] != null && typeof raw[k] !== 'string') errors.push(`"${k}" must be text or null.`);
    else if (raw[k]?.trim()) pack[k] = raw[k].trim();
  }
  for (const id of SECTION_IDS) {
    if (raw[id] == null) continue;
    const s = readSection(id, raw[id], errors);
    if (s) pack[id] = s;
  }
  const sets = setsIn(pack);
  for (const set of sets) {
    if (sets.length > 1 && set !== 'code' && !pack[`${set}_edition`]) errors.push(`"${set}_edition" is required: the edition of the ${TABLE_SETS[set].title} tables in this file.`);
    TABLE_SETS[set].check?.(pack, errors);
  }
  if (!errors.length && !sets.length) errors.push('The file has no values: fill in at least one row of one section.');
  return errors.length ? { ok: false, errors } : { ok: true, pack, skipped };
}

/** The sets a checked file has tables of. */
export const setsIn = (pack) => Object.keys(TABLE_SETS).filter((set) => SECTION_IDS.some((id) => SECTIONS[id].set === set && pack?.[id]));

/** A checked file taken apart: { set: a file with that set's tables and its own edition }. */
export function splitPack(pack) {
  const sections = (set) => Object.fromEntries(SECTION_IDS.filter((id) => SECTIONS[id].set === set && pack[id]).map((id) => [id, pack[id]]));
  const head = Object.fromEntries(Object.entries(pack).filter(([k]) => HEADER.includes(k)));
  return Object.fromEntries(setsIn(pack).map((set) => [set, { ...head, edition: (set !== 'code' && pack[`${set}_edition`]) || pack.edition, ...sections(set) }]));
}

/** Check tables that came from a newer program: anything this one doesn't know is left out instead of refused. */
export function validateKnown(raw) {
  if (!isObj(raw)) return validatePack(raw);
  return validatePack(Object.fromEntries(Object.entries(raw).filter(([k]) => isHeader(k) || SECTION_IDS.includes(k))));
}

/** Check the text of a file. */
export function parsePack(text) {
  let raw;
  try { raw = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, errors: [`The file is not valid JSON: ${e.message}`] }; }
  return validatePack(raw);
}

/** Every combination of a section's keys, its values null; one unfilled row for a section whose keys are typed. */
function blankRows(spec) {
  let rows = [{}];
  for (const [name, f] of Object.entries(spec.fields)) {
    // A choice that doesn't tell rows apart starts at its first value.
    if (f.kind === 'key' && !spec.keys.includes(name)) rows = rows.map((r) => ({ ...r, [name]: f.allowed[0] }));
    else rows = f.kind === 'key' ? rows.flatMap((r) => f.allowed.map((v) => ({ ...r, [name]: v })))
      : rows.map((r) => ({ ...r, [name]: f.kind === 'name' ? f.hint || 'name of the box' : null }));
  }
  return rows;
}

/** A blank file to fill in from the code book: every section, no value. */
export function blankPack() {
  const others = Object.keys(TABLE_SETS).filter((set) => set !== 'code');
  return {
    format: PACK_FORMAT, version: PACK_VERSION, edition: '', ...Object.fromEntries(others.map((set) => [`${set}_edition`, null])),
    title: null, prepared_by: null, ...(others.length ? { checked_by: null } : {}),
    notes: 'Fill in each value from your own licensed copy of the code book, or leave it null. No code table comes with the app.',
    ...Object.fromEntries(SECTION_IDS.map((id) => [id, { table: SECTIONS[id].title, rows: blankRows(SECTIONS[id]) }])),
  };
}

/** The filled sections of a file: [{ id, title, rows }]. */
export function packSummary(pack) {
  return SECTION_IDS.filter((id) => pack?.[id]).map((id) => ({ id, title: SECTIONS[id].title, rows: pack[id].rows.length }));
}

// ── The loaded tables ───────────────────────────────────────────────────────

/** Said wherever made-up tables are named. */
export const TEST_LABEL = 'TEST DATA, not real';

let loaded = {};
let index = new Map();

/** A stored entry ({ pack, loadedAt }) checked again, or null. */
export function readStored(entry) {
  if (!isObj(entry)) return null;
  const r = validatePack(entry.pack);
  if (!r.ok || typeof entry.loadedAt !== 'string') return null;
  return { pack: r.pack, loadedAt: entry.loadedAt, ...(typeof entry.by === 'string' ? { by: entry.by } : {}), ...(isObj(entry.sets) ? { sets: entry.sets } : {}) };
}

/** Use `entries` ({ pack, loadedAt }, checked; one, or a list whose later ones go first per set) from now on; null for none. */
export function setCodeTables(entries) {
  loaded = {};
  index = new Map();
  for (const entry of [entries].flat()) {
    if (!entry) continue;
    // One file for several sets can say who loaded each, and when.
    const { sets, ...rest } = entry;
    for (const [set, pack] of Object.entries(splitPack(entry.pack))) loaded[set] = { ...rest, ...sets?.[set], pack };
  }
  for (const { pack } of Object.values(loaded)) {
    for (const id of SECTION_IDS) if (pack[id]) index.set(id, new Map(pack[id].rows.map((r) => [SECTIONS[id].keys.map((k) => r[k]).join('|'), r])));
  }
}

/** The loaded tables of a set, { pack, loadedAt }, or null. */
export const codeTables = (set = 'code') => loaded[set] || null;
/** Whether the tables of a set are made up (`test_data`): nothing worked out from them is real. */
export const isTestData = (set = 'code') => loaded[set]?.pack.test_data === true;
/** The edition of the loaded tables of a set, or ''; made-up tables say so. */
export const codeEdition = (set = 'code') => (loaded[set] ? `${isTestData(set) ? `${TEST_LABEL}: ` : ''}${loaded[set].pack.edition}` : '');
/** Put after a figure worked out from the code tables: ' (TEST DATA, not real)', or ''. */
export const testMark = (set = 'code') => (isTestData(set) ? ` (${TEST_LABEL})` : '');
/** Whether the loaded tables have section `id`. */
export const hasTable = (id) => index.has(id);
/** The rows of section `id` ([] when it is not loaded). */
export const tableRows = (id) => loaded[SECTIONS[id]?.set]?.pack[id]?.rows || [];
/** The row of section `id` with these keys (in the section's key order), or null. */
export const tableRow = (id, ...keys) => index.get(id)?.get(keys.join('|')) ?? null;

/** Every set with every table it can have: [{ set, title, entry, sections: [{ id, title, use, rows }] }]; `rows` 0: missing. */
export const tableStatus = () => Object.entries(TABLE_SETS).map(([set, { title }]) => ({ set, title, entry: codeTables(set),
  sections: SECTION_IDS.filter((id) => SECTIONS[id].set === set).map((id) => ({ id, title: SECTIONS[id].title, use: SECTIONS[id].use, rows: tableRows(id).length })) }));
