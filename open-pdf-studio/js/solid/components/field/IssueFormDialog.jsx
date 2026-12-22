// The issue form ('issue-form' dialog): kind, status, title, assignee (free
// text), due date, location, notes, the RFI question and proposed answer,
// and photos (camera on a tablet, files everywhere). New pins are added only
// on Save; an edit is one undo step (annotations/issue-actions.js).
import { createSignal, For, onMount, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { getActiveDocument, state } from '../../../core/state.js';
import { isLayerEditable } from '../../../annotations/annotatie-lagen.js';
import { hasCapability } from '../../../core/capabilities.js';
import { ISSUE_KINDS, ISSUE_STATUSES, issueLabel, knownAssignees, withStatus, issueStatusColor, normalizeIssue, nextIssueNumber } from '../../../annotations/issue-pin.js';
import { capturePhotos, captureMaxEdge, CAPTURE_MAX_PHOTOS } from '../../../annotations/capture.js';

export default function IssueFormDialog(props) {
  const { t } = useTranslation('common');
  const data = props.data || {};
  const doc = data.doc;
  const ann = () => (data.annotationId ? doc?.annotations?.find((a) => a.id === data.annotationId) : null);
  const editable = () => {
    const a = ann();
    return doc === getActiveDocument() && (data.mode === 'new'
      || (a && !a.locked && !a.readOnly && isLayerEditable(doc, a)));
  };
  let titleField;
  onMount(() => queueMicrotask(() => {
    if (data.mode === 'new' && titleField?.isConnected) titleField.focus();
  }));
  const start = normalizeIssue(data.issue) || normalizeIssue({});
  const [kind, setKind] = createSignal(start.kind);
  const [status, setStatus] = createSignal(start.status);
  const [title, setTitle] = createSignal(start.title);
  const [assignee, setAssignee] = createSignal(start.assignee);
  const [due, setDue] = createSignal(start.due);
  const [location, setLocation] = createSignal(start.location);
  const [notes, setNotes] = createSignal(start.notes);
  const [question, setQuestion] = createSignal(start.question || '');
  const [answer, setAnswer] = createSignal(start.answer || '');
  const [added, setAdded] = createSignal([]);
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal('');
  const assignees = knownAssignees(doc?.annotations);
  const existingPhotos = () => (ann() ? capturePhotos(ann()) : []);
  const photoCount = () => existingPhotos().length + added().length;

  const close = () => closeDialog('issue-form');
  const record = () => {
    let next = normalizeIssue({ ...start, kind: kind(), title: title(), assignee: assignee(), due: due(), location: location(),
      notes: notes(), question: question(), answer: answer(), status: start.status });
    // Number: a changed kind takes the next number of that kind.
    if (kind() !== start.kind) {
      next.number = nextIssueNumber(doc?.annotations, kind());
    }
    if (status() !== start.status) next = withStatus(next, status());
    return next;
  };

  const save = async () => {
    if (busy() || !editable()) return;
    const actions = await import('../../../annotations/issue-actions.js');
    if (data.mode === 'new') {
      actions.addIssuePin(doc, { page: data.page, x: data.x, y: data.y, issue: record(), photos: added() });
    } else if (ann()) {
      actions.updateIssuePin(ann(), record(), added());
    }
    close();
  };

  const remove = async () => {
    if (!editable()) return;
    const target = ann();
    if (!target) return;
    const { deleteAnnotationsWithUndo } = await import('../../../annotations/mutations.js');
    deleteAnnotationsWithUndo(doc, [target]);
    doc.selectedAnnotations = [];
    doc.selectedAnnotation = null;
    const r = await import('../../../annotations/rendering.js');
    r.redrawAnnotations();
    window.dispatchEvent(new Event('ocudraw:issues-changed'));
    close();
  };

  const addPhoto = async (camera) => {
    if (photoCount() >= CAPTURE_MAX_PHOTOS) return;
    setBusy(true);
    setProblem('');
    try {
      const capture = await import('../../../annotations/capture-actions.js');
      if (camera) {
        const [{ takePhoto }, { photoEntry }] = await Promise.all([
          import('../../../mobile/field-bridge.js'), import('../../../mobile/camera-actions.js'),
        ]);
        const native = await takePhoto({ maxEdge: captureMaxEdge(state.preferences) });
        if (native) setAdded([...added(), await photoEntry(native, capture.preparePhoto)]);
      } else {
        const files = await capture.pickFiles({ extensions: ['jpg', 'jpeg', 'png'], multiple: true });
        const photos = [];
        for (const f of files) photos.push(await capture.preparePhoto(await f.read(), f.name));
        setAdded([...added(), ...photos].slice(0, CAPTURE_MAX_PHOTOS - existingPhotos().length));
      }
    } catch (e) {
      setProblem(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const titleText = () => (data.mode === 'new'
    ? t('issues.newTitle', { kind: t(`issues.kind.${kind()}`) })
    : t('issues.editTitle', { label: issueLabel(record()) }));

  return (
    <Dialog
      title={titleText()}
      dialogClass="issue-form-dialog"
      onClose={close}
      footer={
        <div class="field-dialog-footer">
          <Show when={data.mode === 'edit'}>
            <button class="pref-btn field-danger" id="issue-delete" disabled={!editable()} onClick={remove}>{t('issues.delete')}</button>
          </Show>
          <span class="field-footer-gap" />
          <button class="pref-btn" onClick={close}>{t('cancel')}</button>
          <button class="pref-btn pref-btn-primary" id="issue-save" disabled={busy() || !editable()} onClick={save}>{t('issues.save')}</button>
        </div>
      }
    >
      <form class="field-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div class="field-row">
          <span class="field-label">{t('issues.fields.kind')}</span>
          <div class="field-segments" role="radiogroup" aria-label={t('issues.fields.kind')}>
            <For each={ISSUE_KINDS}>{(k) => (
              <button type="button" role="radio" aria-checked={kind() === k} classList={{ on: kind() === k }}
                data-kind={k} onClick={() => setKind(k)}>{t(`issues.kind.${k}`)}</button>
            )}</For>
          </div>
        </div>
        <div class="field-row">
          <span class="field-label">{t('issues.fields.status')}</span>
          <div class="field-segments" role="radiogroup" aria-label={t('issues.fields.status')}>
            <For each={ISSUE_STATUSES}>{(s) => (
              <button type="button" role="radio" aria-checked={status() === s} classList={{ on: status() === s }}
                data-status={s} style={{ '--seg-color': issueStatusColor(s) }} onClick={() => setStatus(s)}>{t(`issues.status.${s}`)}</button>
            )}</For>
          </div>
        </div>
        <label class="field-row">
          <span class="field-label">{t('issues.fields.title')}</span>
          <input class="field-input" id="issue-title" ref={titleField} maxLength={160} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <div class="field-row field-row-pair">
          <label>
            <span class="field-label">{t('issues.fields.assignee')}</span>
            <input class="field-input" id="issue-assignee" list="issue-assignees" maxLength={80} placeholder={t('issues.assigneeHint')}
              value={assignee()} onInput={(e) => setAssignee(e.currentTarget.value)} />
            <datalist id="issue-assignees"><For each={assignees}>{(a) => <option value={a} />}</For></datalist>
          </label>
          <label>
            <span class="field-label">{t('issues.fields.due')}</span>
            <input class="field-input" id="issue-due" type="date" value={due()} onInput={(e) => setDue(e.currentTarget.value)} />
          </label>
        </div>
        <label class="field-row">
          <span class="field-label">{t('issues.fields.location')}</span>
          <input class="field-input" id="issue-location" maxLength={120} value={location()} onInput={(e) => setLocation(e.currentTarget.value)} />
        </label>
        <Show when={kind() === 'rfi'}>
          <label class="field-row">
            <span class="field-label">{t('issues.fields.question')}</span>
            <textarea class="field-input" id="issue-question" rows={3} maxLength={4000} value={question()} onInput={(e) => setQuestion(e.currentTarget.value)} />
          </label>
          <label class="field-row">
            <span class="field-label">{t('issues.fields.answer')}</span>
            <textarea class="field-input" id="issue-answer" rows={2} maxLength={4000} value={answer()} onInput={(e) => setAnswer(e.currentTarget.value)} />
          </label>
        </Show>
        <label class="field-row">
          <span class="field-label">{t('issues.fields.notes')}</span>
          <textarea class="field-input" id="issue-notes" rows={3} maxLength={4000} value={notes()} onInput={(e) => setNotes(e.currentTarget.value)} />
        </label>
        <div class="field-row">
          <span class="field-label">{t('issues.fields.photos')}</span>
          <div class="field-photos">
            <For each={[...existingPhotos(), ...added()]}>{(p) => <img class="field-photo" src={p.dataUrl} alt={p.name} />}</For>
            <Show when={hasCapability('camera')}>
              <button type="button" class="pref-btn" id="issue-take-photo" disabled={busy()} onClick={() => addPhoto(true)}>{t('issues.takePhoto')}</button>
            </Show>
            <button type="button" class="pref-btn" id="issue-attach-photo" disabled={busy()} onClick={() => addPhoto(false)}>{t('issues.attachPhoto')}</button>
          </div>
          <Show when={problem()}><div class="field-problem">{problem()}</div></Show>
        </div>
      </form>
    </Dialog>
  );
}
