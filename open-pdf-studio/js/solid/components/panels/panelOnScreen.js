// Whether a panel's body is on screen: the active tab of an open host, or
// popped out into a window of its own. A body stays mounted while another tab
// is shown (PanelHost.jsx), so a list that reads every markup would rerun on
// each page of markups loading; such a list reads the document only while its
// panel is on screen, and catches up when the panel is shown.
import { workspaceLayout } from '../../stores/workspaceLayout.js';
import { isPanelShown } from './panelHostLogic.js';
import { popoutIds } from '../../../ui/panels/panel-popout.js';

export function panelOnScreen(panelId, layout = workspaceLayout(), popouts = popoutIds()) {
  return isPanelShown(layout, panelId) || popouts.includes(panelId);
}
