import { state, getActiveDocument } from '../core/state.js';
import { typedNumber } from '../core/typed-number.js';
import { createAnnotation, cloneAnnotation } from './factory.js';
import { storedCountCategoryId } from './count-category-ids.js';
import { recordBulkAdd } from '../core/undo-manager.js';
import { redrawAnnotations, redrawContinuous } from './rendering.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';
import { isTauri, isContentUri, readBinaryFile, writeBinaryFile, saveFileDialog, openFileDialog } from '../core/platform.js';
import { exportBaseName } from '../core/document-name.js';
import { isIssuePin, issueJson, parseIssueJson } from './issue-pin.js';
import i18next from '../i18n/config.js';
import { showMessage, refreshAnnotationLayers } from '../bridge.js';
import { ifcCategoryForParametric } from '../solid/data/ifcCategoryMap.js';
import { syncTwoPointGeometry } from '../symbols/two-point.js';
import { colorWithoutStroke } from './fill-utils.js';
import { colorToXFDF, xfdfColorToHex, randkleurAttribuut, randkleurUitAttribuut, vulkleurUitAttribuut } from './xfdf-kleur.js';
import { laagAttribuut, laagUitAttribuut } from './xfdf-laag.js';
import { assignLayer } from './annotatie-lagen.js';
import { validDurableMarkupId, uniqueDurableMarkupId } from './durable-markup-id.js';
import { addWithMeasurementRefresh } from './measurement-refresh.js';
import { areaOutline, areaRingsText, areaRingsFromText } from '../pdf/saver/area-arcs.js';

const tr = (key, defaultValue, vars = {}) => i18next.t(`xfdf.${key}`, { defaultValue, ...vars });

// Export annotations to XFDF XML format: the markups in the model of `doc`.
// On a set whose pages are read when shown that is the pages read so far;
// exportWholeDocumentToXFDF reads the others first.
export function exportToXFDF(doc = getActiveDocument()) {
  const annotations = doc?.annotations || [];
  if (annotations.length === 0) {
    showMessage(i18next.t('noAnnotationsToExport'));
    return;
  }

  // The drawing's own name (a content:// drawing's path ends in an opaque id).
  const fileName = doc?.fileName || (doc?.filePath ? doc.filePath.split(/[\\/]/).pop() : 'document.pdf');

  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  xml += '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n';
  xml += `  <f href="${escapeXml(fileName)}"/>\n`;
  xml += '  <annots>\n';

  for (const ann of annotations) {
    xml += annotationToXFDF(ann, doc);
  }

  xml += '  </annots>\n';
  xml += '</xfdf>\n';

  return xml;
}

/**
 * Every page's markups in the model of `doc`, before an export or an import
 * that must cover the whole document whatever pages were shown so far. The
 * pages left are read as when they are shown (pdf/loader.js readAllMarkups:
 * their annotation dictionaries, never a page's content or a render), with
 * the page count on the progress toast and a Cancel button. Resolves true
 * when every page is read. Otherwise nothing may be written or added, and
 * the user is told why: cancelled, or pages that could not be read.
 * @param {object} doc
 * @param {'export'|'import'} what
 */
async function everyPageRead(doc, what) {
  if (!doc?.pdfDoc) return true;
  // One read of a drawing at a time: a second export or import asked for
  // while it runs waits for the same read (and its Cancel).
  const running = wholeReads.get(doc);
  if (running) return running;
  const read = readEveryPage(doc, what).finally(() => { if (wholeReads.get(doc) === read) wholeReads.delete(doc); });
  wholeReads.set(doc, read);
  return read;
}
const wholeReads = new WeakMap(); // document -> Promise<boolean> of its read under way

async function readEveryPage(doc, what) {
  const { markupPagesState, readAllMarkups } = await import('../pdf/loader.js');
  const before = markupPagesState(doc);
  if (before.loaded >= before.total) return true;
  const progress = await import('../solid/stores/printProgressStore.js');
  const label = ({ loaded, total }) => tr('readingPages', 'Reading markups: page {{loaded}} of {{total}}', { loaded, total });
  const controller = new AbortController();
  progress.startPrintProgress(label(before), {
    actie: { label: i18next.t('cancel', { defaultValue: 'Cancel' }), uitvoeren: () => controller.abort() },
  });
  let result;
  try {
    result = await readAllMarkups(doc, {
      signal: controller.signal,
      onProgress: (now) => { if (!controller.signal.aborted) progress.updatePrintProgress(label(now), now.total ? now.loaded / now.total : 0); },
    });
  } catch (error) {
    console.warn('[xfdf] reading every page failed:', error?.message ?? error);
    result = { complete: false, cancelled: controller.signal.aborted, ...markupPagesState(doc) };
  }
  if (result.complete) {
    progress.sluitPrintProgress();
    return true;
  }
  if (result.cancelled) {
    // The Cancel button closed the toast.
    updateStatusMessage(what === 'export'
      ? tr('exportCancelled', 'Export cancelled: nothing was written.')
      : tr('importCancelled', 'Import cancelled: nothing was added.'));
    return false;
  }
  if (!state.documents.includes(doc)) {
    progress.sluitPrintProgress();
    return false;
  }
  const count = Math.max(1, result.total - result.loaded);
  progress.failPrintProgress(what === 'export'
    ? tr('exportUnread', 'The markups of {{count}} pages could not be read. Nothing was exported.', { count })
    : tr('importUnread', 'The markups of {{count}} pages could not be read. Nothing was imported.', { count }));
  return false;
}

