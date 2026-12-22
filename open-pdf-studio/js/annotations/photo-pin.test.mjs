// Where a photo goes (photo-pin.js): context decides. On a tablet a photo
// callout on the sheet, pointing at the one selected markup when there is
// one, unless another place was picked and remembered for that case; on the
// desktop onto the selected markup, otherwise the last placement (a pin by
// default). The menu can pick for the next photo, the photo goes on the
// sheet at once, just placed, with Move, Change and Undo; a tap
// while it is just placed moves it; Change converts it in place as one step
// and Undo takes it back. Also the look of a photo pin (photo-pin-draw.js),
// the tap rule and captions.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { photoTarget, isCaptureEditable, makePhoto, photoCaption, CAPTURE_CAPTION_MAX, CAPTURE_MAX_PHOTOS } = await import('./capture.js');
const pin = await import('./photo-pin.js');
const draw = await import('./photo-pin-draw.js');
const { normalizeIssue, isPhotoPin } = await import('./issue-pin.js');
const { isPlacingTap, TOUCH_PLACE_SLOP_PX } = await import('../tools/tools/photo-move-tool.js');
const jp = await import('./just-placed.js');
const { swipeStep } = await import('../ui/swipe.js');

const log = [];
const tools = [];
let undone = 0;
let seq = 0;
// The desktop unless a test says otherwise.
let tablet = false;
const entries = [];
Object.assign(pin._forTests.deps, {
  tablet: () => tablet,
  bounds: (ann) => (Number.isFinite(ann.x) ? { x: ann.x, y: ann.y, width: ann.width || 0, height: ann.height || 0 } : null),
  takeOnto: async (ann, opts) => { entries.push(['takeOnto', ann.id, opts ?? null]); return 1; },
  takeToPlace: async (opts) => { entries.push(['takeToPlace', opts]); return true; },
  attachOnto: async (ann, opts) => { entries.push(['attachOnto', ann.id, opts ?? null]); return 1; },
  attachToPlace: async (opts) => { entries.push(['attachToPlace', opts]); return true; },
  setTool: async (name) => { tools.push(name); state.currentTool = name; },
  title: () => 'Photo',
  centre: async (doc) => ({ page: doc.currentPage || 1, x: 300, y: 200 }),
  justPlaced: async (doc, ids, opts) => { log.push(['justPlaced', ids.length]); jp.startJustPlaced(doc, ids, 'Drag to move', opts); },
  coach: async () => {},
  move: async (doc, anns, page, x, y) => { for (const a of anns) pin.movePlaced(a, page, x, y); log.push(['move', page, x, y]); },
  snackbarGone: async () => () => {},
  addPin: async (doc, p) => { const ann = { id: `pin${++seq}`, type: 'comment', page: p.page, x: p.x, y: p.y, issue: p.issue, capturePhotos: p.photos }; doc.annotations.push(ann); log.push(['pin', p.page, p.x, p.y, p.photos.length]); return [ann]; },
  addCallout: async (doc, p) => { const ann = { id: `pc${++seq}`, type: 'photoCallout', page: p.page, x: p.x - 50, y: p.y - 40, width: 100, height: 80, arrowX: p.x, arrowY: p.y, capturePhotos: p.photos }; doc.annotations.push(ann); log.push(['callout', p.page, p.x, p.y, p.photos.length, !!p.anchorAt, ...(p.on ? [p.on] : [])]); return [ann]; },
  pageSize: async () => ({ width: 1000, height: 800 }),
  addOnto: async (doc, ann, photos) => { log.push(['onto', ann.id, photos.length]); return [ann]; },
  remove: async (doc, anns) => { const ids = new Set(anns.map((a) => a.id)); doc.annotations = doc.annotations.filter((a) => !ids.has(a.id)); log.push(['remove', anns.map((a) => a.type)]); },
  removePhotos: async (doc, ann, ids) => { log.push(['removePhotos', ann.id, ids.length]); },
  transaction: async (fn) => { log.push(['begin']); try { return await fn(); } finally { log.push(['end']); } },
  undo: async () => { undone++; },
  refresh: () => {},
  snackbar: async (opts) => { log.push(['snack', opts.text, opts.actions.map((a) => a.id)]); },
  openSheet: async () => {},
  name: async (ann) => ann.id,
});

const photo = () => makePhoto(new Uint8Array([0xff, 0xd8, 0xff]), { name: 'site.jpg', mimeType: 'image/jpeg', width: 400, height: 300 });

