// Where a photo goes (photo-pin.js): context decides (one changeable markup
// selected: onto it; otherwise the last placement, a pin by default), the
// menu can pick for the next photo, the photo goes on the sheet at once in
// the middle of the view, just placed, with Move, Change and Undo; a tap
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
const { photoTarget, isCaptureEditable, makePhoto, photoCaption, CAPTURE_CAPTION_MAX } = await import('./capture.js');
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
Object.assign(pin._forTests.deps, {
  setTool: async (name) => { tools.push(name); state.currentTool = name; },
  title: () => 'Photo',
  centre: async (doc) => ({ page: doc.currentPage || 1, x: 300, y: 200 }),
  justPlaced: async (doc, ids) => { log.push(['justPlaced', ids.length]); jp.startJustPlaced(doc, ids, 'Drag to move'); },
  coach: async () => {},
  move: async (doc, anns, page, x, y) => { for (const a of anns) pin.movePlaced(a, page, x, y); log.push(['move', page, x, y]); },
  snackbarGone: async () => () => {},
  addPin: async (doc, p) => { const ann = { id: `pin${++seq}`, type: 'comment', page: p.page, x: p.x, y: p.y, issue: p.issue, capturePhotos: p.photos }; doc.annotations.push(ann); log.push(['pin', p.page, p.x, p.y, p.photos.length]); return [ann]; },
  addCallout: async (doc, p) => { const ann = { id: `pc${++seq}`, type: 'photoCallout', page: p.page, x: p.x - 50, y: p.y - 40, width: 100, height: 80, arrowX: p.x, arrowY: p.y, capturePhotos: p.photos }; doc.annotations.push(ann); log.push(['callout', p.page, p.x, p.y, p.photos.length, !!p.anchorAt]); return [ann]; },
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
  return state.documents[0];
}

test('context decides: one changeable markup gets the photo, otherwise the last placement', () => {
  const rect = { id: 'r', type: 'rectangle' };
  assert.deepEqual(pin.photoRoute([rect]), { kind: 'onto', target: rect });
  assert.deepEqual(pin.photoRoute([]), { kind: 'pin', target: null });
  assert.deepEqual(pin.photoRoute([], null, 'callout'), { kind: 'callout', target: null });
  assert.deepEqual(pin.photoRoute([rect, { id: 's', type: 'circle' }], null, 'callout'), { kind: 'callout', target: null });
  assert.deepEqual(pin.photoRoute([{ id: 'l', type: 'rectangle', locked: true }]), { kind: 'pin', target: null });
  // The menu picks for the next photo.
  assert.deepEqual(pin.photoRoute([rect], 'pin'), { kind: 'pin', target: rect }, 'a pin, with the markup kept for Change');
  assert.deepEqual(pin.photoRoute([], 'onto', 'pin'), { kind: 'pin', target: null }, 'onto without a markup falls back');
  assert.equal(photoTarget([{ id: 'sr', type: 'scaleRegion' }]), null);
  assert.equal(isCaptureEditable(rect), true);
});

test('the menu choice is used once and the pin/callout choice is remembered', () => {
  pin.choosePlacement('callout');
  assert.equal(pin.takeChosenPlacement(), 'callout');
  assert.equal(pin.takeChosenPlacement(), null, 'once');
  assert.equal(pin.lastPlacement(), 'callout');
  pin.choosePlacement('onto');
  assert.equal(pin.lastPlacement(), 'callout', 'onto is not a default');
  localStorage.setItem('ocudraw.photoPlacement', 'picture');
  assert.equal(pin.lastPlacement(), 'callout', 'the old picture choice is now the callout');
  pin.takeChosenPlacement();
  pin.rememberPlacement('pin');
  assert.equal(pin.lastPlacement(), 'pin');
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
