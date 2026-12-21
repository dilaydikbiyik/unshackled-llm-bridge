import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AgentId, WorkspaceSnapshot } from '@domain/bridge/agents';
import {
  parseAntigravityJsonl,
  parseClaudeCodeJsonl,
  parseCodexJsonl,
  type ParsedAgentSession,
} from '@domain/bridge/parsers';

export type SessionAgentId = Extract<AgentId, 'claude-code' | 'codex' | 'antigravity'>;

export interface DiscoveredSession {
  agent: SessionAgentId;
  sessionId: string;
  filePath: string;
  updatedAt: string;
  mtimeMs: number;
  cwd?: string;
  branch?: string;
  messageCount: number;
  preview: string;
}

export interface DiscoverSessionsOptions {
  homeDir?: string;
  agent?: SessionAgentId;
  cwd?: string;
  /** Optional case-insensitive filter matched against id, cwd, preview, or transcript text. */
  query?: string;
  limit?: number;
}

interface CandidateFile {
  agent: SessionAgentId;
  filePath: string;
  fallbackId: string;
  mtimeMs: number;
}

/**
 * Discovers recent local agent sessions on disk across Claude Code, Codex CLI,
 * and Antigravity — sorted newest first. Nothing leaves the machine.
 */
export function discoverSessions(options: DiscoverSessionsOptions = {}): DiscoveredSession[] {
  const home = options.homeDir ?? homedir();
  const limit = options.limit ?? 15;
  const agents: SessionAgentId[] = options.agent
    ? [options.agent]
    : ['claude-code', 'codex', 'antigravity'];

  const candidates: CandidateFile[] = [];
  for (const agent of agents) {
    if (agent === 'claude-code') candidates.push(...findClaudeCodeFiles(home));
    else if (agent === 'codex') candidates.push(...findCodexFiles(home));
    else if (agent === 'antigravity') candidates.push(...findAntigravityFiles(home));
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const query = options.query?.trim().toLowerCase();
  const results: DiscoveredSession[] = [];
  // Scan more than `limit` so cwd/query filtering or empty transcripts don't starve results.
  const scanLimit = query ? Math.max(limit * 8, 80) : Math.max(limit * 4, 40);
  for (const candidate of candidates.slice(0, scanLimit)) {
    if (results.length >= limit) break;
    const parsed = readSessionFile(candidate.agent, candidate.filePath, candidate.fallbackId);
    if (!parsed || parsed.conversation.messages.length === 0) continue;
    // Skip internal subagent transcripts that have no explicit user turn.
    const userMessages = parsed.conversation.messages.filter((m) => m.role === 'user');
    if (userMessages.length === 0) continue;
    if (options.cwd && parsed.cwd && !parsed.cwd.startsWith(options.cwd)) continue;
    const artifactTitle =
      candidate.agent === 'antigravity' ? readBrainArtifactHeading(candidate.filePath) : undefined;
    const preview = pickSessionPreview(userMessages, artifactTitle ?? parsed.titleHint);
    if (query && !matchesQuery(parsed, preview, query)) continue;
    results.push({
      agent: candidate.agent,
      sessionId: parsed.sessionId,
      filePath: candidate.filePath,
      updatedAt: new Date(candidate.mtimeMs).toISOString(),
      mtimeMs: candidate.mtimeMs,
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
      ...(parsed.branch ? { branch: parsed.branch } : {}),
      messageCount: parsed.conversation.messages.length,
      preview,
    });
  }
  return results;
}

function pickSessionPreview(userMessages: { content: string }[], titleHint?: string): string {
  const clean = (raw: string) =>
    raw
      .replace(/<pasted_content[^>]*>/g, '')
      .replace(/<\/pasted_content>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const cleaned = userMessages.map((m) => clean(m.content)).filter(Boolean);
  const substantive = cleaned.find((text) => text.length > 14 && !/^(continue|devam)\b/i.test(text));
  if (titleHint && (!substantive || /^continue\b/i.test(cleaned[0] ?? ''))) {
    return titleHint.slice(0, 120);
  }
  return (substantive ?? titleHint ?? cleaned[0] ?? '').slice(0, 120);
}

/** Reads the first `# Heading` from an Antigravity brain markdown artifact if present. */
function readBrainArtifactHeading(transcriptPath: string): string | undefined {
  const brainDir = dirname(dirname(dirname(transcriptPath)));
  for (const name of ['implementation_plan.md', 'walkthrough.md', 'task.md']) {
    const file = join(brainDir, name);
    if (!existsSync(file)) continue;
    try {
      const head = readFileSync(file, 'utf8').slice(0, 600);
      const match = /^#\s+(.+)$/m.exec(head);
      if (match?.[1]?.trim()) return match[1].trim();
    } catch {
      // Ignore unreadable artifact files.
    }
  }
  return undefined;
}

function matchesQuery(parsed: ParsedAgentSession, preview: string, query: string): boolean {
  if (parsed.sessionId.toLowerCase().includes(query)) return true;
  if (parsed.cwd?.toLowerCase().includes(query)) return true;
  if (preview.toLowerCase().includes(query)) return true;
  return parsed.conversation.messages.some((m) => m.content.toLowerCase().includes(query));
}

/** Loads a specific session by id, fuzzy query, or the newest one across agents when omitted. */
export function loadAgentSession(
  agent?: SessionAgentId,
  options: { homeDir?: string; sessionId?: string; query?: string; cwd?: string } = {},
): ParsedAgentSession | null {
  const discovered = discoverSessions({
    ...(agent ? { agent } : {}),
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.query ? { query: options.query } : {}),
    ...(options.cwd && (!options.sessionId || options.sessionId === 'latest') ? { cwd: options.cwd } : {}),
    limit: 30,
  });
  const match =
    !options.sessionId || options.sessionId === 'latest'
      ? discovered[0]
      : discovered.find((s) => s.sessionId === options.sessionId || s.sessionId.startsWith(options.sessionId!));
  if (!match) return null;
  return readSessionFile(match.agent, match.filePath, match.sessionId);
}

const MAX_SESSION_FILE_BYTES = 50 * 1024 * 1024;

export function readSessionFile(
  agent: SessionAgentId,
  filePath: string,
  fallbackId: string,
): ParsedAgentSession | null {
  try {
    if (statSync(filePath).size > MAX_SESSION_FILE_BYTES) return null;
    const raw = readFileSync(filePath, 'utf8');
    if (agent === 'claude-code') return parseClaudeCodeJsonl(raw, fallbackId);
    if (agent === 'codex') return parseCodexJsonl(raw, fallbackId);
    return parseAntigravityJsonl(raw, fallbackId);
  } catch {
    return null;
  }
}

/**
 * Captures concise git working-tree context for coding-agent handoffs.
 * Fails softly (returns `{ cwd }`) outside git repos or in restricted sandboxes.
 */
export function captureWorkspaceSnapshot(cwd: string): WorkspaceSnapshot {
  const git = (args: string[]): string | undefined => {
    try {
      const out = execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
      }).trim();
      return out || undefined;
    } catch {
      return undefined;
    }
  };

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = git(['status', '--porcelain']);
  const changedFiles = status
    ? status
        .split('\n')
        .map((line) => line.slice(3).trim())
        .filter(Boolean)
        .slice(0, 30)
    : undefined;
  const diffStat = git(['diff', '--stat']);

  return {
    cwd,
    ...(branch ? { branch } : {}),
    ...(changedFiles?.length ? { changedFiles } : {}),
    ...(diffStat ? { diffStat } : {}),
  };
}

