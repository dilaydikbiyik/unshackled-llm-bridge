import { describe, expect, it, vi } from 'vitest';
import { createConversation } from '@domain/conversation/schema';
import { bytesToBase64 } from '@shared/base64';
import type { AdapterHealth } from '@shared/health';
import type { MessageOf, MessageType, ResponseOf } from '@shared/messages';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import { memoryStore } from '@shared/storage';
import {
  COMPARE_STAGGER_MS,
  createHandlers,
  healthKey,
  PENDING_TTL_MS,
  pendingKey,
  safeReturnUrl,
  type RepoPort,
} from './handlers';

// A tiny cap keeps the size tests from allocating 25 MB.
vi.mock('@domain/attachments', () => ({ MAX_ATTACHMENT_BYTES: 4 }));

const conversation = createConversation({
  id: 'chatgpt-abc',
  sourcePlatform: 'chatgpt',
  title: 'Plan',
  createdAt: '2026-09-11T08:00:00.000Z',
  messages: [
    { role: 'user', content: 'hi', index: 0, attachmentRefs: [] },
    { role: 'assistant', content: 'hello', index: 1, attachmentRefs: [] },
  ],
  attachments: [],
});

function setup(
  options: {
    settings?: Partial<Settings>;
    repo?: Partial<Record<keyof RepoPort, unknown>>;
    now?: () => Date;
    sendNative?: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  } = {},
) {
  const session = memoryStore();
  const local = memoryStore();
  const openTab = vi.fn(async (_url: string, _options: { active: boolean }) => undefined);
  const sleep = vi.fn(async (_ms: number) => undefined);
  const summarize = vi.fn(async () => 'a dense brief');
  const repo = {
    saveAttachment: vi.fn(async () => ({ id: 'att-1' })),
    listAttachments: vi.fn(async () => []),
    getAttachment: vi.fn(async () => null),
    saveConversation: vi.fn(async () => undefined),
    getConversation: vi.fn(async () => conversation),
    searchConversations: vi.fn(async () => []),
    recordFork: vi.fn(async () => undefined),
    listForksFrom: vi.fn(async () => []),
    ...options.repo,
  };
  const handlers = createHandlers({
    session,
    local,
    openTab,
    repo: repo as unknown as RepoPort,
    summarize,
    getSettings: async () => ({ ...DEFAULT_SETTINGS, ...options.settings }),
    sleep,
    ...(options.sendNative ? { sendNative: options.sendNative } : {}),
    now: options.now ?? (() => new Date('2026-09-11T10:00:00.000Z')),
    newId: () => 'cmp-1',
  });
  const call = <T extends MessageType>(message: MessageOf<T>): Promise<ResponseOf<T>> =>
    (handlers[message.type] as (m: MessageOf<T>, s: object) => Promise<ResponseOf<T>>)(message, {});
  return { session, local, openTab, sleep, summarize, repo, call };
}

const health = (platform: 'chatgpt' | 'claude', ok = true): AdapterHealth => ({
  platform,
  ok,
  brokenSelectors: ok ? [] : ['composer'],
  checkedAt: '2026-09-11T10:00:00.000Z',
});

describe('adapter health', () => {
  it('lists exactly the platforms that have reported, in registry order', async () => {
    const { call } = setup();
    await call({ type: 'adapter/health-report', health: health('claude', false) });
    await call({ type: 'adapter/health-report', health: health('chatgpt') });
    const listed = await call({ type: 'health/list-request' });
    expect(listed.map((h) => h.platform)).toEqual(['chatgpt', 'claude']);
    expect(listed[1]?.brokenSelectors).toEqual(['composer']);
  });

  it('keeps health in session storage, which the browser clears on close', async () => {
    const { call, session } = setup();
    await call({ type: 'adapter/health-report', health: health('chatgpt') });
    expect(session.snapshot()[healthKey('chatgpt')]).toBeDefined();
  });
});

