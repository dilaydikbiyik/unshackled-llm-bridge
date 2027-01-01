import {
  createConversation,
  type BridgeConversation,
  type ChatMessage,
  type MessageRole,
} from '@domain/conversation/schema';
import { parseConversation } from '@domain/conversation/serializer';
import type { PlatformId } from '@domain/platforms';

/**
 * Brings a history in from files the user already owns: this extension's own
 * archive, and the official data exports of ChatGPT and Claude.
 *
 * Visiting is the only other way into the archive, so years of chats would
 * have to be opened one by one. The providers' export files hold all of them,
 * and reading a file the user downloaded touches no site and no account.
 */
export interface ArchiveEntry {
  conversation: BridgeConversation;
  /** When the conversation last changed, which is not when it was imported. */
  updatedAt: string;
}

export interface ImportResult {
  entries: ArchiveEntry[];
  /** Records that were recognisably conversations but could not be read. */
  skipped: number;
}

export const ARCHIVE_FORMAT = 'unshackled-archive';
export const ARCHIVE_VERSION = 1;

export function serializeArchive(entries: readonly ArchiveEntry[], exportedAt: string): string {
  return JSON.stringify({ format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, exportedAt, entries });
}

/** Reads one parsed JSON file. Returns null when it is not a format known here. */
export function readArchiveJson(raw: unknown): ImportResult | null {
  if (isRecord(raw) && raw['format'] === ARCHIVE_FORMAT && Array.isArray(raw['entries'])) {
    if (typeof raw['version'] === 'number' && raw['version'] > ARCHIVE_VERSION) return null;
    return collect(raw['entries'], readOwnEntry);
  }
  // A single conversation, as the panel's own JSON export writes it.
  if (isRecord(raw) && 'schemaVersion' in raw) return collect([raw], readOwnConversation);

  if (!Array.isArray(raw)) return null;
  const records = raw.filter(isRecord);
  if (records.some((r) => isRecord(r['mapping']))) return collect(records, readChatGpt);
  if (records.some((r) => Array.isArray(r['chat_messages']))) return collect(records, readClaude);
  return null;
}

function collect(
  items: readonly unknown[],
  read: (item: unknown) => ArchiveEntry | null,
): ImportResult {
  const entries: ArchiveEntry[] = [];
  let skipped = 0;
  for (const item of items) {
    let entry: ArchiveEntry | null = null;
    try {
      entry = read(item);
    } catch {
      // One damaged record must not cost the user the rest of their history.
    }
    if (entry && entry.conversation.messages.length > 0) entries.push(entry);
    else skipped += 1;
  }
  return { entries, skipped };
}

function readOwnEntry(item: unknown): ArchiveEntry | null {
  if (!isRecord(item)) return null;
  const conversation = parseConversation(item['conversation']);
  return { conversation, updatedAt: isoDate(item['updatedAt']) ?? conversation.createdAt };
}

function readOwnConversation(item: unknown): ArchiveEntry {
  const conversation = parseConversation(item);
  return { conversation, updatedAt: conversation.createdAt };
}

// --- ChatGPT: conversations.json ---

/**
 * ChatGPT stores a tree, because editing a message starts a branch. The branch
 * the user last saw ends at `current_node`, and walking up from it gives
 * exactly the conversation the site would show.
 */
function readChatGpt(item: unknown): ArchiveEntry | null {
  if (!isRecord(item) || !isRecord(item['mapping'])) return null;
  const mapping = item['mapping'];
  const id = text(item['conversation_id']) ?? text(item['id']);
  if (!id) return null;

  const path: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let nodeId = text(item['current_node']) ?? lastLeaf(mapping);
  while (nodeId && !seen.has(nodeId)) {
    seen.add(nodeId);
    const node: unknown = mapping[nodeId];
    if (!isRecord(node)) break;
    if (isRecord(node['message'])) path.push(node['message']);
    nodeId = text(node['parent']);
  }

  let model: string | undefined;
  const turns: Turn[] = [];
  for (const message of path.reverse()) {
    const metadata = isRecord(message['metadata']) ? message['metadata'] : {};
    if (metadata['is_visually_hidden_from_conversation'] === true) continue;
    const author = isRecord(message['author']) ? message['author']['role'] : undefined;
    if (author !== 'user' && author !== 'assistant') continue;
    // Addressed to a tool rather than to the user: the site does not show it.
    const recipient = text(message['recipient']);
    if (recipient && recipient !== 'all') continue;
    const content = chatGptText(message['content']);
    if (!content) continue;
    if (author === 'assistant') model = text(metadata['model_slug']) ?? model;
    turns.push({ role: author, content });
  }

  return build('chatgpt', id, item['title'], item['create_time'], item['update_time'], turns, model);
}

