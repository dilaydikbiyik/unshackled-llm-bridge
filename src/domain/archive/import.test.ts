import { describe, expect, it } from 'vitest';
import { createConversation } from '@domain/conversation/schema';
import { readArchiveJson, serializeArchive } from './import';

const node = (id: string, parent: string | null, children: string[], message?: object) => ({
  id,
  parent,
  children,
  message: message ?? null,
});
const said = (role: string, parts: unknown[], extra: object = {}) => ({
  author: { role },
  recipient: 'all',
  content: { content_type: 'text', parts },
  metadata: {},
  ...extra,
});

/** Shaped like a real export: a tree, a hidden system turn, a tool call, an edit. */
const chatgpt = {
  conversation_id: 'abc-123',
  title: 'Kyoto',
  create_time: 1735689600,
  update_time: 1735776000.5,
  current_node: 'a2',
  mapping: {
    root: node('root', null, ['sys']),
    sys: node('sys', 'root', ['old', 'u1'], said('system', [''])),
    old: node('old', 'sys', [], said('user', ['The question before it was edited'])),
    u1: node('u1', 'sys', ['tool'], said('user', [{ content_type: 'image_asset_pointer' }, 'Plan a trip'], {
      content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer' }, 'Plan a trip'] },
    })),
    tool: node('tool', 'u1', ['a1'], said('assistant', ['search("kyoto")'], { recipient: 'web' })),
    a1: node('a1', 'tool', ['a2'], said('assistant', ['Day one\ue200cite\ue202turn0\ue201.'], { metadata: { model_slug: 'gpt-5' } })),
    a2: node('a2', 'a1', [], said('assistant', ['Day two.'])),
  },
};

const claude = {
  uuid: 'def-456',
  name: 'Indexes',
  created_at: '2025-03-01T10:00:00.000000Z',
  updated_at: '2025-03-02T10:00:00.000000Z',
  chat_messages: [
    { sender: 'human', text: 'Explain', content: [{ type: 'text', text: 'Explain indexes' }], files: [{ file_name: 'plan.pdf' }] },
    {
      sender: 'assistant',
      text: 'placeholder',
      content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'A B-tree…' }],
    },
  ],
};

describe('ChatGPT export', () => {
  const result = readArchiveJson([chatgpt])!;
  const { conversation, updatedAt } = result.entries[0]!;

  it('follows the branch the user last saw, not the edited-away one', () => {
    expect(conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(JSON.stringify(conversation)).not.toContain('before it was edited');
  });

  it('leaves out tool calls and citation markers, and says where an image was', () => {
    expect(conversation.messages[0]?.content).toBe('[image]\nPlan a trip');
    expect(conversation.messages[1]?.content).toBe('Day one.\n\nDay two.');
  });

  it('keeps the id the page would have, the dates and the model', () => {
    expect(conversation).toMatchObject({
      id: 'chatgpt-abc-123',
      title: 'Kyoto',
      model: 'gpt-5',
      createdAt: '2025-01-01T00:00:00.000Z',
    });
    expect(updatedAt).toBe('2025-01-02T00:00:00.500Z');
  });

  it('finds the end of a conversation that names no current node', () => {
    const { current_node: _omit, ...rest } = chatgpt;
    expect(readArchiveJson([rest])!.entries[0]!.conversation.messages).toHaveLength(2);
  });

  it('survives a tree that loops back on itself', () => {
    const loop = { ...chatgpt, current_node: 'x', mapping: { x: node('x', 'y', ['y'], said('user', ['hi'])), y: node('y', 'x', ['x']) } };
    expect(readArchiveJson([loop])!.entries).toHaveLength(1);
  });
});

describe('Claude export', () => {
  it('reads the text blocks, names the files and leaves private thinking out', () => {
    const { conversation, updatedAt } = readArchiveJson([claude])!.entries[0]!;
    expect(conversation.id).toBe('claude-def-456');
    expect(conversation.title).toBe('Indexes');
    expect(conversation.messages.map((m) => m.content)).toEqual([
      'Explain indexes\n\n[attachment: plan.pdf]',
      'A B-tree…',
    ]);
    expect(updatedAt).toBe('2025-03-02T10:00:00.000Z');
  });

  it('falls back to the flat text of older exports', () => {
    const old = { ...claude, chat_messages: [{ sender: 'human', text: 'Just text' }] };
    expect(readArchiveJson([old])!.entries[0]!.conversation.messages[0]?.content).toBe('Just text');
  });
});

describe('this extension’s own files', () => {
  const conversation = createConversation({
    id: 'site:grok.com-1',
    sourcePlatform: 'site:grok.com',
    title: 'T',
    createdAt: '2026-01-01T00:00:00.000Z',
    messages: [{ role: 'user', content: '"quoted"\nline', index: 0, attachmentRefs: [] }],
    attachments: [],
  });
  const entry = { conversation, updatedAt: '2026-02-01T00:00:00.000Z' };

  it('round-trips a backup without losing anything', () => {
    const file = JSON.parse(serializeArchive([entry], '2026-03-01T00:00:00.000Z')) as unknown;
    expect(readArchiveJson(file)).toEqual({ entries: [entry], skipped: 0 });
  });

  it('reads a single conversation exported as JSON', () => {
    expect(readArchiveJson(conversation)!.entries[0]!.conversation).toEqual(conversation);
  });

  it('declines a backup from a newer version rather than half-reading it', () => {
    expect(readArchiveJson({ format: 'unshackled-archive', version: 99, entries: [entry] })).toBeNull();
  });
});

describe('files that are not quite right', () => {
  it('counts unreadable and empty records and keeps the rest', () => {
    const result = readArchiveJson([claude, { uuid: 'x', chat_messages: [] }, { chat_messages: 'no' }, { ...claude, uuid: undefined }])!;
    expect(result.entries).toHaveLength(1);
    expect(result.skipped).toBe(3);
  });

  it('does not recognise unrelated JSON', () => {
    for (const raw of [null, 42, 'x', {}, [], [1, 2], [{ a: 1 }]]) expect(readArchiveJson(raw)).toBeNull();
  });

  it('dates a record with no usable date instead of failing', () => {
    const undated = { ...claude, created_at: 'nonsense', updated_at: null };
    expect(readArchiveJson([undated])!.entries[0]!.conversation.createdAt).toBe('1970-01-01T00:00:00.000Z');
  });
});
