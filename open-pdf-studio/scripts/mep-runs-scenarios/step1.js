// META {"bars":["tools.raceway.conduit","tools.raceway.cableTray","tools.raceway.wireway"],"tablet":"tools.raceway.cableTray"}
const { createRacewayAnnotation } = await import('/js/tools/raceway/raceway-creator.js');
const { CONDUIT_TYPE_IDS, conduitSizes, TRAY_STYLES } = await import('/js/annotations/raceway.js');
const add = (pts, rw) => { const a = createRacewayAnnotation(pts, rw, 1); doc.annotations.push(a); return a; };
// Conduit: every type, a mid size, true size on the rigid ones.
CONDUIT_TYPE_IDS.forEach((conduitType, i) => {
  const sizes = conduitSizes(conduitType);
  const tradeSize = sizes[Math.min(sizes.length - 1, 2 + (i % 4))];
  const y = 90 + i * 52;
  add([{ x: 80, y }, { x: 470, y }, { x: 500, y: y + 30 }], { kind: 'conduit', conduitType, tradeSize, trueSize: i % 2 === 0, tag: `C${i + 1}` });
});
// A conduit with a J-box, a riser, a 45° drop and conductors (selected for Properties).
add([{ x: 80, y: 700 }, { x: 320, y: 700 }, { x: 320, y: 880 }, { x: 520, y: 880 }, { x: 520, y: 1000 }],
  { kind: 'conduit', conduitType: 'EMT', tradeSize: '1', trueSize: true, tag: 'F-3', marks: { 0: 'up', 2: 'jbox', 4: 'down45' },
    conductors: [{ count: 3, size: '8', insulation: 'THHN' }, { count: 1, size: '10', insulation: 'THHN' }] });
// Tray: all six styles, 24" (18" channel 6"), with a 90° turn, a riser and an end cap.
TRAY_STYLES.forEach((trayStyle, i) => {
  const y = 110 + i * 150;
  const widthIn = trayStyle === 'channel' ? 6 : trayStyle === 'basket' ? 18 : 24;
  add([{ x: 640, y }, { x: 1150, y }, { x: 1150, y: y + 100 }], { kind: 'tray', trayStyle, widthIn, marks: { 0: 'cap', 2: 'up' } });
});
// Wireway and gutter.
add([{ x: 1300, y: 120 }, { x: 1620, y: 120 }, { x: 1620, y: 420 }], { kind: 'wireway', widthIn: 8, heightIn: 8, marks: { 0: 'cap', 2: 'down' } });
add([{ x: 1300, y: 560 }, { x: 1620, y: 560 }], { kind: 'wireway', wirewayType: 'gutter', widthIn: 12, heightIn: 12 });
