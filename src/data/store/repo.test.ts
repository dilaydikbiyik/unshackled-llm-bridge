import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createConversation, type BridgeConversation } from '@domain/conversation/schema';
import { createDatabase } from './db';
import {
  deleteConversation,
  getAttachment,
  getConversation,
  importConversations,
  listAttachments,
  listForksFrom,
  readArchivePage,
  recordFork,
  rekeyAttachments,
  saveAttachment,
  saveConversation,
  searchConversations,
  SEARCH_BATCH,
  useDatabase,
} from './repo';

let n = 0;
beforeEach(() => {
  // A fresh database per test, so no test sees another's rows.
  n += 1;
  useDatabase(createDatabase(`test-${n}-${Date.now()}`));
});

const input = (conversationKey: string, name = 'notes.txt') => ({
  name,
  mime: 'text/plain',
  size: 3,
  sourcePlatform: 'chatgpt' as const,
  conversationKey,
  capturedAt: '2026-09-11T10:00:00.000Z',
});

function conversation(id: string, messages: string[], title?: string): BridgeConversation {
  return createConversation({
    id,
    sourcePlatform: 'claude',
    ...(title ? { title } : {}),
    createdAt: '2026-09-11T08:00:00.000Z',
    messages: messages.map((content, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content,
      index,
      attachmentRefs: [],
    })),
    attachments: [],
  });
}

