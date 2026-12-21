// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import selectorConfig from '../../../config/selectors.json';
import type { PlatformSelectors } from '@data/config/selector-config';
import { ChatGptAdapter } from './adapter';

/**
 * Fixture mirrors chatgpt.com DOM as of the selector config version. When a
 * live selector breaks, update config/selectors.json AND this fixture together.
 */
const FIXTURE = `
<main>
  <article data-testid="conversation-turn-1">
    <div data-message-author-role="user">
      <div class="whitespace-pre-wrap">Write me a fibonacci function in Python</div>
    </div>
  </article>
  <article data-testid="conversation-turn-2">
    <div data-message-author-role="assistant">
      <div class="markdown">
        <p>Sure, here is an <strong>iterative</strong> version:</p>
        <pre><div class="contain-inline-size"><div class="flex">python<button>Copy code</button></div><div><code class="language-python">def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a</code></div></div></pre>
        <p>It runs in <code>O(n)</code> time.</p>
      </div>
    </div>
  </article>
</main>
`;

const selectors = selectorConfig.platforms.chatgpt as PlatformSelectors;

describe('ChatGptAdapter.readConversation', () => {
  beforeEach(() => {
    document.body.innerHTML = FIXTURE;
  });

  it('parses roles and message order from the DOM', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.sourcePlatform).toBe('chatgpt');
    expect(conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conversation.messages.map((m) => m.index)).toEqual([0, 1]);
  });

  it('preserves code blocks as fenced markdown without copy-button chrome', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    const assistant = conversation.messages[1]?.content ?? '';
    expect(assistant).toContain('```python\ndef fib(n):');
    expect(assistant).toContain('**iterative**');
    expect(assistant).toContain('`O(n)`');
    expect(assistant).not.toContain('Copy code');
  });

  it('returns an empty message list on a fresh chat page', async () => {
    document.body.innerHTML = '<main></main>';
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages).toEqual([]);
  });
});

/**
 * Live markup, checked 2026-09-10: turns moved from <article> to <section>,
 * and the answer lives in a CSS-module node (`<hash>_DilResponseRoot`). The
 * suite above still passes against the old markup, which proves the fallback
 * candidates are reachable — each rule targets one kind of node, so a partial
 * match cannot mask a broken one.
 */
const LIVE_FIXTURE = `
<main>
  <section data-testid="conversation-turn-1">
    <div data-message-author-role="user"><div>Write an HTML report</div></div>
  </section>
  <section data-testid="conversation-turn-2">
    <div data-message-author-role="assistant">
      <div class="not-markdown">
        <div class="fv0XaG_DilRenderer fv0XaG_DilResponseRoot w-full">
          <p>Here is the <strong>report</strong>.</p>
          <p class="PSWZZq_Label">Summary</p>
        </div>
      </div>
      <button aria-label="Model değiştir">Model değiştir</button>
    </div>
  </section>
</main>
`;

describe('ChatGptAdapter.readConversation — live markup', () => {
  beforeEach(() => {
    document.body.innerHTML = LIVE_FIXTURE;
  });

  it('reads <section> turns', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('takes the answer from the response root, leaving per-turn controls out', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    const answer = conversation.messages[1]?.content ?? '';
    expect(answer).toContain('**report**');
    expect(answer).toContain('Summary');
    expect(answer).not.toContain('Model değiştir');
  });
});

describe('ChatGptAdapter.readConversation — image-only turns', () => {
  it('keeps an image-only user turn visible instead of emitting an empty message', async () => {
    // Live check 2026-09-10: a screenshot sent with no text produced a turn
    // with zero text, which would have surfaced as a blank "Me:" line.
    document.body.innerHTML = `
      <section data-testid="conversation-turn-1">
        <div data-message-author-role="user"><img src="blob:x" alt=""></div>
      </section>`;
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages[0]?.content).toBe('[image]');
  });
});

