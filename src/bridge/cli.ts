import { writeFileSync } from 'node:fs';
import { renderCapsule } from '@domain/bridge/capsule';
import type { SkillOrigin } from '@domain/bridge/skills';
import { distilMemory, draftProfileText } from '@domain/memory/distil';
import { asBridgeTarget, isSessionAgent, packSessionCapsule } from './handoff';
import {
  autoInstallBridge,
  installMcpConfig,
  installNativeHostManifest,
  isNativeHostBrowser,
  type McpInstallTarget,
  type NativeHostBrowser,
} from './install';
import { isLaunchableTarget, launchLocalTarget, type LaunchDeps } from './launcher';
import {
  discoverSessions,
  readSessionFile,
} from './sessions';
import { discoverSkills, findSkill, syncSkillToTarget } from './skills-fs';
import { createVaultStore, type VaultStore } from './store';

export interface CliContext {
  store: VaultStore;
  homeDir?: string;
  cwd: string;
  mcpScriptPath: string;
  nativeHostScriptPath?: string;
  launchDeps?: LaunchDeps;
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function parseArgs(argv: readonly string[]): { pos: string[]; flags: Record<string, string | boolean> } {
  const pos: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(token);
    }
  }
  return { pos, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

export function runCli(argv: readonly string[], partialCtx: Partial<CliContext> = {}): CliResult {
  const ctx: CliContext = {
    store: partialCtx.store ?? createVaultStore(),
    ...(partialCtx.homeDir ? { homeDir: partialCtx.homeDir } : {}),
    cwd: partialCtx.cwd ?? process.cwd(),
    mcpScriptPath: partialCtx.mcpScriptPath ?? 'dist-bridge/mcp.mjs',
    ...(partialCtx.nativeHostScriptPath ? { nativeHostScriptPath: partialCtx.nativeHostScriptPath } : {}),
    ...(partialCtx.launchDeps ? { launchDeps: partialCtx.launchDeps } : {}),
  };

  const { pos, flags } = parseArgs(argv);
  const cmd = pos[0] ?? 'help';

  switch (cmd) {
    case 'help':
    case '--help':
    case '-h':
      return { exitCode: 0, stdout: HELP_TEXT, stderr: '' };

    case 'setup':
      return { exitCode: 0, stdout: setupInstructions(ctx.mcpScriptPath), stderr: '' };

    case 'init': {
      const extId = strFlag(flags, 'extension-id') ?? pos[1];
      const hostScript =
        ctx.nativeHostScriptPath ?? ctx.mcpScriptPath.replace(/mcp\.mjs$/, 'native-host.mjs');
      try {
        const res = autoInstallBridge(ctx.mcpScriptPath, hostScript, {
          ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
          vaultRoot: ctx.store.root,
          ...(extId ? { extensionId: extId } : {}),
        });
        const lines: string[] = ['Unshackled LLM Bridge — local setup summary:'];
        if (res.mcpInstalled.length > 0) {
          for (const item of res.mcpInstalled) {
            lines.push(`  ✓ MCP installed for ${item.target}: ${item.configPath}`);
          }
        } else {
          lines.push('  • No local MCP clients detected (~/.gemini, ~/.codex, Claude Desktop, ~/.cursor).');
        }
        if (res.nativeHost) {
          lines.push(
            `  ✓ Browser Native Messaging installed for: ${res.nativeHost.browsers.join(', ')}`,
          );
        } else {
          lines.push(
            '  • Browser Native Messaging skipped (pass --extension-id <32-char-id> to connect Chrome/Edge/Yandex/Brave/Arc).',
          );
        }
        return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
      } catch (error) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `${error instanceof Error ? error.message : String(error)}\n`,
        };
      }
    }

    case 'install-mcp': {
      const targetArg = strFlag(flags, 'target') ?? pos[1];
      const valid: readonly McpInstallTarget[] = ['antigravity', 'codex', 'claude-desktop', 'cursor'];
      if (!targetArg || !(valid as readonly string[]).includes(targetArg)) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'Usage: ulb install-mcp --target <antigravity|codex|claude-desktop|cursor>\n',
        };
      }
      const res = installMcpConfig(targetArg as McpInstallTarget, ctx.mcpScriptPath, {
        ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
      });
      return {
        exitCode: 0,
        stdout: `Installed unshackled-bridge MCP for ${res.target} at ${res.configPath}\n`,
        stderr: '',
      };
    }

    case 'install-native-host': {
      const extId = strFlag(flags, 'extension-id') ?? pos[1];
      const browserArg = strFlag(flags, 'browser') ?? 'all';
      if (browserArg !== 'all' && !isNativeHostBrowser(browserArg)) {
        return {
          exitCode: 1,
          stdout: '',
          stderr:
            'Usage: ulb install-native-host [--extension-id <id>] [--browser <all|chrome|edge|yandex|brave|arc|vivaldi|opera|chromium|firefox>]\n',
        };
      }
      if (!extId && browserArg !== 'firefox') {
        return {
          exitCode: 1,
          stdout: '',
          stderr:
            'Usage: ulb install-native-host --extension-id <32-char-id> [--browser <all|chrome|edge|yandex|brave|arc|vivaldi|opera|chromium|firefox>]\n',
        };
      }
      try {
        const hostScript = ctx.nativeHostScriptPath ?? ctx.mcpScriptPath.replace(/mcp\.mjs$/, 'native-host.mjs');
        const res = installNativeHostManifest(extId, hostScript, {
          ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
          vaultRoot: ctx.store.root,
          browser: browserArg as NativeHostBrowser | 'all',
        });
        return {
          exitCode: 0,
          stdout: `Installed Native Messaging host for ${res.browsers.join(', ')} (${res.manifestPaths.join(', ')}; wrapper: ${res.wrapperPath})\n`,
          stderr: '',
        };
      } catch (error) {
        return { exitCode: 1, stdout: '', stderr: `${error instanceof Error ? error.message : String(error)}\n` };
      }
    }

    case 'sessions': {
      const agentArg = strFlag(flags, 'agent');
      const agent = agentArg ? (isSessionAgent(agentArg) ? agentArg : null) : undefined;
      if (agent === null) {
        return { exitCode: 1, stdout: '', stderr: `Unknown session agent: ${agentArg}\n` };
      }
      const limit = Number(strFlag(flags, 'limit') ?? '15') || 15;
      const cwd = strFlag(flags, 'cwd');
      const query = strFlag(flags, 'query');
      const items = discoverSessions({
        ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
        ...(agent ? { agent } : {}),
        ...(cwd ? { cwd } : {}),
        ...(query ? { query } : {}),
        limit,
      });
      if (items.length === 0) {
        return { exitCode: 0, stdout: 'No local agent sessions found.\n', stderr: '' };
      }
      const lines = items.map(
        (s) =>
          `${s.agent.padEnd(12)} ${s.sessionId.slice(0, 12)}  ${String(s.messageCount).padStart(3)} msgs  ${s.updatedAt.slice(0, 16)}  ${s.preview}`,
      );
      return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
    }

    case 'go':
    case 'switch': {
      // `ulb go <to>` (or 1-arg `ulb switch <to>`) auto-picks the newest local
      // agent session and launches the target app or web chatbot directly —
      // zero browser extension required!
      const isGo = cmd === 'go';
      if (!isGo && pos.length >= 3 && !isSessionAgent(pos[1])) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `Unknown source agent: ${pos[1]}. Expected one of: antigravity, codex, claude-code.\n`,
        };
      }
      const twoArgSwitch = pos.length >= 3 && isSessionAgent(pos[1]);
      const fromArg = twoArgSwitch ? pos[1] : strFlag(flags, 'from');
      const to = twoArgSwitch ? pos[2] : pos[1];
      if (!to || (fromArg && !isSessionAgent(fromArg))) {
        return {
          exitCode: 1,
          stdout: '',
          stderr:
            'Usage: ulb go <target> [--from <antigravity|codex|claude-code>] [--query <q>] [--skills a,b]\n' +
            '       ulb switch [from] <target> [--session <id>] [--query <q>] [--launch] [--out <file>]\n',
        };
      }
      const cwd = strFlag(flags, 'cwd') ?? ctx.cwd;
      const sessionId = strFlag(flags, 'session');
      const query = strFlag(flags, 'query');
      const skillNames = (strFlag(flags, 'skills') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const target = asBridgeTarget(to, 'chatgpt');
      const packed = packSessionCapsule({
        store: ctx.store,
        ...(fromArg && isSessionAgent(fromArg) ? { sourceAgent: fromArg } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(query ? { query } : {}),
        target,
        ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
        cwd,
        skillNames,
        trim: flags['trim'] !== false,
      });
      if (!packed) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `No local ${fromArg ?? 'agent'} session found.\n`,
        };
      }
      const { capsule, rendered } = packed;
      const outPath = strFlag(flags, 'out');
      if (outPath) {
        writeFileSync(outPath, rendered.text, 'utf8');
        return {
          exitCode: 0,
          stdout: `Saved capsule ${capsule.id} (~${rendered.estimatedTokens} tokens) and wrote handoff to ${outPath}\n`,
          stderr: '',
        };
      }
      const shouldLaunch = isGo || flags['launch'] === true;
      if (shouldLaunch && isLaunchableTarget(to)) {
        const res = launchLocalTarget(to, rendered.text, {
          handoffDir: ctx.store.root,
          ...(packed.cwd ? { cwd: packed.cwd } : {}),
          ...ctx.launchDeps,
        });
        const action = res.launched
          ? `Opened ${res.appName} with handoff on clipboard (⌘V to paste)`
          : `Copied handoff to clipboard (${res.handoffFile ?? '~/.unshackled/latest-handoff.md'})`;
        return {
          exitCode: 0,
          stdout: `Saved capsule ${capsule.id} (~${rendered.estimatedTokens} tokens). ${action}\n`,
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: rendered.text, stderr: '' };
    }

    case 'list': {
      const capsules = ctx.store.listCapsules(30);
      if (capsules.length === 0) return { exitCode: 0, stdout: 'No capsules saved yet.\n', stderr: '' };
      const lines = capsules.map(
        (c) => `${c.id}  ${c.source} -> ${c.target ?? '*'}  (${c.messages.length} msgs)  ${c.title}`,
      );
      return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
    }

    case 'pickup': {
      const capsuleId = pos[1];
      const target = asBridgeTarget(strFlag(flags, 'for'), 'antigravity');
      const capsule = capsuleId ? ctx.store.getCapsule(capsuleId) : ctx.store.latestCapsule(target);
      if (!capsule) {
        return { exitCode: 1, stdout: '', stderr: 'No matching capsule found.\n' };
      }
      const relay = flags['relay'] === true;
      const rendered = renderCapsule(capsule, { target, relay, trim: flags['trim'] !== false });
      if (relay && rendered.lastMessageIndex !== undefined) {
        ctx.store.markRelayed(capsule.id, target, rendered.lastMessageIndex);
      }
      return { exitCode: 0, stdout: rendered.text, stderr: '' };
    }

    case 'skills': {
      const sub = pos[1] ?? 'list';
      const origin = strFlag(flags, 'origin') as SkillOrigin | undefined;
      const discovery = {
        ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
        vaultRoot: ctx.store.root,
        cwd: strFlag(flags, 'cwd') ?? ctx.cwd,
        ...(origin ? { origin } : {}),
      };
      if (sub === 'list') {
        const list = discoverSkills(discovery);
        if (list.length === 0) return { exitCode: 0, stdout: 'No custom skills found.\n', stderr: '' };
        const lines = list.map((s) => `${s.name.padEnd(24)} [${s.origin}]  ${s.description}`);
        return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
      }
      const name = pos[2];
      if (!name) return { exitCode: 1, stdout: '', stderr: 'Usage: ulb skills <list|read|sync> [name]\n' };
      const skill = findSkill(name, discovery);
      if (!skill) return { exitCode: 1, stdout: '', stderr: `Skill not found: ${name}\n` };
      if (sub === 'read') {
        return { exitCode: 0, stdout: `# ${skill.name} (${skill.origin})\n\n${skill.body}\n`, stderr: '' };
      }
      if (sub === 'sync') {
        const to = strFlag(flags, 'to') as SkillOrigin | undefined;
        if (!to) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'Usage: ulb skills sync <name> --to <antigravity|codex|claude-code|shared|project> [--overwrite]\n',
          };
        }
        const res = syncSkillToTarget(skill, to, {
          ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
          vaultRoot: ctx.store.root,
          cwd: discovery.cwd,
          overwrite: flags['overwrite'] === true,
        });
        return {
          exitCode: res.written ? 0 : 1,
          stdout: res.written ? `Synced ${skill.name} (${skill.origin} -> ${to}) to ${res.targetPath}\n` : '',
          stderr: res.written ? '' : `Target already exists (pass --overwrite): ${res.targetPath}\n`,
        };
      }
      return { exitCode: 1, stdout: '', stderr: `Unknown skills subcommand: ${sub}\n` };
    }

    case 'memory': {
      const sub = pos[1] ?? 'get';
      if (sub === 'get') {
        return { exitCode: 0, stdout: `${ctx.store.getPersona() || '(No persona saved yet.)'}\n`, stderr: '' };
      }
      if (sub === 'set') {
        const text = pos.slice(2).join(' ').trim();
        if (!text) return { exitCode: 1, stdout: '', stderr: 'Usage: ulb memory set "<persona text>"\n' };
        ctx.store.setPersona(text);
        return { exitCode: 0, stdout: 'Saved portable persona.\n', stderr: '' };
      }
      if (sub === 'distil') {
        const discovered = discoverSessions({ ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}), limit: 30 });
        const conversations = discovered
          .map((s) => readSessionFile(s.agent, s.filePath, s.sessionId)?.conversation)
          .filter((c): c is NonNullable<typeof c> => Boolean(c));
        const draft = draftProfileText(distilMemory(conversations));
        return { exitCode: 0, stdout: `${draft || '(Not enough local sessions yet.)'}\n`, stderr: '' };
      }
      return { exitCode: 1, stdout: '', stderr: `Unknown memory subcommand: ${sub}\n` };
    }

    default:
      return { exitCode: 1, stdout: '', stderr: `Unknown command: ${cmd}\nRun "ulb help" for usage.\n` };
  }
}

