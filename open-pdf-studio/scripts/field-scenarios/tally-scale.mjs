// Step 4: the count tally and the scale-mismatch warning.
export default async function ({ openSheet, app, run, shot, sleep, page, fieldCalls }) {
  await openSheet({ pages: 2 });
  await run('view.fitPage');
  await sleep(2500); // the title-block scale is read after the first paint
  // Counts with starter symbols, then the tally.
  const canvas = await page.locator('#annotation-canvas, #pdf-canvas').first().boundingBox();
  for (const [id, pts] of [['elec.rec.duplex', [[0.25, 0.3], [0.32, 0.3], [0.39, 0.3]]], ['elec.lt.2x2', [[0.6, 0.35], [0.66, 0.35]]]]) {
    await app(async (id) => {
      const [{ getToolChestPresets }, { useToolPreset }] = await Promise.all([import('/js/tools/tool-chest-presets.js'), import('/js/tools/tool-chest-use.js')]);
      useToolPreset(getToolChestPresets().find((p) => p.style?.symbolId === id));
    }, id);
    await sleep(300);
    for (const [fx, fy] of pts) { await page.mouse.click(canvas.x + canvas.width * fx, canvas.y + canvas.height * fy); await sleep(200); }
  }
  await page.keyboard.press('Escape');
  await run('tools.measure.tally');
  await sleep(800);
  await shot('tally');
  // + on the duplex row, then two taps: the count goes up and the plugin ticks.
  await page.click('[data-category] .count-tally-btn.plus');
  await sleep(300);
  for (const fx of [0.46, 0.53]) { await page.mouse.click(canvas.x + canvas.width * fx, canvas.y + canvas.height * 0.3); await sleep(250); }
  await sleep(400);
  const ticks = (await fieldCalls()).filter((c) => c.op === 'haptic').length;
  console.log('haptic ticks:', ticks);
  await shot('tally-after-plus');
  await page.click('[data-category] .count-tally-btn:not(.plus)');
  await sleep(400);
  await shot('tally-after-minus');
  await run('tools.measure.tally');
  // The page is measured at 1:96 while the title block says 1/4" = 1'-0" (1:48).
  const info = await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const { ratioPixelsPerUnit } = await import('/js/annotations/scale-entry.js');
    const { applyPageScale } = await import('/js/annotations/measurement.js');
    applyPageScale({ pixelsPerUnit: ratioPixelsPerUnit(96, 'ft'), unit: 'ft', method: 'manual' }, 'current');
    return { detected: doc.detectedScale, proposal: doc.scaleProposals?.[1]?.pageScale?.ratio };
  });
  console.log('printed scale:', JSON.stringify(info));
  await run('tools.measure.length');
  await sleep(900);
  await shot('scale-mismatch');
}
