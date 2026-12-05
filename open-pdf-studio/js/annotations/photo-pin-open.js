// A tap with Select on a photo pin (select-tool.js): its photos open in the
// viewer; a pin drawn as part of a cluster zooms in round the tap instead,
// so the pins come apart.

import { getActiveDocument } from '../core/state.js';
import { photoPinCluster } from './issue-pin-draw.js';

export async function openPhotoPin(ann, e = null) {
  const doc = getActiveDocument();
  const cluster = ann?.type === 'photoCallout' ? null : photoPinCluster(ann, doc?.annotations);
  if (cluster && cluster.members.length > 1 && e && Number.isFinite(e.clientX)) {
    const { zoomAtPoint } = await import('../pdf/pdf-viewport.js');
    zoomAtPoint(e.clientX, e.clientY, 2);
    return 'zoom';
  }
  const { openPhotoViewer } = await import('./capture-actions.js');
  openPhotoViewer(ann);
  return 'viewer';
}