/**
 * The XFDF of every page's markups of `doc`: the pages not read yet are read
 * first. Undefined when there is nothing to export, the read was cancelled
 * or a page could not be read (the user is told).
 */
export async function exportWholeDocumentToXFDF(doc = getActiveDocument()) {
  if (!(await everyPageRead(doc, 'export'))) return undefined;
  return exportToXFDF(doc);
}

// Export and save to file
export async function exportXFDFToFile() {
  const doc = getActiveDocument();
  const xml = await exportWholeDocumentToXFDF(doc);
  if (!xml) return;

  if (!isTauri()) {
    // Fallback: download as file in browser
    const blob = new Blob([xml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'annotations.xfdf';
    a.click();
    URL.revokeObjectURL(url);
    return;
  }

  // Beside the drawing on the desktop; on a tablet the user picks Share or
  // Save (mobile/share-actions.js), named after the drawing, not its URI.
  const { exportSink } = await import('../mobile/share-actions.js');
  const suggested = doc?.filePath && !isContentUri(doc.filePath)
    ? doc.filePath.replace(/\.pdf$/i, '') + '.xfdf'
    : `${exportBaseName(doc, 'annotations')}.xfdf`;
  const sink = await exportSink(suggested, [{ name: 'XFDF', extensions: ['xfdf'] }]);
  if (!sink) return;
  await sink.write(new TextEncoder().encode(xml));
  updateStatusMessage(i18next.t('xfdfExported', { defaultValue: 'Annotations exported to XFDF' }));
}

// Import annotations from XFDF file
export async function importXFDFFromFile() {
  if (!isTauri()) {
    showMessage(i18next.t('importRequiresTauri'));
    return;
  }

  const filePath = await openFileDialog(['xfdf', 'xml']);
  if (!filePath) return;

  const data = await readBinaryFile(filePath);
  const decoder = new TextDecoder();
  const xml = decoder.decode(data);

  await importXFDFIntoWholeDocument(xml);
}

// The <annots> element of an XFDF text, or null (the user is told why).
function xfdfAnnots(xml) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, 'application/xml');

  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    showMessage(i18next.t('invalidXfdfFile'));
    return null;
  }

  const annots = doc.querySelector('annots');
  if (!annots) {
    showMessage(i18next.t('noAnnotationsInXfdf'));
    return null;
  }
  return annots;
}

/**
 * Import an XFDF into `doc` on any of its pages, whatever pages were shown
 * so far: the pages not read yet are read first. A markup then lands on a
 * page whose own markups are in the model (a save writes the page whole),
 * and "already in the drawing" is asked of every page, so a repeat import
 * adds nothing twice wherever its markups are. Resolves to the counts of
 * importFromXFDF, or undefined when nothing was added (no XFDF, cancelled,
 * a page that could not be read, or another drawing came to the front).
 */
export async function importXFDFIntoWholeDocument(xml, doc = getActiveDocument()) {
  // Not an XFDF: say so before any page is read.
  if (!xfdfAnnots(xml)) return undefined;
  if (!(await everyPageRead(doc, 'import'))) return undefined;
  // The import goes into the drawing in front, with its undo history.
  if (getActiveDocument() !== doc) {
    updateStatusMessage(tr('importOtherDrawing', 'Import stopped: another drawing is in front now. Nothing was added.'));
    return undefined;
  }
  return importFromXFDF(xml);
}