function openDoc(annotations = []) {
  state.documents = [{ id: 'd', filePath: '/plans/a.pdf', annotations, pdfDoc: {}, currentPage: 2 }];
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  tools.length = 0;
  log.length = 0;
  undone = 0;
  entries.length = 0;
  return state.documents[0];
}
const forget = () => { localStorage.removeItem('ocudraw.photoPlacement'); localStorage.removeItem('ocudraw.photoPlacementSelected'); pin.takeChosenPlacement(); };

test('the route: a markup selected or not, what is remembered, what the menu picked', () => {
  const rect = { id: 'r', type: 'rectangle' };
  const locked = { id: 'l', type: 'rectangle', locked: true };
  // [selection, menu pick, the place for this case] -> [kind, target]
  const table = [
    // A markup selected.
    [[rect], null, 'callout', 'callout', rect],
    [[rect], null, 'pin', 'pin', rect],
    [[rect], null, 'onto', 'onto', rect],
    [[rect], 'onto', 'callout', 'onto', rect],
    [[rect], 'onto', 'pin', 'onto', rect],
    [[rect], 'pin', 'onto', 'pin', rect],
    [[rect], 'pin', 'callout', 'pin', rect],
    [[rect], 'callout', 'onto', 'callout', rect],
    [[rect], 'callout', 'pin', 'callout', rect],
    // Nothing selected (two markups, or a locked one, count as nothing).
    [[], null, 'callout', 'callout', null],
    [[], null, 'pin', 'pin', null],
    [[], 'pin', 'callout', 'pin', null],
    [[], 'callout', 'pin', 'callout', null],
    [[], 'onto', 'pin', 'pin', null],
    [[], 'onto', 'callout', 'callout', null],
    [[], null, 'onto', 'callout', null],
    [[rect, { id: 's', type: 'circle' }], null, 'callout', 'callout', null],
    [[locked], null, 'callout', 'callout', null],
    [[locked], 'onto', 'pin', 'pin', null],
  ];
  for (const [selected, choice, last, kind, target] of table) {
    assert.deepEqual(pin.photoRoute(selected, choice, last), { kind, target }, JSON.stringify([selected.map((a) => a.id), choice, last]));
  }
  assert.equal(photoTarget([{ id: 'sr', type: 'scaleRegion' }]), null);
  assert.equal(isCaptureEditable(rect), true);
});

test('on a tablet a photo is shown on the sheet: a callout with or without a markup selected, until another place is picked', () => {
  forget();
  assert.equal(pin.lastPlacement(false, true), 'callout');
  assert.equal(pin.lastPlacement(true, true), 'callout');
  const rect = { id: 'r', type: 'rectangle' };
  assert.deepEqual(pin.photoRoute([rect], null, pin.lastPlacement(true, true)), { kind: 'callout', target: rect });
  assert.deepEqual(pin.photoRoute([], null, pin.lastPlacement(false, true)), { kind: 'callout', target: null });
});

test('a picked place is remembered apart for "a markup is selected" and "nothing is selected"', () => {
  forget();
  tablet = true;
  try {
    // "On the markup", picked once with a markup selected, stays for that case only.
    pin.choosePlacement('onto', true);
    assert.equal(pin.takeChosenPlacement(), 'onto');
    assert.equal(pin.takeChosenPlacement(), null, 'the menu pick is used once');
    assert.equal(pin.lastPlacement(true), 'onto');
    assert.equal(pin.lastPlacement(false), 'callout', 'nothing selected: still the callout');
    assert.equal(localStorage.getItem('ocudraw.photoPlacementSelected'), 'onto');
    assert.equal(localStorage.getItem('ocudraw.photoPlacement'), null);
    // A pin, picked with nothing selected, stays for that case only.
    pin.choosePlacement('pin', false);
    pin.takeChosenPlacement();
    assert.equal(pin.lastPlacement(false), 'pin');
    assert.equal(pin.lastPlacement(true), 'onto');
    assert.equal(localStorage.getItem('ocudraw.photoPlacement'), 'pin');
    // "On the markup" is no place for a photo with nothing selected.
    pin.rememberPlacement('onto', false);
    assert.equal(pin.lastPlacement(false), 'pin');
    pin.rememberPlacement('callout', true);
    assert.equal(pin.lastPlacement(true), 'callout');
    // A pin or callout remembered by an earlier version is the choice for "nothing selected".
    forget();
    localStorage.setItem('ocudraw.photoPlacement', 'pin');
    assert.equal(pin.lastPlacement(false), 'pin', 'a person who picked the pin keeps it');
    assert.equal(pin.lastPlacement(true), 'callout');
    localStorage.setItem('ocudraw.photoPlacement', 'picture');
    assert.equal(pin.lastPlacement(false), 'callout', 'the old picture choice is the callout');
    localStorage.setItem('ocudraw.photoPlacementSelected', 'somewhere');
    assert.equal(pin.lastPlacement(true), 'callout', 'an unknown value is no choice');
  } finally { tablet = false; forget(); }
});

