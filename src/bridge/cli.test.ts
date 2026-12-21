import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli';
import { createVaultStore } from './store';

describe('ulb CLI', () => {
  let root: string;
  let home: string;
  let vault: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ulb-cli-test-'));
    home = join(root, 'home');
    vault = join(root, 'vault');
    mkdirSync(home, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (argv: string[]) =>
    runCli(argv, {
      store: createVaultStore(vault),
      homeDir: home,
      cwd: root,
      mcpScriptPath: '/abs/dist-bridge/mcp.mjs',
    });

  it('prints help and MCP setup instructions for Claude Code, Codex, and Antigravity', () => {
    expect(run(['help']).stdout).toContain('ulb switch');
    const setup = run(['setup']);
    expect(setup.exitCode).toBe(0);
    expect(setup.stdout).toContain('claude mcp add unshackled-bridge');
    expect(setup.stdout).toContain('[mcp_servers.unshackled-bridge]');
    expect(setup.stdout).toContain('/abs/dist-bridge/mcp.mjs');
  });

  it('switches a Claude Code session to Codex, attaches a skill, and saves/picks up capsules', () => {
    const ccDir = join(home, '.claude', 'projects', 'p');
    mkdirSync(ccDir, { recursive: true });
    writeFileSync(
      join(ccDir, 'session-a.jsonl'),
      JSON.stringify({
        type: 'user',
        sessionId: 'session-a',
        cwd: root,
        message: { role: 'user', content: 'Add retry backoff to API client.' },
      }) + '\n',
    );
    const skillDir = join(home, '.claude', 'skills', 'api-style');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: api-style\n---\n\nAlways set timeouts.\n');

    expect(run(['sessions', '--agent', 'claude-code']).stdout).toContain('session-a');

    const outPath = join(root, 'handoff.md');
    const switched = run(['switch', 'claude-code', 'codex', '--skills', 'api-style', '--out', outPath]);
    expect(switched.exitCode).toBe(0);
    const handoff = readFileSync(outPath, 'utf8');
    expect(handoff).toContain('Add retry backoff to API client.');
    expect(handoff).toContain('Skill: api-style');

    expect(run(['list']).stdout).toContain('claude-code -> codex');
    expect(run(['pickup', '--for', 'antigravity']).stdout).toContain('Add retry backoff');
  });

  it('manages cross-agent skills, mailbox messages, and persona memory via CLI', () => {
    const skillDir = join(home, '.claude', 'skills', 'plan-first');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: plan-first\n---\n\nWrite a plan first.\n');

    expect(run(['skills', 'list']).stdout).toContain('plan-first');
    expect(run(['skills', 'read', 'plan-first']).stdout).toContain('Write a plan first.');
    expect(run(['skills', 'sync', 'plan-first', '--to', 'antigravity']).exitCode).toBe(0);

    expect(run(['memory', 'set', 'Always answer concisely.']).exitCode).toBe(0);
    expect(run(['memory', 'get']).stdout).toContain('Always answer concisely.');
    expect(run(['unknown-cmd']).exitCode).toBe(1);
  });
});
