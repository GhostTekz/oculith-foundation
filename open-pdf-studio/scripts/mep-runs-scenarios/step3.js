// META {"bars":["tools.raceway.duct","tools.raceway.pipe"],"tablet":"tools.raceway.duct"}
const { createRacewayAnnotation } = await import('/js/tools/raceway/raceway-creator.js');
const add = (pts, rw, id) => { const a = createRacewayAnnotation(pts, rw, 1); if (id) a.id = id; doc.annotations.push(a); return a; };
// A supply main with a fire damper, volume damper and a riser, liner, galvanized 22 ga.
add([{ x: 120, y: 160 }, { x: 900, y: 160 }, { x: 900, y: 520 }],
  { kind: 'duct', service: 'SA', widthIn: 36, heightIn: 18, linerIn: 1, material: 'Galvanized', gauge: '22',
    marks: { 0: 'd-fd', 1: 'd-vd', 2: 'down' }, tag: 'AHU-1 SA' }, 'sa');
// Round takeoffs with volume dampers, and a same-size tee.
add([{ x: 320, y: 160 }, { x: 320, y: 340 }], { kind: 'duct', shape: 'round', diaIn: 12, marks: { 1: 'd-vd' }, branchOf: { id: 'sa', at: { x: 320, y: 160 } } });
add([{ x: 560, y: 160 }, { x: 560, y: 340 }], { kind: 'duct', shape: 'round', diaIn: 10, marks: { 1: 'd-vd' }, branchOf: { id: 'sa', at: { x: 560, y: 160 } } });
// A transition on the end and an offset.
add([{ x: 900, y: 520 }, { x: 900, y: 640 }, { x: 940, y: 680 }, { x: 940, y: 860 }], { kind: 'duct', widthIn: 24, heightIn: 18, branchOf: { id: 'sa', at: { x: 900, y: 520 } } });
// Return, exhaust, outside and transfer air: mitered elbows with vanes, flat oval, insulation, a fire/smoke damper.
add([{ x: 120, y: 620 }, { x: 600, y: 620 }, { x: 600, y: 900 }], { kind: 'duct', service: 'RA', widthIn: 30, heightIn: 16, elbowStyle: 'mitered', marks: { 1: 'd-fsd' } });
add([{ x: 120, y: 1000 }, { x: 600, y: 1000 }, { x: 600, y: 1200 }], { kind: 'duct', service: 'EA', shape: 'oval', widthIn: 24, heightIn: 10, insulationIn: 1.5, marks: { 2: 'cap' } });
add([{ x: 700, y: 1000 }, { x: 1100, y: 1000 }], { kind: 'duct', service: 'OA', widthIn: 20, heightIn: 20, insulationIn: 2 });
add([{ x: 700, y: 1150 }, { x: 1000, y: 1150 }], { kind: 'duct', service: 'TA', shape: 'round', diaIn: 16 });
// Hydronic and refrigerant piping.
['CHWS', 'CHWR', 'HHWS', 'HHWR', 'CWS', 'CWR', 'RS', 'RL'].forEach((service, i) => {
  const y = 140 + i * 60;
  add([{ x: 1150, y }, { x: 1550, y }, { x: 1550, y: y + 40 }], { kind: 'pipe', service, size: service.startsWith('R') ? '7/8' : '3',
    insulationIn: 1, marks: { 0: 'v-bfly' } });
});
