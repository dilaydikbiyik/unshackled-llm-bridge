// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConversation } from '@domain/conversation/schema';
import { registerCustomSites } from '@domain/platforms';
import type { TransferPackageBuilder, TransferRequest } from '@domain/transfer';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import { FORK_BUTTON_HOST_ID, HIDE_DELAY_MS, mountForkButtons } from './fork-button';
import {
  FORK_DIALOG_HOST_ID,
  formatSize,
  openForkDialog,
  RETURN_TARGET,
  type ForkDialogOptions,
} from './fork-dialog';
import { showToast, TOAST_DURATION_MS, TOAST_HOST_ID } from './toast';

const shadowOf = (hostId: string) => document.getElementById(hostId)?.shadowRoot ?? null;

afterEach(() => {
  document.documentElement.querySelectorAll('[id^="ulb-"]').forEach((el) => el.remove());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fork dialog', () => {
  const conversation = createConversation({
    id: 'chatgpt-1',
    sourcePlatform: 'chatgpt',
    createdAt: '2026-09-11T00:00:00Z',
    messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }],
    attachments: [],
  });

  function open(patch: Partial<ForkDialogOptions> = {}, settings: Partial<Settings> = {}) {
    const requests: TransferRequest[] = [];
    const buildPackage: TransferPackageBuilder = async (request) => {
      requests.push(request);
      return { text: `package for ${request.target} (${request.mode})`, estimatedTokens: 1234 };
    };
    const onTransfer = vi.fn(async () => undefined);
    const close = openForkDialog({
      conversation,
      settings: { ...DEFAULT_SETTINGS, language: 'en', ...settings },
      attachments: [],
      buildPackage,
      showLengthWarning: false,
    scopeCounts: () => ({ whole: 2, upToMessage: 1, sinceLast: 0 }),
      onTransfer,
      ...patch,
    });
    const root = shadowOf(FORK_DIALOG_HOST_ID)!;
    const $ = <T extends Element>(selector: string) => root.querySelector<T>(selector)!;
    return { root, $, requests, onTransfer, close };
  }

  describe('compact context', () => {
    it('is not offered unless the controller offers it', () => {
      const { root } = open();
      expect(root.querySelector('#compact')).toBeNull();
    });

    it('is off by default, asks for compact when ticked, and shows the saving', async () => {
      const requests: TransferRequest[] = [];
      const { $ } = open({
        compact: { languageLabel: 'Türkçe' },
        buildPackage: async (request) => {
          requests.push(request);
          return request.compact
            ? { text: 'compact', estimatedTokens: 700, uncompactedTokens: 1000 }
            : { text: 'full', estimatedTokens: 1000 };
        },
      });
      expect($<HTMLInputElement>('#compact').checked).toBe(false);
      const box = $<HTMLInputElement>('#compact');
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await vi.waitFor(() => expect(requests.at(-1)?.compact).toBe(true));
      await vi.waitFor(() => expect($('#tokens').textContent).toMatch(/700.*1,000.*30/));
    });

    it('says so when the translation could not be made', async () => {
      const { $ } = open({
        compact: { languageLabel: 'Türkçe' },
        buildPackage: async (request) =>
          request.compact ? { text: 'full', estimatedTokens: 1000, compactFailed: true } : { text: 'full', estimatedTokens: 1000 },
      });
      const box = $<HTMLInputElement>('#compact');
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await vi.waitFor(() => expect($('#notice').querySelector('.err')).not.toBeNull());
    });
  });

  describe('documents', () => {
    const attachments = [
      { id: 'pdf1', name: 'rapor.pdf', mime: 'application/pdf', size: 2048, conversationKey: 'k', capturedAt: '' },
      { id: 'img1', name: 'foto.png', mime: 'image/png', size: 4096, conversationKey: 'k', capturedAt: '' },
    ] as unknown as ForkDialogOptions['attachments'];

    it('carries readable documents as text by default, and uploads only the rest', async () => {
      const { $, requests, onTransfer } = open({ attachments, textDocumentIds: new Set(['pdf1']) });
      await vi.waitFor(() => expect(requests.at(-1)?.documentIds).toEqual(['pdf1']));
      expect($<HTMLSelectElement>('#documents').value).toBe('text');

      $<HTMLButtonElement>('#transfer').click();
      await vi.waitFor(() => expect(onTransfer).toHaveBeenCalled());
      expect((onTransfer.mock.calls[0] as unknown as [{ attachmentIds: string[] }])[0].attachmentIds).toEqual(['img1']);
    });

    it('uploads the files again when the user picks that', async () => {
      const { $, requests, onTransfer } = open({ attachments, textDocumentIds: new Set(['pdf1']) });
      const select = $<HTMLSelectElement>('#documents');
      select.value = 'file';
      select.dispatchEvent(new Event('change'));
      await vi.waitFor(() => expect(requests.at(-1)?.documentIds).toBeUndefined());

      $<HTMLButtonElement>('#transfer').click();
      await vi.waitFor(() => expect(onTransfer).toHaveBeenCalled());
      expect((onTransfer.mock.calls[0] as unknown as [{ attachmentIds: string[] }])[0].attachmentIds).toEqual(['pdf1', 'img1']);
    });

    it('offers no choice when nothing can be read as text', () => {
      const { root } = open({ attachments, textDocumentIds: new Set() });
      expect(root.querySelector('#documents')).toBeNull();
    });
  });

  it('offers only the other platforms and previews the package for the first one', async () => {
    const { $, root } = open();
    expect([...root.querySelectorAll('#target option')].map((o) => o.getAttribute('value'))).toEqual([
      'claude',
      'gemini',
      'deepseek',
    ]);
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).toBe('package for claude (full)'));
    expect($('#tokens').textContent).toContain('1,234');
  });

  it('rebuilds the package when the target or mode changes', async () => {
    const { $, requests } = open({ showLengthWarning: true });
    const target = $<HTMLSelectElement>('#target');
    target.value = 'gemini';
    target.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).toBe('package for gemini (full)'));

    const mode = $<HTMLSelectElement>('#mode');
    mode.value = 'trimmed';
    mode.dispatchEvent(new Event('change'));
    await vi.waitFor(() =>
      expect(requests.at(-1)).toEqual({ target: 'gemini', mode: 'trimmed', scope: 'whole', delivery: 'attachment' }),
    );

    // Switching scope explicitly back to "whole" resets trimmed -> full.
    const scope = $<HTMLSelectElement>('#scope');
    scope.value = 'upToMessage';
    scope.dispatchEvent(new Event('change'));
    scope.value = 'whole';
    scope.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect($<HTMLSelectElement>('#mode').value).toBe('full'));
  });

  it('disables trimmed mode when the conversation already fits the budget', () => {
    const { $ } = open({ showLengthWarning: false });
    expect($<HTMLOptionElement>('#mode-trimmed').disabled).toBe(true);
  });

  // The first real fork transferred a single message, because the dialog only
  // ever carried the slice up to the message it was opened from. Moving the
  // whole conversation is what people mean by forking a chat, so it is the
  // default, and the per-message branch is one select away.
  it('asks for the whole conversation by default, and labels both scopes with their size', async () => {
    const { $, requests } = open();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.scope).toBe('whole');
    expect($<HTMLSelectElement>('#scope').value).toBe('whole');
    expect($('#scope').textContent).toContain('(2)');
    expect($('#scope').textContent).toContain('(1)');
  });

  it('rebuilds for the narrower scope when the user picks it', async () => {
    const { $, requests } = open();
    const scope = $<HTMLSelectElement>('#scope');
    scope.value = 'upToMessage';
    scope.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(requests.at(-1)?.scope).toBe('upToMessage'));
  });

  it('disables summarizing until an API key or on-device summarizer is available', () => {
    expect(open().$<HTMLOptionElement>('option[value="summary"]').disabled).toBe(true);
    document.getElementById(FORK_DIALOG_HOST_ID)?.remove();
    expect(open({}, { anthropicApiKey: 'sk' }).$<HTMLOptionElement>('option[value="summary"]').disabled).toBe(false);
    document.getElementById(FORK_DIALOG_HOST_ID)?.remove();
    const localOption = open({ onDeviceSummary: true }).$<HTMLOptionElement>('option[value="summary"]');
    expect(localOption.disabled).toBe(false);
    expect(localOption.textContent).toMatch(/on-device|cihaz içinde/i);
  });

  it('lists local apps/agents in the target selector and launches them on Transfer', async () => {
    const onLaunchLocalTarget = vi.fn(async () => undefined);
    const { $, onTransfer } = open({
      localTargets: [
        { id: 'antigravity', label: 'Antigravity', formatTarget: 'chatgpt' },
        { id: 'claude-desktop', label: 'Claude Desktop', formatTarget: 'claude' },
      ],
      onLaunchLocalTarget,
    });
    const target = $<HTMLSelectElement>('#target');
    target.value = 'agent:antigravity';
    target.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect($<HTMLSelectElement>('#delivery').disabled).toBe(true));
    expect($<HTMLSelectElement>('#delivery').value).toBe('inline');

    $<HTMLButtonElement>('#transfer').click();
    expect(onLaunchLocalTarget).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'antigravity', label: 'Antigravity' }),
    );
    expect(onTransfer).not.toHaveBeenCalled();
  });

  it('attaches the persona only when the user ticks it', async () => {
    const { $, requests } = open({}, {
      personas: [{ id: 'p', name: 'Work', text: 'Be terse.' }],
      activePersonaId: 'p',
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).not.toHaveProperty('personaText');
    const box = $<HTMLInputElement>('#persona');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(requests.at(-1)?.personaText).toBe('Be terse.'));
  });

  it('transfers the edited text with the files the user kept, and closes', async () => {
    const attachments = [
      { id: 'a1', name: 'spec.pdf', mime: 'application/pdf', size: 2048, sha256: 'x', sourcePlatform: 'chatgpt' as const, conversationKey: 'k', capturedAt: 't' },
      { id: 'a2', name: 'logo.png', mime: 'image/png', size: 10, sha256: 'y', sourcePlatform: 'chatgpt' as const, conversationKey: 'k', capturedAt: 't' },
    ];
    const { $, root, onTransfer } = open({ attachments });
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).not.toBe(''));

    const preview = $<HTMLTextAreaElement>('#preview');
    preview.value = 'edited by hand';
    preview.dispatchEvent(new Event('input'));
    const second = root.querySelector<HTMLInputElement>('.att[value="a2"]')!;
    second.checked = false;
    second.dispatchEvent(new Event('change'));
    $<HTMLButtonElement>('#transfer').click();

    expect(onTransfer).toHaveBeenCalledWith({
      target: 'claude',
      text: 'edited by hand',
      scope: 'whole',
      attachmentIds: ['a1'],
    });
    expect(document.getElementById(FORK_DIALOG_HOST_ID)).toBeNull();
  });

  it('says so when summarizing failed, and warns about length on a full transfer', async () => {
    const { $ } = open({
      showLengthWarning: true,
      buildPackage: async () => ({ text: 'full', estimatedTokens: 1, summaryError: 'rate limited' }),
    });
    await vi.waitFor(() => expect($('#notice').querySelectorAll('.warn')).toHaveLength(2));
    expect($('#notice .err')).not.toBeNull();
  });

  it('copies the package, and cancel closes without transferring', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { $, onTransfer } = open();
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).not.toBe(''));
    $<HTMLButtonElement>('#copy').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('package for claude (full)'));
    $<HTMLButtonElement>('#cancel').click();
    expect(onTransfer).not.toHaveBeenCalled();
    expect(document.getElementById(FORK_DIALOG_HOST_ID)).toBeNull();
  });

  it('copies the full transcript (not only the stub) when delivery is attachment, and keeps local targets isolated from web relay/delivery', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { $, close } = open({
      scopeCounts: () => ({ whole: 8, upToMessage: 4, sinceLast: 2 }),
      localTargets: [{ id: 'antigravity-ide', label: 'Antigravity IDE', formatTarget: 'chatgpt' }],
      buildPackage: async ({ delivery }) => ({
        text: delivery === 'attachment' ? 'Stub preamble.' : 'Full inline transcript.',
        ...(delivery === 'attachment'
          ? { contextFile: { name: 'claude-conversation.md', text: 'Full transcript body.' } }
          : {}),
        estimatedTokens: 40,
      }),
    });
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).toBe('Stub preamble.'));

    // Copy in attachment mode must include the actual transcript body.
    $<HTMLButtonElement>('#copy').click();
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('Stub preamble.\n\n---\n\nFull transcript body.'),
    );

    // Switching to a local app disables delivery, hides web relay scope, and forces inline.
    const targetSelect = $<HTMLSelectElement>('#target');
    targetSelect.value = 'agent:antigravity-ide';
    targetSelect.dispatchEvent(new Event('change'));
    await vi.waitFor(() =>
      expect($<HTMLTextAreaElement>('#preview').value).toBe('Full inline transcript.'),
    );
    expect($<HTMLSelectElement>('#delivery').disabled).toBe(true);
    expect($<HTMLOptionElement>('#scope-since').hidden).toBe(true);

    // Switching back to a web target restores the user's preferred attachment delivery.
    targetSelect.value = 'claude';
    targetSelect.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).toBe('Stub preamble.'));
    expect($<HTMLSelectElement>('#delivery').value).toBe('attachment');
    expect($<HTMLSelectElement>('#delivery').disabled).toBe(false);
    close();
  });

  it('formats file sizes for people', () => {
    expect([formatSize(12), formatSize(2048), formatSize(3.5 * 1024 * 1024)]).toEqual(['12 B', '2 KB', '3.5 MB']);
  });
});

