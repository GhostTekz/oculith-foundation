// The workflow toolbar (WorkflowBar.jsx, workflows.js): no command is lost in
// the reorganisation (every registered command, and every command that
// existed before it, is reachable from a menu, a workflow tab or the command
// palette), every workflow tool is a registered command with an icon and en/nl
// labels, edition workflows land in tab order and in the Tools menu, the tool
// row fits by dropping labels before tools, Quick Access pins persist, and the
// workflow tab follows the profile. Real registry and state store (browser
// build of Solid, see ../../core/app-test-hooks.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();

const reg = await import('./index.js');
const { menuCommandIds, menuPathOf, MENUS, walkMenus } = await import('./menus.js');
const wf = await import('./workflows.js');
const { commandAvailable } = await import('../../core/capabilities.js');
const { paletteResults, PALETTE_HIDDEN } = await import('./palette.js');
const { planFit, planFitWithMenus, ICON_BUTTON_PX, SEPARATOR_PX, MORE_PX } = await import('../components/workflow-fit.js');
const qa = await import('../stores/quickAccess.js');
const store = await import('../stores/workflowStore.js');
const wl = await import('../stores/workspaceLayout.js');
const profiles = await import('../stores/workspaceProfiles.js');
const { state } = await import('../../core/state.ts');

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const BASELINE = JSON.parse(read('./command-baseline.json'));
const locale = (lang) => JSON.parse(read(`../../i18n/locales/${lang}/common.json`).replace(/^﻿/, ''));
const bundles = { en: locale('en'), nl: locale('nl') };
const translate = (lang, key) => key.replace(/^common:/, '').split('.').reduce((o, k) => o?.[k], bundles[lang]);
const tEn = (key, opts) => {
  const v = translate('en', key);
  return typeof v === 'string' ? v.replace(/\{\{(\w+)\}\}/g, (_, k) => opts?.[k] ?? '') : key;
};

test('no command is lost: every command is reachable from a menu, a workflow tab or the palette', () => {
  const menus = menuCommandIds();
  const workflows = wf.workflowCommandIds();
  const palette = new Set(paletteResults('', tEn, 10_000).map((r) => r.cmd.id));
  const lost = reg.listCommands().map((c) => c.id).filter((id) => !menus.has(id) && !workflows.has(id) && !palette.has(id));
  assert.deepEqual(lost, []);
  // The palette lists every command except the few that need an argument
  // (and itself); those are in a menu.
  for (const cmd of reg.listCommands()) {
    if (PALETTE_HIDDEN.has(cmd.id)) assert.ok(menus.has(cmd.id), `${cmd.id} is in a menu`);
    else assert.ok(palette.has(cmd.id), `${cmd.id} is in the palette`);
  }
});

test('no command is lost: every command from before the workflow toolbar still exists and is in a menu', () => {
  assert.ok(BASELINE.length >= 260, `baseline has ${BASELINE.length} commands`);
  const menus = menuCommandIds();
  const missing = BASELINE.filter((id) => !reg.getCommand(id));
  assert.deepEqual(missing, [], 'registered');
  assert.deepEqual(BASELINE.filter((id) => !menus.has(id)), [], 'still in a menu');
});

