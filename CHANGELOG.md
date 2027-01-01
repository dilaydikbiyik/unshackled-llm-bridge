# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to
[Semantic Versioning](https://semver.org/).

## [1.4.1] — 2027-01-02

### Fixed
- **Perplexity:** a transferred conversation landed with every line break removed, running speakers and
  code together.
- **Gemini** shows some visitors a new message box the extension did not recognise, so a transfer could
  not fill it.

## [1.4.0] — 2027-01-02

### Added
- **Import your history.** The archive reads the official data exports of ChatGPT and Claude (ZIP or
  `conversations.json`, split files included), so past chats are searchable without visiting each one.
- **Download and restore the archive.** One ZIP with a Markdown note per conversation (front matter for
  Obsidian) and a backup that can be imported again. A longer copy is never replaced by a shorter one.
- **HTML and PDF export** of a conversation. PDF goes through the browser's print dialog.
- **Continue an archived conversation** on any platform, delete one, and filter the archive by platform.
- **Pick messages** in the fork dialog: transfer only the ones you tick.
- **Grok, Perplexity, Copilot and Mistral** can be added in one click. They are read by the same
  heuristics as any added site.

### Fixed
- Adding `perplexity.ai`, the panel's own example, granted a host the site redirects away from, so the
  extension never ran there. Known addresses now resolve to the one the site uses.
- Forking "up to this message" recorded the whole conversation as delivered, so the next "only new
  messages" transfer left out the turns in between.
- Changing an option in the fork dialog while a package was being built could show, and send, the
  older package.
- Archive search stopped after the 500 most recent conversations, and missed text containing quotes.
- Side panel text fields ran past the right edge.
- The Safari app required macOS 26.5 on Apple silicon and called itself version 1.0. It is now
  universal, runs on macOS 13 and later, and carries the release version.

## [1.3.4] — 2026-12-21

### Fixed
- **Safari classic IIFE background & content scripts + Xcode bundle ID** (`scripts/build-browsers.mjs`,
  `src/controllers/background/index.ts`): aligned `--bundle-identifier` to
  `com.unshackled.Unshackled-LLM-Bridge` and bundled both the Safari background service worker and
  content script as classic IIFE scripts (removing unsupported `background.type: "module"` and
  dynamic `import()` loader) so the native Fork button, floating handle, dialog, and panel behave
  identically to Chrome in Safari.

## [1.3.3] — 2026-12-21

### Added
- **Automated ready-to-run Safari macOS `.app` release builds (`.github/workflows/release.yml`).**
  Release CI now runs a `macos-latest` Xcode job (`--no-open --force` in
  `scripts/build-browsers.mjs`) that compiles `Unshackled LLM Bridge.app` and attaches
  `Unshackled-LLM-Bridge-Safari-macOS-<version>.zip` to every GitHub Release alongside the
  Chromium, Firefox, and Safari source bundles — so neither users nor maintainers need Xcode
  installed locally.

## [1.3.2] — 2026-12-21

### Fixed
- **Floating Fork handle race condition (`fork-button.ts`, `e2e/extension.ts`).** `pointerleave` in
  capture mode previously fired for every inner descendant element without cancelling prior hide
  timers, hiding `#fork` mid-click on slower machines/CI. Now ignores inner-child leaves, cancels
  prior timers before scheduling, preserves visibility while hovered, and makes `forkFrom()`
  deterministic.

### Added
- **Self-healing heuristic fallback across all four built-in adapters** (`base-adapter.ts`,
  ChatGPT, Claude, Gemini, DeepSeek): when configured `messageContainer` selectors find zero turns
  after a platform DOM change, adapters fall back to `readHeuristicTurns()` while `healthCheck()`
  continues to report drift honestly.
- **Gemini thinking-block stripping** (`gemini/adapter.ts`, `config/selectors.json`): removes
  `model-thoughts` and `.thoughts-content` chrome before transfer.
- **Side panel session search filter** (`src/views/sidepanel/sections/bridge.ts`): live filter box
  appears automatically when 4+ local sessions or saved chats exist.
- **CI multi-browser packaging & automated GitHub Releases** (`.github/workflows/ci.yml`,
  `.github/workflows/release.yml`, `scripts/build-browsers.mjs`): validates Firefox/Safari
  manifests on every build, uploads Chromium/Firefox/Safari zips + `dist-bridge/` as CI artifacts,
  and auto-publishes GitHub Releases on `v*` tags.

## [1.3.1] — 2026-12-21

### Added
- **One-command local setup (`ulb init`).** Auto-detects installed MCP clients (Antigravity, Codex,
  Claude Desktop, Cursor) and installs `unshackled-bridge` + multi-browser Native Messaging in a
  single command (`autoInstallBridge` in `src/bridge/install.ts`).
- **Multi-browser store packager (`scripts/package.mjs`).** `npm run package` outputs validated,
  source-map-free zips for Chromium (`Chrome`/`Edge`/`Yandex`/`Brave`/`Opera`), Firefox (`AMO`),
  and Safari (`Xcode`) in `release/`.
- **DeepSeek R1 end-to-end Playwright test** (`e2e/fork.spec.ts`,
  `e2e/fixtures/deepseek-conversation.html`) and DeepSeek support in `npm run probe`.

### Changed
- **Antigravity session titles & project detection.** Infers workspace `cwd` from tool-call paths
  and reads brain markdown artifact headings / `update_focus` hints so sessions display meaningful
  project titles instead of bare `"continue"`.
- **ChatGPT Canvas cards & DeepSeek self-healing.** Replaces ChatGPT Canvas cards with titled
  `[canvas from ChatGPT: <title> — not transferred]` markers; DeepSeek adapter falls back to
  structural heuristics (`findTurns` / `findComposer`) if DOM selectors drift while `healthCheck`
  continues to report the drift honestly.

## [1.3.0] — 2026-12-21

### Added
- **Universal Bidirectional Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{mcp,ulb,native-host}.mjs`).**
  Zero-dependency local bridge over `~/.unshackled/` with owner-only permissions (`0700`/`0600`):
  - **1-click Fork → Local Apps & Agents:** Both Antigravity editions (`Antigravity` standalone App
    and `Antigravity IDE`), `ChatGPT Desktop`, `Claude Desktop`, `Codex`, `Claude Code`, `Cursor`,
    `Windsurf`, `Gemini CLI`, and universal clipboard (`Any app`) appear directly in the fork
    dialog's target dropdown with live installed-app auto-detection (`targets/list`) — zero capsule
    codes, clean UTF-8 clipboard, and automatic app launch while keeping "the user always presses
    send" (ADR-006).
  - **Agent-to-Agent & Agent-to-Web Side Panel (`src/views/sidepanel/sections/bridge.ts`):**
    Lists live local Antigravity / Codex / Claude Code sessions (filtering out subagent noise) and
    saved chats, transferring any of them to another local agent/app or web chatbot in one click
    (`bridge/list-sessions`, `bridge/list-targets`, `bridge/transfer`).
  - **Browser-free agent-first handoff:** `ulb go <target>` (and MCP `bridge_pack(fromSession="auto", launch=true)`)
    starts transfers directly from an agent or terminal into local apps, CLIs, arbitrary desktop apps
    (`app:<Name>`), or web chatbots in the OS default browser without opening Chrome first.
  - **7 focused MCP tools:** `bridge_pack`, `bridge_pickup` (delta relay + trimming),
    `bridge_sessions` (Antigravity / Codex / Claude Code disk readers + fuzzy query + git snapshot),
    `bridge_list`, `bridge_skills` (bidirectional skill discovery/embedding/sync), `bridge_memory`,
    and `bridge_contrast` (contradiction-aware comparison).
  - **Cross-browser support (`docs/cross-browser.md`, `scripts/build-browsers.mjs`):**
    `dist/` runs on Chrome, Edge, Yandex, Brave, Arc, Vivaldi, and Opera; `npm run build:firefox`
    builds `dist-firefox/` (Firefox 128+ MV3 with `sidebar_action`); `npm run build:safari` builds
    `dist-safari/` (with `--xcode` Safari converter support); `ulb install-native-host --browser all`
    installs Native Messaging manifests across all detected Chromium browsers and Firefox.
  - **Built-in DeepSeek Web (`chat.deepseek.com`) adapter** (`src/adapters/deepseek/adapter.ts`,
    selector config v13), stripping DeepSeek-R1 thinking blocks before transfer.
- **On-device summarization with no API key.** Where Chrome's built-in `Summarizer` API (Chrome
  138+) is available and no Anthropic key is set, summary mode unlocks locally on the user's
  machine, automatically chunking long transcripts against `inputQuota` and freeing the model
  session afterwards.
- **Research update through December 2026.** Updated `docs/research/dil-token-verimliligi.md` with
  2025–2026 multilingual tokenization and cross-lingual transfer papers (including Cross-Lingual
  Token Arbitrage, Turkish Tokenization Standards / TR-MMLU, Cetvel, TurkBench, DALI, and
  multilingual RAG studies) and added `docs/research/context-handoff-and-landscape.md`.

### Changed
- **Plain-language Fork & Settings UX.** Simplified Turkish/English fork labels, auto-disabled trim
  mode when a chat already fits the budget (and reset to full when selecting the whole
  conversation), and hid the Anthropic model selector in Settings until an API key is entered.
- **Compact context safeguards.** Protects display and inline LaTeX math from translation without
  catching currency amounts, keeps the original text when translation does not reduce token count
  (token-budget regression guard), bounds concurrent calls to Chrome's translator so long chats do
  not queue-timeout, and destroys `LanguageDetector` instances after probing.
- **Smarter trimming, truncation, and document landmarking.** Water-filling budget allocation lets
  short messages and small documents keep their full text while giving remaining budget to longer
  ones; middle truncation closes and reopens Markdown code fences cleanly; document ranking matches
  both original and translated chat text (preventing cross-lingual retrieval loss), folds Turkish
  dotted `İ`, avoids section-number prefix collisions (`2` vs `20`), and weights recent turns
  higher.
- **Contradiction-aware, Turkish-capable answer contrast.** Uses stemmed content words with
  stop-word filtering so inflected Turkish sentences match cleanly, and flags polarity flips and
  disagreeing numbers as divergence rather than false agreement.
- **Summarizer prompt hygiene.** Explicitly drops superseded assistant guesses and corrected dead
  ends when compressing multi-turn transcripts.
- **Deterministic custom-site E2E test.** Replaced the fixed 1 s sleep in `e2e/settings.spec.ts`
  with polling on `chrome.scripting.getRegisteredContentScripts()`.

### Fixed
- **UTF-8 clipboard mojibake on macOS Native Messaging.** Enforced `LANG=en_US.UTF-8` /
  `LC_ALL=en_US.UTF-8` in `pbcopy` and `native-host.sh` so Turkish characters, curly quotes, and
  `€` are never decoded as MacRoman.
- **Security hardening.** Eliminated AppleScript interpolation via `osascript` `argv`, single-quoted
  `native-host.sh` (`0700`), enforced `0700`/`0600` vault file permissions, added `isSafeAppName`,
  `safeExternalUrl` (`https:`/loopback only), malformed `req.messages` filtering, a 50 MB session
  read cap, and prototype-pollution guards in `markRelayed`.
- **Fork dialog edge cases.** "Copy to clipboard" in attachment mode now copies the full transcript
  rather than the short attachment preamble; local app targets no longer inherit a web tab's relay
  cursor, and switching back to a web target restores the user's web delivery preference.

## [1.2.4] — 2026-11-21

### Changed
- **Summaries use the current Claude models.** The choices were Claude Haiku 4.5 and Claude Opus
  4.8; they are now Claude Haiku 5.5 — the default, at a tenth of Haiku 4.5's price — and Claude
  Opus 5.5. A choice saved in an earlier version moves to its replacement. These models think
  before answering and that counts against the output limit, so a summary gets 16,000 tokens at
  low effort instead of 4,096, and a summary that is cut off is reported as a failure rather than
  passed on half-written.

### Added
- **End-to-end tests for every feature.** Summary mode against a stand-in Anthropic API (and its
  fall-back when the key is wrong), the keyboard shortcut's hand-off, dragging a conversation out,
  trimmed mode, and the relay now run against the real extension, beside the existing suites.

## [1.2.3] — 2026-11-21

### Fixed
- **A Claude prompt that was only a file was left out of the fork.** A long paste becomes a
  "Pasted text.txt" card, and such a turn has a file card but no `user-message` element: found
  live in a 26-message conversation that forked as 25, with a reply answering nothing visible.
  It is now read as the user's turn, `[attached file: Pasted text.txt]`, in its place, and gets a
  Fork in its own action bar. Config v12 adds the row rule, `fileChip`, and two more chrome
  regions.

## [1.2.2] — 2026-11-20

### Fixed
- **The fork dialog could fail to open where Chrome's language models are present but not
  installed.** Offering compact context asks the browser whether it can detect and translate the
  conversation's language; in CI's Chromium that question never answered ("The language detection
  model was required but not available"), and the dialog waited on it. Every such question now
  has a time limit — 1.5 s to ask, 2 min to download a translator, 30 s per translated piece —
  past which the answer is "no" or the original text, and it is asked alongside the rest of the
  dialog's setup instead of before it.

## [1.2.1] — 2026-11-20

### Fixed
- **Each fork carried the transcript of the fork before it.** The mark that tells a transcript the
  extension wrote from a file the user uploaded was dropped on the way into storage, so the
  filter meant to leave it out had nothing to go on: the previous transcript was offered as an
  attachment, re-uploaded to the target, and — since 1.2.0 — read as an 82-section "document".
  The mark is now stored, and a transcript stored before this fix is recognised by its name.
  An earlier fix had tested the filter against a mock store that kept the mark; the test now runs
  against the real one.

## [1.2.0] — 2026-11-20

### Added
- **Compact context.** An option in the fork dialog carries the earlier messages of a
  non-English conversation in English and asks for the reply in the user's language — 30% fewer
  tokens for Turkish prose on GPT (FLORES-200), 15% on a real chat full of code and tables. Translated on the device by Chrome's
  built-in translator; code, inline code, links and the last message stay as written. Off by
  default, offered only where the browser can translate the conversation's language.
- **Token estimates that hold across languages.** Characters ÷ 4 overcounted English by 23% and
  undercounted Turkish by 11% and Chinese, Japanese and Korean by about 60%. The estimate now
  weighs words, letter classes and punctuation runs, fitted on FLORES-200 and this codebase: within
  5% for ten languages on held-out text, 2–15% on code. Trimming converts its budget at each
  message's own density.
- **Documents travel as text, cut to what the conversation was about.** A PDF, Word,
  PowerPoint, Excel, OpenDocument, EPUB, HTML, RTF, notebook or plain-text file goes as an
  outline with landmarks (`§4 · Method · p.3–5`, `slide 2`, `sheet Budget`) plus the full
  text of the sections the conversation touched, instead of being uploaded again. Sections
  left out are still named, so the target can ask for one. Read on the user's machine —
  pdf.js runs inside the extension, loaded only when a document is read.
- **Add a document in the fork dialog.** Pick or drop a file there; it does not have to have
  been uploaded to the chat, and it is never stored.
- **Fork in the site's own message actions.** On ChatGPT, Claude and Gemini the control sits in
  each prompt's and each reply's action bar, after "⋯", in the same wrappers and with the
  site's own button classes; its icon takes the size the site actually draws its icons at. The floating handle
  remains for sites and turns without a bar. Selector config v10 adds `turnActions`.

### Fixed
- **Fork was missing from ChatGPT replies' action bars.** Live, a prompt and its reply share
  one block and the reply's bar sits beside it; the lookup stopped at the first ancestor holding
  any other turn. A bar now belongs to a turn when no other turn stands between them.
- **Compact context could silently drop a sentence.** Chrome's translator, given a paragraph,
  left one out. Text now goes line by line (table rows cell by cell), and a line whose
  translation comes back under half its length is kept in the original. The dialog's claim is
  now "15–30% fewer tokens", as measured on a real conversation (22,328 → 18,906, −15%).
- **Reading a PDF failed on any but the newest Chrome.** pdf.js 5's modern build needs
  `Promise.try`, `Map.getOrInsertComputed`, `Uint8Array.toHex` and `Math.sumPrecise`; the legacy
  build, which provides them, is used instead.
- **Long Claude and Gemini conversations were forked short too.** Claude virtualizes like
  ChatGPT — an 18-message conversation kept 4 in the page — and is now read row by row from
  its own numbering. Gemini keeps turns but draws the earlier ones only at the top — 20 of 42
  on opening — and now loads them before a fork. Config v11 adds both sites' action bars.
- **Forking a long ChatGPT conversation carried only the part on screen.** ChatGPT keeps
  just the turns near the viewport in the page, so a twelve-turn chat forked as two and the
  dialog called that the whole conversation. Forking now scrolls through the conversation,
  reads every turn, and puts the page back where it was, with a notice while it does; the
  message you forked from keeps its place. Background watchers never scroll. Selector
  config v9 adds ChatGPT's scroll container.
- **After reading a long conversation, the page came back somewhere else.** ChatGPT
  re-estimates the height of turns it has not drawn, so restoring the old pixel offset
  showed a different answer. The page now returns to the turn you were looking at.
- **The fork handle covered the text it belonged to and sat on ChatGPT's header.** It now
  goes in the margin beside the message, below any pinned top bar, and follows the message
  as the conversation scrolls.
- **A one-line message got no fork handle at all.** A threshold meant for messages scrolled
  mostly out of sight also caught short ones.

## [1.1.0] — 2026-11-19

### Added
- **The extension learns how you like answers.** People correct assistants constantly — "shorter",
  "in Turkish", "no bullet points", "just the code" — and every provider forgets it at the edge of
  its own product. The extension reads only the user's own messages in the local archive, notices
  instructions repeated across conversations (a single request is a request; repeated, it is a
  preference), and proposes them for the profile with their evidence: how many conversations, on
  how many platforms. Accepted ones travel with every fork. Turkish and English; contradictory
  preferences resolve to the one asked for more often; nothing is added until the user keeps it.
- An end-to-end test that adds a site through the panel and forks from it, on a page no adapter was
  written for.

### Fixed — sites a user added never worked
- **The content script could not load on any site the user added.** It is built as a loader that
  imports its module at runtime, and Chrome only allows that on origins the module is web-accessible
  to — which the bundler set to the three built-in sites. On every added site, including local
  models, Chrome refused the import with "Denying load of …" and the extension did nothing. The
  build now opens those modules to the optional host patterns, and packaging refuses a manifest
  where it does not. An earlier note in this changelog called the generic adapter "verified against
  Ollama"; what was verified was its reading logic, loaded into the page by hand. The extension
  itself had never run on such a site until this release.
- **The fork handle never appeared on an added site.** It looked turns up with configured
  selectors, of which an added site has none. It now asks the adapter, so the handle and the
  package always agree on what the turns are.

### Fixed — Claude rebuilt its reply markup (2026-11-05)
- **Every Claude answer was being dropped again.** Replies are no longer `.font-claude-response`
  but `[data-testid="assistant-message"]`. Checked on a live conversation: three user messages
  read, zero answers — a fork from Claude would have carried only the user's side, the same
  failure this project found in September. Selector config v8.
- **Two candidate rules blocked each other.** With one rule per markup, whichever came first
  half-matched the other through its user-message half and the fallback never ran — so the fix
  for the new markup would have broken the old one. A single rule now names every shape Claude has
  used, and a match nested inside another is read once.
- **Claude's reasoning status line was read as part of the answer.** A reply now leads with a line
  from its reasoning and tool use ("Checking how Microsoft partners…"). Regions of a turn that
  are not its answer are named in configuration (`turnChrome`) and removed before extraction.
- Verified live on all three platforms after the fix: Claude 6 turns, alternating, with every
  answer read; Gemini 18 turns with no interface text leaking; ChatGPT unchanged.

### Fixed — what a 2026 answer actually contains
Checked against what assistants now put in a reply, the extractor got most of it wrong. Each fix
was confirmed against a real ChatGPT answer, not only against a fixture.
- **Tables were flattened into a run of cell text** — "ModelContext GPT128kClaude200k". Every
  comparison an assistant writes is a table. They now travel as GitHub-flavoured Markdown, with
  ragged rows padded and pipes inside cells escaped. The live answer checked carried one, and it
  now arrives intact.
- **A formula came out twice and mangled.** KaTeX keeps the TeX in a MathML annotation beside two
  renderings of it, and reading the text took both: `E=mc^2` arrived as `E=mc2E=mc^2`. The
  annotation is what the author wrote; inline math travels as `$…$`, display math as `$$…$$`.
- **Numbered steps lost their order.** Ordered lists came out as bullets — and a test asserted
  exactly that, the bug written down as the specification. Lists now keep their kind, their
  starting number and their nesting.
- **Choices inside an answer were glued together.** ChatGPT now ends a reply with questions to pick
  from; their buttons are chrome, and dropping them left "30 dakika1 saat2 saat veya daha fazla".
  Groups are read by ARIA role, not by any one site's class names, and travel as a task list with
  the selected option ticked — so the other assistant also learns what the user chose.
- Quotations keep their `>`, struck-through text keeps its line (a struck-out `var` had read as a
  recommendation for it), and section breaks survive.

### Fixed — the side panel, exercised for the first time in the real extension
- **The archive only recorded pages that changed.** It saved on mutation alone, so a conversation
  the user opened and did not touch was never archived — its DOM stops changing the moment it has
  rendered. It is now captured on arrival as well.
- **Turning archiving on did nothing for tabs already open.** The setting was read once when the
  page loaded; it is now read each time, so the toggle takes effect without a reload.

### Added
- **An end-to-end suite for the side panel** (`e2e/panel.spec.ts`), driving the built extension:
  the archive records a visited conversation, finds it and exports a real file; the portable
  profile is drawn from that archive; a comparison opens a tab per platform and parks the same
  prompt for each, unsent. These sections had only been unit-tested, and a fair complaint that the
  panel looked hollow deserved evidence. Site adding is the exception: its last step is Chrome's own
  permission prompt, which no automated browser can accept, and is covered by unit tests up to it.

### Fixed — the fork handle was in the wrong place (2026-11-04)
- **The handle was positioned in document space**, as `rect.top + scrollY`. Every one of these
  sites scrolls an inner container rather than the window, so `scrollY` is zero however far down
  the conversation is, and a message scrolled up has a negative `rect.top` — the handle was being
  placed thousands of pixels above the screen. Measured live on a real ChatGPT conversation:
  `-2682px` and `-2596px` for the two turns, both off-screen. It was only ever in the right place
  on a conversation scrolled to the very top, which is why the features behind it seemed not to
  work: they could not be reached. The handle is now placed in viewport coordinates, follows its
  message while the conversation scrolls, hides for a message scrolled out of view, and stays
  reachable on an answer taller than the window.
- **The in-page UI did not mount when the first message to the service worker failed.** Health was
  reported before anything was mounted, so a cold worker — which is the normal state after a few
  idle minutes — left the extension looking absent on the page. Seen twice while testing: present
  on one load, gone on the next. The UI now goes up first, and neither worker call can take it
  down.


### Changed
- **The panel no longer reads as a stack of empty forms.** Every section rendered its controls
  whether or not it had anything to work with: a search box over an archive the user had not opted
  into, able only ever to return nothing, and three grey status rows with no word about why. The
  archive now explains what turning it on would do, and says so plainly about where the data stays;
  the status list says to open a chat. The feedback that prompted this was that the panel looked
  hollow — fair, and about the presentation rather than the code behind it.

### Fixed — ChatGPT rebuilt its conversation DOM (2026-10-23)
- **The extension was reading zero messages on ChatGPT.** Turns are no longer
  `section[data-testid="conversation-turn-N"]`; they are `[data-content-search-unit-key]` whose
  value ends in `:user` or `:assistant`. A fork would have carried an empty conversation. Selector
  config v7, with the old shapes kept as fallbacks.
- **Role detection could not be repaired remotely.** The ChatGPT adapter read speakers from a
  `data-message-author-role` attribute hard-coded in its source, and the rebuild dropped it — so
  every turn would have been read as the assistant's, and no configuration change could have fixed
  it. Roles now come from the `userMessage` selector like every other adapter, which is what ADR 002
  requires and what shipping selectors as configuration is for.
- **The side panel's health was measured before the page existed.** It was reported once at
  `document_idle`, which on these single-page apps is before the conversation renders, and never
  corrected: Claude was shown as degraded in composer, new chat and drop zone while all three were
  fine, and ChatGPT's genuinely broken message selectors were not shown at all. Health is reported
  again once there is a conversation on the page.
- **A new-chat button is no longer reported as broken.** Opening a new chat falls back to the
  platform's URL, so a missing button cannot fail; ChatGPT's rebuild left that control with no
  stable handle at all, and the panel was calling the whole platform degraded over it.


### Fixed
- **Files attached in a new chat never travelled.** Captured files are keyed by the conversation
  they were seen in, and a new chat has no id until the first message is sent — so a file attached
  before that was stored under the bare path while the fork looked under the real one. The most
  advertised feature of the extension did nothing in its most ordinary case: open a new chat,
  attach a document, talk about it, fork. Files now catch up with the conversation when the platform
  gives it a URL.
- **A failed config refresh threw away a repair already received.** The remote selector config
  exists so a platform's UI change can be fixed without a store update; falling back to the bundled
  copy the moment a refresh failed undid that fix exactly when the user could do least about it. A
  cached config is kept, and is still never preferred to a newer bundled one.
- **A hanging config request held up the whole content script.** It is awaited before anything
  mounts, so a blocked or slow host left the extension looking dead on the page. The request now
  gives up after four seconds; selector repairs can wait, the fork button cannot.
- **Trimming could miss its budget by any margin at all.** Dropping whole messages stops at two, so
  a pair of very long ones — a pasted document and a long answer — came through untouched, eight
  times over budget, while the package reported that nothing had been trimmed. What cannot be
  dropped is now shortened, keeping each message's head and tail, and the package states both facts.
- **Summarizing could be refused for being too long.** The whole slice was sent however large it
  was, so the conversations the feature exists to rescue were the ones it failed on. The transcript
  is trimmed to a budget first, and the request now carries a one-minute timeout — the fork dialog
  waits on it with its transfer button disabled, and the SDK's default would have frozen it for ten.
- **Searching parsed the entire archive.** Every record was read and its JSON parsed, so a query
  matching nothing parsed everything, and the archive grew slower the longer it was useful. The
  scan is bounded to the most recent conversations and rules a record out by string test before
  parsing it.
- **A failed export did nothing, silently.** The click swallowed both a missing record and a
  rejected request — the latter as an unhandled rejection, the class of bug that had already taken
  CI down once. It now says it failed.
- **Fork lineage could be recorded out of order.** Two forks taken in the same millisecond shared a
  timestamp, and their order was then whatever the database chose; the ids are random, so there was
  no insertion order to fall back on. Timestamps are never issued twice.
- **A comparison kept overwriting its own answer.** The watcher took the last assistant message on
  every page change and never stopped, so it reported the answer while it was still streaming and
  then replaced it with whatever the user asked that tab next. It now takes the first assistant
  turn that appears after the prompt was injected, waits for it to settle, reports it once and
  stops. A length threshold that silently dropped short answers is gone with it, and the watcher is
  guarded and torn down like every other long-lived listener.
- **A package nobody collected waited forever.** If a target tab never opened — closed, or failed
  to load — the parked prompt stayed in session storage, and the next tab of that platform opened
  in the same browser session was handed work the user had moved on from. Parked packages now carry
  a timestamp and expire after ten minutes.
- **A failed upload was reported as a success.** The replay counted drops dispatched, not files
  that arrived — a synthetic drop is dispatched, never acknowledged — so a target that ignored it
  left the user with a note referring to a file that was never there, and the documented fallback
  could not fire. The page is now asked whether the file appeared (platforms show an upload by
  name, outside the composer, which is the one signal available without knowing the site), and the
  whole package goes into the composer when it did not. An end-to-end test drives a target that
  swallows the drop.
- **Two local models were the same site.** A site's identity dropped the port, so a second model on
  the same machine answered to the first one's id: its label, its relay history, and a return trip
  opening the wrong port. Sites are identified by host and port, and an exact host now wins over a
  domain match — which still respects the dot boundary, so look-alike hosts stay rejected.
- **The round trip did not survive a reload for most people.** Binding a fork's origin to the
  conversation sat inside the archive watcher, behind a setting that is off by default, so the way
  back was forgotten as soon as the page reloaded — which is exactly when it is wanted, since you
  work on the other side first and come back later. Binding now happens whatever the setting;
  archiving remains opt-in.
- **Returning to a site that takes no uploads tried to send it a file.** The delivery choice was
  read from the first platform in the list rather than from the target actually selected, so a trip
  back to a local model's web UI opened on file delivery, and the control showed "attached as a
  file" while the transfer would have gone as text.
- **A second fork would have arrived with no history.** The relay point was stored per
  conversation, not per pair, so after carrying a chat to one assistant the dialog offered "only
  what is new since the last transfer" for *every* target — including one that had seen nothing.
  Relay points are now keyed by conversation and target, and the dialog asks about the target that
  is actually selected, re-labelling the scopes when it changes.
- **A chat with no id in its URL got a new identity on every read.** A new chat before the platform
  assigns an id, or a local UI served from `/`, minted a fresh UUID each time it was read: two
  reads disagreed about which conversation it was, and with archiving on, every observed change was
  stored as a brand-new record. The fallback id is now minted once per page.

### Added
- The i18n catalogs are compared whole rather than by sample — keys, empty strings and
  placeholders — so a translation added to one language and forgotten in the other fails the build.
- `adapters/registry.ts` is covered: the switch that decides how a site is read, including the
  default case that makes an unknown site ordinary rather than unsupported.

## [1.0.0] — 2026-10-18

First release candidate for the Chrome Web Store.

The 0.x line was a bridge between three platforms. 1.0 is a bridge between *assistants*: it reads a
chat site it has never seen, it carries an answer back to the conversation that asked for it, and
it keeps two assistants in step across several exchanges. Those three are what a platform's own
"import from another assistant" cannot do, because that feature exists to move people onto a
platform and so points one way by construction.

### Security
- **The return address is checked rather than trusted.** A round trip's destination reaches the
  service worker from a content script, and an extension that opens whatever it is handed is a way
  to open anything. The address must be http(s) and on a host the target site claims; anything else
  falls back to that platform's new-chat page, so a bad value costs the return trip and nothing
  more.
- **Saved sites are re-validated on load.** A stored host that could not be granted today never
  becomes a match pattern or an address to open, even though the list is written by the extension
  itself.

### Release engineering
- `npm run screenshots` produces the store's 1280×800 images by driving the built extension, so a
  listing cannot show a dialog the build does not have. They render against a neutral chat page
  rather than a real product's interface.
- `npm run package` writes the upload zip and refuses to build one from a stale `dist/`, a version
  that disagrees with `package.json`, or a package carrying source maps.
- The listing copy, permission justifications and data-disclosure answers are written against the
  code in [docs/store-listing.md](docs/store-listing.md), including the one answer that needs care:
  conversation text does leave the browser — to the site the user is transferring it to.

### Fixed
- **Gemini's send button selector had drifted.** The button lost its `send-button` class, and its
  only label is a translated `aria-label` ("Mesaj gönder"). Its wrapper keeps a stable
  `data-test-id="send-button"`, so the selector now targets `[data-test-id='send-button'] button`.
  The English `aria-label` candidate is dropped, because it matched in only one locale. Selector
  config v6.
- The send buttons of all three platforms are now verified live. The check typed a character into a
  new chat's composer, counted matches, and deleted it; nothing was sent.
- CI actions moved to `checkout`, `setup-node` and `upload-artifact` v7, which run on Node 24,
  ahead of GitHub removing Node 20.
- A misplaced bullet in the 0.3.1 notes was removed.

### Changed — architecture
- **The core no longer knows three platforms.** `PLATFORMS` was a fixed record of exactly three
  entries, which made "works with ChatGPT, Claude and Gemini" a property of the type system rather
  than of the configuration. It is now a registry: built-ins are registered at startup, user-added
  sites are registered beside them, and `PlatformId` admits a `site:<host>` form. Nothing
  downstream asks which kind it is holding.

### Added
- **Comparison now says where the answers part.** Asking three assistants at once produced three
  answers and left the reading to the user. Each comparison now states how much common ground there
  is, lists the points every answer makes, and marks under each answer what only it claims — which
  is where one of them is probably wrong. Done by comparing sentences structurally, so it needs no
  model and no key, and it reports overlap rather than truth: a point all three make is agreed, not
  correct. No provider will build this, because it means putting a competitor's answer beside your
  own and pointing at the place yours stands alone.
- **Relay: each leg carries only what the other side has missed.** A conversation remembers how far
  it has been carried; once two are linked, the dialog offers and defaults to the turns added since.
  The first leg still carries everything, the relay point never moves backwards, and the length
  budget measures the leg rather than the history.
- **A portable profile, counted from the user's own archive.** A provider's memory lives in their
  account and describes you to them; this one is distilled locally from conversations on every
  platform and lands in the editor as a draft to rewrite. Structural, so no model, key or network is
  involved: only the user's own messages are read, since counting an assistant's prose profiles the
  model rather than the person, and a subject counts once per conversation, because a word repeated
  forty times in one thread says what that thread was about.

### Added
- **The round trip: take the answer back to the chat that asked for it.** A conversation created by
  a fork remembers where it came from, and the fork dialog offers that exact conversation as a
  target — selected by default, because returning is usually the reason to have forked. The package
  reopens the origin conversation rather than starting a third one nobody wanted.

  This is the part a platform's own "import from another assistant" is not in a position to build.
  That feature exists to move people onto the platform, so it points one way by construction; it
  imports a summary or a bulk export, once, and the data it ingests becomes training material. The
  round trip needs a client that belongs to no provider, holds the addresses on both sides, and
  keeps everything local — which is this project's whole premise.

### Added
- **Add any AI site, from the side panel.** A new *Sites* section lists the three built-in
  platforms and the user's own together, because they are the same kind of thing. Adding one asks
  Chrome for that single host — `optional_host_permissions`, requested inside the click, since
  Chrome refuses a prompt that is not a direct user gesture — and registers a content script for it
  at runtime. Removing a site unregisters the script and hands the permission back, so the
  extension's reach is always exactly the list the user can see. `<all_urls>` is never requested.
- The host field accepts what people actually paste — a full URL, with or without scheme — and
  refuses anything that would widen the permission being requested, before asking for it.

### Added
- **A generic adapter that reads a chat UI with no selectors written for it.** Every chat interface
  converges on the same shape — one editable box, and a column of repeated blocks above it that
  alternates between two speakers — and that shape is findable without knowing the site. The
  composer is the lowest visible editable element; the conversation is the group of siblings whose
  children most resemble each other while carrying text of varying length (page furniture is a nav,
  a main and a footer: three different things, so it scores badly where turns score well). The
  three maintained adapters remain, because selectors read their sites more precisely, but they are
  no longer the only way a site can be read.
- The generic adapter declares its capabilities honestly: it cannot know an unknown site's model
  picker or new-chat route, so it reports both as unavailable rather than failing at them later.

### Fixed
- **Local model UIs could not be added at all** — the case that gives "any AI site" its meaning.
  `localhost` was rejected for having no dot, `127.0.0.1` produced an `https://` pattern nothing
  local serves, and ports were unsupported, so Ollama on 11434, Open WebUI on 3000 and LM Studio on
  1234 were each unreachable. Local hosts now get `http://`, the port is kept in the address and
  dropped from the match pattern (Chrome's patterns carry no port, so one grant covers every port
  on the machine), and the manifest asks for `http://localhost/*` and `http://127.0.0.1/*` as
  optional permissions.
- **Lines holding nothing but a space.** Whitespace between block elements collapses to a single
  space, which then stood alone on its own line either side of every code block. Found reading a
  real local model's answer.
- **The markup's own indentation was arriving as text.** HTML collapses runs of whitespace; the
  extractor did not. The three built-in platforms generate markup without indentation, so this only
  surfaced when the generic adapter was pointed at a hand-written page — a local model UI — where
  every line of the transcript carried the source's leading spaces.

### Fixed
- **CI failed for four commits while every test passed.** The side panel's Chrome ports threw into
  nothing when `chrome.tabs` or `chrome.permissions` was absent, and Vitest fails a run on an
  unhandled rejection even when the suite is green. The ports now guard every call — a panel that
  throws because it could not read the current tab is worse than one that does not pre-fill a field
  — the panel test stubs those APIs so the real ports are exercised, and a regression test asserts
  the panel renders with no unhandled rejection when they are missing.

### Fixed
- **Every fork carried the previous fork's transcript as well.** The generated transcript is stored
  like any attachment so the replay path can carry it, and the fork dialog was then offering it
  back as one of the user's own files, pre-ticked. A second fork arrived with two transcripts, a
  third with three. Generated files are now marked as such and kept out of the list.
- **The drag affordance looked like a button and nothing else.** It now shows a grip, says so in
  its tooltip, and uses a grab cursor — a gesture nobody can see is a gesture nobody uses.
- **An orphaned content script no longer throws on every listener.** Reloading the extension leaves
  the old script running in every open tab, attached to a runtime that is gone; its next `chrome.*`
  call raised "Extension context invalidated". The script now recognises that it has been orphaned,
  removes its own UI and stops. Reloading the tab brings back a live one.

### Added
- **Drag a conversation out of the page.** The fork affordance is draggable: pick a conversation up
  here and let go of it over there — another tab, another window, another browser, or a desktop
  app. The drop target needs to know nothing about this extension, because Chrome's `DownloadURL`
  drag entry makes the dragged conversation arrive as an ordinary file; a `text/plain` copy rides
  along for targets that take dropped text but not dropped files. The payload is prepared while the
  pointer rests on the affordance, since `dragstart` cannot await anything.

### Fixed
- **A file replay left the platform's drop overlay covering the page.** The synthetic sequence
  raised the overlay with `dragenter` and never lowered it; a drop UI is driven by a counter, so
  the sequence now ends with `dragleave` and `dragend`.

### Added
- **Continuing a conversation, instead of pasting one.** The transcript now travels to the target
  as an uploaded Markdown file, and the composer carries a single sentence: what this is, where it
  came from, and what was being asked. The user's own next message goes into an empty composer,
  which is what continuing a conversation elsewhere actually looks like. Delivery as inline text
  stays available, and is selected automatically for any target that takes no uploads. If the
  upload fails on the far side, the full package is written into the composer instead — a
  continuation note with no conversation attached would be worse than a paste.

### Added
- **A handoff brief at the head of every package.** Derived structurally from the slice — no model,
  no API key, no network — it states how many turns travel, what code comes with them and in which
  languages, which files were replayed, and what the user actually needs next. Without it the
  target reads a transcript and infers the task; with it, the ask is the first thing it sees. This
  is the line between forking a conversation and pasting one, and it was fair criticism that the
  package did not show it. The brief omits the open request when a summary replaces the
  transcript, so summarizing still keeps the user's wording out of the package.

### Changed
- **A fork now carries the whole conversation by default.** Forking used to mean "everything up to
  the message you started from", so forking from an opening message transferred that message alone
  — no better than retyping it. The dialog gains a **Scope** control, defaulting to the whole
  conversation and labelling each option with how many messages it covers. Forking at a point, the
  branching case the project was built around, is one select away. Found by the owner on the first
  real fork; no test could have found it, because every test asserted the behaviour as designed.

### Fixed
- **Gemini messages arrived twice, with a label attached.** Every user turn is also rendered as
  `h5.cdk-visually-hidden` reading "Siz şunu dediniz: …" for screen readers, and the extractor took
  both. Accessibility-only nodes (`aria-hidden`, `hidden`, `sr-only`, `cdk-visually-hidden`,
  `screen-reader-*`) are now skipped everywhere: a transcript carries what the user sees.
- **The onboarding steps were numbered twice** — "1. 1. Open a conversation…" — because each step
  carried its own number inside an `<ol>`. Found on the first real install. The markers now come
  from the list, and a test asserts no step string starts with its own number, in either language.

### Verified
- **Full live re-check of all three platforms (2026-10-05), plus the end-to-end suite.** Every
  required selector target resolves on a real conversation on each platform, and both sides of the
  conversation match. ChatGPT's markup had drifted again — the CSS-module response root is gone and
  the answer now sits in `<hash>_content markdown prose …` — but the fallback chain absorbed it:
  `assistantContent` resolves through its third candidate, `.markdown`. No selector change was
  needed, which is the first time the candidate-list design has paid for itself unaided.
- The ChatGPT fixtures were updated to today's markup all the same. Three fixtures now cover the
  three variants, and each resolves a different candidate — so the list is demonstrably a working
  fallback chain rather than three guesses.

### Still to do before a store release — owner's steps
- Load the unpacked extension and run the end-to-end matrix in
  [docs/smoke-test.md](docs/smoke-test.md), then submit using
  [docs/store-listing.md](docs/store-listing.md).
- Claude artifact markup is unverified: none of the 60 most recent conversations contains an
  artifact, and producing one means sending a message. ChatGPT's model label is unverified on a
  paid plan.

## [0.4.0] — 2026-09-11

Architecture hardening, following a critical review of 0.3.1.

### Changed — architecture
- **Typed message contract** ([ADR 007](docs/adr/007-typed-contract-and-ports.md)). Every request
  is paired with its response. `sendToBackground()` infers the response type instead of letting
  the caller assert it, and the service worker's `HandlerMap` fails to compile if a handler is
  missing or returns the wrong shape.
- **Service worker split into handlers and wiring.** `createHandlers(deps)` holds all behaviour
  and receives storage, tabs, the repository, the summarizer, a clock and a sleep function as
  ports. `index.ts` only wires in the real browser. The `switch` is gone.
- **`chrome.storage` behind a `KeyValueStore` port**, with in-memory and Chrome implementations.
  Settings, comparisons and health all go through it.
- **HTML safe by construction** ([ADR 008](docs/adr/008-html-safe-by-construction.md)). An `html`
  tagged template escapes every interpolation, `setHtml()` is the only way to insert markup, and a
  lint rule forbids `innerHTML` everywhere else. All views were converted.
- Base64 helpers and the comparison log key are each defined once, in `shared/`, instead of being
  duplicated across contexts.

### Added
- **End-to-end suite** ([ADR 009](docs/adr/009-e2e-against-routed-fixtures.md)). Playwright loads
  the built extension into Chromium and drives ChatGPT → Claude and Claude → Gemini forks, plus
  side-panel health, against fixture copies of the three sites. It asserts that the target's
  composer is filled and that its send button was never clicked. It runs as its own CI job.
- Tests for the data layer (against a fake IndexedDB), the summarizer (against a fake network,
  including the refusal and empty-answer paths), the remote config loader, and every view.
- **Coverage now describes the whole codebase.** Only type-only files and three wiring entry points
  are excluded. The 0.3 figure of 96% covered roughly half the code; the new figure covers all of
  it.

### Fixed
- **A failing service-worker handler looked like success.** It replied `{ error }`, and callers
  received that typed as a normal response. Failures now travel in a separate envelope and are
  rethrown as `BridgeError`.
- **The side panel stacked a storage listener on every render**, so each comparison update
  re-rendered it once for every render that had ever happened. It now subscribes once.
- **The first end-to-end run reached the real claude.ai** from a tab the extension opened, because
  Playwright cannot route that tab's first navigation. The browser under test now resolves no real
  host.

## [0.3.1] — 2026-09-10

### Fixed — from the first live check against the real sites
- **Claude replies were being dropped.** Assistant turns moved from `div.font-claude-message` to
  `.font-claude-response`. The old rule combined user and assistant turns in one selector, so it
  kept matching user messages and looked healthy while losing every reply. A fixture regression
  test now covers the live markup.
- **Gemini model picker and new-chat button** kept their `data-test-id` values but changed element
  type (`div` → `button`, `expandable-button` → `gem-nav-list-item`). Selectors are now
  tag-agnostic.
- **ChatGPT read zero messages.** Turns moved from `<article>` to `<section>`, so every fork from
  ChatGPT would have transferred an empty conversation. The answer node is now resolved from a
  new `assistantContent` config target instead of a `.markdown` class hard-coded in the adapter —
  which also brings the adapter back in line with ADR 002.
- **Image-only turns were blank.** A screenshot sent with no text became an empty message.
  Images are now marked in the transcript as `[image]` / `[image: alt]` on every platform, the
  same way Claude artifacts are marked rather than dropped.
- **The side panel cried wolf.** The health check treated every unresolved target as broken, so
  every new chat and every idle composer (no send button yet) reported the platform as degraded.
  Targets are now classed: page-level ones are always required, conversation ones only on a
  conversation URL, and situational ones (send button, model picker, artifacts) never. Found by
  running the new probe against the live sites.
- ChatGPT's logged-out composer (`#mobile-composer-prompt`) added as a fallback candidate.
- Selector config bumped to version 5, so installed copies pick the fixes up remotely.

### Added
- **The health check catches half-matching selectors.** Two or more turns on one side of a
  conversation and none on the other is reported as broken — the exact shape that hid the Claude
  bug behind a "healthy" status.
- **Fork lineage in the Markdown export:** a `## Forks` section lists where, and after which
  message, a conversation was forked.
- `npm run probe` prints a DevTools snippet, with the selector config embedded, that reports broken
  targets and half-matching message selectors on a live page. Counts only — safe to paste into an
  issue. Its verdict is also the snippet's return value, which DevTools always echoes: claude.ai
  replaces `console.log` with its own function, so a logged-only verdict was invisible there.
- [docs/smoke-test.md](docs/smoke-test.md), [docs/store-listing.md](docs/store-listing.md) and
  [docs/firefox-port.md](docs/firefox-port.md).

### Security
- A malformed selector in the remote config used to make `querySelector` throw and take down the
  content script. Invalid candidates are now skipped, and the config is validated per leaf
  (every target must be a list of strings, each under 500 characters) before it is used.
- Runtime messages are accepted only from this extension's own id, and only when well-formed.
- The attachment size cap is enforced where files are captured and again where they are stored.
- HTML sinks audited: every interpolated value is escaped or a constant, boolean or UUID.

## [0.3.0] — 2026-09-10

### Changed — architecture
- **Layered architecture with enforced boundaries.** `models/` was split into `domain/` (pure
  entities and rules, importing nothing) and `data/` (IndexedDB, remote config, the Anthropic
  client). Dependencies now point strictly inward and are enforced by `no-restricted-imports`
  rules, so crossing a layer boundary fails lint and CI. See [ADR 004](docs/adr/004-enforced-layer-boundaries.md).
- The platform registry moved from `shared/` to `domain/`, breaking a `domain ↔ shared` import
  cycle. `domain/` now has zero outward dependencies.
- `AdapterHealth` moved to `shared/health.ts`, so `shared/` no longer imports from `adapters/`.
- The fork dialog no longer imports its controller. It receives a `TransferPackageBuilder` —
  a contract defined in `domain/` — by injection. The fork button likewise receives a
  `locateMessages()` callback instead of reaching into the data layer for selectors, a violation
  the new lint rules caught on first run.
- `escapeHtml` deduplicated into a single `views/escape.ts`, now escaping single quotes as well.

### Added
- Six Architecture Decision Records in [`docs/adr/`](docs/adr/), covering local-only storage,
  selectors as remote config, the adapter layer, enforced boundaries, file replay via synthetic
  drop, and never auto-sending.
- Coverage reporting with 80% thresholds over the logic unit tests can reach; every excluded path
  carries a stated reason in `vitest.config.ts`.
- `npm run verify` runs lint, typecheck, coverage and build — the same gate CI applies.
- Tests for the shared adapter plumbing (injection, health check, debounced observation,
  never clicking send), DOM→markdown conversion including `javascript:` link stripping, the fork builder (now injectable, so testable without an extension runtime), HTML
  escaping, i18n catalog parity, markdown export, platform detection, and the conversation
  parser's malformed-input paths — 97 tests in total.
- A designed icon set (16/32/48/128) replacing the placeholder.

### Security
- Platform detection is covered by a test asserting that look-alike hosts (`evilclaude.ai`,
  `claude.ai.attacker.example`) are rejected — suffix matching respects the dot boundary.
- Export filenames strip path separators, so a conversation titled `../../etc/passwd` exports as
  `etc-passwd.json`.

## [0.2.0] — 2026-09-10

### Added
- **Fork engine.** A per-message `⑂ Fork` affordance opens an in-page dialog to pick a target
  platform, choose full / trimmed / summarized transfer, attach captured files and a persona, and
  edit the package before it lands in the target's composer.
- **Gemini adapter**, completing the three-platform set.
- **File sandbox.** Uploads are captured to IndexedDB (deduplicated by SHA-256, 25 MB cap) and
  replayed on the target via a synthetic drag-and-drop sequence.
- **Summarize on transfer** with the user's own Anthropic API key — browser to API directly.
- **Parallel comparison** in the side panel, with tab opens staggered to avoid bursts.
- **Portable persona** profiles attachable to any transfer.
- **Universal archive**: opt-in local indexing with cross-platform search and Markdown/JSON export.
- **Remote selector config** with ETag caching, a version guard, and a bundled fallback.
- Local-only **diagnostics report** for broken selectors.
- Turkish-first UI with an English translation; first-run onboarding.
- `README.md`, `PRIVACY.md` and `CONTRIBUTING.md`.

### Changed
- Injection failure now degrades to a clipboard toast; a transfer package is never lost.

## [0.1.0] — 2026-07-11

### Added
- Manifest V3 skeleton on Vite, CRXJS and strict TypeScript.
- The normalized `BridgeConversation` format with a versioned, forward-compatible parser.
- The `PlatformAdapter` interface with capability flags and a generic selector health check.
- ChatGPT and Claude adapters with DOM-fixture tests. Claude artifacts are marked in the
  transcript rather than silently dropped.

[Unreleased]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v0.4.0...v1.0.0
[0.4.0]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/dilaydikbiyik/unshackled-llm-bridge/releases/tag/v0.1.0
