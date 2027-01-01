// The page runs only the app's own script files (tauri.conf.json csp): script
// written into the page, such as a handler in a drawing's text, never runs.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the policy allows no inline script and no eval', () => {
  const { csp } = JSON.parse(read('src-tauri/tauri.conf.json')).app.security;
  const scripts = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('script-src '));
  assert.ok(scripts);
  assert.doesNotMatch(scripts, /'unsafe-inline'|'unsafe-eval'|https?:|\*/);
});

test('the page reaches no address outside the app: network work is native', () => {
  const { csp } = JSON.parse(read('src-tauri/tauri.conf.json')).app.security;
  const rules = Object.fromEntries(csp.split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
  for (const [name, values] of Object.entries(rules)) {
    for (const value of values) {
      assert.match(value, /^('self'|'none'|'unsafe-inline'|'wasm-unsafe-eval'|blob:|data:|ipc:|http:\/\/(ipc|ocudoc)\.localhost)$/, name);
    }
  }
  assert.deepEqual([rules['default-src'], rules['object-src'], rules['base-uri'], rules['form-action']],
    [["'self'"], ["'none'"], ["'self'"], ["'none'"]]);
});

test('index.html holds no script of its own, only files that are there', () => {
  const html = read('index.html').replace(/<!--.*?-->/gs, '');
  const tags = [...html.matchAll(/<script\b([^>]*)>(.*?)<\/script>/gs)];
  assert.ok(tags.length >= 5);
  for (const [tag, attributes, body] of tags) {
    assert.equal(body.trim(), '', tag);
    const src = /src="([^"]+)"/.exec(attributes)?.[1];
    assert.ok(existsSync(new URL(`../../public/${src}`, import.meta.url)) || existsSync(new URL(`../../${src}`, import.meta.url)), src);
  }
  assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/i);
});