describe('fork button', () => {
  function setup() {
    document.body.innerHTML = '<article id="m0">first</article><article id="m1">second</article>';
    // happy-dom has no layout; a message with no size is not visible, and the
    // handle rightly will not attach to it, so these get one.
    document.querySelectorAll('article').forEach((article, i) => {
      article.getBoundingClientRect = () =>
        ({ top: 100 + i * 200, bottom: 280 + i * 200, left: 300, right: 900, width: 600, height: 180, x: 300, y: 100, toJSON: () => ({}) }) as DOMRect;
    });
    const onFork = vi.fn();
    const unmount = mountForkButtons({
      locateMessages: () => [...document.querySelectorAll('article')],
      onFork,
    });
    const button = shadowOf(FORK_BUTTON_HOST_ID)!.querySelector<HTMLButtonElement>('#fork')!;
    return { onFork, unmount, button };
  }

  it('appears on the hovered message and forks that message', () => {
    const { button, onFork } = setup();
    expect(button.style.display).not.toBe('block');
    document.getElementById('m1')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(button.style.display).toBe('block');
    button.click();
    expect(onFork).toHaveBeenCalledWith(1);
  });

  it('ignores the pointer over anything that is not a message', () => {
    const { button } = setup();
    document.body.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(button.style.display).not.toBe('block');
  });

  it('hides after the pointer leaves, unless it moves onto the button', () => {
    vi.useFakeTimers();
    const { button } = setup();
    const m0 = document.getElementById('m0')!;
    m0.innerHTML = '<p id="inner">first</p>';
    m0.dispatchEvent(new Event('pointerover', { bubbles: true }));
    // Leaving an inner child inside the same message must NOT hide the handle.
    document.getElementById('inner')!.dispatchEvent(new Event('pointerleave', { bubbles: false }));
    vi.advanceTimersByTime(HIDE_DELAY_MS + 10);
    expect(button.style.display).toBe('block');
    // Leaving the message itself schedules hiding (cancelling any prior timer).
    m0.dispatchEvent(new Event('pointerleave', { bubbles: false }));
    vi.advanceTimersByTime(HIDE_DELAY_MS + 10);
    expect(button.style.display).toBe('none');
    vi.useRealTimers();
  });

  it('keeps the button visible when moving directly onto it', () => {
    vi.useFakeTimers();
    const { button } = setup();
    document.getElementById('m0')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    document.getElementById('m0')!.dispatchEvent(new Event('pointerleave'));
    button.dispatchEvent(new Event('mouseenter'));
    vi.advanceTimersByTime(HIDE_DELAY_MS + 1);
    expect(button.style.display).toBe('block');

    document.getElementById('m0')!.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(HIDE_DELAY_MS + 1);
    expect(button.style.display).toBe('none');
  });

  it('removes itself and stops listening when unmounted', () => {
    const { unmount, onFork } = setup();
    unmount();
    expect(document.getElementById(FORK_BUTTON_HOST_ID)).toBeNull();
    document.getElementById('m0')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(onFork).not.toHaveBeenCalled();
  });
});

