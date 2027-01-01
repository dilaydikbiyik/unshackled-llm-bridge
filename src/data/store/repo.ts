import type { BridgeConversation } from '@domain/conversation/schema';
import { parseConversation, serializeConversation } from '@domain/conversation/serializer';
import type { PlatformId } from '@domain/platforms';
import type { ArchiveEntry } from '@domain/archive/import';
import type {
  ArchiveHit,
  ArchivePage,
  CapturedAttachmentMeta,
  ForkLineage,
  ImportSummary,
} from '@shared/messages';
import {
  createDatabase,
  type BridgeDatabase,
  type ConversationRecord,
  type ForkRecord,
} from './db';

/**
 * Data-access layer over Dexie. IMPORTANT: only extension-context code
 * (service worker, side panel) may import this — a content script would write
 * into the host page's origin database instead of ours.
 */

let db: BridgeDatabase | null = null;

function getDb(): BridgeDatabase {
  db ??= createDatabase();
  return db;
}

/** Test seam: point the repository at another database, e.g. one per test. */
export function useDatabase(next: BridgeDatabase): void {
  db = next;
}

// --- Attachments (file sandbox) ---

export async function saveAttachment(
  meta: Omit<CapturedAttachmentMeta, 'id' | 'sha256'>,
  bytes: Uint8Array,
): Promise<CapturedAttachmentMeta> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');

  const existing = await getDb()
    .attachments.where('sha256')
    .equals(sha256)
    .and((a) => a.conversationKey === meta.conversationKey)
    .first();
  if (existing) return toMeta(existing);

  const record = {
    id: crypto.randomUUID(),
    name: meta.name,
    mime: meta.mime,
    size: meta.size,
    sha256,
    sourcePlatform: meta.sourcePlatform,
    conversationKey: meta.conversationKey,
    createdAt: meta.capturedAt,
    // Kept, or the filter that keeps a fork's transcript out of the next
    // fork has nothing to filter on: it was dropped here, and each fork
    // carried the one before it — re-uploaded, and read as a document.
    ...(meta.generated ? { generated: true } : {}),
    blob: new Blob([bytes.slice().buffer], { type: meta.mime }),
  };
  await getDb().attachments.add(record);
  return toMeta(record);
}

export async function listAttachments(conversationKey: string): Promise<CapturedAttachmentMeta[]> {
  const records = await getDb().attachments.where('conversationKey').equals(conversationKey).toArray();
  return records.map(toMeta);
}

/**
 * Moves captured files from one conversation key to another.
 *
 * Files are keyed by the conversation they were seen in, and a new chat has no
 * id until the first message is sent — so a file attached before that was
 * stored under the bare path and the fork, looking under the real one, found
 * nothing. The most ordinary case there is: open a new chat, attach a
 * document, talk about it, fork.
 */
export async function rekeyAttachments(from: string, to: string): Promise<number> {
  if (from === to) return 0;
  return getDb().attachments.where('conversationKey').equals(from).modify({ conversationKey: to });
}

export async function getAttachment(
  id: string,
): Promise<{ meta: CapturedAttachmentMeta; blob: Blob } | null> {
  const record = await getDb().attachments.get(id);
  return record ? { meta: toMeta(record), blob: record.blob } : null;
}

function toMeta(record: {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  sourcePlatform: PlatformId;
  conversationKey: string;
  createdAt: string;
  generated?: boolean;
}): CapturedAttachmentMeta {
  return {
    id: record.id,
    name: record.name,
    mime: record.mime,
    size: record.size,
    sha256: record.sha256,
    sourcePlatform: record.sourcePlatform,
    conversationKey: record.conversationKey,
    capturedAt: record.createdAt,
    ...(record.generated ? { generated: true } : {}),
  };
}

// --- Archive ---

export async function saveConversation(conversation: BridgeConversation): Promise<void> {
  await getDb().conversations.put(toRecord(conversation, new Date().toISOString()));
}

function toRecord(conversation: BridgeConversation, updatedAt: string): ConversationRecord {
  return {
    id: conversation.id,
    sourcePlatform: conversation.sourcePlatform,
    title: conversation.title ?? firstLine(conversation),
    createdAt: conversation.createdAt,
    updatedAt,
    data: serializeConversation(conversation),
  };
}

/**
 * Adds conversations read from a file. An import never costs the user
 * anything: where the archive already holds the same conversation, the longer
 * copy stays, so an old backup cannot overwrite what has been said since.
 */
export async function importConversations(entries: readonly ArchiveEntry[]): Promise<ImportSummary> {
  const db = getDb();
  return db.transaction('rw', db.conversations, async () => {
    const summary: ImportSummary = { added: 0, updated: 0, kept: 0 };
    for (const { conversation, updatedAt } of entries) {
      const existing = await db.conversations.get(conversation.id);
      if (existing) {
        const held = parseConversation(JSON.parse(existing.data)).messages.length;
        if (held >= conversation.messages.length) {
          summary.kept += 1;
          continue;
        }
      }
      await db.conversations.put(toRecord(conversation, updatedAt));
      summary[existing ? 'updated' : 'added'] += 1;
    }
    return summary;
  });
}

/** Browsers refuse a message above 64 MB, so a page ends well before that. */
const PAGE_MAX_CHARS = 8_000_000;
const PAGE_MAX_RECORDS = 100;

