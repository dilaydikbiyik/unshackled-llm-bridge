import { createConversation, type BridgeConversation, type ChatMessage } from '@domain/conversation/schema';
import type { AgentId } from './agents';

/**
 * Pure JSONL transcript parsers for local coding agents.
 *
 * Each parser reads newline-delimited JSON exported by its agent and converts
 * it into the project's normalized `BridgeConversation` — keeping prose and
 * concise tool markers while dropping bloated raw tool outputs and internal
 * chain-of-thought traces that cause context rot.
 */

export interface ParsedAgentSession {
  agent: Extract<AgentId, 'claude-code' | 'codex' | 'antigravity'>;
  sessionId: string;
  cwd?: string;
  branch?: string;
  /** Optional short human title/focus inferred from session metadata or tool calls. */
  titleHint?: string;
  conversation: BridgeConversation;
}

interface RawRecord {
  [key: string]: unknown;
}

function parseJsonLines(jsonl: string): RawRecord[] {
  const out: RawRecord[] = [];
  for (const rawLine of jsonl.split('\n')) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push(parsed as RawRecord);
      }
    } catch {
      // A live session file may have a partially flushed trailing line; skip it.
    }
  }
  return out;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * Parses a Claude Code session transcript (`~/.claude/projects/<proj>/<id>.jsonl`).
 * Keeps user prompts and assistant text replies, summarizing tool calls as
 * compact one-line markers and skipping verbose `tool_result` / `thinking` blocks.
 */
export function parseClaudeCodeJsonl(jsonl: string, fallbackId = 'claude-session'): ParsedAgentSession {
  const records = parseJsonLines(jsonl);
  const messages: ChatMessage[] = [];
  let sessionId = fallbackId;
  let cwd: string | undefined;
  let branch: string | undefined;
  let model: string | undefined;
  let createdAt: string | undefined;

  for (const rec of records) {
    if (!cwd) cwd = asString(rec['cwd']);
    if (!branch) branch = asString(rec['gitBranch']);
    const sid = asString(rec['sessionId']);
    if (sid) sessionId = sid;
    const ts = asString(rec['timestamp']);
    if (!createdAt && ts) createdAt = ts;

    const type = rec['type'];
    if (type !== 'user' && type !== 'assistant') continue;
    const msg = rec['message'] as RawRecord | undefined;
    if (!msg || typeof msg !== 'object') continue;
    if (!model) model = asString(msg['model']);

    const content = extractClaudeContent(msg['content'], type);
    if (!content) continue;
    pushMerged(messages, type, content, ts);
  }

  return {
    agent: 'claude-code',
    sessionId,
    ...(cwd ? { cwd } : {}),
    ...(branch ? { branch } : {}),
    conversation: createConversation({
      id: sessionId,
      sourcePlatform: 'site:claude-code',
      ...(model ? { model } : {}),
      createdAt: createdAt ?? new Date(0).toISOString(),
      messages,
      attachments: [],
    }),
  };
}

function extractClaudeContent(raw: unknown, role: 'user' | 'assistant'): string {
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  const parts: string[] = [];
  const tools: string[] = [];
  for (const block of raw) {
    if (!block || typeof block !== 'object') continue;
    const item = block as RawRecord;
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      const text = item['text'].trim();
      if (text) parts.push(text);
    } else if (role === 'assistant' && item['type'] === 'tool_use' && typeof item['name'] === 'string') {
      tools.push(item['name']);
    }
  }
  if (parts.length === 0 && tools.length > 0) {
    return `[used tools: ${tools.join(', ')}]`;
  }
  return parts.join('\n\n').trim();
}

/**
 * Parses an OpenAI Codex CLI rollout file (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
 * Reads `session_meta` for workspace/branch metadata and extracts user/assistant
 * messages from `response_item` and `event_msg` entries.
 */
export function parseCodexJsonl(jsonl: string, fallbackId = 'codex-session'): ParsedAgentSession {
  const records = parseJsonLines(jsonl);
  const messages: ChatMessage[] = [];
  let sessionId = fallbackId;
  let cwd: string | undefined;
  let branch: string | undefined;
  let model: string | undefined;
  let createdAt: string | undefined;

  for (const rec of records) {
    const ts = asString(rec['timestamp']);
    if (!createdAt && ts) createdAt = ts;
    const type = rec['type'];
    const payload = rec['payload'] as RawRecord | undefined;
    if (!payload || typeof payload !== 'object') continue;

    if (type === 'session_meta') {
      const id = asString(payload['id']);
      if (id) sessionId = id;
      cwd = asString(payload['cwd']) ?? cwd;
      model = asString(payload['model']) ?? asString(payload['model_provider']) ?? model;
      const git = payload['git'] as RawRecord | undefined;
      if (git) branch = asString(git['branch']) ?? branch;
      continue;
    }

    if (type === 'turn_context') {
      model = asString(payload['model']) ?? model;
      cwd = asString(payload['cwd']) ?? cwd;
      continue;
    }

    if (type === 'response_item' && payload['type'] === 'message') {
      const role = payload['role'];
      if (role !== 'user' && role !== 'assistant') continue;
      const text = extractCodexContent(payload['content']);
      if (text) pushMerged(messages, role, text, ts);
      continue;
    }

    if (type === 'event_msg') {
      const evType = payload['type'];
      if (evType === 'user_message') {
        const text = asString(payload['message']) ?? asString(payload['text']);
        if (text) pushMerged(messages, 'user', text.trim(), ts);
      } else if (evType === 'agent_message') {
        const text = asString(payload['message']) ?? asString(payload['text']);
        if (text) pushMerged(messages, 'assistant', text.trim(), ts);
      }
    }
  }

  return {
    agent: 'codex',
    sessionId,
    ...(cwd ? { cwd } : {}),
    ...(branch ? { branch } : {}),
    conversation: createConversation({
      id: sessionId,
      sourcePlatform: 'site:codex',
      ...(model ? { model } : {}),
      createdAt: createdAt ?? new Date(0).toISOString(),
      messages,
      attachments: [],
    }),
  };
}

