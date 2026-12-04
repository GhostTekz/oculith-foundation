// Step 6: XFDF on the tablet: export through the share choice, then the
// markups (an issue pin with its record) come back from the file.
export default async function ({ openSheet, app, run, shot, sleep, page, fieldCalls }) {
  await openSheet();
  await run('view.fitPage');
  await sleep(800);
  await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const m = await import('/js/annotations/issue-actions.js');
    const { newIssue } = await import('/js/annotations/issue-pin.js');
    m.addIssuePin(doc, { page: 1, x: 500, y: 600, issue: { ...newIssue('rfi', doc.annotations), title: 'Confirm feeder size', assignee: 'Engineer', status: 'open' } });
    const { createAnnotation } = await import('/js/annotations/factory.js');
    doc.annotations.push(createAnnotation({ type: 'box', page: 1, x: 300, y: 300, width: 200, height: 120, color: '#2563eb', strokeColor: '#2563eb', lineWidth: 2 }));
  });
  run('file.exportXfdf');
  await sleep(900);
  await shot('export-choice');
  await page.click('.field-choice-dialog [data-choice="share"]');
  await page.waitForFunction(() => window.__fieldCalls.some((c) => c.op === 'shareCommit'), null, { timeout: 20000 });
  const calls = await fieldCalls();
  const name = calls.find((c) => c.op === 'shareBegin').args.name;
  const xml = Buffer.concat(calls.filter((c) => c.op === 'shareChunk').map((c) => Buffer.from(c.args.data, 'base64'))).toString('utf8');
  console.log('shared', name, xml.length, 'bytes; has issue:', xml.includes('opsissue='));
  // Clear the markups, then import the file back.
  const back = await app(async (xml) => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    doc.annotations = [];
    const x = await import('/js/annotations/xfdf.js');
    x.importFromXFDF(xml);
    return doc.annotations.map((a) => ({ type: a.type, issue: a.issue ? `${a.issue.kind} ${a.issue.number} ${a.issue.title}` : null }));
  }, xml);
  console.log('imported:', JSON.stringify(back));
  await sleep(800);
  await shot('imported');
}