test('every workflow tool is a registered command with an icon and en/nl labels', () => {
  // Seven tabs at most (Microsoft's ribbon guidance); Takeoff and Compare
  // were merged in. In the order of the job: the set, measuring, review and
  // markup, output; View last.
  assert.deepEqual(wf.WORKFLOW_IDS, ['sheets', 'measure', 'review', 'markup', 'output', 'view']);
  for (const workflow of wf.WORKFLOWS) {
    for (const lang of ['en', 'nl']) {
      assert.equal(typeof translate(lang, workflow.label), 'string', `${lang} ${workflow.label}`);
      for (const group of workflow.groups) assert.equal(typeof translate(lang, group.label), 'string', `${lang} ${group.label}`);
    }
    assert.match(workflow.icon, /^<svg/);
    for (const group of workflow.groups) {
      assert.ok(group.items.length > 0, `${workflow.id}.${group.id} has tools`);
      for (const id of group.items) {
        // A tablet-only tool (the camera, the share sheet) is not registered on the desktop.
        if (!commandAvailable(id)) continue;
        const cmd = reg.getCommand(id);
        assert.ok(cmd, `${workflow.id}.${group.id}: ${id} is registered`);
        assert.match(cmd.icon || '', /^<svg/, `${id} has an icon (icon + label stay consistent)`);
      }
    }
  }
  // The workflow tabs are commands too: View ▸ Workflow ▸ <tab>, and the palette.
  for (const id of wf.WORKFLOW_IDS) {
    assert.ok(reg.getCommand(`view.workflow.${id}`), id);
    assert.deepEqual(menuPathOf(`view.workflow.${id}`), ['common:menu.view', 'common:menu.workflow']);
  }
  const takeoff = paletteResults('takeoff', tEn).map((r) => r.cmd.id);
  assert.ok(takeoff.indexOf('view.workflow.measure') >= 0 && takeoff.indexOf('view.workflow.measure') < 5, `Measure & Takeoff is found as takeoff: ${takeoff.length} ${takeoff.indexOf('view.workflow.measure')}`);
});

test('the workflows group the jobs: scale, measuring and counting in Measure & Takeoff, pages and revisions in Sheets, export in Output', () => {
  const has = (workflowId, id) => wf.getWorkflow(workflowId).groups.some((g) => g.items.includes(id));
  assert.ok(has('measure', 'tools.measure.count') && has('measure', 'window.panel.quantities'));
  assert.ok(has('measure', 'tools.measure.calibrate') && has('measure', 'tools.measure.length'));
  assert.ok(has('sheets', 'document.extractPages') && has('sheets', 'window.panel.thumbnails'));
  assert.ok(has('sheets', 'document.compare') && has('view', 'view.splitVertical') && has('view', 'window.panel.layers'));
  // The old ids still name the tab their tools went to.
  assert.equal(wf.getWorkflow('takeoff').id, 'measure');
  assert.equal(wf.getWorkflow('compare').id, 'sheets');
  assert.ok(has('output', 'file.print') && has('output', 'file.export'));
  assert.ok(has('selection', 'arrange.bringToFront') && wf.getWorkflow('selection').contextual === 'selection');
  // Opening the set is the first step: Sheets ▸ Set; a new issue is compared beside it.
  const set = wf.getWorkflow('sheets').groups[0];
  assert.equal(set.id, 'set');
  assert.deepEqual(set.items, ['file.open', 'file.openRecent', 'view.goToSheet', 'batch.combine', 'file.import']);
  assert.deepEqual(wf.getWorkflow('sheets').groups[1].items, ['document.compare', 'batch.slipSheet']);
  // Page preparation, not page setup, holds OCR; Spaces are regions of a sheet, Area a measure tool.
  const groupOf = (workflowId, id) => wf.getWorkflow(workflowId).groups.find((g) => g.items.includes(id))?.id;
  assert.equal(groupOf('sheets', 'document.ocr'), 'prepare');
  assert.equal(groupOf('measure', 'window.panel.spaces'), 'regions');
  assert.equal(groupOf('measure', 'tools.measure.area'), 'measure');
  assert.equal(groupOf('measure', 'tools.visualSearch'), 'count');
  assert.equal(groupOf('measure', 'tools.symbols.library'), 'count');
  assert.equal(groupOf('measure', 'tools.raceway.conduit'), 'runs');
  assert.equal(groupOf('output', 'batch.combine'), undefined, 'Combine opens a set (Sheets)');
});

