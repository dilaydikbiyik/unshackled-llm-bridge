# Cross-Browser Support

Unshackled LLM Bridge is built on standard WebExtensions + DOM APIs so it is not locked to Google Chrome.

## Supported Browsers

| Browser | Extension Bundle | Side UI | Local Agent Bridge (`~/.unshackled/`) |
|---|---|---|---|
| **Google Chrome** | `dist/` (`chrome://extensions`) | Native Side Panel | Native Messaging (`--browser chrome` or `all`) |
| **Microsoft Edge** | `dist/` (`edge://extensions`) | Native Side Panel | Native Messaging (`--browser edge` or `all`) |
| **Yandex Browser** | `dist/` (`browser://extensions`) | Native Side Panel | Native Messaging (`--browser yandex` or `all`) |
| **Brave** | `dist/` (`brave://extensions`) | Native Side Panel | Native Messaging (`--browser brave` or `all`) |
| **Arc / Vivaldi / Opera / Chromium** | `dist/` (extensions page) | Native Side Panel | Native Messaging (`--browser arc\|vivaldi\|opera\|chromium` or `all`) |
| **Firefox (128+)** | `dist-firefox/` (`npm run build:firefox`) | Native Sidebar (`sidebar_action`) | Native Messaging (`--browser firefox`) |
| **Safari (macOS)** | `dist-safari/` (`npm run build:safari -- --xcode`) | Native Toolbar Popover (`action.default_popup`) | OS clipboard + `ulb go` / MCP (`nativeMessaging` requires a macOS App Extension host in Xcode) |

> **Zero-extension fallback for every browser (including Safari):**
> Running `node dist-bridge/ulb.mjs go <chatgpt|claude|gemini|deepseek>` (or MCP `bridge_pack(..., launch=true)`) opens the target chatbot in **your OS default browser** — whether that is Safari, Edge, Yandex, Arc, Firefox, or Chrome — with clean UTF-8 handoff already on your clipboard (`⌘V`).

## Quick Install per Browser

### 1. Edge, Yandex, Brave, Arc, Vivaldi, Opera, Chrome
1. Build once: `npm run build`
2. Open the browser's extensions page (`edge://extensions`, `browser://extensions`, `brave://extensions`, `chrome://extensions`), turn on **Developer mode**, and click **Load unpacked** → select `dist/`.
3. Connect the local agent vault (auto-detects all installed Chromium browsers):
   ```bash
   node dist-bridge/ulb.mjs install-native-host --extension-id <your-32-char-id> --browser all
   ```
   Or target one browser explicitly: `--browser edge`, `--browser yandex`, `--browser brave`, `--browser arc`.

### 2. Firefox (128+)
1. Build: `npm run build && npm run build:firefox`
2. Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `dist-firefox/manifest.json`.
3. Connect the local agent vault (no Chrome extension ID needed):
   ```bash
   node dist-bridge/ulb.mjs install-native-host --browser firefox
   ```

### 3. Safari (macOS)
Safari requires WebExtensions to be wrapped inside a macOS `.app` bundle — end users never need Xcode:
- **Ready-made app from GitHub Releases (no Xcode required):**
  1. Download `Unshackled-LLM-Bridge-Safari-macOS-<version>.zip` from the latest GitHub Release (built automatically on macOS CI). Requires macOS 13+ with Safari 17+, on Apple silicon or Intel.
  2. Unzip and drag **Unshackled LLM Bridge.app** into `/Applications`, open it once.
  3. In Safari, enable **Safari → Settings → Extensions → Unshackled LLM Bridge** *(for ad-hoc community builds without a paid Apple Developer signature, tick **Safari → Develop → Allow Unsigned Extensions**; Safari resets this every time it quits, so tick it again after each restart)*.
- **Or build locally with Xcode:** `npm run build && npm run build:safari -- --xcode` → open `dist-safari-xcode/` → press **Run (⌘R)**.
- Note: Chrome's built-in on-device AI APIs (`Translator`, `Summarizer`) gracefully disable themselves in Edge/Yandex/Firefox/Safari; full transfer, trimming, portable memory, document extraction, parallel comparison, and BYO Anthropic summarization all work across every browser.
