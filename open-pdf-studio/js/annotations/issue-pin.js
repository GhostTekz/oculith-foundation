// Issue pins: punch items, RFIs, observations and safety items placed on a
// sheet. A pin is a note markup (type 'comment', a /Text annotation in the
// PDF) with an `issue` record; photos are the markup's capture photos
// (capture.js). Everything lives in the PDF: no account, no server.
//
//   ann.issue = { v: 1, kind, number, title, status, assignee, due,
//                 location, notes, question, answer, createdAt, closedAt,
//                 look? }   look 'photo': a photo pin (photo-pin-draw.js)
//
// The saver writes the record as JSON in /OPS_IssueV1, sets /Contents to a
// readable summary and draws a numbered pin as the appearance, so other
// readers show the pin and its text. No DOM, no app state: node tests load it.

export const ISSUE_SCHEMA_VERSION = 1;
export const ISSUE_KEY = 'OPS_IssueV1';
export const ISSUE_KINDS = Object.freeze(['punch', 'rfi', 'observation', 'safety']);
export const ISSUE_STATUSES = Object.freeze(['open', 'inProgress', 'ready', 'closed']);
export const ISSUE_PIN_SIZE = 30;
export const ISSUE_JSON_MAX = 16384;
const TEXT_MAX = { title: 160, assignee: 80, location: 120, notes: 4000, question: 4000, answer: 4000 };

const PREFIX = { punch: 'P', rfi: 'RFI', observation: 'OBS', safety: 'S' };
const STATUS_COLOR = { open: '#dc2626', inProgress: '#d97706', ready: '#2563eb', closed: '#16a34a' };

function cleanText(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string') return '';
  let text = value.replace(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f]/gu : /[\u0000-\u001f\u007f]/gu, multiline ? '' : ' ');
  text = text.trim();
  return text.length > max ? text.slice(0, max) : text;
}

const isoDay = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : '');
const isoTime = (value) => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : '');

/** A clean issue record, or null when `raw` is not one. */
export function normalizeIssue(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = ISSUE_KINDS.includes(raw.kind) ? raw.kind : 'punch';
  const status = ISSUE_STATUSES.includes(raw.status) ? raw.status : 'open';
  const number = Math.round(Number(raw.number));
  const out = {
    v: ISSUE_SCHEMA_VERSION,
    kind,
    number: Number.isFinite(number) && number > 0 && number < 1e6 ? number : 0,
    title: cleanText(raw.title, TEXT_MAX.title),
    status,
    assignee: cleanText(raw.assignee, TEXT_MAX.assignee),
    due: isoDay(raw.due),
    location: cleanText(raw.location, TEXT_MAX.location),
    notes: cleanText(raw.notes, TEXT_MAX.notes, { multiline: true }),
    createdAt: isoTime(raw.createdAt),
    closedAt: status === 'closed' ? isoTime(raw.closedAt) : '',
  };
  // A photo pin (photo-pin.js) is an observation drawn as a camera bubble.
  if (raw.look === 'photo') out.look = 'photo';
  if (kind === 'rfi') {
    out.question = cleanText(raw.question, TEXT_MAX.question, { multiline: true });
    out.answer = cleanText(raw.answer, TEXT_MAX.answer, { multiline: true });
  }
  return out;
}

/** The record as saved in /OPS_IssueV1. */
export function issueJson(issue) {
  const clean = normalizeIssue(issue);
  return clean ? JSON.stringify(clean) : '';
}

/** A record read from a PDF (untrusted), or null. */
export function parseIssueJson(text) {
  if (typeof text !== 'string' || !text || text.length > ISSUE_JSON_MAX) return null;
  try {
    const raw = JSON.parse(text);
    if (!raw || raw.v !== ISSUE_SCHEMA_VERSION) return null;
    return normalizeIssue(raw);
  } catch {
    return null;
  }
}

/** A photo pin: an issue pin drawn as a camera bubble with its photo count. */
export const isPhotoPin = (ann) => !!(ann && ann.type === 'comment' && ann.issue && ann.issue.look === 'photo');

export const isIssuePin = (ann) => !!(ann && ann.type === 'comment' && ann.issue && typeof ann.issue === 'object');