describe('transfer hand-off', () => {
  const request = {
    targetPlatform: 'claude' as const,
    injection: { text: 'context package', attachmentIds: ['att-1'] },
    lineage: { sourceConversationId: 'chatgpt-abc', sourcePlatform: 'chatgpt' as const, cutIndex: 1 },
  };

  it('parks the package, records lineage, and opens the target in the foreground', async () => {
    const { call, session, repo, openTab } = setup();
    await call({ type: 'inject/initiate', request });
    // The lineage rides along, so the target can offer the trip back.
    expect(session.snapshot()[pendingKey('claude')]).toEqual({
      ...request.injection,
      lineage: request.lineage,
      // Stamped so a package nobody collects can expire.
      parkedAt: '2026-09-11T10:00:00.000Z',
    });
    expect(repo.recordFork).toHaveBeenCalledWith(request.lineage, 'claude');
    expect(openTab).toHaveBeenCalledWith('https://claude.ai/new', { active: true });
  });

  it('hands the package out exactly once', async () => {
    const { call } = setup();
    await call({ type: 'inject/initiate', request });
    expect(await call({ type: 'inject/pending-check', platform: 'claude' })).toEqual({
      ...request.injection,
      lineage: request.lineage,
      parkedAt: '2026-09-11T10:00:00.000Z',
    });
    expect(await call({ type: 'inject/pending-check', platform: 'claude' })).toBeNull();
  });

  it('does not hand a package to the wrong platform', async () => {
    const { call } = setup();
    await call({ type: 'inject/initiate', request });
    expect(await call({ type: 'inject/pending-check', platform: 'gemini' })).toBeNull();
  });
});

describe('attachments', () => {
  const meta = {
    name: 'a.txt',
    mime: 'text/plain',
    size: 3,
    sourcePlatform: 'chatgpt' as const,
    conversationKey: 'chatgpt:/c/abc',
    capturedAt: '2026-09-11T10:00:00.000Z',
  };

  it('stores a file within the cap, passing the decoded bytes', async () => {
    const { call, repo } = setup();
    await call({ type: 'attachment/capture', meta, dataBase64: bytesToBase64(new Uint8Array([1, 2, 3])) });
    expect(repo.saveAttachment).toHaveBeenCalledWith(meta, new Uint8Array([1, 2, 3]));
  });

  it('refuses a file over the cap without touching the store', async () => {
    const { call, repo } = setup();
    const result = await call({
      type: 'attachment/capture',
      meta,
      dataBase64: bytesToBase64(new Uint8Array([1, 2, 3, 4, 5])),
    });
    expect(result).toEqual({ ok: false, error: 'too-large' });
    expect(repo.saveAttachment).not.toHaveBeenCalled();
  });

  it('returns a stored file as base64, and null when it is gone', async () => {
    const stored = { meta: { ...meta, id: 'att-1', sha256: 'x' }, blob: new Blob([new Uint8Array([9, 8])]) };
    const { call } = setup({ repo: { getAttachment: vi.fn(async () => stored) } });
    expect(await call({ type: 'attachment/get', id: 'att-1' })).toEqual({
      meta: stored.meta,
      dataBase64: bytesToBase64(new Uint8Array([9, 8])),
    });
    expect(await setup().call({ type: 'attachment/get', id: 'missing' })).toBeNull();
  });
});

describe('archive', () => {
  it('refuses to archive while archiving is off — it is opt-in', async () => {
    const { call, repo } = setup({ settings: { archiveEnabled: false } });
    expect(await call({ type: 'archive/save', conversation })).toEqual({ ok: false });
    expect(repo.saveConversation).not.toHaveBeenCalled();
  });

  it('archives once the user has opted in', async () => {
    const { call, repo } = setup({ settings: { archiveEnabled: true } });
    expect(await call({ type: 'archive/save', conversation })).toEqual({ ok: true });
    expect(repo.saveConversation).toHaveBeenCalledWith(conversation);
  });

  it('exports Markdown with fork lineage, and JSON as the parsed conversation', async () => {
    const forks = [{ targetPlatform: 'claude', cutIndex: 0, createdAt: '2026-09-11T09:00:00.000Z' }];
    const { call } = setup({ repo: { listForksFrom: vi.fn(async () => forks) } });

    const markdown = await call({ type: 'archive/export', id: conversation.id, format: 'markdown' });
    expect(markdown?.filename).toBe('plan.md');
    expect(markdown?.content).toContain('## Forks');

    const json = await call({ type: 'archive/export', id: conversation.id, format: 'json' });
    expect(JSON.parse(json!.content).id).toBe(conversation.id);
  });

  it('exports nothing for an unknown conversation', async () => {
    const { call } = setup({ repo: { getConversation: vi.fn(async () => null) } });
    expect(await call({ type: 'archive/export', id: 'nope', format: 'json' })).toBeNull();
  });
});

