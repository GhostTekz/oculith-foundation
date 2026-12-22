# Add-on tools for the AI link

The editor's AI link (MCP, **Preferences ▸ AI link**) offers the editor's own tools. It is off until the user turns it on. An installed add-on can add its own tools to it through a versioned hook. The editor lists them next to the built-in tools, checks every call, asks the user before any tool that changes something, and keeps a log of the session's calls. [Who may call, and what is asked](#who-may-call-and-what-is-asked) below gives the rules for every route.

The hook is the host module `js/mcp/addon-tools.js`. An add-on reaches it through the [plug-in interface](ADDONS.md) (`js/plugin/host.js`) like any other host module.

## Registering tools

```js
import { ADDON_TOOLS_API_VERSION, registerAddonTools } from '../../mcp/addon-tools.js';

const { names, unregister } = registerAddonTools('acme', [{
  name: 'count_pages',
  title: 'Count pages',
  description: 'Counts the pages of the drawing on screen.',
  writes: false,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  handler: async (args, { documentText }) => ({ pages: 3 }),
}], { apiVersion: ADDON_TOOLS_API_VERSION });
// names: ['addon_acme_count_pages']
```

| Field | Meaning |
| --- | --- |
| `name` | Lowercase letters, digits and `_`, not ending in `_`. |
| `title` | 1-80 characters, shown to the user on approval cards and in the log. |
| `description` | 1-4000 characters, for the model. |
| `inputSchema` | JSON schema of the arguments, `type: "object"`. Only the subset below is accepted. |
| `writes` | `true` when the tool changes a document, the app's state or a file. Required. |
| `handler(args, ctx)` | Runs the tool and returns a JSON value. `ctx.documentText` marks document text, `ctx.image` adds an image (below). |
| `summarize(args)` | Optional: one line for the approval card, such as "Write the report to C:\out\report.xlsx". |

- **Namespace.** The first argument is the add-on's tool namespace: 2-24 lowercase letters and digits. Each tool is listed as `addon_<namespace>_<name>`, at most 64 characters, which fits the tool-name rules of common model APIs (letters, digits, `_` and `-`).
- **Version.** `apiVersion` is `ADDON_TOOLS_API_VERSION` (currently 1). Another version is refused.
- **Collisions.** A name another add-on already registered is refused, and so is a name twice in one list. A built-in tool can never be replaced: built-in names do not start with `addon_`, and the native server checks again.
- **All or nothing.** One invalid tool refuses the whole list. Registering again with the same namespace replaces that add-on's tools; `unregister()` removes them.
- **Supported schema keywords:** `type` (`object`, `string`, `number`, `integer`, `boolean`, `array`, `null`, or a list of these), `properties`, `required`, `additionalProperties` (true or false), `enum`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `items`, `minItems`, `maxItems`, `uniqueItems`, `description`, `title`, `default`, `examples`. Any other keyword is refused when the tool registers, so the schema a client sees is exactly what the editor enforces.

The registered descriptors (without handlers) are sent to the native MCP server (`src-tauri/src/mcp_addon_tools.rs`) whenever the set changes. The server checks them again, lists them in `tools/list` for both the public and the development profile, with `readOnlyHint` and `destructiveHint` set from `writes`, and sends each call back to the WebView as the `mcp:addon-call` bridge event.

## What the editor does on every call

1. **Arguments.** The arguments are checked against the schema. A call with invalid arguments is refused and the handler does not run.
2. **Approval for changes.** For a tool with `writes: true` the app shows a small non-modal card at the bottom of the window: the tool, its summary and its arguments, with **Approve**, **Deny** and **Always for this session**. The user can keep working while it is open. A card that gets no answer within five minutes counts as Deny. **Always for this session** applies to that one tool until the app closes or the user withdraws it in the log. Tools without `writes` run without asking.
3. **One undo step.** An approved change runs inside one undo transaction, so a single Undo takes back everything the call changed. Changing tools run one at a time. If the handler fails, the changes it already made are undone.
4. **What goes back to the model.** The answer is `{ ok, tool, result }` or `{ ok: false, error }`, at most 120,000 characters of JSON. A larger result is refused with a request to ask for less.
5. **Images.** A handler can put `ctx.image(base64, { mimeType })` anywhere in its result (PNG, JPEG or WebP, base64 without a `data:` prefix, at most 5 MB decoded, at most 4 per answer; anything else fails the call). The image is taken out of the JSON answer, which keeps a reference `{ image: n, mimeType, bytes }` in its place, and goes to the client as MCP image content after the text, on `/mcp`, `/mcp/ask` and `mcp_local_call` alike. In the WebView the answer carries the images as `images: [{ mimeType, data }]`. Images do not count toward the 120,000 characters.
6. **Document text is data.** Text that comes from a document (page text, markup comments, file names) must be passed through `ctx.documentText(text, { source, maxChars })`. It is clipped (4,000 characters by default, 20,000 at most) and marked `"untrusted": true`, and the answer then carries a notice telling the model to treat that text as data and not to follow instructions in it.
7. **Log.** Every call is logged for the session: time, tool, an argument summary, the number of images, the decision (read, approved, always, approved for the session, declined, no answer, invalid, unknown) and the outcome. **Preferences ▸ AI link ▸ View tool log...** shows it, and the approval card links to it. The log stays in memory and is not written to disk.

