import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  ARCHIVE_FORMAT,
  readArchiveJson,
  serializeArchive,
  type ArchiveEntry,
  type ImportResult,
} from '@domain/archive/import';
import { conversationToNote, exportFilename } from '@domain/export';
import type { ArchivePage } from '@shared/messages';

/** The restorable copy inside the ZIP, beside the readable Markdown. */
export const BACKUP_FILE = `${ARCHIVE_FORMAT}.json`;

/** One Markdown note per conversation, in a folder per site, plus the backup. */
export function buildArchiveZip(items: ArchivePage['items'], exportedAt: string): Uint8Array {
  const files: Zippable = {};
  for (const { conversation, updatedAt, forks } of items) {
    // `site:localhost:3000` is an id, not a folder name.
    const folder = conversation.sourcePlatform.replace(/^site:/, '').replace(/[^\w.-]+/g, '-');
    const name = exportFilename(conversation, 'markdown').replace(/\.md$/, '');
    let path = `${folder}/${name}.md`;
    // Titles repeat ("New chat"), and a second file would replace the first.
    for (let n = 2; path in files; n += 1) path = `${folder}/${name}-${String(n)}.md`;
    files[path] = strToU8(conversationToNote(conversation, updatedAt, forks));
  }
  const entries: ArchiveEntry[] = items.map(({ conversation, updatedAt }) => ({
    conversation,
    updatedAt,
  }));
  files[BACKUP_FILE] = strToU8(serializeArchive(entries, exportedAt));
  return zipSync(files);
}

/**
 * Reads an export file, zipped or not. Null when nothing in it is known.
 *
 * Only the files that can hold conversations are unpacked: a provider's export
 * also carries every image ever uploaded, which would fill memory for nothing.
 * Large ChatGPT accounts are split into `conversations-000.json` and so on.
 */
export async function readImportFile(file: File): Promise<ImportResult | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const sources = zipped
    ? Object.values(
        unzipSync(bytes, {
          filter: ({ name }) => {
            const base = name.split('/').at(-1) ?? '';
            return base === BACKUP_FILE || /^conversations.*\.json$/i.test(base);
          },
        }),
      )
    : [bytes];

  let found: ImportResult | null = null;
  for (const source of sources) {
    const result = readArchiveJson(parseJson(source));
    if (!result) continue;
    found ??= { entries: [], skipped: 0 };
    for (const entry of result.entries) found.entries.push(entry);
    found.skipped += result.skipped;
  }
  return found;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(strFromU8(bytes).replace(/^\ufeff/, ''));
  } catch {
    return null;
  }
}

/** Browsers refuse a message above 64 MB, and a history can exceed that. */
const BATCH_MAX_CHARS = 8_000_000;
const BATCH_MAX_ENTRIES = 100;

export function* inBatches(entries: readonly ArchiveEntry[]): Generator<ArchiveEntry[]> {
  let batch: ArchiveEntry[] = [];
  let size = 0;
  for (const entry of entries) {
    const weight = entry.conversation.messages.reduce((sum, m) => sum + m.content.length, 0);
    if (batch.length > 0 && (batch.length >= BATCH_MAX_ENTRIES || size + weight > BATCH_MAX_CHARS)) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(entry);
    size += weight;
  }
  if (batch.length > 0) yield batch;
}