test('the desktop is as it was: a selected markup gets the photo, otherwise a pin; its own menu attaches', async () => {
  forget();
  tablet = false;
  const rect = { id: 'r', type: 'rectangle' };
  assert.equal(pin.lastPlacement(true), 'onto');
  assert.equal(pin.lastPlacement(false), 'pin');
  assert.deepEqual(pin.photoRoute([rect], null, pin.lastPlacement(true)), { kind: 'onto', target: rect });
  assert.deepEqual(pin.photoRoute([], null, pin.lastPlacement(false)), { kind: 'pin', target: null });
  // The commands.
  openDoc([rect]);
  await pin.photoByRoute('files', [rect]);
  await pin.photoByRoute('files', []);
  await pin.photoByRoute('camera', [rect]);
  assert.deepEqual(entries, [
    ['attachOnto', 'r', { announce: true }],
    ['attachToPlace', { mode: 'pin', ontoId: null }],
    ['takeOnto', 'r', { announce: true }],
  ]);
  // The context menu's Attach Photo and Take Photo: straight onto the markup, as before.
  entries.length = 0;
  await pin.photoForMarkup(rect, 'files');
  await pin.photoForMarkup(rect, 'camera');
  assert.deepEqual(entries, [['attachOnto', 'r', null], ['takeOnto', 'r', null]]);
  // The menu: a pin or callout pick is used once and remembered as the
  // placement with nothing selected, whatever is selected; "onto" is not.
  pin.choosePlacement('callout', true);
  assert.deepEqual(pin.photoRoute([rect], pin.takeChosenPlacement(), pin.lastPlacement(true)), { kind: 'callout', target: rect }, 'the pick, with the markup kept for Change');
  assert.equal(pin.takeChosenPlacement(), null, 'once');
  assert.equal(pin.lastPlacement(false), 'callout');
  assert.equal(pin.lastPlacement(true), 'onto', 'a selected markup still gets the next photo');
  assert.equal(localStorage.getItem('ocudraw.photoPlacementSelected'), null);
  pin.choosePlacement('onto', true);
  assert.equal(pin.lastPlacement(false), 'callout', 'onto is not a default');
  localStorage.setItem('ocudraw.photoPlacement', 'picture');
  assert.equal(pin.lastPlacement(false), 'callout', 'the old picture choice is now the callout');
  pin.takeChosenPlacement();
  pin.rememberPlacement('pin');
  assert.equal(pin.lastPlacement(false), 'pin');
  forget();
});

test('on a tablet every entry point takes the same route and is announced', async () => {
  forget();
  tablet = true;
  try {
    const rect = { id: 'r', type: 'rectangle' };
    openDoc([rect]);
    // The tool strip's commands, the selection bar's Photo and the context menu, camera or files.
    await pin.photoByRoute('camera', [rect]);
    await pin.photoForMarkup(rect, 'camera');
    await pin.photoByRoute('files', [rect]);
    await pin.photoForMarkup(rect, 'files');
    await pin.photoByRoute('camera', []);
    await pin.photoByRoute('files', []);
    assert.deepEqual(entries, [
      ['takeToPlace', { mode: 'callout', ontoId: 'r' }],
      ['takeToPlace', { mode: 'callout', ontoId: 'r' }],
      ['attachToPlace', { mode: 'callout', ontoId: 'r' }],
      ['attachToPlace', { mode: 'callout', ontoId: 'r' }],
      ['takeToPlace', { mode: 'callout', ontoId: null }],
      ['attachToPlace', { mode: 'callout', ontoId: null }],
    ]);
    // "On the markup", picked once: from then on with a markup selected, announced.
    entries.length = 0;
    pin.rememberPlacement('onto', true);
    await pin.photoByRoute('camera', [rect]);
    await pin.photoForMarkup(rect, 'files');
    await pin.photoByRoute('camera', []);
    assert.deepEqual(entries, [
      ['takeOnto', 'r', { announce: true }],
      ['attachOnto', 'r', { announce: true }],
      ['takeToPlace', { mode: 'callout', ontoId: null }],
    ]);
    // The menu's pick wins once.
    entries.length = 0;
    pin.choosePlacement('pin', true);
    await pin.photoByRoute('camera', [rect]);
    assert.deepEqual(entries, [['takeToPlace', { mode: 'pin', ontoId: 'r' }]]);
    assert.equal(await pin.photoForMarkup(null, 'camera'), 0);
  } finally { tablet = false; forget(); }
});

