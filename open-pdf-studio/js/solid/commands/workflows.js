// The workflow toolbar's tabs (components/WorkflowBar.jsx): the commands
// grouped by the job at hand rather than by menu. Each workflow is a tab with
// groups of command-registry ids; a contextual workflow shows only while its
// condition holds (a markup or an image is selected). An edition or add-on
// adds its own workflows (edition.workflows), placed after the workflow its
// `after` names. Pure data plus helpers, so tests read it without the app.
//
// Workflow: { id, label: 'ns:key', icon: <svg>, groups: [{ id, label, items: [commandId…], menu?: true }],
//             contextual?: 'selection' | 'image', after?: workflowId }
// Unknown ids are skipped when the bar renders (a later package may register
// them), and the coverage test (workflows.test.mjs) names every one.

import { edition } from '../../editions/active.js';
import { lucide } from '../data/lucideIcons.js';

const g = (id, items) => ({ id, label: `common:workflow.groups.${id}`, items });
const w = (id, icon, groups, extra = {}) => ({ id, label: `common:workflow.${id}`, icon: lucide(icon), groups, ...extra });

// Seven tabs or fewer, each command on one tab (Microsoft's ribbon rules:
// "a maximum of seven core tabs", "Present each command on only one tab").
// Measure and Takeoff are one tab (they shared five tools), and Compare's
// tools went to Sheets (compare, slip sheet) and View (split views, layers).
export const BUILTIN_WORKFLOWS = Object.freeze([
  // Tab order follows the job: open the set, review and mark it up, measure
  // and count, then send the result out.
  w('sheets', 'files', [
    // The set and its revisions: compare and slip sheet came from Compare.
    g('set', ['file.open', 'file.openRecent', 'batch.combine', 'file.import', 'view.goToSheet', 'document.compare', 'batch.slipSheet']),
    g('navigate', ['window.panel.thumbnails', 'window.panel.sheets', 'window.panel.bookmarks', 'document.nameSheets']),
    g('pages', ['document.insertPages', 'document.extractPages', 'document.deletePages', 'document.reorderPages',
      'document.rotatePagesLeft', 'document.rotatePagesRight']),
    g('prepare', ['document.pageLabels', 'document.crop', 'document.pageSetup', 'document.shiftPage',
      'document.straighten', 'document.ocr']),
    g('links', ['batch.link', 'batch.setLink', 'document.bookmarksFromLabels']),
  ]),
  w('review', 'message-square-text', [
    g('select', ['edit.select', 'edit.pan', 'edit.lasso']),
    g('comment', ['tools.markup.note', 'tools.markup.highlight', 'tools.markup.cloud', 'tools.stamp', 'tools.markup.flag']),
    g('attach', ['edit.snapshot', 'tools.markup.hyperlink', 'tools.markup.attachPhoto', 'tools.markup.takePhoto', 'tools.markup.fileAttachment']),
    g('find', ['edit.find', 'window.panel.markupsList']),
    g('issues', ['tools.markup.issuePin', 'tools.markup.issues', 'tools.markup.editIssue']),
  ]),
  // Text Box and Callout live here with the typewriter (Review keeps the notes).
  w('markup', 'pen-tool', [
    g('shapes', ['tools.markup.line', 'tools.markup.arrow', 'tools.markup.polyline', 'tools.markup.rectangle',
      'tools.markup.ellipse', 'tools.markup.polygon', 'tools.markup.arc', 'tools.markup.cloudPolyline']),
    g('freehand', ['tools.markup.pen', 'tools.markup.eraser', 'tools.markup.spline', 'tools.markup.curvedArrow']),
    g('text', ['tools.markup.typewriter', 'tools.markup.textBox', 'tools.markup.callout']),
    g('style', ['edit.formatPainter', 'tools.lineStyles', 'tools.reuse', 'window.panel.toolChest']),
    g('sketch', ['tools.trim', 'tools.extend', 'tools.split', 'tools.break', 'tools.lengthen',
      'tools.array', 'tools.join', 'tools.explode']),
  ]),
  // Measure & Takeoff: scale, the measure tools, counting and runs, results.
  w('measure', 'ruler', [
    g('scale', ['tools.measure.calibrate', 'tools.measure.setScale', 'tools.measure.detectScales', 'tools.measure.addViewport']),
    g('lengths', ['tools.measure.length', 'tools.measure.polylength', 'tools.measure.perimeter', 'tools.measure.arcLength',
      'tools.measure.angle', 'tools.measure.radius', 'tools.measure.radius3', 'tools.measure.diameter']),
    g('area', ['tools.measure.area', 'tools.measure.volume', 'tools.measure.dynamicFill', 'window.panel.spaces']),
    // Counting (with the symbol library) and the results; the runs on their own.
    g('count', ['tools.measure.count', 'tools.measure.tally', 'tools.symbols.library', 'tools.parametricSymbol', 'tools.visualSearch',
      'window.panel.measurements', 'window.panel.quantities', 'tools.quantities']),
    // `menu`: where the row is too short for all its tools (a tablet), the
    // runs stay together as one "Runs" button with a menu beside More,
    // instead of ending More's list (components/workflow-fit.js).
    { ...g('runs', ['tools.raceway.conduit', 'tools.raceway.cableTray', 'tools.raceway.wireway', 'tools.raceway.pipe', 'tools.raceway.duct']), menu: true },
  ], { keywords: ['takeoff', 'quantities'] }),
  // (An edition's workflows go here: after: 'measure'.)
  w('output', 'file-output', [
    g('file', ['file.save', 'file.saveAs', 'file.print', 'file.printSystem', 'batch.print']),
    g('export', ['file.export', 'file.exportRaster', 'file.exportCad', 'file.exportIfcReport', 'batch.summary', 'file.exportXfdf', 'file.share', 'file.email']),
    g('finish', ['document.flatten', 'document.reduceFileSize', 'document.addWatermark', 'document.headerFooter']),
    g('redact', ['edit.redact', 'edit.applyRedactions']),
  ]),
  w('view', 'eye', [
    g('zoom', ['view.fitPage', 'view.fitWidth', 'view.actualSize', 'view.zoomIn', 'view.zoomOut']),
    g('layout', ['view.singlePage', 'view.continuous', 'view.sideBySide', 'view.rotateLeft', 'view.rotateRight']),
    g('split', ['view.splitVertical', 'view.splitHorizontal', 'view.syncDocument', 'view.syncPage', 'view.unsplit']),
    g('display', ['view.darkMode', 'view.dimmer', 'view.thinLines', 'view.readerMode', 'view.showLinks', 'window.panel.layers',
      'window.hidePanels', 'window.fullScreen']),
    g('snap', ['view.showGrid', 'view.snapToGrid', 'view.snapToContent', 'view.snapToMarkup']),
  ]),
  // Contextual: only while markups are selected (properties stay inline in
  // the Properties toolbar below).
  w('selection', 'square-dashed-mouse-pointer', [
    g('edit', ['edit.cut', 'edit.copy', 'edit.duplicate', 'edit.delete']),
    g('style', ['format.copyStyle', 'format.pasteStyle', 'edit.formatPainter', 'format.openProperties']),
    g('arrange', ['arrange.bringToFront', 'arrange.sendToBack', 'arrange.alignLeft', 'arrange.alignCenter',
      'arrange.alignTop', 'arrange.alignMiddle', 'arrange.distributeSpaceH', 'arrange.distributeSpaceV']),
    g('group', ['edit.group', 'edit.ungroup', 'arrange.rotateCw', 'arrange.flipHorizontal']),
  ], { contextual: 'selection' }),
  w('image', 'image', [
    g('image', ['format.imageCrop', 'format.imageGrayscale', 'format.imageReset']),
  ], { contextual: 'image' }),
]);

