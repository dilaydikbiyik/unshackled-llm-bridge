import type { ChatMessage } from '@domain/conversation/schema';
import { digestConversation, digestLines } from '@domain/wrap/digest';
import { estimateTokens, sliceTokens, trimToBudget, TRANSFER_TOKEN_BUDGET } from '@domain/wrap/limits';
import {
  bridgeTargetLabel,
  prefersXmlFormat,
  type BridgeTargetId,
  type WorkspaceSnapshot,
} from './agents';

/**
 * A portable, local-only handoff capsule shared across coding agents, CLI,
 * MCP server, and desktop tools.
 *
 * Combines structured state (goal, confirmed decisions, rejected options, open
 * task, workspace git snapshot, optional attached skills) with the normalized
 * conversation transcript so the receiving agent never suffers multi-turn
 * amnesia or re-litigates rejected approaches (Laban et al. 2025/2026).
 */
export interface HandoffCapsule {
  id: string;
  createdAt: string;
  source: BridgeTargetId;
  target?: BridgeTargetId;
  title: string;
  model?: string;
  goal?: string;
  decisions: string[];
  rejected: string[];
  openTask?: string;
  workspace?: WorkspaceSnapshot;
  /** Optional custom skills carried along so the receiving agent follows them. */
  skills?: { name: string; content: string }[];
  personaText?: string;
  messages: ChatMessage[];
  /** Per-target index of the last message already delivered (delta relay). */
  relayedThrough: Record<string, number>;
}

export interface CreateCapsuleInput {
  id: string;
  createdAt: string;
  source: BridgeTargetId;
  target?: BridgeTargetId;
  title?: string;
  model?: string;
  goal?: string;
  decisions?: string[];
  rejected?: string[];
  openTask?: string;
  workspace?: WorkspaceSnapshot;
  skills?: { name: string; content: string }[];
  personaText?: string;
  messages: ChatMessage[];
}

export function createCapsule(input: CreateCapsuleInput): HandoffCapsule {
  const normalizedMessages: ChatMessage[] = input.messages.map((m, idx) => ({
    ...m,
    index: idx,
    attachmentRefs: m.attachmentRefs ?? [],
  }));
  const digest = digestConversation(normalizedMessages);
  const title =
    input.title?.trim() ||
    input.goal?.trim().slice(0, 80) ||
    digest.openRequest?.slice(0, 80) ||
    `${bridgeTargetLabel(input.source)} handoff`;

  return {
    id: input.id,
    createdAt: input.createdAt,
    source: input.source,
    ...(input.target ? { target: input.target } : {}),
    title,
    ...(input.model ? { model: input.model } : {}),
    ...(input.goal?.trim() ? { goal: input.goal.trim() } : {}),
    decisions: (input.decisions ?? []).map((d) => d.trim()).filter(Boolean),
    rejected: (input.rejected ?? []).map((r) => r.trim()).filter(Boolean),
    ...(input.openTask?.trim() ? { openTask: input.openTask.trim() } : {}),
    ...(input.workspace ? { workspace: input.workspace } : {}),
    ...(input.skills?.length ? { skills: input.skills } : {}),
    ...(input.personaText?.trim() ? { personaText: input.personaText.trim() } : {}),
    messages: normalizedMessages,
    relayedThrough: {},
  };
}

export interface RenderCapsuleOptions {
  target: BridgeTargetId;
  /** When true, only messages after `capsule.relayedThrough[target]` are included. */
  relay?: boolean;
  /** When true, middle turns are trimmed/shortened to stay inside `budgetTokens`. */
  trim?: boolean;
  budgetTokens?: number;
}

export interface RenderedCapsule {
  text: string;
  estimatedTokens: number;
  messageCount: number;
  trimmedCount: number;
  truncatedCount: number;
  /** Index of the last message carried, for advancing the relay cursor. */
  lastMessageIndex?: number;
}

/**
 * Formats a capsule into the structure the receiving agent parses best:
 * XML tags for Claude Code / Claude Desktop / Claude Web; Markdown sections
 * for Codex CLI, Antigravity, DeepSeek, ChatGPT, Gemini, and Cursor.
 */
export function renderCapsule(capsule: HandoffCapsule, options: RenderCapsuleOptions): RenderedCapsule {
  const lastRelayed = options.relay ? capsule.relayedThrough[options.target] : undefined;
  const scoped =
    lastRelayed === undefined
      ? capsule.messages
      : capsule.messages.filter((m) => m.index > lastRelayed);

  const prepared = options.trim
    ? trimToBudget(scoped, options.budgetTokens ?? TRANSFER_TOKEN_BUDGET)
    : { messages: scoped, trimmedCount: 0, truncatedCount: 0 };

  const sourceLabel = bridgeTargetLabel(capsule.source);
  const modelNote = capsule.model ? ` (model: ${capsule.model})` : '';
  const elisionParts: string[] = [];
  if (prepared.trimmedCount > 0) {
    elisionParts.push(`${String(prepared.trimmedCount)} earlier messages omitted for length`);
  }
  if (prepared.truncatedCount > 0) {
    elisionParts.push(`${String(prepared.truncatedCount)} messages shortened for length`);
  }
  const elision = elisionParts.length > 0 ? `[${elisionParts.join('; ')}]` : null;

  const digest = digestLines(digestConversation(prepared.messages));
  const text = prefersXmlFormat(options.target)
    ? renderXml(capsule, sourceLabel, modelNote, digest, prepared.messages, elision, lastRelayed !== undefined)
    : renderMarkdown(capsule, sourceLabel, modelNote, digest, prepared.messages, elision, lastRelayed !== undefined);

  const last = scoped.at(-1)?.index;
  return {
    text,
    estimatedTokens: Math.max(estimateTokens(text), sliceTokens(prepared.messages)),
    messageCount: prepared.messages.length,
    trimmedCount: prepared.trimmedCount,
    truncatedCount: prepared.truncatedCount,
    ...(last !== undefined ? { lastMessageIndex: last } : {}),
  };
}

