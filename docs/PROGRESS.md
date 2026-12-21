# unshackled-llm-bridge — progress (handoff)

Updated: 2026-12-21

## Where it stands

- **v1.3.3 committed, tagged (`v1.3.3`), and pushed to `origin/main` with automated macOS Safari `.app` release builds.**
- **Automated Multi-Browser Release Pipeline (`.github/workflows/{ci,release}.yml`, `scripts/build-browsers.mjs`, `scripts/package.mjs`):**
  - Every `v*` tag builds and publishes 4 assets to GitHub Releases: Chromium zip (`Chrome/Edge/Yandex/Brave/Arc/Opera`), Firefox AMO zip (`dist-firefox/`), Safari WebExtension source zip, AND a ready-to-run `Unshackled-LLM-Bridge-Safari-macOS-<ver>.zip` compiled on GitHub Actions `macos-latest` (no local Xcode needed!).
- **Universal Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{ulb,mcp,native-host}.mjs`):**
  - 1-command onboarding (`ulb init`), browser-free `ulb go <target>`, MCP (`bridge_pack` with `fromSession: "auto"` + `launch: true`), both Antigravity editions (`Antigravity` + `Antigravity IDE`), live session filter in Side Panel, Antigravity `cwd` + artifact heading inference.
- **Resilient platform adapters & 2026 optimizations:**
  - Self-healing `readHeuristicTurns()` fallback across ChatGPT, Claude, Gemini, DeepSeek; Gemini `model-thoughts` + DeepSeek R1 thinking-block stripping; ChatGPT Canvas titled markers; floating Fork handle timer race fixed; zero-key Chrome on-device summarization; LaTeX math protection, water-filling trimming/landmarks, contradiction-aware contrast.
- Verified 2026-12-21: `npm run verify` (55/55 test files, 662/662 tests, >80% coverage), `npm run package`, Playwright E2E (28/28), and GitHub Actions CI + macOS Safari Release all green.

## Next step

- Download `Unshackled-LLM-Bridge-Safari-macOS-1.3.3.zip` from GitHub Releases to try Safari without installing Xcode.

## Owner steps

- Upload release zips to Chrome Web Store / Edge Add-ons / Firefox AMO (and optionally Mac App Store with an Apple Developer account for zero-prompt Safari install); live smoke check (`docs/smoke-test.md`).