describe('attachments', () => {
  it('stores a file and returns it with its bytes intact', async () => {
    const meta = await saveAttachment(input('chatgpt:/c/a'), new Uint8Array([1, 2, 3]));
    const stored = await getAttachment(meta.id);
    expect(stored?.meta.name).toBe('notes.txt');
    expect(new Uint8Array(await stored!.blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('deduplicates identical content within one conversation', async () => {
    const first = await saveAttachment(input('chatgpt:/c/a'), new Uint8Array([7, 7]));
    const again = await saveAttachment(input('chatgpt:/c/a', 'renamed.txt'), new Uint8Array([7, 7]));
    expect(again.id).toBe(first.id);
    expect(await listAttachments('chatgpt:/c/a')).toHaveLength(1);
  });

  it('keeps the same content separately for a different conversation', async () => {
    const a = await saveAttachment(input('chatgpt:/c/a'), new Uint8Array([7, 7]));
    const b = await saveAttachment(input('chatgpt:/c/b'), new Uint8Array([7, 7]));
    expect(b.id).not.toBe(a.id);
  });

  it('lists only the files captured in the given conversation', async () => {
    await saveAttachment(input('chatgpt:/c/a', 'one.txt'), new Uint8Array([1]));
    await saveAttachment(input('chatgpt:/c/b', 'two.txt'), new Uint8Array([2]));
    expect((await listAttachments('chatgpt:/c/a')).map((a) => a.name)).toEqual(['one.txt']);
  });

  it('returns null for a file that is not there', async () => {
    expect(await getAttachment('missing')).toBeNull();
  });
});

describe('archive', () => {
  it('round-trips a conversation through storage', async () => {
    const original = conversation('claude-1', ['hello', 'hi there'], 'Greeting');
    await saveConversation(original);
    expect(await getConversation('claude-1')).toEqual(original);
    expect(await getConversation('nope')).toBeNull();
  });

  it('titles an untitled conversation by its first line', async () => {
    await saveConversation(conversation('claude-2', ['Plan the Kyoto trip\nwith details', 'ok']));
    const [hit] = await searchConversations('');
    expect(hit?.title).toBe('Plan the Kyoto trip');
  });

  it('finds a conversation by message text, with a snippet around the match', async () => {
    await saveConversation(conversation('claude-3', ['intro', 'The answer is to use Postgres for this.']));
    await saveConversation(conversation('claude-4', ['something unrelated', 'nothing here']));
    const hits = await searchConversations('postgres');
    expect(hits.map((h) => h.id)).toEqual(['claude-3']);
    expect(hits[0]?.snippet).toContain('Postgres');
  });

  it('finds a conversation by title', async () => {
    await saveConversation(conversation('claude-5', ['a', 'b'], 'Database choice'));
    expect((await searchConversations('database')).map((h) => h.id)).toEqual(['claude-5']);
  });

  it('bounds the number of results', async () => {
    for (let i = 0; i < 5; i += 1) await saveConversation(conversation(`claude-${10 + i}`, ['x', 'y']));
    expect(await searchConversations('', undefined, 3)).toHaveLength(3);
  });
});

describe('fork lineage', () => {
  it('lists every fork taken from a conversation, oldest first', async () => {
    const lineage = { sourceConversationId: 'chatgpt-1', sourcePlatform: 'chatgpt' as const, cutIndex: 2 };
    await recordFork(lineage, 'claude');
    await recordFork({ ...lineage, cutIndex: 4 }, 'gemini');
    await recordFork({ ...lineage, sourceConversationId: 'other' }, 'claude');

    const forks = await listForksFrom('chatgpt-1');
    expect(forks.map((f) => [f.targetPlatform, f.cutIndex])).toEqual([
      ['claude', 2],
      ['gemini', 4],
    ]);
  });
});

/**
 * The search used to stop after the 500 most recent conversations. An imported
 * history is longer than that, and "no results" for something the archive
 * holds is a wrong answer.
 */
describe('search', () => {
  it('reaches the oldest conversation, past the first batches', async () => {
    const entries = Array.from({ length: SEARCH_BATCH * 2 + 20 }, (_, i) => ({
      conversation: conversation(`c-${String(i)}`, [`entry ${String(i)}.`]),
      updatedAt: new Date(Date.UTC(2020, 0, 1) + i * 60_000).toISOString(),
    }));
    await importConversations(entries);
    expect((await searchConversations('entry 0.')).map((h) => h.id)).toEqual(['c-0']);
    expect(await searchConversations('not there')).toEqual([]);
  });

  it('finds text that JSON stores escaped', async () => {
    await saveConversation(conversation('c-quote', ['He said "ship it" today']));
    expect((await searchConversations('"ship it"')).map((h) => h.id)).toEqual(['c-quote']);
  });

  it('narrows to one platform', async () => {
    await saveConversation(conversation('c-1', ['postgres']));
    await saveConversation({ ...conversation('g-1', ['postgres']), sourcePlatform: 'gemini' });
    expect((await searchConversations('postgres', 'gemini')).map((h) => h.id)).toEqual(['g-1']);
    expect((await searchConversations('', 'claude')).map((h) => h.id)).toEqual(['c-1']);
  });

  it('still finds a match by message text and by title', async () => {
    await saveConversation(
      conversation('c-find', ['something about kubernetes']),
    );
    const byText = await searchConversations('kubernetes');
    expect(byText).toHaveLength(1);
    expect(byText[0]?.snippet).toContain('kubernetes');
  });

  it('matches case-insensitively, as the box implies', async () => {
    await saveConversation(
      conversation('c-case', ['Postgres beats MySQL here']),
    );
    expect(await searchConversations('postgres')).toHaveLength(1);
  });
});

describe('fork ordering', () => {
  /**
   * Two forks taken in the same millisecond shared a timestamp, and their
   * order was then whatever the database felt like — so a conversation's
   * lineage could be exported out of sequence. It showed up as a test that
   * passed or failed depending on how fast the machine was.
   */
  it('keeps the order of forks taken in the same millisecond', async () => {
    const lineage = {
      sourceConversationId: 'chatgpt-burst',
      sourcePlatform: 'chatgpt' as const,
      cutIndex: 0,
    };
    for (let i = 0; i < 12; i += 1) {
      await recordFork({ ...lineage, cutIndex: i }, i % 2 === 0 ? 'claude' : 'gemini');
    }

    const forks = await listForksFrom('chatgpt-burst');
    expect(forks.map((f) => f.cutIndex)).toEqual([...Array(12).keys()]);
  });

  it('gives each fork its own timestamp', async () => {
    const lineage = {
      sourceConversationId: 'chatgpt-two',
      sourcePlatform: 'chatgpt' as const,
      cutIndex: 1,
    };
    await recordFork(lineage, 'claude');
    await recordFork(lineage, 'gemini');

    const stamps = (await listForksFrom('chatgpt-two')).map((f) => f.createdAt);
    expect(new Set(stamps).size).toBe(2);
  });
});

/**
 * A new chat has no id until the first message is sent, so a file attached
 * before that was stored under the bare path while the fork looked under the
 * real one — and the most advertised feature of the extension quietly did
 * nothing in its most ordinary case.
 */
describe('files catch up with the conversation', () => {
  it('moves a page’s files to the key the platform finally gave it', async () => {
    await saveAttachment(input('chatgpt:/'), new Uint8Array([1, 2, 3]));
    await saveAttachment(input('chatgpt:/', 'spec.pdf'), new Uint8Array([4, 5, 6]));

    expect(await rekeyAttachments('chatgpt:/', 'chatgpt:/c/abc')).toBe(2);
    expect(await listAttachments('chatgpt:/')).toEqual([]);
    expect((await listAttachments('chatgpt:/c/abc')).map((a) => a.name).sort()).toEqual([
      'notes.txt',
      'spec.pdf',
    ]);
  });

  it('leaves another conversation’s files alone', async () => {
    await saveAttachment(input('chatgpt:/'), new Uint8Array([1]));
    await saveAttachment(input('claude:/chat/other'), new Uint8Array([2]));

    await rekeyAttachments('chatgpt:/', 'chatgpt:/c/abc');
    expect(await listAttachments('claude:/chat/other')).toHaveLength(1);
  });

  it('does nothing when the key has not changed', async () => {
    await saveAttachment(input('chatgpt:/c/abc'), new Uint8Array([1]));
    expect(await rekeyAttachments('chatgpt:/c/abc', 'chatgpt:/c/abc')).toBe(0);
    expect(await listAttachments('chatgpt:/c/abc')).toHaveLength(1);
  });
})

describe('a transcript the extension wrote', () => {
  it('stays marked as generated once stored', async () => {
    // The mark used to be dropped on the way in, so the filter that keeps a
    // fork's transcript out of the next fork had nothing to go on.
    const meta = await saveAttachment({ ...input('chatgpt:/c/g', 'chatgpt-conversation.md'), generated: true }, new Uint8Array([9]));
    expect(meta.generated).toBe(true);
    const [listed] = await listAttachments('chatgpt:/c/g');
    expect(listed?.generated).toBe(true);
  });

  it('leaves a user’s own file unmarked', async () => {
    const meta = await saveAttachment(input('chatgpt:/c/u'), new Uint8Array([1]));
    expect(meta.generated).toBeUndefined();
  });
});

describe('moving the archive in and out', () => {
  const entry = (id: string, messages: string[]) => ({
    conversation: conversation(id, messages),
    updatedAt: '2025-01-01T00:00:00.000Z',
  });

  it('keeps the original date of what it imports', async () => {
    await importConversations([entry('old', ['a'])]);
    expect((await searchConversations(''))[0]?.updatedAt).toBe('2025-01-01T00:00:00.000Z');
  });

  it('never replaces a longer copy with a shorter one', async () => {
    await saveConversation(conversation('x', ['a', 'b', 'c']));
    await saveConversation(conversation('y', ['a']));
    const summary = await importConversations([entry('x', ['a']), entry('y', ['a', 'b']), entry('z', ['a'])]);
    expect(summary).toEqual({ added: 1, updated: 1, kept: 1 });
    expect((await getConversation('x'))?.messages).toHaveLength(3);
    expect((await getConversation('y'))?.messages).toHaveLength(2);
  });

  it('pages through everything exactly once, with its forks', async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `p-${String(i).padStart(3, '0')}`);
    await importConversations(ids.map((id) => entry(id, ['a'])));
    await recordFork({ sourceConversationId: 'p-000', sourcePlatform: 'claude', cutIndex: 0 }, 'gemini');

    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await readArchivePage(after);
      if (!after) expect(page.items[0]?.forks).toMatchObject([{ targetPlatform: 'gemini' }]);
      seen.push(...page.items.map((i) => i.conversation.id));
      after = page.next;
    } while (after);
    expect(seen).toEqual(ids);
  });

  it('ends a page early when conversations are large', async () => {
    const huge = 'x'.repeat(5_000_000);
    await importConversations([entry('h-1', [huge]), entry('h-2', [huge])]);
    const page = await readArchivePage();
    expect(page.items).toHaveLength(1);
    expect((await readArchivePage(page.next)).items[0]?.conversation.id).toBe('h-2');
  });

  it('deletes a conversation with its fork history, and nothing else', async () => {
    await importConversations([entry('d-1', ['a']), entry('d-2', ['a'])]);
    await recordFork({ sourceConversationId: 'd-1', sourcePlatform: 'claude', cutIndex: 0 }, 'gemini');
    await deleteConversation('d-1');
    expect(await getConversation('d-1')).toBeNull();
    expect(await listForksFrom('d-1')).toEqual([]);
    expect(await getConversation('d-2')).not.toBeNull();
  });
});