/**
 * Live markup, checked 2026-10-05: the CSS-module response root is gone. The
 * answer now sits in `<hash>_content markdown prose …`, so `assistantContent`
 * resolves through its third candidate, `.markdown`. The module's own class is
 * `_content` — too generic to target, which is why `.markdown` carries it.
 *
 * The three fixtures together prove the candidate list is a working fallback
 * chain rather than three guesses: each one resolves a different candidate.
 */
const LIVE_FIXTURE_OCT = `
<main>
  <section data-testid="conversation-turn-1">
    <div data-message-author-role="user">
      <div class="whitespace-pre-wrap">Review my CV</div>
    </div>
  </section>
  <section data-testid="conversation-turn-2">
    <div data-message-author-role="assistant">
      <div class="flex w-full flex-col gap-1 empty:hidden">
        <div class="LR5Y_W_content markdown prose dark:prose-invert wrap-break-word w-full">
          <p>Lead with <strong>impact</strong>, not duties.</p>
          <h3>Structure</h3>
          <pre><button>Kopyala</button><code class="language-text">one line</code></pre>
        </div>
      </div>
      <button aria-label="Model değiştir">Model değiştir</button>
    </div>
  </section>
</main>
`;

describe('ChatGptAdapter.readConversation — live markup, October', () => {
  beforeEach(() => {
    document.body.innerHTML = LIVE_FIXTURE_OCT;
  });

  it('reads both turns when only the .markdown candidate matches', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conversation.messages[0]?.content).toBe('Review my CV');
  });

  it('keeps the answer’s structure and fences its code, without the copy control', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    const answer = conversation.messages[1]?.content ?? '';
    expect(answer).toContain('**impact**');
    expect(answer).toContain('### Structure');
    expect(answer).toContain('```');
    expect(answer).toContain('one line');
    expect(answer).not.toContain('Kopyala');
    expect(answer).not.toContain('Model değiştir');
  });
});

/**
 * Live markup, checked 2026-10-23: ChatGPT rebuilt its conversation DOM. Turns
 * are no longer `<section data-testid="conversation-turn-N">` and carry no
 * `data-message-author-role` at all — they are `[data-content-search-unit-key]`
 * whose value ends in `:user` or `:assistant`. The extension read zero messages
 * and would have forked an empty conversation.
 *
 * Role detection had been hard-coded to the dropped attribute, so the adapter
 * could not be repaired by configuration — the one thing remote selectors
 * exist to allow. It now reads roles through `userMessage`, like the others.
 */
const LIVE_FIXTURE_OCT_23 = `
<main>
  <div data-content-search-unit-key="fallback-turn-0:0:user">
    <div data-user-message-bubble="true">
      <div class="text-size-chat whitespace-pre-wrap">nasil 0dan 3 ayda romence ogrenilir</div>
    </div>
  </div>
  <div data-content-search-unit-key="fallback-turn-0:1:assistant">
    <div class="group flex min-w-0 flex-col">
      <div dir="auto" class="DilRenderer-tB76Jj DilResponseRoot-HfQrEh Reveal-k2IWvM">
        <p>Romenceyi <strong>3 ayda</strong> konuşabilirsin.</p>
        <pre><button>Kopyala</button><code class="language-text">zi 1</code></pre>
      </div>
      <button aria-label="Kopyala">Kopyala</button>
    </div>
  </div>
</main>
`;

describe('ChatGptAdapter.readConversation — live markup, October 23', () => {
  beforeEach(() => {
    document.body.innerHTML = LIVE_FIXTURE_OCT_23;
  });

  it('reads both turns from the rebuilt markup', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages).toHaveLength(2);
    expect(conversation.messages[0]?.content).toBe('nasil 0dan 3 ayda romence ogrenilir');
  });

  it('tells the speakers apart without the old role attribute', async () => {
    // Every turn used to come back as the assistant's, which would have made
    // a transferred conversation unreadable on the other side.
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('takes the answer from the response root, not the whole turn', async () => {
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    const answer = conversation.messages[1]?.content ?? '';

    expect(answer).toContain('**3 ayda**');
    expect(answer).toContain('```');
    expect(answer).not.toContain('Kopyala');
  });
});