function workspaceLines(ws: WorkspaceSnapshot): string[] {
  const lines = [`Working directory: ${ws.cwd}`];
  if (ws.branch) lines.push(`Git branch: ${ws.branch}`);
  if (ws.changedFiles?.length) lines.push(`Changed files: ${ws.changedFiles.join(', ')}`);
  if (ws.diffStat?.trim()) lines.push(`Diff summary:\n${ws.diffStat.trim()}`);
  return lines;
}

function renderXml(
  capsule: HandoffCapsule,
  source: string,
  modelNote: string,
  digest: string[],
  messages: ChatMessage[],
  elision: string | null,
  isRelayDelta: boolean,
): string {
  const parts: string[] = [];
  if (capsule.personaText) parts.push(`<about_me>\n${capsule.personaText}\n</about_me>`);
  parts.push(
    '<handoff_context>',
    isRelayDelta
      ? `Relay update from ${source}${modelNote} (capsule ${capsule.id}). Only turns since the last handoff are included.`
      : `Handoff from ${source}${modelNote} (capsule ${capsule.id}). Continue this work without re-litigating already confirmed decisions.`,
    '</handoff_context>',
  );
  if (capsule.goal) parts.push(`<goal>\n${capsule.goal}\n</goal>`);
  if (capsule.decisions.length) {
    parts.push('<confirmed_decisions>', ...capsule.decisions.map((d) => `- ${d}`), '</confirmed_decisions>');
  }
  if (capsule.rejected.length) {
    parts.push('<rejected_options>', ...capsule.rejected.map((r) => `- ${r}`), '</rejected_options>');
  }
  if (capsule.openTask) parts.push(`<open_task>\n${capsule.openTask}\n</open_task>`);
  if (capsule.workspace) {
    parts.push('<workspace>', ...workspaceLines(capsule.workspace), '</workspace>');
  }
  if (capsule.skills?.length) {
    parts.push(
      '<attached_skills>',
      ...capsule.skills.map((s) => `<skill name="${s.name}">\n${s.content}\n</skill>`),
      '</attached_skills>',
    );
  }
  if (digest.length && messages.length > 0) parts.push('<summary_stats>', ...digest, '</summary_stats>');
  if (messages.length > 0) {
    const transcript = messages
      .map((m) => `<message role="${m.role}">\n${m.content}\n</message>`)
      .join('\n');
    parts.push('<conversation>', ...(elision ? [elision] : []), transcript, '</conversation>');
  }
  return parts.join('\n\n') + '\n';
}

function renderMarkdown(
  capsule: HandoffCapsule,
  source: string,
  modelNote: string,
  digest: string[],
  messages: ChatMessage[],
  elision: string | null,
  isRelayDelta: boolean,
): string {
  const parts: string[] = [];
  if (capsule.personaText) parts.push(`## About me\n\n${capsule.personaText}`);
  parts.push(
    `## Handoff from ${source}${modelNote}`,
    isRelayDelta
      ? `Capsule \`${capsule.id}\` — relay delta (only turns added since the last handoff).`
      : `Capsule \`${capsule.id}\` — continue this work without re-litigating confirmed decisions.`,
  );
  if (capsule.goal) parts.push(`### Goal\n\n${capsule.goal}`);
  if (capsule.decisions.length) {
    parts.push(`### Confirmed decisions\n\n${capsule.decisions.map((d) => `- ${d}`).join('\n')}`);
  }
  if (capsule.rejected.length) {
    parts.push(`### Rejected options (do not revisit)\n\n${capsule.rejected.map((r) => `- ${r}`).join('\n')}`);
  }
  if (capsule.openTask) parts.push(`### Open task\n\n${capsule.openTask}`);
  if (capsule.workspace) {
    parts.push(`### Workspace state\n\n${workspaceLines(capsule.workspace).map((l) => `- ${l}`).join('\n')}`);
  }
  if (capsule.skills?.length) {
    parts.push(
      `### Attached skills\n\n${capsule.skills.map((s) => `#### Skill: ${s.name}\n\n${s.content}`).join('\n\n')}`,
    );
  }
  if (digest.length && messages.length > 0) {
    parts.push(`### Where this stands\n\n${digest.map((l) => `- ${l}`).join('\n')}`);
  }
  if (messages.length > 0) {
    const header = elision ? `_${elision}_\n\n` : '';
    const transcript = messages
      .map((m) => `**${m.role === 'user' ? 'User' : source}:**\n${m.content}`)
      .join('\n\n---\n\n');
    parts.push(`### Transcript\n\n${header}${transcript}`);
  }
  return parts.join('\n\n') + '\n';
}