describe('archive — in, out and onwards', () => {
  const entries = [{ conversation, updatedAt: '2026-01-01T00:00:00.000Z' }];

  it('imports only into an archive the user has turned on', async () => {
    const importConversations = vi.fn(async () => ({ added: 1, updated: 0, kept: 0 }));
    const off = setup({ repo: { importConversations }, settings: { archiveEnabled: false } });
    await expect(off.call({ type: 'archive/import', entries })).rejects.toThrow('archive-off');
    expect(importConversations).not.toHaveBeenCalled();

    const on = setup({ repo: { importConversations }, settings: { archiveEnabled: true } });
    expect(await on.call({ type: 'archive/import', entries })).toEqual({ added: 1, updated: 0, kept: 0 });
  });

  it('passes paging, filtering and deletion through to the store', async () => {
    const readArchivePage = vi.fn(async () => ({ items: [] }));
    const deleteConversation = vi.fn(async () => undefined);
    const { call, repo } = setup({ repo: { readArchivePage, deleteConversation } });
    await call({ type: 'archive/page', after: 'x' });
    await call({ type: 'archive/search', query: 'q', platform: 'claude' });
    expect(await call({ type: 'archive/delete', id: 'a' })).toEqual({ ok: true });
    expect(readArchivePage).toHaveBeenCalledWith('x');
    expect(repo.searchConversations).toHaveBeenCalledWith('q', 'claude');
    expect(deleteConversation).toHaveBeenCalledWith('a');
  });

  it('continues an archived conversation in a new chat, as an attached file', async () => {
    const { call, session, openTab, repo } = setup();
    expect(await call({ type: 'archive/continue', id: conversation.id, target: 'claude' })).toEqual({ ok: true });
    expect(openTab).toHaveBeenCalledWith('https://claude.ai/new', { active: true });
    expect(session.snapshot()[pendingKey('claude')]).toMatchObject({
      attachmentIds: ['att-1'],
      contextFileName: 'ChatGPT-handoff.md',
      fallbackText: expect.stringContaining('hello') as string,
    });
    expect(repo.recordFork).toHaveBeenCalledWith(expect.objectContaining({ cutIndex: 1 }), 'claude');
  });

  it('writes it into the box where the site takes no files', async () => {
    const { call, session } = setup();
    await call({ type: 'archive/continue', id: conversation.id, target: 'site:grok.com' });
    expect(session.snapshot()[pendingKey('site:grok.com')]).toMatchObject({
      attachmentIds: [],
      text: expect.stringContaining('hello') as string,
    });
  });

  it('opens nothing for a conversation that is gone', async () => {
    const { call, openTab } = setup({ repo: { getConversation: vi.fn(async () => null) } });
    expect(await call({ type: 'archive/continue', id: 'gone', target: 'claude' })).toEqual({ ok: false });
    expect(openTab).not.toHaveBeenCalled();
  });
});

describe('parallel comparison', () => {
  it('logs the comparison and parks the prompt for each target', async () => {
    const { call, local, session } = setup();
    const { comparisonId } = await call({
      type: 'compare/start',
      text: 'Which is faster?',
      targets: ['chatgpt', 'claude', 'gemini'],
    });
    expect(comparisonId).toBe('cmp-1');
    expect(local.snapshot()['comparisons']).toEqual([
      expect.objectContaining({ id: 'cmp-1', text: 'Which is faster?', responses: {} }),
    ]);
    expect(session.snapshot()[pendingKey('gemini')]).toEqual({
      text: 'Which is faster?',
      attachmentIds: [],
      comparisonId: 'cmp-1',
    });
  });

  it('opens target tabs in the background, staggered, never as a burst', async () => {
    const { call, openTab, sleep } = setup();
    await call({ type: 'compare/start', text: 'q', targets: ['chatgpt', 'claude', 'gemini'] });
    expect(openTab.mock.calls.map(([url, opts]) => [url, opts.active])).toEqual([
      ['https://chatgpt.com/', false],
      ['https://claude.ai/new', false],
      ['https://gemini.google.com/app', false],
    ]);
    expect(sleep.mock.calls).toEqual([[COMPARE_STAGGER_MS], [COMPARE_STAGGER_MS]]);
  });

  it('records an answer against its comparison, and ignores an unknown one', async () => {
    const { call, local } = setup();
    await call({ type: 'compare/start', text: 'q', targets: ['claude'] });
    expect(await call({ type: 'compare/report', comparisonId: 'cmp-1', platform: 'claude', content: 'A' })).toEqual({ ok: true });
    expect(await call({ type: 'compare/report', comparisonId: 'nope', platform: 'claude', content: 'A' })).toEqual({ ok: false });
    const [stored] = local.snapshot()['comparisons'] as { responses: Record<string, { content: string }> }[];
    expect(stored?.responses['claude']?.content).toBe('A');
  });
});

