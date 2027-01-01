# unshackled-llm-bridge

A local-only browser extension and browser-free MCP/CLI bridge that moves an AI conversation — with
its files, skills, and context — between ChatGPT, Claude, Gemini, DeepSeek, local Ollama models,
coding agents (Antigravity, Codex CLI, Claude Code), or any chat site you add.

Extensions that move a chat between assistants already exist, and several are good. Nearly all of
them do the same one thing: take the transcript out of A and paste it into B, once, in one
direction. This one is built around what that shape cannot do.

| | A transfer extension | This |
|---|---|---|
| Direction | One way, once | **Round trip** — carry the answer back to the chat that asked |
| Repeat trips | Re-sends the whole history | **Relay** — only what the other side has not seen |
| Where the context lands | Pasted into the message box | **Attached as a file**, so the box stays yours |
| Which sites | A list the developer maintains | **Any site you add**, read by shape, local models included |
| Comparison | Answers side by side, if at all | **Where they part** — which is where one of them is wrong |
| Memory | The provider's, or none | **Yours** — counted from your own archive, across platforms |

A provider cannot build most of that row. "Import from another assistant" exists to move people
onto a platform, so it points one way by construction, and nobody will put a competitor's answer
beside their own and mark the place where theirs stands alone.

## What it does

| Feature | What you get |
|---|---|
| **Fork a conversation** | Hit Fork in any message's own action bar — beside copy and ⋯ on ChatGPT, Claude and Gemini, or on the floating handle elsewhere — and pick a target platform. The conversation is repackaged in the structure the target parses best and dropped into its composer. Long conversations are read whole, even where the site keeps only the part on screen. |
| **Documents as text** | PDF, Word, PowerPoint, Excel, OpenDocument, EPUB, HTML, RTF, notebooks and text files travel as an outline with landmarks (`§3 · p.4`, `slide 2`) plus the sections the conversation was about — fewer tokens, and readable by targets that cannot open the file. Upload them to the chat or drop them into the fork dialog; they are read on your machine. |
| **Compact context** *(optional)* | A non-English conversation's history goes in English and the reply is asked for in your language: 15–30% fewer tokens. Translated on your device by Chrome's built-in translator (with LaTeX protection and a token-budget regression guard). See [the measurements](docs/research/dil-token-verimliligi.md) and [handoff research](docs/research/context-handoff-and-landscape.md). |
| **File sandbox** | Files you upload are mirrored into local browser storage and replayed on the target platform automatically — no re-uploading the same 50-page PDF everywhere. |
| **Structural prompt translation** | Claude gets XML-style sectioning, ChatGPT and Gemini get markdown sections. Deterministic, free, no API key needed. |
| **Summarize on transfer** *(optional)* | Compresses long conversations into a dense context brief before transfer — locally on your device via Chrome's built-in Summarizer API (no API key needed), or with your own Anthropic API key (browser → API directly; no middleman). |
| **Parallel comparison** | Compose once, inject into several platforms, read the answers side by side. |
| **Portable persona** | A "who I am, how I want answers" profile you can attach to any transfer — platform-independent memory. |
| **Universal archive** | Opt-in local indexing of visited conversations, searchable across platforms. Import the official ChatGPT and Claude data exports, continue any archived chat elsewhere, export one to Markdown, JSON, HTML or PDF, or download everything as a ZIP that can be restored. |
| **Pick what travels** | The whole chat, everything up to a message, only what is new, or just the messages you tick. |
| **Round trip** | A conversation born from a fork remembers its origin and can carry an answer back into it. |
| **Relay** | After the first hand-off, each trip carries only the turns the other side has not seen. |
| **Drag it out** | Pick the conversation up and drop it on another tab, window, browser or app — it arrives as an ordinary file. |
| **Any site, including local models** | Add a host in the side panel, or Grok, Perplexity, Copilot and Mistral in one click; the generic adapter reads a chat page it has never seen by its shape. Verified against Ollama. |
| **Answer contrast** | A comparison states the common ground and marks what each answer alone claims — including polarity and numeric contradictions. |
| **Browser-free MCP server & CLI (`ulb`)** | Bidirectional Web ↔ Local Agent handoffs (send web chats to `~/.unshackled/` from the fork dialog, pull Antigravity/Codex capsules straight into ChatGPT/Claude/Gemini/DeepSeek Web from the side panel), bidirectional skill embedding/sync, and contradiction contrast over local MCP. See [docs/agent-bridge.md](docs/agent-bridge.md). |