export function setupInstructions(mcpScriptPath: string): string {
  return `# Unshackled LLM Bridge — MCP & Browser Bridge Setup (100% local, zero cloud)

Connect your local coding agents & browser extension to the same local vault (~/.unshackled/):

## 1. Antigravity (~/.gemini/config/mcp_config.json)
# Automatic:  node dist-bridge/ulb.mjs install-mcp --target antigravity
{
  "mcpServers": {
    "unshackled-bridge": {
      "command": "node",
      "args": ["${mcpScriptPath}"]
    }
  }
}

## 2. Codex CLI (~/.codex/config.toml)
# Automatic:  node dist-bridge/ulb.mjs install-mcp --target codex
[mcp_servers.unshackled-bridge]
command = "node"
args = ["${mcpScriptPath}"]

## 3. Claude Code (optional)
claude mcp add unshackled-bridge -- node "${mcpScriptPath}"

## 4. Browser Extension <-> Local Vault (bidirectional Web <-> Antigravity / Codex)
node dist-bridge/ulb.mjs install-native-host --extension-id <your-32-char-chrome-extension-id>
`;
}

const HELP_TEXT = `ulb — Unshackled LLM Bridge (Web <-> Local Agent CLI + MCP server)

Commands:
  ulb init [--extension-id <id>]              Auto-detect and configure all installed MCP agents & browsers in 1 step
  ulb setup                                   Print manual MCP & Native Messaging setup instructions
  ulb install-mcp --target <agent>            Install MCP config for antigravity, codex, claude-desktop, or cursor
  ulb install-native-host [--extension-id <id>] [--browser <all|chrome|edge|yandex|brave|arc|firefox>]
                                              Install Native Messaging host for Chrome, Edge, Yandex, Brave, Arc, Firefox
  ulb sessions [--agent <id>] [--query <q>]   List local Antigravity, Codex & Claude Code sessions
  ulb go <target> [--from <id>] [--query <q>] Transfer latest session straight to an app, agent, or web AI
  ulb switch [from] <to> [--query <q>] [--launch]  Pack/transfer a local session with git context
  ulb list                                    List saved handoff capsules
  ulb pickup [id] [--for <agent>] [--relay]   Render a capsule (or delta relay) for an agent
  ulb skills list|read|sync                   Discover, read, or sync custom skills across agents
  ulb memory [get|set|distil]                 Manage portable cross-agent persona & preferences
  ulb mcp                                     Start the MCP JSON-RPC 2.0 stdio server
`;
