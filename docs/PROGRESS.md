# unshackled-llm-bridge — progress (handoff)

Updated: 2027-01-02

## Where it stands

- **v1.3.4 committed, tagged (`v1.3.4`), and pushed to `origin/main` with automated macOS Safari `.app` release builds.**
- **Automated Multi-Browser Release Pipeline (`.github/workflows/{ci,release}.yml`, `scripts/build-browsers.mjs`, `scripts/package.mjs`):**
  - Every `v*` tag builds and publishes 4 assets to GitHub Releases: Chromium zip (`Chrome/Edge/Yandex/Brave/Arc/Opera`), Firefox AMO zip (`dist-firefox/`), Safari WebExtension source zip, AND a ready-to-run `Unshackled-LLM-Bridge-Safari-macOS-<ver>.zip` compiled on GitHub Actions `macos-latest` (no local Xcode needed!).
- **Universal Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{ulb,mcp,native-host}.mjs`):**
  - 1-command onboarding (`ulb init`), browser-free `ulb go <target>`, MCP (`bridge_pack` with `fromSession: "auto"` + `launch: true`), both Antigravity editions (`Antigravity` + `Antigravity IDE`), live session filter in Side Panel, Antigravity `cwd` + artifact heading inference.
- **Resilient platform adapters & 2026 optimizations:**
  - Self-healing `readHeuristicTurns()` fallback across ChatGPT, Claude, Gemini, DeepSeek; Gemini `model-thoughts` + DeepSeek R1 thinking-block stripping; ChatGPT Canvas titled markers; floating Fork handle timer race fixed; zero-key Chrome on-device summarization; LaTeX math protection, water-filling trimming/landmarks, contradiction-aware contrast.
- Verified 2026-12-21: `npm run verify` (55/55 test files, 662/662 tests, >80% coverage), `npm run package`, Playwright E2E (28/28), and GitHub Actions CI + macOS Safari Release all green.

## Next step

- **1.4.0 is committed on `main`, not yet published:** archive import (ChatGPT/Claude exports), ZIP backup and restore,
  HTML/PDF, continue/delete/filter, message picking, one-click Grok/Perplexity/Copilot/Mistral, and the fixes in `CHANGELOG.md`.
- To publish: the user pushes `main`, then the `v1.4.0` tag; the tag starts the release build. If GitHub drops the macOS job,
  rerun the failed job: nothing is published until it passes.
- Safari packaging fix is verified (run 53204537705: macOS 13.0+, universal, right version). Not yet run inside Safari.
- **Not verified live:** imports were tested on files shaped like the providers' exports, not real ones; the four
  one-click sites were not opened with the extension (only their addresses were checked).
- `e2e/panel.spec.ts` "archive: records" sometimes takes ~32 s; it did before this work too.
- Work directly on `main`; `fix/safari-packaging` is merged and can be deleted (local + GitHub).

## Owner steps

- Open the Safari app, allow unsigned extensions, enable it, and try a fork on each site.
- Upload release zips to Chrome Web Store / Edge Add-ons / Firefox AMO (and optionally Mac App Store with an Apple Developer account for zero-prompt Safari install); live smoke check (`docs/smoke-test.md`).