describe('toast', () => {
  it('shows the message as text, never as markup', () => {
    showToast('<img src=x onerror="alert(1)">');
    const root = shadowOf(TOAST_HOST_ID)!;
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('#copy')).toBeNull();
  });

  it('copies the package on request, then gets out of the way', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    showToast('Injection failed', { label: 'Copy', text: 'the package' });
    shadowOf(TOAST_HOST_ID)!.querySelector<HTMLButtonElement>('#copy')!.click();
    await vi.waitFor(() => expect(document.getElementById(TOAST_HOST_ID)).toBeNull());
    expect(writeText).toHaveBeenCalledWith('the package');
  });

  it('closes on request and dismisses itself after a while', () => {
    vi.useFakeTimers();
    showToast('a');
    shadowOf(TOAST_HOST_ID)!.querySelector<HTMLButtonElement>('#close')!.click();
    expect(document.getElementById(TOAST_HOST_ID)).toBeNull();

    showToast('b');
    vi.advanceTimersByTime(TOAST_DURATION_MS);
    expect(document.getElementById(TOAST_HOST_ID)).toBeNull();
  });
});

/**
 * Dragging a conversation to the AI next to it, the way a window is dragged to
 * a second monitor. The payload is prepared while the pointer rests on the
 * affordance, because `dragstart` cannot await anything.
 */
