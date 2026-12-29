// The company's own code tables: which are in use, load a file, save the blank
// one, remove them (annotations/code-tables.js, stores/codeTablesStore.js).
import { createSignal, For, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { codeTables, packSummary } from '../../../annotations/code-tables.js';
import { codeTablesRevision, codeTablesSupplied, loadCodeTables, pickCodeTables, removeCodeTables, saveBlankCodeTables } from '../../stores/codeTablesStore.js';

const SHOWN_ERRORS = 50;

function PackCard(props) {
  const { t } = useTranslation('dialogs');
  return (
    <div class="code-tables-card">
      <strong>{props.pack.edition}</strong>
      <Show when={props.pack.title}><div>{props.pack.title}</div></Show>
      <Show when={props.pack.prepared_by}><div>{t('codeTables.preparedBy', { name: props.pack.prepared_by })}</div></Show>
      <ul><For each={packSummary(props.pack)}>{(s) => <li>{t('codeTables.section', { title: s.title, count: s.rows })}</li>}</For></ul>
    </div>
  );
}

export default function CodeTablesDialog() {
  const { t } = useTranslation('dialogs');
  const [picked, setPicked] = createSignal(null);
  const [confirmed, setConfirmed] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal('');
  const inUse = () => (codeTablesRevision(), codeTables());
  const close = () => closeDialog('code-tables');

  const run = async (work) => {
    setBusy(true);
    setProblem('');
    try { await work(); } catch (e) {
      console.warn('[code tables]', e);
      setProblem(t('codeTables.failed', { error: e?.message || String(e) }));
    } finally { setBusy(false); }
  };
  const choose = () => run(async () => {
    const file = await pickCodeTables();
    if (file) { setPicked(file); setConfirmed(false); }
  });
  const useIt = () => {
    loadCodeTables(picked().pack);
    setPicked(null);
  };

  return (
    <Dialog
      title={t('codeTables.title')}
      dialogClass="code-tables-dialog"
      onClose={close}
      footer={
        <div class="code-tables-footer">
          <button class="pref-btn pref-btn-secondary" disabled={busy()} onClick={() => run(saveBlankCodeTables)} data-code-tables="blank">{t('codeTables.saveBlank')}</button>
          <Show when={!codeTablesSupplied()}>
            <button class="pref-btn pref-btn-secondary" disabled={busy()} onClick={choose} data-code-tables="choose">{t('codeTables.choose')}</button>
          </Show>
          <button class={`pref-btn ${picked()?.pack ? 'pref-btn-secondary' : 'pref-btn-primary'}`} onClick={close}>{t('codeTables.close')}</button>
        </div>
      }
    >
      <div class="code-tables-body">
        <p>{t('codeTables.intro')}</p>
        <Show when={problem()}><p class="code-tables-problem" role="alert">{problem()}</p></Show>
        <Show when={inUse()} fallback={<p data-code-tables="none">{t('codeTables.none')}</p>}>
          {(entry) => (
            <section data-code-tables="in-use">
              <h4>{t(codeTablesSupplied() ? 'codeTables.suppliedInUse' : 'codeTables.inUse', { date: new Date(entry().loadedAt).toLocaleDateString() })}</h4>
              <PackCard pack={entry().pack} />
              <Show when={!codeTablesSupplied()} fallback={<p data-code-tables="supplied">{t('codeTables.suppliedNote')}</p>}>
                <Show when={removing()} fallback={
                  <button class="pref-btn pref-btn-secondary" onClick={() => setRemoving(true)} data-code-tables="remove">{t('codeTables.remove')}</button>}>
                  <p>{t('codeTables.removeAsk')}</p>
                  <button class="pref-btn pref-btn-secondary" onClick={() => setRemoving(false)}>{t('codeTables.keep')}</button>{' '}
                  <button class="pref-btn pref-btn-secondary" data-code-tables="remove-confirm"
                    onClick={() => { removeCodeTables(); setRemoving(false); }}>{t('codeTables.remove')}</button>
                </Show>
              </Show>
            </section>
          )}
        </Show>
        <Show when={!codeTablesSupplied() && picked()}>
          {(file) => (
            <section data-code-tables="picked">
              <h4>{file().name}</h4>
              <Show when={file().pack} fallback={
                <div role="alert">
                  <p>{t('codeTables.notUsable', { count: file().errors.length })}</p>
                  <ul class="code-tables-errors"><For each={file().errors.slice(0, SHOWN_ERRORS)}>{(e) => <li>{e}</li>}</For></ul>
                </div>}>
                <PackCard pack={file().pack} />
                <label class="code-tables-confirm">
                  <input type="checkbox" checked={confirmed()} onChange={(e) => setConfirmed(e.currentTarget.checked)} data-code-tables="confirm" />
                  <span>{t('codeTables.confirm')}</span>
                </label>
                <button class="pref-btn pref-btn-primary" disabled={!confirmed()} onClick={useIt} data-code-tables="use">{t('codeTables.use')}</button>
              </Show>
            </section>
          )}
        </Show>
      </div>
    </Dialog>
  );
}
