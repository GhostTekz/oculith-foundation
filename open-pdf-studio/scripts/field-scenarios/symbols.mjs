// Step 3: the electrical starter symbols, counting with them, and importing
// an SVG and a PNG as symbols.
export default async function (ctx) {
  const { openSheet, app, run, shot, sleep, page } = ctx;
  await openSheet();
  await run('view.fitPage');
  await sleep(800);
  await run('tools.symbols.library');
  await sleep(800);
  await shot('library-receptacles');
  for (const g of ['lighting', 'fireAlarm', 'power']) {
    await page.click(`[data-group="${g}"]`);
    await sleep(300);
    await shot(`library-${g}`);
  }
  // Count with the duplex receptacle: tap the sheet three times.
  await page.click('[data-group="receptacles"]');
  await sleep(200);
  await page.click('[data-symbol="elec.rec.duplex"]');
  await sleep(500);
  const canvas = await page.locator('#annotation-canvas, #pdf-canvas').first().boundingBox();
  for (const [fx, fy] of [[0.25, 0.3], [0.35, 0.3], [0.45, 0.3]]) {
    await page.mouse.click(canvas.x + canvas.width * fx, canvas.y + canvas.height * fy);
    await sleep(250);
  }
  // A GFCI and a few fixtures by their tools too.
  for (const [id, pts] of [['elec.rec.gfci', [[0.3, 0.6]]], ['elec.lt.2x4', [[0.6, 0.3], [0.6, 0.45]]], ['elec.fa.hornStrobe', [[0.7, 0.6]]]]) {
    await app(async (id) => {
      const [{ getToolChestPresets }, { useToolPreset }] = await Promise.all([import('/js/tools/tool-chest-presets.js'), import('/js/tools/tool-chest-use.js')]);
      useToolPreset(getToolChestPresets().find((p) => p.style?.symbolId === id));
    }, id);
    await sleep(300);
    for (const [fx, fy] of pts) { await page.mouse.click(canvas.x + canvas.width * fx, canvas.y + canvas.height * fy); await sleep(250); }
  }
  await page.keyboard.press('Escape');
  await sleep(500);
  const counts = await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const out = {};
    for (const a of doc.annotations.filter((x) => x.type === 'count')) { const k = `${a.symbolId}|${a.categoryId}|${a.subject}`; out[k] = (out[k] || 0) + 1; }
    return out;
  });
  console.log('counts by symbol:', JSON.stringify(counts));
  await run('view.zoomIn');
  await sleep(700);
  await shot('counts-on-sheet');
  // Import: an SVG and a PNG made here.
  const result = await app(async () => {
    const lib = await import('/js/symbols/symbol-library.js');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect x="4" y="4" width="32" height="32" fill="none" stroke="black" stroke-width="3"/><path d="M8 32 L20 8 L32 32 Z" /></svg>');
    const c = document.createElement('canvas'); c.width = 120; c.height = 120;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 120, 120);
    g.lineWidth = 10; g.strokeStyle = '#000'; g.beginPath(); g.arc(60, 60, 40, 0, Math.PI * 2); g.stroke();
    g.font = 'bold 44px sans-serif'; g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText('EV', 60, 76);
    const png = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
    const defs = [await lib.symbolFromFile(svg, 'Floor box.svg'), await lib.symbolFromFile(png, 'EV station.png')];
    const added = await lib.addImportedSymbols(defs);
    return added.map((d) => `${d.id} ${d.paths.length} paths`);
  });
  console.log('imported:', JSON.stringify(result));
  await run('tools.symbols.library');
  await sleep(600);
  await page.click('[data-group="mine"]');
  await sleep(400);
  await shot('library-mine');
  await toolChestAndCounts(ctx);
}

export async function toolChestAndCounts({ run, shot, sleep, app }) {
  await app(async () => { const { closeDialog } = await import('/js/solid/stores/dialogStore.js'); closeDialog('symbol-library'); });
  await run('window.panel.toolChest');
  await sleep(900);
  await shot('tool-chest');
  await run('window.panel.measurements');
  await sleep(900);
  await shot('measurements-counts');
}