describe('fork affordance — drag out', () => {
  const dragged = { fileName: 'chatgpt-conversation.md', fileText: '# t', plainText: 'pkg' };

  function mount(prepareDrag?: () => Promise<typeof dragged | null>) {
    // Earlier tests in this file mount the same host; start from a clean one.
    document.getElementById(FORK_BUTTON_HOST_ID)?.remove();
    document.body.innerHTML = '';
    const message = document.createElement('div');
    document.body.append(message);
    const unmount = mountForkButtons({
      locateMessages: () => [message],
      onFork: () => undefined,
      ...(prepareDrag ? { prepareDrag } : {}),
    });
    message.dispatchEvent(new Event('pointerover', { bubbles: true }));
    const root = document.getElementById(FORK_BUTTON_HOST_ID)!.shadowRoot!;
    return { button: root.getElementById('fork') as HTMLButtonElement, unmount };
  }

  it('is draggable', () => {
    const { button, unmount } = mount();
    // happy-dom does not reflect the property, so assert the attribute.
    expect(button.getAttribute('draggable')).toBe('true');
    unmount();
  });

  it('hands over the conversation once it is prepared', async () => {
    const prepareDrag = vi.fn(async () => dragged);
    const { button, unmount } = mount(prepareDrag);

    button.dispatchEvent(new Event('mouseenter'));

    const dataTransfer = new DataTransfer();
    await vi.waitFor(() => {
      const event = new DragEvent('dragstart', { cancelable: true });
      // happy-dom drops dataTransfer from the constructor, the same gap the
      // file-drop tests work around.
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      button.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    expect(prepareDrag).toHaveBeenCalled();
    expect(dataTransfer.getData('DownloadURL')).toContain('chatgpt-conversation.md');
    unmount();
  });

  it('cancels the drag rather than dragging nothing when preparation has not finished', () => {
    const { button, unmount } = mount(() => new Promise(() => undefined));
    button.dispatchEvent(new Event('mouseenter'));

    const event = new DragEvent('dragstart', { cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: new DataTransfer() });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    unmount();
  });
});

/**
 * The round trip. A platform's own import brings context in and never carries
 * an answer out, because it exists to move people onto that platform. A client
 * that belongs to no provider can offer the way back, and it is the obvious
 * default on a conversation that came from somewhere.
 */
describe('fork dialog — returning to the origin', () => {
  const origin = { platform: 'gemini' as const, label: 'Gemini', url: 'https://gemini.google.com/app/abc' };

  const conversation = createConversation({
    id: 'claude-2',
    sourcePlatform: 'claude',
    createdAt: '2026-10-08T00:00:00Z',
    messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }],
    attachments: [],
  });

  function open(patch: Partial<ForkDialogOptions> = {}) {
    const onTransfer = vi.fn(async () => undefined);
    openForkDialog({
      conversation,
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
      attachments: [],
      buildPackage: async (request) => ({
        text: `package for ${request.target}`,
        estimatedTokens: 1,
      }),
      showLengthWarning: false,
      scopeCounts: () => ({ whole: 2, upToMessage: 1, sinceLast: 0 }),
      onTransfer,
      ...patch,
    });
    const root = shadowOf(FORK_DIALOG_HOST_ID)!;
    const $ = <T extends Element>(selector: string) => root.querySelector<T>(selector)!;
    return { $, onTransfer };
  }

  it('offers the origin as a target, selected by default', () => {
    const { $ } = open({ origin });
    expect($<HTMLSelectElement>('#target').value).toBe(RETURN_TARGET);
    expect($('#target').textContent).toContain('Gemini');
  });

  it('sends the package back to that exact conversation', async () => {
    const { $, onTransfer } = open({ origin });
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).not.toBe(''));
    $<HTMLButtonElement>('#transfer').click();

    expect(onTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'gemini', returnUrl: 'https://gemini.google.com/app/abc' }),
    );
  });

  it('carries no return address when the user picks an ordinary target', async () => {
    const { $, onTransfer } = open({ origin });
    const target = $<HTMLSelectElement>('#target');
    target.value = 'claude';
    target.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('#preview').value).not.toBe(''));
    $<HTMLButtonElement>('#transfer').click();

    expect(onTransfer).toHaveBeenCalledWith(expect.not.objectContaining({ returnUrl: expect.anything() }));
  });

  it('offers nothing of the sort for a conversation the user simply started', () => {
    const { $ } = open();
    expect($('#target').textContent).not.toContain('⤺');
  });
});

