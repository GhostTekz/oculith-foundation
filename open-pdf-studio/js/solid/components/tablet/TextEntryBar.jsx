import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { keyboardInset, TEXT_COLORS } from '../../../ui/text-entry.js';

// The bar on top of the on-screen keyboard while text is typed on the sheet
// (tablet layout only): Cancel at the start, Done at the end, and between
// them the text's size, bold, italic, underline and colour. Every control is
// a touch target (--tt: 48 dp, 80 dp in glove mode) with 8 dp between them.
//
// Its buttons never take the focus, so the editor keeps the caret, the
// selection and the keyboard while the text is formatted. It counts as
// formatting UI for the PDF text editor (data-keep-text-editor), which
// otherwise commits on a press outside it.
//
// props:
//   onDone(), onCancel()
//   format: { bold(), italic(), underline(), size(), color(),
//             toggle(prop), stepSize(dir), setColor(hex) }   (optional)

const keepFocus = (e) => e.preventDefault();

export default function TextEntryBar(props) {
  const { t } = useTranslation('common');
  const { t: tp } = useTranslation('properties');
  const [inset, setInset] = createSignal(0);
  const measure = () => setInset(keyboardInset(window));

  onMount(() => {
    measure();
    window.visualViewport?.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
  });
  onCleanup(() => {
    window.visualViewport?.removeEventListener('resize', measure);
    window.visualViewport?.removeEventListener('scroll', measure);
    window.removeEventListener('resize', measure);
  });

  const f = () => props.format;
  const toggle = (prop, label, glyph, on, style) => (
    <button type="button" class="text-entry-btn text-entry-toggle" classList={{ active: !!on() }} tabIndex={-1}
      data-entry={prop} aria-label={label} aria-pressed={on() ? 'true' : 'false'} title={label}
      onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => f().toggle(prop)}>
      <span style={style}>{glyph}</span>
    </button>
  );

  return (
    <div class="text-entry-bar" role="toolbar" aria-label={t('textEntry.bar')} ref={props.ref} data-keep-text-editor="1"
      style={{ bottom: `${inset()}px` }} onPointerDown={keepFocus} onMouseDown={keepFocus}>
      <button type="button" class="text-entry-btn text-entry-cancel" tabIndex={-1} data-entry="cancel"
        onClick={() => props.onCancel?.()}>{t('cancel')}</button>
      <Show when={f()}>
        <div class="text-entry-group" role="group" aria-label={tp('textFormat.fontSize')}>
          <button type="button" class="text-entry-btn" tabIndex={-1} data-entry="smaller"
            aria-label={t('textEntry.smaller')} title={t('textEntry.smaller')} onClick={() => f().stepSize(-1)}>
            <span class="text-entry-a small">A</span><span aria-hidden="true">&minus;</span>
          </button>
          <output class="text-entry-size" data-entry="size" aria-label={tp('textFormat.fontSize')}>{f().size()}</output>
          <button type="button" class="text-entry-btn" tabIndex={-1} data-entry="larger"
            aria-label={t('textEntry.larger')} title={t('textEntry.larger')} onClick={() => f().stepSize(1)}>
            <span class="text-entry-a">A</span><span aria-hidden="true">+</span>
          </button>
        </div>
        <div class="text-entry-group" role="group" aria-label={tp('textFormat.style')}>
          {toggle('fontBold', tp('textFormat.bold'), 'B', () => f().bold(), { 'font-weight': 800 })}
          {toggle('fontItalic', tp('textFormat.italic'), 'I', () => f().italic(), { 'font-style': 'italic', 'font-family': 'serif' })}
          {toggle('fontUnderline', tp('textFormat.underline'), 'U', () => f().underline(), { 'text-decoration': 'underline' })}
        </div>
        {/* As many colours as fit on one row; the rest wrap out of sight. */}
        <div class="text-entry-colors" role="group" aria-label={tp('textFormat.textColor')}>
          <For each={TEXT_COLORS}>{(hex) => (
            <button type="button" class="text-entry-btn text-entry-color" tabIndex={-1} data-entry="color" data-color={hex}
              classList={{ active: String(f().color() || '').toLowerCase() === hex }}
              aria-label={`${tp('textFormat.textColor')} ${hex}`} aria-pressed={String(f().color() || '').toLowerCase() === hex ? 'true' : 'false'}
              onClick={() => f().setColor(hex)}>
              <span class="text-entry-swatch" style={{ background: hex }} />
            </button>
          )}</For>
        </div>
      </Show>
      <span class="text-entry-spacer" />
      <button type="button" class="text-entry-btn text-entry-done" tabIndex={-1} data-entry="done"
        onClick={() => props.onDone?.()}>{t('textEntry.done')}</button>
    </div>
  );
}