// Parse XFDF XML and add annotations to the drawing in front. Resolves the
// counts { added, alreadyThere, offPage }.
export function importFromXFDF(xml) {
  const annots = xfdfAnnots(xml);
  if (!annots) return undefined;

  const newAnnotations = [];
  const activeDoc = getActiveDocument();
  let nieuweLagen = false;
  // Ids (durable-markup-id.js): an element's `name` is its markup's id. The
  // ids in the drawing before this import, and every id given so far.
  const existing = existingMarkupNames(activeDoc?.annotations || []);
  const usedIds = new Set((activeDoc?.annotations || []).map((a) => a.id));
  let alreadyThere = 0;
  // A page the drawing does not have (an XFDF of a longer set): the markup is
  // not added on some other page, nor on none; it is counted and reported.
  const numPages = Number(activeDoc?.pdfDoc?.numPages);
  let offPage = 0;

  // First pass: parse non-leader annotations and index textboxes by their id (name attr).
  const textboxByName = new Map();
  const pendingLeaders = [];
  for (const el of annots.children) {
    const tag = el.localName || el.tagName;
    if (tag === 'polyline' && el.getAttribute('opstype') === 'textboxLeader') {
      pendingLeaders.push(el);
      continue;
    }
    const ann = xfdfElementToAnnotation(el);
    if (ann) {
      if (numPages > 0 && ann.page > numPages) {
        offPage++;
        continue;
      }
      const xfdfName = el.getAttribute('name');
      // A repeat import: a markup the drawing already has (by id, else by its
      // /NM) is not added a second time. It stays as it is.
      if (xfdfName && existing(xfdfName)) {
        alreadyThere++;
        continue;
      }
      // Laag (#468): uit `opslayer` (een onbekende naam wordt een nieuwe laag),
      // zonder attribuut de standaardlaag — niet de huidige laag.
      const laag = laagUitAttribuut(activeDoc, el.getAttribute('opslayer'));
      assignLayer([ann], laag.id);
      if (laag.nieuw) nieuweLagen = true;
      // The name is the new markup's id when it is a valid id not in use (a
      // second element with the same name gets a new one). Leaders find
      // their text box by the name either way.
      ann.id = uniqueDurableMarkupId(validDurableMarkupId(xfdfName) ? xfdfName : ann.id, usedIds);
      if (xfdfName && ann.type === 'textbox' && !textboxByName.has(xfdfName)) textboxByName.set(xfdfName, ann);
      newAnnotations.push(ann);
    }
  }
  // Second pass: attach leader polylines to their parent textbox.
  for (const el of pendingLeaders) {
    const parentName = el.getAttribute('inreplyto');
    const parent = parentName ? textboxByName.get(parentName) : null;
    if (!parent) continue;
    const vertsTxt = el.querySelector('vertices')?.textContent || '';
    const pts = vertsTxt.split(/[;\s]+/).map(p => {
      const [x, y] = p.split(',').map(Number);
      return { x, y };
    }).filter(p => !isNaN(p.x));
    if (pts.length < 2) continue;
    const tail = el.getAttribute('tail');
    const endStyle = tail === 'Circle' ? 'circle' : 'arrow';
    if (!Array.isArray(parent.leaders)) parent.leaders = [];
    parent.leaders.push({
      id: el.getAttribute('leaderid') || (Date.now().toString(36) + Math.random().toString(36).substr(2, 6)),
      kneeX: pts[Math.max(0, pts.length - 2)].x,
      kneeY: pts[Math.max(0, pts.length - 2)].y,
      tipX: pts[pts.length - 1].x,
      tipY: pts[pts.length - 1].y,
      endStyle,
    });
  }

  if (nieuweLagen) refreshAnnotationLayers();

  const skipped = offPage
    ? tr('importOffPage', '; {{count}} skipped: their page is not in this drawing', { count: offPage }) : '';
  if (newAnnotations.length > 0) {
    // A measurement is measured with the scale of the page it lands on, in
    // the same undo step as the import.
    addWithMeasurementRefresh(activeDoc, newAnnotations, () => recordBulkAdd(newAnnotations));
    if (getActiveDocument()?.viewMode === 'continuous') {
      redrawContinuous();
    } else {
      redrawAnnotations();
    }
    updateStatusMessage(tr('imported', 'Imported {{count}} annotations from XFDF', { count: newAnnotations.length })
      + (alreadyThere ? tr('importedAlreadyThere', '; {{count}} already in the drawing', { count: alreadyThere }) : '')
      + skipped);
  } else if (alreadyThere) {
    updateStatusMessage(tr('importAllThere', 'All {{count}} annotations in the XFDF are already in the drawing', { count: alreadyThere })
      + skipped);
  } else {
    updateStatusMessage(tr('importNone', 'No compatible annotations found in XFDF') + skipped);
  }
  return { added: newAnnotations.length, alreadyThere, offPage };
}

/**
 * Whether an XFDF `name` is a markup of `annotations`: its id, else the /NM
 * of exactly one markup (an XFDF another program wrote from this PDF).
 */
function existingMarkupNames(annotations) {
  const ids = new Set();
  const nms = new Map();
  for (const a of annotations) {
    ids.add(a.id);
    if (typeof a.nm === 'string' && a.nm) nms.set(a.nm, (nms.get(a.nm) || 0) + 1);
  }
  return (name) => ids.has(name) || nms.get(name) === 1;
}

