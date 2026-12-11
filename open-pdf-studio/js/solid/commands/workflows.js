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
// A group of rarely used tools: not on the tool row but listed, under its
// name, in the tab's More menu (progressive disclosure, one level deep).
const more = (id, items) => ({ ...g(id, items), more: true });
// A `more` group that a tablet keeps on its row: there the tools are field
// work used all day (photos of the site), not rarely used ones.
const moreOnDesktop = (id, items) => ({ ...more(id, items), tabletRow: true });
const w = (id, icon, groups, extra = {}) => ({ id, label: `common:workflow.${id}`, icon: lucide(icon), groups, ...extra });

// The layout (docs/developer/ui-tool-layout.md):
// - Seven tabs or fewer, each command on one tab (Microsoft's ribbon rules:
//   "a maximum of seven core tabs", "Present each command on only one tab").
// - Tabs in the order of the job: open the set, measure and count, review
//   and mark up, send the result out; View last.
// - On a tab, at most five groups on the row, the most used group first and
//   the most used tool first in its group: the row is read from the left and
//   loses its labels from the right when it is narrow (workflow-fit.js).
// - Rarely used tools are in `more` groups: the tab's More menu, by name.
export const BUILTIN_WORKFLOWS = Object.freeze([
  w('sheets', 'files', [
    g('set', ['file.open', 'file.openRecent', 'view.goToSheet', 'batch.combine', 'file.import']),
    // Revisions: a new issue of the set against the old one.
    g('compare', ['document.compare', 'batch.slipSheet']),
    g('pages', ['document.insertPages', 'document.extractPages', 'document.deletePages', 'document.reorderPages',
      'document.rotatePagesLeft', 'document.rotatePagesRight']),
    // The page panels are on the access bar too; here for the tab's name.
    more('navigate', ['window.panel.thumbnails', 'window.panel.sheets', 'window.panel.bookmarks', 'document.nameSheets']),
    more('prepare', ['document.pageLabels', 'document.crop', 'document.pageSetup', 'document.shiftPage',
      'document.straighten', 'document.ocr']),
    more('links', ['batch.link', 'batch.setLink', 'document.bookmarksFromLabels']),
  ]),
  // Measure & Takeoff: the scale first (nothing measures without it), the
  // everyday measure and count tools, the runs, then the results.
  w('measure', 'ruler', [
    g('scale', ['tools.measure.setScale', 'tools.measure.calibrate', 'tools.measure.detectScales']),
    g('measure', ['tools.measure.length', 'tools.measure.polylength', 'tools.measure.area', 'tools.measure.perimeter',
      'tools.measure.dynamicFill']),
    g('count', ['tools.measure.count', 'tools.symbols.library', 'tools.visualSearch']),
    // `menu`: where the row is too short for all its tools (a tablet), the
    // runs stay together as one "Runs" button with a menu beside More,
    // instead of ending More's list (components/workflow-fit.js).
    { ...g('runs', ['tools.raceway.conduit', 'tools.raceway.cableTray', 'tools.raceway.wireway', 'tools.raceway.pipe', 'tools.raceway.duct']), menu: true },
    g('results', ['window.panel.measurements', 'window.panel.quantities', 'tools.quantities']),
    more('geometry', ['tools.measure.angle', 'tools.measure.arcLength', 'tools.measure.radius', 'tools.measure.radius3',
      'tools.measure.diameter', 'tools.measure.volume']),
    more('symbols', ['tools.measure.tally', 'tools.parametricSymbol']),
    more('regions', ['window.panel.spaces', 'tools.measure.addViewport']),
  ], { keywords: ['takeoff', 'quantities'] }),
  // (An edition's workflows go here: after: 'measure'.)
  w('review', 'message-square-text', [
    g('select', ['edit.select', 'edit.pan', 'edit.lasso']),
    g('comment', ['tools.markup.note', 'tools.markup.highlight', 'tools.markup.cloud', 'tools.stamp', 'tools.markup.flag']),
    // In More on a desktop; on a tablet on the row after Comment, Take Photo
    // with the caret that says where the photo goes.
    moreOnDesktop('attach', ['tools.markup.attachPhoto', 'tools.markup.takePhoto', 'tools.markup.fileAttachment']),
    g('issues', ['tools.markup.issuePin', 'tools.markup.issues', 'tools.markup.editIssue']),
    g('find', ['edit.find', 'window.panel.markupsList']),
    g('capture', ['edit.snapshot', 'tools.markup.hyperlink']),
  ]),
  // Cloud+ first: the revision cloud is the markup a drawing review uses most.
  w('markup', 'pen-tool', [
    g('shapes', ['tools.markup.cloudPolyline', 'tools.markup.arrow', 'tools.markup.line', 'tools.markup.rectangle',
      'tools.markup.ellipse', 'tools.markup.polygon', 'tools.markup.polyline']),
    g('text', ['tools.markup.textBox', 'tools.markup.callout', 'tools.markup.typewriter']),
    g('freehand', ['tools.markup.pen', 'tools.markup.eraser']),
    g('style', ['edit.formatPainter', 'window.panel.toolChest', 'tools.lineStyles', 'tools.reuse']),
    more('curves', ['tools.markup.arc', 'tools.markup.spline', 'tools.markup.curvedArrow']),
    more('sketch', ['tools.trim', 'tools.extend', 'tools.split', 'tools.break', 'tools.lengthen',
      'tools.array', 'tools.join', 'tools.explode']),
  ]),
  w('output', 'file-output', [
    g('file', ['file.save', 'file.saveAs', 'file.print', 'file.printSystem', 'batch.print']),
    g('export', ['file.export', 'batch.summary', 'file.exportRaster', 'file.exportCad', 'file.share', 'file.email']),
    g('finish', ['document.flatten', 'document.reduceFileSize', 'document.addWatermark', 'document.headerFooter']),
    more('exchange', ['file.exportXfdf', 'file.exportIfcReport']),
    more('redact', ['edit.redact', 'edit.applyRedactions']),
  ]),
  // Snapping beside zoom: a measurement is only as exact as its snap.
  w('view', 'eye', [
    g('zoom', ['view.fitPage', 'view.fitWidth', 'view.actualSize', 'view.zoomIn', 'view.zoomOut']),
    g('snap', ['view.showGrid', 'view.snapToGrid', 'view.snapToContent', 'view.snapToMarkup']),
    g('layout', ['view.singlePage', 'view.continuous', 'view.sideBySide', 'view.rotateLeft', 'view.rotateRight']),
    g('split', ['view.splitVertical', 'view.splitHorizontal', 'view.syncDocument', 'view.syncPage', 'view.unsplit']),
    g('window', ['window.panel.layers', 'window.hidePanels', 'window.fullScreen']),
    more('display', ['view.darkMode', 'view.dimmer', 'view.thinLines', 'view.readerMode', 'view.showLinks']),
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
 * Shorter names for the tool row, where a group's name already says what
 * the tools are (Runs: Conduit, Cable Tray…) or the full name is long. The
 * tooltip, the More menu, the menus and the command palette keep the full
 * name. A command's own `shortLabel` goes first.
 */
export const ROW_LABELS = Object.freeze({
  'tools.raceway.conduit': 'common:workflow.short.conduit',
  'tools.raceway.cableTray': 'common:workflow.short.cableTray',
  'tools.raceway.wireway': 'common:workflow.short.wireway',
  'tools.raceway.pipe': 'common:workflow.short.pipe',
  'tools.raceway.duct': 'common:workflow.short.duct',
  'tools.symbols.library': 'common:workflow.short.symbolLibrary',
  'tools.quantities': 'common:workflow.short.quantitySchedule',
  'tools.markup.issues': 'common:workflow.short.issues',
  'document.compare': 'common:workflow.short.compare',
});

/**
 * A line of help under the tooltip of a tool whose name alone leaves the
 * user guessing which of its neighbours to pick (the three ways to set the
 * scale) or what it does (Reuse, Dynamic Fill).
 */
export const ROW_TIPS = Object.freeze({
  'tools.measure.setScale': 'common:workflow.tips.setScale',
  'tools.measure.calibrate': 'common:workflow.tips.calibrate',
  'tools.measure.detectScales': 'common:workflow.tips.detectScales',
  'tools.measure.polylength': 'common:workflow.tips.polylength',
  'tools.measure.dynamicFill': 'common:workflow.tips.dynamicFill',
  'tools.visualSearch': 'common:workflow.tips.visualSearch',
  'tools.markup.cloudPolyline': 'common:workflow.tips.cloudPolyline',
  'tools.reuse': 'common:workflow.tips.reuse',
});

const inMore = (group, tablet) => !!group.more && !(tablet && group.tabletRow);
/** The groups of a workflow on its tool row (not in its More menu); `tablet`: the tablet's row. */
export const rowGroups = (workflow, { tablet = false } = {}) => (workflow?.groups || []).filter((group) => !inMore(group, tablet));
/** The groups of a workflow listed only in its More menu; `tablet`: the tablet's More. */
export const moreGroups = (workflow, { tablet = false } = {}) => (workflow?.groups || []).filter((group) => inMore(group, tablet));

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
    wf.groups.splice(at, 0, { id: group.id, label: group.label, items: [...group.items], ...(group.more ? { more: true } : {}), ...(group.tabletRow ? { tabletRow: true } : {}) });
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