test('every command is on one tab only (Microsoft: "Present each command on only one tab")', () => {
  const seen = new Map();
  for (const workflow of wf.WORKFLOWS) {
    if (workflow.contextual) continue;
    for (const id of workflow.groups.flatMap((g) => g.items)) {
      assert.ok(!seen.has(id) || seen.get(id) === workflow.id, `${id} on ${seen.get(id)} and ${workflow.id}`);
      seen.set(id, workflow.id);
    }
  }
  // An edition's own tab is the one home of the commands it holds.
  const edition = { id: 'trade', label: 'x', icon: '<svg/>', after: 'measure', groups: [{ id: 'g', label: 'x', items: ['tools.measure.setScale', 'file.open'] }] };
  const composed = wf.composeWorkflows(wf.BUILTIN_WORKFLOWS, [edition]);
  const where = (id) => composed.filter((w) => w.groups.some((g) => g.items.includes(id))).map((w) => w.id);
  assert.deepEqual(where('tools.measure.setScale'), ['trade']);
  assert.deepEqual(where('file.open'), ['trade']);
  assert.ok(composed.find((w) => w.id === 'measure').groups.some((g) => g.id === 'scale'), 'the rest of the group stays');
});

test('each tab leads with its everyday tools; the rarely used ones are in its More menu, by name', () => {
  const row = (id) => wf.rowGroups(wf.getWorkflow(id)).flatMap((g) => g.items);
  const inMore = (id) => wf.moreGroups(wf.getWorkflow(id)).flatMap((g) => g.items);
  // Measure & Takeoff: the scale first, then the measure tools, Length first.
  const measure = wf.rowGroups(wf.getWorkflow('measure'));
  assert.deepEqual(measure.map((g) => g.id), ['scale', 'measure', 'count', 'runs', 'results']);
  assert.deepEqual(measure[0].items, ['tools.measure.setScale', 'tools.measure.calibrate', 'tools.measure.detectScales']);
  assert.equal(measure[1].items[0], 'tools.measure.length');
  for (const id of ['tools.measure.area', 'tools.measure.count', 'tools.raceway.cableTray', 'window.panel.quantities']) assert.ok(row('measure').includes(id), id);
  for (const id of ['tools.measure.radius', 'tools.measure.radius3', 'tools.measure.diameter', 'tools.measure.arcLength',
    'tools.measure.addViewport', 'tools.parametricSymbol']) assert.ok(inMore('measure').includes(id), id);
  // Markup: the revision cloud first; the drafting edits in More.
  assert.equal(row('markup')[0], 'tools.markup.cloudPolyline');
  assert.ok(inMore('markup').includes('tools.trim') && inMore('markup').includes('tools.explode'));
  // The page panels are on the access bar; on Sheets they are in More.
  assert.ok(inMore('sheets').includes('window.panel.thumbnails') && !row('sheets').includes('window.panel.thumbnails'));
  // Snapping beside zoom on View; the display options in More.
  assert.deepEqual(wf.rowGroups(wf.getWorkflow('view')).slice(0, 2).map((g) => g.id), ['zoom', 'snap']);
  // Every More group has a name in en and nl (More lists the groups under it).
  for (const workflow of wf.BUILTIN_WORKFLOWS) {
    for (const group of wf.moreGroups(workflow)) {
      for (const lang of ['en', 'nl']) assert.equal(typeof translate(lang, group.label), 'string', `${lang} ${group.label}`);
    }
  }
  // An edition's group on a tab can be a More group too.
  const added = wf.withWorkflowGroups(wf.BUILTIN_WORKFLOWS, [{ workflow: 'view', group: { id: 'x', label: 'x', items: ['a.b'], more: true } }]);
  assert.ok(wf.moreGroups(added.find((w) => w.id === 'view')).some((g) => g.id === 'x'));
});

