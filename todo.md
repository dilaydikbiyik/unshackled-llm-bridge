# unshackled-llm-bridge — Project Plan

> Privacy-first, local-only browser extension that forks, syncs, and bridges AI conversations
> across ChatGPT, Claude, and Gemini through a unified adapter layer.
>
> **Working rule:** check items off in real time as they complete. Add newly discovered work
> under the right phase instead of doing it silently.

---

## Guiding principles (read before coding)

- **Local-only, always.** No backend, no telemetry, no conversation data ever leaves the browser.
  This is the core promise and the main marketing line — every feature decision must pass this filter.
- **The core never knows a platform.** Only adapters touch platform DOM. Core logic speaks
  exclusively in the normalized conversation format. Adding a platform = adding one adapter file.
- **Selectors are config, not code.** All DOM selectors live in a versioned remote config
  (with a bundled fallback), so a platform UI change is fixed by a config push, not a
  1–2 week store review cycle.
- **User-triggered actions only.** Never send messages or upload files in the background on our
  own initiative. Every injection is a direct response to a user click. (ToS gray-zone discipline.)
- **English code/comments/commits, Turkish-first UI copy** with i18n from day one (`tr`, `en`).

---

## Phase 0 — Scaffolding & foundations

### 0.1 Repo & tooling
- [x] Init project: Vite + CRXJS + TypeScript (strict mode), Manifest V3
- [x] ESLint (flat config) + Prettier
- [x] Vitest setup (unit tests for core; adapters get fixture-based DOM tests in phase 1)
- [x] npm, single package (pnpm not installed on this machine — revisit if it becomes a workspace)
- [x] GitHub Actions: lint + typecheck + test + build on push/PR
- [x] Name: **Unshackled LLM Bridge** — used in the manifest and in docs/store-listing.md
- [x] Designed fork-glyph icon set (16/32/48/128) replaced the placeholder in 0.3.0

### 0.2 Project structure (MVC + adapter service layer)
- [x] Create skeleton:
  ```
  src/
    domain/                  # pure entities + rules, imports nothing (split out of models/ in 0.3.0)
      conversation/          # normalized schema + (de)serializers + tests
      wrap/                  # structural wrapping templates + trimming policy
    data/                    # infrastructure: never imports adapters/controllers/views
      store/                 # Dexie/IndexedDB layer (conversations, attachments, fork lineage)
      config/                # selector config loader + bundled fallback
    views/                   # V — everything the user sees
      sidepanel/             # extension UI (Chrome Side Panel API)
      content/               # in-page UI (fork button, shadow DOM)
    controllers/             # C — orchestration, no DOM parsing, no rendering
      background/            # MV3 service worker (messaging hub, fork hand-off)
      content/               # content-script entry (wires adapter ⟷ background ⟷ views)
      fork.ts                # fork use-case
    adapters/                # platform service layer — the ONLY code touching platform DOM
      types.ts               # PlatformAdapter interface + capability flags
      base-adapter.ts        # shared selector plumbing + generic health check
      chatgpt/  claude/      # concrete adapters (gemini/ lands in phase 2)
      registry.ts            # platform detection → adapter factory
    shared/                  # messaging contracts, platform registry, utils
  config/
    selectors.json           # bundled selector fallback (source of truth for remote config)
  ```
- [x] Typed messaging layer between content scripts ⟷ service worker ⟷ side panel
      (single discriminated-union `RuntimeMessage` contract in `shared/messages.ts`)

### 0.3 Normalized conversation format (the contract everything depends on)
- [x] Design `BridgeConversation` JSON schema:
      `{ schemaVersion, id, sourcePlatform, model?, mode?, title?, createdAt, messages[], attachments[] }`
      with `ChatMessage = { role, content, index, attachmentRefs[] }`
- [x] Attachment refs point into the local store (blob IDs), never inline base64 in the schema
- [x] Version field + migration strategy from v1 (parser rejects newer versions loudly,
      migration hook marked for older ones)
- [x] Unit tests: round-trip serialize/deserialize, forward-compat with unknown fields

### 0.4 PlatformAdapter interface
- [x] Define and freeze the v1 interface:
      `readConversation()`, `injectText(text)`, `uploadFile(blob, name)`,
      `getModelMode()`, `openNewChat()`, `isReady()`, `observeMessages(cb)`, `healthCheck()`
- [x] Adapter capability flags (`capabilities.{readConversation,injectText,uploadFile,…}`)
      so the UI can degrade gracefully per platform instead of erroring

### Phase 0 status — DONE (2026-07-11)
Skeleton builds (`npm run build`), typecheck/lint clean, 5/5 unit tests green.
Bonus items pulled forward from phase 1 as working stubs: generic selector health
check + naive composer injection in `base-adapter.ts`, fork hand-off plumbing
(background session storage + pending-fork claim in content controller), first-pass
wrap templates, side panel health view. The phase 1 boxes for these stay unchecked —
they cover the platform-specific hardened versions.

---

## Phase 1 — MVP: core + ChatGPT/Claude adapters + Fork (shippable alone)

### 1.1 Selector config system
- [x] `selectors.json` schema: per-platform, per-feature selector sets with a `version` and
      `minExtensionVersion`
- [x] Loader: fetches remote config from this repo with ETag caching + 6h TTL, validates shape,
      falls back to the bundled copy on any failure — **config fetch only; never conversation data**.
      A stale remote config can never downgrade a newer bundled one.
- [x] Selector resolution helper with multiple fallback selectors per target
      (try in order, report which matched)
- [x] Health check: adapter self-test that reports which selectors are broken
      (surfaced in side panel as "ChatGPT support degraded" instead of silent failure)

### 1.2 ChatGPT adapter
- [x] `readConversation()`: parse message list from DOM → normalized format
      (roles, markdown/code blocks preserved, message order stable)
- [x] `injectText()`: contenteditable via execCommand insertText, textarea via native
      value setter (React-safe); never auto-sends
- [x] `openNewChat()`: click new-chat button, fall back to URL navigation
- [x] `observeMessages()`: debounced MutationObserver (generic impl in base adapter)
- [x] Fixture tests: DOM fixtures → expected normalized output (rule: a selector change
      updates config/selectors.json AND the fixture together)
- [x] Verified live, logged in (2026-09-10). Found the most serious drift of the three: turns
      moved from `<article>` to `<section>`, so the extension read **zero messages** and would
      have forked an empty conversation. Fixed, and the answer node moved from a hard-coded
      `.markdown` in code into config as `assistantContent`. Composer, new-chat and drop zone
      matched. Send button unverified (renders only after typing); model label absent on the
      free-plan layout and deliberately not matched via its translated aria-label

