import type { Readable, Writable } from 'node:stream';
import { createCapsule, renderCapsule } from '@domain/bridge/capsule';
import type { ChatMessage } from '@domain/conversation/schema';
import { asBridgeTarget, isSessionAgent, newCapsuleId, packSessionCapsule } from './handoff';
import {
  detectLocalTargets,
  isLaunchableTarget,
  launchLocalTarget,
  type DetectedLocalTarget,
  type LaunchDeps,
} from './launcher';
import { discoverSessions, type SessionAgentId } from './sessions';
import { createVaultStore, type VaultStore } from './store';

/**
 * Chrome Native Messaging Host for Unshackled LLM Bridge.
 *
 * Bridges the Chrome extension directly to the local `~/.unshackled/` vault
 * using Chrome's standard stdio binary framing (4-byte unsigned little-endian
 * length prefix + UTF-8 JSON body). Zero network ports, zero background daemon,
 * strictly local-only.
 */

export const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024; // Chrome's 1 MB host->extension limit.

export interface NativeSessionSummary {
  agent: SessionAgentId;
  sessionId: string;
  updatedAt: string;
  cwd?: string;
  messageCount: number;
  preview: string;
}

export interface NativeRequest {
  type:
    | 'ping'
    | 'capsule/save'
    | 'capsule/launch'
    | 'capsule/list'
    | 'capsule/get'
    | 'capsule/latest'
    | 'session/list'
    | 'session/transfer'
    | 'targets/list'
    | 'persona/get'
    | 'persona/set';
  capsuleId?: string;
  source?: string;
  sourceAgent?: SessionAgentId;
  sessionId?: string;
  query?: string;
  target?: string;
  title?: string;
  model?: string;
  goal?: string;
  personaText?: string;
  messages?: { role: 'user' | 'assistant'; content: string }[];
  text?: string;
  limit?: number;
}

export interface NativeResponse {
  ok: boolean;
  error?: string;
  version?: string;
  vaultRoot?: string;
  capsuleId?: string;
  source?: string;
  title?: string;
  estimatedTokens?: number;
  text?: string;
  launched?: boolean;
  copied?: boolean;
  appName?: string;
  capsules?: { id: string; title: string; source: string; target: string | null; createdAt: string; messages: number }[];
  sessions?: NativeSessionSummary[];
  targets?: DetectedLocalTarget[];
}

export interface NativeHostOptions {
  homeDir?: string;
}

