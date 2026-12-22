import { editorKeyAction } from '../../tools/text-edit-keys.js';
import { Show, createEffect, createMemo, createSignal, untrack, onCleanup } from 'solid-js';
import {
  active, overlayStyle, setOverlayStyle, text, setText, setLineRuns, initialRuns, onCommit, onCancel,
  hideTextEditOverlay, heightGrowth, setHeightGrowth, setEditorFormatHandler,
} from '../stores/textEditOverlayStore.js';
import { state, getActiveDocument } from '../../core/state.js';
import { isTabletLayout } from '../../core/tablet-layout.js';
import { paginaNaarClient } from '../../pdf/weergave-ruimte.js';
import { visibleBand, revealDelta, stepTextSize } from '../../ui/text-entry.js';
import { getCurrentAnnotation, storeShowProperties, updateAnnotProp } from '../stores/propertiesStore.js';
import TextEntryBar from './tablet/TextEntryBar.jsx';
import { editorGroei } from '../../annotations/rendering/textbox-layout.js';
import { redrawAnnotations, redrawContinuous } from '../../annotations/rendering.js';
import { parseEditorDom } from '../../text/editor-dom-parse.js';
import { runsPlainText } from '../../text/text-edit-appearance.js';

// Inline editor voor tekstvlakken (textbox/callout).
//
// Contenteditable in plaats van textarea, zodat een DEEL van de tekst vet of
// cursief kan zijn (Ctrl+B / Ctrl+I op de selectie, of de knoppen in het
// eigenschappenpaneel). De DOM is tijdens het bewerken de bron van waarheid;
// elke invoer wordt geparseerd naar runs per regel ({ text, bold, italic })
// in de store, en de commit levert tekst én runs aan text-editing.js.

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Eén <div> per regel; runs in <b>/<i>; lege regel <br>. Zonder runs krijgt
// elke regel de basisstijl van het vlak (fontBold/fontItalic) als run, zodat
// de parser na het bewerken absolute runs teruggeeft.
function buildInitialHtml(lines, plainText, base) {
  const rows = Array.isArray(lines) && lines.length
    ? lines
    : String(plainText ?? '').split('\n').map(t => (t ? [{ text: t, bold: base.bold, italic: base.italic }] : []));
  return rows.map(runs => {
    const inner = (runs || []).map(r => {
      let h = escapeHtml(String(r?.text ?? ''));
      if (r?.italic) h = `<i>${h}</i>`;
      if (r?.bold) h = `<b>${h}</b>`;
      return h;
    }).join('');
    return `<div>${inner || '<br>'}</div>`;
  }).join('');
}

