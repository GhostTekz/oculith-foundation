// Logica van de stdio-brug, los van stdin/stdout zodat hij te testen is.
//
// Normaal stuurt de brug elk JSON-RPC-bericht ongewijzigd door naar de MCP-
// server in de draaiende app. Draait de app niet, dan antwoordt de brug zelf:
// initialize en tools/list uit de meegeleverde lijst (tools.json, de publieke
// lijst van de app), en een aanroep met een duidelijke instructie. Zo is de
// extensie in Claude Desktop niet leeg als Claude eerder start dan de app, en
// werkt ze zodra de app draait.
//
// Zonder app kent de brug alleen de ingebouwde gereedschappen: add-ons
// registreren de hunne pas in de draaiende app. Dat zegt de brug ook: in
// de instructies van initialize, in _meta van tools/list en bij een aanroep
// van een add-on-gereedschap. Komt de app daarna op, dan meldt de brug
// notifications/tools/list_changed, zodat de client de volledige lijst ophaalt.

export const NIET_BEREIKBAAR =
  'Oculith Draw is not reachable. Start Oculith Draw and turn the AI link on: ' +
  'Settings > AI link > "Allow AI assistants to operate this app" (it is off until you turn it on). ' +
  "The port there must match the port in this extension's settings (default 9223).";

export const ALLEEN_INGEBOUWD =
  'Oculith Draw is not running or its AI link is off, so only its built-in tools are listed. Tools from ' +
  'installed add-ons (names starting with addon_) are listed once the link answers: start Oculith Draw, ' +
  'turn on Settings > AI link > "Allow AI assistants to operate this app" and list the tools again.';

export const ADDON_NIET_BEREIKBAAR =
  'This tool comes from an add-on and is only available while Oculith Draw is running with its AI link on. ' +
  'Start Oculith Draw, turn on Settings > AI link > "Allow AI assistants to operate this app" ' +
  '(port 9223 unless changed) and list the tools again.';

export const TOKEN_GEWEIGERD =
  'Oculith Draw refused this connection: the AI link token is missing or not the one of the running app. ' +
  'The app writes a new token each time the AI link starts, in a file only your user account can read. ' +
  'Check that this bridge runs under the same user account as Oculith Draw and uses the port shown in ' +
  'Settings > AI link, then try again.';

/**
 * The file the running app writes its AI link token to (mcp_server.rs
 * `token_file` names the same file). Only the user who runs the app can read
 * it. OPS_MCP_TOKEN_FILE overrides the place.
 * @returns {string|null} null when no home folder is known
 */
export function tokenBestand(poort, { env = process.env, platform = process.platform } = {}) {
  if (env.OPS_MCP_TOKEN_FILE) return env.OPS_MCP_TOKEN_FILE;
  const win = platform === 'win32';
  const plak = (...delen) => delen.join(win ? '\\' : '/');
  let basis;
  if (win) basis = env.LOCALAPPDATA || null;
  else if (platform === 'darwin') basis = env.HOME ? plak(env.HOME, 'Library', 'Application Support') : null;
  else if (env.XDG_STATE_HOME && env.XDG_STATE_HOME.startsWith('/')) basis = env.XDG_STATE_HOME;
  else basis = env.HOME ? plak(env.HOME, '.local', 'state') : null;
  return basis ? plak(basis, 'oculith-draw', `ai-link-${poort}.token`) : null;
}

/**
 * Reads the token again for every request: the app makes a new one each time
 * the link starts. With `stat` (and `uid`, the user this bridge runs as) the
 * file must be this user's own and closed to group and others, as the app
 * writes it; a file someone else could have put there or can read is not
 * used. Windows has no such modes: there the check is left out.
 */