test('a tablet keeps the photos on the Review row, after Comment; a desktop has them in More', () => {
  const ids = (groups) => groups.map((g) => g.id);
  const review = wf.getWorkflow('review');
  const photos = ['tools.markup.attachPhoto', 'tools.markup.takePhoto'];
  // Desktop: in More, the row as the layout rules have it.
  assert.deepEqual(ids(wf.rowGroups(review)), ['select', 'comment', 'issues', 'find', 'capture']);
  for (const id of photos) assert.ok(wf.moreGroups(review).some((g) => g.items.includes(id)), id);
  // Tablet: on the row with their caret (where the photo goes), not in More.
  const row = wf.rowGroups(review, { tablet: true });
  assert.deepEqual(ids(row), ['select', 'comment', 'attach', 'issues', 'find', 'capture']);
  for (const id of photos) assert.ok(!wf.moreGroups(review, { tablet: true }).some((g) => g.items.includes(id)), id);
  // Only the photos: every other More group stays in More on a tablet.
  for (const workflow of wf.BUILTIN_WORKFLOWS) {
    const moved = wf.moreGroups(workflow).filter((g) => !wf.moreGroups(workflow, { tablet: true }).includes(g));
    assert.deepEqual(ids(moved), workflow.id === 'review' ? ['attach'] : [], workflow.id);
  }
  // An edition's group keeps the mark.
  const added = wf.withWorkflowGroups(wf.BUILTIN_WORKFLOWS, [{ workflow: 'view', group: { id: 'x', label: 'x', items: ['a.b'], more: true, tabletRow: true } }]);
  const view = added.find((w) => w.id === 'view');
  assert.ok(wf.moreGroups(view).some((g) => g.id === 'x') && wf.rowGroups(view, { tablet: true }).some((g) => g.id === 'x'));
});

