import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Safe, idempotent local config installers for MCP clients (Antigravity,
 * Codex CLI, Claude Desktop, Cursor) and Chrome Native Messaging Hosts.
 *
 * Always merges into existing config files without clobbering other servers.
 */
export type McpInstallTarget = 'antigravity' | 'codex' | 'claude-desktop' | 'cursor';

export const MCP_SERVER_NAME = 'unshackled-bridge';
export const NATIVE_HOST_NAME = 'com.unshackled.llm_bridge';
export const FIREFOX_ADDON_ID = 'unshackled-llm-bridge@unshackled.local';

export const NATIVE_HOST_BROWSERS = [
  'chrome',
  'edge',
  'yandex',
  'brave',
  'arc',
  'vivaldi',
  'opera',
  'chromium',
  'firefox',
] as const;

export type NativeHostBrowser = (typeof NATIVE_HOST_BROWSERS)[number];

export function isNativeHostBrowser(value: unknown): value is NativeHostBrowser {
  return typeof value === 'string' && (NATIVE_HOST_BROWSERS as readonly string[]).includes(value);
}

export interface InstallMcpResult {
  target: McpInstallTarget;
  configPath: string;
  updated: boolean;
}

export function mcpConfigPathFor(
  target: McpInstallTarget,
  options: { homeDir?: string; platform?: NodeJS.Platform } = {},
): string {
  const home = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;
  switch (target) {
    case 'antigravity':
      // Official global Antigravity MCP location (~/.gemini/config/mcp_config.json).
      return join(home, '.gemini', 'config', 'mcp_config.json');
    case 'codex':
      return join(home, '.codex', 'config.toml');
    case 'cursor':
      return join(home, '.cursor', 'mcp.json');
    case 'claude-desktop':
      if (platform === 'darwin') {
        return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      }
      return join(home, '.config', 'Claude', 'claude_desktop_config.json');
  }
}

export function installMcpConfig(
  target: McpInstallTarget,
  mcpScriptPath: string,
  options: { homeDir?: string; platform?: NodeJS.Platform; nodePath?: string } = {},
): InstallMcpResult {
  const configPath = mcpConfigPathFor(target, options);
  const command = options.nodePath ?? process.execPath;
  mkdirSync(dirname(configPath), { recursive: true });

  if (target === 'codex') {
    const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    const sectionHeader = `[mcp_servers.${MCP_SERVER_NAME}]`;
    const block = [
      sectionHeader,
      `command = ${JSON.stringify(command)}`,
      `args = [${JSON.stringify(mcpScriptPath)}]`,
      '',
    ].join('\n');

    if (existing.includes(sectionHeader)) {
      const replaced = existing.replace(
        new RegExp(`\\[mcp_servers\\.${MCP_SERVER_NAME}\\][\\s\\S]*?(?=\\n\\[|$)`),
        block.trimEnd(),
      );
      writeFileSync(configPath, replaced.endsWith('\n') ? replaced : `${replaced}\n`, 'utf8');
    } else {
      const prefix = existing.trimEnd() ? `${existing.trimEnd()}\n\n` : '';
      writeFileSync(configPath, `${prefix}${block}`, 'utf8');
    }
    return { target, configPath, updated: true };
  }

  let parsed: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, 'utf8').trim();
    if (raw) {
      const loaded: unknown = JSON.parse(raw);
      if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
        parsed = loaded as Record<string, unknown>;
      }
    }
  }
  const existingServers =
    parsed['mcpServers'] && typeof parsed['mcpServers'] === 'object' && !Array.isArray(parsed['mcpServers'])
      ? (parsed['mcpServers'] as Record<string, unknown>)
      : {};
  parsed['mcpServers'] = {
    ...existingServers,
    [MCP_SERVER_NAME]: {
      command,
      args: [mcpScriptPath],
    },
  };
  writeFileSync(configPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  return { target, configPath, updated: true };
}

export interface InstallNativeHostResult {
  manifestPath: string;
  manifestPaths: string[];
  browsers: NativeHostBrowser[];
  wrapperPath: string;
  extensionId?: string;
}

