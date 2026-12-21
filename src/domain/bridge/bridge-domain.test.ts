import { describe, expect, it } from 'vitest';
import {
  agentInfo,
  allAgents,
  bridgeTargetLabel,
  isAgentId,
  isBridgeTargetId,
  prefersXmlFormat,
} from './agents';
import { createCapsule, renderCapsule } from './capsule';
import { parseAntigravityJsonl, parseClaudeCodeJsonl, parseCodexJsonl } from './parsers';
import { normalizeSkillName, parseSkillMarkdown, renderSkillFile } from './skills';

describe('bridge agents metadata', () => {
  it('distinguishes XML-preferring Claude environments from Markdown targets', () => {
    expect(isAgentId('claude-code')).toBe(true);
    expect(isAgentId('codex')).toBe(true);
    expect(isAgentId('unknown')).toBe(false);
    expect(isBridgeTargetId('chatgpt')).toBe(true);
    expect(isBridgeTargetId('antigravity')).toBe(true);
    expect(prefersXmlFormat('claude-code')).toBe(true);
    expect(prefersXmlFormat('claude-desktop')).toBe(true);
    expect(prefersXmlFormat('claude')).toBe(true);
    expect(prefersXmlFormat('codex')).toBe(false);
    expect(prefersXmlFormat('antigravity')).toBe(false);
    expect(prefersXmlFormat('deepseek')).toBe(false);
    expect(bridgeTargetLabel('claude-code')).toBe('Claude Code');
    expect(bridgeTargetLabel('chatgpt')).toBe('ChatGPT');
    expect(agentInfo('codex').supportsMcp).toBe(true);
    expect(allAgents().length).toBeGreaterThanOrEqual(8);
  });
});

describe('local agent JSONL transcript parsers', () => {
  it('parses Claude Code JSONL sessions while dropping noisy thinking/tool_result blobs', () => {
    const jsonl = [
      JSON.stringify({
        type: 'user',
        sessionId: 'cc-123',
        cwd: '/repo/app',
        gitBranch: 'feat/mcp',
        timestamp: '2026-12-20T10:00:00Z',
        message: { role: 'user', content: 'Build the MCP bridge.' },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cc-123',
        timestamp: '2026-12-20T10:00:05Z',
        message: {
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [
            { type: 'thinking', thinking: 'internal hidden scratchpad' },
            { type: 'text', text: 'I will scaffold the MCP server.' },
            { type: 'tool_use', name: 'Write', input: {} },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'cc-123',
        timestamp: '2026-12-20T10:00:08Z',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', name: 'Bash', input: {} }],
        },
      }),
      '{"corrupted trailing line',
    ].join('\n');

    const parsed = parseClaudeCodeJsonl(jsonl);
    expect(parsed.agent).toBe('claude-code');
    expect(parsed.sessionId).toBe('cc-123');
    expect(parsed.cwd).toBe('/repo/app');
    expect(parsed.branch).toBe('feat/mcp');
    expect(parsed.conversation.model).toBe('claude-opus-5-5');
    expect(parsed.conversation.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'Build the MCP bridge.'],
      ['assistant', 'I will scaffold the MCP server.'],
      ['assistant', '[used tools: Bash]'],
    ]);
  });

  it('parses Codex CLI rollout JSONL sessions and deduplicates mirrored event_msg turns', () => {
    const jsonl = [
      JSON.stringify({
        timestamp: '2026-12-20T11:00:00Z',
        type: 'session_meta',
        payload: { id: 'cx-456', cwd: '/repo/app', model: 'gpt-5-codex', git: { branch: 'main' } },
      }),
      JSON.stringify({
        timestamp: '2026-12-20T11:00:01Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Review the diff.' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-20T11:00:01Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Review the diff.' },
      }),
      JSON.stringify({
        timestamp: '2026-12-20T11:00:04Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Looks solid, two nits.' }],
        },
      }),
    ].join('\n');

    const parsed = parseCodexJsonl(jsonl);
    expect(parsed.sessionId).toBe('cx-456');
    expect(parsed.cwd).toBe('/repo/app');
    expect(parsed.branch).toBe('main');
    expect(parsed.conversation.model).toBe('gpt-5-codex');
    expect(parsed.conversation.messages).toHaveLength(2);
    expect(parsed.conversation.messages[1]?.content).toBe('Looks solid, two nits.');
  });

  it('parses Antigravity transcript JSONL and strips <USER_REQUEST> envelopes', () => {
    const jsonl = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-20T12:00:00Z',
        content: '<USER_REQUEST>\nConnect Claude Code and Codex.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>noise</ADDITIONAL_METADATA>',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-20T12:00:05Z',
        model: 'gemini-4-neon-high',
        response: 'Setting up the shared MCP bridge now.',
      }),
    ].join('\n');

    const parsed = parseAntigravityJsonl(jsonl, 'ag-789');
    expect(parsed.agent).toBe('antigravity');
    expect(parsed.sessionId).toBe('ag-789');
    expect(parsed.conversation.model).toBe('gemini-4-neon-high');
    expect(parsed.conversation.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'Connect Claude Code and Codex.'],
      ['assistant', 'Setting up the shared MCP bridge now.'],
    ]);
  });
});