test('what a callout about a markup points at: a point, a line, or its box; never another photo', () => {
  const box = { x: 100, y: 200, width: 80, height: 40 };
  assert.deepEqual(pin.calloutSubject({ type: 'rectangle' }, box), { bounds: box, line: null });
  assert.deepEqual(pin.calloutSubject({ type: 'comment' }, { x: 100, y: 200, width: 24, height: 24 }), { bounds: { x: 112, y: 212, width: 0, height: 0 }, line: null }, 'a note is a point');
  assert.deepEqual(pin.calloutSubject({ type: 'comment', issue: { kind: 'punch' } }, { x: 100, y: 200, width: 30, height: 30 }).bounds, { x: 115, y: 215, width: 0, height: 0 }, 'an issue pin too');
  assert.deepEqual(pin.calloutSubject({ type: 'circle' }, { x: 10, y: 10, width: 8, height: 12 }).bounds, { x: 14, y: 16, width: 0, height: 0 }, 'a very small markup too');
  assert.deepEqual(pin.calloutSubject({ type: 'arrow', startX: 10, startY: 20, endX: 110, endY: 220 }, { x: 10, y: 20, width: 100, height: 200 }).line, [{ x: 10, y: 20 }, { x: 110, y: 220 }]);
  assert.equal(pin.calloutSubject({ type: 'polyline', points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] }, { x: 0, y: 0, width: 50, height: 50 }).line.length, 3);
  assert.deepEqual(pin.calloutSubject({ type: 'rectangle' }, { x: 180, y: 240, width: -80, height: -40 }).bounds, box, 'a box drawn backwards');
  assert.equal(pin.calloutSubject({ type: 'photoCallout' }, box), null, 'a callout does not point at a callout');
  assert.equal(pin.calloutSubject({ type: 'comment', issue: { kind: 'observation', look: 'photo' } }, box), null, 'nor at a photo pin');
  assert.equal(pin.calloutSubject({ type: 'rectangle' }, null), null);
  assert.equal(pin.calloutSubject({ type: 'rectangle' }, { x: NaN, y: 0, width: 1, height: 1 }), null);
  assert.equal(pin.calloutSubject(null, box), null);
});

test('with a markup selected the callout is about that markup, and the photo is not also put on it', async () => {
  const rect = { id: 'r', type: 'rectangle', page: 3, x: 100, y: 200, width: 80, height: 40 };
  const doc = openDoc([rect]);
  assert.equal(await pin.startPhotoPlacement([photo()], doc, { mode: 'callout', ontoId: 'r' }), true);
  const steps = log.filter((l) => !['snack', 'justPlaced'].includes(l[0]));
  assert.deepEqual(steps, [['begin'], ['callout', 3, 140, 220, 1, false, { bounds: { x: 100, y: 200, width: 80, height: 40 }, line: null, page: 3 }], ['end']],
    'one callout on the sheet of the markup, about the markup; one undo step');
  assert.equal(log.some((l) => l[0] === 'onto'), false, 'not attached as well');
  assert.equal(rect.capturePhotos, undefined);
  assert.deepEqual(doc.annotations.map((a) => a.type), ['rectangle', 'photoCallout']);
  assert.deepEqual(log.find((l) => l[0] === 'snack'), ['snack', 'capture.snackAddedDrawing', ['move', 'change', 'undo']]);
  assert.deepEqual(pin.placementOptions(pin.lastPhotoPlacement()), ['onto', 'pin', 'callout'], 'Change still offers the markup');
  // It points where it belongs: a tap elsewhere on the sheet does not move it; Move still carries it.
  const callout = doc.annotations[1];
  doc.selectedAnnotations = [callout];
  assert.ok(jp.activeJustPlaced(doc), 'just placed: the ring and the snackbar');
  assert.equal(jp.tapMovesJustPlaced(doc), null);
  const tip = [callout.arrowX, callout.arrowY];
  assert.equal(await pin.moveJustPlacedTo(3, 600, 500), false);
  assert.deepEqual([callout.arrowX, callout.arrowY], tip);
  assert.equal(await pin.startMoveMode(), true);
  assert.deepEqual(pin.movingMarkups().map((a) => a.id), [callout.id]);
  await pin.cancelPhotoPlacement();
});