// Convert a single annotation to XFDF XML element
function annotationToXFDF(ann, doc = getActiveDocument()) {
  const attrs = commonAttrs(ann, doc);

  switch (ann.type) {
    case 'highlight':
    case 'textHighlight':
      return `    <highlight ${attrs} color="${colorToXFDF(ann.color)}" opacity="${ann.opacity || 0.3}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </highlight>\n`;

    case 'textStrikethrough':
      return `    <strikeout ${attrs} color="${colorToXFDF(ann.color)}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </strikeout>\n`;

    case 'textUnderline':
      return `    <underline ${attrs} color="${colorToXFDF(ann.color)}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </underline>\n`;

    case 'box':
    case 'mask':
      // Zonder rand: geen color-attribuut (#433) — zie xfdf-kleur.js.
      return `    <square ${attrs}${randkleurAttribuut(ann)}` +
             (ann.fillColor ? ` interior-color="${colorToXFDF(ann.fillColor)}"` : '') +
             ` width="${ann.lineWidth ?? 2}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </square>\n`;

    case 'scaleRegion':
      return `    <square ${attrs} color="${colorToXFDF(ann.color || '#ff9800')}"` +
             ` width="${ann.lineWidth ?? 1.5}"` +
             ` opstype="scaleRegion"` +
             ` opsscalestring="${escapeXml(ann.scaleString || '1:100')}"` +
             ` opsunits="${escapeXml(ann.units || 'mm')}"` +
             ` opslabel="${escapeXml(ann.label || '')}">\n` +
             `      <contents>${escapeXml(ann.label || '')}</contents>\n` +
             `    </square>\n`;

    case 'circle':
      return `    <circle ${attrs}${randkleurAttribuut(ann)}` +
             (ann.fillColor ? ` interior-color="${colorToXFDF(ann.fillColor)}"` : '') +
             ` width="${ann.lineWidth ?? 2}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </circle>\n`;

    case 'line':
      return `    <line ${attrs} color="${colorToXFDF(ann.strokeColor || ann.color)}"` +
             ` start="${ann.startX},${ann.startY}" end="${ann.endX},${ann.endY}"` +
             ` width="${ann.lineWidth ?? 2}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </line>\n`;

    case 'arrow':
      return `    <line ${attrs} color="${colorToXFDF(ann.strokeColor || ann.color)}"` +
             ` start="${ann.startX},${ann.startY}" end="${ann.endX},${ann.endY}"` +
             ` width="${ann.lineWidth ?? 2}" head="${ann.startHead || 'none'}" tail="${ann.endHead || 'open'}">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </line>\n`;

    case 'cloud':
      // A cloud box: a square with a cloudy border, its own type in opstype.
      return `    <square ${attrs}${randkleurAttribuut(ann)}` +
             (ann.fillColor ? ` interior-color="${colorToXFDF(ann.fillColor)}"` : '') +
             ` width="${ann.lineWidth ?? 2}" style="cloudy" opstype="cloud">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </square>\n`;

    case 'measureDistance':
      // A Length: a line with the dimension intent; the value is measured
      // again with the scale of the page it lands on.
      return `    <line ${attrs} color="${colorToXFDF(ann.strokeColor || ann.color)}"` +
             ` start="${ann.startX},${ann.startY}" end="${ann.endX},${ann.endY}"` +
             ` width="${ann.lineWidth ?? 2}" intent="LineDimension" opstype="measureDistance">\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </line>\n`;

    case 'polyline':
    case 'cloudPolyline':
    case 'measurePerimeter':
    case 'polygon':
    case 'filledArea':
    case 'measureArea': {
      // Vertex markups: a polyline or polygon, the app's type in opstype.
      const VERTICES = { polyline: ['polyline', null], cloudPolyline: ['polygon', 'PolygonCloud'],
        measurePerimeter: ['polyline', 'PolyLineDimension'], polygon: ['polygon', null],
        filledArea: ['polygon', null], measureArea: ['polygon', 'PolygonDimension'] };
      const [tag, intent] = VERTICES[ann.type];
      if (!Array.isArray(ann.points) || ann.points.length < 2) return '';
      // An area: XFDF has no curved edge and no cut-out, so the vertices
      // are the outline with each curve as the straight steps it is measured
      // over, and the rings themselves (curves, cut-outs, further parts) go
      // in an attribute of this editor (pdf/saver/area-arcs.js).
      const area = (ann.type === 'filledArea' || ann.type === 'measureArea') && ann.points.length >= 3;
      const rings = area ? areaRingsText(ann) : null;
      const outline = rings ? areaOutline(ann) : ann.points;
      return `    <${tag} ${attrs}${randkleurAttribuut(ann)}` +
             (ann.fillColor ? ` interior-color="${colorToXFDF(ann.fillColor)}"` : '') +
             ` width="${ann.lineWidth ?? 2}"` + (intent ? ` intent="${intent}"` : '') + ` opstype="${ann.type}"` +
             (rings ? ` opsrings="${escapeXml(rings)}"` : '') + `>\n` +
             `      <vertices>${outline.map((pt) => `${pt.x},${pt.y}`).join(';')}</vertices>\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </${tag}>\n`;
    }

    case 'draw':
      if (!ann.path || ann.path.length < 2) return '';
      const inkPoints = ann.path.map(p => `${p.x},${p.y}`).join(';');
      return `    <ink ${attrs} color="${colorToXFDF(ann.strokeColor || ann.color)}" width="${ann.lineWidth ?? 2}">\n` +
             `      <inklist><gesture>${inkPoints}</gesture></inklist>\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </ink>\n`;

    case 'comment':
      return `    <text ${attrs} color="${colorToXFDF(ann.color)}" icon="${ann.icon || 'comment'}"`
        // An issue pin's record in its own attribute, like opstype and opslayer.
        + (isIssuePin(ann) ? ` opsissue="${escapeXml(issueJson(ann.issue))}"` : '') + `>\n` +
             `      <contents>${escapeXml(ann.text || '')}</contents>\n` +
             (ann.replies ? ann.replies.map(r => replyToXFDF(r)).join('') : '') +
             `    </text>\n`;

    case 'textbox':
    case 'callout': {
      let out = `    <freetext ${attrs}${randkleurAttribuut(ann)}` +
             (ann.fillColor ? ` interior-color="${colorToXFDF(ann.fillColor)}"` : '') +
             ` fontsize="${ann.fontSize || 14}">\n` +
             `      <contents>${escapeXml(ann.text || '')}</contents>\n` +
             `    </freetext>\n`;
      if (ann.type === 'textbox' && Array.isArray(ann.leaders)) {
        for (const l of ann.leaders) {
          // Approximate anchor at knee (renderer recomputes side on load anyway)
          const verts = `${l.kneeX},${l.kneeY};${l.kneeX},${l.kneeY};${l.tipX},${l.tipY}`;
          const xs = [l.kneeX, l.tipX]; const ys = [l.kneeY, l.tipY];
          const r = `${Math.min(...xs)},${Math.min(...ys)},${Math.max(...xs)},${Math.max(...ys)}`;
          out += `    <polyline page="${ann.page - 1}" rect="${r}" inreplyto="${escapeXml(ann.id)}"` +
                 ` color="${colorToXFDF(colorWithoutStroke(ann))}"` +
                 ` width="${ann.lineWidth ?? 1}" head="None" tail="${l.endStyle === 'circle' ? 'Circle' : 'OpenArrow'}"` +
                 ` opstype="textboxLeader" leaderid="${escapeXml(l.id)}">\n` +
                 `      <vertices>${verts}</vertices>\n` +
                 `    </polyline>\n`;
        }
      }
      return out;
    }

    case 'stamp':
      return `    <stamp ${attrs} icon="${escapeXml(ann.stampName || 'Draft')}">\n` +
             `      <contents>${escapeXml(ann.stampText || '')}</contents>\n` +
             `    </stamp>\n`;

    case 'parametricSymbol': {
      // Stored as <square> with private OPS attributes so non-supporting viewers
      // see at least the bbox. The symbol shape is reconstructed on load.
      const paramsJson = JSON.stringify(ann.params || {});
      const twoPoint = [ann.startX, ann.startY, ann.endX, ann.endY].every(Number.isFinite)
        ? ` opstwopoint="${ann.startX},${ann.startY},${ann.endX},${ann.endY}"` +
          ` opstwopointband="${ann.height}"`
        : '';
      return `    <square ${attrs} color="${colorToXFDF(ann.strokeColor || ann.color)}"` +
             ` width="${ann.lineWidth ?? 1}"` +
             ` opstype="parametricSymbol"` +
             ` opssymbolid="${escapeXml(ann.symbolId || '')}"` +
             ` opsifccategory="${escapeXml(ann.ifcCategory || ifcCategoryForParametric(ann.symbolId))}"` +
             ` opsparams="${escapeXml(paramsJson)}"` +
             ` opsrotation="${ann.rotation || 0}"${twoPoint}>\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </square>\n`;
    }

    case 'arc': {
      // An arc: a polyline along it, as the PDF has it (other readers draw
      // that), and the arc's own values in opsarc, which an import reads.
      const arc = [ann.centerX, ann.centerY, ann.radius, ann.startAngle, ann.endAngle];
      if (!arc.every(Number.isFinite)) return '';
      const along = arcPolyline(ann);
      return `    <polyline ${commonAttrs(ann, doc, boundsOf(along))} color="${colorToXFDF(ann.strokeColor || ann.color)}"` +
             ` width="${ann.lineWidth ?? 1}"${opacityAttr(ann)} opstype="arc" opsarc="${arc.join(',')}">\n` +
             `      <vertices>${along.map((pt) => `${pt.x},${pt.y}`).join(';')}</vertices>\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </polyline>\n`;
    }

    case 'measureAngle': {
      // An angle: its two arms as a polyline (first point, vertex, second
      // point), the measured value and its text as the drawing holds them.
      const arms = [ann.point1, ann.vertex, ann.point2];
      if (!arms.every((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y))) return '';
      return `    <polyline ${commonAttrs(ann, doc, boundsOf(arms))} color="${colorToXFDF(ann.strokeColor || ann.color)}"` +
             ` width="${ann.lineWidth ?? 1}"${opacityAttr(ann)} opstype="measureAngle"` +
             (Number.isFinite(ann.arcRadius) ? ` opsarcradius="${ann.arcRadius}"` : '') +
             (Number.isFinite(ann.measureValue) ? ` opsmeasurevalue="${ann.measureValue}"` : '') +
             (typeof ann.measureText === 'string' ? ` opsmeasuretext="${escapeXml(ann.measureText)}"` : '') + `>\n` +
             `      <vertices>${arms.map((pt) => `${pt.x},${pt.y}`).join(';')}</vertices>\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </polyline>\n`;
    }

    case 'count': {
      // A count: a square around its point, as the PDF has it; the point,
      // number, category and marker in their own attributes.
      if (!Number.isFinite(ann.x) || !Number.isFinite(ann.y)) return '';
      const around = `${ann.x - COUNT_HALF},${ann.y - COUNT_HALF},${ann.x + COUNT_HALF},${ann.y + COUNT_HALF}`;
      return `    <square ${commonAttrs(ann, doc, around)} color="${colorToXFDF(ann.strokeColor || ann.color)}"${opacityAttr(ann)}` +
             ` opstype="count" opscountat="${ann.x},${ann.y}"` +
             ` opscountnumber="${Number.isFinite(Number(ann.number)) ? Number(ann.number) : 0}"` +
             (ann.categoryId ? ` opscountcategory="${escapeXml(storedCountCategoryId(ann))}"` : '') +
             ` opsmarkerstyle="${ann.markerStyle === 'symbol' ? 'symbol' : 'dot'}"` +
             (ann.symbolId ? ` opssymbolid="${escapeXml(ann.symbolId)}"` : '') +
             (Number.isFinite(ann.symbolSize) ? ` opssymbolsize="${ann.symbolSize}"` : '') +
             (ann.showNumber === false ? ` opscountshownumber="false"` : '') + `>\n` +
             `      <contents>${escapeXml(ann.subject || '')}</contents>\n` +
             `    </square>\n`;
    }

    default:
      return '';
  }
}

