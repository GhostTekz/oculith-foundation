// The workflow toolbar (workspaceLayout toolbar 'standard'; View ▸ Workflow
// Toolbar). Two compact rows under the menu bar:
//   1. Workflow tabs (Review, Markup, Measure, Takeoff, an edition's own,
//      Sheets, Compare, Output, View; the profile picks which show) and,
//      while a markup or image is selected, its contextual tab in the
//      accent colour. At the right: the search box that opens the command
//      palette (Ctrl+K), the Quick Access commands the user pinned, and the
//      fold toggle.
//   2. The active workflow's tools, grouped, each an icon with its label.
//      When the row is too narrow the labels go first, then the last tools
//      move into a "More" menu. A tab's rarely used tools (its `more`
//      groups) are always in More, each group under its name, except a group marked `tabletRow`
//      (the photos), which a tablet keeps on its row. On a tablet a group marked `menu` (the
//      runs) then stays together as one named menu button beside More.
// Every button runs a registry command; right-click pins or unpins it in
// Quick Access. Tooltips show the label and the shortcut (TooltipLayer).

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import {
  getCommand, commandLabel, isCommandEnabled, isCommandChecked, runCommand, commandsVersion,
} from '../commands/registry.js';
import { getWorkflow, rowGroups, moreGroups, ROW_LABELS, ROW_TIPS } from '../commands/workflows.js';
import { shortcutParts } from '../commands/shortcut-display.js';
import { activeProfile, isToolbarVisible, profileHiddenWorkflowItems } from '../stores/workspaceLayout.js';
import {
  activeWorkflow, setActiveWorkflow, shownWorkflowIds, contextualWorkflowIds,
  workflowBarCollapsed, setWorkflowBarCollapsed,
} from '../stores/workflowStore.js';
import {
  quickAccessIds, isPinned, togglePinned, unpinCommand, movePinned, resetQuickAccess,
} from '../stores/quickAccess.js';
import { workflowDirection } from './workflow-navigation.js';
import { openPanelMenu, panelMenu } from './panels/PanelMenu.jsx';
import { lucide } from '../data/lucideIcons.js';
import { createRowFit, planFitWithMenus, ROW_PADDING_PX, ICON_BUTTON_PX, MORE_PX } from './workflow-fit.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { tabletLayout, ribbonOpen, setRibbonOpen, uiTextScale, gloveMode } from '../stores/tabletStore.js';

/** The tools of a workflow's More menu: [{ id, label, items: [id…] }] (registered ids only, empty groups left out). */
export function workflowMoreGroups(workflow, known = (id) => !!getCommand(id), tablet = tabletLayout) {
  return moreGroups(workflow, { tablet }).map((group) => ({ id: group.id, label: group.label, items: group.items.filter(known) }))
    .filter((group) => group.items.length);
}

/** Flat list of the tools on a workflow's row: { id, group, first } (registered ids only). */
export function workflowItems(workflow, known = (id) => !!getCommand(id), tablet = tabletLayout) {
  const out = [];
  for (const group of rowGroups(workflow, { tablet })) {
    const ids = group.items.filter(known);
    ids.forEach((id, i) => out.push({ id, group: group.id, groupLabel: group.label, first: i === 0, ...(group.menu ? { menu: true } : {}) }));
  }
  return out;
}

function pinMenuItems(id, t) {
  const pinned = isPinned(id);
  return [{ label: pinned ? t('workflow.unpin') : t('workflow.pin'), icon: lucide(pinned ? 'pin-off' : 'pin'), run: () => togglePinned(id) }];
}

