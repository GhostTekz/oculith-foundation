// Issue pins (issue-pin.js, issue-pin-draw.js): the record is cleaned and
// bounded, numbers run per kind, filters and counts, and the pin geometry
// puts the tip on the tapped point.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeIssue, issueJson, parseIssueJson, nextIssueNumber, newIssue, withStatus, issueLabel,
  listIssues, knownAssignees, issueCounts, isOverdue, issueContents, ISSUE_JSON_MAX,
} from './issue-pin.js';
import { pinBoxAt, pinGeometry, issuePinAppearance, pinText, PIN_ASPECT } from './issue-pin-draw.js';

const pin = (issue, page = 1) => ({ type: 'comment', page, issue });

test('a record is cleaned: unknown kind and status fall back, text is bounded, dates checked', () => {
  const r = normalizeIssue({ kind: 'bogus', status: 'x', number: '7', title: 'a\u0000b'.repeat(100), due: '2026-13-40', assignee: ' Smith Electric ' });
  assert.equal(r.kind, 'punch');
  assert.equal(r.status, 'open');
  assert.equal(r.number, 7);
  assert.ok(r.title.length <= 160 && !/\u0000/.test(r.title));
  assert.equal(r.due, '');
  assert.equal(r.assignee, 'Smith Electric');
  assert.equal(normalizeIssue(null), null);
  assert.ok(!('question' in r), 'only an RFI has question and answer');
  const rfi = normalizeIssue({ kind: 'rfi', question: 'Which panel?\nLine 2', due: '2026-12-10' });
  assert.equal(rfi.question, 'Which panel?\nLine 2');
  assert.equal(rfi.due, '2026-12-10');
});

test('JSON round trip; a foreign or oversized record is refused', () => {
  const r = normalizeIssue({ kind: 'safety', number: 3, title: 'Open floor penetration', status: 'inProgress' });
  assert.deepEqual(parseIssueJson(issueJson(r)), r);
  assert.equal(parseIssueJson('{"v":2}'), null);
  assert.equal(parseIssueJson('not json'), null);
  assert.equal(parseIssueJson('x'.repeat(ISSUE_JSON_MAX + 1)), null);
});

test('numbers run per kind; labels carry the kind', () => {
  const anns = [pin({ kind: 'punch', number: 4 }), pin({ kind: 'punch', number: 9 }), pin({ kind: 'rfi', number: 2 }), { type: 'comment' }];
  assert.equal(nextIssueNumber(anns, 'punch'), 10);
  assert.equal(nextIssueNumber(anns, 'rfi'), 3);
  assert.equal(nextIssueNumber(anns, 'safety'), 1);
  const now = new Date('2026-12-03T10:00:00Z');
  const fresh = newIssue('rfi', anns, { now, location: 'E-101' });
  assert.equal(fresh.number, 3);
  assert.equal(fresh.createdAt, '2026-12-03T10:00:00.000Z');
  assert.equal(issueLabel(fresh), 'RFI-3');
  assert.equal(issueLabel({ kind: 'punch', number: 12 }), 'P-12');
});

test('closing sets the close time, reopening clears it', () => {
  const now = new Date('2026-12-04T08:00:00Z');
  const closed = withStatus(normalizeIssue({ status: 'open' }), 'closed', now);
  assert.equal(closed.closedAt, '2026-12-04T08:00:00.000Z');
  assert.equal(withStatus(closed, 'open', now).closedAt, '');
});

test('the list filters by status, kind and assignee and sorts by kind and number', () => {
  const anns = [
    pin({ kind: 'rfi', number: 1, status: 'open', assignee: 'Architect' }),
    pin({ kind: 'punch', number: 2, status: 'closed', assignee: 'Smith Electric' }),
    pin({ kind: 'punch', number: 1, status: 'open', assignee: 'smith electric' }),
  ].map((a) => ({ ...a, issue: normalizeIssue(a.issue) }));
  assert.deepEqual(listIssues(anns).map((a) => issueLabel(a.issue)), ['P-1', 'P-2', 'RFI-1']);
  assert.deepEqual(listIssues(anns, { status: 'notClosed' }).map((a) => issueLabel(a.issue)), ['P-1', 'RFI-1']);
  assert.deepEqual(listIssues(anns, { assignee: 'SMITH' }).map((a) => issueLabel(a.issue)), ['P-1', 'P-2']);
  assert.deepEqual(listIssues(anns, { kind: 'rfi' }).length, 1);
  assert.deepEqual(knownAssignees(anns), ['Architect', 'Smith Electric']);
  assert.deepEqual(issueCounts(listIssues(anns)), { open: 2, inProgress: 0, ready: 0, closed: 1 });
});

test('overdue: past the due date and not closed', () => {
  assert.equal(isOverdue({ due: '2026-12-01', status: 'open' }, '2026-12-03'), true);
  assert.equal(isOverdue({ due: '2026-12-01', status: 'closed' }, '2026-12-03'), false);
  assert.equal(isOverdue({ due: '', status: 'open' }, '2026-12-03'), false);
});

test('the note text other readers show names the pin, status and fields', () => {
  const text = issueContents(normalizeIssue({ kind: 'punch', number: 5, title: 'Missing cover plate', status: 'open', assignee: 'Crew B', due: '2026-12-09' }));
  assert.match(text, /^P-5: Missing cover plate/);
  assert.match(text, /Assigned to: Crew B/);
  assert.match(text, /Due: 2026-12-09/);
});

test('the pin tip lands on the tap; the appearance is a closed path with the label', () => {
  const box = pinBoxAt(100, 200, 30);
  assert.equal(box.x + box.width / 2, 100);
  assert.equal(box.y + box.height, 200);
  assert.equal(box.height, 30 * PIN_ASPECT);
  const g = pinGeometry(30);
  assert.equal(g.tip.y, g.h);
  assert.equal(pinText({ kind: 'rfi', number: 3 }), 'R3');
  assert.equal(pinText({ kind: 'punch', number: 12 }), '12');
  const ap = issuePinAppearance({ kind: 'punch', number: 12, status: 'closed' }, 30);
  assert.match(ap.content, / c\n/);
  assert.match(ap.content, /\(12\) Tj/);
  assert.match(ap.content, /h B/);
  assert.ok(!/NaN|e-/.test(ap.content), 'plain PDF numbers');
});

test('zoomed out, a pin is shown at least the minimum size round the same tip', async () => {
  const { issuePinDisplayBox } = await import('./issue-pin-draw.js');
  const ann = { x: 85, y: 161, width: 30, height: 39 };
  assert.deepEqual(issuePinDisplayBox(ann, 2, 24), { x: 85, y: 161, width: 30, height: 39 }, 'large enough at 2 px per unit');
  const small = issuePinDisplayBox(ann, 0.25, 32);
  assert.equal(small.width, 128, '32 px at 0.25 px per unit');
  assert.equal(small.x + small.width / 2, 100, 'same tip x');
  assert.equal(small.y + small.height, 200, 'same tip y');
});
