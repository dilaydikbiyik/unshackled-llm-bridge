# unshackled-llm-bridge — progress (handoff)

Updated: 2027-01-02

## Where it stands

- **v1.4.0 is the published version**, released from `main` by its tag.
- **Automated Multi-Browser Release Pipeline (`.github/workflows/{ci,release}.yml`, `scripts/build-browsers.mjs`, `scripts/package.mjs`):**
  - Every `v*` tag builds and publishes 4 assets to GitHub Releases: Chromium zip (`Chrome/Edge/Yandex/Brave/Arc/Opera`), Firefox AMO zip (`dist-firefox/`), Safari WebExtension source zip, AND a ready-to-run `Unshackled-LLM-Bridge-Safari-macOS-<ver>.zip` compiled on GitHub Actions `macos-latest` (no local Xcode needed!).
- **Universal Web ↔ Local Agent & Agent ↔ Agent Bridge (`dist-bridge/{ulb,mcp,native-host}.mjs`):**
  - 1-command onboarding (`ulb init`), browser-free `ulb go <target>`, MCP (`bridge_pack` with `fromSession: "auto"` + `launch: true`), both Antigravity editions (`Antigravity` + `Antigravity IDE`), live session filter in Side Panel, Antigravity `cwd` + artifact heading inference.
- **Resilient platform adapters & 2026 optimizations:**
  - Self-healing `readHeuristicTurns()` fallback across ChatGPT, Claude, Gemini, DeepSeek; Gemini `model-thoughts` + DeepSeek R1 thinking-block stripping; ChatGPT Canvas titled markers; floating Fork handle timer race fixed; zero-key Chrome on-device summarization; LaTeX math protection, water-filling trimming/landmarks, contradiction-aware contrast.
- Verified 2026-12-21: `npm run verify` (55/55 test files, 662/662 tests, >80% coverage), `npm run package`, Playwright E2E (28/28), and GitHub Actions CI + macOS Safari Release all green.

## Next step

- **1.4.0 is published** (2027-01-02, tag `v1.4.0`, all four packages checked: checksums, version, Safari app macOS 13.0+,
  universal, valid ad-hoc signature). CI including e2e is green.
- Try it with real accounts, following "Archive and added sites" in `docs/smoke-test.md`. **Not verified live:** imports were
  tested on files shaped like the providers' exports, not real ones; the extension has not been run on Grok, Perplexity,
  Copilot or Mistral, nor inside Safari. Fix what turns up as 1.4.1.
- If a later release loses its macOS job to GitHub capacity, rerun the failed job: nothing is published until it passes.
- `e2e/panel.spec.ts` "archive: records" sometimes takes ~32 s; it did before 1.4.0 too.
- Work directly on `main`; `fix/safari-packaging` is merged and can be deleted (local + GitHub).

## Owner steps

- Open the Safari app, allow unsigned extensions, enable it, and try a fork on each site.
- Upload release zips to Chrome Web Store / Edge Add-ons / Firefox AMO (and optionally Mac App Store with an Apple Developer account for zero-prompt Safari install); live smoke check (`docs/smoke-test.md`).
