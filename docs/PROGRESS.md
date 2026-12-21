# unshackled-llm-bridge — progress (handoff)

Updated: 2026-12-21

## Where it stands

- **v1.3.0 released and tagged locally (`v1.3.0`, not pushed yet).**
- **Universal Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{ulb,mcp,native-host}.mjs`):**
  - Both Antigravity editions (`Antigravity` standalone App + `Antigravity IDE`), `ChatGPT Desktop`, `Claude Desktop`, `Codex`, `Claude Code`, `Cursor`, `Windsurf`, `Gemini CLI`, universal clipboard, arbitrary `app:<Name>`, and browser-free `ulb go <target>` / MCP `bridge_pack(fromSession="auto", launch=true)` for local apps and web chatbots.
  - Side panel **"Ajanlar arası oturum aktarımı"** lists live local sessions + saved chats and transfers to any local app/agent or web chatbot in 1 click.
- **Cross-browser support (`docs/cross-browser.md`, `scripts/build-browsers.mjs`):**
  - `dist/` for Chrome, Edge, Yandex, Brave, Arc, Vivaldi, Opera; `dist-firefox/` for Firefox 128+ MV3; `dist-safari/` for Safari WebExtension (`--xcode` wraps via Xcode); multi-browser `ulb install-native-host --browser all`.
- **Built-in DeepSeek Web adapter** (`src/adapters/deepseek/`, selector config v13) + **zero-key Chrome on-device summarization** + **2026 research optimizations** (LaTeX math protection, water-filling trimming/landmarks, contradiction-aware contrast).
- **Security & bug-hunt fixes verified:** `osascript` `argv` (zero AppleScript injection), `0700`/`0600` vault & wrapper permissions, UTF-8 `pbcopy`, `isSafeAppName`, `safeExternalUrl`, 50 MB session read cap, prototype-pollution & malformed-payload guards, Fork dialog `#copy`/relay/delivery fixes.
- Verified 2026-12-21: `npm run verify` (55/55 test files, 658/658 tests, >80% coverage), `build:browsers` manifest validation, live bridge subprocess E2E, and Playwright E2E (27/27) all green.

## Next step

- Push `main` and tag `v1.3.0` (`git push origin main --tags`) when ready; refresh unpacked extension (`↻` in `chrome://extensions`).

## Owner steps

- Live smoke check (`docs/smoke-test.md`); store submissions (Chrome Web Store / Edge Add-ons / AMO / Safari Xcode signing).
