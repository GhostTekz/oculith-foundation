// The native side refuses any settings change it does not recognise
// (review_change in src-tauri/src/ai_connections.rs). The texts this module
// plans are kept in ai-connections-plans.json, which its Rust test reviews
// too, so the two sides cannot drift apart. After a deliberate change:
// UPDATE_PLANS=1 node --test js/mcp/ai-connections-plans.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { CLIENTS, planConnect, planDisconnect } from './ai-connections.js';

const file = new URL('./ai-connections-plans.json', import.meta.url);
const ctx = { port: 9223, bridge: { node: '/usr/bin/node', script: '/app/mcp-stdio/server.mjs' } };
const scan = (text) => ({ path: '/settings', file: { exists: text !== null, text } });
const JSON_BASE = '{\n  // kept\n  "theme": "dark",\n}\n';
const TOML_BASE = 'approval_policy = "on-request" # kept\n';

function plans() {
  return CLIENTS.flatMap((client) => [null, client.format === 'toml' ? TOML_BASE : JSON_BASE].flatMap((base) => {
    const linked = planConnect(client.id, scan(base), ctx);
    const removed = planDisconnect(client.id, scan(linked.after));
    assert.ok(linked.ok && removed.ok);
    return [linked, removed].map((p) => ({ client: client.id, before: p.before, after: p.after }));
  }));
}

test('the planned settings texts are the ones the native review is tested with', () => {
  const now = `${JSON.stringify(plans(), null, 2)}\n`;
  if (process.env.UPDATE_PLANS) writeFileSync(file, now);
  assert.equal(now, readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
});
