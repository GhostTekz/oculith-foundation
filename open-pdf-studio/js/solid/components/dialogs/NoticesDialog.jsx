// Notices (About ▸ Notices): the full license texts that ship with the app
// (Tauri resources under notices/, tauri.conf.json), readable in the app on
// every platform, a tablet included: the program's license (LGPL-3.0), the
// LGPL 2.1 text, and the notices of the works it uses.
import { For, Show, createSignal } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';

export const NOTICES = [
  { label: 'Oculith Draw (LGPL-3.0)', path: 'notices/Oculith-Draw-LICENSE.md' },
  { label: 'GNU Lesser General Public License 2.1', path: 'notices/third-party/LGPL-2.1.txt' },
  { label: 'Third-party works', path: 'notices/third-party/README.md' },
  { label: 'PDFium', path: 'notices/pdfium/LICENSE' },
  { label: 'PDF.js', path: 'notices/pdfjs/LICENSE' },
  { label: 'PDF.js character maps', path: 'notices/pdfjs/cmaps/LICENSE' },
  { label: 'Lucide icons', path: 'notices/third-party/lucide-LICENSE' },
  { label: 'Geist font', path: 'notices/fonts/OFL-Geist.txt' },
  { label: 'Instrument Serif font', path: 'notices/fonts/OFL-InstrumentSerif.txt' },
  { label: 'npm packages (inventory)', path: 'notices/third-party/npm-inventory.json' },
  { label: 'Rust crates (inventory)', path: 'notices/third-party/rust-inventory.json' },
];

async function readNotice(path) {
  // Android: the texts are APK assets, which the fs plugin cannot open; the
  // document plugin reads them (DocumentPlugin.readNotice).
  if (window.__TAURI__?.os?.type?.() === 'android') {
    const r = await window.__TAURI__.core.invoke('mobile_document_op', { op: 'readNotice', args: { path } });
    return r?.text ?? '';
  }
  const fs = await import('@tauri-apps/plugin-fs');
  const bytes = await fs.readFile(path, { baseDir: fs.BaseDirectory.Resource });
  return new TextDecoder('utf-8').decode(bytes);
}

export default function NoticesDialog() {
  const { t } = useTranslation('common');
  const close = () => closeDialog('notices');
  const [open, setOpen] = createSignal(null);
  const [text, setText] = createSignal('');
  const show = async (item) => {
    setOpen(item);
    setText('…');
    try { setText(await readNotice(item.path)); } catch (e) { setText(`${item.path}: ${e?.message || e}`); }
  };
  const footer = (
    <div class="message-dialog-footer">
      <Show when={open()}>
        <button class="pref-btn" onClick={() => setOpen(null)}>{t('back')}</button>
      </Show>
      <button class="pref-btn pref-btn-primary" onClick={close}>{t('close')}</button>
    </div>
  );
  return (
    <Dialog title={open() ? open().label : t('notices.title')} dialogClass="notices-dialog" onClose={close} footer={footer}>
      <Show when={open()} fallback={
        <ul class="notices-list">
          <For each={NOTICES}>{(item) => (
            <li><button type="button" class="notices-item" data-notice={item.path} onClick={() => show(item)}>{item.label}</button></li>
          )}</For>
        </ul>
      }>
        <pre class="notices-text">{text()}</pre>
      </Show>
    </Dialog>
  );
}