/**
 * Relay: two assistants kept in step over several exchanges. After the first
 * hand-off, each leg should carry only what the other side has missed —
 * otherwise the pair becomes unusable once the history is long.
 */
describe('fork dialog — relaying', () => {
  function open(scopeCounts: Record<string, number>) {
    const requests: TransferRequest[] = [];
    openForkDialog({
      conversation: createConversation({
        id: 'claude-3',
        sourcePlatform: 'claude',
        createdAt: '2026-10-08T00:00:00Z',
        messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }],
        attachments: [],
      }),
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
      attachments: [],
      buildPackage: async (request) => {
        requests.push(request);
        return { text: 'package', estimatedTokens: 1 };
      },
      showLengthWarning: false,
      scopeCounts: () => scopeCounts as never,
      onTransfer: vi.fn(async () => undefined),
    });
    const root = shadowOf(FORK_DIALOG_HOST_ID)!;
    return { root, requests };
  }

  it('offers only-what-is-new, and picks it, once the pair has been linked', async () => {
    const { root, requests } = open({ whole: 9, upToMessage: 5, sinceLast: 2 });

    expect(root.querySelector<HTMLSelectElement>('#scope')?.value).toBe('sinceLast');
    expect(root.querySelector('#scope')?.textContent).toContain('(2)');
    await vi.waitFor(() => expect(requests.at(-1)?.scope).toBe('sinceLast'));
  });

  it('offers nothing to relay on a conversation never carried anywhere', () => {
    const { root } = open({ whole: 9, upToMessage: 5, sinceLast: 0 });

    expect(root.querySelector<HTMLSelectElement>('#scope')?.value).toBe('whole');
    // The option stays in the list but is unavailable: the target can change
    // while the dialog is open, and then it becomes meaningful again.
    const since = root.querySelector<HTMLOptionElement>('#scope-since');
    expect(since?.disabled).toBe(true);
    expect(since?.hidden).toBe(true);
  });
});

describe('fork dialog — picking messages', () => {
  function open() {
    const requests: TransferRequest[] = [];
    const onTransfer = vi.fn(async () => undefined);
    openForkDialog({
      conversation: createConversation({
        id: 'claude-5',
        sourcePlatform: 'claude',
        createdAt: '2026-10-08T00:00:00Z',
        messages: ['<b>first</b>', 'second', 'third'].map((content, index) => ({
          role: index % 2 ? ('assistant' as const) : ('user' as const), content, index, attachmentRefs: [],
        })),
        attachments: [],
      }),
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
      attachments: [],
      buildPackage: async (request) => {
        requests.push(request);
        return { text: 'package', estimatedTokens: 1 };
      },
      showLengthWarning: false,
      scopeCounts: () => ({ whole: 3, upToMessage: 1, sinceLast: 0 }),
      onTransfer,
    });
    const root = shadowOf(FORK_DIALOG_HOST_ID)!;
    const scope = root.querySelector<HTMLSelectElement>('#scope')!;
    scope.value = 'selected';
    scope.dispatchEvent(new Event('change'));
    return { root, requests, onTransfer, transfer: root.querySelector<HTMLButtonElement>('#transfer')! };
  }

  it('lists the messages only for this scope, as text', async () => {
    const { root } = open();
    const list = root.querySelector<HTMLElement>('#pick-list')!;
    expect(list.hidden).toBe(false);
    expect(list.querySelector('b')).toBeNull();
    expect(list.textContent).toContain('<b>first</b>');
    const scope = root.querySelector<HTMLSelectElement>('#scope')!;
    scope.value = 'whole';
    scope.dispatchEvent(new Event('change'));
    expect(list.hidden).toBe(true);
  });

  it('sends what is ticked', async () => {
    const { root, requests, onTransfer, transfer } = open();
    const second = root.querySelector<HTMLInputElement>('.pick[value="1"]')!;
    second.checked = false;
    second.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(requests.at(-1)?.selected).toEqual([0, 2]));
    await vi.waitFor(() => expect(transfer.disabled).toBe(false));
    transfer.click();
    expect(onTransfer).toHaveBeenCalledWith(expect.objectContaining({ scope: 'selected', selected: [0, 2] }));
  });

  it('will not send an empty selection, even if a build was under way', async () => {
    const { root, transfer } = open();
    root.querySelector<HTMLButtonElement>('#pick-none')!.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(transfer.disabled).toBe(true);
    expect(root.querySelector('#notice')?.textContent).toMatch(/at least one/);
    root.querySelector<HTMLButtonElement>('#pick-all')!.click();
    await vi.waitFor(() => expect(transfer.disabled).toBe(false));
  });
});

