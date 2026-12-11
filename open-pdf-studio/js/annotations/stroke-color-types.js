// Markup types whose outline colour is `strokeColor` (the rest use `color`):
// one list for the Properties pane of a single markup (propertiesStore.js
// strokeColorGroup) and the properties toolbar (properties-toolbar-fields.js),
// so the two cannot offer the outline colour for different types.
export const STROKE_COLOR_TYPES = new Set(['line', 'arrow', 'box', 'circle', 'draw', 'textbox', 'callout',
  'polygon', 'cloud', 'measureDistance', 'measureArea', 'measurePerimeter', 'filledArea']);
