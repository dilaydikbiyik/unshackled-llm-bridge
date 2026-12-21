import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  agentInfo,
  isAgentId,
  launchableAgents,
  type AgentId,
  type LocalTargetKind,
} from '@domain/bridge/agents';
import { isPlatformId, platformInfo, type PlatformId } from '@domain/platforms';

/**
 * Universal local & web target launcher + detector.
 *
 * - Detects installed desktop AI apps (in both `/Applications` and
 *   `~/Applications`, including both Antigravity standalone App and Antigravity
 *   IDE) and CLI coding agents (`codex`, `claude`, `gemini`).
 * - Launches local apps, CLI agents, arbitrary apps (`app:<Name>`), OR web
 *   chatbots (`chatgpt`, `claude`, `gemini`, `deepseek`, `site:<host>`)
 *   directly from an agent/terminal without needing the Chrome extension open!
 * - Always writes private files (`0700`/`0600`), enforces UTF-8 on `pbcopy`,
 *   passes Terminal commands via `osascript` argv (zero AppleScript injection),
 *   and strictly keeps "the user always presses send" (ADR-006).
 */
export type LaunchableTarget = AgentId | PlatformId | `app:${string}`;

export interface DetectedLocalTarget {
  id: string;
  label: string;
  kind: LocalTargetKind;
  format: 'xml' | 'markdown';
  installed: boolean;
  /** Exact detected macOS app name or CLI binary when installed. */
  detectedAs?: string;
}

export interface LaunchResult {
  copied: boolean;
  launched: boolean;
  appName: string;
  handoffFile?: string;
  url?: string;
}

export interface LaunchDeps {
  platform?: NodeJS.Platform;
  homeDir?: string;
  copyToClipboard?: (text: string) => boolean;
  openApp?: (candidates: readonly string[]) => string | null;
  openUrl?: (url: string) => boolean;
  openCliTerminal?: (bin: string, handoffFile: string, cwd?: string) => boolean;
  /** Backwards-compatible seam for Codex terminal tests. */
  openCodexTerminal?: (handoffFile: string, cwd?: string) => boolean;
  findAppBundle?: (name: string) => string | null;
  findCliBinary?: (bin: string) => string | null;
  handoffDir?: string;
  cwd?: string;
}

/** Rejects flag injection (`-foo`), path traversal (`..`, `/`), and control chars. */
const SAFE_APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$/;
const ALLOWED_CLI_BINS = new Set(['codex', 'claude', 'gemini']);

export function isSafeAppName(name: string): boolean {
  return SAFE_APP_NAME.test(name) && !name.includes('..');
}

/** Only https:// (or http://localhost / http://127.0.0.1) may ever be handed to OS `open`. */
export function safeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed.href;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function isLaunchableTarget(value: unknown): value is LaunchableTarget {
  if (typeof value !== 'string') return false;
  if (value.startsWith('app:')) return isSafeAppName(value.slice(4).trim());
  if (isPlatformId(value)) return true;
  return isAgentId(value) && agentInfo(value).launchable;
}

/**
 * Detects which local AI desktop apps and CLI coding agents are installed on
 * this machine, returning installed targets first and the universal clipboard
 * target last so UI dropdowns adapt transparently to any user's setup.
 */
export function detectLocalTargets(deps: LaunchDeps = {}): DetectedLocalTarget[] {
  const platform = deps.platform ?? process.platform;
  const home = deps.homeDir ?? homedir();
  const findApp = deps.findAppBundle ?? ((name) => defaultFindAppBundle(name, platform, home));
  const findBin = deps.findCliBinary ?? ((bin) => defaultFindCliBinary(bin, home));

  const detected: DetectedLocalTarget[] = launchableAgents().map((agent) => {
    const kind = agent.kind ?? 'universal';
    if (kind === 'universal') {
      return {
        id: agent.id,
        label: agent.label,
        kind,
        format: agent.format,
        installed: true,
      };
    }

    // Match the primary edition strictly during detection so Antigravity (App)
    // and Antigravity IDE are reported accurately when only one is installed.
    const primaryApps =
      agent.id === 'antigravity'
        ? ['Antigravity']
        : agent.id === 'antigravity-ide'
          ? ['Antigravity IDE']
          : (agent.macApps ?? []);

    for (const appName of primaryApps) {
      if (findApp(appName)) {
        return {
          id: agent.id,
          label: agent.label,
          kind,
          format: agent.format,
          installed: true,
          detectedAs: appName,
        };
      }
    }

    for (const bin of agent.cliBins ?? []) {
      if (findBin(bin)) {
        return {
          id: agent.id,
          label: agent.label,
          kind,
          format: agent.format,
          installed: true,
          detectedAs: bin,
        };
      }
    }

    return {
      id: agent.id,
      label: agent.label,
      kind,
      format: agent.format,
      installed: false,
    };
  });

  const concrete = detected.filter((t) => t.kind !== 'universal');
  const universal = detected.filter((t) => t.kind === 'universal');
  return [
    ...concrete.filter((t) => t.installed),
    ...concrete.filter((t) => !t.installed),
    ...universal,
  ];
}

