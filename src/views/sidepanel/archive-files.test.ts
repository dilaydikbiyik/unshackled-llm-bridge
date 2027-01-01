import { strToU8, unzipSync, strFromU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createConversation } from '@domain/conversation/schema';
import { BACKUP_FILE, buildArchiveZip, inBatches, readImportFile } from './archive-files';
import { conversationPage } from './export-page';

const conversation = (id: string, title: string, content = 'hello') =>
  createConversation({
    id,
    sourcePlatform: 'chatgpt',
    title,
    createdAt: '2026-01-01T00:00:00.000Z',
    messages: [{ role: 'user', content, index: 0, attachmentRefs: [] }],
    attachments: [],
  });
const item = (id: string, title: string) => ({
  conversation: conversation(id, title),
  updatedAt: '2026-01-02T00:00:00.000Z',
  forks: [],
});
const file = (bytes: Uint8Array, name: string) => new File([bytes.slice().buffer], name);

describe('archive ZIP', () => {
  it('writes one note per conversation, keeping two with the same title apart', () => {
    const files = unzipSync(buildArchiveZip([item('a', 'New chat'), item('b', 'New chat')], 't'));
    expect(Object.keys(files).sort()).toEqual(['chatgpt/new-chat-2.md', 'chatgpt/new-chat.md', BACKUP_FILE].sort());
  });

  it('puts the facts in front matter that a quote in the title cannot break', () => {
    const files = unzipSync(buildArchiveZip([item('a', 'Say "hi": now')], 't'));
    const note = strFromU8(files['chatgpt/say-hi-now.md']!);
    expect(note).toMatch(/^---\ntitle: "Say \\"hi\\": now"\nsource: "ChatGPT"\n/);
  });

  it('can be imported again, whole', async () => {
    const zip = buildArchiveZip([item('a', 'One'), item('b', 'Two')], 't');
    const result = await readImportFile(file(zip, 'archive.zip'));
    expect(result?.entries.map((e) => e.conversation.id)).toEqual(['a', 'b']);
  });
});

describe('import files', () => {
  const claude = (uuid: string) => [{ uuid, chat_messages: [{ sender: 'human', text: 'hi' }] }];

  it('reads a split export and ignores everything else in the ZIP', async () => {
    const zip = zipSync({
      'export/conversations-000.json': strToU8(JSON.stringify(claude('1'))),
      'export/conversations-001.json': strToU8(JSON.stringify(claude('2'))),
      'export/users.json': strToU8('[{"email":"x"}]'),
      'photo.png': new Uint8Array([1, 2]),
    });
    expect((await readImportFile(file(zip, 'e.zip')))?.entries).toHaveLength(2);
  });

  it('reads a bare JSON file, with or without a byte order mark', async () => {
    const json = strToU8('\ufeff' + JSON.stringify(claude('1')));
    expect((await readImportFile(file(json, 'conversations.json')))?.entries).toHaveLength(1);
  });

  it('says it does not know a file, rather than throwing', async () => {
    expect(await readImportFile(file(strToU8('not json'), 'x.json'))).toBeNull();
    expect(await readImportFile(file(zipSync({ 'a.txt': strToU8('a') }), 'x.zip'))).toBeNull();
  });

  it('splits a large history by count and by size', () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ conversation: conversation(String(i), 't'), updatedAt: 't' }));
    expect([...inBatches(many)].map((b) => b.length)).toEqual([100, 100, 50]);
    const big = [1, 2, 3].map((i) => ({ conversation: conversation(String(i), 't', 'x'.repeat(5_000_000)), updatedAt: 't' }));
    expect([...inBatches(big)].map((b) => b.length)).toEqual([1, 1, 1]);
    expect([...inBatches([])]).toEqual([]);
  });
});

describe('printable page', () => {
  it('escapes what the conversation says and sets code apart', () => {
    const page = conversationPage(
      conversation('a', '<script>x</script>', 'Before <b>\n\n```js\nconst a = "<i>";\n```\n\nAfter'),
      'en',
    );
    expect(page).not.toContain('<script>');
    expect(page).toContain('<p>Before &lt;b&gt;</p><pre>const a = &quot;&lt;i&gt;&quot;;</pre><p>After</p>');
  });

  it('keeps an unclosed fence as text instead of losing it', () => {
    expect(conversationPage(conversation('a', 't', '```js\nhalf'), 'en')).toContain('<p>```js\nhalf</p>');
  });
});