/**
 * A modal has to be operable without a mouse. Escape dismisses it, Tab stays
 * inside it, and focus starts on the first decision — the target list.
 */
describe('fork dialog — keyboard', () => {
  function open() {
    openForkDialog({
      conversation: createConversation({
        id: 'claude-4',
        sourcePlatform: 'claude',
        createdAt: '2026-10-18T00:00:00Z',
        messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }],
        attachments: [],
      }),
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
      attachments: [],
      buildPackage: async () => ({ text: 'package', estimatedTokens: 1 }),
      showLengthWarning: false,
      scopeCounts: () => ({ whole: 1, upToMessage: 1, sinceLast: 0 }),
      onTransfer: vi.fn(async () => undefined),
    });
    return shadowOf(FORK_DIALOG_HOST_ID)!;
  }

  const press = (root: ShadowRoot, key: string, shiftKey = false) =>
    root.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));

  it('opens with focus on the target list', () => {
    const root = open();
    expect((root.activeElement as HTMLElement | null)?.id).toBe('target');
  });

  it('closes on Escape, giving the page back', () => {
    const root = open();
    press(root, 'Escape');
    expect(document.getElementById(FORK_DIALOG_HOST_ID)).toBeNull();
  });

  it('keeps Tab inside the dialog', async () => {
    const root = open();
    // The transfer button is disabled until the package is built, and a
    // disabled control is not in the tab order.
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLButtonElement>('#transfer')?.disabled).toBe(false),
    );
    const items = [...root.querySelectorAll<HTMLElement>('select, textarea, button, input')];
    const first = items[0]!;
    const last = items.at(-1)!;

    last.focus();
    press(root, 'Tab');
    expect(root.activeElement).toBe(first);

    first.focus();
    press(root, 'Tab', true);
    expect(root.activeElement).toBe(last);
  });
});

/**
 * The dialog must ask about the target the user has actually chosen. With the
 * counts fixed at open time, switching to a platform that had seen nothing
 * still offered "only what is new" — and would have sent it a handful of
 * recent turns with no history.
 */
describe('fork dialog — scope follows the target', () => {
  function open() {
    const asked: string[] = [];
    openForkDialog({
      conversation: createConversation({
        id: 'claude-5',
        sourcePlatform: 'claude',
        createdAt: '2026-10-18T00:00:00Z',
        messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }],
        attachments: [],
      }),
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
      attachments: [],
      buildPackage: async () => ({ text: 'package', estimatedTokens: 1 }),
      showLengthWarning: false,
      scopeCounts: (target) => {
        asked.push(target);
        // ChatGPT has been relayed to; Gemini has seen nothing.
        return target === 'chatgpt'
          ? { whole: 9, upToMessage: 5, sinceLast: 2 }
          : { whole: 9, upToMessage: 5, sinceLast: 0 };
      },
      onTransfer: vi.fn(async () => undefined),
    });
    const root = shadowOf(FORK_DIALOG_HOST_ID)!;
    return { root, asked };
  }

  it('asks about the target that is selected', () => {
    const { asked } = open();
    expect(asked[0]).toBe('chatgpt');
  });

  it('drops the relay option when the user switches to a target that has seen nothing', async () => {
    const { root } = open();
    expect(root.querySelector<HTMLSelectElement>('#scope')?.value).toBe('sinceLast');

    const target = root.querySelector<HTMLSelectElement>('#target')!;
    target.value = 'gemini';
    target.dispatchEvent(new Event('change'));

    await vi.waitFor(() => {
      expect(root.querySelector<HTMLSelectElement>('#scope')?.value).toBe('whole');
      expect(root.querySelector<HTMLOptionElement>('#scope-since')?.disabled).toBe(true);
    });
  });

  it('labels each scope with the size it has for that target', async () => {
    const { root } = open();
    await vi.waitFor(() =>
      expect(root.querySelector('#scope-since')?.textContent).toContain('(2)'),
    );
    expect(root.querySelector('#scope-whole')?.textContent).toContain('(9)');
  });
});

/**
 * What the dialog shows has to be what it will do. A target that takes no
 * uploads starts on inline delivery, and the select used to keep reading
 * "attached as a file" while the transfer went as text.
 */