test('a selected photo callout or photo pin, or a markup that is gone: the callout stands in the middle of the view', async () => {
  const other = { id: 'pc', type: 'photoCallout', page: 2, x: 10, y: 10, width: 100, height: 80, arrowX: 0, arrowY: 120 };
  const doc = openDoc([other]);
  await pin.startPhotoPlacement([photo()], doc, { mode: 'callout', ontoId: 'pc' });
  assert.deepEqual(log.find((l) => l[0] === 'callout'), ['callout', 2, 300, 200, 1, false]);
  assert.deepEqual(pin.placementOptions(pin.lastPhotoPlacement()), ['onto', 'pin', 'callout'], 'it can still be added to that callout');
  log.length = 0;
  await pin.startPhotoPlacement([photo()], doc, { mode: 'callout', ontoId: 'gone' });
  assert.deepEqual(log.find((l) => l[0] === 'callout'), ['callout', 2, 300, 200, 1, false]);
  // A pin never points: the middle of the view, the markup kept for Change.
  log.length = 0;
  const rect = { id: 'r', type: 'rectangle', page: 2, x: 100, y: 200, width: 80, height: 40 };
  doc.annotations.push(rect);
  await pin.startPhotoPlacement([photo()], doc, { mode: 'pin', ontoId: 'r' });
  assert.deepEqual(log.find((l) => l[0] === 'pin'), ['pin', 2, 300, 200, 1]);
});

test('Change offers "on the markup" only when there was one', () => {
  assert.deepEqual(pin.placementOptions({ ontoId: null }), ['pin', 'callout']);
  assert.deepEqual(pin.placementOptions({ ontoId: 'r' }), ['onto', 'pin', 'callout']);
});

test('a callout is a quarter of the view wide, or the remembered share', () => {
  assert.equal(pin.calloutWidth(1200, 1.5), 200);
  assert.equal(pin.calloutWidth(0, 0), 200);
  assert.equal(pin.calloutWidth(1200, 1.5, 0.5), 400);
  assert.ok(pin.calloutWidth(100, 10) >= 40, 'never tiny');
});

test('a photo pin record is a numbered observation with the photo look', () => {
  const issue = pin.photoPinIssue([{ type: 'comment', issue: { kind: 'observation', number: 4 } }], 'Photo', new Date('2026-12-04T10:00:00Z'));
  assert.equal(issue.kind, 'observation');
  assert.equal(issue.number, 5);
  assert.equal(issue.title, 'Photo');
  assert.equal(issue.look, 'photo');
  assert.equal(normalizeIssue(issue).look, 'photo', 'the look survives a save');
  assert.equal(normalizeIssue({ ...issue, look: 'other' }).look, undefined);
  assert.equal(isPhotoPin({ type: 'comment', issue }), true);
});

test('the photo goes on the sheet at once, in the middle of the view, just placed, with Move, Change and Undo', async () => {
  const doc = openDoc();
  const p = photo();
  assert.equal(await pin.startPhotoPlacement([p], doc), true);
  assert.deepEqual(log.filter((l) => !['snack', 'justPlaced'].includes(l[0])), [['begin'], ['pin', 2, 300, 200, 1], ['end']]);
  assert.deepEqual(log.find((l) => l[0] === 'snack'), ['snack', 'capture.snackAddedDrawing', ['move', 'change', 'undo']]);
  assert.ok(log.some((l) => l[0] === 'justPlaced'));
  assert.equal(state.currentTool, 'select', 'no placing tool: Select stays');
  // Undo on the snackbar takes the placement back.
  assert.equal(await pin.undoPlacement(pin.lastPhotoPlacement()), true);
  assert.equal(undone, 1);
});

test('while just placed, a tap elsewhere moves it there; another selection ends that', async () => {
  const doc = openDoc();
  await pin.startPhotoPlacement([photo()], doc);
  const ann = doc.annotations[0];
  doc.selectedAnnotations = [ann];
  assert.ok(jp.activeJustPlaced(doc));
  assert.equal(await pin.moveJustPlacedTo(2, 500, 400), true);
  assert.deepEqual(log.at(-1), ['move', 2, 500, 400]);
  // The pin's tip is on the tap.
  assert.equal(ann.x + 30 / 2, 500);
  assert.equal(ann.y + 30 * 1.25, 400);
  // Once moved, a tap on the sheet no longer moves it (it only clears the
  // selection), while the snackbar's Move still works.
  assert.equal(jp.justPlacedMoved(), true);
  assert.equal(jp.tapMovesJustPlaced(doc), null);
  assert.equal(await pin.moveJustPlacedTo(2, 50, 40), false);
  assert.ok(jp.activeJustPlaced(doc), 'still just placed for Move, Change and Undo');
  doc.selectedAnnotations = [{ id: 'other' }];
  assert.equal(jp.activeJustPlaced(doc), null, 'the first other action ends it');
  assert.equal(await pin.moveJustPlacedTo(2, 10, 10), false);
});

