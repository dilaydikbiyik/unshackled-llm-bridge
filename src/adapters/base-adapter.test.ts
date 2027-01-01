// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformSelectors } from '@data/config/selector-config';
import { ChatGptAdapter } from './chatgpt/adapter';

/**
 * Shared adapter plumbing, exercised through a concrete adapter with minimal
 * selectors so each test controls exactly which targets resolve.
 */
const selectors: PlatformSelectors = {
  composer: ['#composer'],
  newChatButton: ['#new-chat'],
  modelLabel: ['#model'],
  dropZone: ['#drop'],
  messageContainer: ['article'],
};

const adapter = () => new ChatGptAdapter(selectors);

afterEach(() => {
  document.body.innerHTML = '';
  history.pushState({}, '', '/');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('readiness', () => {
  it('is ready once the composer exists', async () => {
    document.body.innerHTML = '<textarea id="composer"></textarea>';
    expect(await adapter().isReady()).toBe(true);
  });

  it('is not ready while the composer is missing', async () => {
    expect(await adapter().isReady()).toBe(false);
  });
});

describe('composer injection', () => {
  it('writes into a textarea and fires an input event the framework will see', async () => {
    document.body.innerHTML = '<textarea id="composer"></textarea>';
    const composer = document.getElementById('composer') as HTMLTextAreaElement;
    const onInput = vi.fn();
    composer.addEventListener('input', onInput);

    await adapter().injectText('continue from here');

    expect(composer.value).toBe('continue from here');
    expect(onInput).toHaveBeenCalledOnce();
  });

  it('uses insertText for contenteditable editors, which ignore textContent writes', async () => {
    document.body.innerHTML = '<div id="composer" contenteditable="true"></div>';
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });

    await adapter().injectText('hello');

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'hello');
  });

  it('hands a Lexical editor the text as replacement input, which keeps its line breaks', async () => {
    document.body.innerHTML = '<div id="composer" contenteditable="true" data-lexical-editor="true"></div>';
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    let received = '';
    document.getElementById('composer')!.addEventListener('beforeinput', (event) => {
      if ((event as InputEvent).inputType !== 'insertReplacementText') return;
      received = (event as InputEvent).dataTransfer?.getData('text/plain') ?? '';
      event.preventDefault();
    });

    await adapter().injectText('one\ntwo');

    expect(received).toBe('one\ntwo');
    expect(execCommand).not.toHaveBeenCalledWith('insertText', false, 'one\ntwo');
  });

  it('falls back to insertText when a Lexical editor ignores the replacement input', async () => {
    document.body.innerHTML = '<div id="composer" contenteditable="true" data-lexical-editor="true"></div>';
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });

    await adapter().injectText('one\ntwo');

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'one\ntwo');
  });

  it('throws when no composer resolves, so the caller can fall back to the clipboard', async () => {
    // The wording is selector-agnostic now: a generic adapter finds its
    // composer heuristically, and can fail the same way.
    await expect(adapter().injectText('x')).rejects.toThrow(/no composer found/);
  });

  it('never clicks send — injection stops at the composer', async () => {
    document.body.innerHTML =
      '<textarea id="composer"></textarea><button id="send">send</button>';
    const onSend = vi.fn();
    document.getElementById('send')!.addEventListener('click', onSend);

    await adapter().injectText('x');
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('model reading', () => {
  it('reads the model picker label', async () => {
    document.body.innerHTML = '<button id="model">  GPT-5  </button>';
    expect(await adapter().getModelMode()).toEqual({ model: 'GPT-5' });
  });

  it('returns nothing rather than guessing when the label is absent', async () => {
    expect(await adapter().getModelMode()).toEqual({});
  });
});

describe('new chat', () => {
  it('clicks the platform new-chat control when present', async () => {
    document.body.innerHTML = '<a id="new-chat">new</a>';
    const onClick = vi.fn((e: Event) => e.preventDefault());
    document.getElementById('new-chat')!.addEventListener('click', onClick);

    await adapter().openNewChat();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('file replay target', () => {
  it('throws when neither a drop zone nor a composer exists', async () => {
    await expect(adapter().uploadFile(new Blob(['x']), 'x.txt')).rejects.toThrow(
      /does not implement uploadFile/,
    );
  });
});

describe('health check', () => {
  it('names exactly the page-level targets that failed to resolve', async () => {
    document.body.innerHTML = '<textarea id="composer"></textarea>';
    const health = await adapter().healthCheck();

    expect(health.platform).toBe('chatgpt');
    expect(health.ok).toBe(false);
    // Not newChatButton: opening a new chat falls back to the platform's URL,
    // so a missing button costs nothing and reporting it is crying wolf.
    expect(health.brokenSelectors.sort()).toEqual(['dropZone']);
  });

  it('does not report a new-chat button that has a working fallback', async () => {
    // ChatGPT's October 2026 rebuild left its new-chat control with no stable
    // handle — only a translated aria-label — and the panel called the whole
    // platform degraded over a control that cannot actually fail.
    document.body.innerHTML = '<textarea id="composer"></textarea><div id="drop"></div>';
    const health = await adapter().healthCheck();

    expect(health.brokenSelectors).not.toContain('newChatButton');
    expect(health.ok).toBe(true);
  });

  it('never reports situational targets, which are absent in normal use', async () => {
    // Found by the live probe: an idle composer has no send button and the free
    // ChatGPT plan has no model picker, so every idle page read as "degraded".
    document.body.innerHTML = '<textarea id="composer"></textarea><a id="new-chat"></a><div id="drop"></div>';
    const health = await new ChatGptAdapter({
      ...selectors,
      sendButton: ['#send'],
      artifactCell: ['#artifact'],
    }).healthCheck();
    expect(health.ok).toBe(true);
  });

  it('does not expect messages on a new, empty chat', async () => {
    document.body.innerHTML = '<textarea id="composer"></textarea><a id="new-chat"></a><div id="drop"></div>';
    expect((await adapter().healthCheck()).brokenSelectors).not.toContain('messageContainer');
  });

  it('does expect messages on a conversation page', async () => {
    // The ChatGPT <article> → <section> drift looked exactly like this.
    history.pushState({}, '', '/c/abc123');
    document.body.innerHTML = '<textarea id="composer"></textarea><a id="new-chat"></a><div id="drop"></div>';
    expect((await adapter().healthCheck()).brokenSelectors).toContain('messageContainer');
  });

  it('reports healthy when every target resolves', async () => {
    document.body.innerHTML = `
      <textarea id="composer"></textarea><a id="new-chat"></a><button id="model"></button>
      <div id="drop"></div><article></article>`;
    const health = await adapter().healthCheck();
    expect(health.ok).toBe(true);
    expect(health.brokenSelectors).toEqual([]);
  });
});

describe('message observation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<main></main>';
  });

  it('debounces a burst of DOM mutations into one callback', async () => {
    const onChange = vi.fn();
    adapter().observeMessages(onChange);

    const main = document.querySelector('main')!;
    for (let i = 0; i < 5; i += 1) main.appendChild(document.createElement('p'));
    await vi.advanceTimersByTimeAsync(350);

    expect(onChange).toHaveBeenCalledOnce();
  });

  it('stops calling back after unsubscribe', async () => {
    const onChange = vi.fn();
    const stop = adapter().observeMessages(onChange);
    stop();

    document.querySelector('main')!.appendChild(document.createElement('p'));
    await vi.advanceTimersByTimeAsync(350);

    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('health check — partial matches', () => {
  // Regression for the live Claude bug: a selector matching only user turns
  // passed the resolve check while every assistant reply was being dropped.
  const turn = (role: string) =>
    `<article><div data-message-author-role="${role}"><p>${role}</p></div></article>`;

  it('flags a conversation with several user turns and no assistant turns', async () => {
    document.body.innerHTML = turn('user') + turn('user');
    const health = await adapter().healthCheck();
    expect(health.ok).toBe(false);
    expect(health.brokenSelectors).toContain('messageContainer (no assistant turns)');
  });

  it('does not flag a single unanswered turn — that is normal mid-generation', async () => {
    document.body.innerHTML = turn('user');
    const health = await adapter().healthCheck();
    expect(health.brokenSelectors.some((s) => s.startsWith('messageContainer ('))).toBe(false);
  });

  it('accepts a normal alternating conversation', async () => {
    document.body.innerHTML = turn('user') + turn('assistant') + turn('user') + turn('assistant');
    const health = await adapter().healthCheck();
    expect(health.brokenSelectors.some((s) => s.startsWith('messageContainer ('))).toBe(false);
  });
});

describe('conversation id', () => {
  /**
   * A chat with no id in its URL — a new chat, or a local UI served from "/" —
   * used to get a fresh UUID on every read. Two reads then disagreed about
   * which conversation it was, and with archiving on, every observed change
   * was stored as a brand-new record.
   */
  it('stays the same across reads when the URL has no id', async () => {
    history.pushState({}, '', '/');
    const a = adapter();
    const first = await a.readConversation();
    const second = await a.readConversation();
    expect(second.id).toBe(first.id);
  });

  it('follows the URL once the platform has assigned one', async () => {
    history.pushState({}, '', '/c/abc123');
    expect((await adapter().readConversation()).id).toBe('chatgpt-abc123');
  });

  it('keeps two pages apart', async () => {
    history.pushState({}, '', '/');
    const one = await adapter().readConversation();
    const two = await adapter().readConversation();
    expect(two.id).not.toBe(one.id);
  });
});

/**
 * A synthetic drop is dispatched, not acknowledged. If the site ignores it,
 * nothing says so — and the transfer would leave a note referring to a file
 * that is not there. Platforms show an uploaded file by name, so the name
 * appearing outside the composer is the one signal available without knowing
 * the site.
 */
describe('attachment arrival', () => {
  it('sees the file once the platform shows its name', () => {
    document.body.innerHTML =
      '<textarea id="composer"></textarea><div class="chip">chatgpt-conversation.md</div>';
    expect(adapter().attachmentVisible('chatgpt-conversation.md')).toBe(true);
  });

  it('does not count the composer’s own mention of the file', () => {
    // The continuation note says which file is attached. Finding the name
    // there would confirm every upload, including the ones that never landed.
    document.body.innerHTML =
      '<textarea id="composer">Its transcript is attached as chatgpt-conversation.md</textarea>';
    expect(adapter().attachmentVisible('chatgpt-conversation.md')).toBe(false);
  });

  it('reports nothing on a page where the drop was ignored', () => {
    document.body.innerHTML = '<textarea id="composer"></textarea><main>No files here</main>';
    expect(adapter().attachmentVisible('chatgpt-conversation.md')).toBe(false);
  });

  it('ignores a different file that happens to be on the page', () => {
    document.body.innerHTML =
      '<textarea id="composer"></textarea><div class="chip">holiday-photos.zip</div>';
    expect(adapter().attachmentVisible('chatgpt-conversation.md')).toBe(false);
  });
});