/**
 * A long conversation the way ChatGPT holds one: the scroller keeps only the
 * turns near the viewport in the DOM, and recreates them as it scrolls. A fork
 * read straight from the DOM carried two turns of eight.
 */
function virtualizedPage(exchanges: number) {
  const TURN = 1000;
  const VIEWPORT = 800;
  const total = exchanges * 2 * TURN;
  document.body.innerHTML = '<main><div class="thread-scroll-container"></div></main>';
  const scroller = document.querySelector<HTMLElement>('.thread-scroll-container')!;
  let scrollTop = total - VIEWPORT;

  const render = () => {
    scroller.innerHTML = '';
    for (let i = 0; i < exchanges * 2; i += 1) {
      const top = i * TURN;
      if (top + TURN < scrollTop - 200 || top > scrollTop + VIEWPORT + 200) continue;
      const turn = Math.floor(i / 2);
      const user = i % 2 === 0;
      const el = document.createElement('div');
      el.setAttribute('data-content-search-unit-key', `fallback-turn-${String(turn)}:${String(i % 2)}:${user ? 'user' : 'assistant'}`);
      el.innerHTML = user
        ? `<div data-user-message-bubble="true">question ${String(turn)}</div>`
        : `<div class="DilResponseRoot-x"><p>answer ${String(turn)}</p></div>`;
      el.getBoundingClientRect = () => ({ top: top - scrollTop, bottom: top + TURN - scrollTop }) as DOMRect;
      scroller.append(el);
    }
  };
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, total - VIEWPORT));
      render();
    },
  });
  Object.defineProperty(scroller, 'scrollHeight', { get: () => total });
  Object.defineProperty(scroller, 'clientHeight', { get: () => VIEWPORT });
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: VIEWPORT }) as DOMRect;
  render();
  return { scroller, get scrollTop() { return scrollTop; } };
}