/** Handles one decoded JSON message from the browser extension. */
export function handleNativeMessage(
  req: NativeRequest,
  store: VaultStore = createVaultStore(),
  version = '1.3.0',
  launchDeps?: LaunchDeps,
  options: NativeHostOptions = {},
): NativeResponse {
  switch (req.type) {
    case 'ping':
      return { ok: true, version, vaultRoot: store.root };

    case 'capsule/save':
    case 'capsule/launch': {
      // Launching an already-saved capsule directly into a local app/agent.
      if (req.type === 'capsule/launch' && req.capsuleId && isLaunchableTarget(req.target)) {
        const existing = store.getCapsule(req.capsuleId);
        if (!existing) return { ok: false, error: 'capsule-not-found' };
        const rendered = renderCapsule(existing, {
          target: asBridgeTarget(req.target, 'clipboard'),
          trim: true,
        });
        const result = launchLocalTarget(req.target, rendered.text, {
          handoffDir: store.root,
          ...(existing.workspace?.cwd ? { cwd: existing.workspace.cwd } : {}),
          ...launchDeps,
        });
        return {
          ok: true,
          capsuleId: existing.id,
          title: existing.title,
          estimatedTokens: rendered.estimatedTokens,
          launched: result.launched,
          copied: result.copied,
          appName: result.appName,
        };
      }

      const source = asBridgeTarget(req.source, 'chatgpt');
      const target = req.target ? asBridgeTarget(req.target, 'antigravity') : undefined;
      const rawMessages = Array.isArray(req.messages) ? req.messages : [];
      const messages: ChatMessage[] = rawMessages
        .filter(
          (m): m is { role: 'user' | 'assistant'; content: string } =>
            Boolean(m) &&
            typeof m === 'object' &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string',
        )
        .slice(0, 2000)
        .map((m, index) => ({
          role: m.role,
          content: m.content,
          index,
          attachmentRefs: [],
        }));
      const id = newCapsuleId();
      const capsule = createCapsule({
        id,
        createdAt: new Date().toISOString(),
        source,
        ...(target ? { target } : {}),
        ...(req.title ? { title: req.title } : {}),
        ...(req.model ? { model: req.model } : {}),
        ...(req.goal ? { goal: req.goal } : {}),
        ...(req.personaText ? { personaText: req.personaText } : {}),
        messages,
      });
      store.saveCapsule(capsule);
      const rendered = renderCapsule(capsule, { target: target ?? 'antigravity', trim: true });
      const handoffText = req.text?.trim() ? req.text : rendered.text;

      if (req.type === 'capsule/launch' && isLaunchableTarget(req.target)) {
        const result = launchLocalTarget(req.target, handoffText, {
          handoffDir: store.root,
          ...launchDeps,
        });
        return {
          ok: true,
          capsuleId: capsule.id,
          title: capsule.title,
          estimatedTokens: rendered.estimatedTokens,
          launched: result.launched,
          copied: result.copied,
          appName: result.appName,
        };
      }

      return {
        ok: true,
        capsuleId: capsule.id,
        title: capsule.title,
        estimatedTokens: rendered.estimatedTokens,
      };
    }

    case 'targets/list': {
      const targets = detectLocalTargets({
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
        ...launchDeps,
      });
      return { ok: true, targets };
    }

    case 'session/list': {
      const sessions = discoverSessions({
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
        ...(isSessionAgent(req.sourceAgent) ? { agent: req.sourceAgent } : {}),
        ...(req.query ? { query: req.query } : {}),
        limit: req.limit ?? 15,
      }).map((s) => ({
        agent: s.agent,
        sessionId: s.sessionId,
        updatedAt: s.updatedAt,
        ...(s.cwd ? { cwd: s.cwd } : {}),
        messageCount: s.messageCount,
        preview: s.preview,
      }));
      return { ok: true, sessions };
    }

    case 'session/transfer': {
      if (req.sourceAgent && !isSessionAgent(req.sourceAgent)) {
        return { ok: false, error: 'invalid-source-agent' };
      }
      const target = asBridgeTarget(req.target, 'codex');
      const packed = packSessionCapsule({
        store,
        ...(req.sourceAgent ? { sourceAgent: req.sourceAgent } : {}),
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(req.query ? { query: req.query } : {}),
        target,
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
      });
      if (!packed) return { ok: false, error: 'session-not-found' };
      const { capsule, rendered } = packed;

      // Web targets sent from the Chrome extension expect `{ text }` back so the
      // extension attaches/injects the handoff directly into a new tab; local
      // targets launch immediately via the OS launcher.
      const isWebTarget =
        req.target === 'chatgpt' ||
        req.target === 'claude' ||
        req.target === 'gemini' ||
        req.target === 'deepseek' ||
        (typeof req.target === 'string' && req.target.startsWith('site:'));

      if (!isWebTarget && isLaunchableTarget(req.target)) {
        const result = launchLocalTarget(req.target, rendered.text, {
          handoffDir: store.root,
          ...(packed.cwd ? { cwd: packed.cwd } : {}),
          ...launchDeps,
        });
        return {
          ok: true,
          capsuleId: capsule.id,
          source: capsule.source,
          title: capsule.title,
          estimatedTokens: rendered.estimatedTokens,
          launched: result.launched,
          copied: result.copied,
          appName: result.appName,
        };
      }

      return {
        ok: true,
        capsuleId: capsule.id,
        source: capsule.source,
        title: capsule.title,
        text: rendered.text,
        estimatedTokens: rendered.estimatedTokens,
      };
    }

    case 'capsule/list': {
      const capsules = store.listCapsules(req.limit ?? 20).map((c) => ({
        id: c.id,
        title: c.title,
        source: c.source,
        target: c.target ?? null,
        createdAt: c.createdAt,
        messages: c.messages.length,
      }));
      return { ok: true, capsules };
    }

    case 'capsule/get': {
      const target = asBridgeTarget(req.target, 'chatgpt');
      const capsule = req.capsuleId ? store.getCapsule(req.capsuleId) : store.latestCapsule(req.target);
      if (!capsule) return { ok: false, error: 'capsule-not-found' };
      const rendered = renderCapsule(capsule, { target, trim: true });
      return {
        ok: true,
        capsuleId: capsule.id,
        source: capsule.source,
        title: capsule.title,
        text: rendered.text,
        estimatedTokens: rendered.estimatedTokens,
      };
    }

    case 'capsule/latest': {
      const target = asBridgeTarget(req.target, 'chatgpt');
      const latest = store.latestCapsule(req.target);
      if (!latest) return { ok: false, error: 'no-capsules' };
      const rendered = renderCapsule(latest, { target, trim: true });
      return {
        ok: true,
        capsuleId: latest.id,
        source: latest.source,
        title: latest.title,
        text: rendered.text,
        estimatedTokens: rendered.estimatedTokens,
      };
    }

    case 'persona/get':
      return { ok: true, text: store.getPersona() };

    case 'persona/set':
      store.setPersona(req.text ?? '');
      return { ok: true };

    default:
      return { ok: false, error: `Unknown native message type: ${String((req as { type?: unknown }).type)}` };
  }
}

/** Encodes one JSON object into Chrome Native Messaging framing (4-byte UInt32LE + UTF-8). */
export function encodeNativeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (body.length > MAX_NATIVE_MESSAGE_BYTES) {
    throw new Error(`Native message exceeds ${MAX_NATIVE_MESSAGE_BYTES} bytes.`);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/**
 * Runs the Chrome Native Messaging binary stdio loop on `input`/`output`.
 */
export function startNativeHost(
  store: VaultStore = createVaultStore(),
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): { stop: () => void } {
  let buf = Buffer.alloc(0);

  const onData = (chunk: Buffer | string) => {
    const incoming = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    buf = Buffer.concat([buf, incoming]);

    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len > MAX_NATIVE_MESSAGE_BYTES) {
        output.write(encodeNativeFrame({ ok: false, error: 'message-too-large' }));
        buf = Buffer.alloc(0);
        return;
      }
      if (buf.length < 4 + len) return;
      const bodyStr = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);

      let response: NativeResponse;
      try {
        const req = JSON.parse(bodyStr) as NativeRequest;
        response = handleNativeMessage(req, store);
      } catch (error) {
        response = { ok: false, error: error instanceof Error ? error.message : 'invalid-json' };
      }
      output.write(encodeNativeFrame(response));
    }
  };

  input.on('data', onData);
  return {
    stop: () => {
      input.off('data', onData);
    },
  };
}
