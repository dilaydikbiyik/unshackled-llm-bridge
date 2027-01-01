// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdapterHealth } from '@shared/health';
import type { ArchiveHit, ComparisonState } from '@shared/messages';
import { DEFAULT_SETTINGS, getSettings, useSettingsStore, type Settings } from '@shared/settings';
import { memoryStore } from '@shared/storage';
import { setHtml, type SafeHtml } from '@views/html';
import { bindArchive, renderArchive, renderHits } from './archive';
import { bindBridge, fetchVaultCapsules, renderBridge } from './bridge';
import { bindCompare, renderCompare, truncate } from './compare';
import { bindOnboarding, renderOnboarding } from './onboarding';
import type { MemoryProfile } from '@domain/memory/distil';
import { bindPersona, renderPersona, upsertPersona } from './persona';
import { bindSettings, renderSettings } from './settings';
import { bindSites, normalizeHost, renderSites, type SitesPorts } from './sites';
import { bindStatus, diagnosticsReport, renderStatus } from './status';

const HOSTILE = '<img src=x onerror="alert(1)">';

function mount(content: SafeHtml): HTMLElement {
  const root = document.createElement('div');
  setHtml(root, content);
  document.body.replaceChildren(root);
  return root;
}

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, language: 'en', ...patch });

beforeEach(() => {
  useSettingsStore(memoryStore());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('user-controlled text is inert in every section', () => {
  it.each([
    ['persona name', () => renderPersona(settings({ personas: [{ id: 'p', name: HOSTILE, text: '' }], activePersonaId: 'p' }))],
    ['persona text', () => renderPersona(settings({ personas: [{ id: 'p', name: 'n', text: HOSTILE }], activePersonaId: 'p' }))],
    ['archive title', () => renderHits('en', [{ id: 'a', sourcePlatform: 'claude', title: HOSTILE, snippet: '', updatedAt: '2026-09-11' }])],
    ['comparison answer', () => renderCompare('en', [{ id: 'c', text: 'q', targets: ['claude'], createdAt: 't', responses: { claude: { content: HOSTILE, updatedAt: 't' } } }])],
    ['API key field', () => renderSettings(settings({ anthropicApiKey: `"${HOSTILE}` }))],
  ])('%s', (_label, render) => {
    const root = mount(render());
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent + root.innerHTML).toContain('onerror');
  });
});

describe('status', () => {
  const healths: AdapterHealth[] = [
    { platform: 'chatgpt', ok: true, brokenSelectors: [], checkedAt: 't' },
    { platform: 'claude', ok: false, brokenSelectors: ['composer'], checkedAt: 't' },
  ];

  it('shows every platform: ready, degraded with the broken target, or no tab', () => {
    const root = mount(renderStatus('en', healths));
    const rows = [...root.querySelectorAll('.platform-item')].map((row) => row.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows).toEqual([
      'ChatGPT ready',
      'Claude degraded: composer',
      'Gemini no tab open',
      'DeepSeek no tab open',
    ]);
    expect(root.querySelector('.status-dot.degraded')).not.toBeNull();
  });

  it('builds a diagnostics report with selector state and no conversation content', () => {
    const report = diagnosticsReport(healths, '0.4.0', 'UA/1', new Date('2026-09-11T00:00:00Z'));
    expect(report).toContain('Extension version: 0.4.0');
    expect(report).toContain('claude: broken → composer');
    expect(report).toContain('No conversation content is included');
    expect(diagnosticsReport([], '0.4.0', 'UA/1')).toContain('no platform tab reported');
  });

  it('copies the report to the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText }, userAgent: 'UA/1' });
    const root = mount(renderStatus('en', healths));
    bindStatus(root, 'en', healths, '0.4.0');
    root.querySelector<HTMLButtonElement>('#diag-copy')!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('0.4.0')));
  });
});