/** The archive in pieces, by id so that no record is missed or repeated. */
export async function readArchivePage(after = ''): Promise<ArchivePage> {
  const records = await getDb()
    .conversations.where('id')
    .above(after)
    .limit(PAGE_MAX_RECORDS)
    .toArray();
  const items: ArchivePage['items'] = [];
  let size = 0;
  for (const record of records) {
    if (items.length > 0 && size + record.data.length > PAGE_MAX_CHARS) break;
    size += record.data.length;
    items.push({
      conversation: parseConversation(JSON.parse(record.data)),
      updatedAt: record.updatedAt,
      forks: (await listForksFrom(record.id)).map(({ targetPlatform, cutIndex, createdAt }) => ({
        targetPlatform,
        cutIndex,
        createdAt,
      })),
    });
  }
  const done = items.length === records.length && records.length < PAGE_MAX_RECORDS;
  const last = items.at(-1)?.conversation.id;
  return { items, ...(done || last === undefined ? {} : { next: last }) };
}

/** Removes a conversation and the record of where it was forked to. */
export async function deleteConversation(id: string): Promise<void> {
  const db = getDb();
  await db.transaction('rw', db.conversations, db.forks, async () => {
    await db.conversations.delete(id);
    await db.forks.where('sourceConversationId').equals(id).delete();
  });
}

export async function getConversation(id: string): Promise<BridgeConversation | null> {
  const record = await getDb().conversations.get(id);
  return record ? parseConversation(JSON.parse(record.data)) : null;
}

/**
 * Every archived conversation, newest first, for distilling a portable profile.
 * Capped because the profile only needs enough to see a pattern, and a whole
 * archive would be read into memory to find one.
 */
export async function listConversations(limit = 200): Promise<BridgeConversation[]> {
  const records = await getDb()
    .conversations.orderBy('updatedAt')
    .reverse()
    .limit(limit)
    .toArray();
  return records.map((record) => parseConversation(JSON.parse(record.data)));
}

/**
 * How many conversations a search holds in memory at a time.
 *
 * A search used to stop after the 500 most recent, which was harmless while
 * visiting was the only way in. An imported history holds thousands, and a
 * search that silently ignores the old ones answers "did I ever discuss this?"
 * wrongly. It now reads on until it has enough results, a batch at a time.
 */
export const SEARCH_BATCH = 200;

/** Local full-text search, newest first; an empty query lists the most recent. */
export async function searchConversations(
  query: string,
  platform?: PlatformId,
  limit = 20,
): Promise<ArchiveHit[]> {
  const needle = query.trim().toLowerCase();
  // The stored text is JSON, where a quote or a line break is escaped.
  const stored = JSON.stringify(needle).slice(1, -1);
  const hits: ArchiveHit[] = [];
  for (let offset = 0; hits.length < limit; offset += SEARCH_BATCH) {
    const records = await getDb()
      .conversations.orderBy('updatedAt')
      .reverse()
      .offset(offset)
      .limit(SEARCH_BATCH)
      .toArray();
    for (const record of records) {
      if (hits.length >= limit) break;
      if (platform && record.sourcePlatform !== platform) continue;
      const snippet = needle ? matchIn(record, needle, stored) : '';
      if (snippet === null) continue;
      hits.push({
        id: record.id,
        sourcePlatform: record.sourcePlatform,
        title: record.title,
        snippet,
        updatedAt: record.updatedAt,
      });
    }
    if (records.length < SEARCH_BATCH) break;
  }
  return hits;
}

/** The text around a match, empty when only the title matches, null for none. */
function matchIn(record: ConversationRecord, needle: string, stored: string): string | null {
  const inTitle = record.title.toLowerCase().includes(needle);
  // A string test rules a record out far more cheaply than parsing it does.
  if (!record.data.toLowerCase().includes(stored)) return inTitle ? '' : null;
  const match = parseConversation(JSON.parse(record.data)).messages.find((m) =>
    m.content.toLowerCase().includes(needle),
  );
  if (match) return snippetAround(match.content, needle);
  return inTitle ? '' : null;
}

// --- Fork lineage ---

/** Every fork taken from a conversation, oldest first. */
export async function listForksFrom(sourceConversationId: string): Promise<ForkRecord[]> {
  return getDb().forks.where('sourceConversationId').equals(sourceConversationId).sortBy('createdAt');
}

/**
 * Fork records are ordered by their timestamp, and two forks taken in the same
 * millisecond had the same one — leaving their order undefined, so a
 * conversation's lineage could be exported out of sequence. Ids are random, so
 * there is no insertion order to fall back on. A timestamp is therefore never
 * issued twice: a collision is nudged a millisecond forward, which keeps the
 * order true at a cost no reader of a date can notice.
 */
let lastIssuedAt = 0;

function orderedTimestamp(): string {
  lastIssuedAt = Math.max(Date.now(), lastIssuedAt + 1);
  return new Date(lastIssuedAt).toISOString();
}

export async function recordFork(lineage: ForkLineage, targetPlatform: PlatformId): Promise<void> {
  await getDb().forks.add({
    id: crypto.randomUUID(),
    sourceConversationId: lineage.sourceConversationId,
    sourcePlatform: lineage.sourcePlatform,
    targetPlatform,
    cutIndex: lineage.cutIndex,
    createdAt: orderedTimestamp(),
  });
}

function firstLine(conversation: BridgeConversation): string {
  const text = conversation.messages[0]?.content ?? '';
  return text.split('\n')[0]?.slice(0, 80) || conversation.id;
}

function snippetAround(content: string, needle: string): string {
  const idx = content.toLowerCase().indexOf(needle);
  const start = Math.max(0, idx - 40);
  return `${start > 0 ? '…' : ''}${content.slice(start, idx + needle.length + 60)}…`;
}