// Half the side of the square a count is written as (the PDF's own /Rect of
// a count dot is 22 pt around its point).
const COUNT_HALF = 11;

// The points of a polyline along an arc, as the saver writes its /Vertices.
function arcPolyline(ann, steps = 36) {
  const start = ann.startAngle;
  const end = ann.endAngle < start ? ann.endAngle + 2 * Math.PI : ann.endAngle;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const angle = start + (end - start) * i / steps;
    out.push({ x: ann.centerX + ann.radius * Math.cos(angle), y: ann.centerY + ann.radius * Math.sin(angle) });
  }
  return out;
}

// The rect attribute around `points`.
function boundsOf(points) {
  const xs = points.map((pt) => pt.x);
  const ys = points.map((pt) => pt.y);
  return `${Math.min(...xs)},${Math.min(...ys)},${Math.max(...xs)},${Math.max(...ys)}`;
}

// The standard opacity attribute, written when the markup is not opaque.
function opacityAttr(ann) {
  return Number.isFinite(ann.opacity) && ann.opacity > 0 && ann.opacity < 1 ? ` opacity="${ann.opacity}"` : '';
}

// `count` numbers of a comma-separated attribute, or null.
function numbersOf(text, count) {
  const parts = typeof text === 'string' ? text.split(',') : [];
  if (parts.length !== count || parts.some((part) => part.trim() === '')) return null;
  const values = parts.map(Number);
  return values.every(Number.isFinite) ? values : null;
}