## The promises

- **Local-only.** No backend, no account, no telemetry. Your conversations never leave the browser.
  The only network request the extension makes on its own is fetching its selector config from this
  repo — never conversation data.
- **You always press send.** Injection fills the composer; it never dispatches a message on its own.
- **Nothing is silently lost.** If automatic injection fails, the package is offered on your
  clipboard. If a Claude artifact can't be carried over, it is marked in the transcript rather than
  dropped.

## Releasing

```bash
npm run verify        # lint, typecheck, coverage, build — the gate CI applies
npm run e2e           # the built extension, driven through real forks in Chromium
npm run screenshots   # 1280×800 store images, produced by driving the build
npm run package       # release/unshackled-llm-bridge-<version>.zip, for the store
```

Listing copy, permission justifications and the data-disclosure answers are in
[docs/store-listing.md](docs/store-listing.md). The manual matrix to run before submitting is in
[docs/smoke-test.md](docs/smoke-test.md).

## Install (development)

```bash
npm install
npm run build
```

Then in Chrome: `chrome://extensions` → enable Developer mode → **Load unpacked** → select `dist/`.

## Architecture

Six layers with dependencies pointing strictly inward, **enforced by the linter** rather than
described and hoped for.

```
views ─┐
       ├─→ controllers ─→ adapters ─→ data ─→ shared ─→ domain
       └──────────────────────────────────────────────────↗
```

