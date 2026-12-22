// Small popup menu for the panel hosts: the access-bar tab context menu
// (Show ▸ / Hide / Attach ▸) and the header "Title ▾" panel menu.
// Items: { label, icon?, checked?, disabled?, run?, items? (submenu), command?
// (the registry command it runs, as data-command) } or
// { separator: true }, or { heading: 'text' } (a small caption over the items
// that follow it, not a command). One menu at a time; Esc or a click outside closes it.
// (WP4 restyles the app context menus; this one already uses the same
// 26 px rows with an icon column and ▸ submenus.)

import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import { panelMenuAction } from '../workflow-navigation.js';

const [menu, setMenu] = createSignal(null);

/** Open a menu at viewport coordinates. */
export function openPanelMenu(x, y, items) {
  setMenu({ x, y, items, opener: document.activeElement });
}

export function closePanelMenu() {
  setMenu(null);
}

export { menu as panelMenu };

function closeToOpener() {
  const opener = menu()?.opener;
  closePanelMenu();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}

function focusFirst(list) {
  if (!list?.isConnected) return;
  (list.querySelector(':scope > .ws-menu-item:not(.disabled)') || list).focus({ preventScroll: true });
}

function MenuList(props) {
  const [openSub, setOpenSub] = createSignal(-1);
  const rows = [];
  let list;
  onMount(() => {
    // Measure the actual labels and headings, including the tablet's larger rows.
    const rect = list.getBoundingClientRect();
    const dy = Math.min(0, window.innerHeight - 4 - rect.bottom);
    if (props.root) {
      const host = list.parentElement;
      host.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - rect.width - 4)) + 'px';
      host.style.top = Math.max(4, rect.top + dy) + 'px';
      focusFirst(list);
    } else {
      if (rect.right > window.innerWidth - 4) { list.style.left = 'auto'; list.style.right = '100%'; }
      list.style.top = (-4 + Math.max(4 - rect.top, dy)) + 'px';
    }
  });
  const navigate = e => {
    const index = rows.indexOf(document.activeElement);
    const action = panelMenuAction(e, props.items, index, props.root);
    switch (action?.type) {
      case 'move':
        setOpenSub(-1);
        rows[action.index]?.focus();
        break;
      case 'openSubmenu':
        setOpenSub(index);
        queueMicrotask(() => focusFirst(rows[index]?.querySelector('.ws-menu')));
        break;
      case 'closeSubmenu': props.back(); break;
      case 'activate': rows[index]?.click(); break;
      case 'close': closeToOpener(); break;
    }
  };
  return (
    <div class="ws-menu" role="menu" style={props.style} ref={list} tabindex="-1" on:keydown={navigate}
      // A menu without submenus may scroll when it is taller than the window
      // (touch-sized rows on a tablet); one with submenus cannot, they would be cut.
      classList={{ 'ws-menu-flat': !!props.root && !props.items.some((item) => item.items) }}
      onContextMenu={(e) => e.preventDefault()}>
      <For each={props.items}>{(item, i) => (
        <Show when={!item.separator && !item.heading} fallback={item.heading
          ? <div class="ws-menu-heading" role="presentation">{item.heading}</div>
          : <div class="ws-menu-sep" role="separator" />}>
          <div class={`ws-menu-item${item.disabled ? ' disabled' : ''}${item.items ? ' has-sub' : ''}`}
            ref={el => { rows[i()] = el; }} role="menuitem" tabindex="-1" aria-disabled={item.disabled ? 'true' : undefined}
            data-command={item.command || undefined}
            title={item.title || undefined}
            aria-haspopup={item.items ? 'menu' : undefined}
            aria-checked={item.checked === undefined ? undefined : String(!!item.checked)}
            onPointerEnter={() => setOpenSub(item.items ? i() : -1)}
            onClick={(e) => {
              e.stopPropagation();
              if (item.disabled) return;
              if (item.items) { setOpenSub(i()); return; }
              closeToOpener();
              item.run?.();
            }}>
            <span class="ws-menu-icon" innerHTML={item.icon || ''} />
            <span class="ws-menu-check">{item.checked ? '✓' : ''}</span>
            <span class="ws-menu-label">{item.label}</span>
            <Show when={item.items}><span class="ws-menu-arrow" aria-hidden="true">{'▸'}</span></Show>
            <Show when={item.items && openSub() === i()}>
              <MenuList items={item.items} style={{ left: '100%', top: '-4px' }}
                back={() => { setOpenSub(-1); rows[i()]?.focus(); }} />
            </Show>
          </div>
        </Show>
      )}</For>
    </div>
  );
}

/** Render once (PanelHost mounts it); position: fixed, so DOM place does not matter. */
export function PanelMenuLayer() {
  let root;
  onMount(() => {
    const dismiss = (e) => {
      if (!menu()) return;
      if (e.type === 'keydown') {
        if (e.key === 'Escape' && !root?.contains(e.target)) {
          e.preventDefault(); e.stopImmediatePropagation(); closeToOpener();
        }
        return;
      }
      if (!root?.contains(e.target)) closePanelMenu();
    };
    // On window: a finger on the page is stopped before the document.
    window.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', dismiss, true);
    window.addEventListener('blur', closePanelMenu);
    onCleanup(() => {
      window.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', dismiss, true);
      window.removeEventListener('blur', closePanelMenu);
    });
  });
  return (
    <Show when={menu()} keyed>{m => (
      <div class="ws-menu-layer" ref={root} style={{ left: m.x + 'px', top: m.y + 'px' }}>
        <MenuList items={m.items} root />
      </div>
    )}</Show>
  );
}