### 1.3 Claude adapter
- [x] Same surface as 1.2 for claude.ai
- [x] Artifacts: DECIDED — inline preview cells are replaced with an explicit
      `[artifact from Claude — not transferred]` marker (never dropped silently);
      live DOM is cloned, not mutated
- [x] Fixture tests
- [x] Verified live (2026-09-10). Found and fixed real drift: assistant turns moved from
      `div.font-claude-message` to `.font-claude-response`, and the extension was silently
      dropping every Claude reply. Composer, send, model, new-chat and drop zone all matched.
      Artifact markup still unverified (no artifact in the checked chat)

### 1.4 Fork engine
- [x] Per-message hover UI: a single floating "fork" button repositioned onto the hovered message
      (shadow DOM; nothing is injected into the platform's own DOM tree)
- [x] Fork flow: cut conversation at message N → normalized package → pick target platform →
      open target in new tab → adapter injects context package into composer
- [x] Context packaging: history wrapped as a clearly-delimited "previous conversation context"
      preamble; the continuation prompt area is left for the user
- [x] Handoff across tabs: pending package stored in `chrome.storage.session`, target content
      script claims it once the adapter reports `isReady()`
- [x] Length guard: token estimate; over threshold → "transfer full / trimmed / summarized".
      Trimming keeps the first message (frames the conversation) and the latest ones, elides the
      middle, and marks the elision in the output
- [x] Fork history: fork lineage recorded in the local store (which chat spawned which)

### 1.5 Structural wrapping (tier-1 "prompt translation" — rule-based, free, deterministic)
- [x] Per-target-platform wrap templates: Claude → XML-ish sectioning + role framing;
      ChatGPT/Gemini → markdown sections
- [x] Wrap is applied at fork/transfer time; user can preview + edit before it lands in composer
- [x] Unit tests: same normalized convo → each platform's expected wrapped output

### 1.6 Side panel UI (v1)
- [x] Side panel skeleton: adapter health status per platform
- [x] Fork target picker — lives in the in-page dialog rather than the side panel, so it sits next
      to the message being forked
- [x] Transfer preview screen (wrapped package shown, editable, "copy instead" escape hatch —
      clipboard fallback ALWAYS available when injection fails)
- [x] i18n scaffolding (`tr` + `en`), Turkish copy written for all surfaces
- [x] Onboarding: 3-step first-run explainer (what it does, privacy promise, how to fork)

### 1.7 Phase 1 hardening & release
- [x] Error boundary strategy: injection failure degrades to a clipboard toast; the package is
      never lost
- [x] Privacy page (PRIVACY.md) + README written privacy-first
- [x] Manual test matrix written as a repeatable checklist: docs/smoke-test.md
- [ ] **Run** that end-to-end matrix with the unpacked extension loaded — owner's step, since
      loading an unpacked extension cannot be automated from outside the browser
- [x] Store listing copy, permission justifications and data disclosures: docs/store-listing.md
- [ ] Submit to the Chrome Web Store — owner's step (developer account, screenshots)
- [x] Tagged v0.1.0

---

## Phase 2 — File sandbox + Gemini + resilience

### 2.1 Local file sandbox
- [x] Capture: file-input `change` + `drop` listeners persist `File` → Dexie as a Blob with
      metadata. Only `isTrusted` events are captured, so our own replays can never loop back in
- [x] Dedupe by SHA-256 content hash, scoped per conversation
- [x] Replay: `DataTransfer` + full `dragenter → dragover → drop` sequence on the target's drop
      zone (more resilient than driving hidden file inputs), paced so the platform UI keeps up
- [x] Attachment picker: files from the current conversation are auto-suggested in the fork dialog
- [x] Wire attachments end-to-end: fork with files = context injection + file replay
- [x] Size guard rail: 25 MB cap per file, to stay well inside the IndexedDB quota
- [x] `[image]` markers and replay: resolved by design. Images uploaded while the extension is
      installed are captured and pre-selected in the fork dialog, so the file travels; the marker
      covers images uploaded before install, which cannot be recovered from the page

### 2.2 Gemini adapter
- [x] Full adapter surface (read/inject/newChat/observe/upload)
- [x] Gemini uses the markdown wrap template (structured headers)
- [x] Fixture tests
- [x] Verified live (2026-09-10). Messages, composer and drop zone matched. Model picker and
      new-chat kept their `data-test-id` but changed element type, so tag-qualified selectors
      broke; both are now tag-agnostic. Send button unverified (only renders after typing)
- [x] Health check catches partial matches: two or more turns on one side and none on the other
      is reported as `messageContainer (no assistant turns)` — the shape that hid the Claude bug

### 2.3 Mode/model sync (honest version)
- [x] `getModelMode()` per platform — best-effort read of the model picker label
- [x] On fork: source model recorded in the context preamble ("model: GPT-5"). Models are never
      silently auto-switched on the target

### 2.4 Resilience & ops
- [x] Remote selector config live (repo-hosted JSON, ETag cached, documented in README/CONTRIBUTING)
- [x] Broken-selector reporting: local-only diagnostics report the user copies into a GitHub issue
      (no auto-telemetry — carries selector state and nothing else)
- [x] Weekly smoke test: docs/smoke-test.md plus `npm run probe`, a DevTools snippet with the
      config embedded that reports broken targets and half-matching message selectors. Live
      Playwright rejected: it would need stored credentials, contradicting ADR 001
- [x] Tagged v0.2.0

---

## Phase 3 — Smart layer (opt-in API key) + comparison + portable memory

### 3.1 Tier-2 smart translation/summarization (BYO API key)
- [x] Settings: user provides their own Anthropic API key; stored in `chrome.storage.local`,
      clearly explained, never synced
- [x] Summarize-on-fork: long conversation → Haiku (default, switchable to Opus) compresses the
      history into a dense context brief before transfer. Runs in the service worker, which is the
      only context holding the key
- [x] Labeled as "uses your API key, direct browser→API call, no middleman server"; summarization
      failure degrades to a full transfer rather than losing the fork
- [x] Token estimate shown in the fork dialog before transfer

### 3.2 Parallel comparison ("same prompt, N platforms")
- [x] Compose once in the side panel → inject into 2–3 platforms (tabs opened in the background,
      the user sends each one — still user-triggered per platform)
- [x] Response capture via `observeMessages()` → side-by-side compare view in the side panel
- [x] Comparison sessions saved locally (newest 20 kept)
- [x] Rate-limit friendliness: tab opens are staggered 800ms apart, never burst

### 3.3 Portable memory / persona
- [x] Persona editor: "who I am, how I want answers" profile (multiple profiles, one active)
- [x] Persona optionally included in fork packages, via a checkbox in the fork dialog

### 3.4 Universal archive & search
- [x] Passive archiving (opt-in, off by default): `observeMessages()` persists visited
      conversations locally
- [x] Search across platforms in the side panel ("did I discuss this in ChatGPT or Claude?")
- [x] Export: any archived conversation → Markdown / JSON
- [x] Fork lineage in the Markdown export: a `## Forks` section lists where and after which
      message a conversation was forked
- [x] Tagged v0.3.0 (and v0.3.1 for the live-check fixes)

---

## Cross-cutting / continuous

- [x] **Security review for 0.3.1** (repeat before each release). HTML sinks audited: every
      interpolation is escaped or a constant/boolean/UUID. A malformed remote selector no longer
      crashes the content script — invalid candidates are skipped — and the config is validated per
      leaf. Runtime messages are accepted only from this extension's own id. The attachment size cap
      is enforced where files are captured and again where they are stored
- [x] **Permissions minimalism:** only `storage`, `sidePanel`, `tabs` + explicit host permissions
      for the 3 platforms; each one justified in a README table
- [x] **Firefox port evaluated:** docs/firefox-port.md — ports cleanly below the shell; deferred
- [x] **Docs:** README (architecture, selector-config rationale, permissions table),
      CONTRIBUTING.md (selector-fix guide, adapter guide, ground rules), PRIVACY.md
- [x] **Store review buffer** holds, with one lesson: the ChatGPT fix needed a code change because
      the adapter had hard-coded `.markdown`. That was itself a breach of this rule, now repaired by
      moving it into config as `assistantContent`. Re-check at every review

---

## Phase 4 — Architecture hardening (0.4.0)

Done in response to a critical review of 0.3.1, which scored the architecture 7.5/10.

- [x] The built extension runs as a whole in CI: a Playwright suite loads `dist/` into Chromium and
      drives full forks against fixture copies of the sites (ADR 009)
- [x] Typed message contract: responses follow from message types, and handlers are exhaustive
      (ADR 007)
- [x] Service worker split into a handler map with injected ports, replacing the `switch`
- [x] `chrome.*` behind ports; coverage exclusions reduced to type-only files and wiring entry
      points, so the figure now describes the whole codebase
- [x] HTML safe by construction: an escaping `html` tag, and a lint rule against `innerHTML`
      (ADR 008)
- [x] Fixed on the way: handler failures posing as successful responses, and stacked side-panel
      listeners

---

## Deferred — decided, with the reason

Not forgotten: each of these was considered and postponed on purpose. The reason is the thing to
re-check before picking one up.

- **Wrap templates in remote config.** Templates are structure, not selectors; a change to them is
  not urgent the way a broken selector is, so the store-review argument of ADR 002 does not apply.
- **Per-platform upload limits.** The 25 MB capture cap is at or below every per-file upload limit
  known for the three platforms, so a per-platform table would change nothing today.
- **Model-equivalence map.** The transfer preamble already states the source model honestly; a map
  of "equivalent" models across vendors goes stale with every release.
- **Cost estimate in currency.** Needs a price table that goes stale; the token estimate shown
  before transfer is the durable half.
- **Style adaptation of the continuation prompt.** Rewriting the user's words for another
  platform's idioms risks changing their meaning; structural wrapping carries most of the value.
- **Auto-inserting the persona into every new chat.** Filling a composer the user did not ask to
  fill conflicts with ADR 006. The persona is attached per fork, by an explicit checkbox.
- **Archive search index.** A full scan is fine for hundreds of conversations; add an index when
  someone has thousands.

---

## Explicitly out of scope (decided, don't revisit without reason)

- ❌ Any hosted backend / account system / sync server — breaks the local-only promise
- ❌ Auto-sending messages without a user click per message
- ❌ Scraping/archiving conversations the user hasn't opted into
- ❌ Tier-3 server-side translation service
- ❌ CAPTCHA/bot-detection workarounds of any kind — if a platform blocks an action, we surface
  it to the user and fall back to clipboard

---

## Implementation status — complete (2026-09-11, v0.4.0)

Every phase is built, and every item above is done, deferred with a reason, or waiting on a step
only the owner can take. `npm run verify` passes: lint including enforced layer boundaries, strict
typecheck, the full test suite above the coverage thresholds, and a clean production build. All
three platforms have been checked live and their drift fixed.

Owner's steps remaining: run the end-to-end matrix in docs/smoke-test.md with the unpacked
extension, and submit the store listing. Still unverified on the live sites: Claude artifact markup
(none of the 60 most recent conversations contains one, and producing one means sending a message)
and ChatGPT's model label on a paid plan.

### Local model check (2026-10-08)

The generic reader was run against a chat UI served from this machine, with the real bundled
heuristics loaded into the page — not a fixture. It found the composer, read all four turns, got
the roles right, ignored the navigation bar, and fenced the Rust block correctly. Two real defects
came out of it: local hosts could not be added at all, and the markup's indentation was being
carried into the transcript. Both fixed.

- [x] Repeated against the real thing (2026-10-08): Ollama 0.40.1 serving llama3.2:1b, read through
      the third-party `ollama-ui` front end, with the bundled heuristics loaded into the live page.
      The reader picked `textarea#user-input` out of four text inputs — a system-prompt field, a
      host-address field and a username field were all on the page — read both exchanges, assigned
      the roles correctly and fenced the Rust block with its indentation intact. Health reported
      the site as fine. One more defect fell out of it: whitespace between block elements collapsed
      to a single space sitting alone on a line, on both sides of every code block.

### Where the platforms' own import cannot follow (2026-10-08)

Google shipped "Import memory to Gemini": paste a summary, or upload a 5 GB export, one way, into
Gemini, with the ingested data used for training. It maps the limits of what a provider can build,
and those limits are the project's ground.

- [x] **Round trip.** Carry an answer back into the conversation that asked for it. One-way by
      construction for a provider; natural for a neutral client that holds both addresses.
- [x] Provider-neutral by design: no site is privileged, and the user adds their own
- [x] Nothing leaves the browser — the opposite of an import that feeds a training pipeline
- [x] **Relay mode**: each leg carries only what the other side has missed
- [x] **Cross-provider memory**: a profile counted locally from every platform, owned and edited
      by the user
- [x] Parallel comparison surfaces common ground and what each answer alone claims

### Universal platform support — done (2026-10-07)

- [x] The core no longer knows three platforms: `PLATFORMS` became a registry, and `PlatformId`
      admits a `site:<host>` form
- [x] Generic adapter reading any chat UI with no selectors, by shape rather than by markup
- [x] Side-panel *Sites* section: add, remove, and see every site in one list
- [x] Per-site host permission, requested in the click and returned on removal
- [x] Content scripts registered at runtime for added sites, unregistered with them
- [ ] Teach-by-pointing fallback: when the heuristics misread a site, let the user click the
      composer and a message to derive selectors. Worth doing once real misreads are seen — the
      heuristics should be measured against sites in the wild first.

### Live check log

- **2026-09-10** — first live check. Drift on all three platforms; see the 0.3.1 changelog.
- **2026-09-11** — send buttons verified on all three platforms by typing one character into a new
  chat's composer and counting matches. Gemini's had drifted; fixed in config v6.
- **2026-10-05** — first real fork, by the owner. Two defects that only live use could surface:
  Gemini turns arrived twice because of a screen-reader duplicate inside the turn, and a fork from
  the opening message carried one message, since scope was always "up to here". The second was a
  design error, not a bug: the default was the rare case. Whole-conversation is now the default.
- **2026-10-05** — first real install of the unpacked extension, by the owner. The side panel came
  up, Gemini reported **ready**, and the two platforms without an open tab were reported as such
  rather than as broken. One cosmetic defect surfaced that no fixture could have caught: the
  onboarding steps were numbered twice.
- **2026-10-05** — full probe re-run on a real conversation on each platform: every required target
  resolves, both sides of the conversation match, no broken selector. One drift found and absorbed
  by the fallback chain: ChatGPT's CSS-module response root is gone and the answer now sits in
  `<hash>_content markdown prose …`, so `assistantContent` resolves through its third candidate,
  `.markdown`. No selector change was needed; the fixtures were updated to today's markup, because
  a test passing against stale markup proves nothing.

---

## Open questions (answer before the relevant phase)

- [x] Phase 1: Claude artifacts → skip-with-marker (decided in 1.3). ChatGPT canvas still
      open — revisit when its DOM is inspected live.
- [x] Phase 1: fork button placement — per-message hover, implemented as one floating button
      repositioned onto the hovered message (one element to keep alive, nothing added to the
      platform's DOM). Revisit only if hover proves unreliable on touch devices.
- [x] Phase 2: storage — IndexedDB with a 25 MB per-file cap. OPFS only becomes worth it if that
      cap is raised, and nobody has asked
- [x] Phase 3: comparison stays in the side panel, with answers truncated and scrollable. A
      full-tab view is worth building only if users find it cramped

---

## Session log — 2026-12-20

- **Research refreshed through December 2026:**
  - Updated `docs/research/dil-token-verimliligi.md` with verified 2025–2026 studies: Çolak
    (`arXiv:2606.03618`, Cross-Lingual Token Arbitrage), Bayram et al. (`arXiv:2502.07057`,
    Turkish tokenization / TR-MMLU), Cetvel (`arXiv:2508.16431`), TurkBench (`arXiv:2601.07020`),
    Lundin et al. (`arXiv:2509.05486`), Lee et al. (`arXiv:2606.15044`), Srivastava
    (`arXiv:2607.24276`), Ravisankar et al. (`arXiv:2504.09378`, DALI), Gupta et al.
    (`arXiv:2507.22923`, cross-lingual RAG mismatch), Zhang et al. (`arXiv:2512.02841`), Laban et
    al. (`arXiv:2505.06120`, multi-turn degradation), and Chroma Research (Context Rot).
  - Added `docs/research/context-handoff-and-landscape.md` covering handoff science, Chrome
    Built-in AI APIs (Chrome 138+), and late-2026 peer extensions.
- **Research-driven optimizations implemented:**
  - Zero-key on-device summarization via Chrome's built-in `Summarizer` API with `inputQuota`
    chunking, timeouts, and `destroy()` cleanup (`src/data/language/on-device.ts`,
    `src/views/content/fork-dialog.ts`, `src/controllers/content/index.ts`, `src/shared/i18n.ts`).
  - LaTeX math preservation (`compact.ts`), token-budget regression guard and cross-lingual
    document ranking (`fork.ts`), bounded translator concurrency and detector cleanup
    (`on-device.ts`), and Laban-informed summarizer prompt hygiene (`client.ts`).
  - Water-filling token budgets and fence-safe truncation (`limits.ts`), plus water-filling
    multi-document budgets, Turkish dotted-`İ` folding, section-number boundary matching,
    stop-word filtering, and recency weighting (`landmarks.ts`).
  - Stemmed, stop-word-filtered, polarity- and number-contradiction-aware answer contrast
    (`contrast.ts`).
  - Replaced `waitForTimeout(1000)` in `e2e/settings.spec.ts` with deterministic
    `chrome.scripting.getRegisteredContentScripts()` polling.
  - Updated `README.md`, `CHANGELOG.md` (`[Unreleased]`), `PRIVACY.md`, and `docs/store-listing.md`.
- **Verification:** `npm run verify` green (625/625 unit tests, 95.1% statements / 87.3% branches);
  Playwright E2E 27/27 passing.
- **Browser-free Agent Bridge (MCP Server + `ulb` CLI):**
  - Added pure domain modules (`src/domain/bridge/{agents,parsers,capsule,skills,mailbox}.ts`) and
    Node runtime (`src/bridge/{store,sessions,skills-fs,mcp-server,cli}.ts`) with enforced ESLint
    boundary rule (`bridge` never imports browser adapters/views).
  - Bundled standalone zero-dependency `dist-bridge/mcp.mjs` and `dist-bridge/ulb.mjs` via
    `scripts/build-bridge.mjs` (integrated into `npm run build`).
  - Added local session parsers for Claude Code, Codex CLI, and Antigravity; cross-agent skill
    discovery/sync (`SKILL.md` & commands); and local agent-to-agent mailbox channels.
  - Added setup guide `docs/agent-bridge.md`; verified 53/53 test files (644/644 tests, 94.1%
    statements / 81.6% branches) + live subprocess MCP stdio smoke test.

## Session log — 2026-12-21

- **1. Antigravity MCP activated:** Added idempotent config installers (`src/bridge/install.ts`,
  `ulb install-mcp --target antigravity|codex|claude-desktop|cursor`) and installed
  `unshackled-bridge` into `/Users/dilaydikbiyik/.gemini/config/mcp_config.json`; expanded
  Antigravity skill discovery/sync to official `~/.gemini/config/skills/`.
- **2. DeepSeek Web + Local Ollama/DeepSeek bridge:**
  - Added built-in `DeepSeekAdapter` (`src/adapters/deepseek/adapter.ts`, `config/selectors.json`
    v13, `manifest.config.ts`) with DeepSeek-R1 thinking-block stripping.
  - Added browser-free `src/bridge/local-llm.ts`, MCP tool `bridge_local_llm`, and CLI
    `ulb local models|ask` (defaulting strictly to `http://127.0.0.1:11434`).
- **3. Chrome Native Messaging bridge:**
  - Added `src/bridge/native-host.ts` (`dist-bridge/native-host.mjs`, UInt32LE binary framing),
    `ulb install-native-host --extension-id <id>`, `optional_permissions: ['nativeMessaging']`,
    `bridge/send-capsule` handler, and `#send-agent` fork-dialog button with clipboard fallback.
- **Verification:** `npm run verify` green (55/55 test files, 654/654 unit tests), live binary
  smoke tests for `mcp.mjs` and `native-host.mjs` passed, Playwright E2E passed.
- **Scope sharpened & missing half completed (2026-12-21):**
  - Pruned overlapping `local-llm.ts` (`ollama run` already exists) and `mailbox.ts` (`/swarm` and
    Concord already exist), keeping 7 razor-sharp MCP tools.
  - Completed the reverse **Local Agent → Web** half: added `capsule/get` to `native-host.ts`,
    `bridge/list-capsules` + `bridge/transfer` to `handlers.ts`, and the new Side Panel
    `src/views/sidepanel/sections/bridge.ts` section for 1-click Agent ↔ Agent and Agent → Web transfer.
- **Universal targets, browser-free start, security & code-quality hardening (2026-12-21):**
  - Unified target registry (`src/domain/bridge/agents.ts`) covering both Antigravity editions
    (`Antigravity` standalone App + `Antigravity IDE`), `Claude Desktop`, `ChatGPT Desktop`,
    `Codex`, `Claude Code`, `Cursor`, `Windsurf`, `Gemini CLI`, universal clipboard, arbitrary
    desktop apps (`app:<Name>`), and direct OS browser launches for web chatbots.
  - Added browser-free entrypoints (`ulb go <target>` and MCP `bridge_pack(fromSession="auto", launch=true)`)
    so transfers can start directly from any agent or terminal without opening Chrome first.
  - Fixed UTF-8 `pbcopy` MacRoman mojibake (`LANG`/`LC_ALL` in `launcher.ts` and `native-host.sh`).
  - Security audit & fixes: eliminated AppleScript string interpolation via `osascript` `argv`,
    single-quoted `native-host.sh` paths (`0o700`), enforced `0o700`/`0o600` vault file permissions,
    added `isSafeAppName` / `safeExternalUrl` / 50 MB session read cap / prototype-pollution guards.
  - Code-quality pass: extracted shared `src/bridge/handoff.ts` (removing 3-way duplication across
    `cli.ts`, `mcp-server.ts`, and `native-host.ts`) and removed redundant `bridge/pull-capsule`.

---

## Session log — 2027-01-02

Compared with ThreadPort, ContextBridge, MoveChat, AI Exporter, AI Chat Exporter, Chatport and PolyCode Chat Bridge
(store listings, self-reported). Gaps closed:

- [x] Import of ChatGPT and Claude data exports, archive ZIP and restore
- [x] HTML and PDF export, continue from the archive, delete, platform filter
- [x] Message picking in the fork dialog
- [x] One-click Grok, Perplexity, Copilot, Mistral
- [x] Fixed on the way: wrong Perplexity/Copilot hosts, relay point after a partial fork, overlapping package builds,
      search limited to 500 conversations, overflowing panel fields
- [x] Safari packaging verified on trial build 53204537705: macOS 13.0+, arm64 + x86_64, version 1.3.4

Left out on purpose: Notion sync (sends conversations to a server), auto-send, a prompt library (no evidence of demand
in the listings found), and teach-by-pointing (still waiting for a real misread).

## Session log — 2027-01-02 (1.4.1)

- Checked the published 1.4.0 packages: checksums, versions, Safari app settings and signature.
- Ran the built extension against live sites, signed out, sending nothing. Found and fixed lost line breaks on Perplexity
  and an unrecognised Gemini message box; 14 of 14 live transfers passed afterwards.
- Brought the store listing, permission notes and screenshots up to the 1.4.0 features.

---

## Market analysis and roadmap — 2027-01-02

What similar products do, where they fall short, and every step that follows for this project, in order.

**How far to trust it.** Store listings, vendor sites, the first page of store reviews, official policy pages, and this
repository's own code. Most market sources are vendors describing themselves, and they disagree on prices. Nobody's
revenue or active use was checked. Each step says what it rests on:
`[policy]` official rule · `[code]` checked here today · `[review]` a user wrote it · `[vendor]` a seller claims it ·
`[guess]` our inference, to be tested before much is built on it.

### 1. Who is out there

| Group | Examples (users, rating as listed) | Good at | Where they fall short |
|---|---|---|---|
| Chat transfer | ContextSwitchAI exporter (6K, 4.3) · Context Bridge (2K, 3.3) · Continue AI (1K, 5.0 from 4) · AI CHAT TRANSFER (761) · LLM Context Bridge (481, 3.7) · AI Context Bridge (34) · ThreadPort · AI Context Port · Migrate My AI Chat | One click, limit-reached button, token counter | One way, mostly text only; 3–15 free transfers a day or 5–10 a month; one sends the message by itself |
| Export and organise | Superpower for ChatGPT (100K, 4.6) · AI Exporter (4.9 from 2.1K) · AI Toolbox ("40K+") · ChatExport AI (45+ sites, 13 formats) · XWX | Word, PDF, Notion, folders, bulk actions | Paywalls; bulk export stalls; broken formulas; XWX makes Pro PDFs on its server; no way back into a chat |
| Memory | MemoryPlugin ($89–180 a year) · AI Context Flow · myNeutron · Supermemory · Membase (local, optional encrypted sync) | Automatic recall, many apps | Text mostly held on their servers; Mem0's OpenMemory extension was archived in March 2026 |
| Comparison | ChatHub (200K, 4.6) · Panelize (free, 12 panels) · ChatALL · TypingMind | Same prompt everywhere, synced follow-ups | Shows answers, does not say where they disagree; panels break with site layouts |
| Coding-agent hand-off | cli-continues · sessport · hop · agent-chorus | Many agents, sessions the target can resume natively | No browser side; new projects with 0–15 GitHub stars |
| The providers | Gemini import (ZIP up to 5 GB) · Claude memory import | Free, official | Into their product only; text only; Gemini's excludes work accounts, the EEA, UK and Switzerland, and may train on it unless switched off; ChatGPT has no import |

### 2. What it means for us

1. **Transfer alone is a small niche.** Where a user count is shown, transfer extensions have at most 6K; exporters, organisers and
   comparison tools have 40K–200K. Export and archive should bring people in; round trip and relay should keep them. `[guess]`
2. **Trust is the opening.** In January 2026 two AI sidebars with about 900K users were caught copying chats, one of them
   with a "Featured" badge. Badges, ratings and privacy texts all failed. "Check it yourself" is a claim few rivals can match.
3. **Depth beats more sites.** ChatGPT, Gemini, Claude and DeepSeek are about 96% of AI-chat web visits (Similarweb,
   November 2026, through a secondary source). They are our four built-in adapters; added sites come second.
4. **What is lost on the way is everyone's weak spot:** images, files, formulas, code placement, long chats.
5. **No rival seen combines** round trip, relay, file delivery, disagreement marking and a local agent bridge.

### 3. Roadmap

Work top to bottom. A step is finished only when its "Done when" is true. Every release also needs `npm run verify`, the
browser tests, and the live check in `docs/smoke-test.md`.

#### Stage A — 1.4.2: before any store upload

- [ ] **A1. Open in the user's language.** `[code]` Settings default to Turkish and nothing reads the browser's language, so an
      English speaker's first screen is Turkish; `default_locale` is `tr` too, so every other language falls back to it.
      Use Turkish for Turkish browsers and English for the rest; keep a saved choice; set `default_locale` to `en`.
      *Done when:* a test opens a fresh profile in `en`, `de` and `tr` and gets English, English, Turkish.
- [ ] **A2. Tell, then ask, inside the extension.** `[policy]` Chrome requires prominent disclosure and consent in the product's own
      interface, and disclosure even for data handled only locally (enforced since 2026-08-01). Our first-run card explains
      forking but says nothing about data. Add what is read, where it is kept and when it leaves, with a clear accept button.
      *Done when:* no page is read and no file captured before the user accepts, and a test proves it.
- [ ] **A3. Correct `PRIVACY.md`.** `[policy]` `[code]` It says "collect" means sending data off the device; Chrome's FAQ counts local handling
      too. It lacks the required Limited Use statement and never mentions DeepSeek. "Never leave your browser" must become
      "go only to the site you choose". *Done when:* PRIVACY, README, listing and store form say the same thing.
- [ ] **A4. Read the new ChatGPT export.** `[code]` Exports made since late 2026 have no `children` lists. We follow `parent` from
      `current_node`, so normal chats import, but a chat without `current_node` is skipped (reproduced today). Find the last
      message from `parent` links instead. *Done when:* fixtures of the old and the new shape both import fully.
- [ ] **A5. Stop losing things silently on import.** `[code]` Images ChatGPT generated and artifacts (documents or apps Claude builds)
      vanish without a marker, which breaks our own promise. *Done when:* each leaves at least a marker with its name.
- [ ] **A6. Review the wording for AI-safeguard rules.** `[policy]` Chrome now bans extensions that get around the safeguards or usage
      restrictions of AI services. Forking respects them, but "Unshackled", "break free" and "hit a usage limit" could be
      misread by a reviewer. Say "continue with another assistant you use". *Owner decides:* whether the name stays.
- [ ] **A7. Live check with real accounts (owner).** Fork both ways between ChatGPT and Claude, by file and as text; Gemini including its
      new layout; DeepSeek, Copilot, Mistral; import one real ChatGPT and one real Claude export.
      *Done when:* every line in `docs/smoke-test.md` has a date and a result.

#### Stage B — 1.5.0: reach the first users

- [ ] **B1. Publish on the Chrome Web Store, then Edge Add-ons (owner).** Everything below depends on real users.
- [ ] **B2. Render HTML and PDF properly.** `[code]` `[review]` Our page prints raw Markdown: `**bold**`, table pipes, `$E=mc^2$`. Rivals
      are judged on exactly this; one user reported determinants breaking. Render headings, lists, tables, links, code and
      formulas with no outside files. *Done when:* a fixture with a table, nested list, code and a matrix looks right on paper.
- [ ] **B3. Word export (`.docx`).** `[vendor]` Offered by every large exporter; `fflate` already writes the ZIP a `.docx` is.
      *Done when:* the B2 fixture opens cleanly in Word and Google Docs.
- [ ] **B4. Lead the listing with what people search for.** `[guess]` Export, import and search first, round trip second. Add images for
      import, archive search and message picking, and a Turkish set. *Done when:* listing and images match the release.
- [ ] **B5. "How to check us" page.** `[guess]` Which requests to expect in DevTools, each permission's reason, and how to rebuild the
      package and compare it. Two Firefox builds in a row were identical today `[code]`. *Done when:* a stranger can follow it.
- [ ] **B6. Repository front page.** `[code]` No topics, no website link, no `SECURITY.md`, no issue forms. Add them, plus a form for
      "a site stopped working" that takes the diagnostics report.

#### Stage C — 1.6.0: lose nothing on the way

- [ ] **C1. Carry every image.** `[code]` `[vendor]` Images uploaded while the extension runs already travel. Images the assistant made, and
      ones uploaded before it was installed, become `[image]`. Read them from the page, attach them and put them in exports; their links
      expire, so save them at fork time. *Done when:* a generated image arrives on the target and appears in the HTML export.
- [ ] **C2. Carry Claude artifacts and ChatGPT canvas.** `[code]` Today only a marker travels. Take the content when it is on the page or in
      an export, as a file with a proper name. Needs a live look at the markup first.
- [ ] **C3. Keep sources.** `[vendor]` `[code]` Import removes ChatGPT's citation marks. Keep web and research sources as numbered links.
- [ ] **C4. Keep message times and the model of each answer.** `[code]` Our format has one date and one model per chat. Add both as optional
      fields, raise the schema version, and keep reading old backups. *Done when:* a 1.4 backup restores and a new one keeps both.
- [ ] **C5. Keep edited branches.** `[code]` Only the last branch is imported. Offer the others as separate conversations linked to the first.
- [ ] **C6. Prove long chats are complete.** `[review]` Show "142 of 142 messages read" in the fork dialog and warn when a part is missing.
      *Done when:* a fixture that hides messages triggers the warning.
- [ ] **C7. Files for added sites.** `[code]` Sites the user adds get text only. Try the file drop and fall back to text when it does not land.
- [ ] **C8. Optional thinking text.** `[vendor]` Off by default. We strip DeepSeek's reasoning today; some exporters keep it.

#### Stage D — 1.7.0: an archive worth keeping

- [ ] **D1. Protect the archive from the browser.** `[code]` We never ask for persistent storage or show space used, so a browser short of disk
      space may delete it. Ask for persistence, show usage, handle "disk full" with a clear message.
- [ ] **D2. Backup reminder.** `[vendor]` Scheduled backup is sold as a paid extra elsewhere. Remind after N days and save on one click.
- [ ] **D3. Import Gemini history.** `[vendor]` Google Takeout → My Activity → Gemini Apps, JSON. Sources disagree on its structure, so get
      a real file first. Then Grok and DeepSeek exports, if users ask.
- [ ] **D4. Find things faster.** `[review]` Date range, sort order, match highlighting, exact phrase. Add an index only if search is slow at
      5,000 conversations; measure first.
- [ ] **D5. Organise.** `[vendor]` Tags and favourites across platforms; folders are limited or paid elsewhere. Carry them into backups and
      Obsidian notes.
- [ ] **D6. Select many.** `[review]` Export, tag or delete several at once, with progress and resume. A rival stalled at 4 of 128 chats.
      *Done when:* 1,000 conversations export without freezing the panel.
- [ ] **D7. Encrypted backup file.** `[guess]` An optional password on the ZIP. Carrying that file is also how two computers stay in
      step without a server, which fits ADR 001.

#### Stage E — 1.8.0: fewer clicks, same promise

- [ ] **E1. Offer a hand-off when a chat is blocked.** `[vendor]` Several rivals do this. When the page says the limit is reached, show a quiet
      "Continue in…" button. Selectors go in config; never open or send by itself. Word it as A6 requires.
- [ ] **E2. Repeat the last transfer.** `[guess]` Same target and options in one click.
- [ ] **E3. Size against the target.** `[vendor]` Show what share of the target's context window the package takes. The limits belong in the
      remote config, because they change.
- [ ] **E4. Warn about secrets before they travel.** `[code]` Nothing checks for API keys, passwords, ID or card numbers. Find them
      locally and offer to mask. *Done when:* the sample set is caught and ordinary code raises no alarm.
- [ ] **E5. Summaries without Anthropic.** `[code]` Accept a local model (Ollama or any OpenAI-compatible address on this machine). Chrome's
      summarizer officially covers five languages and Turkish is not one, so say so rather than return a poor summary.
- [ ] **E6. Teach by pointing.** The open item under "Universal platform support". Start when the first real misread is reported.
- [ ] **E7. Accessibility pass.** `[guess]` Keyboard order, focus, labels, contrast and screen reader in panel and dialog, plus an automatic
      check in the browser tests.

#### Stage F — 1.9.0: comparison that says something

- [ ] **F1. Follow-up to all.** `[vendor]` Put the next question into every compared tab; the user still presses send in each.
- [ ] **F2. Save and export a comparison.** `[vendor]` `[code]` The panel shows only the newest three. Keep them in the archive and export with the
      disagreements marked.
- [ ] **F3. Ask one assistant to settle it.** `[guess]` Fork the answers and their disagreements into a chosen chat as a question.
- [ ] **F4. Measure the disagreement marker.** `[guess]` This is our strongest difference, so test it: 50 real answer pairs in Turkish
      and English, labelled by hand. *Done when:* false alarms and misses are written down and the worst case is fixed.

#### Stage G — other browsers

- [ ] **G1. Firefox: declare data use.** `[policy]` `[code]` New add-ons must carry `data_collection_permissions`; ours has none, so the store will
      refuse it. Built-in consent needs Firefox 140, and we allow 128. Raise the minimum to 140. Decide the declared values
      with the transfer in mind: chat text does go to another site at the user's request.
- [ ] **G2. Firefox: run it for the first time.** Fork, archive, file drop and sidebar on a real Firefox, then a smoke test in CI.
- [ ] **G3. Firefox: source package.** `[policy]` Reviewers rebuild bundled code and expect no difference. Write exact build steps and test
      them on Ubuntu 24.04 with Node 24. Then submit (owner).
- [ ] **G4. Safari: try it, then TestFlight.** `[policy]` Apple packages an uploaded ZIP without a Mac or Xcode, but needs the paid developer
      programme. Some developers report the upload page missing. Do this only if people ask for Safari.
- [ ] **G5. Phone.** `[review]` One Superpower user complained of desktop only. Test Firefox for Android after G2; promise nothing before.

#### Stage H — coding agents

- [ ] **H1. Sessions the target can resume.** `[vendor]` cli-continues and sessport write native sessions; we write a brief. Start with Claude
      Code and Codex only, never overwriting an existing file.
- [ ] **H2. Read more agents.** `[code]` We read Claude Code, Codex and Antigravity sessions. Add Gemini CLI, then Cursor.
- [ ] **H3. Mask secrets in capsules.** `[vendor]` sessport does. Share the code from E4.
- [ ] **H4. Lead with web ↔ agent.** No agent tool seen has a browser side. Show it in the README with one short recording.
- [ ] **H5. Publish `ulb` on npm (owner).** `[code]` The package is marked private, so users must clone the repository.

#### Stage I — open format and staying alive

- [ ] **I1. Speak the open format.** The Data Transfer Initiative lists an "AI Conversation History" schema (fields `details`,
      `identifiers`, `messages`; updated May 2026) with no version shown. Add export and import once C4 is done; keep ours as the
      full-detail format.
- [ ] **I2. Weekly drift check.** `[code]` Gemini was serving two different message boxes on the same day. Run the signed-out live check from
      1.4.1 as `npm run live`, repeat it enough to meet both variants, never pass a bot check, never send.
- [ ] **I3. Say what broke, where.** A public status note per site and version, updated with each selector fix.
- [ ] **I4. Dependency and code scanning in CI.** `[code]` There is none. Add Dependabot, `npm audit` and CodeQL.
- [ ] **I5. More languages.** `[guess]` After A1, add those that store visitors actually use.
- [ ] **I6. Decide on money (owner).** Rivals charge $5–20 a month or $29–79 once. Staying free and open is a real difference; if costs
      appear, prefer donations. A paid licence check would add a third network request and weaken ADR 001.

### 4. Seen elsewhere, left out on purpose

- **Sending by itself** (LLM Context Bridge does): against ADR 006.
- **Cloud memory or sync:** against ADR 001. D7 covers two computers.
- **Direct Notion or Google Docs upload:** sends chats to another server. Markdown and Word files cover it.
- **Bulk delete inside ChatGPT or Claude:** acts on the user's account, cannot be undone, and is not about moving a chat.
- **Reading whole accounts through private site interfaces:** OpenAI's terms restrict automated extraction; official export files do
  the same job safely.
- **Prompt library, folders in the site's own sidebar, voice download:** crowded, and not our purpose.
- **Embedding sites in panels, as Panelize does:** breaks with each layout change and needs wide permissions.

### 5. Checking that it works

There is no telemetry, so use what is public: store users, rating and reviews, GitHub issues, and release downloads.

- [ ] Read our own and five rivals' reviews on the first of each month; add what repeats to this list.
- [ ] After 90 days in the store, revisit every `[guess]`: keep, change or drop it.
- [ ] Redo this analysis in July 2027, or sooner if ChatGPT ships an import or a store rule changes.

### 6. Not settled

- Two TechRadar switching guides, the Firefox listing of Universal AI Exporter and two security write-ups could not be read.
- Only the first page of reviews was read for six products (47 reviews); their star ratings were not visible.
- Whether Mozilla already requires the data declaration for existing add-ons. Ours would be new, so it applies either way.
- Whether Anthropic's consumer terms limit extensions like this one. Read them before B1.

### 7. Sources

- **Transfer:** [ContextSwitchAI](https://chromewebstore.google.com/detail/ai-chat-exporter-transfer/oodgeokclkgibmnnhegmdgcmaekblhof) ·
  [Context Bridge](https://chromewebstore.google.com/detail/context-bridge-extract-an/edcijgpolhofmmfgamonenldclgjimeh) ·
  [Continue AI](https://chromewebstore.google.com/detail/continue-ai-%E2%80%94-move-your-a/cojmibmimpeakmgllhpolgbjienedfkf) ·
  [LLM Context Bridge](https://chromewebstore.google.com/detail/llm-context-bridge/bnhhfhomnkpabjchaekdjlagimphdhfl) ·
  [AI Context Bridge](https://chromewebstore.google.com/detail/ai-context-bridge-transfe/mbbblemlfgmccjoffcojcgmpneajildl) ·
  [AI CHAT TRANSFER](https://chromewebstore.google.com/detail/ai-chat-transfer/gfeohkmgfphhoodfhiaffmgcoeljhnhp) ·
  [ThreadPort](https://chromewebstore.google.com/detail/threadport-%E2%80%94-ai-chat-expo/kclkpikpgnldnpnmojkcnoclcihmhhmd) ·
  [AI Context Port](https://nyoar.com/apps/contextport/) · [Migrate My AI Chat](https://migratemyaichat.com/)
- **Export and comparison:** [AI Exporter](https://chromewebstore.google.com/detail/ai-exporter-save-chatgpt/kagjkiiecagemklhmhkabbalfpbianbe/reviews) ·
  [Superpower](https://chromewebstore.google.com/detail/superpower-chatgpt/amhmeenmapldpjdedekalnfifgnpfnkc/reviews) ·
  [AI Toolbox](https://www.ai-toolbox.co/compare/best-ai-chat-extensions) · [ChatExport AI](https://chatexportai.com/) ·
  [XWX](https://www.xwxexporter.com/en) · [Panelize](https://panelize.dev/compare/ai-chatbot-comparison-tools/) ·
  [TypingMind on ChatHub](https://docs.typingmind.com/resources/chathub-alternatives)
- **Memory:** [MemoryPlugin](https://blog.memoryplugin.com/best-ai-memory-tools/) ·
  [OpenMemory's end](https://www.memoryplugin.com/alternatives/openmemory) · [Membase](https://membase.com/blog/best-ai-memory-extensions)
- **Agents:** [cli-continues](https://github.com/ankitsamaddar/cli-continues) · [sessport](https://github.com/lanternsmith/sessport) ·
  [hop](https://github.com/CY19981022/hop) · [agent-chorus](https://github.com/cote-star/agent-chorus)
- **Providers and market:** [Gemini import](https://www.digitaltrends.com/computing/you-can-easily-move-to-gemini-ai-from-chatgpt-and-claude-ai/) ·
  [what each tool imports](https://memorybridgeai.xyz/en/guides/move-memory-between-ai-tools/) ·
  [market share](https://aibusinessweekly.net/p/ai-market-share-2026) · [AI portability](https://peckjon.substack.com/p/ai-portability-in-2026)
- **Export formats:** [ChatGPT export change](https://github.com/mohamed-chs/convoviz/issues/70) ·
  [the same on OpenAI's forum](https://community.openai.com/t/data-export-regression-edited-writing-block-content-and-branch-ordering-metadata-missing-from-new-exports/1440692) ·
  [Gemini Takeout](https://blog.memoryplugin.com/export-gemini-chat-history-google-takeout/) · [DTI schema](https://schemas.pub/schemas/24)
- **Rules:** [Chrome policy update 2026](https://developer.chrome.com/blog/cws-policy-updates-2026) ·
  [Chrome user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) ·
  [Chrome disclosure](https://developer.chrome.com/docs/webstore/program-policies/disclosure-requirements) ·
  [Firefox consent](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/) ·
  [Firefox source code](https://extensionworkshop.com/documentation/publish/source-code-submission/) ·
  [Safari packager](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect) ·
  [Chrome Summarizer](https://developer.chrome.com/docs/ai/summarizer-api)
- **Security:** [two extensions copying chats, January 2026](https://thehackernews.com/2026/01/two-chrome-extensions-caught-stealing.html)