function chatGptText(content: unknown): string {
  if (!isRecord(content) || !Array.isArray(content['parts'])) return '';
  const kind = content['content_type'];
  if (kind !== 'text' && kind !== 'multimodal_text') return '';
  return content['parts']
    .map((part) => {
      if (typeof part === 'string') return part;
      if (!isRecord(part)) return '';
      if (typeof part['text'] === 'string') return part['text'];
      // Said rather than dropped: the reader should know something was here.
      return part['content_type'] === 'image_asset_pointer' ? '[image]' : '';
    })
    .filter(Boolean)
    .join('\n')
    // Citation markers are private-use characters only ChatGPT's page renders.
    .replace(/\ue200[^\ue201]*\ue201/g, '')
    .trim();
}

function lastLeaf(mapping: Record<string, unknown>): string | undefined {
  return Object.keys(mapping)
    .reverse()
    .find((key) => {
      const node = mapping[key];
      return isRecord(node) && Array.isArray(node['children']) && node['children'].length === 0;
    });
}

// --- Claude: conversations.json ---

function readClaude(item: unknown): ArchiveEntry | null {
  if (!isRecord(item) || !Array.isArray(item['chat_messages'])) return null;
  const id = text(item['uuid']);
  if (!id) return null;

  const turns: Turn[] = [];
  for (const message of item['chat_messages']) {
    if (!isRecord(message)) continue;
    const sender = message['sender'];
    if (sender !== 'human' && sender !== 'assistant') continue;
    const names = [message['attachments'], message['files']]
      .flatMap((list) => (Array.isArray(list) ? (list as unknown[]) : []))
      .map((file) => (isRecord(file) ? text(file['file_name']) : undefined))
      .filter((name): name is string => name !== undefined);
    const content = [claudeText(message), ...[...new Set(names)].map((n) => `[attachment: ${n}]`)]
      .filter(Boolean)
      .join('\n\n');
    if (content) turns.push({ role: sender === 'human' ? 'user' : 'assistant', content });
  }

  return build('claude', id, item['name'], item['created_at'], item['updated_at'], turns);
}

/** The blocks are preferred: the flat field also carries tool-use placeholders. */
function claudeText(message: Record<string, unknown>): string {
  const blocks = Array.isArray(message['content']) ? message['content'].filter(isRecord) : [];
  const fromBlocks = blocks
    .filter((block) => block['type'] === 'text')
    .map((block) => text(block['text']) ?? '')
    .filter(Boolean)
    .join('\n\n')
    .trim();
  return fromBlocks || (text(message['text'])?.trim() ?? '');
}

// --- Shared ---

interface Turn {
  role: MessageRole;
  content: string;
}

function build(
  platform: PlatformId,
  rawId: string,
  title: unknown,
  created: unknown,
  updated: unknown,
  turns: readonly Turn[],
  model?: string,
): ArchiveEntry {
  const createdAt = isoDate(created) ?? isoDate(updated) ?? new Date(0).toISOString();
  const name = text(title)?.trim();
  return {
    conversation: createConversation({
      // The id the page's adapter derives from the address, so a chat that is
      // imported and later visited stays one record.
      id: `${platform}-${rawId}`,
      sourcePlatform: platform,
      createdAt,
      messages: toMessages(turns),
      attachments: [],
      ...(name ? { title: name } : {}),
      ...(model ? { model } : {}),
    }),
    updatedAt: isoDate(updated) ?? createdAt,
  };
}

/** A reply interrupted by tool calls is stored in pieces and read as one turn. */
function toMessages(turns: readonly Turn[]): ChatMessage[] {
  const merged: Turn[] = [];
  for (const turn of turns) {
    const last = merged.at(-1);
    if (last && last.role === 'assistant' && turn.role === 'assistant') {
      last.content += `\n\n${turn.content}`;
    } else {
      merged.push({ ...turn });
    }
  }
  return merged.map((turn, index) => ({ ...turn, index, attachmentRefs: [] }));
}

/** ChatGPT writes seconds since 1970, everyone else an ISO string. */
function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
