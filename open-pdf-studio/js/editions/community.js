// The editor's own composition when no add-on is installed.
const productName = import.meta.env?.OCUDRAW_MOBILE_NAME || 'Oculith Draw Foundation';

export const edition = Object.freeze({
  apiVersion: 1,
  id: 'foundation',
  dialogs: Object.freeze({}),
  panels: Object.freeze([]),
  panelIds: Object.freeze([]),
  fileCommands: Object.freeze([]),
  fileMenuItems: Object.freeze([]),
  symbolCategories: Object.freeze([]),
  electricalSymbols: Object.freeze([]),
  constructionSymbols: Object.freeze([]),
  symbolTemplates: Object.freeze([]),
  productName,
  logoPath: '/community-icon.svg',
  faviconPath: 'community-icon.svg',
  appleIconPath: 'community-icon.svg',
  about: Object.freeze({
    description: `Open, annotate, and review PDF drawings locally. ${productName} builds on Open PDF Studio by OpenAEC Foundation.`,
    companyName: productName,
    companyDescription: 'Based on Open PDF Studio by OpenAEC Foundation. Original source and attribution remain available in this project.',
    copyright: 'Open PDF Studio © 2026 OpenAEC Foundation; OcuDraw modifications © 2026 GhostTekz',
    license: `${productName} is LGPL-3.0-or-later. See the bundled notices for license terms.`,
    sourceLabel: `${productName} source`,
    sourceNote: 'Request the matching LGPL source from the distributor of this build.',
  }),
});
