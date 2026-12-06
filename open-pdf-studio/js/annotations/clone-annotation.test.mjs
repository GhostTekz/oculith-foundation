// cloneAnnotation runs on every drag, resize and G-move frame. It shares an
// image data URL or stamp SVG instead of serialising it, and is otherwise
// the same deep JSON copy as before, key order included.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { createMutable } = await import('solid-js/store');
const { cloneAnnotation } = await import('./factory.js');

const jsonCopy = (a) => JSON.parse(JSON.stringify(a));
const bigImage = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}`;

function imageMarkup() {
  return {
    id: 'img-1', type: 'image', page: 2, x: 10, y: 20, width: 300, height: 200,
    imageData: bigImage, rotation: 0, missing: undefined, nan: NaN,
    points: [{ x: 1, y: 2 }], meta: { layer: 'A', tags: ['x'] }, stampSvg: '<svg/>',
  };
}

test('a markup with a large image clones like the JSON copy, sharing the image', () => {
  const a = imageMarkup();
  const c = cloneAnnotation(a);
  assert.equal(JSON.stringify(c), JSON.stringify(jsonCopy(a)), 'same content and key order');
  assert.deepEqual(Object.keys(c), Object.keys(jsonCopy(a)));
  assert.equal(c.imageData, a.imageData);
  assert.equal(Object.hasOwn(c, 'missing'), false, 'undefined values are dropped, as before');
  assert.equal(c.nan, null);

  c.points[0].x = 99;
  c.meta.tags.push('y');
  assert.equal(a.points[0].x, 1, 'nested data is still a deep copy');
  assert.deepEqual(a.meta.tags, ['x']);
});

test('small strings and markups without images take the plain JSON path', () => {
  const plain = { id: 'l', type: 'line', startX: 1, startY: 2, endX: 3, endY: 4, stampSvg: '<svg/>' };
  assert.deepEqual(cloneAnnotation(plain), jsonCopy(plain));
  assert.equal(cloneAnnotation(null), null);
});

test('a store proxy clones to plain data', () => {
  const store = createMutable({ list: [imageMarkup()] });
  const c = cloneAnnotation(store.list[0]);
  assert.equal(JSON.stringify(c), JSON.stringify(jsonCopy(store.list[0])));
  assert.equal(c.imageData, bigImage);
});

// What a clone costs is the text it serialises and parses, so that is what
// is counted here: a wall-clock comparison of the two paths failed whenever
// the machine was busy.
function jsonWork(run) {
  const { stringify, parse } = JSON;
  const work = { calls: 0, written: 0, read: 0 };
  JSON.stringify = function (...args) {
    const text = stringify.apply(this, args);
    work.calls++;
    if (typeof text === 'string') work.written += text.length;
    return text;
  };
  JSON.parse = function (text, ...rest) {
    work.read += String(text).length;
    return parse.call(this, text, ...rest);
  };
  try { run(); } finally { JSON.stringify = stringify; JSON.parse = parse; }
  return work;
}

test('a frame of drag clones no longer pays for the image', () => {
  const a = imageMarkup();
  a.capturePhotos = [{ id: 'photo-1', dataUrl: bigImage }];
  const FRAMES = 20;
  // Everything of the markup but its image and its photos: all a clone may serialise.
  const { imageData, capturePhotos, ...rest } = a;
  const restLength = JSON.stringify(rest).length;
  assert.ok(restLength < 1024, `the markup without its image is ${restLength} characters`);

  let clone;
  const shared = jsonWork(() => { for (let i = 0; i < FRAMES; i++) clone = cloneAnnotation(a); });
  assert.equal(shared.calls, FRAMES, 'one serialisation per clone');
  assert.equal(shared.written, FRAMES * restLength, 'the image and the photos are never serialised');
  assert.equal(shared.read, FRAMES * restLength, 'nor parsed back');
  assert.equal(clone.imageData, bigImage, 'the clone still holds the whole image');
  assert.equal(clone.capturePhotos[0], a.capturePhotos[0], 'a photo is the same object, not a copy');
  assert.notEqual(clone.capturePhotos, a.capturePhotos, 'in a list of the clone\'s own');

  // The plain copy this replaced serialises the image and the photo, and
  // parses them back, for every frame.
  const copied = jsonWork(() => { for (let i = 0; i < FRAMES; i++) jsonCopy(a); });
  assert.ok(copied.written >= FRAMES * 2 * bigImage.length, `the plain copy writes ${copied.written} characters`);
  assert.ok(copied.read >= FRAMES * 2 * bigImage.length);
  // The old check was "five times cheaper"; counted, it is thousands of times.
  assert.ok(shared.written * 1000 < copied.written,
    `shared ${shared.written} characters vs copied ${copied.written}`);
});
