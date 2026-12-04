// Issue pins (annotations/issue-actions.js): the Issue Pin tool, the Issues
// list with the punch report, and editing the selected pin. Labels live in
// common.json › issues.
import { registerCommand } from './registry.js';
import { lucide } from '../data/lucideIcons.js';
import { editable, isTool, useTool, selection, hasPdf } from './util.js';
import { TOOL_OF_COMMAND } from './tools.js';
import { isIssuePin } from '../../annotations/issue-pin.js';

const single = () => (selection().length === 1 ? selection()[0] : null);

TOOL_OF_COMMAND['tools.markup.issuePin'] = 'issuePin';
registerCommand({
  id: 'tools.markup.issuePin', label: 'common:issues.commands.issuePin', icon: lucide('map-pin'),
  category: 'tools.markup', enabled: editable, checked: () => isTool('issuePin'),
  keywords: ['punch', 'punch list', 'rfi', 'issue', 'observation', 'safety', 'pin', 'snag', 'deficiency'],
  run: () => useTool('issuePin'),
});
registerCommand({
  id: 'tools.markup.issues', label: 'common:issues.commands.issues', icon: lucide('list-checks'),
  category: 'tools.markup', enabled: hasPdf,
  keywords: ['punch', 'punch list', 'punch report', 'rfi', 'issues', 'report', 'csv', 'xlsx'],
  run: () => import('../stores/dialogStore.js').then((m) => m.openDialog('issues')),
});
registerCommand({
  id: 'tools.markup.editIssue', label: 'common:issues.commands.editIssue', icon: lucide('file-pen-line'),
  category: 'tools.markup', keywords: ['punch', 'rfi', 'issue', 'status'],
  enabled: () => editable() && isIssuePin(single()) && !single().locked,
  run: () => import('../../annotations/issue-actions.js').then((m) => m.editIssue(single())),
});
