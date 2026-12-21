import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleJsonRpc, startMcpStdioServer, type McpContext } from './mcp-server';
import { createVaultStore } from './store';

describe('MCP JSON-RPC 2.0 server', () => {
  let root: string;
  let home: string;
  let ctx: McpContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ulb-mcp-test-'));
    home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    ctx = { store: createVaultStore(join(root, 'vault')), homeDir: home, cwd: root, version: '1.3.0' };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const callTool = (name: string, args: Record<string, unknown> = {}) => {
    const res = handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
    const result = res?.result as { content: { text: string }[]; isError: boolean };
    return { text: result.content[0]!.text, isError: result.isError };
  };

  it('completes initialize, tools/list, ping, and resources handshake', () => {
    const init = handleJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      ctx,
    );
    expect((init?.result as { protocolVersion: string }).protocolVersion).toBe('2025-11-25');
    expect(handleJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx)).toBeNull();
    expect(handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'ping' }, ctx)?.result).toEqual({});

    const tools = (handleJsonRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, ctx)?.result as {
      tools: { name: string }[];
    }).tools;
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'bridge_pack',
        'bridge_pickup',
        'bridge_sessions',
        'bridge_list',
        'bridge_memory',
        'bridge_contrast',
        'bridge_skills',
      ]),
    );
    expect(tools).toHaveLength(7);

    const resources = handleJsonRpc({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, ctx);
    expect(JSON.stringify(resources?.result)).toContain('unshackled://capsules/latest');
  });

  it('packs work with attached skills, picks up in delta relay mode, and lists capsules', () => {
    const skillDir = join(home, '.claude', 'skills', 'strict-audit');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      '---\nname: strict-audit\ndescription: "Check edge cases"\n---\n\nVerify all error paths.\n',
    );

    callTool('bridge_memory', { action: 'set', text: 'Answer in Turkish.' });
    const packed = callTool('bridge_pack', {
      source: 'claude-code',
      target: 'codex',
      goal: 'Refactor auth middleware',
      decisions: ['Use JWT with short TTL'],
      rejected: ['No sticky sessions'],
      openTask: 'Add refresh token rotation test',
      skillNames: ['strict-audit'],
      messages: [
        { role: 'user', content: 'Let us design auth.' },
        { role: 'assistant', content: 'Agreed on JWT.' },
      ],
    });
    expect(packed.isError).toBe(false);
    const meta = JSON.parse(packed.text) as { capsuleId: string; attachedSkills: string[] };
    expect(meta.attachedSkills).toEqual(['strict-audit']);

    // First pickup gets everything + embedded Claude Code skill + persona.
    const first = callTool('bridge_pickup', { capsuleId: meta.capsuleId, target: 'codex', relay: true });
    expect(first.text).toContain('Refactor auth middleware');
    expect(first.text).toContain('Skill: strict-audit');
    expect(first.text).toContain('Answer in Turkish.');
    expect(first.text).toContain('Let us design auth.');

    // Second relay pickup sees zero unseen turns.
    const second = callTool('bridge_pickup', { capsuleId: meta.capsuleId, target: 'codex', relay: true });
    expect(second.text).toContain('relay delta');
    expect(second.text).not.toContain('Let us design auth.');

    const list = JSON.parse(callTool('bridge_list').text) as { id: string }[];
    expect(list.map((c) => c.id)).toContain(meta.capsuleId);

    // Resource read returns the latest capsule and persona.
    const personaRes = handleJsonRpc(
      { jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'unshackled://memory/persona' } },
      ctx,
    );
    expect(JSON.stringify(personaRes?.result)).toContain('Answer in Turkish.');
  });

  it('discovers local sessions, syncs Claude Code skills to Codex, runs agent mailbox, and contrasts plans', () => {
    const ccDir = join(home, '.claude', 'projects', 'p1');
    mkdirSync(ccDir, { recursive: true });
    writeFileSync(
      join(ccDir, 's1.jsonl'),
      JSON.stringify({
        type: 'user',
        sessionId: 's1',
        cwd: root,
        message: { role: 'user', content: 'Please keep answers shorter.' },
      }) + '\n',
    );

    const sessions = JSON.parse(callTool('bridge_sessions', { agent: 'claude-code' }).text) as {
      sessionId: string;
    }[];
    expect(sessions[0]?.sessionId).toBe('s1');

    // Pack directly from Claude Code session on disk!
    const fromDisk = callTool('bridge_pack', { fromSession: 'claude-code', target: 'antigravity' });
    expect(fromDisk.isError).toBe(false);

    // Skill sync via MCP tool
    const skillDir = join(home, '.claude', 'skills', 'fast-tests');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: fast-tests\n---\n\nRun vitest first.\n');
    expect(callTool('bridge_skills', { action: 'read', name: 'fast-tests' }).text).toContain('Run vitest first.');
    const synced = JSON.parse(
      callTool('bridge_skills', { action: 'sync', name: 'fast-tests', target: 'codex' }).text,
    ) as { written: boolean };
    expect(synced.written).toBe(true);

    // Contradiction-aware contrast between two agents
    const contrast = JSON.parse(
      callTool('bridge_contrast', {
        answers: [
          { agent: 'claude-code', content: 'Store session tokens inside localStorage for clients.' },
          { agent: 'codex', content: 'Never store session tokens inside localStorage for clients.' },
        ],
      }).text,
    ) as { agreementPercent: number; divergences: { agent: string; unique: string[] }[] };
    expect(contrast.agreementPercent).toBe(0);
    expect(contrast.divergences.every((d) => d.unique.length === 1)).toBe(true);
  });

  it('streams newline-delimited JSON-RPC over stdio without leaking non-JSON output', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));

    const server = startMcpStdioServer(ctx, input, output);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' })}\nnot-json\n`);
    await new Promise((r) => setTimeout(r, 10));
    server.stop();

    const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l) as { id: number | null; error?: { code: number } });
    expect(lines).toHaveLength(2);
    expect(lines[0]?.id).toBe(10);
    expect(lines[1]?.error?.code).toBe(-32700);
  });
});
