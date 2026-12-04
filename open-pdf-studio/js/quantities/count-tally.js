// The count tally (components/field/CountTallyPanel.jsx): the counts of a
// drawing per category, on this page or in the whole document, with the
// markup "−" removes (the last one placed). Categories come from the counts
// themselves, so a reopened drawing lists its categories even before the
// session knows them. Pure: node tests run it.

/**
 * Rows: [{ id, name, color, markerStyle, symbolId, count, last }] sorted by
 * name; `last` is the most recently numbered count (what "−" removes).
 * options: { categories: session categories, page: number | null (whole
 * document), nameOf(count) for a count whose category is unknown,
 * include: ids to list even at zero (the active category) }.
 */
export function tallyRows(annotations, { categories = [], page = null, nameOf = () => 'Count', include = [] } = {}) {
  const byId = new Map();
  for (const c of categories) byId.set(c.id, c);
  const rows = new Map();
  const ensure = (id, sample) => {
    if (!rows.has(id)) {
      const cat = byId.get(id);
      rows.set(id, {
        id,
        name: cat?.name || (sample ? nameOf(sample) : id),
        color: cat?.color || sample?.color || '#e11d48',
        markerStyle: cat?.markerStyle || sample?.markerStyle || 'dot',
        symbolId: cat?.symbolId || sample?.symbolId,
        count: 0,
        last: null,
      });
    }
    return rows.get(id);
  };
  for (const a of annotations || []) {
    if (a?.type !== 'count') continue;
    if (page !== null && a.page !== page) continue;
    const row = ensure(a.categoryId || '', a);
    row.count += 1;
    const n = Number(a.number) || 0;
    if (!row.last || n >= (Number(row.last.number) || 0)) row.last = a;
  }
  for (const id of include) if (id && byId.has(id)) ensure(id, null);
  return [...rows.values()].sort((x, y) => x.name.localeCompare(y.name));
}

export const tallyTotal = (rows) => rows.reduce((s, r) => s + r.count, 0);