function safeReadDir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function safeMtime(filePath: string): number | null {
  try {
    const st = statSync(filePath);
    return st.isFile() ? st.mtimeMs : null;
  } catch {
    return null;
  }
}

function findClaudeCodeFiles(home: string): CandidateFile[] {
  const root = join(home, '.claude', 'projects');
  const out: CandidateFile[] = [];
  for (const projectDir of safeReadDir(root)) {
    const fullDir = join(root, projectDir);
    for (const file of safeReadDir(fullDir)) {
      if (!file.endsWith('.jsonl')) continue;
      const filePath = join(fullDir, file);
      const mtimeMs = safeMtime(filePath);
      if (mtimeMs !== null) {
        out.push({
          agent: 'claude-code',
          filePath,
          fallbackId: basename(file, '.jsonl'),
          mtimeMs,
        });
      }
    }
  }
  return out;
}

function findCodexFiles(home: string): CandidateFile[] {
  const root = join(home, '.codex', 'sessions');
  const out: CandidateFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    for (const entry of safeReadDir(dir)) {
      const full = join(dir, entry);
      if (entry.endsWith('.jsonl')) {
        const mtimeMs = safeMtime(full);
        if (mtimeMs !== null) {
          out.push({
            agent: 'codex',
            filePath: full,
            fallbackId: basename(entry, '.jsonl'),
            mtimeMs,
          });
        }
      } else {
        try {
          if (statSync(full).isDirectory()) walk(full, depth + 1);
        } catch {
          // ignore unreadable entries
        }
      }
    }
  };
  walk(root, 0);
  return out;
}

function findAntigravityFiles(home: string): CandidateFile[] {
  const root = join(home, '.gemini', 'antigravity', 'brain');
  const out: CandidateFile[] = [];
  for (const convId of safeReadDir(root)) {
    const filePath = join(root, convId, '.system_generated', 'logs', 'transcript.jsonl');
    const mtimeMs = safeMtime(filePath);
    if (mtimeMs !== null) {
      out.push({
        agent: 'antigravity',
        filePath,
        fallbackId: convId,
        mtimeMs,
      });
    }
  }
  return out;
}
