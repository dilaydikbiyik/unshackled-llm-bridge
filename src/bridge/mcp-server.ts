import type { Readable, Writable } from 'node:stream';
import { createCapsule, renderCapsule } from '@domain/bridge/capsule';
import type { SkillOrigin } from '@domain/bridge/skills';
import { contrastAnswers } from '@domain/compare/contrast';
import type { ChatMessage } from '@domain/conversation/schema';
import { distilMemory, draftProfileText } from '@domain/memory/distil';
import { asBridgeTarget, isSessionAgent, newCapsuleId } from './handoff';
import { isLaunchableTarget, launchLocalTarget, type LaunchDeps } from './launcher';
import {
  captureWorkspaceSnapshot,
  discoverSessions,
  loadAgentSession,
  readSessionFile,
  type SessionAgentId,
} from './sessions';
import { discoverSkills, findSkill, syncSkillToTarget } from './skills-fs';
import { createVaultStore, type VaultStore } from './store';

/**
 * Zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 stdio server.
 *
 * Strictly focused on what single-vendor model pickers and browser-only
 * extensions cannot do:
 *  - Bidirectional Web <-> Local Agent handoff capsules with delta relay
 *  - Direct local session readers (Antigravity, Codex CLI, Claude Code)
 *  - Bidirectional custom skill portability (including embedding skills into web handoffs)
 *  - Cross-tool portable persona & learned preferences
 *  - Contradiction-aware answer contrast (polarity + numeric divergence)
 */

