import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli';
import { installMcpConfig, installNativeHostManifest, MCP_SERVER_NAME } from './install';
import {
  buildSafeTerminalCommand,
  detectLocalTargets,
  isLaunchableTarget,
  isSafeAppName,
  launchLocalTarget,
  safeExternalUrl,
} from './launcher';
import { handleJsonRpc } from './mcp-server';
import { encodeNativeFrame, handleNativeMessage, startNativeHost } from './native-host';
import { createVaultStore } from './store';

describe('MCP & Native Messaging installers', () => {
  let root: string;
  let home: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ulb-install-test-'));
    home = join(root, 'home');
    mkdirSync(home, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('merges unshackled-bridge into Antigravity mcp_config.json without clobbering existing servers', () => {
    const cfgDir = join(home, '.gemini', 'config');
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(
      join(cfgDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }),
    );

    const res = installMcpConfig('antigravity', '/abs/mcp.mjs', { homeDir: home, nodePath: '/usr/bin/node' });
    const saved = JSON.parse(readFileSync(res.configPath, 'utf8')) as {
      mcpServers: Record<string, { command: string; args?: string[] }>;
    };
    expect(saved.mcpServers['existing']).toEqual({ command: 'echo' });
    expect(saved.mcpServers[MCP_SERVER_NAME]).toEqual({ command: '/usr/bin/node', args: ['/abs/mcp.mjs'] });
  });

  it('installs and idempotently updates Codex config.toml, Claude Desktop, and Cursor configs', () => {
    const first = installMcpConfig('codex', '/abs/mcp.mjs', { homeDir: home, nodePath: '/usr/bin/node' });
    const second = installMcpConfig('codex', '/new/mcp.mjs', { homeDir: home, nodePath: '/usr/bin/node' });
    const toml = readFileSync(second.configPath, 'utf8');
    expect(first.configPath).toBe(second.configPath);
    expect(toml.match(/\[mcp_servers\.unshackled-bridge\]/g)).toHaveLength(1);
    expect(toml).toContain('/new/mcp.mjs');

    const cd = installMcpConfig('claude-desktop', '/abs/mcp.mjs', {
      homeDir: home,
      platform: 'darwin',
      nodePath: '/usr/bin/node',
    });
    expect(cd.configPath).toContain('Library/Application Support/Claude/claude_desktop_config.json');

    const cdLinux = installMcpConfig('claude-desktop', '/abs/mcp.mjs', {
      homeDir: home,
      platform: 'linux',
      nodePath: '/usr/bin/node',
    });
    expect(cdLinux.configPath).toContain('.config/Claude/claude_desktop_config.json');

    const cursor = installMcpConfig('cursor', '/abs/mcp.mjs', { homeDir: home, nodePath: '/usr/bin/node' });
    expect(cursor.configPath).toContain('.cursor/mcp.json');
  });

  it('installs Chrome Native Messaging manifest and executable wrapper, rejecting bad extension IDs', () => {
    const validId = 'a'.repeat(32);
    const res = installNativeHostManifest(validId, '/abs/native-host.mjs', {
      homeDir: home,
      vaultRoot: join(root, 'vault'),
      platform: 'darwin',
      nodePath: '/usr/bin/node',
    });
    const manifest = JSON.parse(readFileSync(res.manifestPath, 'utf8')) as {
      name: string;
      path: string;
      allowed_origins: string[];
    };
    expect(manifest.name).toBe('com.unshackled.llm_bridge');
    expect(manifest.path).toBe(res.wrapperPath);
    expect(manifest.allowed_origins).toEqual([`chrome-extension://${validId}/`]);
    const wrapper = readFileSync(res.wrapperPath, 'utf8');
    expect(wrapper).toContain('/abs/native-host.mjs');
    expect(wrapper).toContain('export LANG=en_US.UTF-8');
    expect(wrapper).toContain('export LC_ALL=en_US.UTF-8');

    expect(() => installNativeHostManifest('not-an-id', '/abs/native-host.mjs', { homeDir: home })).toThrow(
      /32-character/,
    );

    // Multi-browser installation: Edge, Yandex, Firefox (allowed_extensions), and `all` auto-detection.
    const edge = installNativeHostManifest(validId, '/abs/native-host.mjs', {
      homeDir: home,
      vaultRoot: join(root, 'vault'),
      platform: 'darwin',
      browser: 'edge',
      nodePath: '/usr/bin/node',
    });
    expect(edge.manifestPath).toContain('Microsoft Edge/NativeMessagingHosts');

    const yandex = installNativeHostManifest(validId, '/abs/native-host.mjs', {
      homeDir: home,
      vaultRoot: join(root, 'vault'),
      platform: 'darwin',
      browser: 'yandex',
      nodePath: '/usr/bin/node',
    });
    expect(yandex.manifestPath).toContain('Yandex/YandexBrowser/NativeMessagingHosts');

    const firefox = installNativeHostManifest(undefined, '/abs/native-host.mjs', {
      homeDir: home,
      vaultRoot: join(root, 'vault'),
      platform: 'linux',
      browser: 'firefox',
      nodePath: '/usr/bin/node',
    });
    const ffManifest = JSON.parse(readFileSync(firefox.manifestPath, 'utf8')) as {
      allowed_extensions: string[];
    };
    expect(firefox.manifestPath).toContain('.mozilla/native-messaging-hosts');
    expect(ffManifest.allowed_extensions).toEqual(['unshackled-llm-bridge@unshackled.local']);

    const allInstalled = installNativeHostManifest(validId, '/abs/native-host.mjs', {
      homeDir: home,
      vaultRoot: join(root, 'vault'),
      platform: 'darwin',
      browser: 'all',
      nodePath: '/usr/bin/node',
    });
    expect(allInstalled.browsers).toEqual(expect.arrayContaining(['chrome', 'edge', 'yandex']));
  });
});