| Layer | Contains | May import |
|---|---|---|
| `domain/` | Entities and rules: conversation schema, platform registry, wrap templates, trimming policy, transfer contracts | **nothing** |
| `shared/` | Contracts every layer speaks: the messaging union, settings, i18n, adapter health | `domain` |
| `data/` | Infrastructure: IndexedDB store, remote selector config, Anthropic client | `domain`, `shared` |
| `adapters/` | The only code that touches platform DOM | `data`, `domain`, `shared` |
| `controllers/` | Orchestration: service worker, content-script entry, fork and attachment use-cases | anything below |
| `views/` | Side panel and in-page UI (shadow DOM, so platform styles can't leak either way) | `domain`, `shared` |

`eslint.config.js` encodes these as `no-restricted-imports` rules, so crossing a boundary fails
`npm run lint` and fails CI. It is not decoration — turning the rules on immediately caught a view
that was reaching into the data layer to resolve selectors.

Where a view needs behavior from a controller, the dependency is inverted: the fork dialog accepts
a `TransferPackageBuilder`, an interface defined in `domain`. The view and the controller both
depend on that contract and neither depends on the other — which is also why the fork logic is
unit-testable with no browser and no extension runtime.

Three more properties are enforced by the compiler and the linter, not by review:

- **Messages are typed end to end.** `MessageContract` pairs each request with its response.
  `sendToBackground()` returns the right type for the message it sends, and the service worker's
  handler map fails to compile if a message is missing a handler or a handler returns the wrong
  shape.
- **The browser sits behind ports.** Service-worker logic receives storage, tabs, the repository
  and the summarizer as dependencies, so it is unit-tested against fakes. Only three entry files
  call `chrome.*` for wiring, and they are the only code outside coverage apart from type
  declarations.
- **HTML is safe by construction.** Views build markup with an `html` tag that escapes every
  interpolation, and a lint rule forbids `innerHTML` everywhere except the one module that
  implements the tag.

The built extension is also tested as a whole: Playwright loads `dist/` into Chromium and drives
full forks against fixture copies of the three sites (`npm run e2e`).

**Adding a platform** is three edits: an adapter file, one case in `adapters/registry.ts`, and a
selector block in `config/selectors.json`. Nothing in `domain/`, `data/` or `views/` changes.

### Why these choices

The decisions that shaped this — and what would reverse them — are recorded in
[docs/adr](docs/adr/):

| # | Decision |
|---|---|
| [001](docs/adr/001-local-only.md) | No backend: everything stays in the browser |
| [002](docs/adr/002-selectors-as-remote-config.md) | DOM selectors are remote config, not code |
| [003](docs/adr/003-adapter-layer.md) | One adapter interface per platform; the core never sees DOM |
| [004](docs/adr/004-enforced-layer-boundaries.md) | Layer boundaries enforced by the linter |
| [005](docs/adr/005-file-replay-via-drop.md) | Files replay as synthetic drops, not input assignment |
| [006](docs/adr/006-user-presses-send.md) | The extension never sends a message |
| [007](docs/adr/007-typed-contract-and-ports.md) | A typed message contract, and the browser behind ports |
| [008](docs/adr/008-html-safe-by-construction.md) | HTML that is safe by construction |
| [009](docs/adr/009-e2e-against-routed-fixtures.md) | End-to-end tests against routed fixture pages |

Operational docs: the weekly [smoke test](docs/smoke-test.md), the
[store listing](docs/store-listing.md) with its permission justifications, and the
[Firefox port evaluation](docs/firefox-port.md).

### Selectors are config, not code

The platforms restyle their UIs constantly and their class names are build output. If selectors
were hard-coded, every UI change would mean a fix that waits out a 1–2 week store review — which is
exactly how extensions in this category die.

Instead, `config/selectors.json` is fetched from this repo at runtime with ETag caching and a
bundled fallback. A broken selector is fixed by pushing a config update; users pick it up within
hours without updating the extension. A stale remote config can never downgrade a newer bundled
one, and any fetch failure degrades silently to the bundled copy.

When a platform breaks, the side panel says which selectors failed and offers a **diagnostics
report** you can paste into an issue. It contains selector state and nothing else — no conversation
content, and it is never sent automatically.

## Permissions, and why each one exists

| Permission | Why |
|---|---|
| `storage` | The local file sandbox, archive, settings, and your persona. |
| `sidePanel` | The extension's UI surface. |
| `tabs` | Opening the target platform when you transfer a conversation. |
| `scripting` | Running on a site you add, and stopping when you remove it. |
| `nativeMessaging` *(optional)* | Talking to the local `ulb` helper. Asked for only when you connect the local vault. |
| Any other site *(optional)* | Asked for one site at a time, when you add it. |
| Host access to the four built-in platform domains | Reading the conversation and filling the composer. |

Nothing else is requested. Any new permission has to earn a row in this table.

## Development

```bash
npm run dev        # Vite dev server with HMR
npm test           # unit + DOM fixture tests
npm run coverage   # tests with coverage thresholds
npm run typecheck  # tsc --noEmit, strict
npm run lint       # eslint, including the architecture boundary rules
npm run verify     # everything CI runs, in one command
npm run -s probe   # DevTools snippet: checks the selectors on a live platform page
npm run e2e        # builds, loads the extension into Chromium, drives full forks
npm run build      # production build into dist/
```

Adapter tests run against saved DOM fixtures. **When a live selector breaks, update
`config/selectors.json` and the corresponding fixture together** — a passing test against a stale
fixture proves nothing about the live site.

## Status

Every phase of [todo.md](todo.md) is implemented: typecheck, lint and the full test suite pass
above the coverage thresholds, and the production build is clean.

**Live verification.** All three platforms have been checked against the live sites, and the
check found real drift on each — including ChatGPT reading zero messages and Claude dropping every
reply. Both are fixed and covered by fixtures that mirror the live markup. What remains unverified
is listed in `todo.md`: send buttons, Claude artifacts, and ChatGPT's model label on paid plans.

## License

MIT — see [LICENSE](LICENSE).