function extractCodexContent(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  const parts: string[] = [];
  for (const block of raw) {
    if (!block || typeof block !== 'object') continue;
    const item = block as RawRecord;
    const text = asString(item['text']);
    if (text && (item['type'] === 'input_text' || item['type'] === 'output_text' || item['type'] === 'text')) {
      parts.push(text.trim());
    }
  }
  return parts.join('\n\n').trim();
}

/**
 * Parses an Antigravity conversation transcript
 * (`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`).
 * Extracts clean user requests (stripping `<USER_REQUEST>`/`<ADDITIONAL_METADATA>`
 * envelopes) and assistant responses from `PLANNER_RESPONSE` records.
 */
export function parseAntigravityJsonl(jsonl: string, fallbackId = 'antigravity-session'): ParsedAgentSession {
  const records = parseJsonLines(jsonl);
  const messages: ChatMessage[] = [];
  const observedPaths: string[] = [];
  let model: string | undefined;
  let createdAt: string | undefined;
  let titleHint: string | undefined;

  for (const rec of records) {
    const ts = asString(rec['created_at']);
    if (!createdAt && ts) createdAt = ts;
    if (!model) model = asString(rec['model']);

    const type = rec['type'];
    if (type === 'USER_INPUT' && rec['source'] === 'USER_EXPLICIT') {
      const raw = asString(rec['content']);
      if (!raw) continue;
      const cleaned = unwrapUserRequest(raw);
      if (cleaned) pushMerged(messages, 'user', cleaned, ts);
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const toolCalls = rec['tool_calls'];
      if (Array.isArray(toolCalls)) {
        for (const call of toolCalls) {
          if (!call || typeof call !== 'object') continue;
          const item = call as RawRecord;
          const args = item['args'] as RawRecord | undefined;
          if (!args || typeof args !== 'object') continue;
          if (!titleHint && item['name'] === 'update_focus') {
            const rawFocus = asString(args['focus']);
            if (rawFocus) titleHint = rawFocus.replace(/^"+|"+$/g, '').trim();
          }
          for (const key of ['Cwd', 'Path', 'TargetFile']) {
            const p = asString(args[key]);
            if (p && p.startsWith('/') && !p.includes('/.gemini/') && !p.includes('/.unshackled/')) {
              observedPaths.push(p.replace(/^"+|"+$/g, ''));
            }
          }
        }
      }

      const response = asString(rec['response']) ?? asString(rec['content']);
      if (response) {
        pushMerged(messages, 'assistant', response.trim(), ts);
      }
    }
  }

  const cwd = inferWorkspaceDir(observedPaths);

  return {
    agent: 'antigravity',
    sessionId: fallbackId,
    ...(cwd ? { cwd } : {}),
    ...(titleHint ? { titleHint } : {}),
    conversation: createConversation({
      id: fallbackId,
      sourcePlatform: 'site:antigravity',
      ...(model ? { model } : {}),
      createdAt: createdAt ?? new Date(0).toISOString(),
      messages,
      attachments: [],
    }),
  };
}

/**
 * Infers the workspace root directory from observed file paths in Antigravity
 * tool calls (e.g. `/Users/me/proj/src/a.ts` & `/Users/me/proj/package.json`
 * -> `/Users/me/proj`). Returns undefined if paths have no sensible project root.
 */
function inferWorkspaceDir(paths: readonly string[]): string | undefined {
  if (paths.length === 0) return undefined;
  const dirs = paths.map((p) => {
    const clean = p.replace(/\/+$/, '');
    const last = clean.lastIndexOf('/');
    const tail = clean.slice(last + 1);
    return tail.includes('.') ? clean.slice(0, last) : clean;
  });
  const split = dirs.map((d) => d.split('/').filter(Boolean));
  const first = split[0];
  if (!first || first.length < 2) return undefined;
  let shared = first.length;
  for (const parts of split.slice(1)) {
    let i = 0;
    while (i < shared && i < parts.length && parts[i] === first[i]) i += 1;
    shared = i;
  }
  // Drop trailing `src` / `docs` / `scripts` if all observed calls touched one subfolder.
  while (shared > 2 && /^(src|docs|scripts|e2e|tests?)$/.test(first[shared - 1] ?? '')) {
    shared -= 1;
  }
  if (shared < 2) return undefined;
  return `/${first.slice(0, shared).join('/')}`;
}

function unwrapUserRequest(raw: string): string {
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(raw);
  return (match?.[1] ?? raw).trim();
}

/** Appends a message, deduplicating immediate identical echoes (e.g. Codex event_msg + response_item). */
function pushMerged(
  messages: ChatMessage[],
  role: 'user' | 'assistant',
  content: string,
  timestamp?: string,
): void {
  const prev = messages.at(-1);
  if (prev && prev.role === role && prev.content === content) return;
  messages.push({
    role,
    content,
    index: messages.length,
    attachmentRefs: [],
    ...(timestamp ? { timestamp } : {}),
  });
}