export default function TextEditOverlay() {
  let editorRef;
  let wrapRef;
  let barRef;
  // The tablet layout: a bar on top of the keyboard, and the text kept in
  // view above it. The desktop gets neither.
  const tablet = isTabletLayout();
  const [look, setLook] = createSignal({ bold: false, italic: false, underline: false, size: 12, color: '#000000' });

  const syncFromDom = () => {
    if (!editorRef) return;
    const lines = parseEditorDom(editorRef);
    setLineRuns(lines);
    setText(lines.map(runsPlainText).join('\n'));
  };

  function autoGrow() {
    if (!editorRef) return;
    const overflow = editorRef.scrollHeight - editorRef.clientHeight;
    // Zelfde groeiregel als de loader voor vakken met een /DS-inzet.
    const onderinzet = parseFloat(getComputedStyle(editorRef).paddingBottom) || 0;
    const groei = editorGroei(overflow, state.editingAnnotation, onderinzet);
    if (groei > 0) setHeightGrowth(g => g + groei);
  }

  // Vet/cursief op de selectie; zonder selectie op het woord onder de caret.
  // Onderstrepen blijft record-breed (het runs-model kent geen <u>).
  function applyFormat(prop, value) {
    if (!editorRef) return false;
    const ann = state.editingAnnotation;
    if (prop === 'fontUnderline') {
      if (ann) { ann.fontUnderline = value ?? !ann.fontUnderline; redraw(); }
      return true;
    }
    if (prop !== 'fontBold' && prop !== 'fontItalic') return false;
    editorRef.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount && sel.isCollapsed) {
      // Geen selectie: het hele woord onder de caret.
      try { sel.modify('move', 'backward', 'word'); sel.modify('extend', 'forward', 'word'); } catch (_) { /* best effort */ }
    }
    const cmd = prop === 'fontBold' ? 'bold' : 'italic';
    const nu = document.queryCommandState(cmd);
    if (value === undefined || value === null || !!value !== nu) document.execCommand(cmd);
    syncFromDom();
    redraw();
    return true;
  }

  function redraw() {
    if (state.documents?.[state.activeDocumentIndex]?.viewMode === 'continuous') redrawContinuous();
    else redrawAnnotations();
  }

  // ── Tablet: the bar's state, and the text kept above the keyboard ────────
  function readLook() {
    const ann = state.editingAnnotation;
    if (!ann) return;
    let bold = !!ann.fontBold;
    let italic = !!ann.fontItalic;
    if (editorRef && document.activeElement === editorRef) {
      try { bold = document.queryCommandState('bold'); italic = document.queryCommandState('italic'); } catch (_) { /* keep the box's own */ }
    }
    setLook({ bold, italic, underline: !!ann.fontUnderline, size: Number(ann.fontSize) || 14,
      color: ann.textColor || ann.color || '#000000' });
  }

  // Size and colour are the whole box's (as in the properties panel): one
  // undo step each, and the open editor shows them at once.
  function setBoxStyle(key, value) {
    const ann = state.editingAnnotation;
    if (!ann || ann.locked) return;
    const s = overlayStyle();
    const pxPerPt = (parseFloat(s['font-size']) || 0) / (Number(ann.fontSize) || 14);
    if (getCurrentAnnotation() !== ann) storeShowProperties(ann);
    // A text box or callout shows its size as `textFontSize` (the toolbar's
    // and panel's field): set it through that key, so the shown size is the
    // stored one (properties-toolbar-fields.js).
    const prop = key === 'fontSize' && (ann.type === 'textbox' || ann.type === 'callout') ? 'textFontSize' : key;
    updateAnnotProp(prop, value);
    const next = { ...overlayStyle() };
    if (key === 'fontSize' && pxPerPt > 0) next['font-size'] = `${(Number(ann.fontSize) || 14) * pxPerPt}px`;
    if (key === 'textColor') next.color = ann.textColor || value;
    setOverlayStyle(next);
    editorRef?.focus();
    readLook();
    requestAnimationFrame(() => { autoGrow(); keepInView(); });
  }

  const format = {
    bold: () => look().bold,
    italic: () => look().italic,
    underline: () => look().underline,
    size: () => look().size,
    color: () => look().color,
    toggle: (prop) => {
      const caretOnly = !!window.getSelection()?.isCollapsed;
      applyFormat(prop);
      // With no selection the word at the caret is formatted; the caret goes
      // back to its end, so the next letter typed does not replace the word.
      if (caretOnly && prop !== 'fontUnderline') { try { window.getSelection()?.collapseToEnd(); } catch (_) { /* no selection */ } }
      readLook();
    },
    stepSize: (dir) => setBoxStyle('fontSize', stepTextSize(look().size, dir)),
    setColor: (hex) => setBoxStyle('textColor', hex),
  };

  const sheetScroller = () => document.getElementById('pdf-container');

  // The editor is placed in window coordinates; when the sheet scrolls under
  // it, it follows its box.
  function followSheet() {
    const ann = state.editingAnnotation;
    if (!active() || !ann) return;
    const doc = getActiveDocument();
    const w = ann.width || 150;
    const h = ann.height || 50;
    const c = paginaNaarClient(ann.page ?? doc?.currentPage ?? 1, ann.x + w / 2, ann.y + h / 2, doc);
    if (!c) return;
    const s = overlayStyle();
    if (Math.abs(parseFloat(s.left) - c.x) < 0.5 && Math.abs(parseFloat(s.top) - c.y) < 0.5) return;
    setOverlayStyle({ ...s, left: `${c.x}px`, top: `${c.y}px` });
  }

  function caretRect() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editorRef?.contains(sel.anchorNode)) return null;
    const r = sel.getRangeAt(0).getClientRects()[0];
    return r && r.height > 0 ? { top: r.top, bottom: r.bottom } : null;
  }

  // Scroll the sheet so the text being typed is above the keyboard and the
  // bar, and below the bars at the top.
  function keepInView() {
    if (!tablet || !active() || !wrapRef) return;
    const scroller = sheetScroller();
    if (!scroller) return;
    const band = visibleBand(window, { top: scroller.getBoundingClientRect().top, barHeight: barRef?.offsetHeight || 0 });
    const dy = revealDelta(wrapRef.getBoundingClientRect(), band, caretRect());
    if (dy) scroller.scrollTop += dy;
    followSheet();
  }

  let viewFrame = 0;
  const keepInViewSoon = () => {
    cancelAnimationFrame(viewFrame);
    viewFrame = requestAnimationFrame(keepInView);
  };

  if (tablet) {
    createEffect(() => {
      if (!active()) return;
      const scroller = sheetScroller();
      // The properties row shows the box being typed in, not the tool's
      // defaults: the size and colour it shows are the stored ones.
      const editing = state.editingAnnotation;
      if (editing && getCurrentAnnotation() !== editing) storeShowProperties(editing);
      readLook();
      keepInViewSoon();
      window.addEventListener('resize', keepInViewSoon);
      window.visualViewport?.addEventListener('resize', keepInViewSoon);
      scroller?.addEventListener('scroll', followSheet, { passive: true });
      document.addEventListener('selectionchange', readLook);
      onCleanup(() => {
        cancelAnimationFrame(viewFrame);
        window.removeEventListener('resize', keepInViewSoon);
        window.visualViewport?.removeEventListener('resize', keepInViewSoon);
        scroller?.removeEventListener('scroll', followSheet);
        document.removeEventListener('selectionchange', readLook);
      });
    });
  }

  createEffect(() => {
    if (!active() || !editorRef) return;
    try { document.execCommand('styleWithCSS', false, false); } catch (_) { /* optioneel */ }
    const ann = state.editingAnnotation;
    const base = { bold: !!ann?.fontBold, italic: !!ann?.fontItalic };
    editorRef.innerHTML = buildInitialHtml(untrack(initialRuns), untrack(text), base);
    syncFromDom();
    editorRef.focus();
    if (tablet) {
      // On a tablet the caret goes to the end, as an Android text field puts
      // it: what is typed adds to the text. A whole-text selection would be
      // replaced by the first key, with no mouse to place the caret first.
      try {
        const range = document.createRange();
        range.selectNodeContents(editorRef);
        range.collapse(false);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      } catch (_) { /* best effort */ }
    } else {
      try { document.execCommand('selectAll', false, null); } catch (_) { /* best effort */ }
    }
    requestAnimationFrame(() => autoGrow());
  });

  setEditorFormatHandler(applyFormat);
  onCleanup(() => setEditorFormatHandler(null));

  const handleBlur = (e) => {
    if (!active()) return;
    // The bar on top of the keyboard formats the text being typed: a focus
    // that lands on it goes straight back, and nothing is committed.
    if (barRef && e?.relatedTarget && barRef.contains(e.relatedTarget)) {
      editorRef?.focus();
      return;
    }
    syncFromDom();
    const commitFn = onCommit();
    if (commitFn) commitFn(text());
    hideTextEditOverlay();
  };

  const cancelEdit = () => {
    const cancelFn = onCancel();
    if (cancelFn) cancelFn();
    hideTextEditOverlay();
    // Escape verlaat de hele plaats-tekst-flow: terug naar selecteren, zodat
    // de volgende klik niet weer een tekstvlak neerzet.
    import('../../tools/manager.js').then(m => m.setTool && m.setTool('select')).catch(() => {});
  };

  // Escape keeps the typed text and ends the edit (text-edit-keys.js), as
  // Done does; then back to Select, so the next click does not place
  // another box.
  const commitEdit = () => {
    if (document.activeElement === editorRef) editorRef.blur(); else handleBlur();
    import('../../tools/manager.js').then(m => m.setTool && m.setTool('select')).catch(() => {});
  };

  const handleKeyDown = (e) => {
    const action = editorKeyAction(e);
    if (action) {
      e.preventDefault();
      e.stopPropagation();
      if (action === 'commit') commitEdit();
      else applyFormat(action);
      return;
    }
    // Toetsen niet doorgeven tijdens het bewerken.
    e.stopPropagation();
  };

  const handleInput = () => {
    syncFromDom();
    requestAnimationFrame(() => { autoGrow(); if (tablet) keepInViewSoon(); });
  };

  // Plakken als platte tekst (geen vreemde opmaak uit het klembord).
  const handlePaste = (e) => {
    e.preventDefault();
    const t = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    document.execCommand('insertText', false, t);
  };

  // Wrapper (positie/maat/clip) los van de editorstijl (font/kleuren).
  const wrapperStyle = createMemo(() => {
    const s = overlayStyle();
    const growth = heightGrowth();
    const baseH = parseFloat(s.height) || 0;
    const baseTop = parseFloat(s.top) || 0;
    const baseLeft = parseFloat(s.left) || 0;
    // De wrapper staat met zijn midden op (left, top). Groeit het vak, dan
    // blijft de bovenrand staan: het midden schuift een halve groei langs de
    // "omlaag"-richting van het vak zoals het op het scherm gedraaid staat
    // (annotatierotatie plus weergaverotatie, #200).
    const graden = parseFloat(s['--scherm-rotatie']) || 0;
    const hoek = graden * Math.PI / 180;
    const w = parseFloat(s.width) || 0;
    const h = baseH + growth;
    // Het midden staat op (left, top). De wrapper zelf krijgt de linkerbovenhoek,
    // zodat een ongedraaid vak geen translate(-50%, -50%) nodig heeft. Die
    // verschuiving maakte een compositor-laag van de editor en liet de rest
    // van de pagina wit tot de editor dicht ging.
    const cx = baseLeft - Math.sin(hoek) * growth / 2;
    const cy = baseTop + Math.cos(hoek) * growth / 2;
    const gedraaid = ((graden % 360) + 360) % 360;
    return {
      position: s.position,
      left: `${cx - w / 2}px`,
      top: `${cy - h / 2}px`,
      width: s.width,
      height: `${h}px`,
      transform: gedraaid ? `rotate(${gedraaid}deg)` : 'none',
      'transform-origin': 'center center',
      'z-index': s['z-index'],
      overflow: 'hidden',
      'pointer-events': 'auto',
    };
  });

  const editorStyle = createMemo(() => {
    const s = overlayStyle();
    const ts = { ...s };
    delete ts.position;
    delete ts.left;
    delete ts.top;
    delete ts.transform;
    delete ts['z-index'];
    delete ts['--text-offset'];
    delete ts['--scherm-rotatie'];
    // De basisstijl van het vlak is via de runs in de DOM zichtbaar; het
    // element zelf blijft 'normal' zodat <b>/<i> het verschil maken.
    ts['font-weight'] = 'normal';
    ts['font-style'] = 'normal';
    const ann = state.editingAnnotation;
    if (ann) {
      ts['text-decoration'] = ann.fontUnderline ? 'underline' : 'none';
      if (ann.textColor) ts.color = ann.textColor;
      if (ann.fontFamily) {
        const raw = ann.fontFamily;
        const q = v => `"${v.replace(/"/g, '\\"')}"`;
        const exp = raw.replace(/([a-z])([A-Z])/g, '$1 $2');
        const ch = [];
        if (exp !== raw) ch.push(q(exp));
        ch.push(/[\s"',]/.test(raw) ? q(raw) : raw);
        ch.push('sans-serif');
        ts['font-family'] = ch.join(', ');
      }
    }
    ts.position = 'absolute';
    ts.left = '0';
    ts.top = '0';
    ts.width = '100%';
    ts.height = '100%';
    // Een typemachine-tekst (noWrap) breekt niet af, zie editorVakOpmaak.
    ts['white-space'] = s['white-space'] === 'pre' ? 'pre' : 'pre-wrap';
    ts['overflow-wrap'] = ts['white-space'] === 'pre' ? 'normal' : 'break-word';
    ts['overflow-y'] = 'hidden';
    return ts;
  });

  // Text on a drawing is a value (a tag like LP-2A, T1): the on-screen
  // keyboard must not change it. Chromium on Android builds the keyboard's
  // EditorInfo from the focused element's attributes, a contenteditable
  // included: autocorrect="off" leaves out TYPE_TEXT_FLAG_AUTO_CORRECT,
  // autocomplete="off" sets TYPE_TEXT_FLAG_NO_SUGGESTIONS, and
  // autocapitalize="off" leaves out TYPE_TEXT_FLAG_CAP_SENTENCES (the keyboard
  // turned a first "callout" into "Callout" on space). spellcheck=false reaches
  // no keyboard flag, so it never stopped the replacement. The same three go
  // on the other fields where an exact value is typed.
  return (
    <Show when={active()}>
      <div ref={wrapRef} style={wrapperStyle()}>
        <div
          ref={editorRef}
          class="inline-text-editor"
          dir="auto"
          contenteditable="true"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          style={editorStyle()}
          onInput={handleInput}
          onPaste={handlePaste}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        />
      </div>
      <Show when={tablet}>
        <TextEntryBar ref={(el) => { barRef = el; }} format={format}
          onDone={() => (document.activeElement === editorRef ? editorRef.blur() : handleBlur())}
          onCancel={cancelEdit} />
      </Show>
    </Show>
  );
}
