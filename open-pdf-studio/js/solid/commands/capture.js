// Capture commands (WP2, docs/reference/editor/markup-tools.md): the File Attachment tool (F) and
// photos (annotations/photo-pin.js decides where they go). Labels live in common.json › capture.

import { registerCommand } from './registry.js';
import { lucide } from '../data/lucideIcons.js';
import { SHORTCUTS, shortcutKeys } from '../../tools/shortcut-table.js';
import { editable, isTool, useTool, selection } from './util.js';
import { capturePhotos, photoTarget } from '../../annotations/capture.js';
import { TOOL_OF_COMMAND } from './tools.js';
import { lastPlacement, choosePlacement, photoByRoute } from '../../annotations/photo-pin.js';
import i18next from '../../i18n/config.js';

const single = () => (selection().length === 1 ? selection()[0] : null);
const fileAttachmentKey = SHORTCUTS.find((e) => e.tool === 'fileAttachment');

TOOL_OF_COMMAND['tools.markup.fileAttachment'] = 'fileAttachment';
registerCommand({
  id: 'tools.markup.fileAttachment', label: 'common:capture.commands.fileAttachment', icon: lucide('paperclip'),
  shortcut: fileAttachmentKey ? shortcutKeys(fileAttachmentKey)[0] : null, category: 'tools.markup',
  enabled: editable, checked: () => isTool('fileAttachment'), keywords: ['attach', 'file', 'push pin', 'embed'],
  run: () => useTool('fileAttachment'),
});
// Where the photo goes (annotations/photo-pin.js photoByRoute). On a tablet
// a photo callout on the sheet, pointing at the selected markup when there
// is one; on the desktop onto the selected markup, else a photo pin. The
// caret / long-press menu picks another place, which is remembered; its
// mark shows where the next photo goes.
const placementMenu = () => {
  const target = photoTarget(selection());
  const last = lastPlacement(!!target);
  const item = (mode, label, icon, disabled = false) => ({
    label: i18next.t(`capture.placement.${label}`, { ns: 'common' }), icon: lucide(icon), disabled,
    checked: mode === last,
    run: () => choosePlacement(mode, !!target),
  });
  return [
    item('pin', 'pin', 'message-square'),
    item('callout', 'callout', 'image'),
    item('onto', 'onto', 'square-dashed-mouse-pointer', !target),
  ];
};

registerCommand({
  id: 'tools.markup.attachPhoto', label: 'common:capture.commands.attachPhoto', icon: lucide('camera'),
  category: 'tools.markup', keywords: ['capture', 'photo', 'picture', 'camera', 'as-built'],
  enabled: editable, menu: placementMenu,
  run: () => photoByRoute('files', selection()),
});
// The tablet's camera (core/capabilities.js 'camera'), by the same route.
registerCommand({
  id: 'tools.markup.takePhoto', label: 'common:capture.commands.takePhoto', icon: lucide('camera'),
  category: 'tools.markup', keywords: ['camera', 'photo', 'picture', 'capture', 'punch', 'site'],
  enabled: editable, menu: placementMenu,
  run: () => photoByRoute('camera', selection()),
});
registerCommand({
  id: 'tools.markup.viewPhotos', label: 'common:capture.commands.viewPhotos', icon: lucide('image'),
  category: 'tools.markup', keywords: ['capture', 'photo', 'viewer'],
  enabled: () => !!single() && capturePhotos(single()).length > 0,
  run: () => import('../../annotations/capture-actions.js').then((m) => m.openPhotoViewer(single())),
});