export function leesToken(bestand, lees, { stat = null, uid = null, platform = process.platform } = {}) {
  if (!bestand) return null;
  try {
    if (stat && platform !== 'win32') {
      const s = stat(bestand);
      if (!s.isFile() || (s.mode & 0o077) !== 0) return null;
      if (uid !== null && s.uid !== uid) return null;
    }
    const token = String(lees(bestand, 'utf8')).trim();
    return /^[0-9a-f]{32,128}$/i.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** Is this the computer itself? The token is sent nowhere else. */
export function isLokaleHost(host) {
  const h = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

export const TOKEN_NIET_LOKAAL =
  'This bridge is set to another computer (OPS_MCP_HOST). The AI link token is only sent to this computer ' +
  '(127.0.0.1 or localhost), so the request was not sent. Remove OPS_MCP_HOST or set it to 127.0.0.1.';

const isNotificatie = (m) => m && typeof m === 'object' && !Array.isArray(m) && !('id' in m);
const antwoord = (id, result) => JSON.stringify({ jsonrpc: '2.0', id, result });
const fout = (id, code, message) => JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
const LIJST_GEWIJZIGD = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });

/**
 * @param {{ endpoint: string, tools: object[], versie: string, fetchFn?: typeof fetch, token?: () => string|null }} opties
 *   `token` gives the app's AI link token for this request (null: none known)
 * @returns {(regel: string) => Promise<string|null>} verwerkt één regel, geeft
 *   de te schrijven antwoordregel of null (geen antwoord)
 */
export function maakBrug({ endpoint, tools, versie, fetchFn = fetch, token = () => null }) {
  const ingebouwd = new Set(tools.map((t) => t?.name));
  let lokaal = false;
  try { lokaal = isLokaleHost(new URL(endpoint).hostname); } catch { lokaal = false; }
  // De client kreeg de lijst zonder add-ons: meld een wijziging zodra de app antwoordt.
  let lijstZonderApp = false;
  async function stuurDoor(body) {
    const geheim = token();
    // The token never leaves this computer, whatever host the bridge was given.
    if (geheim && !lokaal) return { nietLokaal: true, tekst: '' };
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(geheim ? { authorization: `Bearer ${geheim}` } : {}) },
      body,
    });
    return { geweigerd: res.status === 401, tekst: await res.text() };
  }

  // The app answered, but not to this token: say what to check.
  function geweigerd(msg, tekst = TOKEN_GEWEIGERD) {
    const id = Array.isArray(msg) ? null : (msg.id ?? null);
    if (!Array.isArray(msg) && msg.method === 'tools/call') {
      return antwoord(id, { content: [{ type: 'text', text: tekst }], isError: true });
    }
    return fout(id, -32003, tekst);
  }

  function terugval(msg) {
    const id = msg.id ?? null;
    switch (msg.method) {
      case 'initialize':
        return antwoord(id, {
          protocolVersion: msg.params?.protocolVersion || '2025-03-26',
          serverInfo: { name: 'oculith-draw', version: versie },
          // De lijst verandert als de app opkomt (add-on-gereedschappen erbij).
          capabilities: { tools: { listChanged: true } },
          instructions: ALLEEN_INGEBOUWD,
        });
      case 'tools/list':
        lijstZonderApp = true;
        return antwoord(id, { tools, _meta: { notice: ALLEEN_INGEBOUWD } });
      case 'tools/call': {
        const naam = String(msg.params?.name ?? '');
        const tekst = !ingebouwd.has(naam) && naam.startsWith('addon_') ? ADDON_NIET_BEREIKBAAR : NIET_BEREIKBAAR;
        return antwoord(id, { content: [{ type: 'text', text: tekst }], isError: true });
      }
      default:
        return fout(id, -32001, NIET_BEREIKBAAR);
    }
  }

  return async function verwerk(regel) {
    const tekst = String(regel ?? '').trim();
    if (!tekst) return null;
    let msg;
    try {
      msg = JSON.parse(tekst);
    } catch {
      return null;
    }

    // Ping lokaal, zodat de verbinding ook zonder app blijft leven.
    if (!Array.isArray(msg) && msg.method === 'ping' && 'id' in msg) return antwoord(msg.id, {});

    let uit;
    try {
      const door = await stuurDoor(tekst);
      if (door.nietLokaal) return isNotificatie(msg) ? null : geweigerd(msg, TOKEN_NIET_LOKAAL);
      if (door.geweigerd) return isNotificatie(msg) ? null : geweigerd(msg);
      uit = door.tekst;
    } catch {
      if (isNotificatie(msg)) return null;
      return Array.isArray(msg) ? fout(null, -32001, NIET_BEREIKBAAR) : terugval(msg);
    }
    // De app draait weer: de client heeft de lijst zonder add-ons, laat hem opnieuw vragen.
    const melding = lijstZonderApp ? `${LIJST_GEWIJZIGD}\n` : '';
    lijstZonderApp = false;
    if (isNotificatie(msg)) return melding ? melding.trim() : null;
    const schoon = (uit || '').trim();
    if (schoon) return melding + schoon;
    return melding + fout(Array.isArray(msg) ? null : (msg.id ?? null), -32002, `Empty response from ${endpoint}`);
  };
}