// The interior angle at `vertex` in degrees, as the angle tool measures it.
function angleAt(point1, vertex, point2) {
  const a1 = Math.atan2(point1.y - vertex.y, point1.x - vertex.x);
  const a2 = Math.atan2(point2.y - vertex.y, point2.x - vertex.x);
  let degrees = (a2 - a1) * (180 / Math.PI);
  if (degrees < 0) degrees += 360;
  return degrees > 180 ? 360 - degrees : degrees;
}

// A short id-like attribute (a count's category or symbol), or null.
function shortText(value, max = 128) {
  return typeof value === 'string' && value && value.length <= max ? value : null;
}

// Parse XFDF element to annotation
function xfdfElementToAnnotation(el) {
  const tagName = el.localName || el.tagName;
  // XFDF counts pages from 0 (the export writes page - 1).
  const pageIndex = parseInt(el.getAttribute('page'), 10);
  const page = Number.isSafeInteger(pageIndex) && pageIndex >= 0 ? pageIndex + 1 : 1;
  const rect = parseRect(el.getAttribute('rect'));
  if (!rect) return null;

  const baseProps = {
    page: page,
    author: el.getAttribute('title') || 'User',
    subject: el.getAttribute('subject') || '',
    createdAt: el.getAttribute('creationdate') || new Date().toISOString(),
    modifiedAt: el.getAttribute('date') || new Date().toISOString(),
    opacity: parseFloat(el.getAttribute('opacity')) || 1.0
  };

  const contents = el.querySelector('contents')?.textContent || '';
  const color = xfdfColorToHex(el.getAttribute('color'));
  // Vorm zonder rand (#433): ontbrekend color-attribuut of NONE. De eigen
  // kleur blijft zichtbaar (kruis, aanhaallijn, maatlabel), de randkleur
  // wordt 'none' — maar alleen bij soorten waarvan de omtrek weg kan.
  const randkleur = (type) => randkleurUitAttribuut(el.getAttribute('color'), type);
  // Ontbrekende interior-color is GEEN vulling; zwart zou een onopgevulde
  // vorm als zwart blok terugzetten.
  const interiorColor = vulkleurUitAttribuut(el.getAttribute('interior-color'));
  const width = parseFloat(el.getAttribute('width')) || 2;

  // Parse replies
  const replies = [];
  el.querySelectorAll('popup, text[inreplyto]').forEach(replyEl => {
    replies.push({
      id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
      author: replyEl.getAttribute('title') || 'User',
      text: replyEl.querySelector('contents')?.textContent || '',
      createdAt: replyEl.getAttribute('date') || new Date().toISOString()
    });
  });

  switch (tagName) {
    case 'highlight':
      return createAnnotation({ ...baseProps, type: 'textHighlight', x: rect.x, y: rect.y, width: rect.w, height: rect.h, color, fillColor: color, replies: replies.length > 0 ? replies : undefined });
    case 'strikeout':
      return createAnnotation({ ...baseProps, type: 'textStrikethrough', x: rect.x, y: rect.y, width: rect.w, height: rect.h, color, strokeColor: color, replies: replies.length > 0 ? replies : undefined });
    case 'underline':
      return createAnnotation({ ...baseProps, type: 'textUnderline', x: rect.x, y: rect.y, width: rect.w, height: rect.h, color, strokeColor: color, replies: replies.length > 0 ? replies : undefined });
    case 'square': {
      // Detect parametricSymbol round-trip
      const opstype = el.getAttribute('opstype');
      if (opstype === 'scaleRegion') {
        return createAnnotation({
          ...baseProps,
          type: 'scaleRegion',
          x: rect.x, y: rect.y, width: rect.w, height: rect.h,
          scaleString: el.getAttribute('opsscalestring') || '1:100',
          units: el.getAttribute('opsunits') || 'mm',
          label: el.getAttribute('opslabel') || '',
          color: color || '#ff9800',
          lineWidth: width || 1.5,
          borderStyle: 'dashed',
          opacity: 1,
          replies: replies.length > 0 ? replies : undefined
        });
      }
      if (opstype === 'parametricSymbol') {
        const symbolId = el.getAttribute('opssymbolid') || '';
        let params = {};
        try {
          const raw = el.getAttribute('opsparams');
          if (raw) params = JSON.parse(raw);
        } catch (_) { /* ignore */ }
        const symbol = createAnnotation({
          ...baseProps,
          type: 'parametricSymbol',
          x: rect.x, y: rect.y, width: rect.w, height: rect.h,
          symbolId,
          params,
          ifcCategory: el.getAttribute('opsifccategory') || ifcCategoryForParametric(symbolId),
          color, strokeColor: color, lineWidth: width,
          rotation: parseFloat(el.getAttribute('opsrotation')) || 0,
          subject: contents,
          replies: replies.length > 0 ? replies : undefined
        });
        const twoPoint = el.getAttribute('opstwopoint')?.split(',').map(Number);
        if (twoPoint?.length === 4 && twoPoint.every(Number.isFinite)) {
          syncTwoPointGeometry(
            symbol, twoPoint[0], twoPoint[1], twoPoint[2], twoPoint[3],
            parseFloat(el.getAttribute('opstwopointband')) || rect.h,
          );
        }
        return symbol;
      }
      if (opstype === 'count') {
        // The count's own point; without it the middle of its square.
        const at = numbersOf(el.getAttribute('opscountat'), 2) || [rect.x + rect.w / 2, rect.y + rect.h / 2];
        const number = Number(el.getAttribute('opscountnumber'));
        const symbolSize = Number(el.getAttribute('opssymbolsize'));
        const symbolId = shortText(el.getAttribute('opssymbolid'));
        return createAnnotation({
          ...baseProps,
          type: 'count',
          x: at[0], y: at[1],
          categoryId: shortText(el.getAttribute('opscountcategory')),
          number: Number.isFinite(number) ? number : 0,
          markerStyle: el.getAttribute('opsmarkerstyle') === 'symbol' ? 'symbol' : 'dot',
          ...(symbolId ? { symbolId } : {}),
          ...(el.getAttribute('opssymbolsize') !== null && Number.isFinite(symbolSize) ? { symbolSize } : {}),
          ...(el.getAttribute('opscountshownumber') === 'false' ? { showNumber: false } : {}),
          color: color || '#e11d48', strokeColor: color || '#e11d48',
          subject: contents,
          replies: replies.length > 0 ? replies : undefined
        });
      }
      const cloudy = opstype === 'cloud' || el.getAttribute('style') === 'cloudy';
      const boxType = cloudy ? 'cloud' : 'box';
      return createAnnotation({ ...baseProps, type: boxType, x: rect.x, y: rect.y, width: rect.w, height: rect.h, color, strokeColor: randkleur(boxType), fillColor: interiorColor, lineWidth: width, subject: contents, replies: replies.length > 0 ? replies : undefined });
    }
    case 'circle':
      return createAnnotation({ ...baseProps, type: 'circle', x: rect.x, y: rect.y, width: rect.w, height: rect.h, color, strokeColor: randkleur('circle'), fillColor: interiorColor, lineWidth: width, subject: contents, replies: replies.length > 0 ? replies : undefined });
    case 'line': {
      const start = el.getAttribute('start')?.split(',').map(Number) || [rect.x, rect.y];
      const end = el.getAttribute('end')?.split(',').map(Number) || [rect.x + rect.w, rect.y + rect.h];
      const head = el.getAttribute('head') || 'none';
      const tail = el.getAttribute('tail') || 'none';
      const isArrow = head !== 'none' || tail !== 'none';
      if (el.getAttribute('opstype') === 'measureDistance' || el.getAttribute('intent') === 'LineDimension') {
        return createAnnotation({ ...baseProps, type: 'measureDistance', startX: start[0], startY: start[1], endX: end[0], endY: end[1], color, strokeColor: color, lineWidth: width, subject: contents, replies: replies.length > 0 ? replies : undefined });
      }
      return createAnnotation({ ...baseProps, type: isArrow ? 'arrow' : 'line', startX: start[0], startY: start[1], endX: end[0], endY: end[1], color, strokeColor: color, lineWidth: width, startHead: head, endHead: tail, subject: contents, replies: replies.length > 0 ? replies : undefined });
    }
    case 'polyline':
    case 'polygon': {
      const points = (el.querySelector('vertices')?.textContent || '').split(/[;\s]+/).map((p) => {
        const [x, y] = p.split(',').map(Number);
        return { x, y };
      }).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      if (points.length < 2) return null;
      const own = tagName === 'polyline' ? el.getAttribute('opstype') : null;
      // An arc: its own values; the vertices are the polyline along it.
      const arc = own === 'arc' ? numbersOf(el.getAttribute('opsarc'), 5) : null;
      if (arc && arc[2] > 0) {
        return createAnnotation({ ...baseProps, type: 'arc', centerX: arc[0], centerY: arc[1], radius: arc[2],
          startAngle: arc[3], endAngle: arc[4], color, strokeColor: color, lineWidth: parseFloat(el.getAttribute('width')) || 1,
          subject: contents, replies: replies.length > 0 ? replies : undefined });
      }
      // An angle: first point, vertex, second point. The measured value and
      // its text as exported; from another program, measured from the arms.
      if (own === 'measureAngle' && points.length >= 3) {
        const [point1, vertex, point2] = points;
        const arcRadius = Number(el.getAttribute('opsarcradius'));
        const exported = el.getAttribute('opsmeasurevalue') === null ? NaN : Number(el.getAttribute('opsmeasurevalue'));
        const measureValue = Number.isFinite(exported) ? exported : angleAt(point1, vertex, point2);
        const text = el.getAttribute('opsmeasuretext');
        return createAnnotation({ ...baseProps, type: 'measureAngle', point1, vertex, point2,
          arcRadius: arcRadius > 0 ? arcRadius : 30,
          measureValue, measureText: typeof text === 'string' && text.length <= 64 ? text : `${measureValue.toFixed(1)}\u00B0`,
          color, strokeColor: color, lineWidth: parseFloat(el.getAttribute('width')) || 1,
          subject: contents, replies: replies.length > 0 ? replies : undefined });
      }
      const type = vertexType(tagName, el.getAttribute('opstype'), el.getAttribute('intent'));
      // An area's own rings (opsrings), when the vertices are still the
      // straight steps of their outline; else the vertices are the polygon.
      const rings = (type === 'filledArea' || type === 'measureArea') && el.getAttribute('opsrings')
        ? areaRingsFromText(el.getAttribute('opsrings'), points) : null;
      if (rings) {
        return createAnnotation({ ...baseProps, type, points: rings.points,
          ...(rings.holes.length ? { holes: rings.holes } : {}), color, strokeColor: randkleur(type), fillColor: interiorColor,
          lineWidth: width, subject: contents, replies: replies.length > 0 ? replies : undefined });
      }
      return createAnnotation({ ...baseProps, type, points, color, strokeColor: randkleur(type), fillColor: interiorColor,
        lineWidth: width, subject: contents, replies: replies.length > 0 ? replies : undefined });
    }
    case 'ink': {
      const gesture = el.querySelector('gesture')?.textContent || '';
      const path = gesture.split(';').map(p => { const [x, y] = p.split(',').map(Number); return { x, y }; }).filter(p => !isNaN(p.x));
      if (path.length < 2) return null;
      return createAnnotation({ ...baseProps, type: 'draw', path, color, strokeColor: color, lineWidth: width, subject: contents, replies: replies.length > 0 ? replies : undefined });
    }
    case 'text': {
      // An issue pin (opsissue): its record and its own box.
      const issue = parseIssueJson(el.getAttribute('opsissue') || '');
      if (issue) {
        return createAnnotation({ ...baseProps, type: 'comment', x: rect.x, y: rect.y, width: rect.w || 30, height: rect.h || 39, text: contents,
          color, fillColor: color, icon: 'comment', popupOpen: false, issue, replies: replies.length > 0 ? replies : undefined });
      }
      return createAnnotation({ ...baseProps, type: 'comment', x: rect.x, y: rect.y, width: 24, height: 24, text: contents, color, fillColor: color, icon: el.getAttribute('icon') || 'comment', replies: replies.length > 0 ? replies : undefined });
    }
    case 'freetext':
      return createAnnotation({ ...baseProps, type: 'textbox', x: rect.x, y: rect.y, width: rect.w, height: rect.h, text: contents, color, strokeColor: randkleur('textbox'), fillColor: interiorColor || '#FFFFD0', fontSize: typedNumber(el.getAttribute('fontsize')) || 14, textColor: '#000000', replies: replies.length > 0 ? replies : undefined });
    case 'stamp':
      return createAnnotation({ ...baseProps, type: 'stamp', x: rect.x, y: rect.y, width: rect.w, height: rect.h, stampName: el.getAttribute('icon') || 'Draft', stampText: contents, color: color || '#ef4444', stampColor: color || '#ef4444', replies: replies.length > 0 ? replies : undefined });
    default:
      return null;
  }
}

