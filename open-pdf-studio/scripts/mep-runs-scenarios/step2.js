// META {"bars":["tools.raceway.pipe"],"tablet":"tools.raceway.pipe"}
const { createRacewayAnnotation } = await import('/js/tools/raceway/raceway-creator.js');
const { PIPE_SERVICE_IDS } = await import('/js/annotations/runs/services.js');
const { PIPE_MATERIAL_IDS, pipeSizes } = await import('/js/annotations/runs/pipe-catalog.js');
const add = (pts, rw, id) => { const a = createRacewayAnnotation(pts, rw, 1); if (id) a.id = id; doc.annotations.push(a); return a; };
// Every service, single line in its line type, with a 45° offset.
PIPE_SERVICE_IDS.forEach((service, i) => {
  const y = 90 + i * 46;
  add([{ x: 80, y }, { x: 420, y }, { x: 450, y: y + 30 }, { x: 560, y: y + 30 }], { kind: 'pipe', service, size: '2', tag: service === 'HW' ? 'HW-1' : undefined });
});
// Every material, true size, insulated copper.
PIPE_MATERIAL_IDS.forEach((material, i) => {
  const sizes = pipeSizes(material);
  const size = sizes[Math.min(sizes.length - 1, 5)];
  const y = 90 + i * 40;
  add([{ x: 680, y }, { x: 1050, y }], { kind: 'pipe', service: 'CW', material, size, trueSize: true, insulationIn: material.startsWith('CU') ? 1 : undefined });
});
// A sanitary main at 1/4"/ft with a cleanout, a wye and a combo branch, and a water line with valves.
add([{ x: 1150, y: 120 }, { x: 1650, y: 120 }], { kind: 'pipe', service: 'SAN', size: '4', slope: { value: 0.25 }, marks: { 0: 'cleanout' }, tag: 'SAN-1' }, 'san');
add([{ x: 1300, y: 120 }, { x: 1420, y: 240 }], { kind: 'pipe', service: 'SAN', size: '2', branchOf: { id: 'san', at: { x: 1300, y: 120 } } });
add([{ x: 1500, y: 120 }, { x: 1500, y: 300 }], { kind: 'pipe', service: 'SAN', size: '3', branchOf: { id: 'san', at: { x: 1500, y: 120 } } });
add([{ x: 1150, y: 420 }, { x: 1300, y: 420 }, { x: 1400, y: 420 }, { x: 1500, y: 420 }, { x: 1600, y: 420 }, { x: 1600, y: 560 }, { x: 1650, y: 560 }],
  { kind: 'pipe', service: 'CW', size: '1-1/2', tag: 'CW-3', marks: { 1: 'v-gate', 2: 'v-bfp', 3: 'v-prv', 4: 'v-check', 5: 'v-ball', 6: 'cap', 0: 'up' } });
add([{ x: 1150, y: 700 }, { x: 1650, y: 700 }], { kind: 'pipe', service: 'FP', size: '4', marks: { 1: 'v-bfly' } });