export interface McpContext {
  store: VaultStore;
  homeDir?: string;
  cwd?: string;
  version?: string;
  launchDeps?: LaunchDeps;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const DEFAULT_PROTOCOL = '2025-03-26';

export const MCP_TOOLS: readonly ToolDef[] = [
  {
    name: 'bridge_pack',
    description:
      'Save a portable handoff capsule to ~/.unshackled/ so a web AI (ChatGPT, Claude, Gemini, DeepSeek via the extension side panel) or another local agent (Antigravity, Codex, Claude Code) can pick it up. Packs goal, confirmed decisions, rejected approaches, open task, git snapshot, optional skills, and transcript.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Origin agent or platform (e.g. antigravity, codex, claude-code, chatgpt, deepseek).',
        },
        target: {
          type: 'string',
          description: 'Intended receiving platform/agent (optional).',
        },
        fromSession: {
          type: 'string',
          enum: ['auto', 'claude-code', 'codex', 'antigravity'],
          description: 'Automatically load turns from a local session log on disk ("auto" picks the most recent session across all agents).',
        },
        sessionId: {
          type: 'string',
          description: 'Specific session id (or "latest") when using fromSession.',
        },
        sessionQuery: {
          type: 'string',
          description: 'Optional keyword/topic filter to locate a session by content or folder name without knowing its UUID.',
        },
        launch: {
          type: 'boolean',
          description: 'When true, copy the clean UTF-8 handoff to the clipboard and directly open the target local app/agent (codex, antigravity, antigravity-ide, claude-desktop, chatgpt-desktop, cursor, app:<Name>) OR web chatbot (chatgpt, claude, gemini, deepseek) — no Chrome extension required.',
        },
        title: { type: 'string' },
        goal: { type: 'string', description: 'What the user is trying to achieve.' },
        decisions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Confirmed decisions that must not be re-litigated.',
        },
        rejected: {
          type: 'array',
          items: { type: 'string' },
          description: 'Explicitly rejected approaches so the next assistant does not repeat dead ends.',
        },
        openTask: { type: 'string', description: 'Concrete next step for the receiving assistant.' },
        messages: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', enum: ['user', 'assistant'] },
              content: { type: 'string' },
            },
            required: ['role', 'content'],
          },
          description: 'Optional conversation turns when not reading from disk.',
        },
        cwd: { type: 'string', description: 'Workspace directory for git status/diff snapshot.' },
        includeGit: { type: 'boolean', description: 'Attach current git branch and changed files (default true when cwd is set).' },
        includePersona: { type: 'boolean', description: 'Attach saved portable persona (default true).' },
        skillNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'Names of local custom skills to embed into the capsule (e.g. carry Antigravity skills into ChatGPT/DeepSeek/Codex).',
        },
      },
    },
  },
  {
    name: 'bridge_pickup',
    description:
      'Retrieve a handoff capsule (for example a web chat sent from ChatGPT/Claude/Gemini/DeepSeek via the extension, or another agent’s handoff) formatted for the receiving agent. Supports delta relay (only unseen turns) and token-budget trimming.',
    inputSchema: {
      type: 'object',
      properties: {
        capsuleId: { type: 'string', description: 'Capsule id, or omit to pick up the latest matching capsule.' },
        target: { type: 'string', description: 'Receiving agent id (e.g. antigravity, codex, claude-code, deepseek).' },
        relay: { type: 'boolean', description: 'When true, carry only turns not yet relayed to this target and advance the relay cursor.' },
        trim: { type: 'boolean', description: 'When true, trim middle turns cleanly to stay within the token budget.' },
        budgetTokens: { type: 'number', description: 'Optional token budget when trim is true.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'bridge_sessions',
    description:
      'Discover recent local sessions on disk across Antigravity, Codex CLI, and Claude Code so any agent can inspect or pull context from another session.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['claude-code', 'codex', 'antigravity'] },
        cwd: { type: 'string', description: 'Optional workspace path prefix filter.' },
        query: { type: 'string', description: 'Optional case-insensitive keyword filter.' },
        limit: { type: 'number', description: 'Maximum sessions to return (default 10).' },
      },
    },
  },
  {
    name: 'bridge_list',
    description: 'List saved handoff capsules in the local ~/.unshackled vault.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'bridge_memory',
    description:
      'Read, update, or distil your local cross-platform portable persona and learned preferences across local sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set', 'distil'] },
        text: { type: 'string', description: 'New persona text when action is "set".' },
      },
      required: ['action'],
    },
  },
  {
    name: 'bridge_contrast',
    description:
      'Compare 2 or more assistants’ answers or plans locally, surfacing common ground, unique claims, and flagging polarity or numeric contradictions.',
    inputSchema: {
      type: 'object',
      properties: {
        answers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              agent: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['agent', 'content'],
          },
        },
      },
      required: ['answers'],
    },
  },
  {
    name: 'bridge_skills',
    description:
      'Discover, read, or sync customized skills bidirectionally across Antigravity (~/.gemini/config/skills), Codex (~/.codex/skills), Claude Code (~/.claude/skills), project (.agents/skills), and ~/.unshackled/skills.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'sync'] },
        name: { type: 'string', description: 'Skill name for "read" or "sync".' },
        origin: {
          type: 'string',
          enum: ['claude-code', 'codex', 'antigravity', 'shared', 'project'],
          description: 'Optional source filter.',
        },
        target: {
          type: 'string',
          enum: ['claude-code', 'codex', 'antigravity', 'shared', 'project'],
          description: 'Destination directory for "sync".',
        },
        overwrite: { type: 'boolean', description: 'Overwrite if the target skill already exists (default false).' },
        cwd: { type: 'string', description: 'Project root for project-scoped skills.' },
      },
      required: ['action'],
    },
  },
];