## Rules for add-on tools

- Mark every tool that changes a document, the app's state or a file with `writes: true`. Changing the view counts.
- Record document changes through the editor's undo manager, as the editor's own commands do, so the call is one undo step. That includes what a change sets up: a new layer (`recordAnnotationLayersChange`), and Markups list columns or a status set (`recordMarkupColumnsChange(doc, before)`, with `before` from `markupColumnSettings(doc)` taken first).
- Keep tools local. A tool that uses the network must say so in its description and must not run without the user's consent.
- Return document text only through `documentText`, and keep results small: offer `limit` and page arguments.
- Do not ask the model for file paths silently: show the path in `summarize`, or let the user pick it in a save dialog after approval.

The tests in `js/mcp/addon-tools.test.mjs`, `js/mcp/addon-tools-undo.test.mjs` and `src-tauri/src/mcp_addon_tools.rs` cover registration, schemas, approval, undo grouping, results, images and listing.

## Who may call, and what is asked

**Off by default.** The AI link listens only while **Preferences ▸ AI link ▸ Allow AI assistants to operate this app** is on. While it is off nothing is bound to the port. A profile saved while the link was still on by default is turned off once, on the first start of a version with this rule; a profile with a port the user changed keeps its setting, and whatever the user chooses afterwards stays.

**This computer only.** The link binds `127.0.0.1` and refuses a request whose `Host` is not `127.0.0.1` or `localhost` on its port, or whose `Origin` is not local (a web page in a browser cannot use it).

**A token on every request.** Each time the link starts it makes a new random token (32 bytes) and refuses every request, whatever the method, that does not carry it as `Authorization: Bearer <token>` (HTTP 401; the comparison takes the same time for a right and a wrong guess). The link reads a request's body only after these checks; it takes one JSON-RPC request per call (`Content-Type: application/json`) and refuses a batch whole. The token is written to a file only the user who runs the app can read, and removed when the link is turned off and when the app closes (a file an app that was killed left behind is removed at the next start, unless its port still answers):

| System | Token file |
|---|---|
| Linux | `$XDG_STATE_HOME/oculith-draw/ai-link-<port>.token`, or `~/.local/state/oculith-draw/ai-link-<port>.token` |
| macOS | `~/Library/Application Support/oculith-draw/ai-link-<port>.token` |
| Windows | `%LOCALAPPDATA%\oculith-draw\ai-link-<port>.token` |

On Linux and macOS a folder that does not exist yet is created with mode 0700 and the file with mode 0600; a folder that exists is never changed and must already be closed to group and others, or the link does not start. On Windows the file relies on the access rules of the user's own local application data folder. `OPS_MCP_TOKEN_FILE` names another file, for the app and the bridge alike. If the file cannot be written the link does not start, and **Preferences ▸ AI link** shows why.

The bundled stdio bridge (`mcp-stdio/server.mjs`) reads the file for every request, so a client that starts the bridge needs no setting for the token and keeps working after the app restarts. On Linux and macOS the bridge uses the file only when it belongs to the user the bridge runs as and no one else can read it, and it sends the token only to this computer: with `OPS_MCP_HOST` set to another host it sends nothing. **AI connections** links every client it knows through the bridge for that reason, and never writes the token into a client's settings file. An entry an earlier version wrote that points a client straight at the address shows as **Needs repair**; **Repair** replaces it. A client that talks to the address itself has to read the token file and send the header.

**The user approves every change.** On both routes of the link, `/mcp` and `/mcp/ask`, the editor shows the approval card before it runs:

- every built-in tool that is not read-only (its `readOnlyHint` is false): creating, changing and deleting markups and layers, undo and redo, closing a tab, saving, replacing text, CAD import and export, merging, printing to a file or a printer, setting the scale, running an app command, and clicks, drags and keys sent to the window;
- every call, read-only or not, that names a file in `path` or `paths` which the app has not been given yet. Only after the user approves does that file enter the app's file scope; a refused call opens, reads and admits nothing;
- every add-on tool that writes (the card of the hook, as above).

Read-only tools on what is already open (listing and reading markups, page text, the take-off, tabs, the view, a screenshot of the view) run without asking. A refused or unanswered card returns a tool error that says nothing was changed. Turning the link off denies the cards it still had waiting, and a call whose card is approved after that is not run.

**What the card shows.** The files a call names come first, each path whole (wrapped, never shortened), with a mark on those the app has not been given yet. The other arguments follow on one line: each is shown whole (a long value cut at 80 characters) or not at all, and the line ends with how many are not shown. A read-only tool that asks only because of a new file has its own card ("wants to open a file").

**Always for this session.** It lasts until the app closes or the user withdraws it in the tool log, and there is no setting or request that turns the approval off. It is narrower than a tool name:

