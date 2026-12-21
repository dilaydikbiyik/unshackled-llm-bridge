# unshackled-llm-bridge — progress (handoff)

Updated: 2026-12-21

## Where it stands

- **v1.3.2 committed, tagged (`v1.3.2`), and pushed to `origin/main` (triggering CI + automated GitHub Release with Chromium, Firefox, and Safari zips).**
- **Universal Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{ulb,mcp,native-host}.mjs`):**
  - 1-command onboarding (`ulb init`), browser-free `ulb go <target>`, MCP (`bridge_pack` with `fromSession: "auto"` + `launch: true`), both Antigravity editions (`Antigravity` + `Antigravity IDE`), live session filter in Side Panel, Antigravity `cwd` + artifact heading inference.
- **Cross-browser & release automation (`scripts/build-browsers.mjs`, `scripts/package.mjs`, `.github/workflows/{ci,release}.yml`):**
  - Automated manifest validation for Firefox & Safari; CI uploads all 3 browser zips + `dist-bridge/`; `v*` tags auto-publish GitHub Releases.
- **Resilient platform adapters & 2026 optimizations:**
  - Self-healing `readHeuristicTurns()` fallback across ChatGPT, Claude, Gemini, and DeepSeek; Gemini `model-thoughts` + DeepSeek R1 thinking-block stripping; ChatGPT Canvas titled markers; floating Fork handle timer race fixed; zero-key Chrome on-device summarization; LaTeX math protection, water-filling trimming/landmarks, contradiction-aware contrast.
- Verified 2026-12-21: `npm run verify` (55/55 test files, 662/662 tests, >80% coverage), `npm run package` (3 store zips), and Playwright E2E (28/28, 0 flaky) all green.

## Next step

- Confirm `v1.3.2` CI + GitHub Release are green; refresh unpacked extension (`↻` in `chrome://extensions`).

## Owner steps

- Upload `release/*.zip` (or GitHub Release zips) to Chrome Web Store / Edge Add-ons / Firefox AMO (and Xcode-sign Safari if desired); live smoke check (`docs/smoke-test.md`).