/**
 * Tabs that were merged into another: a saved layout, a profile or an
 * edition naming the old id gets the tab its tools went to (Takeoff into
 * Measure & Takeoff; Compare into Sheets, whose Compare group it was).
 */
export const WORKFLOW_ALIASES = Object.freeze({ takeoff: 'measure', compare: 'sheets' });

/** The current id of a workflow id (an old merged tab's id gives its new tab). */
export const workflowId = (id) => WORKFLOW_ALIASES[id] || id;

/** A list of workflow ids with the merged tabs' ids replaced, each once. */
export function workflowIds(ids) {
  return [...new Set((ids || []).map(workflowId))];
}

/**
 * The workflows in tab order: the built-in ones with each extra workflow
 * after the one its `after` names (else before the contextual ones). An
 * extra workflow with a taken id is ignored.
 */
export function composeWorkflows(base = BUILTIN_WORKFLOWS, extra = []) {
  // Each command on one tab: what an edition's own tab holds leaves the
  // built-in tabs (an emptied group goes too). The edition's tab is its home.
  const claimed = new Set((extra || []).flatMap((wf) => (wf?.groups || []).flatMap((g) => g?.items || [])));
  const out = base.map((wf) => (wf.contextual ? wf : {
    ...wf,
    groups: wf.groups.map((g) => ({ ...g, items: g.items.filter((id) => !claimed.has(id)) })).filter((g) => g.items.length),
  }));
  for (const wf of extra || []) {
    if (!wf || typeof wf.id !== 'string' || out.some((x) => x.id === wf.id)) continue;
    const after = out.findIndex((x) => x.id === workflowId(wf.after));
    const firstContextual = out.findIndex((x) => x.contextual);
    const at = after >= 0 ? after + 1 : (firstContextual >= 0 ? firstContextual : out.length);
    out.splice(at, 0, wf);
  }
  return out;
}