describe('Chrome Native Messaging host (bidirectional Web <-> Local Agent)', () => {
  it('saves web capsules, pulls them by id/latest for web targets, and speaks UInt32LE binary frames', () => {
    const root = mkdtempSync(join(tmpdir(), 'ulb-native-test-'));
    try {
      const store = createVaultStore(join(root, 'vault'));
      expect(handleNativeMessage({ type: 'ping' }, store).ok).toBe(true);

      const saved = handleNativeMessage(
        {
          type: 'capsule/save',
          source: 'antigravity',
          target: 'deepseek',
          title: 'Debug query',
          messages: [{ role: 'user', content: 'Help optimize this query.' }],
        },
        store,
      );
      expect(saved.ok).toBe(true);
      expect(saved.capsuleId).toBeTruthy();

      const fetched = handleNativeMessage(
        { type: 'capsule/get', capsuleId: saved.capsuleId!, target: 'claude' },
        store,
      );
      expect(fetched.ok).toBe(true);
      expect(fetched.source).toBe('antigravity');
      expect(fetched.text).toContain('<handoff_context>');
      expect(fetched.text).toContain('Help optimize this query.');

      const latest = handleNativeMessage({ type: 'capsule/latest', target: 'deepseek' }, store);
      expect(latest.ok).toBe(true);
      expect(latest.text).toContain('## Handoff from Antigravity');

      // Direct 1-click launch for Antigravity (both App and IDE), Desktop Apps, CLIs, and arbitrary apps.
      expect(isLaunchableTarget('antigravity')).toBe(true);
      expect(isLaunchableTarget('antigravity-ide')).toBe(true);
      expect(isLaunchableTarget('clipboard')).toBe(true);
      expect(isLaunchableTarget('app:LM Studio')).toBe(true);
      expect(isLaunchableTarget('unknown')).toBe(false);

      const detected = detectLocalTargets({
        platform: 'darwin',
        findAppBundle: (name) => (name === 'Antigravity' || name === 'Antigravity IDE' ? `/Applications/${name}.app` : null),
        findCliBinary: (bin) => (bin === 'claude' ? '/opt/homebrew/bin/claude' : null),
      });
      expect(detected.find((t) => t.id === 'antigravity')).toMatchObject({ installed: true, detectedAs: 'Antigravity' });
      expect(detected.find((t) => t.id === 'antigravity-ide')).toMatchObject({ installed: true, detectedAs: 'Antigravity IDE' });
      expect(detected.find((t) => t.id === 'claude-code')).toMatchObject({ installed: true, detectedAs: 'claude' });
      expect(detected.find((t) => t.id === 'codex')?.installed).toBe(false);
      expect(detected.at(-1)?.id).toBe('clipboard');

      const targetsMsg = handleNativeMessage({ type: 'targets/list' }, store, '1.3.0', {
        platform: 'darwin',
        findAppBundle: (name) => (name === 'Antigravity IDE' ? '/Applications/Antigravity IDE.app' : null),
        findCliBinary: () => null,
      });
      expect(targetsMsg.ok).toBe(true);
      expect(targetsMsg.targets?.find((t) => t.id === 'antigravity-ide')?.installed).toBe(true);
      expect(targetsMsg.targets?.find((t) => t.id === 'antigravity')?.installed).toBe(false);

      const customApp = launchLocalTarget('app:LM Studio', 'Universal handoff', {
        handoffDir: join(root, 'vault'),
        copyToClipboard: () => true,
        openApp: (names) => names[0] ?? null,
      });
      expect(customApp).toMatchObject({ copied: true, launched: true, appName: 'LM Studio' });

      const universalClip = launchLocalTarget('clipboard', 'Universal markdown', {
        handoffDir: join(root, 'vault'),
        copyToClipboard: () => true,
      });
      expect(universalClip).toMatchObject({ copied: true, launched: false });

      const linuxDetected = detectLocalTargets({
        platform: 'linux',
        findCliBinary: () => null,
      });
      expect(linuxDetected.every((t) => (t.kind === 'universal' ? t.installed : !t.installed))).toBe(true);

      const uninstalledCli = launchLocalTarget('claude-code', 'Claude Code handoff', {
        platform: 'darwin',
        handoffDir: join(root, 'vault'),
        copyToClipboard: () => true,
        findCliBinary: () => null,
        openCliTerminal: () => false,
      });
      expect(uninstalledCli).toMatchObject({ copied: true, launched: false, appName: 'Claude Code' });

      const codexDesktop = launchLocalTarget('codex', 'Codex Desktop handoff', {
        platform: 'darwin',
        handoffDir: join(root, 'vault'),
        copyToClipboard: () => true,
        findAppBundle: (name) => (name === 'Codex' ? '/Applications/Codex.app' : null),
        openApp: (names) => names[0] ?? null,
      });
      expect(codexDesktop).toMatchObject({ copied: true, launched: true, appName: 'Codex' });

      const launched = handleNativeMessage(
        {
          type: 'capsule/launch',
          source: 'claude',
          target: 'antigravity-ide',
          text: 'Ready handoff',
          messages: [{ role: 'user', content: 'Continue in Antigravity IDE' }],
        },
        store,
        '1.3.0',
        {
          copyToClipboard: () => true,
          findAppBundle: (name) => (name === 'Antigravity IDE' ? '/Applications/Antigravity IDE.app' : null),
          openApp: (names) => names[0] ?? null,
        },
      );
      expect(launched).toMatchObject({ ok: true, launched: true, copied: true, appName: 'Antigravity IDE' });
      expect(readFileSync(join(root, 'vault', 'latest-handoff.md'), 'utf8')).toBe('Ready handoff');

      const codexLaunch = launchLocalTarget('codex', 'Codex handoff — TÜBİTAK €50,000', {
        handoffDir: join(root, 'vault'),
        copyToClipboard: () => true,
        findAppBundle: () => null,
        openCodexTerminal: () => true,
      });
      expect(codexLaunch).toMatchObject({ copied: true, launched: true, appName: 'Codex' });

      // Agent-to-agent session discovery & transfer (skips subagent-only logs).
      const agHome = join(root, 'ag-home');
      const realLog = join(agHome, '.gemini', 'antigravity', 'brain', 'conv-real', '.system_generated', 'logs');
      const subagentLog = join(agHome, '.gemini', 'antigravity', 'brain', 'conv-sub', '.system_generated', 'logs');
      mkdirSync(realLog, { recursive: true });
      mkdirSync(subagentLog, { recursive: true });
      writeFileSync(
        join(realLog, 'transcript.jsonl'),
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            content: '<USER_REQUEST>\nAutomated Literature Review and Optimization — TÜBİTAK €50k\n</USER_REQUEST>',
            created_at: '2026-12-21T10:00:00Z',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            response: 'Updated research and optimizations.',
            created_at: '2026-12-21T10:01:00Z',
          }),
        ].join('\n') + '\n',
      );
      writeFileSync(
        join(subagentLog, 'transcript.jsonl'),
        JSON.stringify({ type: 'PLANNER_RESPONSE', response: 'Audit complete.', created_at: '2026-12-21T10:02:00Z' }) + '\n',
      );

      const sessionList = handleNativeMessage({ type: 'session/list' }, store, '1.3.0', undefined, {
        homeDir: agHome,
      });
      expect(sessionList.ok).toBe(true);
      expect(sessionList.sessions).toHaveLength(1);
      expect(sessionList.sessions?.[0]?.sessionId).toBe('conv-real');

      let copiedText = '';
      const transferred = handleNativeMessage(
        {
          type: 'session/transfer',
          sourceAgent: 'antigravity',
          query: 'literature review',
          target: 'codex',
        },
        store,
        '1.3.0',
        {
          copyToClipboard: (txt) => {
            copiedText = txt;
            return true;
          },
          openCodexTerminal: () => true,
        },
        { homeDir: agHome },
      );
      expect(transferred).toMatchObject({ ok: true, launched: true, copied: true, appName: 'Codex' });
      expect(copiedText).toContain('TÜBİTAK €50k');

      const toWeb = handleNativeMessage(
        { type: 'session/transfer', sourceAgent: 'antigravity', sessionId: 'conv-real', target: 'deepseek' },
        store,
        '1.3.0',
        undefined,
        { homeDir: agHome },
      );
      expect(toWeb.ok).toBe(true);
      expect(toWeb.text).toContain('Updated research and optimizations.');

      const relaunchedCapsule = handleNativeMessage(
        { type: 'capsule/launch', capsuleId: saved.capsuleId!, target: 'antigravity' },
        store,
        '1.3.0',
        { copyToClipboard: () => true, openApp: () => 'Antigravity IDE' },
      );
      expect(relaunchedCapsule).toMatchObject({ ok: true, launched: true, appName: 'Antigravity IDE' });

      const cliLaunch = runCli(['switch', 'antigravity', 'codex', '--query', 'literature', '--launch'], {
        store,
        homeDir: agHome,
        mcpScriptPath: '/abs/mcp.mjs',
        launchDeps: { copyToClipboard: () => true, openCodexTerminal: () => true },
      });
      expect(cliLaunch.exitCode).toBe(0);
      expect(cliLaunch.stdout).toContain('Opened Codex');

      // Browser-free Agent -> Web launch via `ulb go deepseek` and MCP `fromSession: "auto"`.
      const openedUrls: string[] = [];
      const goWeb = runCli(['go', 'deepseek'], {
        store,
        homeDir: agHome,
        mcpScriptPath: '/abs/mcp.mjs',
        launchDeps: {
          copyToClipboard: () => true,
          openUrl: (url) => {
            openedUrls.push(url);
            return true;
          },
        },
      });
      expect(goWeb.exitCode).toBe(0);
      expect(goWeb.stdout).toContain('Opened DeepSeek');
      expect(openedUrls).toEqual(['https://chat.deepseek.com/']);

      const mcpAuto = handleJsonRpc(
        {
          id: 99,
          method: 'tools/call',
          params: {
            name: 'bridge_pack',
            arguments: { fromSession: 'auto', target: 'claude', launch: true },
          },
        },
        {
          store,
          homeDir: agHome,
          launchDeps: {
            copyToClipboard: () => true,
            openUrl: (url) => {
              openedUrls.push(url);
              return true;
            },
          },
        },
      );
      expect(mcpAuto?.error).toBeUndefined();
      expect(openedUrls).toContain('https://claude.ai/new');

      const listed = handleNativeMessage({ type: 'capsule/list' }, store);
      expect(listed.ok).toBe(true);
      expect(listed.capsules).toHaveLength(7);
      expect(handleNativeMessage({ type: 'unknown' as 'ping' }, store).ok).toBe(false);

      // Binary UInt32LE stream round-trip, including invalid JSON error recovery.
      const input = new PassThrough();
      const output = new PassThrough();
      const rawOut: Buffer[] = [];
      output.on('data', (chunk: Buffer) => rawOut.push(chunk));

      const host = startNativeHost(store, input, output);
      input.write(encodeNativeFrame({ type: 'persona/set', text: 'Turkish preferred.' }));
      input.write(encodeNativeFrame({ type: 'persona/get' }));
      const badBody = Buffer.from('{bad', 'utf8');
      const badHeader = Buffer.alloc(4);
      badHeader.writeUInt32LE(badBody.length, 0);
      input.write(Buffer.concat([badHeader, badBody]));
      host.stop();

      const joined = Buffer.concat(rawOut);
      const len1 = joined.readUInt32LE(0);
      const msg1 = JSON.parse(joined.subarray(4, 4 + len1).toString('utf8')) as { ok: boolean };
      const offset2 = 4 + len1;
      const len2 = joined.readUInt32LE(offset2);
      const msg2 = JSON.parse(joined.subarray(offset2 + 4, offset2 + 4 + len2).toString('utf8')) as {
        ok: boolean;
        text: string;
      };
      expect(msg1.ok).toBe(true);
      expect(msg2).toEqual({ ok: true, text: 'Turkish preferred.' });

      const home = join(root, 'home');
      mkdirSync(home, { recursive: true });
      expect(
        runCli(['install-mcp', '--target', 'antigravity'], { store, homeDir: home, mcpScriptPath: '/abs/mcp.mjs' })
          .exitCode,
      ).toBe(0);
      expect(
        runCli(['install-native-host', '--extension-id', 'b'.repeat(32)], {
          store,
          homeDir: home,
          mcpScriptPath: '/abs/mcp.mjs',
        }).exitCode,
      ).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('bridge security hardening', () => {
  it('blocks flag/path/scheme/AppleScript/prototype injection and enforces 0600/0700 vault permissions', () => {
    const root = mkdtempSync(join(tmpdir(), 'ulb-sec-test-'));
    try {
      // App name allowlist blocks flag injection (`-n`), path traversal, and control chars.
      expect(isSafeAppName('Antigravity IDE')).toBe(true);
      expect(isSafeAppName('LM Studio')).toBe(true);
      expect(isSafeAppName('-a')).toBe(false);
      expect(isSafeAppName('../Evil')).toBe(false);
      expect(isSafeAppName('App\nEvil')).toBe(false);
      expect(isLaunchableTarget('app:-n')).toBe(false);

      // External URL guard allows only https or loopback http.
      expect(safeExternalUrl('https://chat.deepseek.com/')).toBe('https://chat.deepseek.com/');
      expect(safeExternalUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434/');
      expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
      expect(safeExternalUrl('file:///etc/passwd')).toBeNull();
      expect(safeExternalUrl('http://evil.example/')).toBeNull();

      // Terminal command builder rejects control chars & nonexistent dirs, safely quotes metacharacters.
      const trickyDir = join(root, 'dir"with$quote`and\'tick');
      mkdirSync(trickyDir, { recursive: true });
      const cmd = buildSafeTerminalCommand('/opt/homebrew/bin/codex', join(root, 'handoff.md'), trickyDir);
      expect(cmd).toContain("cd '");
      expect(cmd).toContain("'\\''");
      expect(buildSafeTerminalCommand('/opt/homebrew/bin/codex', join(root, 'a\nb.md'))).toBeNull();
      expect(buildSafeTerminalCommand('/opt/homebrew/bin/codex', join(root, 'h.md'), join(root, 'missing'))).toBeNull();

      // Native host shell wrapper uses single quotes and owner-only 0700 mode; rejects newlines.
      const res = installNativeHostManifest('c'.repeat(32), '/path/with $var/native-host.mjs', {
        homeDir: root,
        vaultRoot: join(root, 'vault'),
        platform: 'darwin',
        nodePath: '/opt/homebrew/bin/node',
      });
      const wrapper = readFileSync(res.wrapperPath, 'utf8');
      expect(wrapper).toContain("'/path/with $var/native-host.mjs'");
      expect(statSync(res.wrapperPath).mode & 0o777).toBe(0o700);
      expect(() =>
        installNativeHostManifest('c'.repeat(32), '/bad\npath.mjs', {
          homeDir: root,
          vaultRoot: join(root, 'vault'),
        }),
      ).toThrow(/control characters/);

      // Vault enforces 0600 files & blocks prototype-pollution keys in markRelayed.
      const store = createVaultStore(join(root, 'priv-vault'));
      store.setPersona('Private note');
      const personaMode = statSync(join(root, 'priv-vault', 'persona.md')).mode & 0o777;
      expect(personaMode).toBe(0o600);
      const saved = handleNativeMessage(
        { type: 'capsule/save', source: 'claude', messages: [{ role: 'user', content: 'secret' }] },
        store,
      );
      expect(store.markRelayed(saved.capsuleId!, '__proto__', 1)).toBeNull();
      expect(store.markRelayed(saved.capsuleId!, 'constructor', 1)).toBeNull();

      // Malformed messages payload never throws; invalid entries are filtered safely.
      const malformed = handleNativeMessage(
        {
          type: 'capsule/save',
          source: 'claude',
          messages: [
            null as unknown as { role: 'user'; content: string },
            { role: 'system' as 'user', content: 'ignored' },
            { role: 'user', content: 123 as unknown as string },
            { role: 'user', content: 'valid turn' },
          ],
        },
        store,
      );
      expect(malformed.ok).toBe(true);
      expect(store.getCapsule(malformed.capsuleId!)?.messages).toHaveLength(1);

      // Invalid 2-arg `ulb switch` source agent fails cleanly instead of silently misparsing.
      const badSwitch = runCli(['switch', 'unknown-agent', 'codex'], {
        store,
        homeDir: root,
        mcpScriptPath: '/abs/mcp.mjs',
      });
      expect(badSwitch.exitCode).toBe(1);
      expect(badSwitch.stderr).toContain('Unknown source agent');

      // One-command `ulb init` auto-detects installed MCP clients + browsers.
      const initHome = join(root, 'init-home');
      mkdirSync(join(initHome, '.gemini'), { recursive: true });
      mkdirSync(join(initHome, '.codex'), { recursive: true });
      mkdirSync(join(initHome, '.cursor'), { recursive: true });
      const initRes = runCli(['init', '--extension-id', 'd'.repeat(32)], {
        store,
        homeDir: initHome,
        mcpScriptPath: '/abs/mcp.mjs',
      });
      expect(initRes.exitCode).toBe(0);
      expect(initRes.stdout).toContain('antigravity');
      expect(initRes.stdout).toContain('codex');
      expect(initRes.stdout).toContain('cursor');
      expect(initRes.stdout).toContain('chrome');

      // Antigravity session inference: infers workspace cwd from tool_calls and title from brain artifact.
      const brainDir = join(initHome, '.gemini', 'antigravity', 'brain', 'conv-inferred');
      mkdirSync(join(brainDir, '.system_generated', 'logs'), { recursive: true });
      writeFileSync(join(brainDir, 'implementation_plan.md'), '# Automated Literature Review Plan\n\nDetails.\n');
      writeFileSync(
        join(brainDir, '.system_generated', 'logs', 'transcript.jsonl'),
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            content: '<USER_REQUEST>\ncontinue\n</USER_REQUEST>',
            created_at: '2026-12-21T11:00:00Z',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            tool_calls: [
              { name: 'read_file', args: { Path: '/Users/me/work/unshackled-llm-bridge/src/a.ts' } },
              { name: 'read_file', args: { Path: '/Users/me/work/unshackled-llm-bridge/package.json' } },
            ],
            response: 'Continuing work on bridge.',
            created_at: '2026-12-21T11:01:00Z',
          }),
        ].join('\n') + '\n',
      );
      const inferred = handleNativeMessage({ type: 'session/list' }, store, '1.3.0', undefined, {
        homeDir: initHome,
      });
      expect(inferred.ok).toBe(true);
      expect(inferred.sessions?.[0]?.cwd).toBe('/Users/me/work/unshackled-llm-bridge');
      expect(inferred.sessions?.[0]?.preview).toBe('Automated Literature Review Plan');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
