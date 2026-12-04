// Capture commands (WP2, docs/reference/editor/markup-tools.md): the File Attachment tool (F) and
// photos (annotations/photo-pin.js decides where they go). Labels live in common.json › capture.

import { registerCommand } from './registry.js';
import { lucide } from '../data/lucideIcons.js';
import { SHORTCUTS, shortcutKeys } from '../../tools/shortcut-table.js';
import { editable, isTool, useTool, selection } from './util.js';
import { capturePhotos, photoTarget } from '../../annotations/capture.js';
import { TOOL_OF_COMMAND } from './tools.js';
import { photoRoute, lastPlacement, choosePlacement, takeChosenPlacement } from '../../annotations/photo-pin.js';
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
// Where the photo goes (annotations/photo-pin.js photoRoute): onto the one
// selected markup that may change, else the last placement (a pin by
// default) placed by a tap. The long-press menu picks it for the next photo.
const route = () => photoRoute(selection(), takeChosenPlacement(), lastPlacement());
const placementMenu = () => {
  const target = photoTarget(selection());
  const last = lastPlacement();
  const item = (mode, label, icon, disabled = false) => ({
    label: i18next.t(`capture.placement.${label}`, { ns: 'common' }), icon: lucide(icon), disabled,
    checked: mode === 'onto' ? !!target : !target && mode === last,
    run: () => choosePlacement(mode),
  });
  return [
    item('onto', 'onto', 'square-dashed-mouse-pointer', !target),
    item('pin', 'pin', 'message-square'),
    item('picture', 'picture', 'image'),
  ];
};

registerCommand({
  id: 'tools.markup.attachPhoto', label: 'common:capture.commands.attachPhoto', icon: lucide('camera'),
  category: 'tools.markup', keywords: ['capture', 'photo', 'picture', 'camera', 'as-built'],
  enabled: editable, menu: placementMenu,
  run: () => {
    const r = route();
    return import('../../annotations/capture-actions.js').then((m) => (r.kind === 'onto'
      ? m.attachPhotosTo(r.target, { announce: true })
      : m.attachPhotosToPlace({ mode: r.kind, ontoId: r.target?.id || null })));
  },
});
// The tablet's camera (core/capabilities.js 'camera'): a photo onto the
// selected markup or issue pin, or placed by a tap as a pin or a picture.
registerCommand({
  id: 'tools.markup.takePhoto', label: 'common:capture.commands.takePhoto', icon: lucide('camera'),
  category: 'tools.markup', keywords: ['camera', 'photo', 'picture', 'capture', 'punch', 'site'],
  enabled: editable, menu: placementMenu,
  run: () => {
    const r = route();
    return import('../../mobile/camera-actions.js').then((m) => (r.kind === 'onto'
      ? m.takePhotoOnto(r.target, { announce: true })
      : m.takePhotoToPlace({ mode: r.kind, ontoId: r.target?.id || null })));
  },
});
registerCommand({
  id: 'tools.markup.viewPhotos', label: 'common:capture.commands.viewPhotos', icon: lucide('image'),
  category: 'tools.markup', keywords: ['capture', 'photo', 'viewer'],
  enabled: () => !!single() && capturePhotos(single()).length > 0,
  run: () => import('../../annotations/capture-actions.js').then((m) => m.openPhotoViewer(single())),
});
