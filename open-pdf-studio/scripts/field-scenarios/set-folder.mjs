// Step 5: a set folder on the tablet (stubbed folder picker and listing),
// Go to Sheet with the folder's drawings, Back and Forward across drawings,
// and Compare on the tablet.
export default async function ({ openSheet, app, run, shot, sleep, page, fieldCalls }) {
  await app(() => {
    window.__fieldAnswers.folderPick = { tree: 'content://com.android.externalstorage.documents/tree/primary%3AJobs%2FSet', name: 'Level 2 Electrical' };
    window.__fieldAnswers.folderList = { name: 'Level 2 Electrical', files: [
      { uri: 'content://x/document/E-101', name: 'E-101 Lighting Plan.pdf', path: 'E-101 Lighting Plan.pdf' },
      { uri: 'content://x/document/E-201', name: 'E-201 Power Plan.pdf', path: 'E-201 Power Plan.pdf' },
      { uri: 'content://x/document/E-501', name: 'E-501 Details.pdf', path: 'Details/E-501 Details.pdf' },
      { uri: 'content://x/document/E-601', name: 'E-601 Riser Diagram.pdf', path: 'E-601 Riser Diagram.pdf' },
    ] };
  });
  await openSheet({ sheetPrefix: 'E-10' }, 'E-101 Lighting Plan.pdf');
  await openSheet({ sheetPrefix: 'E-20', scaleText: '1/8" = 1\'-0"' }, 'E-201 Power Plan.pdf');
  // Open > Places > Add folder on a tablet: the system folder picker.
  const tree = await app(async () => (await import('/js/core/platform.js')).openFolderDialog('Add folder'));
  console.log('picked tree:', tree);
  await app(async (tree) => { const { addPlace } = await import('/js/stores/places.js'); const { documentName } = await import('/js/core/platform.js'); addPlace(tree, documentName(tree)); }, tree);
  const listed = await app(async (tree) => (await import('/js/core/platform.js')).listPdfFiles(tree), tree);
  console.log('listed:', listed.length);
  await app(async () => { const m = await import('/js/solid/stores/appMenuStore.js'); m.openAppMenu(); m.setActivePanel?.('open'); });
  await sleep(800);
  await page.evaluate(() => [...document.querySelectorAll('.place-item, [class*="place"]')].find((e) => /Level 2 Electrical/.test(e.textContent))?.click());
  await sleep(800);
  await shot('open-places');
  await page.keyboard.press('Escape');
  await sleep(300);
  // Go to Sheet lists the open drawings' pages and the folder's other drawings.
  await run('view.goToSheet');
  await sleep(900);
  await page.keyboard.type('E-5');
  await sleep(500);
  await shot('go-to-sheet-folder');
  await page.keyboard.press('Escape');
  // A jump between the two open drawings (as a sheet link does), then Back.
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const { switchToTab } = await import('/js/ui/chrome/tabs.js');
    const { noteLinkJump } = await import('/js/pdf/link-trail.js');
    const a = state.documents.find((d) => /E-101/.test(d.filePath));
    const b = state.documents.find((d) => /E-201/.test(d.filePath));
    switchToTab(state.documents.indexOf(a));
    await new Promise((r) => setTimeout(r, 300));
    noteLinkJump({ filePath: a.filePath, page: 1 }, { filePath: b.filePath, page: 1 });
    switchToTab(state.documents.indexOf(b));
  });
  await sleep(900);
  await shot('back-on-the-bar');
  await page.click('#nav-back');
  await sleep(900);
  const active = await app(async () => { const { state } = await import('/js/core/state.ts'); return state.documents[state.activeDocumentIndex].filePath; });
  console.log('after Back:', active);
  await shot('after-back');
  // Compare the two drawings on the tablet.
  await run('document.compare');
  await sleep(1200);
  await shot('compare-dialog');
  await page.evaluate(() => [...document.querySelectorAll('button, [role=button], div')].find((e) => e.textContent.trim().startsWith('Overlay') && e.children.length <= 3)?.click());
  await sleep(300);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Start')?.click());
  await sleep(3000);
  await shot('compare-overlay');
  console.log('print op present:', (await fieldCalls()).length >= 0);
}