describe('summarize', () => {
  it('does not call the API without a key', async () => {
    const { call, summarize } = setup({ settings: { anthropicApiKey: '' } });
    expect(await call({ type: 'summarize/run', transcript: 't', language: 'en' })).toEqual({
      ok: false,
      error: 'no-api-key',
    });
    expect(summarize).not.toHaveBeenCalled();
  });

  it('uses the key and model from settings', async () => {
    const { call, summarize } = setup({
      settings: { anthropicApiKey: 'sk-test', summaryModel: 'claude-opus-5-5' },
    });
    expect(await call({ type: 'summarize/run', transcript: 't', language: 'tr' })).toEqual({
      ok: true,
      summary: 'a dense brief',
    });
    expect(summarize).toHaveBeenCalledWith({
      apiKey: 'sk-test',
      model: 'claude-opus-5-5',
      transcript: 't',
      language: 'tr',
    });
  });

  it('turns an API failure into a reported error rather than a crash', async () => {
    const { call, summarize } = setup({ settings: { anthropicApiKey: 'sk-test' } });
    summarize.mockRejectedValueOnce(new Error('overloaded'));
    expect(await call({ type: 'summarize/run', transcript: 't', language: 'en' })).toEqual({
      ok: false,
      error: 'overloaded',
    });
  });
});

/**
 * Seen on the first real use: a fork arrived at the target carrying two
 * transcripts, the current one and the one from the fork before it. The
 * generated transcript is stored like any attachment so the replay path can
 * carry it, and the dialog was then offering it back as one of the user's own
 * files, with every fork adding another.
 */
describe('generated transcripts are not the user’s files', () => {
  const userFile = {
    id: 'a1',
    name: 'spec.pdf',
    mime: 'application/pdf',
    size: 10,
    sha256: 'x',
    sourcePlatform: 'chatgpt' as const,
    conversationKey: 'k',
    capturedAt: 't',
  };
  const previousTranscript = {
    ...userFile,
    id: 'a2',
    name: 'gemini-conversation.md',
    mime: 'text/markdown',
    generated: true,
  };

  it('lists only what the user uploaded', async () => {
    const { call } = setup({
      repo: { listAttachments: vi.fn(async () => [userFile, previousTranscript]) },
    });
    const listed = await call({ type: 'attachment/list', conversationKey: 'k' });

    expect(listed.map((meta) => meta.id)).toEqual(['a1']);
  });

  it('also leaves out a transcript stored before the mark was kept', async () => {
    // Seen live: chatgpt-conversation.md from an earlier fork, stored without
    // the mark, came back as a "document" of 82 sections.
    const unmarked = { ...userFile, id: 'a3', name: 'chatgpt-conversation.md', mime: 'text/markdown' };
    const { call } = setup({ repo: { listAttachments: vi.fn(async () => [userFile, unmarked]) } });
    const listed = await call({ type: 'attachment/list', conversationKey: 'k' });
    expect(listed.map((meta) => meta.id)).toEqual(['a1']);
  });
});

/**
 * The move no platform's own "import from another assistant" can make: taking
 * an answer back to the conversation that asked for it. Their import exists to
 * bring people in, so it only ever points one way.
 */
describe('return trip', () => {
  const forked = {
    targetPlatform: 'claude' as const,
    injection: { text: 'context package', attachmentIds: [] },
    lineage: {
      sourceConversationId: 'chatgpt-abc',
      sourcePlatform: 'chatgpt' as const,
      cutIndex: 1,
      sourceUrl: 'https://chatgpt.com/c/the-original',
    },
  };

  it('reopens the origin conversation instead of starting a new chat', async () => {
    const { call, openTab } = setup();
    await call({
      type: 'inject/initiate',
      request: {
        ...forked,
        targetPlatform: 'chatgpt',
        openUrl: 'https://chatgpt.com/c/the-original',
      },
    });

    expect(openTab).toHaveBeenCalledWith('https://chatgpt.com/c/the-original', { active: true });
  });

  it('still opens a new chat for an ordinary fork', async () => {
    const { call, openTab } = setup();
    await call({ type: 'inject/initiate', request: forked });
    expect(openTab).toHaveBeenCalledWith('https://claude.ai/new', { active: true });
  });
});

/**
 * The return address reaches the service worker from a content script. An
 * extension that opens whatever it is handed is a way to open anything, so the
 * address is checked against the site it claims to belong to.
 */
