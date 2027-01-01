// The company's own code tables: load a file, see which tables are in and
// which are missing, save the blank file, remove them
// (annotations/code-tables.js, stores/codeTablesStore.js).
import { createSignal, For, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { TABLE_SETS, codeEdition, packSummary, splitPack, tableStatus } from '../../../annotations/code-tables.js';
import { codeTablesRevision, loadCodeTables, pickCodeTables, removeCodeTables, removeTestTables, saveBlankCodeTables, tablesSource } from '../../stores/codeTablesStore.js';

const SHOWN_ERRORS = 50;

/** What a picked file holds, set by set. */
function PickedPack(props) {
  const { t } = useTranslation('dialogs');
  return (
    <For each={Object.entries(splitPack(props.pack))}>
      {([set, pack]) => (
        <div class="code-tables-card">
          <strong>{TABLE_SETS[set].title}: {pack.edition}</strong>
          <Show when={pack.title}><div>{pack.title}</div></Show>
          <Show when={pack.prepared_by}><div>{t('codeTables.preparedBy', { name: pack.prepared_by })}</div></Show>
          <Show when={pack.checked_by}><div>{t('codeTables.checkedBy', { name: pack.checked_by })}</div></Show>
          <ul><For each={packSummary(pack)}>{(s) => <li>{t('codeTables.section', { title: s.title, count: s.rows })}</li>}</For></ul>
          <Show when={tablesSource(set) === 'company'}><p>{t('codeTables.companyFirst')}</p></Show>
        </div>
      )}
    </For>
  );
}

/** One set in use: its edition, who loaded it and from where, then every table it can have. */
function TableSet(props) {
  const { t } = useTranslation('dialogs');
  const [removing, setRemoving] = createSignal(false);
  const set = () => props.status.set;
  const source = () => tablesSource(set());
  const date = () => new Date(props.status.entry.loadedAt).toLocaleDateString();
  return (
    <section data-code-tables-set={set()} data-source={source()}>
      <h4>{props.status.title}</h4>
      <Show when={props.status.entry} fallback={<p data-code-tables="none">{t(set() === 'code' ? 'codeTables.none' : 'codeTables.noneInSet')}</p>}>
        <p data-code-tables={{ test: 'test', company: 'supplied', own: 'in-use' }[source()]}>
          <strong>{codeEdition(set())}</strong>.{' '}
          {t({ test: 'codeTables.testInUse', company: 'codeTables.suppliedInUse', own: 'codeTables.inUse' }[source()], { date: date() })}
          <Show when={props.status.entry.by}>{' '}{t('codeTables.loadedBy', { name: props.status.entry.by })}</Show>
        </p>
        <Show when={source() === 'company'}><p>{t('codeTables.suppliedNote')}</p></Show>
      </Show>
      <ul class="code-tables-list">
        <For each={props.status.sections}>
          {(s) => (
            <li classList={{ missing: !s.rows }} data-code-table={s.id} data-rows={s.rows}>
              <span>{s.title}<small>{s.use}</small></span>
              <b>{s.rows ? t('codeTables.rows', { count: s.rows }) : t('codeTables.missing')}</b>
            </li>
          )}
        </For>
      </ul>
      <Show when={source() === 'own'}>
        <Show when={removing()} fallback={
          <button type="button" class="pref-btn pref-btn-secondary" onClick={() => setRemoving(true)} data-code-tables="remove">{t('codeTables.remove')}</button>}>
          <p>{t('codeTables.removeAsk')}</p>
          <button type="button" class="pref-btn pref-btn-secondary" onClick={() => setRemoving(false)}>{t('codeTables.keep')}</button>{' '}
          <button type="button" class="pref-btn pref-btn-secondary" data-code-tables="remove-confirm"
            onClick={() => { removeCodeTables(set()); setRemoving(false); }}>{t('codeTables.remove')}</button>
        </Show>
      </Show>
    </section>
  );
}

export default function CodeTablesDialog() {
  const { t } = useTranslation('dialogs');
  const [picked, setPicked] = createSignal(null);
  const [confirmed, setConfirmed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal('');
  const sets = () => (codeTablesRevision(), tableStatus());
  const testing = () => sets().some((s) => tablesSource(s.set) === 'test');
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
  const isTest = () => picked()?.pack?.test_data === true;

  return (
    <Dialog
      title={t('codeTables.title')}
      dialogClass="code-tables-dialog"
      onClose={close}
      footer={
        <div class="code-tables-footer">
          <button type="button" class="pref-btn pref-btn-secondary" disabled={busy()} onClick={() => run(saveBlankCodeTables)} data-code-tables="blank">{t('codeTables.saveBlank')}</button>
          <button type="button" class={`pref-btn ${picked()?.pack ? 'pref-btn-secondary' : 'pref-btn-primary'}`} disabled={busy()} onClick={choose} data-code-tables="choose">{t('codeTables.choose')}</button>
          <button type="button" class="pref-btn pref-btn-secondary" onClick={close}>{t('codeTables.close')}</button>
        </div>
      }
    >
      <div class="code-tables-body">
        <p>{t('codeTables.intro')}</p>
        <Show when={problem()}><p class="code-tables-problem" role="alert">{problem()}</p></Show>
        <Show when={testing()}>
          <p class="code-tables-problem" role="status" data-code-tables="testing">{t('codeTables.testNote')}{' '}
            <button type="button" class="pref-btn pref-btn-secondary" onClick={removeTestTables} data-code-tables="stop-test">{t('codeTables.stopTest')}</button></p>
        </Show>
        <Show when={picked()}>
          {(file) => (
            <section data-code-tables="picked">
              <h4>{file().name}</h4>
              <Show when={file().pack} fallback={
                <div role="alert">
                  <p>{t('codeTables.notUsable', { count: file().errors.length })}</p>
                  <ul class="code-tables-errors"><For each={file().errors.slice(0, SHOWN_ERRORS)}>{(e) => <li>{e}</li>}</For></ul>
                </div>}>
                <PickedPack pack={file().pack} />
                <Show when={file().skipped?.length}><p data-code-tables="skipped">{t('codeTables.skipped', { names: file().skipped.join(', ') })}</p></Show>
                <Show when={isTest()}><p class="code-tables-problem">{t('codeTables.testFile')}</p></Show>
                <label class="code-tables-confirm">
                  <input type="checkbox" checked={confirmed()} onChange={(e) => setConfirmed(e.currentTarget.checked)} data-code-tables="confirm" />
                  <span>{t(isTest() ? 'codeTables.confirmTest' : 'codeTables.confirm')}</span>
                </label>
                <button type="button" class="pref-btn pref-btn-primary" disabled={!confirmed()} onClick={useIt} data-code-tables="use">{t(isTest() ? 'codeTables.useTest' : 'codeTables.use')}</button>
              </Show>
            </section>
          )}
        </Show>
        <For each={sets()}>{(status) => <TableSet status={status} />}</For>
      </div>
    </Dialog>
  );
}