describe('persona', () => {
  it('updates the active persona in place', () => {
    const result = upsertPersona(
      { personas: [{ id: 'a', name: 'old', text: 'x' }], activePersonaId: 'a' },
      'new',
      'y',
    );
    expect(result).toEqual({ personas: [{ id: 'a', name: 'new', text: 'y' }], activePersonaId: 'a' });
  });

  it('creates a persona and makes it active when none is selected', () => {
    const result = upsertPersona({ personas: [], activePersonaId: null }, 'Work', 'terse', () => 'id-1');
    expect(result).toEqual({ personas: [{ id: 'id-1', name: 'Work', text: 'terse' }], activePersonaId: 'id-1' });
  });

  it('saves from the form and refuses an unnamed persona', async () => {
    const onChanged = vi.fn();
    const root = mount(renderPersona(settings()));
    bindPersona(root, settings(), onChanged);

    root.querySelector<HTMLButtonElement>('#persona-save')!.click();
    expect(onChanged).not.toHaveBeenCalled();

    root.querySelector<HTMLInputElement>('#persona-name')!.value = 'Work';
    root.querySelector<HTMLTextAreaElement>('#persona-text')!.value = 'Answer tersely.';
    root.querySelector<HTMLButtonElement>('#persona-save')!.click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect((await getSettings()).personas.map((p) => p.name)).toEqual(['Work']);
  });

  it('deletes the active persona', async () => {
    const current = settings({ personas: [{ id: 'a', name: 'Work', text: '' }], activePersonaId: 'a' });
    const onChanged = vi.fn();
    const root = mount(renderPersona(current));
    bindPersona(root, current, onChanged);
    root.querySelector<HTMLButtonElement>('#persona-delete')!.click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect((await getSettings()).personas).toEqual([]);
  });
});

describe('settings', () => {
  it('pre-selects the current language and summary model', () => {
    const root = mount(renderSettings(settings({ language: 'tr', summaryModel: 'claude-opus-5-5' })));
    expect(root.querySelector<HTMLSelectElement>('#settings-lang')!.value).toBe('tr');
    expect(root.querySelector<HTMLSelectElement>('#settings-model')!.value).toBe('claude-opus-5-5');
  });

  it('hides the Anthropic model selector until an API key is entered, and saves trimmed key', async () => {
    const onChanged = vi.fn();
    const root = mount(renderSettings(settings()));
    bindSettings(root, settings(), onChanged);
    const modelField = root.querySelector<HTMLElement>('#settings-model-field')!;
    expect(modelField.hidden).toBe(true);

    const keyInput = root.querySelector<HTMLInputElement>('#settings-key')!;
    keyInput.value = '  sk-ant-123  ';
    keyInput.dispatchEvent(new Event('input'));
    expect(modelField.hidden).toBe(false);

    root.querySelector<HTMLButtonElement>('#settings-save')!.click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect((await getSettings()).anthropicApiKey).toBe('sk-ant-123');
  });
});

describe('onboarding', () => {
  it('shows until dismissed, then records it and removes itself', async () => {
    expect(renderOnboarding(settings({ onboardingDone: true })).value.trim()).toBe('');
    const onDone = vi.fn();
    const root = mount(renderOnboarding(settings()));
    bindOnboarding(root, onDone);
    root.querySelector<HTMLButtonElement>('#onboard-dismiss')!.click();
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(root.querySelector('#onboard')).toBeNull();
    expect((await getSettings()).onboardingDone).toBe(true);
  });
});

describe('archive', () => {
  const hit: ArchiveHit = { id: 'claude-1', sourcePlatform: 'claude', title: 'DB', snippet: 'use Postgres', updatedAt: '2026-09-11T00:00:00Z' };

  it('lists hits with a platform, a date and every export format', () => {
    const root = mount(renderHits('en', [hit]));
    expect(root.textContent).toContain('Claude · 2026-09-11');
    expect([...root.querySelectorAll('[data-export]')].map((b) => b.getAttribute('data-export'))).toEqual(['markdown', 'json', 'html', 'pdf']);
    expect(mount(renderHits('en', [])).textContent).toContain('No results');
  });

  it('turns archiving on from the toggle', async () => {
    const onChanged = vi.fn();
    const root = mount(renderArchive(settings(), []));
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn(async () => []) } });
    bindArchive(root, settings(), onChanged);
    const toggle = root.querySelector<HTMLInputElement>('#archive-toggle')!;
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect((await getSettings()).archiveEnabled).toBe(true);
  });
});

