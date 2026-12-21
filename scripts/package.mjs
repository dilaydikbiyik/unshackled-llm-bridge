#!/usr/bin/env node
/**
 * Builds clean, store-ready release zips for all browser families:
 *   - release/unshackled-llm-bridge-chromium-<ver>.zip (Chrome, Edge, Yandex, Brave, Arc, Opera)
 *   - release/unshackled-llm-bridge-firefox-<ver>.zip  (Firefox 128+ AMO)
 *   - release/unshackled-llm-bridge-safari-<ver>.zip   (Safari WebExtension source for Xcode)
 *
 * Refuses to package stale builds, version mismatches, source maps, or
 * unreachable optional-host web_accessible_resources.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const dist = join(root, 'dist');
const out = join(root, 'release');

const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exit(1);
};

if (!existsSync(dist)) fail('dist/ is missing — run `npm run build` first.');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));

if (manifest.version !== pkg.version) {
  fail(`dist/manifest.json is version ${manifest.version}, package.json is ${pkg.version} — rebuild.`);
}

const optionalHosts = manifest.optional_host_permissions ?? [];
const reachable = new Set((manifest.web_accessible_resources ?? []).flatMap((entry) => entry.matches ?? []));
const unreachable = optionalHosts.filter((host) => !reachable.has(host));
if (unreachable.length > 0) {
  fail(`the content script cannot load on sites users add: ${unreachable.join(', ')} — run npm run build`);
}

const maps = execFileSync('find', [dist, '-name', '*.map']).toString().trim();
if (maps) fail(`source maps in dist/:\n${maps}`);

// Ensure dist-firefox/ and dist-safari/ are freshly generated from dist/.
execFileSync(process.execPath, [join(root, 'scripts', 'build-browsers.mjs'), 'all'], {
  stdio: 'inherit',
});

mkdirSync(out, { recursive: true });

const bundles = [
  { name: 'chromium', dir: dist },
  { name: 'firefox', dir: join(root, 'dist-firefox') },
  { name: 'safari', dir: join(root, 'dist-safari') },
];

for (const bundle of bundles) {
  const zip = join(out, `unshackled-llm-bridge-${bundle.name}-${pkg.version}.zip`);
  rmSync(zip, { force: true });
  execFileSync('zip', ['-qrX', zip, '.'], { cwd: bundle.dir });
  const size = execFileSync('du', ['-h', zip]).toString().split('\t')[0];
  console.log(`✓ ${zip} (${size})`);
}