test('Move: the next touch anywhere picks the photo up', async () => {
  const doc = openDoc();
  await pin.startPhotoPlacement([photo()], doc);
  assert.equal(await pin.startMoveMode(), true);
  assert.equal(state.currentTool, 'photoMove');
  assert.deepEqual(pin.movingMarkups().map((a) => a.id), [doc.annotations[0].id]);
  assert.equal(await pin.cancelPhotoPlacement(), true);
  assert.equal(state.currentTool, 'select');
});

test('Move puts a callout tip on the spot, the box keeps its offset inside the sheet; a pin its tip', () => {
  const c = pin.movePlaced({ type: 'photoCallout', x: 100, y: 100, width: 80, height: 60, arrowX: 60, arrowY: 200 }, 3, 160, 300);
  assert.deepEqual([c.page, c.arrowX, c.arrowY, c.x, c.y], [3, 160, 300, 200, 200]);
  const edge = pin.movePlaced({ type: 'photoCallout', x: 100, y: 100, width: 80, height: 60, arrowX: 60, arrowY: 200 }, 1, 980, 20, { width: 1000, height: 800 });
  assert.deepEqual([edge.arrowX, edge.arrowY, edge.x, edge.y], [980, 20, 920, 0], 'the box stays on the sheet');
  const img = pin.movePlaced({ type: 'image', width: 100, height: 60 }, 3, 200, 150);
  assert.deepEqual([img.page, img.x, img.y], [3, 150, 120]);
  const p = pin.movePlaced({ type: 'comment', width: 30, height: 37.5 }, 1, 50, 80);
  assert.deepEqual([p.x + 15, p.y + 37.5], [50, 80]);
});

test('Change converts in place: pin to callout to the markup, each one step', async () => {
  const doc = openDoc([{ id: 'r', type: 'rectangle', page: 2 }]);
  await pin.startPhotoPlacement([photo()], doc, { mode: 'pin', ontoId: 'r' });
  const placed = pin.lastPhotoPlacement();
  log.length = 0;
  const asCallout = await pin.changePlacement(placed, 'callout');
  assert.equal(asCallout.mode, 'callout');
  const steps = (l) => l.filter((x) => !['snack', 'justPlaced'].includes(x[0]));
  assert.deepEqual(steps(log), [['begin'], ['remove', ['comment']], ['callout', 2, 300, 200, 1, true], ['end']],
    'the arrow tip goes where the pin pointed');
  assert.equal(pin.lastPlacement(), 'callout', 'the change is remembered');
  // The tip was dragged: the pin comes back where the tip is now.
  doc.annotations.find((a) => a.type === 'photoCallout').arrowX = 420;
  log.length = 0;
  const asPin = await pin.changePlacement(asCallout, 'pin');
  assert.deepEqual(steps(log), [['begin'], ['remove', ['photoCallout']], ['pin', 2, 420, 200, 1], ['end']]);
  log.length = 0;
  const onto = await pin.changePlacement(asPin, 'onto');
  assert.equal(onto.mode, 'onto');
  assert.deepEqual(steps(log), [['begin'], ['remove', ['comment']], ['onto', 'r', 1], ['end']]);
  log.length = 0;
  const back = await pin.changePlacement(onto, 'pin');
  assert.deepEqual(steps(log), [['begin'], ['removePhotos', 'r', 1], ['pin', 2, 420, 200, 1], ['end']]);
  assert.equal(await pin.changePlacement(back, 'pin'), null, 'no change to the same place');
  assert.equal(await pin.changePlacement({ ...back, ontoId: null }, 'onto'), null, 'no markup to put it on');
  pin.rememberPlacement('pin');
});

test('Change from the callout to "on the markup" and back: one step each, the callout about the markup again, the pick remembered for a selection', async () => {
  forget();
  tablet = true;
  try {
    const rect = { id: 'r', type: 'rectangle', page: 2, x: 100, y: 200, width: 80, height: 40 };
    const doc = openDoc([rect]);
    await pin.startPhotoPlacement([photo()], doc, { mode: 'callout', ontoId: 'r' });
    const placed = pin.lastPhotoPlacement();
    const steps = (l) => l.filter((x) => !['snack', 'justPlaced'].includes(x[0]));
    log.length = 0;
    const onto = await pin.changePlacement(placed, 'onto');
    assert.equal(onto.mode, 'onto');
    assert.deepEqual(steps(log), [['begin'], ['remove', ['photoCallout']], ['onto', 'r', 1], ['end']], 'the callout goes, the markup carries the photo: one step');
    assert.deepEqual(doc.annotations.map((a) => a.type), ['rectangle']);
    assert.deepEqual(log.find((l) => l[0] === 'snack'), ['snack', 'capture.snackAddedTo', ['change', 'undo']]);
    assert.equal(pin.lastPlacement(true), 'onto', 'remembered for "a markup is selected"');
    assert.equal(pin.lastPlacement(false), 'callout', 'not for "nothing selected"');
    // The snackbar's Undo takes the change back as one undo.
    assert.equal(await pin.undoPlacement(onto), true);
    assert.equal(undone, 1);
    // Changed back by hand: the photo comes off the markup, the callout points at it again.
    log.length = 0;
    const again = await pin.changePlacement(onto, 'callout');
    assert.equal(again.mode, 'callout');
    assert.deepEqual(steps(log), [['begin'], ['removePhotos', 'r', 1], ['callout', 2, 140, 220, 1, false, { bounds: { x: 100, y: 200, width: 80, height: 40 }, line: null, page: 2 }], ['end']]);
    assert.equal(pin.lastPlacement(true), 'callout');
    // With nothing selected the pick is remembered for that case.
    const lone = openDoc();
    await pin.startPhotoPlacement([photo()], lone, { mode: 'callout' });
    await pin.changePlacement(pin.lastPhotoPlacement(), 'pin');
    assert.equal(pin.lastPlacement(false), 'pin');
    assert.equal(pin.lastPlacement(true), 'callout');
  } finally { tablet = false; forget(); }
});