export function launchLocalTarget(
  target: LaunchableTarget,
  text: string,
  deps: LaunchDeps = {},
): LaunchResult {
  const platform = deps.platform ?? process.platform;
  const home = deps.homeDir ?? homedir();
  const copy = deps.copyToClipboard ?? ((s) => defaultCopyToClipboard(s, platform));
  const findApp = deps.findAppBundle ?? ((name) => defaultFindAppBundle(name, platform, home));
  const findBin = deps.findCliBinary ?? ((bin) => defaultFindCliBinary(bin, home));
  const openApp = deps.openApp ?? ((names) => defaultOpenMacApp(names, platform, findApp));
  const openUrl = deps.openUrl ?? ((url) => defaultOpenExternalUrl(url, platform));
  const openCli =
    deps.openCliTerminal ??
    ((bin, file, cwd) => {
      if (bin === 'codex' && deps.openCodexTerminal) return deps.openCodexTerminal(file, cwd);
      return defaultOpenCliTerminal(bin, file, platform, findBin, cwd);
    });

  const copied = copy(text);
  let handoffFile: string | undefined;
  if (deps.handoffDir) {
    mkdirSync(deps.handoffDir, { recursive: true, mode: 0o700 });
    handoffFile = join(deps.handoffDir, 'latest-handoff.md');
    writeFileSync(handoffFile, text, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(handoffFile, 0o600);
    } catch {
      // Ignore on filesystems without POSIX permissions.
    }
  }

  // Arbitrary desktop app: `app:LM Studio`, `app:Zed`, etc.
  if (target.startsWith('app:')) {
    const appName = target.slice(4).trim();
    if (!isSafeAppName(appName)) {
      return { copied, launched: false, appName: 'invalid-app', ...(handoffFile ? { handoffFile } : {}) };
    }
    const opened = openApp([appName]);
    return {
      copied,
      launched: opened !== null,
      appName: opened ?? appName,
      ...(handoffFile ? { handoffFile } : {}),
    };
  }

  // Web chatbot target opened directly in the default browser (zero extension required!).
  if (!isAgentId(target) || (target === 'deepseek' && isPlatformId(target))) {
    if (isPlatformId(target)) {
      const info = platformInfo(target);
      const safeUrl = safeExternalUrl(info.newChatUrl);
      const launched = safeUrl ? openUrl(safeUrl) : false;
      return {
        copied,
        launched,
        appName: info.label,
        ...(handoffFile ? { handoffFile } : {}),
        ...(safeUrl ? { url: safeUrl } : {}),
      };
    }
    return { copied, launched: false, appName: String(target), ...(handoffFile ? { handoffFile } : {}) };
  }

  const info = agentInfo(target);
  if (info.kind === 'universal') {
    return { copied, launched: false, appName: info.label, ...(handoffFile ? { handoffFile } : {}) };
  }

  // Desktop app first (also covers Codex.app when installed alongside CLI).
  if (info.macApps?.length) {
    const installedCandidates = info.macApps.filter((name) => findApp(name) !== null);
    const candidatesToTry =
      info.kind === 'desktop-app'
        ? [...installedCandidates, ...info.macApps.filter((n) => !installedCandidates.includes(n))]
        : installedCandidates;
    if (candidatesToTry.length > 0) {
      const opened = openApp(candidatesToTry);
      if (opened) {
        return {
          copied,
          launched: true,
          appName: opened,
          ...(handoffFile ? { handoffFile } : {}),
        };
      }
    }
  }

  // CLI coding agent fallback (codex, claude, gemini).
  if (info.cliBins?.length && handoffFile) {
    for (const bin of info.cliBins) {
      if (openCli(bin, handoffFile, deps.cwd)) {
        return {
          copied,
          launched: true,
          appName: info.label,
          handoffFile,
        };
      }
    }
  }

  return {
    copied,
    launched: false,
    appName: info.label,
    ...(handoffFile ? { handoffFile } : {}),
  };
}

const UTF8_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  LC_CTYPE: 'UTF-8',
};