describe('ChatGptAdapter.readConversation — a long, virtualized conversation', () => {
  it('reads only what is on the page unless the whole conversation is asked for', async () => {
    virtualizedPage(4);
    let collecting = false;
    const conversation = await new ChatGptAdapter(selectors).readConversation({
      onCollecting: () => (collecting = true),
    });
    expect(conversation.messages.length).toBeLessThan(8);
    expect(collecting).toBe(false);
  });

  it('reads every turn, in order, when the whole conversation is asked for', async () => {
    const page = virtualizedPage(4);
    const before = page.scrollTop;
    let collecting = false;
    const conversation = await new ChatGptAdapter(selectors).readConversation({
      complete: true,
      onCollecting: () => (collecting = true),
    });

    expect(collecting).toBe(true);
    expect(conversation.messages.map((m) => `${m.role}:${m.content}`)).toEqual([
      'user:question 0', 'assistant:answer 0',
      'user:question 1', 'assistant:answer 1',
      'user:question 2', 'assistant:answer 2',
      'user:question 3', 'assistant:answer 3',
    ]);
    expect(conversation.messages.map((m) => m.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // The user's place is theirs.
    expect(page.scrollTop).toBe(before);
  }, 20_000);

  it('does not scroll a conversation that is already all on the page', async () => {
    document.body.innerHTML = LIVE_FIXTURE_OCT_23;
    let collecting = false;
    const conversation = await new ChatGptAdapter(selectors).readConversation({
      complete: true,
      onCollecting: () => (collecting = true),
    });
    expect(collecting).toBe(false);
    expect(conversation.messages).toHaveLength(2);
  });
});

/**
 * ChatGPT's action bars as seen live (2026-11-20): a prompt's bar (copy,
 * share, edit) is inside its turn; a reply's bar (copy, rate, read aloud,
 * share, "⋯") is beside the reply, in the block that holds it.
 */
const ACTION_BARS = `
<main>
  <div class="stack">
    <div data-content-search-unit-key="fallback-turn-0:0:user">
      <div data-user-message-bubble="true">soru</div>
      <div class="turn-action-controls" id="bar-user"><button aria-label="Mesajı kopyala">c</button></div>
    </div>
    <div class="group flex flex-col">
      <div><div><div data-content-search-unit-key="fallback-turn-0:2:assistant">
        <div class="DilResponseRoot-x"><p>cevap</p></div>
      </div></div></div>
      <div class="turn-action-controls" id="bar-answer"><button aria-label="Kopyala">c</button><button aria-label="Diğer işlemler" aria-haspopup="menu">⋯</button></div>
    </div>
    <div class="group flex flex-col">
      <div data-content-search-unit-key="fallback-turn-1:2:assistant"><div class="DilResponseRoot-x"><p>yazılıyor</p></div></div>
    </div>
  </div>
</main>`;

describe('ChatGptAdapter.locateActionBar', () => {
  beforeEach(() => {
    document.body.innerHTML = ACTION_BARS;
  });

  it('finds a prompt’s bar inside it and a reply’s bar beside it', () => {
    const adapter = new ChatGptAdapter(selectors);
    const [user, answer] = adapter.locateTurns();
    expect(adapter.locateActionBar(user!)?.id).toBe('bar-user');
    expect(adapter.locateActionBar(answer!)?.id).toBe('bar-answer');
  });

  it('never gives a reply still being written the bar of another turn', () => {
    const adapter = new ChatGptAdapter(selectors);
    const streaming = adapter.locateTurns()[2]!;
    expect(adapter.locateActionBar(streaming)).toBeNull();
  });
});

/**
 * The block as it really is (2026-11-20, second look): prompt and reply in
 * one stack, and the reply's bar beside that stack — so the reply's nearest
 * ancestor holding its bar also holds the prompt before it.
 */
const SHARED_BLOCK = `
<main>
  <div class="group flex flex-col" id="exchange-1">
    <div class="stack">
      <div data-content-search-unit-key="fallback-turn-1:0:user">
        <div data-user-message-bubble="true">soru 1</div>
        <div class="turn-action-controls" id="bar-q1"><button aria-label="Mesajı kopyala">c</button></div>
      </div>
      <div class="block"><div data-content-search-unit-key="fallback-turn-1:2:assistant"><div class="DilResponseRoot-x"><p>cevap 1</p></div></div></div>
    </div>
    <div class="turn-action-controls" id="bar-a1"><button aria-label="Kopyala">c</button><button aria-label="Diğer işlemler">⋯</button></div>
  </div>
  <div class="group flex flex-col" id="exchange-2">
    <div class="stack">
      <div data-content-search-unit-key="fallback-turn-2:0:user">
        <div data-user-message-bubble="true">soru 2</div>
        <div class="turn-action-controls" id="bar-q2"><button aria-label="Mesajı kopyala">c</button></div>
      </div>
      <div class="block"><div data-content-search-unit-key="fallback-turn-2:2:assistant"><div class="DilResponseRoot-x"><p>yazılıyor</p></div></div></div>
    </div>
  </div>
</main>`;

describe('ChatGptAdapter.locateActionBar — prompt and reply in one block', () => {
  beforeEach(() => {
    document.body.innerHTML = SHARED_BLOCK;
  });

  it('gives each turn its own bar', () => {
    const adapter = new ChatGptAdapter(selectors);
    expect(adapter.locateTurns().map((t) => adapter.locateActionBar(t)?.id ?? null)).toEqual([
      'bar-q1',
      'bar-a1',
      'bar-q2',
      null,
    ]);
  });

  it('replaces ChatGPT Canvas cards with a clear titled marker', async () => {
    document.body.innerHTML = `
      <main>
        <div data-content-search-unit-key="fallback-turn-0:0:user">
          <div data-user-message-bubble="true">Draft a spec</div>
        </div>
        <div data-content-search-unit-key="fallback-turn-0:1:assistant">
          <div class="DilResponseRoot-x">
            <p>Opened in canvas:</p>
            <div data-testid="canvas-card"><h4>API Specification v2</h4><button>Edit</button></div>
          </div>
        </div>
      </main>`;
    const conversation = await new ChatGptAdapter(selectors).readConversation();
    expect(conversation.messages[1]?.content).toContain(
      '[canvas from ChatGPT: API Specification v2 — not transferred]',
    );
  });
});