test('nothing to place, or no open drawing: nothing is placed', async () => {
  const doc = openDoc();
  assert.equal(await pin.startPhotoPlacement([], doc), false);
  assert.equal(await pin.startPhotoPlacement([photo()], { annotations: [] }), false);
  assert.equal(log.length, 0);
});

test('the pin look: badge text, 48 px hit area, clusters, appearance', () => {
  assert.equal(draw.photoBadgeText(1), '');
  assert.equal(draw.photoBadgeText(3), '3');
  assert.equal(draw.photoBadgeText(12), '9+');
  const ann = { id: 'a', x: 100, y: 100, width: 30, height: 37.5 };
  // At 0.5 CSS px per unit the bubble shows 32 px wide and takes taps over 48 px.
  const shown = draw.photoPinDisplayBox(ann, 0.5);
  assert.equal(shown.width * 0.5, 32);
  assert.equal(shown.y + shown.height, 137.5, 'it grows about its tip');
  const hit = draw.photoPinHitBox(ann, 0.5);
  assert.ok(hit.width * 0.5 >= 48 && hit.height * 0.5 >= 48);
  const near = { id: 'b', x: 110, y: 100, width: 30, height: 37.5 };
  const far = { id: 'c', x: 900, y: 900, width: 30, height: 37.5 };
  const zoomedOut = draw.clusterPhotoPins([ann, near, far], 0.5);
  assert.equal(zoomedOut.get('a').members.length, 2);
  assert.equal(zoomedOut.get('b').leader, ann);
  assert.equal(zoomedOut.has('c'), false);
  assert.equal(draw.clusterPhotoPins([ann, near, far], 8).size, 0, 'apart when zoomed in');
  const ap = draw.photoPinAppearance(30, 3);
  assert.equal(ap.width, 30);
  assert.equal(ap.height, 37.5);
  assert.match(ap.content, /^q\n/);
  assert.match(ap.content, /\(3\) Tj/);
  assert.doesNotMatch(draw.photoPinAppearance(30, 1).content, /Tj/, 'no badge for one photo');
});

test('placing taps: a press that stayed within the slop (wider for a finger); swipes step the viewer', () => {
  assert.equal(isPlacingTap({ x: 10, y: 10 }, { x: 14, y: 13 }), true);
  assert.equal(isPlacingTap({ x: 10, y: 10 }, { x: 25, y: 19 }), false, 'a pen moving 17 px drags');
  assert.equal(isPlacingTap({ x: 10, y: 10 }, { x: 25, y: 19 }, TOUCH_PLACE_SLOP_PX), true, 'a finger or pen rolling 17 px still taps');
  assert.equal(isPlacingTap({ x: 10, y: 10 }, { x: 30, y: 10 }, TOUCH_PLACE_SLOP_PX), true, 'a 20 px roll too');
  assert.equal(isPlacingTap({ x: 10, y: 10 }, { x: 40, y: 10 }), false, 'a drag pans');
  assert.equal(isPlacingTap(null, { x: 1, y: 1 }), false);
  assert.equal(swipeStep(-120, 10), 1);
  assert.equal(swipeStep(120, 10), -1);
  assert.equal(swipeStep(30, 0), 0);
  assert.equal(swipeStep(-100, 90), 0, 'mostly vertical');
});

test('captions are cleaned and bounded', () => {
  assert.equal(photoCaption({ caption: '  Riser A\u0000 north  ' }), 'Riser A north');
  assert.equal(photoCaption({}), '');
  assert.equal(photoCaption({ caption: 'x'.repeat(900) }).length, CAPTURE_CAPTION_MAX);
});

