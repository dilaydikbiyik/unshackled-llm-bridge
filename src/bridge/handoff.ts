import { randomBytes } from 'node:crypto';
import { isBridgeTargetId, type BridgeTargetId } from '@domain/bridge/agents';
import { createCapsule, renderCapsule, type HandoffCapsule, type RenderedCapsule } from '@domain/bridge/capsule';
import {
  captureWorkspaceSnapshot,
  loadAgentSession,
  type SessionAgentId,
} from './sessions';
import { findSkill } from './skills-fs';
import type { VaultStore } from './store';

/**
 * Shared bridge orchestration helpers used by the CLI, MCP server, and Chrome
 * Native Messaging host so target parsing, capsule IDs, and session packing
 * live in one place instead of being duplicated across entrypoints.
 */
export const SESSION_AGENTS: readonly SessionAgentId[] = ['claude-code', 'codex', 'antigravity'];

export function isSessionAgent(value: unknown): value is SessionAgentId {
  return typeof value === 'string' && (SESSION_AGENTS as readonly string[]).includes(value);
}

export function asBridgeTarget(raw: unknown, fallback: BridgeTargetId): BridgeTargetId {
  if (isBridgeTargetId(raw)) return raw;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return `site:${raw.trim().toLowerCase()}`;
  }
  return fallback;
}

export function newCapsuleId(): string {
  return `cap-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

export interface PackSessionOptions {
  store: VaultStore;
  sourceAgent?: SessionAgentId;
  sessionId?: string;
  query?: string;
  target: BridgeTargetId;
  homeDir?: string;
  cwd?: string;
  skillNames?: readonly string[];
  includeGit?: boolean;
  includePersona?: boolean;
  trim?: boolean;
}

export interface PackedSessionResult {
  capsule: HandoffCapsule;
  rendered: RenderedCapsule;
  cwd?: string;
}

/**
 * Loads a local agent session from disk (or the newest session across all
 * supported agents when `sourceAgent` is omitted), attaches git workspace
 * state, optional skills, and portable persona, persists it to `~/.unshackled/`,
 * and renders it for `target`.
 */
export function packSessionCapsule(options: PackSessionOptions): PackedSessionResult | null {
  const loaded = loadAgentSession(options.sourceAgent, {
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    ...(options.query ? { query: options.query } : {}),
    ...(options.cwd && !options.sessionId && !options.query ? { cwd: options.cwd } : {}),
  });
  if (!loaded) return null;

  const effectiveCwd = loaded.cwd ?? options.cwd;
  const includeGit = options.includeGit !== false;
  const workspace =
    effectiveCwd && includeGit
      ? captureWorkspaceSnapshot(effectiveCwd)
      : effectiveCwd
        ? { cwd: effectiveCwd }
        : undefined;

  const personaText = options.includePersona !== false ? options.store.getPersona() : '';
  const skills = (options.skillNames ?? [])
    .map((name) =>
      findSkill(name, {
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
        vaultRoot: options.store.root,
        ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
      }),
    )
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .map((s) => ({ name: s.name, content: s.body }));

  const capsule = createCapsule({
    id: newCapsuleId(),
    createdAt: new Date().toISOString(),
    source: loaded.agent,
    target: options.target,
    ...(loaded.conversation.model ? { model: loaded.conversation.model } : {}),
    ...(workspace ? { workspace } : {}),
    ...(skills.length ? { skills } : {}),
    ...(personaText ? { personaText } : {}),
    messages: loaded.conversation.messages,
  });

  options.store.saveCapsule(capsule);
  const rendered = renderCapsule(capsule, {
    target: options.target,
    trim: options.trim !== false,
  });

  return {
    capsule,
    rendered,
    ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
  };
}