describe('archive — files and actions', () => {
  const hit: ArchiveHit = { id: 'claude-1', sourcePlatform: 'claude', title: 'DB', snippet: '', updatedAt: '2026-09-11T00:00:00Z' };
  const conversation = {
    schemaVersion: 1, id: 'claude-1', sourcePlatform: 'claude', title: 'DB', createdAt: '2026-09-11T00:00:00Z',
    messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }], attachments: [],
  };
  const downloads: string[] = [];
  let replies: Record<string, unknown>;
  const sendMessage = vi.fn(async (message: { type: string }) => replies[message.type]);

  function open(): HTMLElement {
    const on = settings({ archiveEnabled: true });
    const root = mount(renderArchive(on, [hit]));
    bindArchive(root, on, vi.fn());
    return root;
  }
  const status = (root: HTMLElement) => root.querySelector('#archive-status')!.textContent;

  beforeEach(() => {
    downloads.length = 0;
    sendMessage.mockClear();
    replies = { 'archive/search': [hit], 'archive/export': { filename: 'db.json', content: JSON.stringify(conversation) } };
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('downloads the whole archive, page by page', async () => {
    const item = { conversation, updatedAt: 't', forks: [] };
    const pages = [{ items: [item], next: 'claude-1' }, { items: [{ ...item, conversation: { ...conversation, id: 'claude-2' } }] }];
    sendMessage.mockImplementation(async (m) => (m.type === 'archive/page' ? pages.shift() : []));
    const root = open();
    root.querySelector<HTMLButtonElement>('#archive-export-all')!.click();
    await vi.waitFor(() => expect(status(root)).toContain('2'));
    expect(downloads[0]).toMatch(/^unshackled-archive-.*\.zip$/);
    expect(sendMessage).toHaveBeenCalledWith({ type: 'archive/page', after: 'claude-1' });
    sendMessage.mockImplementation(async (m) => replies[m.type]);
  });

  it('says so when there is nothing to download, and when it fails', async () => {
    replies['archive/page'] = { items: [] };
    const root = open();
    const button = root.querySelector<HTMLButtonElement>('#archive-export-all')!;
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(status(root)).toMatch(/nothing|yok/);
    replies['archive/page'] = { __bridgeError: 'x' };
    button.click();
    await vi.waitFor(() => expect(status(root)).toMatch(/did not work|başarısız/));
    expect(downloads).toEqual([]);
  });

  async function pick(root: HTMLElement, content: string): Promise<void> {
    const picker = root.querySelector<HTMLInputElement>('#archive-import-file')!;
    Object.defineProperty(picker, 'files', { value: [new File([content], 'conversations.json')], configurable: true });
    picker.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('#archive-import')!.disabled).toBe(false));
  }

  it('imports a provider export and reports what happened to it', async () => {
    replies['archive/import'] = { added: 1, updated: 0, kept: 0 };
    const root = open();
    await pick(root, JSON.stringify([{ uuid: 'u', chat_messages: [{ sender: 'human', text: 'hi' }] }, { uuid: 'e', chat_messages: [] }]));
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'archive/import' }));
    expect(status(root)).toMatch(/^1 .*1 /);
  });

  it('says it does not recognise a file, and sends nothing', async () => {
    const root = open();
    await pick(root, '{"a":1}');
    expect(status(root)).toMatch(/not recognised|tanınmadı/);
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'archive/import' }));
  });

  it('exports one conversation as a page, and opens the print view for PDF', async () => {
    const print = vi.fn();
    const tab = Object.assign(new EventTarget(), { print });
    vi.stubGlobal('open', vi.fn(() => tab));
    const root = open();
    root.querySelector<HTMLButtonElement>('[data-export="html"]')!.click();
    await vi.waitFor(() => expect(downloads).toEqual(['db.html']));
    root.querySelector<HTMLButtonElement>('[data-export="pdf"]')!.click();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    tab.dispatchEvent(new Event('load'));
    expect(print).toHaveBeenCalled();
  });

  it('asks before deleting, then deletes', async () => {
    replies['archive/delete'] = { ok: true };
    const root = open();
    const button = root.querySelector<HTMLButtonElement>('.archive-delete')!;
    button.click();
    expect(sendMessage).not.toHaveBeenCalled();
    button.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'archive/delete', id: 'claude-1' }));
  });

  it('continues a conversation on the chosen platform', () => {
    const root = open();
    const select = root.querySelector<HTMLSelectElement>('.archive-continue')!;
    select.value = 'gemini';
    select.dispatchEvent(new Event('change'));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'archive/continue', id: 'claude-1', target: 'gemini' });
    expect(select.value).toBe('');
  });

  it('filters by platform', async () => {
    const root = open();
    const filter = root.querySelector<HTMLSelectElement>('#archive-platform')!;
    filter.value = 'claude';
    filter.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'archive/search', query: '', platform: 'claude' }));
  });
});