function toolText(text: string, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

function asStringArray(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

/** Handles one JSON-RPC 2.0 request. Returns `null` for notifications (no response required). */
export function handleJsonRpc(req: JsonRpcRequest, ctx: McpContext): JsonRpcResponse | null {
  const isNotification = req.id === undefined;
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  if (req.method === 'ping') {
    return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'initialize') {
    const requested =
      typeof req.params?.['protocolVersion'] === 'string'
        ? req.params['protocolVersion']
        : DEFAULT_PROTOCOL;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requested,
        capabilities: { tools: {}, resources: {} },
        serverInfo: {
          name: 'unshackled-llm-bridge',
          version: ctx.version ?? '1.3.0',
        },
      },
    };
  }

  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: 'unshackled://capsules/latest',
            name: 'Latest handoff capsule',
            description: 'Most recently saved cross-agent / web handoff capsule.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'unshackled://memory/persona',
            name: 'Portable persona & preferences',
            description: 'Local user persona shared across web and local agents.',
            mimeType: 'text/markdown',
          },
        ],
      },
    };
  }

  if (req.method === 'resources/read') {
    const uri = typeof req.params?.['uri'] === 'string' ? req.params['uri'] : '';
    if (uri === 'unshackled://memory/persona') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{ uri, mimeType: 'text/markdown', text: ctx.store.getPersona() || '(No persona saved yet.)' }],
        },
      };
    }
    if (uri === 'unshackled://capsules/latest') {
      const latest = ctx.store.latestCapsule();
      const text = latest
        ? renderCapsule(latest, { target: latest.target ?? 'antigravity' }).text
        : '(No capsules saved yet.)';
      return {
        jsonrpc: '2.0',
        id,
        result: { contents: [{ uri, mimeType: 'text/markdown', text }] },
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown resource URI: ${uri}` } };
  }

  if (req.method === 'tools/call') {
    const name = typeof req.params?.['name'] === 'string' ? req.params['name'] : '';
    const args = (req.params?.['arguments'] as Record<string, unknown> | undefined) ?? {};
    try {
      const result = dispatchTool(name, args, ctx);
      return { jsonrpc: '2.0', id, result };
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        result: toolText(error instanceof Error ? error.message : String(error), true),
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

function dispatchTool(name: string, args: Record<string, unknown>, ctx: McpContext) {
  switch (name) {
    case 'bridge_pack':
      return runPack(args, ctx);
    case 'bridge_pickup':
      return runPickup(args, ctx);
    case 'bridge_sessions':
      return runSessions(args, ctx);
    case 'bridge_list':
      return runList(args, ctx);
    case 'bridge_memory':
      return runMemory(args, ctx);
    case 'bridge_contrast':
      return runContrast(args);
    case 'bridge_skills':
      return runSkills(args, ctx);
    default:
      return toolText(`Unknown tool: ${name}`, true);
  }
}

function runPack(args: Record<string, unknown>, ctx: McpContext) {
  const rawFrom = args['fromSession'];
  const useSession = rawFrom === 'auto' || isSessionAgent(rawFrom);
  const fromSession: SessionAgentId | undefined = isSessionAgent(rawFrom) ? rawFrom : undefined;
  let messages: ChatMessage[] = [];
  let source = asBridgeTarget(args['source'], fromSession ?? 'antigravity');
  let cwd = typeof args['cwd'] === 'string' ? args['cwd'] : ctx.cwd;
  let model: string | undefined;

  if (useSession) {
    const loaded = loadAgentSession(fromSession, {
      ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
      ...(typeof args['sessionId'] === 'string' ? { sessionId: args['sessionId'] } : {}),
      ...(typeof args['sessionQuery'] === 'string' ? { query: args['sessionQuery'] } : {}),
      ...(cwd ? { cwd } : {}),
    });
    if (!loaded) {
      return toolText(`No local ${fromSession ?? 'agent'} session found on disk.`, true);
    }
    messages = loaded.conversation.messages;
    source = loaded.agent;
    model = loaded.conversation.model;
    if (!cwd && loaded.cwd) cwd = loaded.cwd;
  } else if (Array.isArray(args['messages'])) {
    messages = args['messages']
      .filter(
        (m): m is { role: 'user' | 'assistant'; content: string } =>
          Boolean(m) &&
          typeof m === 'object' &&
          ((m as Record<string, unknown>)['role'] === 'user' ||
            (m as Record<string, unknown>)['role'] === 'assistant') &&
          typeof (m as Record<string, unknown>)['content'] === 'string',
      )
      .map((m, index) => ({ role: m.role, content: m.content, index, attachmentRefs: [] }));
  }

  const target = args['target'] ? asBridgeTarget(args['target'], 'chatgpt') : undefined;
  const includeGit = args['includeGit'] !== false;
  const workspace = cwd && includeGit ? captureWorkspaceSnapshot(cwd) : cwd ? { cwd } : undefined;
  const includePersona = args['includePersona'] !== false;
  const personaText = includePersona ? ctx.store.getPersona() : '';

  const skillNames = asStringArray(args['skillNames']);
  const skills = skillNames
    .map((skillName) =>
      findSkill(skillName, {
        ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
        vaultRoot: ctx.store.root,
        ...(cwd ? { cwd } : {}),
      }),
    )
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .map((s) => ({ name: s.name, content: s.body }));

  const id = newCapsuleId();
  const capsule = createCapsule({
    id,
    createdAt: new Date().toISOString(),
    source,
    ...(target ? { target } : {}),
    ...(typeof args['title'] === 'string' ? { title: args['title'] } : {}),
    ...(model ? { model } : {}),
    ...(typeof args['goal'] === 'string' ? { goal: args['goal'] } : {}),
    decisions: asStringArray(args['decisions']),
    rejected: asStringArray(args['rejected']),
    ...(typeof args['openTask'] === 'string' ? { openTask: args['openTask'] } : {}),
    ...(workspace ? { workspace } : {}),
    ...(skills.length ? { skills } : {}),
    ...(personaText ? { personaText } : {}),
    messages,
  });

  ctx.store.saveCapsule(capsule);
  const rendered = renderCapsule(capsule, { target: target ?? 'chatgpt', trim: true });
  const rawTarget = typeof args['target'] === 'string' ? args['target'] : undefined;
  const launchResult =
    args['launch'] === true && isLaunchableTarget(rawTarget)
      ? launchLocalTarget(rawTarget, rendered.text, {
          handoffDir: ctx.store.root,
          ...(cwd ? { cwd } : {}),
          ...ctx.launchDeps,
        })
      : undefined;
  return toolText(
    JSON.stringify(
      {
        capsuleId: capsule.id,
        title: capsule.title,
        source: capsule.source,
        target: capsule.target ?? null,
        messageCount: capsule.messages.length,
        attachedSkills: skills.map((s) => s.name),
        estimatedTokens: rendered.estimatedTokens,
        ...(launchResult
          ? {
              launched: launchResult.launched,
              copied: launchResult.copied,
              appName: launchResult.appName,
              handoffFile: launchResult.handoffFile ?? null,
            }
          : {}),
        hint: launchResult
          ? launchResult.launched
            ? `${launchResult.appName} opened with the handoff on your clipboard (⌘V to paste).`
            : `Handoff copied to clipboard and saved to ${launchResult.handoffFile ?? '~/.unshackled/latest-handoff.md'} (⌘V to paste in ${launchResult.appName}).`
          : `Pull into a web AI or local agent from the extension side panel, or call bridge_pickup(capsuleId="${capsule.id}") in another agent.`,
      },
      null,
      2,
    ),
  );
}

function runPickup(args: Record<string, unknown>, ctx: McpContext) {
  const target = asBridgeTarget(args['target'], 'antigravity');
  const capsuleId = typeof args['capsuleId'] === 'string' ? args['capsuleId'] : undefined;
  const capsule = capsuleId ? ctx.store.getCapsule(capsuleId) : ctx.store.latestCapsule(target);
  if (!capsule) {
    return toolText(capsuleId ? `Capsule not found: ${capsuleId}` : 'No saved capsules found.', true);
  }
  const relay = args['relay'] === true;
  const trim = args['trim'] !== false;
  const budgetTokens = typeof args['budgetTokens'] === 'number' ? args['budgetTokens'] : undefined;

  const rendered = renderCapsule(capsule, {
    target,
    relay,
    trim,
    ...(budgetTokens ? { budgetTokens } : {}),
  });

  if (relay && rendered.lastMessageIndex !== undefined) {
    ctx.store.markRelayed(capsule.id, target, rendered.lastMessageIndex);
  }

  return toolText(rendered.text);
}

function runSessions(args: Record<string, unknown>, ctx: McpContext) {
  const agent = args['agent'] as SessionAgentId | undefined;
  const cwd = typeof args['cwd'] === 'string' ? args['cwd'] : undefined;
  const query = typeof args['query'] === 'string' ? args['query'] : undefined;
  const limit = typeof args['limit'] === 'number' ? args['limit'] : 10;
  const sessions = discoverSessions({
    ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
    ...(agent ? { agent } : {}),
    ...(cwd ? { cwd } : {}),
    ...(query ? { query } : {}),
    limit,
  });
  return toolText(JSON.stringify(sessions, null, 2));
}

function runList(args: Record<string, unknown>, ctx: McpContext) {
  const limit = typeof args['limit'] === 'number' ? args['limit'] : 20;
  const capsules = ctx.store.listCapsules(limit).map((c) => ({
    id: c.id,
    title: c.title,
    source: c.source,
    target: c.target ?? null,
    createdAt: c.createdAt,
    messages: c.messages.length,
    relayedThrough: c.relayedThrough,
  }));
  return toolText(JSON.stringify(capsules, null, 2));
}

function runMemory(args: Record<string, unknown>, ctx: McpContext) {
  const action = args['action'];
  if (action === 'get') {
    return toolText(ctx.store.getPersona() || '(No persona saved yet.)');
  }
  if (action === 'set') {
    const text = typeof args['text'] === 'string' ? args['text'] : '';
    ctx.store.setPersona(text);
    return toolText('Saved portable persona.');
  }
  if (action === 'distil') {
    const discovered = discoverSessions({
      ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
      limit: 30,
    });
    const conversations = discovered
      .map((s) => readSessionFile(s.agent, s.filePath, s.sessionId)?.conversation)
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    const profile = distilMemory(conversations);
    const draft = draftProfileText(profile);
    return toolText(
      JSON.stringify({ profile, draft: draft || '(Not enough local sessions yet.)' }, null, 2),
    );
  }
  return toolText(`Unsupported memory action: ${String(action)}`, true);
}

function runContrast(args: Record<string, unknown>) {
  const raw = Array.isArray(args['answers']) ? args['answers'] : [];
  const answers = raw
    .filter(
      (a): a is { agent: string; content: string } =>
        Boolean(a) &&
        typeof a === 'object' &&
        typeof (a as Record<string, unknown>)['agent'] === 'string' &&
        typeof (a as Record<string, unknown>)['content'] === 'string',
    )
    .map((a) => ({
      platform: `site:${a.agent.trim().toLowerCase()}` as `site:${string}`,
      content: a.content,
    }));
  const result = contrastAnswers(answers);
  return toolText(
    JSON.stringify(
      {
        agreementPercent: Math.round(result.agreement * 100),
        agreed: result.agreed,
        divergences: result.contrasts.map((c) => ({
          agent: c.platform.replace(/^site:/, ''),
          unique: c.unique,
        })),
      },
      null,
      2,
    ),
  );
}

function runSkills(args: Record<string, unknown>, ctx: McpContext) {
  const action = args['action'];
  const origin = args['origin'] as SkillOrigin | undefined;
  const cwd = typeof args['cwd'] === 'string' ? args['cwd'] : ctx.cwd;
  const discoveryOpts = {
    ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
    vaultRoot: ctx.store.root,
    ...(cwd ? { cwd } : {}),
    ...(origin ? { origin } : {}),
  };

  if (action === 'list') {
    const skills = discoverSkills(discoveryOpts).map((s) => ({
      name: s.name,
      origin: s.origin,
      description: s.description,
      sourcePath: s.sourcePath,
    }));
    return toolText(JSON.stringify(skills, null, 2));
  }

  const skillName = typeof args['name'] === 'string' ? args['name'] : '';
  if (!skillName) return toolText('Skill "name" is required.', true);
  const skill = findSkill(skillName, discoveryOpts);
  if (!skill) return toolText(`Skill not found: ${skillName}`, true);

  if (action === 'read') {
    return toolText(`# Skill: ${skill.name} (from ${skill.origin})\n\n${skill.description}\n\n---\n\n${skill.body}`);
  }

  if (action === 'sync') {
    const target = args['target'] as SkillOrigin | undefined;
    if (!target) return toolText('Sync requires a "target" (claude-code, codex, antigravity, shared, project).', true);
    const res = syncSkillToTarget(skill, target, {
      ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
      vaultRoot: ctx.store.root,
      ...(cwd ? { cwd } : {}),
      overwrite: args['overwrite'] === true,
    });
    return toolText(JSON.stringify({ skill: skill.name, from: skill.origin, to: target, ...res }, null, 2));
  }

  return toolText(`Unsupported skills action: ${String(action)}`, true);
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP server on `input`/`output`.
 * Writes ONLY valid single-line JSON-RPC frames to `output`.
 */
export function startMcpStdioServer(
  ctx: Partial<McpContext> = {},
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): { stop: () => void } {
  const fullCtx: McpContext = {
    store: ctx.store ?? createVaultStore(),
    ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
    ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
    ...(ctx.version ? { version: ctx.version } : {}),
  };

  let buffer = '';
  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        let response: JsonRpcResponse | null;
        try {
          const parsed = JSON.parse(line) as JsonRpcRequest;
          response = handleJsonRpc(parsed, fullCtx);
        } catch {
          response = {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON' },
          };
        }
        if (response) output.write(`${JSON.stringify(response)}\n`);
      }
      newline = buffer.indexOf('\n');
    }
  };

  input.on('data', onData);
  return {
    stop: () => {
      input.off('data', onData);
    },
  };
}
