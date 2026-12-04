// Capture commands (WP2, docs/reference/editor/markup-tools.md): the File Attachment tool (F) and
// photos. With one markup selected that may be changed a photo goes onto it;
// otherwise the photo is taken or picked first and a tap on the sheet places
// it as a photo pin (annotations/photo-pin.js). Labels live in common.json › capture.

import { registerCommand } from './registry.js';
import { lucide } from '../data/lucideIcons.js';
import { SHORTCUTS, shortcutKeys } from '../../tools/shortcut-table.js';
import { editable, isTool, useTool, selection } from './util.js';
import { capturePhotos, photoTarget } from '../../annotations/capture.js';
import { TOOL_OF_COMMAND } from './tools.js';

const single = () => (selection().length === 1 ? selection()[0] : null);
// The markup a photo goes onto, or null for a new photo pin.
const photoOnto = () => photoTarget(selection());
const fileAttachmentKey = SHORTCUTS.find((e) => e.tool === 'fileAttachment');

TOOL_OF_COMMAND['tools.markup.fileAttachment'] = 'fileAttachment';
registerCommand({
  id: 'tools.markup.fileAttachment', label: 'common:capture.commands.fileAttachment', icon: lucide('paperclip'),
  shortcut: fileAttachmentKey ? shortcutKeys(fileAttachmentKey)[0] : null, category: 'tools.markup',
  enabled: editable, checked: () => isTool('fileAttachment'), keywords: ['attach', 'file', 'push pin', 'embed'],
  run: () => useTool('fileAttachment'),
});
registerCommand({
  id: 'tools.markup.attachPhoto', label: 'common:capture.commands.attachPhoto', icon: lucide('camera'),
  category: 'tools.markup', keywords: ['capture', 'photo', 'picture', 'camera', 'as-built'],
  enabled: editable,
  run: () => {
    const ann = photoOnto();
    return import('../../annotations/capture-actions.js').then((m) => (ann ? m.attachPhotosTo(ann) : m.attachPhotosToPlace()));
  },
});
// The tablet's camera (core/capabilities.js 'camera'): a photo straight onto
// the selected markup or issue pin, or a new photo pin.
registerCommand({
  id: 'tools.markup.takePhoto', label: 'common:capture.commands.takePhoto', icon: lucide('camera'),
  category: 'tools.markup', keywords: ['camera', 'photo', 'picture', 'capture', 'punch', 'site'],
  enabled: editable,
  run: () => {
    const ann = photoOnto();
    return import('../../mobile/camera-actions.js').then((m) => (ann ? m.takePhotoOnto(ann) : m.takePhotoToPlace()));
  },
});
registerCommand({
  id: 'tools.markup.viewPhotos', label: 'common:capture.commands.viewPhotos', icon: lucide('image'),
  category: 'tools.markup', keywords: ['capture', 'photo', 'viewer'],
  enabled: () => !!single() && capturePhotos(single()).length > 0,
  run: () => import('../../annotations/capture-actions.js').then((m) => m.openPhotoViewer(single())),
});