test('photo controls cannot undo a different edit or carry a pin to another tab', async () => {
  for (const change of ['tab', 'pdf', 'edit', 'lock']) {
    const doc = openDoc();
    await pin.startPhotoPlacement([photo()], doc, { mode: 'pin' });
    const placed = pin.lastPhotoPlacement();
    assert.ok(placed);
    if (change === 'tab') openDoc([{ id: 'other' }]);
    if (change === 'pdf') doc.pdfDoc = {};
    if (change === 'edit') doc.undoStack.push({ type: 'addAnnotation', annotation: { id: 'newer' } });
    if (change === 'lock') doc.annotations[0].locked = true;
    assert.equal(await pin.undoPlacement(placed), false, change);
    assert.equal(await pin.startMoveMode(placed), false, change);
    assert.equal(await pin.changePlacement(placed, 'callout'), null, change);
    assert.equal(await pin.moveJustPlacedTo(2, 200, 320), false, change);
    assert.equal(undone, 0);
    assert.equal(doc.annotations.length, 1);
  }
});

test('closing releases the placement before dispatching Move, Change or Undo', async () => {
  const deps = pin._forTests.deps;
  const original = { snackbar: deps.snackbar, snackbarGone: deps.snackbarGone, openSheet: deps.openSheet };
  let gone, actions, sheet;
  deps.snackbar = async (opts) => { actions = opts.actions; return 12; };
  deps.snackbarGone = async (fn) => { gone = fn; return () => { gone = null; }; };
  deps.openSheet = (placed) => { sheet = placed; };
  try {
    for (const action of ['move', 'change', 'undo', 'onto']) {
      const doc = openDoc([{ id: 'r', type: 'rectangle' }]);
      if (action === 'onto') await pin.announcePhotosOnto(doc, doc.annotations[0], [photo()]);
      else await pin.startPhotoPlacement([photo()], doc, { mode: 'pin' });
      const placed = pin.lastPhotoPlacement();
      assert.ok(placed);
      gone(11);
      assert.equal(pin.lastPhotoPlacement(), placed, 'only its own dismissal counts');
      gone(12);
      assert.equal(gone, null, 'listener released');
      assert.equal(pin.lastPhotoPlacement(), null, 'no retained document after dismissal');
      if (action !== 'onto') await actions.find((button) => button.id === action).run();
      if (action === 'move') {
        assert.equal(pin.movingMarkups()[0]?.id, placed.anns[0].id);
        openDoc([{ ...placed.anns[0] }]);
        assert.deepEqual(pin.movingMarkups(), [], 'same id in another drawing is not the target');
      }
      if (action === 'change') assert.equal(sheet, placed);
      if (action === 'undo') assert.equal(undone, 1);
    }
  } finally {
    Object.assign(deps, original);
  }
});

test('Change keeps the photo when the intended markup is missing or on a locked layer', async () => {
  for (const missing of [true, false]) {
    const doc = openDoc(missing ? [] : [{ id: 'r', type: 'rectangle', layer: 'closed' }]);
    doc.annotationLayers = [{ id: 'closed', locked: true }];
    await pin.startPhotoPlacement([photo()], doc, { mode: 'pin', ontoId: 'r' });
    const placed = pin.lastPhotoPlacement();
    assert.equal(await pin.changePlacement(placed, 'onto'), null);
    assert.equal(doc.annotations.at(-1).capturePhotos.length, 1);
    assert.equal(log.some(([event]) => event === 'remove'), false);
  }
});

test('Change leaves the source intact unless every photo fits on the destination', async () => {
  const deps = pin._forTests.deps;
  const original = deps.warnFull;
  let warnings = 0;
  deps.warnFull = () => { warnings++; };
  try {
    for (const free of [0, 1, 2]) {
      const existing = Array.from({ length: CAPTURE_MAX_PHOTOS - free }, photo);
      const doc = openDoc([{ id: 'r', type: 'rectangle', capturePhotos: existing }]);
      await pin.startPhotoPlacement([photo(), photo()], doc, { mode: 'pin', ontoId: 'r' });
      const changed = await pin.changePlacement(pin.lastPhotoPlacement(), 'onto');
      if (free === 2) {
        assert.equal(changed.mode, 'onto');
        assert.ok(log.some(([action]) => action === 'remove'));
      } else {
        assert.equal(changed, null);
        assert.equal(doc.annotations.length, 2);
        assert.equal(doc.annotations[1].capturePhotos.length, 2);
        assert.ok(!log.some(([action]) => action === 'remove'));
      }
    }
    assert.equal(warnings, 2);
  } finally {
    deps.warnFull = original;
  }
});
