// The scale-mismatch banner at the language FIELD_LANG (en, nl) and the
// tablet's width (run with --portrait for an 8" tablet upright), and the
// tally with no counts yet (no default categories at zero).
export default async function ({ openSheet, app, run, shot, sleep }) {
  const lang = process.env.FIELD_LANG || 'en';
  await app(async (lang) => { const { changeLanguage } = await import('/js/i18n/useTranslation.js'); await changeLanguage(lang); }, lang);
  await openSheet();
  await run('view.fitPage');
  await sleep(2500);
  await run('tools.measure.tally');
  await sleep(700);
  await shot(`tally-empty-${lang}`);
  await run('tools.measure.tally');
  await app(async () => {
    const { ratioPixelsPerUnit } = await import('/js/annotations/scale-entry.js');
    const { applyPageScale } = await import('/js/annotations/measurement.js');
    applyPageScale({ pixelsPerUnit: ratioPixelsPerUnit(96, 'ft'), unit: 'ft', method: 'manual' }, 'current');
  });
  await run('tools.measure.length');
  await sleep(900);
  await shot(`banner-${lang}`);
}