/**
 * Add the groups an edition or add-on puts on a workflow it does not own
 * (edition.workflowGroups: [{ workflow, at?, group: { id, label, items } }]):
 * each group goes at index `at` of that workflow's groups (default the end).
 * An unknown workflow, or a group id the workflow already has, is ignored.
 */
export function withWorkflowGroups(workflows, additions = []) {
  const out = workflows.map((wf) => ({ ...wf, groups: [...wf.groups] }));
  for (const add of additions || []) {
    const wf = out.find((x) => x.id === workflowId(add?.workflow));
    const group = add?.group;
    if (!wf || !group?.id || wf.groups.some((g) => g.id === group.id)) continue;
    const at = Number.isInteger(add.at) ? Math.max(0, Math.min(add.at, wf.groups.length)) : wf.groups.length;
    wf.groups.splice(at, 0, { id: group.id, label: group.label, items: [...group.items] });
  }
  return out;
}

export const WORKFLOWS = Object.freeze(withWorkflowGroups(composeWorkflows(BUILTIN_WORKFLOWS, edition.workflows || []), edition.workflowGroups || []));
export const WORKFLOW_IDS = Object.freeze(WORKFLOWS.filter((x) => !x.contextual).map((x) => x.id));

export function getWorkflow(id) {
  return WORKFLOWS.find((x) => x.id === workflowId(id)) || null;
}

/**
 * The (non-contextual) workflow tabs a profile shows: `allowed` lists ids,
 * null shows every workflow. An edition's workflows show too, unless the
 * list names workflows of that edition (then only those) or the profile
 * leaves them out (`addOns: false`).
 */
export function visibleWorkflowIds(allowed, { addOns = true } = {}) {
  const extra = WORKFLOW_IDS.filter((id) => !BUILTIN_WORKFLOWS.some((b) => b.id === id));
  if (!Array.isArray(allowed)) return addOns ? [...WORKFLOW_IDS] : WORKFLOW_IDS.filter((id) => !extra.includes(id));
  allowed = workflowIds(allowed);
  const namesExtra = allowed.some((id) => extra.includes(id));
  return WORKFLOW_IDS.filter((id) => allowed.includes(id) || (addOns && !namesExtra && extra.includes(id)));
}

/** Every command id a workflow tab can run. */
export function workflowCommandIds(workflows = WORKFLOWS) {
  const ids = new Set();
  for (const wf of workflows) for (const group of wf.groups) for (const id of group.items) ids.add(id);
  return ids;
}
