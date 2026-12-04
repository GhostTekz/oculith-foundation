// Step 1: the share sheet, the camera on a markup and keep-awake.
export default async function ({ openSheet, app, run, shot, sleep, fieldCalls, page }) {
  await openSheet();
  await run('view.fitPage');
  await sleep(800);
  // A cloud markup to photograph, selected, with its context menu.
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const { createAnnotation } = await import('/js/annotations/factory.js');
    const doc = state.documents[state.activeDocumentIndex];
    const ann = createAnnotation({ type: 'box', page: 1, x: 200, y: 200, width: 220, height: 140, color: '#e11d48', strokeColor: '#e11d48', lineWidth: 3 });
    doc.annotations.push(ann);
    doc.selectedAnnotations = [ann];
    doc.selectedAnnotation = ann;
    const { redrawAnnotations } = await import('/js/annotations/rendering.js');
    redrawAnnotations();
    const { showAnnotationMenu } = await import('/js/solid/stores/contextMenuStore.js');
    showAnnotationMenu(520, 300, ann);
  });
  await sleep(700);
  await shot('context-menu-take-photo');
  await page.keyboard.press('Escape');
  // Take Photo with a fake camera answer: the photo lands on the markup.
  await app(() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 48;
    const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 64, 48);
    const data = c.toDataURL('image/jpeg').split(',')[1];
    window.__fieldAnswers.cameraCapture = { photo: { data, width: 64, height: 48, name: 'photo-x.jpg', date: '2026:12:03 07:45:10' } };
  });
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const ann = doc.annotations.at(-1);
    doc.selectedAnnotations = [ann];
    doc.selectedAnnotation = ann;
  });
  await run('tools.markup.takePhoto');
  await sleep(800);
  const photos = await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const a = state.documents[state.activeDocumentIndex].annotations.at(-1);
    return (a.capturePhotos || []).map((p) => ({ name: p.name, date: p.date, w: p.width, h: p.height }));
  });
  console.log('photos on the markup:', JSON.stringify(photos));
  // File > Share: the recorded plugin calls.
  await run('file.share');
  await sleep(1500);
  const calls = (await fieldCalls()).map((c) => c.op);
  console.log('field calls:', calls.join(' '));
  // The export choice (Markups List exports on a tablet).
  app(async () => { const m = await import('/js/mobile/share-actions.js'); m.exportSink('plan-markups.csv', [{ name: 'CSV', extensions: ['csv'] }]); });
  await sleep(800);
  await shot('export-choice');
  await page.evaluate(() => document.querySelector('.field-choice-dialog [data-choice]')?.closest('.modal-overlay, .dialog-overlay')?.remove());
  await app(async () => { const { closeDialog } = await import('/js/solid/stores/dialogStore.js'); closeDialog('choice'); });
  // Preferences > Behavior: keep the screen on.
  await app(async () => { const { openDialog } = await import('/js/solid/stores/dialogStore.js'); openDialog('preferences', { tab: 'behavior' }); });
  await sleep(900);
  await page.evaluate(() => document.querySelector('#pref-keep-awake')?.scrollIntoView({ block: 'center' }));
  await sleep(300);
  await shot('preferences-keep-awake');
}