describe('fork dialog — delivery shown matches delivery used', () => {
  function open(
    sites: { id: string; label: string; acceptsFileUpload: boolean }[],
    origin?: { platform: never; label: string; url: string },
  ) {
    registerCustomSites(
      sites.map((site) => ({
        id: site.id as never,
        label: site.label,
        hosts: [site.label],
        newChatUrl: `https://${site.label}/`,
        acceptsFileUpload: site.acceptsFileUpload,
      })),
    );
    const requests: TransferRequest[] = [];
    openForkDialog({
      conversation: createConversation({
        id: 'claude-6',
        sourcePlatform: 'claude',
        createdAt: '2026-10-18T00:00:00Z',
        messages: [{ role: 'user', content: 'hi', index: 0, attachmentRefs: [] }],
        attachments: [],
      }),
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
      attachments: [],
      buildPackage: async (request) => {
        requests.push(request);
        return { text: 'package', estimatedTokens: 1 };
      },
      showLengthWarning: false,
      scopeCounts: () => ({ whole: 1, upToMessage: 1, sinceLast: 0 }),
      ...(origin ? { origin } : {}),
      onTransfer: vi.fn(async () => undefined),
    });
    return { root: shadowOf(FORK_DIALOG_HOST_ID)!, requests };
  }

  afterEach(() => {
    registerCustomSites([]);
  });

  it('shows inline when returning to a site that takes no files', async () => {
    // The real case: this conversation was forked from a local model's web UI,
    // and the dialog opens with that site as the target. The extension cannot
    // know whether it accepts uploads, so it does not claim that it does.
    const { root, requests } = open(
      [{ id: 'site:localhost', label: 'localhost', acceptsFileUpload: false }],
      { platform: 'site:localhost' as never, label: 'localhost', url: 'http://localhost:3000/' },
    );

    const select = root.querySelector<HTMLSelectElement>('#delivery')!;
    expect(select.value).toBe('inline');
    expect(select.disabled).toBe(true);
    await vi.waitFor(() => expect(requests.at(-1)?.delivery).toBe('inline'));
  });

  it('shows attachment where the target accepts files', () => {
    const { root } = open([]);
    expect(root.querySelector<HTMLSelectElement>('#delivery')?.value).toBe('attachment');
  });
});

/**
 * Where the handle lands.
 *
 * It was placed in document space (`rect.top + scrollY`). Every one of these
 * sites scrolls an inner container rather than the window, so `scrollY` stays
 * zero however far down the conversation is, and a message scrolled up has a
 * negative `rect.top` — the handle was put thousands of pixels above the
 * screen. It was only ever correct on a conversation scrolled to the top.
 */
