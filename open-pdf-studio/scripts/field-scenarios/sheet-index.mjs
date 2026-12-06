// The tablet sheet index on a long set: the synthetic 500-sheet drawing of
// scripts/sheet-index-fixture.mjs (sheet numbers as page labels, eight
// disciplines). Screenshots of the bottom bar, the index (over the drawing,
// pinned, as a bottom sheet), a search and the Markups pane's sheet
// headings; the loop "find a sheet, go, look, come back" with what it left
// in the jump history; and how long the index takes to open and to filter
// as you type.
//
//   node scripts/field-screenshots.mjs sheet-index <out> [--size=WxH] [--screen=WxH] [--dpr=N] [--portrait] [--light]
//        [--glove] [--left] [--text=150] [--unnamed] [--titles] [--throttle=4] [--timings]
//
// --glove turns glove mode on, --left the left-handed layout, --text the
// interface text size in per cent; --unnamed leaves the sheets without page
// labels; --titles also lists every sheet in the drawing set with a title;
// --throttle slows the processor by that factor for the timings; --timings
// stops after them.
import { sheetList, sheetSetPdf } from '../sheet-index-fixture.mjs';

export default async function ({ page, app, shot, sleep, args, syntheticSheet }) {
  const glove = args.includes('--glove');
  const left = args.includes('--left');
  const unnamed = args.includes('--unnamed');
  const titles = args.includes('--titles');
  const text = Number((args.find((a) => a.startsWith('--text=')) || '').slice(7)) || 0;
  const throttle = Number((args.find((a) => a.startsWith('--throttle=')) || '').slice(11)) || 1;
  const sheets = sheetList();
  const bytes = Array.from(await sheetSetPdf(sheets, !unnamed));
  const name = 'synthetic-500-sheet-set.pdf';
  const openSet = () => app(async ({ bytes, name }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab(name);
    await loadPDF(name, index, new Uint8Array(bytes));
  }, { bytes, name });
  await app(async ({ name, glove, left, text, register }) => {
    const { state } = await import('/js/core/state.ts');
    if (register) {
      const { createSheetRegister, addSheet } = await import('/js/sets/sheet-register.js');
      let set = createSheetRegister('Synthetic set');
      register.forEach((s, i) => { set = addSheet(set, { label: s.number, title: s.title, revision: 'A', filePath: name, page: i + 1 }).register; });
      (await import('/js/solid/stores/sheetRegisterStore.js')).saveSheetRegister(set);
    }
    if (glove) state.preferences.gloveMode = true;
    if (left) state.preferences.tabletHand = 'left';
    if (text) state.preferences.tabletTextScale = text;
    if (glove || left || text) (await import('/js/solid/stores/tabletStore.js')).applyTabletPreferences();
  }, { name, glove, left, text, register: titles ? sheets : null });
  await openSet();
  await sleep(1500);
  const tag = `${glove ? 'glove-' : ''}${left ? 'left-' : ''}${text ? `text${text}-` : ''}${unnamed ? 'unnamed-' : ''}${titles ? 'titles-' : ''}`;
  const see = (label) => shot(`${tag}${label}`);
  const read = () => app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const jumps = (await import('/js/core/jump-history.js')).jumpHistoryState();
    const el = (id) => document.getElementById(id);
    const box = (id) => { const r = el(id)?.getBoundingClientRect(); return r && r.width ? [Math.round(r.width), Math.round(r.height)] : null; };
    const pane = el('tablet-sheet-index');
    return {
      doc: doc?.fileName, page: doc?.currentPage, modified: !!doc?.modified,
      chip: [...(el('nav-sheet-chip')?.querySelectorAll('.nav-sheet-number, .nav-sheet-title, .nav-sheet-count') || [])].map((s) => s.textContent).join(' | '),
      back: el('nav-back') ? !el('nav-back').disabled : null, forward: el('nav-forward') ? !el('nav-forward').disabled : null,
      jumps: jumps.entries.map((e) => e.page), at: jumps.index,
      sizes: { back: box('nav-back'), prev: box('nav-prev'), chip: box('nav-sheet-chip'), next: box('nav-next'), forward: box('nav-forward'),
        thumbnails: box('nav-drawer-thumbnails'), markups: box('nav-drawer-markupsList'), toolChest: box('nav-drawer-toolChest'),
        zoom: box('nav-zoom-input'), zoomIn: box('nav-zoom-in'), scale: box('nav-scale'), more: box('nav-tablet-more') },
      index: pane ? { cls: pane.className, pinned: pane.dataset.pinned, box: (() => { const r = pane.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })(),
        rows: document.querySelectorAll('.tsi-row').length, rowHeight: Math.round(document.querySelector('.tsi-row')?.getBoundingClientRect().height || 0),
        headings: [...document.querySelectorAll('.tsi-group:not(.tsi-group-sticky)')].map((g) => g.innerText.replace(/\s+/gu, ' ').trim()),
        current: document.querySelector('.tsi-row.current')?.dataset.page || null,
        recents: [...document.querySelectorAll('.tsi-recent')].map((c) => c.innerText.trim()) } : null,
    };
  });
  const view = () => app(async () => {
    const { state } = await import('/js/core/state.ts');
    const v = (await import('/js/core/view-history.js')).captureView(state.documents[state.activeDocumentIndex]);
    return v ? { page: v.page, zoom: +v.zoom.toFixed(4), x: Math.round(v.x), y: Math.round(v.y), mode: v.mode } : null;
  });
  const tap = (selector) => page.locator(selector).first().click();
  // A tap as the pane's rows take it (pointer down and up on the row itself).
  const tapRow = (selector, nth = 'last') => app(({ selector, nth }) => {
    const list = [...document.querySelectorAll(selector)];
    const el = nth === 'last' ? list.at(-1) : list[nth];
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, clientX: r.left + 60, clientY: r.top + r.height / 2, pointerId: 1, pointerType: 'touch' };
    el.dispatchEvent(new PointerEvent('pointerdown', at));
    el.dispatchEvent(new PointerEvent('pointerup', at));
    return true;
  }, { selector, nth });
  const barClip = async () => { const b = await page.locator('#navigation-bar').boundingBox(); return { x: 0, y: Math.max(0, b.y - 8), width: page.viewportSize().width, height: b.height + 8 }; };
  const docs = () => app(async () => (await import('/js/core/state.ts')).state.documents.length);

  console.log('start', JSON.stringify(await read()));
  await shot(`${tag}bar`, { clip: await barClip() });

  // ── Timings on 500 rows ──────────────────────────────────────────────────
  const client = await page.context().newCDPSession(page);
  if (throttle > 1) await client.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const timings = await app(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const chip = document.getElementById('nav-sheet-chip');
    const opens = [];
    for (let i = 0; i < 8; i++) {
      const t0 = performance.now();
      chip.click();
      // The rows exist when the tap returns; reading a box makes the browser lay them out now.
      document.getElementById('tsi-list')?.getBoundingClientRect();
      const t1 = performance.now();
      await frame();
      const t2 = performance.now();
      opens.push({ work: t1 - t0, frame: t2 - t0, rows: document.querySelectorAll('.tsi-row').length, current: !!document.querySelector('.tsi-row.current') });
      if (i < 7) { chip.click(); await frame(); }
    }
    const input = document.getElementById('tsi-search');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const keys = [];
    for (const text of ['e', 'e2', 'e20', 'e201', 'e201 ', 'e201 l', 'e201 li', '3', '37', '', 'lighting level 4', 'a-1', 'a-11', 'a-115', '4', '45', '451']) {
      const t0 = performance.now();
      set.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('tsi-list')?.getBoundingClientRect();
      const t1 = performance.now();
      await frame();
      keys.push({ text, work: t1 - t0, frame: performance.now() - t0, rows: document.querySelectorAll('.tsi-row').length,
        first: document.querySelector('.tsi-row')?.getAttribute('aria-label') || '', count: document.querySelector('.tsi-count')?.textContent });
    }
    set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    return { opens, keys };
  });
  if (throttle > 1) await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const ms = (list, key) => { const v = list.map((x) => x[key]).sort((a, b) => a - b); return { median: +v[Math.floor(v.length / 2)].toFixed(1), max: +v[v.length - 1].toFixed(1) }; };
  // "work": the tap or keystroke until the rows are built and laid out; "frame": until two frames later.
  console.log(`timings on ${sheets.length} sheets (processor x${throttle} slower): open, work ms`, JSON.stringify(ms(timings.opens.slice(1), 'work')),
    'frame ms', JSON.stringify(ms(timings.opens.slice(1), 'frame')), '| first open, work ms', timings.opens[0].work.toFixed(1),
    '| rows in the page', timings.opens[0].rows, '| sheet on screen marked', timings.opens[0].current);
  console.log('filter per keystroke, work ms', JSON.stringify(ms(timings.keys, 'work')), 'frame ms', JSON.stringify(ms(timings.keys, 'frame')));
  for (const k of timings.keys) console.log(`  "${k.text}" -> ${k.count} sheets, first: ${k.first} (${k.work.toFixed(1)} ms, ${k.rows} rows in the page)`);
  if (args.includes('--timings')) return;

  // ── The loop: find, go, look, come back ──────────────────────────────────
  await sleep(300);
  console.log('index open', JSON.stringify(await read()));
  await see('index-open');
  // A sheet number, or its page number in a set without names: sheet 451 either way.
  const find = unnamed ? '451' : 'e201';
  await page.locator('#tsi-search').fill(find);
  await sleep(300);
  await see(`search-${find}`);
  await page.locator('#tsi-search').press('Enter');
  await sleep(1200);
  console.log(`after "${find}" + Enter`, JSON.stringify(await read()));
  await tap('#nav-next');
  await sleep(700);
  await tap('#nav-next');
  await sleep(700);
  console.log('after two Next', JSON.stringify(await read()));
  await tap('#nav-sheet-chip');
  await sleep(500);
  await page.locator('#tsi-search').fill('37');
  await sleep(300);
  await see('search-37');
  await page.locator('.tsi-row').first().click();
  await sleep(1200);
  console.log('after page 37', JSON.stringify(await read()));
  await tap('#nav-back');
  await sleep(1200);
  console.log('after Back', JSON.stringify(await read()));
  console.log('Android Back ->', await app(() => window.__ocuBack()));
  await sleep(1200);
  console.log('  ', JSON.stringify(await read()));
  // Forward twice (the button, or the command the More menu runs when the bar has no room for it).
  for (let i = 0; i < 2; i++) {
    if (await page.locator('#nav-forward').isVisible().catch(() => false)) await tap('#nav-forward');
    else await app(async () => (await import('/js/solid/commands/registry.js')).runCommand('view.nextView'));
    await sleep(1200);
  }
  console.log('after Forward twice', JSON.stringify(await read()));
  // A new jump after Back drops what was forward.
  await tap('#nav-back');
  await sleep(1200);
  await tap('#nav-sheet-chip');
  await sleep(400);
  await page.locator('#tsi-search').fill(unnamed ? '55' : 'a-115');
  await page.locator('#tsi-search').press('Enter');
  await sleep(1200);
  console.log('a new jump after Back', JSON.stringify(await read()));

  // Back returns to the sheet, the zoom and the position the jump started from.
  await app(async () => { await (await import('/js/pdf/renderer.js')).setZoom(1.6); });
  await sleep(900);
  await app(() => { const c = document.getElementById('pdf-container'); c.scrollLeft = 180; c.scrollTop = 140; const vp = window.__pdfViewport; if (vp?.active) { vp.offsetX -= 150; vp.offsetY -= 90; vp.dirty = true; } });
  await sleep(500);
  const before = await view();
  await tap('#nav-sheet-chip');
  await sleep(400);
  await page.locator('#tsi-search').fill('300');
  await page.locator('#tsi-search').press('Enter');
  await sleep(1500);
  const away = await view();
  await tap('#nav-back');
  await sleep(1800);
  const after = await view();
  console.log('view before the jump', JSON.stringify(before), '| on the other sheet', JSON.stringify(away), '| after Back', JSON.stringify(after),
    '| same:', before.page === after.page && Math.abs(before.zoom - after.zoom) < 1e-3 && Math.abs(before.x - after.x) <= 2 && Math.abs(before.y - after.y) <= 2);
  await see('after-back-zoomed');
  await app(async () => { await (await import('/js/pdf/renderer.js')).fitPage(); });
  await sleep(700);

  // More: what the bar had no room for.
  await tap('#nav-tablet-more');
  await sleep(400);
  console.log('More menu', JSON.stringify(await app(() => [...document.querySelectorAll('.ws-menu-layer .ws-menu-label')].map((l) => l.textContent))));
  await see('more-menu');
  await page.keyboard.press('Escape');
  await sleep(300);

  // Android Back: down the history; with no jump left the answer is 'exit'
  // (the shell sends the app to the background) and the drawing stays open,
  // changed or not.
  let steps = 0;
  while ((await read()).back && steps < 10) { await app(() => window.__ocuBack()); await sleep(1100); steps++; }
  console.log(`Android Back went back ${steps} jump(s); now`, JSON.stringify(await read()));
  const atRoot = await view();
  console.log('Android Back with no jump left ->', await app(() => window.__ocuBack()));
  await sleep(1000);
  console.log('  drawings open:', await docs(), '| view kept:', JSON.stringify(atRoot) === JSON.stringify(await view()));
  await app(async () => { const { state } = await import('/js/core/state.ts'); (await import('/js/ui/chrome/tabs.js')).markDocumentModified(state.documents[state.activeDocumentIndex]); });
  console.log('Android Back with unsaved changes ->', await app(() => window.__ocuBack()));
  await sleep(600);
  console.log('  drawings open:', await docs(), '| modified:', (await read()).modified, '| a question asked:', await app(() => !!document.querySelector('.modal-overlay, .modal-dialog')));
  // The recents are kept on the tablet: close the drawing by its tab, open it again.
  await app(async () => { const { state } = await import('/js/core/state.ts'); await (await import('/js/ui/chrome/tabs.js')).closeTab(state.activeDocumentIndex, true); });
  await sleep(800);
  await openSet();
  await sleep(1500);
  await tap('#nav-sheet-chip');
  await sleep(500);
  console.log('reopened: recents kept', JSON.stringify((await read()).index));
  await see('index-recents');
  // Android Back closes the open index before anything else.
  console.log('Android Back with the index open ->', await app(() => window.__ocuBack()), '| index open:', !!(await read()).index);
  await sleep(300);

  // Pinned beside the drawing (a wide window only).
  await tap('#nav-sheet-chip');
  await sleep(400);
  if (await page.locator('#tsi-pin').count()) {
    await tap('#tsi-pin');
    await sleep(900);
    await page.locator('.tsi-row[data-page]').nth(3).click();
    await sleep(1200);
    console.log('pinned, after a pick', JSON.stringify(await read()));
    await see('index-pinned');
    for (let i = 0; i < 12; i++) { await tap('#nav-next'); await sleep(250); }
    await sleep(600);
    const follow = await app(() => {
      const row = document.querySelector('.tsi-row.current');
      const list = document.getElementById('tsi-list').getBoundingClientRect();
      const r = row?.getBoundingClientRect();
      return { current: row?.dataset.page || null, inView: !!r && r.top >= list.top && r.bottom <= list.bottom };
    });
    console.log('pinned, after twelve Next: the marked row', JSON.stringify(follow));
    console.log('Android Back with the pinned index ->', await app(() => window.__ocuBack()), '| index still open:', !!(await read()).index);
    await sleep(900);
    // A narrower window: the pinned index becomes the bottom sheet; wide again, pinned again.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 700, height: size.height });
    await sleep(700);
    console.log('window 700 wide', JSON.stringify((await read()).index?.cls), (await read()).index?.pinned);
    await page.setViewportSize(size);
    await sleep(700);
    console.log('window wide again', JSON.stringify((await read()).index?.cls), (await read()).index?.pinned);
    await tap('#tsi-pin');
    await sleep(500);
    console.log('unpinned', JSON.stringify((await read()).index?.cls));
  }
  if ((await read()).index) { await tap('#tsi-close'); await sleep(300); }

  // Markups pane: sheet headings carry the index's names, a heading goes to its sheet.
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const { createAnnotation } = await import('/js/annotations/factory.js');
    for (const p of [12, 201, 380]) {
      doc.annotations.push(createAnnotation({ type: 'box', page: p, x: 200, y: 200, width: 160, height: 90, color: '#d32f2f', strokeColor: '#d32f2f', lineWidth: 2 }));
    }
    (await import('/js/ui/panels/annotations-list.js')).updateAnnotationsList();
    await (await import('/js/pdf/renderer.js')).goToPage(1, { skipHistory: true });
  });
  await tap('#nav-drawer-markupsList');
  await sleep(900);
  const heads = await app(() => [...document.querySelectorAll('.tml-group-header')].map((h) => ({
    text: h.querySelector('.tml-group-sheet').textContent, count: h.querySelector('.tml-group-count').textContent,
    fold: [h.querySelector('.tml-group-fold'), h.querySelector('.tml-group-go')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
  })));
  console.log('markups headings', JSON.stringify(heads));
  await see('markups-headings');
  const from = (await read()).page;
  await app(() => document.querySelectorAll('.tml-group-go')[1].click());
  await sleep(1200);
  console.log('heading tap: from', from, JSON.stringify(await read()));
  await app(() => document.querySelectorAll('.tml-group-fold')[1].click());
  await sleep(300);
  console.log('arrow tap: folded', await app(() => document.querySelectorAll('.tml-group-fold')[1].getAttribute('aria-expanded')), '| page', (await read()).page);
  await app(() => document.querySelectorAll('.tml-group-fold')[1].click());
  // In a small window the Markups list is a sheet over the page with a scrim: a tap outside closes it first.
  const markupsOpen = () => app(() => !!document.getElementById('tablet-markups'));
  const leaveSheet = async () => { if (await page.locator('.tml-scrim').count()) { await page.mouse.click(12, 12); await sleep(400); } };
  await leaveSheet();
  await tap('#nav-back');
  await sleep(1200);
  console.log('Back after the heading', JSON.stringify(await read()));
  if (!(await markupsOpen())) { await tap('#nav-drawer-markupsList'); await sleep(900); }
  await tapRow('.tml-row');
  await sleep(1400);
  console.log('row tap', JSON.stringify(await read()));
  await leaveSheet();
  await tap('#nav-back');
  await sleep(1200);
  console.log('Back after the row', JSON.stringify(await read()));
  if (await markupsOpen()) { await tap('#nav-drawer-markupsList'); await sleep(400); }

  // Two drawings: a jump to the other one and back (Go to Sheet reports it as a link does).
  const other = await syntheticSheet({ pages: 6, sheetPrefix: 'E-90' });
  await app(async ({ other }) => {
    const { state } = await import('/js/core/state.ts');
    const { createTab, switchToTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const first = state.activeDocumentIndex;
    const { index } = createTab('second-drawing.pdf');
    await loadPDF('second-drawing.pdf', index, new Uint8Array(other));
    switchToTab(first);
  }, { other });
  await sleep(1500);
  await tap('#nav-sheet-chip');
  await sleep(400);
  await page.locator('#tsi-search').fill('5');
  await page.locator('#tsi-search').press('Enter');
  await sleep(1200);
  await app(async () => (await import('/js/solid/commands/registry.js')).runCommand('view.goToSheet'));
  await sleep(900);
  await page.keyboard.type('4');
  await sleep(500);
  // Page 4 of the other drawing (rows are keyed "<drawing>:<page>").
  const picked = await app(() => { const row = [...document.querySelectorAll('.go-to-sheet .command-palette-row')].find((r) => /^[1-9]\d*:4$/u.test(r.dataset.sheet || '')); row?.click(); return row?.dataset.sheet || null; });
  console.log('Go to Sheet row picked:', picked);
  await sleep(2000);
  console.log('in the other drawing', JSON.stringify(await read()));
  await tap('#nav-back');
  await sleep(2000);
  console.log('Back across drawings', JSON.stringify(await read()));
  await app(async () => (await import('/js/solid/commands/registry.js')).runCommand('view.nextView'));
  await sleep(2000);
  console.log('Forward across drawings', JSON.stringify(await read()));
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const { closeTab } = await import('/js/ui/chrome/tabs.js');
    await closeTab(state.documents.findIndex((d) => d.fileName === 'second-drawing.pdf'), true);
  });
  await sleep(1200);
  console.log('the other drawing closed', JSON.stringify(await read()));
}