const MAC_NATIVE_HOST_DIRS: Record<NativeHostBrowser, string[]> = {
  chrome: ['Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts'],
  edge: ['Library', 'Application Support', 'Microsoft Edge', 'NativeMessagingHosts'],
  yandex: ['Library', 'Application Support', 'Yandex', 'YandexBrowser', 'NativeMessagingHosts'],
  brave: ['Library', 'Application Support', 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'],
  arc: ['Library', 'Application Support', 'Arc', 'User Data', 'NativeMessagingHosts'],
  vivaldi: ['Library', 'Application Support', 'Vivaldi', 'NativeMessagingHosts'],
  opera: ['Library', 'Application Support', 'com.operasoftware.Opera', 'NativeMessagingHosts'],
  chromium: ['Library', 'Application Support', 'Chromium', 'NativeMessagingHosts'],
  firefox: ['Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts'],
};

const LINUX_NATIVE_HOST_DIRS: Record<NativeHostBrowser, string[]> = {
  chrome: ['.config', 'google-chrome', 'NativeMessagingHosts'],
  edge: ['.config', 'microsoft-edge', 'NativeMessagingHosts'],
  yandex: ['.config', 'yandex-browser', 'NativeMessagingHosts'],
  brave: ['.config', 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'],
  arc: ['.config', 'arc', 'NativeMessagingHosts'],
  vivaldi: ['.config', 'vivaldi', 'NativeMessagingHosts'],
  opera: ['.config', 'opera', 'NativeMessagingHosts'],
  chromium: ['.config', 'chromium', 'NativeMessagingHosts'],
  firefox: ['.mozilla', 'native-messaging-hosts'],
};

export function nativeHostManifestPath(
  options: { homeDir?: string; platform?: NodeJS.Platform; browser?: NativeHostBrowser } = {},
): string {
  const home = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;
  const browser = options.browser ?? 'chrome';
  const segments =
    platform === 'darwin' ? MAC_NATIVE_HOST_DIRS[browser] : LINUX_NATIVE_HOST_DIRS[browser];
  return join(home, ...segments, `${NATIVE_HOST_NAME}.json`);
}

function shellSingleQuote(value: string): string {
  if (/[\0\r\n]/.test(value)) {
    throw new Error('Path contains control characters and cannot be written to shell wrapper.');
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Installs the Native Messaging Host manifest + executable wrapper for Chrome,
 * Edge, Yandex, Brave, Arc, Vivaldi, Opera, Chromium, and/or Firefox so any
 * supported browser extension can talk directly to `~/.unshackled/` with zero server.
 *
 * When `browser` is `'all'`, installs into Chrome plus every other supported
 * browser whose profile directory already exists on this machine.
 */
export function installNativeHostManifest(
  extensionId: string | undefined,
  nativeHostScriptPath: string,
  options: {
    homeDir?: string;
    vaultRoot?: string;
    platform?: NodeJS.Platform;
    nodePath?: string;
    browser?: NativeHostBrowser | 'all';
  } = {},
): InstallNativeHostResult {
  const home = options.homeDir ?? homedir();
  const vaultRoot = options.vaultRoot ?? join(home, '.unshackled');
  const nodePath = options.nodePath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const requested = options.browser ?? 'chrome';

  let targets: NativeHostBrowser[];
  if (requested === 'all') {
    targets = NATIVE_HOST_BROWSERS.filter((b) => {
      if (b === 'chrome') return Boolean(extensionId?.trim());
      if (b === 'firefox') {
        return existsSync(dirname(dirname(nativeHostManifestPath({ homeDir: home, platform, browser: b }))));
      }
      if (!extensionId?.trim()) return false;
      return existsSync(dirname(dirname(nativeHostManifestPath({ homeDir: home, platform, browser: b }))));
    });
    if (targets.length === 0) targets = extensionId?.trim() ? ['chrome'] : ['firefox'];
  } else {
    targets = [requested];
  }

  const needsChromeId = targets.some((b) => b !== 'firefox');
  const cleanId = extensionId?.trim().toLowerCase() ?? '';
  if (needsChromeId && !/^[a-p]{32}$/.test(cleanId)) {
    throw new Error('Extension ID must be a 32-character Chrome extension ID (a-p).');
  }

  // Chrome/Edge/Yandex/Firefox launch hosts with a minimal PATH and no LANG/LC_ALL;
  // exporting UTF-8 prevents macOS pbcopy MacRoman mojibake, and single-quoting
  // prevents POSIX shell expansion on paths with `$` or `` ` ``.
  const wrapperPath = join(vaultRoot, 'native-host.sh');
  mkdirSync(dirname(wrapperPath), { recursive: true, mode: 0o700 });
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexport LANG=en_US.UTF-8\nexport LC_ALL=en_US.UTF-8\nexec ${shellSingleQuote(nodePath)} ${shellSingleQuote(nativeHostScriptPath)} "$@"\n`,
    { encoding: 'utf8', mode: 0o700 },
  );
  chmodSync(wrapperPath, 0o700);

  const manifestPaths: string[] = [];
  for (const browser of targets) {
    const manifestPath = nativeHostManifestPath({ homeDir: home, platform, browser });
    mkdirSync(dirname(manifestPath), { recursive: true });
    const manifest =
      browser === 'firefox'
        ? {
            name: NATIVE_HOST_NAME,
            description: 'Unshackled LLM Bridge local vault & cross-agent sync host',
            path: wrapperPath,
            type: 'stdio',
            allowed_extensions: [FIREFOX_ADDON_ID],
          }
        : {
            name: NATIVE_HOST_NAME,
            description: 'Unshackled LLM Bridge local vault & cross-agent sync host',
            path: wrapperPath,
            type: 'stdio',
            allowed_origins: [`chrome-extension://${cleanId}/`],
          };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    manifestPaths.push(manifestPath);
  }

  return {
    manifestPath: manifestPaths[0]!,
    manifestPaths,
    browsers: targets,
    wrapperPath,
    ...(cleanId ? { extensionId: cleanId } : {}),
  };
}

export interface AutoInitResult {
  mcpInstalled: InstallMcpResult[];
  nativeHost?: InstallNativeHostResult;
}

const ALL_MCP_TARGETS: readonly McpInstallTarget[] = [
  'antigravity',
  'codex',
  'claude-desktop',
  'cursor',
];

/**
 * Zero-friction 1-command onboarding (`ulb init`): detects every installed MCP
 * client on this machine (`antigravity`, `codex`, `claude-desktop`, `cursor`),
 * registers `unshackled-bridge` in all of them without clobbering existing
 * servers, and wires Native Messaging for every detected browser when an
 * extension ID (or Firefox) is available.
 */
export function autoInstallBridge(
  mcpScriptPath: string,
  nativeHostScriptPath: string,
  options: {
    homeDir?: string;
    vaultRoot?: string;
    platform?: NodeJS.Platform;
    nodePath?: string;
    extensionId?: string;
  } = {},
): AutoInitResult {
  const home = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;

  const detectedMcp = ALL_MCP_TARGETS.filter((target) => {
    const cfgPath = mcpConfigPathFor(target, { homeDir: home, platform });
    // Antigravity stores global config in ~/.gemini/config/; detect via ~/.gemini.
    const probeDir = target === 'antigravity' ? join(home, '.gemini') : dirname(cfgPath);
    return existsSync(probeDir);
  });

  const mcpInstalled = detectedMcp.map((target) =>
    installMcpConfig(target, mcpScriptPath, {
      homeDir: home,
      platform,
      ...(options.nodePath ? { nodePath: options.nodePath } : {}),
    }),
  );

  const firefoxRoot = dirname(
    dirname(nativeHostManifestPath({ homeDir: home, platform, browser: 'firefox' })),
  );
  const shouldInstallNative = Boolean(options.extensionId?.trim()) || existsSync(firefoxRoot);
  const nativeHost = shouldInstallNative
    ? installNativeHostManifest(options.extensionId, nativeHostScriptPath, {
        homeDir: home,
        ...(options.vaultRoot ? { vaultRoot: options.vaultRoot } : {}),
        platform,
        ...(options.nodePath ? { nodePath: options.nodePath } : {}),
        browser: 'all',
      })
    : undefined;

  return {
    mcpInstalled,
    ...(nativeHost ? { nativeHost } : {}),
  };
}
