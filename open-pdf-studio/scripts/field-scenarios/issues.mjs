// Step 2: issue pins, the form, the Issues list and the punch report.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export default async function ({ openSheet, app, run, shot, sleep, page, fieldCalls }) {
  await openSheet({ pages: 2 });
  await run('view.fitPage');
  await sleep(800);
  // The tool's tap opens the form for a new pin.
  await app(async () => {
    const m = await import('/js/annotations/issue-actions.js');
    await m.startNewIssue(1, 400, 820, 'punch');
  });
  await sleep(700);
  await page.fill('#issue-title', 'Missing cover plate on duplex');
  await page.fill('#issue-assignee', 'Crew B');
  await page.fill('#issue-due', '2026-12-01');
  await page.fill('#issue-notes', 'Office 101, north wall, 18" AFF.');
  await page.click('[data-status="inProgress"]');
  await sleep(300);
  await shot('form-new');
  await page.click('#issue-save');
  await sleep(500);
  // More pins of each kind and status, one with a photo.
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const m = await import('/js/annotations/issue-actions.js');
    const { newIssue } = await import('/js/annotations/issue-pin.js');
    const { makePhoto } = await import('/js/annotations/capture.js');
    const c = document.createElement('canvas'); c.width = 160; c.height = 120;
    const g = c.getContext('2d'); g.fillStyle = '#6b7280'; g.fillRect(0, 0, 160, 120); g.fillStyle = '#f59e0b'; g.fillRect(40, 30, 80, 60);
    const bytes = Uint8Array.from(atob(c.toDataURL('image/jpeg').split(',')[1]), (ch) => ch.charCodeAt(0));
    const add = (kind, page, x, y, extra, photos = []) => m.addIssuePin(doc, { page, x, y, issue: { ...newIssue(kind, doc.annotations), ...extra }, photos });
    add('rfi', 1, 820, 600, { title: 'Panel LP-2 location conflicts with door', status: 'open', assignee: 'Architect', due: '2026-12-10', question: 'Can LP-2 move 6 ft north?', answer: 'Proposed: north wall of ELEC 104' });
    add('punch', 1, 1150, 500, { title: 'Exit sign not lit', status: 'ready', assignee: 'Crew A' }, [makePhoto(bytes, { name: 'exit.jpg', mimeType: 'image/jpeg', width: 160, height: 120 })]);
    add('safety', 1, 600, 1000, { title: 'Open floor penetration', status: 'open', assignee: 'GC' });
    add('observation', 1, 300, 400, { title: 'Ceiling grid not level', status: 'closed', assignee: 'Ceilings' });
    add('punch', 2, 500, 500, { title: 'Label panel directory', status: 'open', assignee: 'Crew B' });
    doc.selectedAnnotations = []; doc.selectedAnnotation = null;
    const r = await import('/js/annotations/rendering.js'); r.redrawAnnotations();
  });
  await sleep(800);
  await shot('pins-on-sheet');
  // Zoomed far out: the pins keep their minimum screen size.
  await run('view.zoomOut'); await run('view.zoomOut'); await run('view.zoomOut');
  await sleep(900);
  await shot('pins-zoomed-out');
  await run('view.fitPage');
  await sleep(500);
  // A drawing set entry names page 1 (number and title).
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const { sheetRegister, saveSheetRegister } = await import('/js/solid/stores/sheetRegisterStore.js');
    const reg = sheetRegister();
    saveSheetRegister({ ...reg, sheets: [...(reg.sheets || []), { id: 's1', label: 'E-101', title: 'Lighting Plan Level 1', filePath: doc.filePath, page: 1, revision: '', history: [] }] });
  });
  await app(async () => { const { openDialog } = await import('/js/solid/stores/dialogStore.js'); openDialog('issues'); });
  await sleep(800);
  await shot('issues-list');
  await page.click('[data-filter-status="all"]');
  await sleep(300);
  await shot('issues-list-all');
  // The report through the share sheet (recorded plugin calls).
  await page.click('#issues-report');
  await page.waitForFunction(() => window.__fieldCalls.some((c) => c.op === 'shareCommit'), null, { timeout: 60000 });
  const calls = await fieldCalls();
  const files = new Map();
  let name = null;
  for (const c of calls) {
    if (c.op === 'shareBegin') { name = c.args.name; files.set(name, []); }
    if (c.op === 'shareChunk') files.get(name).push(Buffer.from(c.args.data, 'base64'));
  }
  const dir = process.argv[3];
  for (const [n, parts] of files) { writeFileSync(join(dir, `issues-report-${n}`), Buffer.concat(parts)); console.log('report file', n, Buffer.concat(parts).length); }
  // Edit form of an existing RFI.
  await app(async () => { const { closeDialog } = await import('/js/solid/stores/dialogStore.js'); closeDialog('issues'); });
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const rfi = doc.annotations.find((a) => a.issue?.kind === 'rfi');
    (await import('/js/annotations/issue-actions.js')).editIssue(rfi);
  });
  await sleep(700);
  await shot('form-rfi');
}
