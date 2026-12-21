# unshackled-llm-bridge — progress (handoff)

Updated: 2026-12-21

## Where it stands

- **v1.3.0 and v1.3.1 committed, tagged, and pushed to `origin/main`.**
- **Universal Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{ulb,mcp,native-host}.mjs`):**
  - 1-command onboarding (`ulb init`) auto-configures Antigravity, Codex, Claude Desktop, Cursor, and multi-browser Native Messaging.
  - Both Antigravity editions (`Antigravity` standalone App + `Antigravity IDE`), `ChatGPT Desktop`, `Claude Desktop`, `Codex`, `Claude Code`, `Cursor`, `Windsurf`, `Gemini CLI`, universal clipboard, arbitrary `app:<Name>`, and browser-free `ulb go <target>` / MCP `bridge_pack(fromSession="auto", launch=true)`.
  - Antigravity session discovery infers workspace `cwd` from tool-call paths and reads brain artifact `# Heading` / `update_focus` titles.
- **Cross-browser & store packaging (`scripts/build-browsers.mjs`, `scripts/package.mjs`, `docs/cross-browser.md`):**
  - `npm run package` produces validated store zips in `release/` for Chromium, Firefox (AMO), and Safari (Xcode).
- **Platform adapters & 2026 optimizations:**
  - DeepSeek Web adapter with R1 thinking-block stripping, self-healing heuristic fallback, DevTools `probe` support, and Playwright E2E; ChatGPT Canvas titled markers; zero-key Chrome on-device summarization; LaTeX math protection, water-filling trimming/landmarks, contradiction-aware contrast.
- **Security verified:** `osascript` `argv`, `0700`/`0600` vault & wrapper permissions, UTF-8 `pbcopy`, `isSafeAppName`, `safeExternalUrl`, 50 MB read cap, prototype-pollution & malformed-payload guards.
- Verified 2026-12-21: `npm run verify` (55/55 test files, 660/660 tests, >80% coverage), `npm run package` (3 store zips), and Playwright E2E (28/28) all green.

## Next step

- Refresh unpacked extension (`↻` in `chrome://extensions`) or upload `release/*.zip` to browser stores.

## Owner steps

- Chrome Web Store / Edge Add-ons / Firefox AMO / Safari Xcode upload; live smoke check (`docs/smoke-test.md`).