describe('return address', () => {
  it('accepts the origin conversation on that platform', () => {
    expect(safeReturnUrl('https://chatgpt.com/c/abc', 'chatgpt')).toBe('https://chatgpt.com/c/abc');
    expect(safeReturnUrl('https://www.chatgpt.com/c/abc', 'chatgpt')).toBe(
      'https://www.chatgpt.com/c/abc',
    );
  });

  it('refuses a scheme that is not the web', () => {
    expect(safeReturnUrl('javascript:alert(1)', 'chatgpt')).toBeNull();
    expect(safeReturnUrl('file:///etc/passwd', 'chatgpt')).toBeNull();
    expect(safeReturnUrl('data:text/html,<script>x</script>', 'chatgpt')).toBeNull();
  });

  it('refuses a host the target does not claim, including a look-alike', () => {
    expect(safeReturnUrl('https://evil.example/c/abc', 'chatgpt')).toBeNull();
    expect(safeReturnUrl('https://notchatgpt.com/c/abc', 'chatgpt')).toBeNull();
    expect(safeReturnUrl('https://chatgpt.com.attacker.example/', 'chatgpt')).toBeNull();
  });

  it('refuses nonsense rather than throwing on it', () => {
    expect(safeReturnUrl('not a url', 'chatgpt')).toBeNull();
    expect(safeReturnUrl(undefined, 'chatgpt')).toBeNull();
  });

  it('falls back to the platform’s new chat when the address is refused', async () => {
    const { call, openTab } = setup();
    await call({
      type: 'inject/initiate',
      request: {
        targetPlatform: 'claude',
        injection: { text: 'package', attachmentIds: [] },
        openUrl: 'https://evil.example/steal',
      },
    });

    expect(openTab).toHaveBeenCalledWith('https://claude.ai/new', { active: true });
  });
})

/**
 * A package nobody collected is stale, not pending. A target tab that never
 * opened — closed, or failed to load — used to leave it waiting, and the next
 * tab of that platform opened in the same browser session was handed a prompt
 * belonging to work the user had moved on from.
 */
describe('parked packages expire', () => {
  const parked = {
    targetPlatform: 'claude' as const,
    injection: { text: 'the comparison prompt', attachmentIds: [] },
  };

  it('hands over a package collected in time', async () => {
    let at = Date.parse('2026-10-18T10:00:00.000Z');
    const { call } = setup({ now: () => new Date(at) });
    await call({ type: 'inject/initiate', request: parked });

    at += 60_000;
    expect(await call({ type: 'inject/pending-check', platform: 'claude' })).toMatchObject({
      text: 'the comparison prompt',
    });
  });

  it('drops one nobody came for', async () => {
    let at = Date.parse('2026-10-18T10:00:00.000Z');
    const { call } = setup({ now: () => new Date(at) });
    await call({ type: 'inject/initiate', request: parked });

    at += PENDING_TTL_MS + 1000;
    expect(await call({ type: 'inject/pending-check', platform: 'claude' })).toBeNull();
  });

  it('clears the stale package rather than leaving it to surprise a later tab', async () => {
    let at = Date.parse('2026-10-18T10:00:00.000Z');
    const { call, session } = setup({ now: () => new Date(at) });
    await call({ type: 'inject/initiate', request: parked });

    at += PENDING_TTL_MS + 1000;
    await call({ type: 'inject/pending-check', platform: 'claude' });
    expect(session.snapshot()[pendingKey('claude')]).toBeUndefined();
  });
});

