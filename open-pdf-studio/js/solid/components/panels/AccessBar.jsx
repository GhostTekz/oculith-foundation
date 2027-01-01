// Panel access bar (the external editor): a 36 px strip of 20 px panel icons beside a host.
// Click = activate (the open active tab collapses its host); right-click a
// tab = Show ▸ / Hide / Attach ▸ (the context menu's panel-tab variant). The bottom bar starts with a » toggle that
// collapses or expands the bottom host.
// An edition's panel group (panelRegistry PANEL_GROUPS) is one hub button
// whose menu names its panels. What does not fit the bar goes into a
// visible More button (its count on it) whose menu names every hidden panel;
// the bar never scrolls out of sight. Collapsed, the bottom bar is a row under
// the drawing: there each tab shows its name beside the icon.

import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import { workspaceLayout } from '../../stores/workspaceLayout.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { ACCESS_BAR_PX, accessBarEntries, accessBarItems, fitAccessBar } from './panelHostLogic.js';
import { PANEL_GROUPS, getPanelEntry, panelGroupTitle, panelTitle } from './panelRegistry.js';
import { clickAccessTab, toggleHost } from './panelActions.js';
import { showPanelTabMenu } from '../../stores/contextMenuStore.js';
import { openPanelMenu } from './PanelMenu.jsx';

// A named tab's widest size (panel-hosts.css, .ws-access-row .ws-access-tab).
const NAMED_TAB_PX = 160;

const isRtl = () => document.documentElement.dir === 'rtl';

/** Chevrons point where the panel goes: in to collapse, out to expand (mirrored right to left). */
export function sideToggleIcon(host, collapsed, rtl = isRtl()) {
  const outward = (host === 'left') !== rtl ? 'chevrons-right' : 'chevrons-left';
  const inward = outward === 'chevrons-right' ? 'chevrons-left' : 'chevrons-right';
  return collapsed ? outward : inward;
}

function sideToggleTitle(host, collapsed, t) {
  const side = host === 'left' ? 'Left' : 'Right';
  const text = t(`panelHost.${collapsed ? 'expand' : 'collapse'}${side}`);
  return host === 'left' ? `${text} (Ctrl+B)` : text;
}

