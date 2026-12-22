export async function checkMarkupLayer(page) {
  const results = await page.evaluate(async () => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { createAnnotation } = await import('/js/annotations/factory.js');
    const { setViewMode } = await import('/js/pdf/renderer.js');
    const render = await import('/js/annotations/rendering.js');
    const { perfSnapshot } = await import('/js/core/perf.js');
    const doc = getActiveDocument();
    const originalPath = doc.filePath;
    const originalViewport = window.__pdfViewport;
    const checks = [];
    const shape = (x, color) => createAnnotation({
      type: 'box', page: 1, x, y: 72, width: 60, height: 54, lineWidth: 2,
      strokeColor: color, fillColor: color, opacity: 0.7, fillOpacity: 0.5,
    });
    try {
      for (const mode of ['continuous', 'single', 'viewport']) {
        doc.selectedAnnotations = [];
        doc.selectedAnnotation = null;
        doc.annotations = Array.from({ length: 240 }, (_, i) => ({
          ...shape(120 + (i % 50) * 6, '#3669c2'), id: 'seed-' + i, y: 180 + Math.floor(i / 50) * 10,
          width: 3, height: 3,
        }));
        doc.annotations.push(shape(25, '#ff0000'), shape(61, '#0000ff'), shape(91, '#00ff00'));
        const continuous = mode === 'continuous';
        if (mode === 'viewport') {
          doc.filePath = 'review-sheet.pdf';
          window.__pdfViewport = { active: true, zoom: 1.25, offsetX: 5, offsetY: 4, pageNum: 1, pageW: 740, pageH: 460 };
        } else await setViewMode(mode);
        const canvas = document.querySelector(continuous
          ? '.page-wrapper[data-page="1"] .annotation-canvas' : '#annotation-canvas');
        const ctx = canvas.getContext('2d');
        const pixels = () => ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const paint = continuous ? render.redrawContinuous : render.redrawAnnotations;
        const compare = (label) => {
          const actual = pixels();
          render.invalidateMarkupLayer();
          paint();
          const expected = pixels();
          if (!actual.some(Boolean)) throw new Error(mode + ' has an empty canvas');
          const diff = expected.findIndex((value, i) => actual[i] !== value);
          if (diff !== -1) throw new Error(mode + ' ' + label + ' mismatch at ' + diff + ': ' + actual[diff] + ' vs ' + expected[diff]);
          checks.push(mode + ' ' + label);
        };
        const begin = () => render.alsPointerBeweging(() => paint(true));
        const reuseCount = () => perfSnapshot().ops['redraw.layerReuse']?.count || 0;
        paint();
        begin();
        const count = reuseCount();
        doc.selectedAnnotations = [doc.annotations[240], doc.annotations[242]];
        doc.selectedAnnotation = doc.annotations[242];
        paint(false, { overlayOnly: true });
        if (reuseCount() !== count + 1) throw new Error(mode + ' selection repainted the sheet');
        compare('overlapping multi-selection');
        if (!continuous) {
          for (const ann of doc.selectedAnnotations) ann.x += 90;
          paint(true, { movingSelection: true });
          const during = pixels();
          // Moving marks may temporarily be above their neighbours. They
          // must not leave any pixels behind at the original positions.
          paint(false, { overlayOnly: true });
          compare('move');
          const after = pixels();
          for (let i = 3; i < after.length; i += 4) {
            if (during[i] && !after[i]) throw new Error(mode + ' stale pixel during a move at ' + i);
          }
        }
        doc.selectedAnnotations = [];
        doc.selectedAnnotation = null;
        paint();
        begin();
        const before = reuseCount();
        const box = shape(225, '#ffaa00');
        doc.annotations.push(box);
        paint(false, { appended: box });
        if (reuseCount() !== before + 1) throw new Error(mode + ' addition repainted the sheet');
        compare('appended mark');
        begin();
        const stroke = createAnnotation({
          type: 'line', page: 1, startX: 25, startY: 60, endX: 282, endY: 110,
          lineWidth: 4, strokeColor: '#0a4b38', opacity: 0.6,
        });
        doc.annotations.push(stroke);
        paint(false, { appended: stroke });
        compare('line over shapes');
        begin();
        doc.annotations[241].fillColor = '#ff00ff';
        render.invalidateMarkupLayer();
        paint(false, { overlayOnly: true });
        compare('invalidated fill');
        begin();
        doc.annotations.pop();
        paint();
        compare('remove');
        if (mode === 'viewport') {
          begin();
          window.__pdfViewport.offsetX += 11;
          paint(false, { overlayOnly: true });
          compare('changed viewport');
        }
      }
    } finally {
      window.__pdfViewport = originalViewport;
      doc.filePath = originalPath;
      render.redrawAnnotations();
    }
    return checks;
  });
  console.log('Verified canvas pixels across', results.length, 'layer changes');
}
