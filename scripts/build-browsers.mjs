#!/usr/bin/env node
/**
 * Builds Firefox MV3 (`dist-firefox/`) and Safari WebExtension (`dist-safari/`)
 * packages from the already-built Chromium bundle (`dist/`).
 *
 * Chromium-family browsers (Chrome, Edge, Yandex, Brave, Arc, Vivaldi, Opera)
 * load `dist/` directly without conversion.
 *
 * Usage:
 *   node scripts/build-browsers.mjs firefox
 *   node scripts/build-browsers.mjs safari [--xcode]
 *   node scripts/build-browsers.mjs all
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';

const FIREFOX_ID = 'unshackled-llm-bridge@unshackled.local';
const root = process.cwd();
const srcDist = join(root, 'dist');

if (!existsSync(join(srcDist, 'manifest.json'))) {
  console.error('build-browsers: dist/manifest.json missing — run "npm run build" first.');
  process.exit(1);
}

const args = process.argv.slice(2);
const target = args[0] ?? 'all';
const runXcode = args.includes('--xcode');

function readBaseManifest() {
  return JSON.parse(readFileSync(join(srcDist, 'manifest.json'), 'utf8'));
}

function stripChromeOnlyWarKeys(manifest) {
  if (!Array.isArray(manifest.web_accessible_resources)) return;
  for (const entry of manifest.web_accessible_resources) {
    if (entry && typeof entry === 'object') delete entry.use_dynamic_url;
  }
}

function buildFirefox() {
  const out = join(root, 'dist-firefox');
  rmSync(out, { recursive: true, force: true });
  cpSync(srcDist, out, { recursive: true });

  const manifest = readBaseManifest();
  delete manifest.minimum_chrome_version;
  stripChromeOnlyWarKeys(manifest);
  manifest.permissions = (manifest.permissions ?? []).filter((p) => p !== 'sidePanel');

  const panelPath = manifest.side_panel?.default_path ?? 'src/views/sidepanel/index.html';
  delete manifest.side_panel;
  manifest.sidebar_action = {
    default_title: 'Unshackled LLM Bridge',
    default_panel: panelPath,
    default_icon: manifest.icons,
  };

  if (manifest.background?.service_worker) {
    manifest.background = {
      scripts: [manifest.background.service_worker],
      type: 'module',
    };
  }

  manifest.browser_specific_settings = {
    gecko: {
      id: FIREFOX_ID,
      strict_min_version: '128.0',
    },
  };

  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  validateManifest(manifest, 'firefox');
  console.log('build-browsers: built dist-firefox/ (Firefox 128+ MV3)');
}

function buildSafari() {
  const out = join(root, 'dist-safari');
  rmSync(out, { recursive: true, force: true });
  cpSync(srcDist, out, { recursive: true });

  const manifest = readBaseManifest();
  delete manifest.minimum_chrome_version;
  stripChromeOnlyWarKeys(manifest);
  manifest.permissions = (manifest.permissions ?? []).filter((p) => p !== 'sidePanel');
  if (Array.isArray(manifest.optional_permissions)) {
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (p) => p !== 'nativeMessaging',
    );
    if (manifest.optional_permissions.length === 0) delete manifest.optional_permissions;
  }

  const panelPath = manifest.side_panel?.default_path ?? 'src/views/sidepanel/index.html';
  delete manifest.side_panel;
  manifest.action = {
    ...(manifest.action ?? {}),
    default_popup: panelPath,
  };

  // Safari does not support `background.type: "module"` on service workers and
  // can block CRXJS's dynamic `import(chrome.runtime.getURL(...))` content
  // loader under strict page CSPs (e.g. chatgpt.com). Bundle both the
  // background script and the content script into classic IIFE files so Safari
  // runs the exact same native Fork bar, floating handle, dialog, and panel as Chrome.
  if (manifest.background?.service_worker) {
    const swFile = manifest.background.service_worker;
    delete manifest.background.type;
    buildSync({
      entryPoints: [join(srcDist, swFile)],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'safari17',
      outfile: join(out, swFile),
    });
  }

  const csLoader = manifest.content_scripts?.[0]?.js?.[0];
  if (csLoader) {
    const loaderSrc = readFileSync(join(srcDist, csLoader), 'utf8');
    const match = /getURL\("([^"]+)"\)/.exec(loaderSrc);
    if (match?.[1]) {
      buildSync({
        entryPoints: [join(srcDist, match[1])],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'safari17',
        define: { 'import.meta.url': '""' },
        outfile: join(out, 'content-script.js'),
      });
      manifest.content_scripts[0].js = ['content-script.js'];
    }
  }

  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  validateManifest(manifest, 'safari');
  console.log('build-browsers: built dist-safari/ (Safari WebExtension)');

  if (runXcode) {
    const xcodeOut = join(root, 'dist-safari-xcode');
    rmSync(xcodeOut, { recursive: true, force: true });
    execFileSync(
      '/usr/bin/xcrun',
      [
        'safari-web-extension-converter',
        out,
        '--macos-only',
        '--no-prompt',
        '--no-open',
        '--force',
        '--project-location',
        xcodeOut,
        '--app-name',
        'Unshackled LLM Bridge',
        '--bundle-identifier',
        'com.unshackled.Unshackled-LLM-Bridge',
      ],
      { stdio: 'inherit' },
    );
    console.log(`build-browsers: generated Safari Xcode project at ${xcodeOut}`);
  } else {
    console.log(
      '  To wrap into a Safari macOS app (requires Xcode): npm run build:safari -- --xcode',
    );
  }
}

function validateManifest(manifest, browser) {
  const errors = [];
  if (manifest.minimum_chrome_version) errors.push('minimum_chrome_version must be removed');
  if ((manifest.permissions ?? []).includes('sidePanel')) errors.push('sidePanel permission must be removed');
  if (JSON.stringify(manifest.web_accessible_resources ?? []).includes('use_dynamic_url')) {
    errors.push('use_dynamic_url is Chrome-only');
  }
  if (browser === 'firefox' && !manifest.browser_specific_settings?.gecko?.id) {
    errors.push('missing browser_specific_settings.gecko.id');
  }
  if (browser === 'safari' && (manifest.optional_permissions ?? []).includes('nativeMessaging')) {
    errors.push('Safari does not support Chrome optional_permissions.nativeMessaging');
  }
  if (browser === 'safari' && manifest.background?.type === 'module') {
    errors.push('Safari does not support background.type: "module"');
  }
  if (errors.length > 0) {
    console.error(`build-browsers: invalid ${browser} manifest: ${errors.join('; ')}`);
    process.exit(1);
  }
}

if (target === 'firefox') {
  buildFirefox();
} else if (target === 'safari') {
  buildSafari();
} else if (target === 'all') {
  buildFirefox();
  buildSafari();
} else {
  console.error(`build-browsers: unknown target "${target}". Use firefox, safari, or all.`);
  process.exit(1);
}
