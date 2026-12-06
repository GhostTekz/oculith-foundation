import { state, getActiveDocument } from '../core/state.js';
import { createAnnotation, cloneAnnotation } from './factory.js';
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

// Export annotations to XFDF XML format
export function exportToXFDF() {
  const doc = getActiveDocument();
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
    xml += annotationToXFDF(ann);
  }

  xml += '  </annots>\n';
  xml += '</xfdf>\n';

  return xml;
}

// Export and save to file
export async function exportXFDFToFile() {
  const xml = exportToXFDF();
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
  const doc = getActiveDocument();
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

  importFromXFDF(xml);
}

// Parse XFDF XML and add annotations
export function importFromXFDF(xml) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, 'application/xml');

  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    showMessage(i18next.t('invalidXfdfFile'));
    return;
  }

  const annots = doc.querySelector('annots');
  if (!annots) {
    showMessage(i18next.t('noAnnotationsInXfdf'));
    return;
  }

  const newAnnotations = [];
  const activeDoc = getActiveDocument();
  let nieuweLagen = false;
  // Ids (durable-markup-id.js): an element's `name` is its markup's id. The
  // ids in the drawing before this import, and every id given so far.
  const existing = existingMarkupNames(activeDoc?.annotations || []);
  const usedIds = new Set((activeDoc?.annotations || []).map((a) => a.id));
  let alreadyThere = 0;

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

  if (newAnnotations.length > 0) {
    // A measurement is measured with the scale of the page it lands on, in
    // the same undo step as the import.
    addWithMeasurementRefresh(activeDoc, newAnnotations, () => recordBulkAdd(newAnnotations));
    if (getActiveDocument()?.viewMode === 'continuous') {
      redrawContinuous();
    } else {
      redrawAnnotations();
    }
    updateStatusMessage(`Imported ${newAnnotations.length} annotations from XFDF`
      + (alreadyThere ? `; ${alreadyThere} already in the drawing` : ''));
  } else if (alreadyThere) {
    updateStatusMessage(`All ${alreadyThere} annotations in the XFDF are already in the drawing`);
  } else {
    updateStatusMessage('No compatible annotations found in XFDF');
  }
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
function annotationToXFDF(ann) {
  const attrs = commonAttrs(ann);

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
      return `    <${tag} ${attrs}${randkleurAttribuut(ann)}` +
             (ann.fillColor ? ` interior-color="${colorToXFDF(ann.fillColor)}"` : '') +
             ` width="${ann.lineWidth ?? 2}"` + (intent ? ` intent="${intent}"` : '') + ` opstype="${ann.type}">\n` +
             `      <vertices>${ann.points.map((pt) => `${pt.x},${pt.y}`).join(';')}</vertices>\n` +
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

    default:
      return '';
  }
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
      const type = vertexType(tagName, el.getAttribute('opstype'), el.getAttribute('intent'));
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
      return createAnnotation({ ...baseProps, type: 'textbox', x: rect.x, y: rect.y, width: rect.w, height: rect.h, text: contents, color, strokeColor: randkleur('textbox'), fillColor: interiorColor || '#FFFFD0', fontSize: parseInt(el.getAttribute('fontsize')) || 14, textColor: '#000000', replies: replies.length > 0 ? replies : undefined });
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

function commonAttrs(ann) {
  let rect;
  if (ann.x !== undefined) {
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
  return `page="${ann.page - 1}" rect="${rect}" name="${escapeXml(ann.id)}" title="${escapeXml(ann.author || 'User')}" subject="${escapeXml(ann.subject || '')}" date="${ann.modifiedAt || ''}" creationdate="${ann.createdAt || ''}"${laagAttribuut(getActiveDocument(), ann)}`;
}

function replyToXFDF(reply) {
  return `      <text title="${escapeXml(reply.author || 'User')}" date="${reply.createdAt || ''}">\n` +
         `        <contents>${escapeXml(reply.text || '')}</contents>\n` +
         `      </text>\n`;
}
