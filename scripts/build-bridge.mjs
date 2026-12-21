import { chmodSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = `${root}dist-bridge`;
mkdirSync(outDir, { recursive: true });

const shared = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
  tsconfig: `${root}tsconfig.json`,
};

await Promise.all([
  build({ ...shared, entryPoints: [`${root}src/bridge/cli-entry.ts`], outfile: `${outDir}/ulb.mjs` }),
  build({ ...shared, entryPoints: [`${root}src/bridge/mcp-entry.ts`], outfile: `${outDir}/mcp.mjs` }),
  build({
    ...shared,
    entryPoints: [`${root}src/bridge/native-host-entry.ts`],
    outfile: `${outDir}/native-host.mjs`,
  }),
]);

chmodSync(`${outDir}/ulb.mjs`, 0o755);
chmodSync(`${outDir}/mcp.mjs`, 0o755);
chmodSync(`${outDir}/native-host.mjs`, 0o755);
console.log('build-bridge: built dist-bridge/ulb.mjs, mcp.mjs, and native-host.mjs');