describe('fork affordance — placement', () => {
  function mountOver(rect: Partial<DOMRect>) {
    document.getElementById(FORK_BUTTON_HOST_ID)?.remove();
    document.body.innerHTML = '';
    const message = document.createElement('div');
    document.body.append(message);
    message.getBoundingClientRect = () =>
      ({ top: 0, bottom: 100, left: 0, right: 800, width: 800, height: 100, x: 0, y: 0, toJSON: () => ({}), ...rect }) as DOMRect;

    const unmount = mountForkButtons({ locateMessages: () => [message], onFork: () => undefined });
    message.dispatchEvent(new Event('pointerover', { bubbles: true }));
    const root = document.getElementById(FORK_BUTTON_HOST_ID)!.shadowRoot!;
    return { button: root.getElementById('fork') as HTMLButtonElement, message, unmount };
  }

  it('is fixed to the viewport, not to the document', () => {
    const { button, unmount } = mountOver({});
    const styles = document.getElementById(FORK_BUTTON_HOST_ID)!.shadowRoot!.textContent ?? '';
    expect(styles).toContain('position: fixed');
    expect(button.style.top).toBe('8px');
    unmount();
  });

  it('ignores the window scroll offset, which these sites never move', () => {
    // The old code added scrollY; with an inner scroller it is always 0, and
    // adding it was the bug's disguise rather than its cause.
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    const { button, unmount } = mountOver({ top: 240, bottom: 340 });
    expect(button.style.top).toBe('248px');
    unmount();
  });

  it('hides for a message scrolled above the viewport', () => {
    const { button, unmount } = mountOver({ top: -2632, bottom: -2550 });
    expect(button.style.display).toBe('none');
    unmount();
  });

  it('hides for a message not yet scrolled into view', () => {
    const { button, unmount } = mountOver({ top: 5000, bottom: 5100 });
    expect(button.style.display).toBe('none');
    unmount();
  });

  it('keeps the handle on screen for an answer taller than the window', () => {
    // A long reply starts above the viewport and ends below it; the handle
    // belongs at the top of what can actually be seen.
    const { button, unmount } = mountOver({ top: -2546, bottom: 676 });
    expect(button.style.display).toBe('block');
    expect(button.style.top).toBe('8px');
    unmount();
  });

  it('follows the message when the conversation scrolls', () => {
    const { button, message, unmount } = mountOver({ top: 400, bottom: 500 });
    expect(button.style.top).toBe('408px');

    message.getBoundingClientRect = () =>
      ({ top: 120, bottom: 220, left: 0, right: 800, width: 800, height: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    document.dispatchEvent(new Event('scroll'));

    expect(button.style.top).toBe('128px');
    unmount();
  });
})

/**
 * Seen on a real ChatGPT conversation (2026-11-20): placed inside the message's
 * top-right corner, the handle sat on the first line of the answer and hid the
 * words under it; clamped to the top of the window, it sat on ChatGPT's own
 * header, over its upgrade button. It belongs beside the message, at the first
 * point of it that is actually visible.
 */
describe('fork affordance — beside the message, never over it', () => {
  function mountOver(rect: Partial<DOMRect>, width = 1342, layer?: 'sticky' | 'fixed', below = 64) {
    document.getElementById(FORK_BUTTON_HOST_ID)?.remove();
    document.body.innerHTML = '';
    if (layer) {
      // A header the site pins over the conversation, covering its top band —
      // with pointer-events off, as ChatGPT's is, so only its box gives it away.
      const header = document.createElement('header');
      header.style.position = layer;
      header.style.pointerEvents = 'none';
      header.getBoundingClientRect = () =>
        ({ top: 0, bottom: below, left: 0, right: width, width, height: below, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      document.body.append(header);
    }
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 814, configurable: true });
    const message = document.createElement('div');
    document.body.append(message);
    message.getBoundingClientRect = () =>
      ({ top: 200, bottom: 600, left: 457, right: 1225, width: 768, height: 400, x: 457, y: 200, toJSON: () => ({}), ...rect }) as DOMRect;
    const unmount = mountForkButtons({ locateMessages: () => [message], onFork: () => undefined });
    message.dispatchEvent(new Event('pointerover', { bubbles: true }));
    const button = document.getElementById(FORK_BUTTON_HOST_ID)!.shadowRoot!.getElementById('fork') as HTMLButtonElement;
    return { button, message, unmount };
  }

  it('goes in the margin to the right of the text when there is room', () => {
    const { button, unmount } = mountOver({});
    expect(Number.parseFloat(button.style.left)).toBeGreaterThanOrEqual(1225 + 8);
    unmount();
  });

  it('uses the left margin when the right one is too narrow', () => {
    const { button, unmount } = mountOver({ left: 300, right: 1300 });
    expect(Number.parseFloat(button.style.left)).toBeLessThan(300);
    unmount();
  });

  it('falls back to the corner only when there is no margin on either side', () => {
    const { button, unmount } = mountOver({ left: 4, right: 1338 });
    const left = Number.parseFloat(button.style.left);
    expect(left).toBeGreaterThan(4);
    expect(left).toBeLessThan(1338);
    unmount();
  });

  it('starts below a header laid over the top of the conversation', () => {
    // The top 64 pixels are the site's sticky header, laid over the conversation.
    const { button, unmount } = mountOver({ top: -900, bottom: 600 }, 1342, 'sticky', 64);

    expect(Number.parseFloat(button.style.top)).toBeGreaterThanOrEqual(64);
    unmount();
  });

  it('hides when the only visible part of the message is under the header', () => {
    const { button, unmount } = mountOver({ top: -900, bottom: 40 }, 1342, 'fixed', 52);

    expect(button.style.display).toBe('none');
    unmount();
  });

  it('still shows for a one-line message shorter than the handle', () => {
    // A reply of "ok" is eighteen pixels tall. The visibility threshold is for
    // a message mostly scrolled away; this one was simply short, and got no
    // handle at all.
    const { button, unmount } = mountOver({ top: 76, bottom: 94, height: 18 });

    expect(button.style.display).toBe('block');
    unmount();
  });
});

describe('fork affordance — what counts as a top bar', () => {
  function withLayer(position: string, box: Partial<DOMRect>) {
    document.getElementById(FORK_BUTTON_HOST_ID)?.remove();
    document.body.innerHTML = '';
    Object.defineProperty(window, 'innerWidth', { value: 1342, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 814, configurable: true });
    const layer = document.createElement('header');
    layer.style.position = position;
    layer.getBoundingClientRect = () =>
      ({ top: 0, bottom: 52, left: 0, right: 1342, width: 1342, height: 52, x: 0, y: 0, toJSON: () => ({}), ...box }) as DOMRect;
    document.body.append(layer);
    const message = document.createElement('div');
    document.body.append(message);
    message.getBoundingClientRect = () =>
      ({ top: -500, bottom: 600, left: 457, right: 1225, width: 768, height: 1100, x: 457, y: -500, toJSON: () => ({}) }) as DOMRect;
    const unmount = mountForkButtons({ locateMessages: () => [message], onFork: () => undefined });
    message.dispatchEvent(new Event('pointerover', { bubbles: true }));
    const button = document.getElementById(FORK_BUTTON_HOST_ID)!.shadowRoot!.getElementById('fork') as HTMLButtonElement;
    return { top: Number.parseFloat(button.style.top), unmount };
  }

  it('ignores a header that scrolls away with the page', () => {
    const { top, unmount } = withLayer('static', {});
    expect(top).toBe(8);
    unmount();
  });

  it('ignores a fixed bar that is not at the top of the window', () => {
    // A fixed composer at the bottom is not a header.
    const { top, unmount } = withLayer('fixed', { top: 760, bottom: 814 });
    expect(top).toBe(8);
    unmount();
  });

  it('ignores a fixed bar that does not reach the handle’s column', () => {
    // A sidebar's own sticky title, far to the left of the conversation.
    const { top, unmount } = withLayer('sticky', { left: 0, right: 300 });
    expect(top).toBe(8);
    unmount();
  });
});

