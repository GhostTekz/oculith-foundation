import { menuKeyAction } from './menubar/menuModel.js';

// These native key handlers run on the focused control, before the drawing's
// document-level handlers. Otherwise the same arrow can move a selected
// markup and change the focused tool, creating a spurious undo entry.
export function workflowDirection(event) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return null;
  event.preventDefault();
  event.stopPropagation();
  return event.key;
}

export function panelMenuAction(event, items, index, root) {
  // Even an unassigned key (Delete, for example) belongs to the open menu.
  event.stopPropagation();
  if (event.key !== 'Tab') event.preventDefault();
  const rows = items.map(item => ({
    kind: item.separator || item.heading ? 'separator' : item.items ? 'submenu' : 'command',
    enabled: !item.disabled,
  }));
  const action = menuKeyAction(event.key, rows, index, root ? 0 : 1);
  // Panel menus have no adjacent top-level menu.
  return action?.type === 'switchMenu' ? null : action;
}
