import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCapsule } from '@domain/bridge/capsule';
import { captureWorkspaceSnapshot, discoverSessions, loadAgentSession } from './sessions';
import { discoverSkills, findSkill, syncSkillToTarget } from './skills-fs';
import { createVaultStore } from './store';

describe('bridge local runtime (vault, sessions, skills-fs)', () => {
  let root: string;
  let home: string;
  let vault: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ulb-bridge-test-'));
    home = join(root, 'home');
    vault = join(root, 'vault');
    project = join(root, 'project');
    mkdirSync(home, { recursive: true });
    mkdirSync(project, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('saves, lists, relays capsules, persists persona, and runs mailbox ack flow', () => {
    const store = createVaultStore(vault);
    const cap = createCapsule({
      id: 'cap-alpha',
      createdAt: '2026-12-20T10:00:00Z',
      source: 'claude-code',
      target: 'codex',
      goal: 'Test vault',
      messages: [
        { role: 'user', content: 'Hello', index: 0, attachmentRefs: [] },
        { role: 'assistant', content: 'Hi', index: 1, attachmentRefs: [] },
      ],
    });
    store.saveCapsule(cap);
    expect(store.getCapsule('cap-alpha')?.title).toBe('Test vault');
    expect(store.latestCapsule('codex')?.id).toBe('cap-alpha');
    expect(store.listCapsules()).toHaveLength(1);

    const updated = store.markRelayed('cap-alpha', 'codex', 1);
    expect(updated?.relayedThrough['codex']).toBe(1);

    store.setPersona('Prefer Turkish explanations.');
    expect(store.getPersona()).toBe('Prefer Turkish explanations.');
  });

  it('discovers and loads Claude Code, Codex CLI, and Antigravity sessions from disk', () => {
    // Claude Code session
    const ccDir = join(home, '.claude', 'projects', 'demo');
    mkdirSync(ccDir, { recursive: true });
    writeFileSync(
      join(ccDir, 'cc-1.jsonl'),
      JSON.stringify({
        type: 'user',
        sessionId: 'cc-1',
        cwd: project,
        timestamp: '2026-12-20T09:00:00Z',
        message: { role: 'user', content: 'Optimize tokenizer weights' },
      }) + '\n',
    );

    // Codex session
    const cxDir = join(home, '.codex', 'sessions', '2026', '12', '20');
    mkdirSync(cxDir, { recursive: true });
    writeFileSync(
      join(cxDir, 'rollout-cx-1.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'cx-1', cwd: project } }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Audit MCP server' }] },
        }),
      ].join('\n'),
    );

    // Antigravity session
    const agDir = join(home, '.gemini', 'antigravity', 'brain', 'ag-1', '.system_generated', 'logs');
    mkdirSync(agDir, { recursive: true });
    writeFileSync(
      join(agDir, 'transcript.jsonl'),
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-20T11:00:00Z',
        content: '<USER_REQUEST>Connect all coding agents</USER_REQUEST>',
      }) + '\n',
    );

    const all = discoverSessions({ homeDir: home });
    expect(all.map((s) => s.agent).sort()).toEqual(['antigravity', 'claude-code', 'codex']);

    const cc = loadAgentSession('claude-code', { homeDir: home });
    expect(cc?.conversation.messages[0]?.content).toBe('Optimize tokenizer weights');

    const cx = loadAgentSession('codex', { homeDir: home, sessionId: 'cx-1' });
    expect(cx?.conversation.messages[0]?.content).toBe('Audit MCP server');

    const ag = loadAgentSession('antigravity', { homeDir: home });
    expect(ag?.conversation.messages[0]?.content).toBe('Connect all coding agents');

    // Graceful git snapshot outside a git repo returns { cwd }.
    expect(captureWorkspaceSnapshot(project)).toEqual({ cwd: project });
  });

  it('discovers Claude Code skills & commands and syncs them cleanly to Codex and Antigravity', () => {
    const claudeSkillDir = join(home, '.claude', 'skills', 'turkish-review');
    mkdirSync(claudeSkillDir, { recursive: true });
    writeFileSync(
      join(claudeSkillDir, 'SKILL.md'),
      '---\nname: turkish-review\ndescription: "Review PRs in plain Turkish"\n---\n\nAlways reply in Turkish.\n',
    );

    const claudeCmdDir = join(home, '.claude', 'commands');
    mkdirSync(claudeCmdDir, { recursive: true });
    writeFileSync(join(claudeCmdDir, 'release.md'), '# Release\n\nBump semver and update CHANGELOG.\n');

    const found = discoverSkills({ homeDir: home, vaultRoot: vault, cwd: project });
    expect(found.map((s) => s.name)).toEqual(['release', 'turkish-review']);

    const skill = findSkill('turkish-review', { homeDir: home, vaultRoot: vault })!;
    const toCodex = syncSkillToTarget(skill, 'codex', { homeDir: home, vaultRoot: vault });
    expect(toCodex.written).toBe(true);
    expect(readFileSync(toCodex.targetPath, 'utf8')).toContain('synced_from: claude-code');

    // Second sync without overwrite does not clobber existing file.
    const dup = syncSkillToTarget(skill, 'codex', { homeDir: home, vaultRoot: vault });
    expect(dup.written).toBe(false);
    expect(dup.reason).toBe('exists');

    const toAg = syncSkillToTarget(skill, 'antigravity', { homeDir: home, vaultRoot: vault });
    expect(toAg.written).toBe(true);

    const toProject = syncSkillToTarget(skill, 'project', {
      homeDir: home,
      vaultRoot: vault,
      cwd: project,
    });
    expect(toProject.written).toBe(true);
  });
});