describe('compare', () => {
  const comparison: ComparisonState = {
    id: 'c',
    text: 'Which is faster?',
    targets: ['chatgpt', 'claude'],
    createdAt: 't',
    responses: { claude: { content: 'Claude says B', updatedAt: 't' } },
  };

  it('shows answers as they arrive and waits for the rest', () => {
    const root = mount(renderCompare('en', [comparison]));
    const answers = [...root.querySelectorAll('.compare-answer')].map((a) => a.textContent?.replace(/\s+/g, ' ').trim());
    expect(answers).toEqual(['ChatGPT waiting for answer…', 'Claude Claude says B']);
  });

  it('truncates long text with an ellipsis', () => {
    expect(truncate('abcdef', 3)).toBe('abc…');
    expect(truncate('abc', 3)).toBe('abc');
  });

  it('starts a comparison for the ticked platforms only, and not without a prompt', async () => {
    const sendMessage = vi.fn(async () => ({ comparisonId: 'c' }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const onStarted = vi.fn();
    const root = mount(renderCompare('en', []));
    bindCompare(root, onStarted);

    root.querySelector<HTMLButtonElement>('#compare-send')!.click();
    expect(sendMessage).not.toHaveBeenCalled();

    root.querySelector<HTMLTextAreaElement>('#compare-text')!.value = 'Which is faster?';
    root.querySelector<HTMLInputElement>('.compare-target[value="gemini"]')!.checked = false;
    root.querySelector<HTMLButtonElement>('#compare-send')!.click();
    await vi.waitFor(() => expect(onStarted).toHaveBeenCalled());
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'compare/start',
      text: 'Which is faster?',
      targets: ['chatgpt', 'claude', 'deepseek'],
    });
  });
});

/**
 * The section that makes the extension universal: anything the user adds is
 * read by the generic adapter, so the list here is the whole of what the
 * extension can reach.
 */
/**
 * Memory the user owns. A provider's memory lives in their account, describes
 * you to them, and reaches only the conversations you had with them; this one
 * is counted locally from every platform and handed over as a draft.
 */
describe('persona — distilled from the archive', () => {
  function mount(profile: MemoryProfile, settings_ = settings()) {
    const root = document.createElement('div');
    setHtml(root, renderPersona(settings_));
    document.body.append(root);
    const distil = vi.fn(async () => profile);
    bindPersona(root, settings_, vi.fn(), distil);
    return { root, distil };
  }

  const profile: MemoryProfile = {
    platforms: [{ platform: 'claude', conversations: 4 }],
    topics: ['kubernetes'],
    codeLanguages: ['go'],
    conversationCount: 4,
    span: { from: '2026-03-01', to: '2026-09-01' },
    preferences: [],
  };

  it('fills the editor with a draft instead of saving anything', async () => {
    const { root, distil } = mount(profile);
    root.querySelector<HTMLButtonElement>('#persona-distil')!.click();

    await vi.waitFor(() =>
      expect(root.querySelector<HTMLTextAreaElement>('#persona-text')?.value).toContain('kubernetes'),
    );
    expect(distil).toHaveBeenCalled();
    // Nothing is persisted until the user reads it and presses save.
    expect((await getSettings()).personas).toEqual([]);
  });

  it('adds to what the user already wrote rather than replacing it', async () => {
    const { root } = mount(profile, settings({
      personas: [{ id: 'p', name: 'Work', text: 'Be terse.' }],
      activePersonaId: 'p',
    }));
    root.querySelector<HTMLButtonElement>('#persona-distil')!.click();

    await vi.waitFor(() => {
      const value = root.querySelector<HTMLTextAreaElement>('#persona-text')?.value ?? '';
      expect(value).toContain('Be terse.');
      expect(value).toContain('kubernetes');
    });
  });

  it('says so when there is no archive to draw from', async () => {
    const empty: MemoryProfile = {
      platforms: [],
      topics: [],
      codeLanguages: [],
      conversationCount: 0,
      span: null,
      preferences: [],
    };
    const { root } = mount(empty);
    root.querySelector<HTMLButtonElement>('#persona-distil')!.click();

    await vi.waitFor(() =>
      expect(root.querySelector('#persona-distil')?.textContent).toContain('Archive is empty'),
    );
    expect(root.querySelector<HTMLTextAreaElement>('#persona-text')?.value).toBe('');
  });
});