function defaultCopyToClipboard(text: string, platform: NodeJS.Platform): boolean {
  const tryCmd = (cmd: string, args: string[]): boolean => {
    try {
      // Chrome spawns native messaging hosts without LANG/LC_ALL; without a
      // UTF-8 locale macOS pbcopy decodes stdin as MacRoman, corrupting curly
      // quotes, €, and Turkish characters into mojibake.
      execFileSync(cmd, args, {
        input: Buffer.from(text, 'utf8'),
        env: UTF8_ENV,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 3000,
      });
      return true;
    } catch {
      return false;
    }
  };
  if (platform === 'darwin') return tryCmd('/usr/bin/pbcopy', []);
  return tryCmd('wl-copy', []) || tryCmd('xclip', ['-selection', 'clipboard']);
}

function defaultFindAppBundle(
  name: string,
  platform: NodeJS.Platform,
  home: string,
): string | null {
  if (platform !== 'darwin' || !isSafeAppName(name)) return null;
  const locations = [
    join('/Applications', `${name}.app`),
    join(home, 'Applications', `${name}.app`),
  ];
  return locations.find((p) => existsSync(p)) ?? null;
}

function defaultFindCliBinary(bin: string, home: string): string | null {
  if (!ALLOWED_CLI_BINS.has(bin)) return null;
  const candidates = [
    join('/opt/homebrew/bin', bin),
    join('/usr/local/bin', bin),
    join(home, '.local', 'bin', bin),
    join(home, '.antigravity', 'antigravity', 'bin', bin),
    join(home, '.antigravity-ide', 'antigravity-ide', 'bin', bin),
  ];
  const direct = candidates.find((p) => existsSync(p));
  if (direct) return direct;
  try {
    const out = execFileSync('/usr/bin/which', [bin], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function defaultOpenMacApp(
  candidates: readonly string[],
  platform: NodeJS.Platform,
  findApp: (name: string) => string | null,
): string | null {
  if (platform !== 'darwin') return null;
  for (const name of candidates) {
    if (!isSafeAppName(name)) continue;
    const bundlePath = findApp(name);
    const args = bundlePath ? [bundlePath] : ['-a', name];
    try {
      execFileSync('/usr/bin/open', args, { stdio: 'ignore', timeout: 3000 });
      return name;
    } catch {
      // Try next app name candidate.
    }
  }
  return null;
}

function defaultOpenExternalUrl(url: string, platform: NodeJS.Platform): boolean {
  const safe = safeExternalUrl(url);
  if (!safe) return false;
  try {
    if (platform === 'darwin') {
      execFileSync('/usr/bin/open', [safe], { stdio: 'ignore', timeout: 3000 });
      return true;
    }
    if (platform === 'linux') {
      execFileSync('xdg-open', [safe], { stdio: 'ignore', timeout: 3000 });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function shellQuote(value: string): string | null {
  if (/[\0\r\n]/.test(value)) return null;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Builds the shell line passed via `osascript` `argv` — exported so tests can
 * verify that control characters, quotes, and backslashes never break quoting.
 */
export function buildSafeTerminalCommand(
  binPath: string,
  handoffFile: string,
  cwd?: string,
): string | null {
  const quotedBin = shellQuote(binPath);
  const quotedFile = shellQuote(handoffFile);
  if (!quotedBin || !quotedFile) return null;

  let cdPrefix = '';
  if (cwd) {
    const quotedCwd = shellQuote(cwd);
    if (!quotedCwd) return null;
    try {
      if (!statSync(cwd).isDirectory()) return null;
    } catch {
      return null;
    }
    cdPrefix = `cd ${quotedCwd} && `;
  }
  return `${cdPrefix}printf '%s\\n' ${quotedFile} && ${quotedBin}`;
}

function defaultOpenCliTerminal(
  bin: string,
  handoffFile: string,
  platform: NodeJS.Platform,
  findBin: (name: string) => string | null,
  cwd?: string,
): boolean {
  if (platform !== 'darwin' || !ALLOWED_CLI_BINS.has(bin)) return false;
  const binPath = findBin(bin);
  if (!binPath) return false;
  const command = buildSafeTerminalCommand(binPath, handoffFile, cwd);
  if (!command) return false;
  try {
    // Pass the shell command as an argv parameter (`item 1 of argv`) rather than
    // interpolating into AppleScript source — structurally eliminates AppleScript injection.
    const child = spawn(
      '/usr/bin/osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'tell application "Terminal"',
        '-e',
        'activate',
        '-e',
        'do script (item 1 of argv)',
        '-e',
        'end tell',
        '-e',
        'end run',
        '--',
        command,
      ],
      { detached: true, stdio: 'ignore' },
    );
    child.unref();
    return true;
  } catch {
    return false;
  }
}
