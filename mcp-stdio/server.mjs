#!/usr/bin/env node
/**
 * Oculith Draw — MCP stdio bridge
 * ==================================
 *
 * Claude Desktop and Claude Code speak MCP over **stdio**. Oculith Draw
 * ships a full MCP server *inside* the running app that speaks **HTTP
 * JSON-RPC** on `127.0.0.1:<port>/mcp` (default port 9223).
 *
 * This file is the missing link: a thin, zero-dependency proxy that reads
 * newline-delimited JSON-RPC from stdin, forwards each message verbatim to
 * the app's HTTP endpoint, and writes the response back to stdout. No tool
 * logic is reimplemented here — `tools/list` and `tools/call` are answered by
 * the live app.
 *
 *   Claude Desktop/Code  ──stdio──►  this proxy  ──HTTP──►  Oculith Draw
 *                        ◄─stdio──               ◄──HTTP──  (Rust mcp_server)
 *
 * When the app is not running, the bridge answers `initialize` and
 * `tools/list` itself (from tools.json next to this file: the built-in tools
 * only, add-on tools come with the running app), says so to the client, and
 * returns an actionable message for tool calls — see brug.mjs.
 *
 * The server is off until the user turns it on in the app: Settings > AI link.
 * Each time it starts the app writes a new token to a file only the same
 * user can read; this bridge reads it for every request and sends it along
 * (see brug.mjs tokenBestand). No configuration is needed for that.
 * Developers can also start it with `OPS_ENABLE_MCP=1 <app> --mcp-server`
 * (all tools, including test tools) or `npm run tauri -- dev -- -- --mcp-server`.
 *
 * Config (env):
 *   OPS_MCP_PORT / MCP_PORT   target port (default 9223)
 *   OPS_MCP_HOST              target host (default 127.0.0.1); the token is only sent to this computer
 *   OPS_MCP_TOKEN_FILE        the app's token file, when it is not in the default place
 *
 * Run `node server.mjs --probe` to check the app is reachable.
 */

import readline from 'node:readline';
import { readFileSync, statSync } from 'node:fs';
import { isLokaleHost, leesToken, maakBrug, tokenBestand } from './brug.mjs';

const PORT = process.env.OPS_MCP_PORT || process.env.MCP_PORT || '9223';
const HOST = process.env.OPS_MCP_HOST || '127.0.0.1';
const ENDPOINT = `http://${HOST}:${PORT}/mcp`;

function leesJson(naam, standaard) {
  try {
    return JSON.parse(readFileSync(new URL(`./${naam}`, import.meta.url), 'utf8'));
  } catch {
    return standaard;
  }
}

const TOKEN_BESTAND = tokenBestand(PORT);
const UID = typeof process.getuid === 'function' ? process.getuid() : null;
const token = () => leesToken(TOKEN_BESTAND, readFileSync, { stat: statSync, uid: UID });

const TOOLS = leesJson('tools.json', []);
const VERSIE = leesJson('package.json', {}).version || '0.0.0';

// ── --probe: one-shot reachability check (writes to stderr, never stdout) ──
if (process.argv.includes('--probe')) {
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      // As in brug.mjs: the token is sent to this computer only.
      headers: { 'content-type': 'application/json', ...(token() && isLokaleHost(HOST) ? { authorization: `Bearer ${token()}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    if (res.status === 401) {
      console.error(`[oculith-draw mcp bridge] FAIL — ${ENDPOINT} refused the token in ${TOKEN_BESTAND || '(no home folder)'}`);
      process.exit(1);
    }
    const n = JSON.parse(await res.text())?.result?.tools?.length ?? 0;
    console.error(`[oculith-draw mcp bridge] OK — ${n} tools available at ${ENDPOINT}`);
    process.exit(0);
  } catch (err) {
    console.error(`[oculith-draw mcp bridge] FAIL — ${ENDPOINT} not reachable: ${err?.message || err}`);
    process.exit(1);
  }
}

const verwerk = maakBrug({ endpoint: ENDPOINT, tools: TOOLS, versie: VERSIE, token });

console.error(`[oculith-draw mcp bridge] ready — proxying stdio ⇄ ${ENDPOINT}`);

const rl = readline.createInterface({ input: process.stdin, terminal: false });

// Antwoorden die nog onderweg zijn: bij het sluiten van stdin eerst afmaken,
// anders valt het laatste antwoord weg en wacht de client op niets.
const bezig = new Set();
rl.on('line', (line) => {
  const werk = verwerk(line)
    .then((uit) => { if (uit) process.stdout.write(uit + '\n'); })
    .catch((err) => {
      console.error(`[oculith-draw mcp bridge] handler error: ${err?.stack || err}`);
    })
    .finally(() => bezig.delete(werk));
  bezig.add(werk);
});
rl.on('close', async () => {
  await Promise.allSettled([...bezig]);
  process.exit(0);
});