/** "P-12", "RFI-3": the kind's prefix and the number. */
export function issueLabel(issue) {
  const prefix = PREFIX[issue?.kind] || 'P';
  return issue?.number ? `${prefix}-${issue.number}` : prefix;
}

/** The pin colour for a status. */
export const issueStatusColor = (status) => STATUS_COLOR[status] || STATUS_COLOR.open;

/** The next number for `kind` in a document (numbers run per kind). */
export function nextIssueNumber(annotations, kind) {
  let max = 0;
  for (const ann of annotations || []) {
    if (isIssuePin(ann) && ann.issue.kind === kind) max = Math.max(max, Number(ann.issue.number) || 0);
  }
  return max + 1;
}

/** A new record with defaults (`now` is injectable for tests). */
export function newIssue(kind, annotations, { now = new Date(), location = '', assignee = '' } = {}) {
  const k = ISSUE_KINDS.includes(kind) ? kind : 'punch';
  return normalizeIssue({
    kind: k, number: nextIssueNumber(annotations, k), status: 'open', title: '', assignee, location,
    createdAt: now.toISOString(),
  });
}

/** A status change keeps the close time: set when closed, cleared when reopened. */
export function withStatus(issue, status, now = new Date()) {
  const next = { ...issue, status };
  if (status === 'closed' && issue.status !== 'closed') next.closedAt = now.toISOString();
  return normalizeIssue(next);
}

/** Readable text for /Contents (other readers show it in the note). */
export function issueContents(issue, labels = {}) {
  const l = (key, fallback) => labels[key] || fallback;
  const lines = [`${issueLabel(issue)}${issue.title ? `: ${issue.title}` : ''}`];
  lines.push(`${l('status', 'Status')}: ${l(`status_${issue.status}`, issue.status)}`);
  if (issue.assignee) lines.push(`${l('assignee', 'Assigned to')}: ${issue.assignee}`);
  if (issue.due) lines.push(`${l('due', 'Due')}: ${issue.due}`);
  if (issue.location) lines.push(`${l('location', 'Location')}: ${issue.location}`);
  if (issue.question) lines.push(`${l('question', 'Question')}: ${issue.question}`);
  if (issue.answer) lines.push(`${l('answer', 'Proposed answer')}: ${issue.answer}`);
  if (issue.notes) lines.push(issue.notes);
  return lines.join('\n');
}

/** Whether an issue is overdue on `today` ('YYYY-MM-DD'). */
export const isOverdue = (issue, today) => !!(issue?.due && issue.status !== 'closed' && issue.due < today);

/**
 * The issue pins of a document, filtered and sorted (kind, then number).
 * filter: { status?: 'open'|'notClosed'|status, kind?, assignee? (case-insensitive) }
 */
export function listIssues(annotations, filter = {}) {
  const wantAssignee = String(filter.assignee || '').trim().toLocaleLowerCase();
  return (annotations || []).filter((ann) => {
    if (!isIssuePin(ann)) return false;
    const i = ann.issue;
    if (filter.kind && i.kind !== filter.kind) return false;
    if (filter.status === 'notClosed' && i.status === 'closed') return false;
    if (filter.status && filter.status !== 'notClosed' && i.status !== filter.status) return false;
    if (wantAssignee && !String(i.assignee || '').toLocaleLowerCase().includes(wantAssignee)) return false;
    return true;
  }).sort((a, b) => ISSUE_KINDS.indexOf(a.issue.kind) - ISSUE_KINDS.indexOf(b.issue.kind)
    || (a.issue.number || 0) - (b.issue.number || 0) || (a.page || 0) - (b.page || 0));
}

/** Assignees used in a document, for the form's suggestions. */
export function knownAssignees(annotations) {
  const seen = new Map();
  for (const ann of annotations || []) {
    const name = isIssuePin(ann) ? String(ann.issue.assignee || '').trim() : '';
    if (name && !seen.has(name.toLocaleLowerCase())) seen.set(name.toLocaleLowerCase(), name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Counts per status (for the report and the list header). */
export function issueCounts(pins) {
  const counts = Object.fromEntries(ISSUE_STATUSES.map((s) => [s, 0]));
  for (const ann of pins) counts[ann.issue.status] = (counts[ann.issue.status] || 0) + 1;
  return counts;
}
