// The name of a sheet as the Sheets panel and Go to Sheet show it: the
// drawing set's sheet number and title ("E-101 Lighting Plan Level 1"),
// else the PDF page label ("E-101"), else "Page N". Used by the punch
// report and the Issues list.

const key = (v) => String(v ?? '').trim().replaceAll('\\', '/').toLocaleLowerCase();
const clean = (v) => String(v ?? '').trim();

/**
 * One page's name. register: the drawing set's sheets ([{ label, title,
 * filePath, page }]); labels: the PDF page labels; pageN(page) the fallback.
 */
export function sheetNameOf({ register = [], filePath = '', labels = null, page, pageN = (p) => `Page ${p}` }) {
  const sheet = filePath ? register.find((s) => key(s.filePath) === key(filePath) && Number(s.page) === page) : null;
  const number = clean(sheet?.label);
  const title = clean(sheet?.title);
  if (number || title) return [number, title].filter(Boolean).join(' ');
  const label = clean(labels?.[page - 1]);
  if (label && label !== String(page)) return label;
  return pageN(page);
}

/** A namer for one document (page -> name). */
export function makeSheetNamer({ register = [], filePath = '', labels = null, pageN }) {
  const cache = new Map();
  return (page) => {
    if (!cache.has(page)) cache.set(page, sheetNameOf({ register, filePath, labels, page, pageN }));
    return cache.get(page);
  };
}

/** The namer for an open document: its page labels and the drawing set. */
export async function sheetNamerForDocument(doc, pageN) {
  let labels = null;
  try { labels = doc?.pdfDoc?.getPageLabels ? await doc.pdfDoc.getPageLabels() : null; } catch { labels = null; }
  let register = [];
  try {
    const { sheetRegister } = await import('../solid/stores/sheetRegisterStore.js');
    register = sheetRegister()?.sheets || [];
  } catch { register = []; }
  return makeSheetNamer({ register, filePath: doc?.filePath || '', labels, pageN });
}