export default function AccessBar(props) {
  const { t } = useTranslation('common');
  const items = () => accessBarItems(workspaceLayout(), props.host);
  const collapsed = () => !!workspaceLayout().hosts[props.host]?.collapsed;
  const entries = () => accessBarEntries(workspaceLayout(), props.host, PANEL_GROUPS);

  // Room on the bar (px along it) for entries: measured, less its toggle.
  let bar;
  const [room, setRoom] = createSignal(Infinity);
  const horizontal = () => props.host === 'bottom' && collapsed();
  const measure = () => {
    if (!bar) return;
    const size = horizontal() ? bar.clientWidth : bar.clientHeight;
    if (!size) return;
    const toggles = bar.querySelectorAll(':scope > .ws-access-toggle').length;
    setRoom(size - toggles * ACCESS_BAR_PX);
  };
  onMount(() => {
    measure();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure);
      ro.observe(bar);
      onCleanup(() => ro.disconnect());
    }
  });
  const fit = () => fitAccessBar(entries(), room(), horizontal() ? { itemPx: NAMED_TAB_PX } : {});

  const panelItem = (id) => ({
    label: panelTitle(id, t) + (getPanelEntry(id)?.shortcut ? `  (${getPanelEntry(id).shortcut})` : ''),
    icon: getPanelEntry(id)?.icon, checked: items().some((i) => i.id === id && i.active),
    run: () => clickAccessTab(props.host, id),
  });
  // Next to the bar, on the drawing's side.
  const menuAt = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (props.host === 'left') return [r.right + 2, r.top];
    if (props.host === 'right') return [Math.max(4, r.left - 242), r.top];
    return [r.left, Math.max(4, r.top - 8)];
  };
  const openGroup = (e, entry) => {
    const [x, y] = menuAt(e);
    openPanelMenu(x, y, entry.panels.map(panelItem));
  };
  const openMore = (e) => {
    const [x, y] = menuAt(e);
    openPanelMenu(x, y, fit().overflow.map((entry) => (entry.kind === 'group'
      ? { label: panelGroupTitle(entry.id, t), icon: PANEL_GROUPS.find((g) => g.id === entry.id)?.icon, checked: entry.active,
          items: entry.panels.map(panelItem) }
      : panelItem(entry.id))));
  };
  const groupTip = (entry) => t('panelHost.groupPanels', {
    group: panelGroupTitle(entry.id, t), panels: entry.panels.map((id) => panelTitle(id, t)).join(', '),
  });

  // Right-click: the app context menu's panel-tab variant (Show ▸ / Hide /
  // Attach ▸, ContextMenu.jsx).
  const tabMenuAt = (e, panelId) => {
    e.preventDefault();
    e.stopPropagation();
    showPanelTabMenu(e.clientX, e.clientY, panelId, { titleOf: (id) => panelTitle(id, t) });
  };

  const name = (text) => <Show when={horizontal()}><span class="ws-access-name">{text}</span></Show>;

  return (
    <nav ref={bar} class={`ws-access-bar ws-access-${props.host}${horizontal() ? ' ws-access-row' : ''}`} role="tablist"
      aria-orientation={horizontal() ? 'horizontal' : 'vertical'} aria-label={t('panelHost.accessBar', { host: t(`panelHost.${props.host}`) })}
      onContextMenu={(e) => {
        // Right-click on the empty part: the Show ▸ list of the first tab.
        const first = items()[0]?.id;
        if (first && e.target === e.currentTarget) tabMenuAt(e, first);
        else e.preventDefault();
      }}>
      <Show when={props.host === 'bottom'}>
        <button type="button" class="ws-access-toggle" title={t('panelHost.toggleBottom')}
          aria-expanded={!collapsed()} onClick={() => toggleHost('bottom')}
          innerHTML={lucide(collapsed() ? 'chevrons-right' : 'chevrons-down')} />
      </Show>
      {/* Left and right: the same toggle at the top of the bar, pointing the
          way the panel will go; collapsed, the bar (and this) stays. */}
      <Show when={props.host !== 'bottom' && items().length > 0}>
        <button type="button" class={`ws-access-toggle ws-host-collapse ws-host-collapse-${props.host}`}
          title={sideToggleTitle(props.host, collapsed(), t)} aria-label={sideToggleTitle(props.host, collapsed(), t)}
          aria-expanded={!collapsed()} onClick={() => toggleHost(props.host)}
          innerHTML={lucide(sideToggleIcon(props.host, collapsed()))} />
      </Show>
      <For each={fit().shown}>{(item) => (
        <Show when={item.kind === 'group'} fallback={
          <button type="button" role="tab" class={`ws-access-tab${item.active ? ' active' : ''}`}
            data-panel={item.id} aria-selected={item.active} aria-label={panelTitle(item.id, t)}
            data-tip={panelTitle(item.id, t)} data-tip-key={getPanelEntry(item.id)?.shortcut || ''}
            onClick={() => clickAccessTab(props.host, item.id)}
            onContextMenu={(e) => tabMenuAt(e, item.id)}>
            <span class="ws-access-icon" innerHTML={getPanelEntry(item.id)?.icon || ''} />
            {name(panelTitle(item.id, t))}
          </button>
        }>
          <button type="button" class={`ws-access-tab ws-access-group${item.active ? ' active' : ''}`}
            data-panel-group={item.id} aria-haspopup="menu" aria-label={panelGroupTitle(item.id, t)}
            data-tip={groupTip(item)}
            onClick={(e) => openGroup(e, item)}
            onContextMenu={(e) => { if (item.activeId) tabMenuAt(e, item.activeId); else e.preventDefault(); }}>
            <span class="ws-access-icon" innerHTML={PANEL_GROUPS.find((g) => g.id === item.id)?.icon || ''} />
            {name(panelGroupTitle(item.id, t))}
            <span class="ws-access-group-mark" aria-hidden="true" />
          </button>
        </Show>
      )}</For>
      <Show when={fit().overflow.length}>
        <button type="button" class={`ws-access-tab ws-access-more${fit().overflow.some((e) => e.active) ? ' active' : ''}`}
          aria-haspopup="menu" aria-label={t('panelHost.morePanels', { count: fit().overflow.length })}
          data-tip={t('panelHost.morePanels', { count: fit().overflow.length })}
          onClick={openMore}>
          <span class="ws-access-icon" innerHTML={lucide(horizontal() ? 'chevrons-right' : 'chevrons-down')} />
          <span class="ws-access-more-count" aria-hidden="true">{fit().overflow.length}</span>
        </button>
      </Show>
    </nav>
  );
}