describe('sites', () => {
  const ports = (overrides: Partial<SitesPorts> = {}): SitesPorts => ({
    currentHost: async () => null,
    requestOrigin: async () => true,
    removeOrigin: async () => true,
    ...overrides,
  });

  function mount(settings: Settings, sitePorts = ports()) {
    const root = document.createElement('div');
    setHtml(root, renderSites(settings));
    document.body.append(root);
    const onChanged = vi.fn();
    bindSites(root, settings, sitePorts, onChanged);
    return { root, onChanged };
  }

  it('lists the built-in platforms and the user’s own sites together', () => {
    const { root } = mount(settings({ customSites: [{ host: 'perplexity.ai', label: 'Perplexity' }] }));
    const text = root.textContent ?? '';

    expect(text).toContain('ChatGPT');
    expect(text).toContain('Perplexity');
    expect(root.querySelector('.site-remove')?.getAttribute('data-host')).toBe('perplexity.ai');
  });

  it('asks Chrome for that one host, and saves the site once granted', async () => {
    const requestOrigin = vi.fn(async () => true);
    const { root, onChanged } = mount(settings(), ports({ requestOrigin }));

    root.querySelector<HTMLInputElement>('#site-host')!.value = 'perplexity.ai';
    root.querySelector<HTMLButtonElement>('#site-add')!.click();

    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    // Where the site really runs: a grant for the bare name covers nothing.
    expect(requestOrigin).toHaveBeenCalledWith('https://www.perplexity.ai/*');
    expect((await getSettings()).customSites).toEqual([
      { host: 'www.perplexity.ai', label: 'Perplexity' },
    ]);
  });

  it('adds a popular site in one click, and then stops offering it', async () => {
    const { root, onChanged } = mount(settings());
    root.querySelector<HTMLButtonElement>('.site-preset[data-host="grok.com"]')!.click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());

    const { customSites } = await getSettings();
    expect(customSites).toEqual([{ host: 'grok.com', label: 'Grok' }]);
    const again = mount(settings({ customSites })).root;
    expect([...again.querySelectorAll('.site-preset')].map((b) => b.getAttribute('data-host'))).not.toContain('grok.com');
  });

  it('adds nothing when the user declines the permission prompt', async () => {
    const { root, onChanged } = mount(settings(), ports({ requestOrigin: async () => false }));

    root.querySelector<HTMLInputElement>('#site-host')!.value = 'perplexity.ai';
    root.querySelector<HTMLButtonElement>('#site-add')!.click();

    await vi.waitFor(() =>
      expect(root.querySelector('#site-status')?.textContent).not.toBe(''),
    );
    expect(onChanged).not.toHaveBeenCalled();
    expect((await getSettings()).customSites).toEqual([]);
  });

  it('refuses a host that would widen the permission, before asking for anything', async () => {
    const requestOrigin = vi.fn(async () => true);
    const { root } = mount(settings(), ports({ requestOrigin }));

    root.querySelector<HTMLInputElement>('#site-host')!.value = '*';
    root.querySelector<HTMLButtonElement>('#site-add')!.click();

    expect(requestOrigin).not.toHaveBeenCalled();
    expect(root.querySelector('#site-status')?.textContent).toBeTruthy();
  });

  it('gives the permission back when the site is removed', async () => {
    const removeOrigin = vi.fn(async () => true);
    const { root, onChanged } = mount(
      settings({ customSites: [{ host: 'perplexity.ai', label: 'Perplexity' }] }),
      ports({ removeOrigin }),
    );

    root.querySelector<HTMLButtonElement>('.site-remove')!.click();

    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(removeOrigin).toHaveBeenCalledWith('https://perplexity.ai/*');
    expect((await getSettings()).customSites).toEqual([]);
  });

  it('offers the site the user is already looking at', async () => {
    const { root } = mount(settings(), ports({ currentHost: async () => 'mistral.ai' }));
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLInputElement>('#site-host')?.value).toBe('mistral.ai'),
    );
  });

  it('accepts a pasted URL, since that is what people copy', () => {
    expect(normalizeHost('https://perplexity.ai/search?q=hi')).toBe('perplexity.ai');
    expect(normalizeHost('  Perplexity.AI  ')).toBe('perplexity.ai');
  });
});

