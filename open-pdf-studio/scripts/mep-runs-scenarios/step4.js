// META {"bars":["tools.raceway.duct"],"tablet":"tools.raceway.pipe","tabs":true}
const { createRacewayAnnotation } = await import('/js/tools/raceway/raceway-creator.js');
const add = (pts, rw, id) => { const a = createRacewayAnnotation(pts, rw, 1); if (id) a.id = id; doc.annotations.push(a); return a; };
// Electrical
add([{ x: 900, y: 400 }, { x: 1300, y: 400 }, { x: 1300, y: 600 }], { kind: 'conduit', tradeSize: '3/4', tag: 'F-1', marks: { 2: 'jbox' } });
add([{ x: 900, y: 440 }, { x: 1250, y: 440 }], { kind: 'conduit', tradeSize: '3/4', tag: 'F-2' });
add([{ x: 900, y: 480 }, { x: 1250, y: 480 }], { kind: 'conduit', conduitType: 'PVC40', tradeSize: '2' });
add([{ x: 900, y: 700 }, { x: 1600, y: 700 }], { kind: 'tray', widthIn: 24, marks: { 0: 'cap' } });
add([{ x: 900, y: 800 }, { x: 1300, y: 800 }], { kind: 'wireway', widthIn: 6, heightIn: 6 });
// Plumbing and fire
add([{ x: 900, y: 900 }, { x: 1600, y: 900 }], { kind: 'pipe', service: 'CW', size: '1', marks: { 0: 'v-ball' } });
add([{ x: 900, y: 950 }, { x: 1600, y: 950 }], { kind: 'pipe', service: 'HW', size: '3/4', insulationIn: 1 });
add([{ x: 900, y: 1000 }, { x: 1600, y: 1000 }], { kind: 'pipe', service: 'SAN', size: '4', slope: { value: 0.25 }, marks: { 0: 'cleanout' } });
add([{ x: 900, y: 1050 }, { x: 1600, y: 1050 }], { kind: 'pipe', service: 'FP', size: '2' });
// Mechanical
add([{ x: 900, y: 1150 }, { x: 1600, y: 1150 }], { kind: 'pipe', service: 'CHWS', size: '3', insulationIn: 1.5 });
add([{ x: 900, y: 1200 }, { x: 1600, y: 1200 }], { kind: 'duct', widthIn: 24, heightIn: 12, material: 'Galvanized', gauge: '24', marks: { 1: 'd-vd' } });
add([{ x: 900, y: 1240 }, { x: 1300, y: 1240 }], { kind: 'duct', service: 'RA', shape: 'round', diaIn: 14 });