describe('handoff capsule rendering & delta relay', () => {
  const capsule = createCapsule({
    id: 'cap-1',
    createdAt: '2026-12-20T12:00:00Z',
    source: 'claude-code',
    target: 'codex',
    goal: 'Ship browser-free MCP bridge',
    decisions: ['Use zero-dependency JSON-RPC stdio'],
    rejected: ['Do not run a cloud sync backend'],
    openTask: 'Write CLI integration tests',
    workspace: { cwd: '/repo', branch: 'main', changedFiles: ['src/bridge/mcp-server.ts'] },
    skills: [{ name: 'clean-ts', content: 'Always use strict TypeScript.' }],
    personaText: 'Keep answers terse.',
    messages: [
      { role: 'user', content: 'Turn 0', index: 0, attachmentRefs: [] },
      { role: 'assistant', content: 'Turn 1', index: 1, attachmentRefs: [] },
      { role: 'user', content: 'Turn 2', index: 2, attachmentRefs: [] },
    ],
  });

  it('renders XML for Claude Code and Markdown for Codex', () => {
    const xml = renderCapsule(capsule, { target: 'claude-code' });
    expect(xml.text).toContain('<confirmed_decisions>');
    expect(xml.text).toContain('<rejected_options>');
    expect(xml.text).toContain('<skill name="clean-ts">');
    expect(xml.text).toContain('<message role="user">\nTurn 0');

    const md = renderCapsule(capsule, { target: 'codex' });
    expect(md.text).toContain('## Handoff from Claude Code');
    expect(md.text).toContain('### Confirmed decisions');
    expect(md.text).toContain('#### Skill: clean-ts');
    expect(md.text).toContain('Git branch: main');
  });

  it('delivers only unseen turns in relay mode', () => {
    const relayed = { ...capsule, relayedThrough: { codex: 1 } };
    const delta = renderCapsule(relayed, { target: 'codex', relay: true });
    expect(delta.messageCount).toBe(1);
    expect(delta.text).toContain('relay delta');
    expect(delta.text).not.toContain('Turn 0');
    expect(delta.text).toContain('Turn 2');
    expect(delta.lastMessageIndex).toBe(2);
  });
});

describe('portable skills parsing & rendering', () => {
  it('parses YAML frontmatter and renders portable SKILL.md', () => {
    const raw = [
      '---',
      'name: Code Review',
      'description: "Strict security and layer review"',
      '---',
      '',
      '# Checklist',
      '- Check boundaries',
    ].join('\n');

    const skill = parseSkillMarkdown(raw, {
      fallbackName: 'fallback',
      origin: 'claude-code',
      sourcePath: '/home/.claude/skills/code-review/SKILL.md',
    });
    expect(skill.name).toBe('code-review');
    expect(skill.description).toBe('Strict security and layer review');
    expect(skill.body).toContain('# Checklist');

    const rendered = renderSkillFile(skill);
    expect(rendered).toContain('name: code-review');
    expect(rendered).toContain('synced_from: claude-code');
    expect(normalizeSkillName('  My Skill!! ')).toBe('my-skill');
  });

  it('derives a description from body prose when frontmatter is absent and handles folded YAML', () => {
    const skill = parseSkillMarkdown('# Deploy\n\nAlways run verify before pushing.', {
      fallbackName: 'deploy',
      origin: 'claude-code',
      sourcePath: '/home/.claude/commands/deploy.md',
    });
    expect(skill.name).toBe('deploy');
    expect(skill.description).toContain('Always run verify');

    const folded = parseSkillMarkdown(
      '---\nname: multi-line\ndescription: >-\n  First line\n  second line\n---\nBody text',
      { fallbackName: 'x', origin: 'antigravity', sourcePath: '/a/SKILL.md' },
    );
    expect(folded.description).toBe('First line second line');
  });
});