/**
 * The point of asking three assistants at once is not three answers; it is
 * seeing where they part. No provider will put a competitor's answer beside
 * its own and mark the place where its own stands alone.
 */
describe('compare — contrasts', () => {
  const comparison = {
    id: 'cmp-1',
    text: 'Which database for a small SaaS?',
    targets: ['chatgpt', 'claude'] as const,
    createdAt: '2026-10-08T00:00:00Z',
    responses: {
      chatgpt: {
        content:
          'Postgres is the safer default for a small SaaS product.\nIt handles JSON columns well.',
        updatedAt: '2026-10-08T00:01:00Z',
      },
      claude: {
        content:
          'Postgres is the safer default for a small SaaS product.\nMySQL replication is simpler to operate.',
        updatedAt: '2026-10-08T00:01:00Z',
      },
    },
  };

  function render() {
    const root = document.createElement('div');
    setHtml(root, renderCompare('en', [comparison as never]));
    document.body.append(root);
    return root;
  }

  it('states how much common ground there is', () => {
    expect(render().querySelector('.compare-contrast')?.textContent).toContain('Common ground');
  });

  it('shows the point both answers make', () => {
    expect(render().querySelector('.compare-contrast ul')?.textContent).toContain('Postgres');
  });

  it('marks what each answer alone claims', () => {
    const text = render().querySelector('.compare-answers')?.textContent ?? '';
    expect(text).toContain('Only here');
    expect(text).toContain('JSON columns');
    expect(text).toContain('replication');
  });

  it('says nothing about a comparison still waiting for its answers', () => {
    const root = document.createElement('div');
    setHtml(
      root,
      renderCompare('en', [{ ...comparison, responses: {} } as never]),
    );
    expect(root.querySelector('.compare-contrast')).toBeNull();
  });
});

/**
 * The panel's first impression. Every section rendered its controls whether or
 * not it had anything to work with, so a new install looked like a stack of
 * empty forms — a search box that could only return nothing, three grey status
 * rows with no explanation. A control that cannot do anything yet should say
 * what would make it useful instead.
 */
describe('panel when there is nothing yet', () => {
  function render(markup: SafeHtml) {
    const root = document.createElement('div');
    setHtml(root, markup);
    document.body.append(root);
    return root;
  }

  it('explains archiving instead of offering a search that cannot work', () => {
    const root = render(renderArchive(settings({ archiveEnabled: false }), []));

    expect(root.querySelector('#archive-search')).toBeNull();
    expect(root.textContent).toContain('Archiving is off');
    expect(root.textContent).toContain('Nothing leaves it');
  });

  it('offers the search once archiving is on', () => {
    const root = render(renderArchive(settings({ archiveEnabled: true }), []));

    expect(root.querySelector('#archive-search')).not.toBeNull();
    expect(root.textContent).toContain('Nothing archived yet');
  });

  it('says what to do when no chat is open', () => {
    const root = render(renderStatus('en', []));
    expect(root.textContent).toContain('No chat is open');
  });

  it('says nothing of the sort once a platform has reported', () => {
    const root = render(
      renderStatus('en', [
        { platform: 'claude', ok: true, brokenSelectors: [], checkedAt: '2026-10-23T00:00:00Z' },
      ]),
    );
    expect(root.textContent).not.toContain('No chat is open');
  });

  it('binds without a search box present', () => {
    const root = render(renderArchive(settings({ archiveEnabled: false }), []));
    expect(() => bindArchive(root, settings({ archiveEnabled: false }), vi.fn())).not.toThrow();
  });
})

/**
 * Preferences learned from the user's own messages. The panel shows each one
 * with its evidence and lets the user keep it out — nothing reaches the profile
 * on the extension's say-so.
 */