test('the tool row names: a shorter name where the group says the rest, in en and nl', () => {
  const onRow = new Set(wf.BUILTIN_WORKFLOWS.flatMap((w) => wf.rowGroups(w).flatMap((g) => g.items)));
  for (const [id, key] of Object.entries(wf.ROW_LABELS)) {
    assert.ok(onRow.has(id), `${id} is on a tool row`);
    const full = tEn(reg.getCommand(id).label);
    for (const lang of ['en', 'nl']) assert.equal(typeof translate(lang, key), 'string', `${lang} ${key}`);
    assert.ok(tEn(key).length < full.length, `${id}: "${tEn(key)}" is shorter than "${full}"`);
  }
  assert.equal(tEn(wf.ROW_LABELS['tools.raceway.cableTray']), 'Cable Tray');
  // A line of help where the name leaves a choice open: the three ways to set the scale.
  for (const [id, key] of Object.entries(wf.ROW_TIPS)) {
    assert.ok(onRow.has(id), `${id} is on a tool row`);
    for (const lang of ['en', 'nl']) assert.equal(typeof translate(lang, key), 'string', `${lang} ${key}`);
  }
  for (const id of ['tools.measure.setScale', 'tools.measure.calibrate', 'tools.measure.detectScales']) assert.ok(wf.ROW_TIPS[id], id);
  assert.match(read('../components/WorkflowBar.jsx'), /data-tip-desc=\{ROW_TIPS\[props\.item\.id\]/);
});

test('a tab with a More menu keeps room for it: the row fits beside More', () => {
  const groups = [{ full: 300, count: 4 }, { full: 200, count: 3 }];
  const seps = SEPARATOR_PX;
  assert.deepEqual(planFit({ available: 500 + seps, groups }), { compactFrom: Infinity, visibleCount: Infinity });
  assert.deepEqual(planFit({ available: 500 + seps, groups, moreShown: true }), { compactFrom: 1, visibleCount: Infinity }, 'More takes its width first');
  assert.deepEqual(planFit({ available: 500 + seps + MORE_PX, groups, moreShown: true }), { compactFrom: Infinity, visibleCount: Infinity });
  // Too narrow for icons: the tools that do not fit join More, counted once.
  const narrow = planFit({ available: 4 * ICON_BUTTON_PX + MORE_PX, groups, moreShown: true });
  assert.deepEqual(narrow, { compactFrom: 0, visibleCount: 4 });
});

test('workflow groups hold 2 to 8 tools, a tab at most 5 groups on its row and 3 in More, and a tool once per tab', () => {
  for (const workflow of wf.BUILTIN_WORKFLOWS) {
    if (!workflow.contextual) assert.ok(wf.rowGroups(workflow).length <= 5, `${workflow.id}: ${wf.rowGroups(workflow).length} groups`);
    assert.ok(wf.moreGroups(workflow).length <= 3, `${workflow.id}: ${wf.moreGroups(workflow).length} groups in More`);
    if (workflow.contextual) assert.equal(wf.moreGroups(workflow).length, 0, 'a contextual tab has no More groups');
    const seen = new Set();
    for (const group of workflow.groups) {
      if (!workflow.contextual) assert.ok(group.items.length >= 2 && group.items.length <= 8, `${workflow.id}.${group.id}: ${group.items.length}`);
      for (const id of group.items) {
        assert.ok(!seen.has(id), `${workflow.id}: ${id} twice`);
        seen.add(id);
      }
    }
  }
});

test('an edition workflow goes after the tab it names, a taken id is ignored, Tools gets its submenu', () => {
  // (after: 'takeoff', the old tab, goes after the tab it was merged into)
  const extra = { id: 'trade', label: 'common:workflow.takeoff', icon: '<svg/>', after: 'takeoff', groups: [{ id: 'g', label: 'x', items: ['file.open'] }] };
  const composed = wf.composeWorkflows(wf.BUILTIN_WORKFLOWS, [extra, { ...extra, id: 'review' }]);
  assert.deepEqual(composed.filter((w) => !w.contextual).map((w) => w.id),
    ['sheets', 'measure', 'trade', 'review', 'markup', 'output', 'view']);
  const noAfter = wf.composeWorkflows(wf.BUILTIN_WORKFLOWS, [{ ...extra, after: 'nope' }]);
  assert.equal(noAfter.findIndex((w) => w.id === 'trade'), noAfter.findIndex((w) => w.contextual) - 1, 'before the contextual tabs');
  // Profiles limit the tabs; an edition's tab shows unless the list names its own.
  assert.deepEqual(wf.visibleWorkflowIds(['view', 'review']), ['review', 'view']);
  assert.deepEqual(wf.visibleWorkflowIds(['takeoff', 'compare', 'measure']), ['sheets', 'measure'], 'old ids name their new tabs');
  assert.deepEqual(wf.visibleWorkflowIds(null), wf.WORKFLOW_IDS);
  // A profile can leave the edition and add-on tabs out (Document does).
  assert.deepEqual(wf.visibleWorkflowIds(null, { addOns: false }), wf.WORKFLOW_IDS);
  assert.equal(wl.profileShowsAddOnWorkflows('document'), false);
  assert.ok(wl.PROFILE_IDS.filter((id) => id !== 'document').every((id) => wl.profileShowsAddOnWorkflows(id)));
  // Foundation has no edition workflow, so Tools has no extra submenu.
  const tools = MENUS.find((m) => m.id === 'tools');
  assert.ok(!tools.items.some((i) => i.submenu && !i.submenu.startsWith('common:menu.')));
});

test('the tool row fits: labels go from the last group first, then tools move into More', () => {
  const groups = [{ full: 300, count: 4 }, { full: 200, count: 3 }, { full: 250, count: 5 }];
  const seps = 2 * SEPARATOR_PX;
  assert.deepEqual(planFit({ available: 750 + seps, groups }), { compactFrom: Infinity, visibleCount: Infinity });
  assert.deepEqual(planFit({ available: 500 + 5 * ICON_BUTTON_PX + seps, groups }), { compactFrom: 2, visibleCount: Infinity });
  assert.deepEqual(planFit({ available: 300 + 8 * ICON_BUTTON_PX + seps, groups }), { compactFrom: 1, visibleCount: Infinity });
  assert.deepEqual(planFit({ available: 12 * ICON_BUTTON_PX + seps, groups }), { compactFrom: 0, visibleCount: Infinity });
  const narrow = planFit({ available: 6 * ICON_BUTTON_PX + SEPARATOR_PX + MORE_PX, groups });
  assert.deepEqual(narrow, { compactFrom: 0, visibleCount: 6 });
  assert.equal(planFit({ available: 10, groups }).visibleCount, 1, 'one tool always shows');
});

test('the tool row fits with the widths on screen: 48 px touch targets send more into More', () => {
  const groups = [{ full: 300, count: 4 }, { full: 200, count: 3 }, { full: 250, count: 5 }];
  const desktop = planFit({ available: 12 * ICON_BUTTON_PX + 2 * SEPARATOR_PX, groups });
  assert.equal(desktop.visibleCount, Infinity, 'desktop: twelve icons fit');
  const touch = planFit({ available: 12 * ICON_BUTTON_PX + 2 * SEPARATOR_PX, groups, iconPx: 55, separatorPx: 13, morePx: 135 });
  assert.equal(touch.compactFrom, 0);
  assert.ok(touch.visibleCount < 12, `tablet: not all twelve fit (${touch.visibleCount})`);
  assert.ok(touch.visibleCount * 55 + 135 <= 12 * ICON_BUTTON_PX + 2 * SEPARATOR_PX + 2 * 13, 'what shows fits beside More');
});

test('a tablet: the runs stay together as one "Runs" button beside More, two taps from the open tab', () => {
  const measure = wf.BUILTIN_WORKFLOWS.find((w) => w.id === 'measure');
  const runs = measure.groups.find((g) => g.id === 'runs');
  assert.equal(runs.menu, true, 'the runs group is marked to stay together');
  assert.deepEqual(runs.items, ['tools.raceway.conduit', 'tools.raceway.cableTray', 'tools.raceway.wireway', 'tools.raceway.pipe', 'tools.raceway.duct']);
  assert.deepEqual(measure.groups.filter((g) => g.menu).map((g) => g.id), ['runs'], 'no other group of the tab is');
  assert.ok(wf.BUILTIN_WORKFLOWS.every((w) => w.id === 'measure' || w.groups.every((g) => !g.menu)), 'no other tab has one');
  assert.equal(translate('en', runs.label), 'Runs');
  assert.equal(typeof translate('nl', runs.label), 'string');

  // The Measure & Takeoff row with the tablet's widths as drawn (48 px
  // targets): icon 50, separator 13, More as planFit reckons it.
  const sizes = { iconPx: 50, separatorPx: 13, morePx: 123 };
  const MENU_PX = 60;
  const GAP = 4;
  const row = wf.rowGroups(measure).map((g) => ({ full: g.items.length * 110, count: g.items.length, ...(g.menu ? { menu: true, menuPx: MENU_PX } : {}) }));
  const runsAt = wf.rowGroups(measure).indexOf(runs);
  const total = row.reduce((n, g) => n + g.count, 0);
  // The tab has a More menu of its own, so More is always on the row.
  const across = planFitWithMenus({ available: 1280 - 16, groups: row, gapPx: GAP, moreShown: true, ...sizes });
  assert.deepEqual([across.visibleCount, across.collapsed], [Infinity, []], '1280 dp across: every tool on the row, nothing folded');
  for (const [name, width] of [['800 dp upright', 800], ['600 dp', 600]]) {
    const available = width - 16;
    const plan = planFitWithMenus({ available, groups: row, gapPx: GAP, moreShown: true, ...sizes });
    assert.deepEqual(plan.collapsed, [runsAt], `${name}: the runs are one button`);
    const rest = row.filter((_, i) => i !== runsAt);
    const restCount = rest.reduce((n, g) => n + g.count, 0);
    const shown = plan.visibleCount === Infinity ? restCount : plan.visibleCount;
    assert.ok(shown >= 1 && shown < restCount, `${name}: ${shown} of ${restCount} other tools on the row, the rest in More`);
    // What shows, the separators between its groups, Runs and More fit the row.
    let left = shown;
    let groupsShown = 0;
    for (const g of rest) { if (left <= 0) break; groupsShown++; left -= g.count; }
    const used = shown * sizes.iconPx + (groupsShown - 1) * sizes.separatorPx + MENU_PX + GAP + sizes.morePx;
    assert.ok(used <= available, `${name}: the row holds what it shows (${used} <= ${available})`);
    // The runs are never in More: More lists only tools of the other groups.
    assert.ok(total - 5 - shown >= 1);
  }

  // A row wide enough for every tool, with or without labels: no button,
  // the five tools show as they do on the desktop.
  const wide = planFitWithMenus({ available: total * 50 + 4 * 13, groups: row, gapPx: GAP, ...sizes });
  assert.deepEqual(wide, { compactFrom: 0, visibleCount: Infinity, collapsed: [] }, 'labels drop first; nothing folds while every tool fits');
  const roomy = planFitWithMenus({ available: total * 110 + 4 * 13, groups: row, gapPx: GAP, ...sizes });
  assert.deepEqual(roomy, { compactFrom: Infinity, visibleCount: Infinity, collapsed: [] });

  // The desktop (no group marked, as the row there is measured): planFit unchanged.
  const desktopRow = row.map(({ full, count }) => ({ full, count }));
  for (const available of [400, 800, 1264, 4000]) {
    const { collapsed, ...plan } = planFitWithMenus({ available, groups: desktopRow, gapPx: GAP });
    assert.deepEqual(collapsed, []);
    assert.deepEqual(plan, planFit({ available, groups: desktopRow }), `desktop at ${available}`);
  }
  // A marked group with no registered tool (count 0) is never a button.
  const empty = row.map((g, i) => (i === runsAt ? { ...g, count: 0, full: 0 } : g));
  assert.deepEqual(planFitWithMenus({ available: 784, groups: empty, gapPx: GAP, ...sizes }).collapsed, []);
});

test('Quick Access: default set, pin, unpin, move, reset; kept in preferences', () => {
  state.preferences.quickAccess = null;
  assert.deepEqual(qa.quickAccessIds(), [...qa.DEFAULT_QUICK_ACCESS]);
  assert.equal(qa.pinCommand('tools.measure.count'), true);
  assert.equal(qa.pinCommand('tools.measure.count'), false, 'once');
  assert.equal(qa.isPinned('tools.measure.count'), true);
  assert.deepEqual(state.preferences.quickAccess.at(-1), 'tools.measure.count');
  assert.equal(qa.movePinned('tools.measure.count', -1), true);
  assert.equal(qa.quickAccessIds().at(-2), 'tools.measure.count');
  assert.equal(qa.movePinned('file.open', -1), false, 'first stays first');
  assert.equal(qa.unpinCommand('file.open'), true);
  assert.ok(!qa.quickAccessIds().includes('file.open'));
  assert.deepEqual(qa.normalizeQuickAccess(['a', 'a', '', 3, 'b']), ['a', 'b']);
  // A pinned tab that was merged keeps working.
  assert.deepEqual(qa.normalizeQuickAccess(['view.workflow.takeoff', 'view.workflow.compare', 'view.workflow.measure']), ['view.workflow.measure', 'view.workflow.sheets']);
  assert.equal(qa.normalizeQuickAccess(Array.from({ length: 40 }, (_, i) => `c${i}`)).length, qa.MAX_QUICK_ACCESS);
  qa.resetQuickAccess();
  assert.equal(state.preferences.quickAccess, null);
});

test('the workflow tab follows the profile; a picked tab is remembered until the profile changes', () => {
  profiles.applyWorkspaceProfile('oculith', false);
  assert.equal(store.activeWorkflow(), 'markup', 'the profile opens on its workflow');
  assert.equal(reg.isCommandChecked('view.workflow.markup'), true);
  reg.runCommand('view.workflow.measure');
  assert.equal(store.activeWorkflow(), 'measure');
  assert.equal(state.preferences.activeWorkflow, 'measure');
  profiles.applyWorkspaceProfile('quantityTakeoff', false);
  assert.equal(store.activeWorkflow(), 'measure');
  // A tab saved before the merge opens the tab it went to.
  state.preferences.activeWorkflow = 'takeoff';
  assert.equal(store.activeWorkflow(), 'measure');
  profiles.applyWorkspaceProfile('basic', false);
  assert.deepEqual(store.shownWorkflowIds(), ['sheets', 'measure', 'review', 'markup', 'output', 'view']);
  assert.equal(store.activeWorkflow(), 'review');
  // A tab the profile does not show falls back to the profile's own.
  state.preferences.activeWorkflow = 'nope';
  assert.equal(store.activeWorkflow(), 'review');
  // A contextual tab shows only while its condition holds.
  assert.equal(store.setActiveWorkflow('selection'), true);
  assert.equal(store.activeWorkflow(), 'review', 'no selection: not shown');
  assert.deepEqual(store.contextualWorkflowIds(), []);
  assert.equal(store.setActiveWorkflow('nope'), false);
  // Every profile's workflows are known tabs, and its default is one of them.
  for (const id of wl.PROFILE_IDS) {
    const layout = wl.createProfileLayout(id);
    const shown = wf.visibleWorkflowIds(layout.workflows);
    assert.ok(shown.includes(layout.workflow), `${id} opens on a shown workflow`);
    for (const w of layout.workflows || []) assert.ok(wf.WORKFLOW_IDS.includes(w), `${id}: ${w}`);
  }
  profiles.applyWorkspaceProfile('oculith', false);
});

test('Oculith ▸ Profiles lists every profile, with labels in en and nl', () => {
  const items = [];
  walkMenus((item, path) => { if (path.at(-1) === 'common:menu.profiles') items.push(item.command); });
  assert.deepEqual(items, wl.PROFILE_IDS.map((id) => `oculith.profile.${id}`));
  for (const id of wl.PROFILE_IDS) {
    for (const lang of ['en', 'nl']) assert.equal(typeof translate(lang, reg.getCommand(`oculith.profile.${id}`).label), 'string', `${lang} ${id}`);
  }
});

test('an edition can put a group on a workflow it does not own (workflowGroups)', async () => {
  const { withWorkflowGroups, BUILTIN_WORKFLOWS } = await import('./workflows.js');
  const out = withWorkflowGroups(BUILTIN_WORKFLOWS, [
    { workflow: 'takeoff', at: 0, group: { id: 'first', label: 'x', items: ['a.b'] } },
    { workflow: 'takeoff', group: { id: 'last', label: 'x', items: ['c.d'] } },
    { workflow: 'nope', group: { id: 'lost', label: 'x', items: ['e.f'] } },
    { workflow: 'takeoff', group: { id: 'scale', label: 'x', items: ['g.h'] } },
  ]);
  const takeoff = out.find((w) => w.id === 'measure');
  assert.equal(takeoff.groups[0].id, 'first');
  assert.equal(takeoff.groups.at(-1).id, 'last');
  assert.equal(takeoff.groups.filter((g) => g.id === 'scale').length, 1, 'a taken group id is ignored');
  assert.equal(BUILTIN_WORKFLOWS.find((w) => w.id === 'measure').groups[0].id, 'scale', 'the built-in list is not changed');
});