// The app type of an XFDF polyline or polygon: its opstype, else its intent.
function vertexType(tag, opstype, intent) {
  const own = tag === 'polyline' ? ['polyline', 'measurePerimeter'] : ['polygon', 'cloudPolyline', 'filledArea', 'measureArea'];
  if (own.includes(opstype)) return opstype;
  if (tag === 'polyline') return intent === 'PolyLineDimension' ? 'measurePerimeter' : 'polyline';
  if (intent === 'PolygonDimension') return 'measureArea';
  return intent === 'PolygonCloud' ? 'cloudPolyline' : 'polygon';
}

// Helper functions
function escapeXml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function parseRect(rectStr) {
  if (!rectStr) return null;
  const parts = rectStr.split(',').map(Number);
  if (parts.length < 4) return null;
  return { x: parts[0], y: parts[1], w: parts[2] - parts[0], h: parts[3] - parts[1] };
}

function commonAttrs(ann, doc = getActiveDocument(), ownRect = null) {
  let rect;
  if (ownRect) {
    rect = ownRect;
  } else if (ann.x !== undefined) {
    rect = `${ann.x},${ann.y},${ann.x + (ann.width || 0)},${ann.y + (ann.height || 0)}`;
  } else if (ann.startX !== undefined) {
    const x1 = Math.min(ann.startX, ann.endX);
    const y1 = Math.min(ann.startY, ann.endY);
    const x2 = Math.max(ann.startX, ann.endX);
    const y2 = Math.max(ann.startY, ann.endY);
    rect = `${x1},${y1},${x2},${y2}`;
  } else if (Array.isArray(ann.points) && ann.points.length) {
    const xs = ann.points.map((p) => p.x);
    const ys = ann.points.map((p) => p.y);
    rect = `${Math.min(...xs)},${Math.min(...ys)},${Math.max(...xs)},${Math.max(...ys)}`;
  } else {
    rect = '0,0,0,0';
  }

  // Laag (#468): de naam in `opslayer`; de standaardlaag schrijft niets.
  // `name` is the markup's id (durable-markup-id.js): a repeat import finds it.
  return `page="${ann.page - 1}" rect="${rect}" name="${escapeXml(ann.id)}" title="${escapeXml(ann.author || 'User')}" subject="${escapeXml(ann.subject || '')}" date="${ann.modifiedAt || ''}" creationdate="${ann.createdAt || ''}"${laagAttribuut(doc, ann)}`;
}

function replyToXFDF(reply) {
  return `      <text title="${escapeXml(reply.author || 'User')}" date="${reply.createdAt || ''}">\n` +
         `        <contents>${escapeXml(reply.text || '')}</contents>\n` +
         `      </text>\n`;
}