describe('persona — learned preferences', () => {
  const learned: MemoryProfile = {
    platforms: [{ platform: 'chatgpt', conversations: 7 }],
    topics: [],
    codeLanguages: [],
    conversationCount: 9,
    span: null,
    preferences: [
      { id: 'shorter', steer: 'Keep answers short and to the point.', conversations: 7, platforms: ['chatgpt', 'claude', 'gemini'] },
      { id: 'answerTurkish', steer: 'Answer me in Turkish.', conversations: 3, platforms: ['chatgpt'] },
    ],
  };

  function mount(profile: MemoryProfile) {
    const root = document.createElement('div');
    setHtml(root, renderPersona(settings()));
    document.body.append(root);
    bindPersona(root, settings(), vi.fn(), vi.fn(async () => profile));
    root.querySelector<HTMLButtonElement>('#persona-distil')!.click();
    return root;
  }

  it('lists each preference with how often and where it was asked for', async () => {
    const root = mount(learned);
    await vi.waitFor(() => expect(root.querySelectorAll('.learned-toggle')).toHaveLength(2));

    const text = root.querySelector('#persona-learned')?.textContent ?? '';
    expect(text).toContain('Short, to-the-point answers');
    expect(text).toContain('7 conversations');
    expect(text).toContain('3 platforms');
  });

  it('puts the accepted preferences into the draft, first', async () => {
    const root = mount(learned);
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLTextAreaElement>('#persona-text')?.value).toContain('How I like answers:'),
    );
    const draft = root.querySelector<HTMLTextAreaElement>('#persona-text')!.value;
    expect(draft.startsWith('How I like answers:')).toBe(true);
    expect(draft).toContain('- Keep answers short and to the point.');
    expect(draft).toContain('- Answer me in Turkish.');
  });

  it('keeps out what the user unticks, without duplicating the draft', async () => {
    const root = mount(learned);
    await vi.waitFor(() => expect(root.querySelectorAll('.learned-toggle')).toHaveLength(2));

    const turkish = root.querySelector<HTMLInputElement>('.learned-toggle[value="answerTurkish"]')!;
    turkish.checked = false;
    turkish.dispatchEvent(new Event('change'));

    const draft = root.querySelector<HTMLTextAreaElement>('#persona-text')!.value;
    expect(draft).not.toContain('Answer me in Turkish.');
    expect(draft).toContain('Keep answers short');
    expect(draft.match(/How I like answers:/g)).toHaveLength(1);
  });

  it('says how preferences appear when there are none yet', async () => {
    const root = mount({ ...learned, preferences: [] });
    await vi.waitFor(() =>
      expect(root.querySelector('#persona-learned')?.textContent).toContain('Nothing repeated yet'),
    );
  });
});

