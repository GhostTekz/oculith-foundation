// Step 8: company tablet presets: the policy app sets glove mode, the
// left hand, pen-only drawing, feet-inches and hides the pen and the runs.
export default async function ({ openSheet, app, run, shot, sleep, page }) {
  await openSheet();
  await app(() => {
    window.__fieldAnswers.restrictions = { values: { gloveMode: 'on', tabletHand: 'left', fingerDraw: 'never',
      measureDisplayUnit: 'ft-in', checkForUpdatesOnStart: 'off', hiddenTools: 'tools.markup.pen, tools.raceway.' } };
    window.dispatchEvent(new Event('ocudraw:restrictions-changed'));
  });
  await sleep(1200);
  const state = await app(async () => {
    const { state } = await import('/js/core/state.ts');
    const { getCommand } = await import('/js/solid/commands/registry.js');
    const p = state.preferences;
    return { glove: p.gloveMode, hand: p.tabletHand, finger: p.fingerDraw, unit: p.measureDisplayUnit,
      pen: !!getCommand('tools.markup.pen'), conduit: !!getCommand('tools.raceway.conduit') };
  });
  console.log('after presets:', JSON.stringify(state));
  await run('view.workflow.measure');
  await sleep(700);
  await shot('glove-left-measure-tab');
  await app(async () => { const { openDialog } = await import('/js/solid/stores/dialogStore.js'); openDialog('preferences', { tab: 'behavior' }); });
  await sleep(900);
  await page.evaluate(() => document.querySelector('#pref-pen-touch')?.scrollIntoView({ block: 'start' }));
  await sleep(300);
  await shot('preferences-managed');
}