describe('local agent vault bridge (Chrome Native Messaging)', () => {
  it('saves a web conversation capsule to the local vault when native host is connected', async () => {
    const sendNative = vi.fn(async () => ({ ok: true, capsuleId: 'cap-native-1', title: 'Chat' }));
    const { call } = setup({ sendNative });
    const res = await call({
      type: 'bridge/send-capsule',
      source: 'deepseek',
      target: 'antigravity',
      messages: [{ role: 'user', content: 'Hello Antigravity' }],
    });
    expect(res).toEqual({ ok: true, capsuleId: 'cap-native-1', title: 'Chat' });
    expect(sendNative).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'capsule/save', source: 'deepseek', target: 'antigravity' }),
    );
  });

  it('reports unavailable gracefully when native host is absent or errors', async () => {
    const { call } = setup();
    expect(
      await call({
        type: 'bridge/send-capsule',
        source: 'chatgpt',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).toEqual({ ok: false, error: 'native-host-unavailable' });
    expect(await call({ type: 'bridge/list-capsules' })).toEqual({
      ok: false,
      error: 'native-host-unavailable',
    });
    expect(
      await call({
        type: 'bridge/transfer',
        sourceKind: 'capsule',
        targetKind: 'web',
        target: 'chatgpt',
      }),
    ).toEqual({
      ok: false,
      error: 'native-host-unavailable',
    });
  });

  it('lists vault capsules and pulls an Antigravity capsule into a web target tab as a file', async () => {
    const sendNative = vi.fn(async (msg: Record<string, unknown>) => {
      if (msg['type'] === 'capsule/list') {
        return {
          ok: true,
          capsules: [
            {
              id: 'cap-ag-1',
              title: 'Refactor bridge',
              source: 'antigravity',
              target: 'deepseek',
              createdAt: '2026-12-21T00:00:00Z',
              messages: 4,
            },
          ],
        };
      }
      return {
        ok: true,
        capsuleId: 'cap-ag-1',
        source: 'antigravity',
        title: 'Refactor bridge',
        text: '## Handoff from Antigravity\n\nFix limits.',
      };
    });
    const { call, openTab, session, repo } = setup({ sendNative });

    const listed = await call({ type: 'bridge/list-capsules', limit: 5 });
    expect(listed.ok && listed.capsules[0]?.id).toBe('cap-ag-1');

    const pulled = await call({
      type: 'bridge/transfer',
      sourceKind: 'capsule',
      capsuleId: 'cap-ag-1',
      targetKind: 'web',
      target: 'deepseek',
    });
    expect(pulled).toEqual({ ok: true, capsuleId: 'cap-ag-1' });
    expect(repo.saveAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'antigravity-handoff.md', generated: true }),
      expect.any(Uint8Array),
    );
    expect(openTab).toHaveBeenCalledWith('https://chat.deepseek.com/', { active: true });
    expect(session.snapshot()[pendingKey('deepseek')]).toMatchObject({
      attachmentIds: ['att-1'],
      contextFileName: 'antigravity-handoff.md',
    });
  });

  it('lists local agent sessions and transfers them to another local agent or web site', async () => {
    const sendNative = vi.fn(async (msg: Record<string, unknown>) => {
      if (msg['type'] === 'targets/list') {
        return {
          ok: true,
          targets: [
            { id: 'antigravity-ide', label: 'Antigravity IDE', kind: 'desktop-app', format: 'markdown', installed: true },
            { id: 'antigravity', label: 'Antigravity', kind: 'desktop-app', format: 'markdown', installed: false },
          ],
        };
      }
      if (msg['type'] === 'session/list') {
        return {
          ok: true,
          sessions: [
            {
              agent: 'antigravity',
              sessionId: 'conv-1',
              updatedAt: '2026-12-21T10:00:00Z',
              messageCount: 12,
              preview: 'Automated Literature Review',
            },
          ],
        };
      }
      if (msg['type'] === 'session/transfer' && msg['target'] === 'codex') {
        return { ok: true, capsuleId: 'cap-1', launched: true, copied: true, appName: 'Codex' };
      }
      return {
        ok: true,
        capsuleId: 'cap-2',
        source: 'antigravity',
        title: 'Automated Literature Review',
        text: '## Handoff from Antigravity\n\nContinue in DeepSeek.',
      };
    });
    const { call, openTab } = setup({ sendNative });

    const targets = await call({ type: 'bridge/list-targets' });
    expect(targets.ok && targets.targets[0]?.id).toBe('antigravity-ide');

    const sessions = await call({ type: 'bridge/list-sessions', limit: 10 });
    expect(sessions.ok && sessions.sessions[0]?.sessionId).toBe('conv-1');

    const toCodex = await call({
      type: 'bridge/transfer',
      sourceKind: 'session',
      sourceAgent: 'antigravity',
      sessionId: 'conv-1',
      targetKind: 'local',
      target: 'codex',
    });
    expect(toCodex).toMatchObject({ ok: true, launched: true, appName: 'Codex' });

    const toWeb = await call({
      type: 'bridge/transfer',
      sourceKind: 'session',
      sourceAgent: 'antigravity',
      sessionId: 'conv-1',
      targetKind: 'web',
      target: 'deepseek',
    });
    expect(toWeb).toMatchObject({ ok: true, capsuleId: 'cap-2' });
    expect(openTab).toHaveBeenCalledWith('https://chat.deepseek.com/', { active: true });
  });
});