describe('local agent bridge section (Agent <-> Agent & Web)', () => {
  it('shows setup guidance when disconnected, requests nativeMessaging on click, and shows empty hint when vault has no sessions or capsules', async () => {
    const disconnected = mount(renderBridge('en', { connected: false, sessions: [], capsules: [] }));
    expect(disconnected.querySelector('#bridge-disconnected')?.textContent).toContain(
      'ulb install-native-host',
    );
    const reqPerm = vi.fn(async () => true);
    const onRefresh = vi.fn();
    bindBridge(disconnected, 'en', { connected: false, sessions: [], capsules: [] }, onRefresh, reqPerm);
    disconnected.querySelector<HTMLButtonElement>('#bridge-connect')!.click();
    await vi.waitFor(() => expect(onRefresh).toHaveBeenCalledOnce());
    expect(reqPerm).toHaveBeenCalledOnce();

    const empty = mount(renderBridge('en', { connected: true, sessions: [], capsules: [] }));
    expect(empty.querySelector('#bridge-empty')?.textContent).toContain('No local sessions');
  });

  it('fetches live local sessions + capsules and transfers an Antigravity session to Codex or a capsule to DeepSeek Web', async () => {
    const sendMessage = vi.fn(async (msg: { type: string }): Promise<Record<string, unknown>> => {
      if (msg.type === 'bridge/list-sessions') {
        return {
          ok: true,
          sessions: [
            {
              agent: 'antigravity',
              sessionId: 'ag-lit-1',
              updatedAt: '2026-12-21T10:00:00Z',
              cwd: '/work/unshackled-llm-bridge',
              messageCount: 14,
              preview: 'Automated Literature Review and Optimization',
            },
          ],
        };
      }
      if (msg.type === 'bridge/list-capsules') {
        return {
          ok: true,
          capsules: [
            {
              id: 'cap-ag-1',
              title: 'Debug bridge',
              source: 'antigravity',
              target: 'deepseek',
              createdAt: '2026-12-21T00:00:00Z',
              messages: 3,
            },
          ],
        };
      }
      return { ok: true, launched: true, copied: true, appName: 'Codex' };
    });
    (globalThis as Record<string, unknown>)['chrome'] = { runtime: { sendMessage } };

    const state = await fetchVaultCapsules();
    expect(state.connected).toBe(true);
    expect(state.sessions).toHaveLength(1);
    expect(state.capsules).toHaveLength(1);

    const root = mount(renderBridge('en', state));
    const onRefresh = vi.fn();
    bindBridge(root, 'en', state, onRefresh);

    // Default source is the first local session; default target is Codex.
    root.querySelector<HTMLSelectElement>('#bridge-target')!.value = 'local:codex';
    root.querySelector<HTMLButtonElement>('#bridge-pull')!.click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'bridge/transfer',
        sourceKind: 'session',
        sourceAgent: 'antigravity',
        sessionId: 'ag-lit-1',
        targetKind: 'local',
        target: 'codex',
      }),
    );

    // Switch to saved capsule -> DeepSeek Web (after previous transfer settles).
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLButtonElement>('#bridge-pull')!.disabled).toBe(false),
    );
    root.querySelector<HTMLSelectElement>('#bridge-capsule')!.value = 'capsule:cap-ag-1';
    root.querySelector<HTMLSelectElement>('#bridge-target')!.value = 'web:deepseek';
    root.querySelector<HTMLButtonElement>('#bridge-pull')!.click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'bridge/transfer',
        sourceKind: 'capsule',
        capsuleId: 'cap-ag-1',
        targetKind: 'web',
        target: 'deepseek',
      }),
    );

    root.querySelector<HTMLButtonElement>('#bridge-refresh')!.click();
    expect(onRefresh).toHaveBeenCalledOnce();

    // Copied-only (app not installed) and failure feedback branches.
    sendMessage.mockResolvedValueOnce({ ok: true, launched: false, copied: true, appName: 'Codex' });
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLButtonElement>('#bridge-pull')!.disabled).toBe(false),
    );
    root.querySelector<HTMLSelectElement>('#bridge-target')!.value = 'local:codex';
    root.querySelector<HTMLButtonElement>('#bridge-pull')!.click();
    await vi.waitFor(() =>
      expect(root.querySelector('#bridge-status')?.textContent).toContain('Codex'),
    );

    sendMessage.mockResolvedValueOnce({ ok: false, error: 'failed' });
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLButtonElement>('#bridge-pull')!.disabled).toBe(false),
    );
    root.querySelector<HTMLButtonElement>('#bridge-pull')!.click();
    await vi.waitFor(() =>
      expect(root.querySelector('#bridge-status')?.textContent).toContain('Could not transfer'),
    );

    // Filter input appears when 4+ sessions/capsules exist and filters options cleanly.
    const manyState = {
      connected: true as const,
      sessions: [
        { agent: 'antigravity' as const, sessionId: 's1', updatedAt: '2026-12-21T10:00:00Z', cwd: '/w/alpha', messageCount: 5, preview: 'Auth refactor' },
        { agent: 'antigravity' as const, sessionId: 's2', updatedAt: '2026-12-21T09:00:00Z', cwd: '/w/beta', messageCount: 8, preview: 'Literature review' },
        { agent: 'codex' as const, sessionId: 's3', updatedAt: '2026-12-21T08:00:00Z', cwd: '/w/gamma', messageCount: 3, preview: 'SQL tuning' },
        { agent: 'claude-code' as const, sessionId: 's4', updatedAt: '2026-12-21T07:00:00Z', cwd: '/w/delta', messageCount: 4, preview: 'Docker setup' },
      ],
      capsules: [],
    };
    const filtered = mount(renderBridge('en', manyState));
    bindBridge(filtered, 'en', manyState, vi.fn());
    const input = filtered.querySelector<HTMLInputElement>('#bridge-filter')!;
    input.value = 'literature';
    input.dispatchEvent(new Event('input'));
    expect(filtered.querySelector<HTMLSelectElement>('#bridge-capsule')!.value).toBe('session:antigravity:s2');
  });
});