export default function WorkflowBar() {
  const { t } = useTranslation('common');
  // On a tablet the bar is the row of tabs: a tab drops its tools down over
  // the page, and they fold away after a tool is picked, on a tap outside or
  // on Esc (js/core/tablet-layout.js).
  const toolsShown = () => (tabletLayout ? ribbonOpen() : !workflowBarCollapsed());
  const pickTab = (id) => {
    if (tabletLayout) {
      setRibbonOpen(!(ribbonOpen() && activeWorkflow() === id));
      setActiveWorkflow(id);
      return;
    }
    setActiveWorkflow(id);
    if (workflowBarCollapsed()) setWorkflowBarCollapsed(false);
  };
  const afterTool = () => { if (tabletLayout) setRibbonOpen(false); };
  if (tabletLayout) {
    const outside = (e) => {
      if (!ribbonOpen()) return;
      if (e.type === 'keydown') {
        if (e.key === 'Escape' && !panelMenu()) { setRibbonOpen(false); e.preventDefault(); e.stopImmediatePropagation(); }
        return;
      }
      if (e.target?.closest?.('#workflow-bar, .ws-menu-layer')) return;
      setRibbonOpen(false);
    };
    // On window, ahead of the page's pen and touch handling (it keeps a
    // finger on the page from reaching the document).
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', outside, true);
    onCleanup(() => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', outside, true);
    });
  }
  // Space between a group's menu button and More (styles/workflow-bar.css).
  const MENU_BUTTON_GAP_PX = 4;
  const [compactFrom, setCompactFrom] = createSignal(Infinity);
  const [visibleCount, setVisibleCount] = createSignal(Infinity);
  let row;
  let tabsEl;

  const workflow = () => getWorkflow(activeWorkflow());
  // Registered tools, less those the active profile leaves off the tabs.
  const items = createMemo(() => {
    commandsVersion();
    const hidden = new Set(profileHiddenWorkflowItems(activeProfile()));
    return workflowItems(workflow(), (id) => !!getCommand(id) && !hidden.has(id));
  });
  // The tab's own More groups (rarely used tools), less the hidden ones.
  const extra = createMemo(() => {
    commandsVersion();
    const hidden = new Set(profileHiddenWorkflowItems(activeProfile()));
    return workflowMoreGroups(workflow(), (id) => !!getCommand(id) && !hidden.has(id));
  });
  // Tablet: the groups that stay together (workflows.js `menu`) and, when
  // the row cannot show every tool, show as one menu button each.
  const [collapsed, setCollapsed] = createSignal([]);
  const menuCandidates = createMemo(() => {
    if (!tabletLayout) return [];
    const out = [];
    for (const item of items()) {
      if (!item.menu) continue;
      if (out.at(-1)?.id !== item.group) out.push({ id: item.group, label: item.groupLabel, items: [] });
      out.at(-1).items.push(item);
    }
    return out;
  });
  const isCollapsed = (groupId) => collapsed().includes(groupId);
  // The tools on the row, in order: everything but the collapsed groups.
  const rowItems = createMemo(() => items().filter((item) => !isCollapsed(item.group)));
  const overflow = () => rowItems().slice(visibleCount());

  // Fit: labels on every tool when the row has room; else the last groups
  // drop their labels first (one group at a time, from the end), then the
  // tools that still do not fit go into More. Measured once per change; on
  // a tablet in the same task as the reset, and a new row is hidden until
  // it is fitted (createRowFit), so its tools never move under a finger.
  const [rowShown, setRowShown] = createSignal(true);
  // An icon-only tool with the gap after it, a separator with its margins and
  // More, as drawn now: the tablet's touch targets are wider than the desktop's.
  const measuredSizes = (el) => {
    const out = {};
    const tool = el.querySelector('[data-wf-index]');
    if (tool) {
      const group = tool.closest('.wf-group');
      const gap = group ? parseFloat(getComputedStyle(group).columnGap) || 0 : 0;
      const cs = getComputedStyle(tool);
      const icon = Math.max(tool.getBoundingClientRect().height, parseFloat(cs.minWidth) || 0);
      out.iconPx = Math.max(30, icon) + gap + 1;
    }
    const sep = el.querySelector('.wf-sep');
    if (sep) {
      const cs = getComputedStyle(sep);
      out.separatorPx = sep.getBoundingClientRect().width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
    }
    if (out.iconPx) out.morePx = Math.round(out.iconPx * (MORE_PX / ICON_BUTTON_PX));
    return out;
  };
  const rowFit = createRowFit({
    immediate: tabletLayout,
    reset: () => {
      setCompactFrom(Infinity);
      setVisibleCount(Infinity);
      setCollapsed([]);
    },
    measure: () => {
      if (!row) return false;
      const groupEls = [...row.querySelectorAll('.wf-group')];
      // A group's menu button is in the row already, out of sight, so its
      // width is known before the group gives way to it.
      const menuButton = (id) => row.querySelector(`.wf-group-menu[data-wf-group-menu="${id}"]`);
      const measured = groupEls.map((el) => {
        const button = menuButton(el.dataset.group);
        return { id: el.dataset.group, full: el.getBoundingClientRect().width, count: el.querySelectorAll('[data-wf-index]').length,
          ...(button ? { menu: true, menuPx: button.getBoundingClientRect().width } : {}) };
      });
      const plan = planFitWithMenus({
        available: row.clientWidth - 2 * ROW_PADDING_PX,
        groups: measured,
        gapPx: MENU_BUTTON_GAP_PX,
        moreShown: extra().length > 0,
        ...measuredSizes(row),
      });
      setCollapsed(plan.collapsed.map((i) => measured[i].id));
      setCompactFrom(plan.compactFrom);
      setVisibleCount(plan.visibleCount);
      return row.clientWidth > 0;
    },
    setShown: setRowShown,
    requestFrame: (fn) => requestAnimationFrame(fn),
    cancelFrame: (id) => cancelAnimationFrame(id),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
  });
  const fit = () => rowFit.fit();
  // The text size and glove mode (tablet) change the tools' widths.
  createEffect(on([activeWorkflow, () => items().length, toolsShown, uiTextScale, gloveMode], () => queueMicrotask(fit)));
  let observer = null;
  let lastWidth = 0;
  const bindRow = (el) => {
    row = el;
    observer?.disconnect();
    lastWidth = 0;
    if (!el) return;
    rowFit.mounted();
    observer = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      fit();
    });
    observer.observe(el);
  };
  onCleanup(() => { observer?.disconnect(); rowFit.dispose(); });

  const tabIds = () => shownWorkflowIds();
  const contextIds = () => contextualWorkflowIds();

  const toolSelector = 'button:not(:disabled):not(.wf-hidden):not(.wf-measure)';
  const onTabsKeyDown = (e) => {
    if (!workflowDirection(e)) return;
    if (e.key === 'ArrowDown') {
      if (!toolsShown()) pickTab(activeWorkflow());
      queueMicrotask(() => row?.querySelector(toolSelector)?.focus());
      return;
    }
    if (e.key === 'ArrowUp') return;
    const tabs = [...tabsEl.querySelectorAll('[role="tab"]')];
    const at = tabs.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
      : (at + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next]?.focus();
    tabs[next]?.click();
  };
  const onToolsKeyDown = (e) => {
    if (!workflowDirection(e)) return;
    if (e.key === 'ArrowUp') {
      tabsEl.querySelector('[role="tab"][aria-selected="true"]')?.focus();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.target.closest('button[aria-haspopup="menu"]')?.click();
      return;
    }
    const buttons = [...e.currentTarget.querySelectorAll(toolSelector)];
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : (at + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  };

  const toolMenu = (e, id) => {
    e.preventDefault();
    // A command's own choices (Take Photo: where the photo goes) come first.
    const own = getCommand(id)?.menu?.() || [];
    openPanelMenu(e.clientX, e.clientY, own.length ? [...own, { separator: true }, ...pinMenuItems(id, t)] : pinMenuItems(id, t));
  };
  const moreEntry = (id) => {
    const cmd = getCommand(id);
    return {
      label: commandLabel(cmd, t), icon: cmd.icon, checked: isCommandChecked(cmd), command: id,
      disabled: !isCommandEnabled(cmd), run: () => { afterTool(); runCommand(id); },
    };
  };
  // More: the row's tools that did not fit, then the tab's rarely used
  // tools, each group under its name.
  const openMore = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const list = [];
    let lastGroup = null;
    for (const item of overflow()) {
      if (lastGroup && item.group !== lastGroup) list.push({ separator: true });
      lastGroup = item.group;
      list.push(moreEntry(item.id));
    }
    for (const group of extra()) {
      if (list.length) list.push({ separator: true });
      list.push({ heading: t(group.label) });
      for (const id of group.items) list.push(moreEntry(id));
    }
    openPanelMenu(Math.max(4, r.right - 220), r.bottom + 2, list);
  };
  // A group shown as one button: its tools, as More lists them.
  const openGroupMenu = (e, group) => {
    const r = e.currentTarget.getBoundingClientRect();
    openPanelMenu(Math.max(4, r.right - 220), r.bottom + 2, group.items.map((item) => {
      const cmd = getCommand(item.id);
      return {
        label: commandLabel(cmd, t), icon: cmd.icon, checked: isCommandChecked(cmd), command: item.id,
        disabled: !isCommandEnabled(cmd), run: () => { afterTool(); runCommand(item.id); },
      };
    }));
  };
  const quickMenu = (e, id) => {
    e.preventDefault();
    const ids = quickAccessIds();
    const at = ids.indexOf(id);
    openPanelMenu(e.clientX, e.clientY, [
      { label: t('workflow.unpin'), icon: lucide('pin-off'), run: () => unpinCommand(id) },
      { separator: true },
      { label: t('workflow.moveLeft'), icon: lucide('chevron-left'), disabled: at <= 0, run: () => movePinned(id, -1) },
      { label: t('workflow.moveRight'), icon: lucide('chevron-right'), disabled: at >= ids.length - 1, run: () => movePinned(id, 1) },
    ]);
  };
  const openQuickCustomize = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const pinned = quickAccessIds().filter((id) => getCommand(id));
    openPanelMenu(Math.max(4, r.right - 220), r.bottom + 2, [
      ...pinned.map((id) => ({
        label: commandLabel(getCommand(id), t), icon: getCommand(id).icon, checked: true, run: () => unpinCommand(id),
      })),
      ...(pinned.length ? [{ separator: true }] : [{ label: t('workflow.quickAccessEmpty'), disabled: true }]),
      { label: t('commands.findCommands'), icon: lucide('search'), run: () => runCommand('help.findCommands') },
      { label: t('workflow.resetQuickAccess'), icon: lucide('rotate-ccw'), run: () => resetQuickAccess() },
    ]);
  };

  const ToolButton = (props) => {
    const cmd = () => getCommand(props.item.id);
    const label = () => commandLabel(cmd(), t);
    // A command may carry a shorter label for the tool row (shortLabel); the
    // tooltip and the accessible name keep the full one.
    // A shorter name for the row: the command's own, or the row's (ROW_LABELS).
    const rowLabel = () => {
      const short = cmd().shortLabel || ROW_LABELS[props.item.id];
      return short ? t(short) : label();
    };
    const checked = () => isCommandChecked(cmd());
    return (
      <button
        type="button"
        class="wf-tool"
        classList={{ active: !!checked(), 'wf-hidden': props.hidden, 'wf-icon-only': props.compact }}
        data-command={props.item.id}
        data-wf-index={props.index}
        data-tip={label()}
        data-tip-key={cmd().shortcut || ''}
        data-tip-desc={ROW_TIPS[props.item.id] ? t(ROW_TIPS[props.item.id]) : undefined}
        aria-label={label()}
        aria-pressed={checked() === undefined ? undefined : String(!!checked())}
        disabled={!isCommandEnabled(cmd())}
        onClick={() => { afterTool(); runCommand(props.item.id); }}
        onContextMenu={(e) => toolMenu(e, props.item.id)}
      >
        <span class="wf-tool-icon" innerHTML={cmd().icon || ''} />
        <Show when={!props.compact}><span class="wf-tool-label">{rowLabel()}</span></Show>
      </button>
    );
  };
  // A command with its own choices (Take Photo: where the photo goes) shows
  // a caret beside its button; the long press opens the same menu.
  const ToolCaret = (props) => (
    <Show when={getCommand(props.item.id)?.menu}>
      <button type="button" class="wf-tool-caret" classList={{ 'wf-hidden': props.hidden }}
        data-command-menu={props.item.id} aria-haspopup="menu"
        aria-label={`${commandLabel(getCommand(props.item.id), t)}: ${t('workflow.options')}`}
        data-tip={t('workflow.options')}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openPanelMenu(r.left, r.bottom + 2, getCommand(props.item.id).menu());
        }} innerHTML={lucide('chevron-down')} />
    </Show>
  );

  // Groups of the active workflow with each item's flat index.
  const groups = createMemo(() => {
    const out = [];
    rowItems().forEach((item, index) => {
      if (item.first || !out.length) out.push({ id: item.group, label: item.groupLabel, items: [] });
      out.at(-1).items.push({ item, index });
    });
    return out;
  });

  return (
    <Show when={isToolbarVisible('standard')}>
      <div class="wf-bar" id="workflow-bar" role="region" aria-label={t('workflow.bar')}
        classList={{ 'wf-contextual-active': !!getWorkflow(activeWorkflow())?.contextual, 'wf-tablet': tabletLayout, 'wf-tablet-open': tabletLayout && ribbonOpen() }}>
        <div class="wf-head">
          <div class="wf-tabs" role="tablist" aria-label={t('workflow.tabs')} ref={tabsEl} on:keydown={onTabsKeyDown}>
            <For each={tabIds()}>{(id) => {
              const wf = getWorkflow(id);
              const command = getCommand(`view.workflow.${id}`);
              return (
                <button type="button" role="tab" class="wf-tab" data-workflow={id}
                  aria-selected={activeWorkflow() === id} tabIndex={activeWorkflow() === id ? 0 : -1}
                  data-tip={t(wf.label)} data-tip-key={command?.shortcut || ''}
                  aria-expanded={tabletLayout ? ribbonOpen() && activeWorkflow() === id : undefined}
                  onClick={() => pickTab(id)}>
                  <span class="wf-tab-icon" innerHTML={wf.icon || ''} />
                  <span class="wf-tab-label">{t(wf.label)}</span>
                </button>
              );
            }}</For>
            <Show when={contextIds().length}>
              <span class="wf-tab-sep" aria-hidden="true" />
              <For each={contextIds()}>{(id) => {
                const wf = getWorkflow(id);
                return (
                  <button type="button" role="tab" class="wf-tab wf-tab-contextual" data-workflow={id}
                    aria-selected={activeWorkflow() === id} tabIndex={activeWorkflow() === id ? 0 : -1}
                    data-tip={t(wf.label)} data-tip-desc={t('workflow.contextual')}
                    aria-expanded={tabletLayout ? ribbonOpen() && activeWorkflow() === id : undefined}
                  onClick={() => pickTab(id)}>
                    <span class="wf-tab-icon" innerHTML={wf.icon || ''} />
                    <span class="wf-tab-label">{t(wf.label)}</span>
                  </button>
                );
              }}</For>
            </Show>
          </div>
          <div class="wf-head-end">
            <button type="button" class="wf-search" id="workflow-search"
              data-tip={t('workflow.search')} data-tip-key={getCommand('help.findCommands')?.shortcut || ''}
              aria-label={t('workflow.search')} onClick={() => runCommand('help.findCommands')}>
              <span class="wf-search-icon" innerHTML={lucide('search')} />
              <span class="wf-search-text">{t('workflow.search')}</span>
              <span class="wf-search-keys" aria-hidden="true">
                <For each={shortcutParts(getCommand('help.findCommands')?.shortcut)}>{(k) => <kbd>{k}</kbd>}</For>
              </span>
            </button>
            <div class="wf-quick" role="toolbar" aria-label={t('workflow.quickAccess')}>
              <For each={quickAccessIds().filter((id) => { commandsVersion(); return !!getCommand(id); })}>{(id) => {
                const cmd = getCommand(id);
                const label = () => commandLabel(cmd, t);
                return (
                  <button type="button" class="wf-quick-btn" data-command={id}
                    classList={{ active: !!isCommandChecked(cmd) }}
                    data-tip={label()} data-tip-key={cmd.shortcut || ''} aria-label={label()}
                    disabled={!isCommandEnabled(cmd)}
                    onClick={() => runCommand(id)} onContextMenu={(e) => quickMenu(e, id)}
                    innerHTML={cmd.icon || lucide('command')} />
                );
              }}</For>
              <button type="button" class="wf-quick-menu" aria-haspopup="menu"
                data-tip={t('workflow.quickAccessMenu')} aria-label={t('workflow.quickAccessMenu')}
                onClick={openQuickCustomize} innerHTML={lucide('chevron-down')} />
            </div>
            <button type="button" class="wf-fold"
              data-tip={workflowBarCollapsed() ? t('workflow.expand') : t('workflow.collapse')}
              aria-label={workflowBarCollapsed() ? t('workflow.expand') : t('workflow.collapse')}
              aria-expanded={!workflowBarCollapsed()}
              onClick={() => setWorkflowBarCollapsed(!workflowBarCollapsed())}
              innerHTML={lucide(workflowBarCollapsed() ? 'panel-top-open' : 'panel-top-close')} />
          </div>
        </div>
        <Show when={toolsShown()}>
          <div class="wf-tools" role="toolbar" classList={{ 'wf-fitting': !rowShown() }}
            aria-label={workflow() ? t(workflow().label) : ''} ref={bindRow} on:keydown={onToolsKeyDown}>
            <For each={groups()}>{(group, gi) => (
              <Show when={group.items.some(({ index }) => index < visibleCount())}>
                <Show when={gi() > 0}><span class="wf-sep" role="separator" /></Show>
                <div class="wf-group" role="group" aria-label={t(group.label)} data-group={group.id}>
                  <For each={group.items}>{({ item, index }) => (
                    <><ToolButton item={item} index={index} hidden={index >= visibleCount()} compact={gi() >= compactFrom()} />
                      <ToolCaret item={item} hidden={index >= visibleCount()} /></>
                  )}</For>
                </div>
              </Show>
            )}</For>
            {/* Tablet: a group that stays together, as one button with its
                name. Out of sight (only measured) while its tools show. */}
            <For each={menuCandidates()}>{(group) => (
              <button type="button" class="wf-group-menu" aria-haspopup="menu"
                classList={{ 'wf-measure': !isCollapsed(group.id), active: group.items.some((item) => !!isCommandChecked(getCommand(item.id))) }}
                data-wf-group-menu={group.id} data-overflow={group.items.map((item) => item.id).join(' ')} aria-label={t(group.label)}
                aria-hidden={isCollapsed(group.id) ? undefined : 'true'} tabIndex={isCollapsed(group.id) ? undefined : -1}
                onClick={(e) => openGroupMenu(e, group)}>
                <span>{t(group.label)}</span>
                <span class="wf-more-icon" innerHTML={lucide('chevron-down')} />
              </button>
            )}</For>
            <Show when={overflow().length || extra().length}>
              <button type="button" class="wf-more" aria-haspopup="menu" data-tip={t('workflow.more')}
                data-more={[...overflow().map((item) => item.id), ...extra().flatMap((group) => group.items)].join(' ')}
                onClick={openMore}>
                <span>{t('workflow.moreShort')}</span>
                <span class="wf-more-icon" innerHTML={lucide('chevron-down')} />
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
