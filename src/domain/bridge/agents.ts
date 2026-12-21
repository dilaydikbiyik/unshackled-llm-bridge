import { isPlatformId, platformLabel, type PlatformId } from '@domain/platforms';

/**
 * Universal target registry for local coding agents, desktop apps, and web
 * chatbots — one source of truth shared by the extension UI, CLI, MCP server,
 * and native messaging host.
 *
 * Pure domain metadata: no filesystem, process, or browser dependencies.
 */
export const AGENT_IDS = [
  'antigravity',
  'antigravity-ide',
  'claude-code',
  'codex',
  'claude-desktop',
  'chatgpt-desktop',
  'cursor',
  'windsurf',
  'gemini-cli',
  'deepseek',
  'clipboard',
] as const;

export type AgentId = (typeof AGENT_IDS)[number];
export type BridgeTargetId = AgentId | PlatformId;

export type LocalTargetKind = 'desktop-app' | 'cli-agent' | 'universal';

export interface AgentInfo {
  id: AgentId;
  label: string;
  /** Prompt format the model/agent parses most cleanly in its UI. */
  format: 'xml' | 'markdown';
  /** True when the agent supports MCP (Model Context Protocol) natively. */
  supportsMcp: boolean;
  /** True when this bridge has a direct local session-log reader for it. */
  hasSessionReader: boolean;
  /** True when this target can be launched locally (app, CLI, or universal clipboard). */
  launchable: boolean;
  kind?: LocalTargetKind;
  /** macOS `.app` bundle names checked in both `/Applications` and `~/Applications`. */
  macApps?: readonly string[];
  /** CLI executable names checked on PATH and common Homebrew/local bin directories. */
  cliBins?: readonly string[];
}

const AGENTS: Record<AgentId, AgentInfo> = {
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    format: 'markdown',
    supportsMcp: true,
    hasSessionReader: true,
    launchable: true,
    kind: 'desktop-app',
    macApps: ['Antigravity', 'Antigravity IDE'],
  },
  'antigravity-ide': {
    id: 'antigravity-ide',
    label: 'Antigravity IDE',
    format: 'markdown',
    supportsMcp: true,
    hasSessionReader: true,
    launchable: true,
    kind: 'desktop-app',
    macApps: ['Antigravity IDE', 'Antigravity'],
  },
  'claude-desktop': {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    format: 'xml',
    supportsMcp: true,
    hasSessionReader: false,
    launchable: true,
    kind: 'desktop-app',
    macApps: ['Claude'],
  },
  'chatgpt-desktop': {
    id: 'chatgpt-desktop',
    label: 'ChatGPT Desktop',
    format: 'markdown',
    supportsMcp: false,
    hasSessionReader: false,
    launchable: true,
    kind: 'desktop-app',
    macApps: ['ChatGPT'],
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    format: 'markdown',
    supportsMcp: true,
    hasSessionReader: true,
    launchable: true,
    kind: 'cli-agent',
    macApps: ['Codex'],
    cliBins: ['codex'],
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    format: 'xml',
    supportsMcp: true,
    hasSessionReader: true,
    launchable: true,
    kind: 'cli-agent',
    cliBins: ['claude'],
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor',
    format: 'markdown',
    supportsMcp: true,
    hasSessionReader: false,
    launchable: true,
    kind: 'desktop-app',
    macApps: ['Cursor'],
  },
  windsurf: {
    id: 'windsurf',
    label: 'Windsurf',
    format: 'markdown',
    supportsMcp: true,
    hasSessionReader: false,
    launchable: true,
    kind: 'desktop-app',
    macApps: ['Windsurf'],
  },
  'gemini-cli': {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    format: 'markdown',
    supportsMcp: true,
    hasSessionReader: false,
    launchable: true,
    kind: 'cli-agent',
    cliBins: ['gemini'],
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    format: 'markdown',
    supportsMcp: false,
    hasSessionReader: false,
    launchable: false,
  },
  clipboard: {
    id: 'clipboard',
    label: 'Any app (Universal Markdown)',
    format: 'markdown',
    supportsMcp: false,
    hasSessionReader: false,
    launchable: true,
    kind: 'universal',
  },
};

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value);
}

export function isBridgeTargetId(value: unknown): value is BridgeTargetId {
  return isAgentId(value) || isPlatformId(value);
}

export function agentInfo(id: AgentId): AgentInfo {
  return AGENTS[id];
}

export function allAgents(): AgentInfo[] {
  return AGENT_IDS.map((id) => AGENTS[id]);
}

export function launchableAgents(): AgentInfo[] {
  return allAgents().filter((a) => a.launchable);
}

export function bridgeTargetLabel(id: BridgeTargetId): string {
  return isAgentId(id) ? AGENTS[id].label : platformLabel(id);
}

export function prefersXmlFormat(id: BridgeTargetId): boolean {
  if (isAgentId(id)) return AGENTS[id].format === 'xml';
  return id === 'claude';
}

/** Git working-tree context carried alongside a coding-agent handoff. */
export interface WorkspaceSnapshot {
  cwd: string;
  branch?: string;
  changedFiles?: string[];
  diffStat?: string;
}
