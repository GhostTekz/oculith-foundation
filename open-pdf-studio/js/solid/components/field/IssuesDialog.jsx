// The Issues list ('issues' dialog): the drawing's issue pins filtered by
// status, kind and assignee, with counts; a row goes to its pin, a long
// press or the pencil edits it. The punch report (PDF, CSV, XLSX) is made
// from the rows shown (annotations/punch-report-app.js).
import { createSignal, createMemo, For, Show, onMount, onCleanup } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { getActiveDocument } from '../../../core/state.js';
import { canShare } from '../../../mobile/share-actions.js';
import { ISSUE_KINDS, ISSUE_STATUSES, listIssues, issueLabel, issueStatusColor, issueCounts, isOverdue } from '../../../annotations/issue-pin.js';

export default function IssuesDialog() {
  const { t } = useTranslation('common');
  const [rev, setRev] = createSignal(0);
  const [status, setStatus] = createSignal('notClosed');
  const [kind, setKind] = createSignal('');
  const [assignee, setAssignee] = createSignal('');
  const [formats, setFormats] = createSignal(['pdf', 'csv', 'xlsx']);
  const [busy, setBusy] = createSignal(false);
  const bump = () => setRev((v) => v + 1);
  onMount(() => window.addEventListener('ocudraw:issues-changed', bump));
  onCleanup(() => window.removeEventListener('ocudraw:issues-changed', bump));

  const doc = () => { rev(); return getActiveDocument(); };
  const filter = () => ({ status: status() === 'all' ? '' : status(), kind: kind(), assignee: assignee() });
  const pins = createMemo(() => listIssues(doc()?.annotations, filter()));
  const counts = createMemo(() => issueCounts(listIssues(doc()?.annotations, { kind: kind(), assignee: assignee() })));
  const today = new Date().toISOString().slice(0, 10);
  // Sheet number and title as the Sheets panel shows them (sets/sheet-name.js).
  const [namer, setNamer] = createSignal(null);
  onMount(async () => {
    const { sheetNamerForDocument } = await import('../../../sets/sheet-name.js');
    const d = getActiveDocument();
    const n = await sheetNamerForDocument(d, (page) => t('issues.pageN', { page }));
    setNamer(() => n);
  });
  const sheetOf = (page) => (namer() ? namer()(page) : t('issues.pageN', { page }));
  const filterText = () => {
    const parts = [status() === 'all' ? t('issues.filterAll') : status() === 'notClosed' ? t('issues.filterNotClosed') : t(`issues.status.${status()}`)];
    if (kind()) parts.push(t(`issues.kind.${kind()}`));
    if (assignee().trim()) parts.push(`${t('issues.fields.assignee')}: ${assignee().trim()}`);
    return t('issues.reportFilter', { filter: parts.join(', ') });
  };
  const toggleFormat = (f) => setFormats(formats().includes(f) ? formats().filter((x) => x !== f) : [...formats(), f]);
  const close = () => closeDialog('issues');
  const go = (ann) => import('../../../annotations/issue-actions.js').then((m) => m.goToIssue(ann));
  const edit = (ann) => import('../../../annotations/issue-actions.js').then((m) => m.editIssue(ann));
  const report = async () => {
    if (busy() || !pins().length || !formats().length) return;
    setBusy(true);
    try {
      const m = await import('../../../annotations/punch-report-app.js');
      await m.sharePunchReport(pins(), { formats: formats(), filterText: filterText() });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('issues.listTitle')}
      dialogClass="issues-dialog"
      onClose={close}
      footer={
        <div class="field-dialog-footer">
          <span class="field-label">{t('issues.report')}</span>
          <For each={['pdf', 'csv', 'xlsx']}>{(f) => (
            <label class="field-check"><input type="checkbox" data-format={f} checked={formats().includes(f)} onChange={() => toggleFormat(f)} />
              {t(`issues.report${f[0].toUpperCase()}${f.slice(1)}`)}</label>
          )}</For>
          <span class="field-footer-gap" />
          <button class="pref-btn" onClick={close}>{t('close')}</button>
          <button class="pref-btn pref-btn-primary" id="issues-report" disabled={busy() || !pins().length || !formats().length}
            onClick={report}>{canShare() ? t('issues.reportShare') : t('issues.reportSave')}</button>
        </div>
      }
    >
      <div class="issues-filters">
        <div class="field-segments" role="radiogroup" aria-label={t('issues.fields.status')}>
          <For each={['notClosed', 'all', ...ISSUE_STATUSES]}>{(s) => (
            <button type="button" role="radio" aria-checked={status() === s} classList={{ on: status() === s }} data-filter-status={s}
              style={ISSUE_STATUSES.includes(s) ? { '--seg-color': issueStatusColor(s) } : {}} onClick={() => setStatus(s)}>
              {s === 'all' ? t('issues.filterAll') : s === 'notClosed' ? t('issues.filterNotClosed') : `${t(`issues.status.${s}`)} ${counts()[s]}`}
            </button>
          )}</For>
        </div>
        <div class="issues-filter-row">
          <select class="field-input" id="issues-kind" value={kind()} onChange={(e) => setKind(e.currentTarget.value)}>
            <option value="">{t('issues.filterAll')}</option>
            <For each={ISSUE_KINDS}>{(k) => <option value={k}>{t(`issues.kind.${k}`)}</option>}</For>
          </select>
          <input class="field-input" id="issues-assignee" placeholder={t('issues.filterAssignee')} value={assignee()} onInput={(e) => setAssignee(e.currentTarget.value)} />
          <span class="issues-count">{t('issues.count', { count: pins().length })}</span>
        </div>
      </div>
      <div class="issues-list" role="list">
        <Show when={pins().length} fallback={<p class="issues-empty">{t('issues.empty')}</p>}>
          <For each={pins()}>{(ann) => (
            <div class="issues-row" role="listitem">
              <button type="button" class="issues-go" onClick={() => go(ann)}>
                <span class="issues-pin" style={{ background: issueStatusColor(ann.issue.status) }}>{issueLabel(ann.issue)}</span>
                <span class="issues-main">
                  <span class="issues-title">{ann.issue.title || t(`issues.kind.${ann.issue.kind}`)}</span>
                  <span class="issues-meta">
                    {[t(`issues.status.${ann.issue.status}`), ann.issue.assignee, sheetOf(ann.page), ann.issue.location].filter(Boolean).join(' · ')}
                    <Show when={ann.issue.due}> · <span classList={{ 'issues-overdue': isOverdue(ann.issue, today) }}>{t('issues.fields.due')} {ann.issue.due}</span></Show>
                    <Show when={(ann.capturePhotos || []).length}> · {t('issues.fields.photos')} {(ann.capturePhotos || []).length}</Show>
                  </span>
                </span>
              </button>
              <button type="button" class="pref-btn issues-edit" aria-label={t('issues.commands.editIssue')} onClick={() => edit(ann)}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
            </div>
          )}</For>
        </Show>
      </div>
    </Dialog>
  );
}