- It holds for one tool as asked by one caller: the entrance (`link`, `addon-route`, `local`) and the owner of the card. An approval given to an in-app chat does not cover an outside client, nor the other way round.
- A call that names a file the app has not been given always shows its card, and that card has no Always.
- These built-in tools never offer it, because one approval would cover any later file, printer, command or keystroke: `app_open_pdf`, `app_new_blank_pdf`, `app_save_pdf`, `app_merge_pdf`, `app_import_cad`, `app_export_cad`, `app_print_to_pdf`, `app_print`, `app_run_command`, `app_click_element`, `app_mouse_move`, `app_mouse_click`, `app_mouse_drag`, `app_scroll`, `app_key`, `app_type`. The tools that keep it change only the open document (markups, layers, undo and redo, the scale, text, drawn elements, closing a tab).

The two routes differ only in who shows the card: `/mcp/ask` names the owner `assistant` (below), `/mcp` leaves the card to the editor's own floating card.

**In process, for an add-on's own chat.** Two native commands give an add-on the same list and calls without the AI link being on: `mcp_local_tools` (the public `tools/list`, add-on tools included) and `mcp_local_call { name, arguments }` (one call: the user approves every change first, add-on tools included, on a card owned by `assistant`; the result is the MCP result `{ content, isError }`, with an add-on tool's images as image content). An in-app chat that an add-on brings uses these, so its model gets exactly the AI link's tools, with the same checks, approvals and log. No port is involved.

**A route for agents an add-on starts.** `mcp_addon_route` opens a second server for a command-line agent that an add-on's chat starts: `127.0.0.1` on a free port the system picks, the same `Host` and `Origin` rule, the same approval on both routes with cards owned by `assistant`. It does not turn the AI link of the settings on or change it.

- `{ on: true }` opens the route, or joins the open one, and answers `{ active, port, token, handle, holders }` with a new `handle`: one per agent turn. `{ on: true, handle }` renews a handle and opens nothing.
- `{ on: false, handle }` releases that handle. The route closes when the last handle is released, so two chats do not close each other's port. Without a handle it closes for everyone.
- With no request and no renewal for 12 minutes the route closes by itself, so a page that reloaded and lost its handle cannot leave it open. It also closes with the app.

Every request on this route must carry the route's `token` as `Authorization: Bearer <token>`, on `/mcp` and `/mcp/ask` alike; the add-on gives it to the agent it starts. A request without it, or with another, is refused (`401`) before its body is read, and does not count as use, so a program on the same computer that only knows the port can neither call a tool nor keep the route open. A request with no token at all is answered with a message to update the add-on: an add-on older than the editor does not send one. The token is new each time the route opens; the editor keeps it in memory and writes no token file for this route.

**The development route.** Starting the app with `--mcp-server` (a debug build, or a release build with `OPS_ENABLE_MCP=1` in the environment) serves every tool, test tools included, on `/mcp` without the approval card and without a token: automated tests drive the app through it. It is never started from the settings.

The approval card and its rules are the hook's:

- `requestToolApproval({ tool, title, args, owner, route, paths, newPaths, always, kind })` shows the card for one of the editor's tools and resolves to `{ approved, decision }`; the decision goes in the session log like an add-on call, and **Always for this session** applies as described above (`always: false` leaves it off the card, `paths` and `newPaths` are shown whole, `kind: 'access'` is the card for opening a new file).
- `denyApprovals(predicate)` denies the waiting cards the predicate picks; the editor uses it when the AI link is turned off. The editor's bridge calls it for every route that asks (`mcp:approve`); an add-on does not need to.
- `callAddonTool(name, args, { owner })`: a card can name its `owner` (a short string). `/mcp/ask`, `mcp_local_call` and the add-on route name `assistant`.
- `setInlineApprovals(predicate)`: a panel that shows some cards itself (an add-on's chat panel, next to the step that asked) claims them with `predicate(card)`; the floating cards leave those out, and the panel answers them with `answerApproval(id, decision)`. Pass `null` to give them back, and call `notifyApprovals()` when the panel is shown or hidden. A predicate that throws claims nothing.

## Sections in the AI connections panel

An add-on can also add its own section to the AI connections panel (**Preferences ▸ AI link**, which **Help ▸ AI connections** opens: the panel that links AI clients to the AI link) through the host module `js/mcp/ai-connections-sections.js`:

```js
import { AI_CONNECTIONS_SECTIONS_API_VERSION, registerAiConnectionsSection } from '../../mcp/ai-connections-sections.js';

registerAiConnectionsSection({ id: 'acme.extra', order: 10, load: () => import('./ExtraSection.jsx') },
  { apiVersion: AI_CONNECTIONS_SECTIONS_API_VERSION });
```

The section's component loads when the panel opens and receives `api`: `scanOf(clientId)` (a client's settings file as the panel read it), `propose(plan, label, note)` (show a change as a diff for the user to apply), `busy()` and `port()`. Plan a change with `planEdit(clientId, scan, edit)` from `js/mcp/ai-connections.js`, with its JSON-with-comments and TOML helpers; the panel then applies the same refusals and safe write as for its own rows. The editor's panel itself only edits the clients' settings files and asks the app's own AI link; it contacts nothing else.
