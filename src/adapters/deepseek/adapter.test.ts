// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import selectorConfig from '../../../config/selectors.json';
import type { SelectorConfig } from '@data/config/selector-config';
import { DeepSeekAdapter } from './adapter';

const selectors = (selectorConfig as SelectorConfig).platforms['deepseek'] ?? {};

describe('DeepSeekAdapter', () => {
  it('reads alternating user and assistant turns and strips R1 thinking blocks', async () => {
    document.body.innerHTML = `
      <main>
        <div class="ds-message" data-um-id="u1">
          <div class="ds-message-content">Türkçe token maliyetini nasıl düşürürüm?</div>
        </div>
        <div class="ds-message" data-um-id="a1">
          <div class="ds-think-content">Internal chain of thought that should not travel.</div>
          <div class="ds-message-content">
            <div class="ds-markdown">
              <p>Önceki mesajları <strong>İngilizceye</strong> çevirmek DeepSeek’te yaklaşık %51 tasarruf sağlar.</p>
              <pre><code class="language-ts">const saved = 0.51;</code></pre>
            </div>
          </div>
        </div>
        <form>
          <textarea id="chat-input" placeholder="Message DeepSeek"></textarea>
          <div role="button" aria-disabled="false">Send</div>
        </form>
      </main>
    `;

    const adapter = new DeepSeekAdapter(selectors);
    const conversation = await adapter.readConversation();

    expect(conversation.sourcePlatform).toBe('deepseek');
    expect(conversation.messages).toHaveLength(2);
    expect(conversation.messages[0]).toMatchObject({
      role: 'user',
      content: 'Türkçe token maliyetini nasıl düşürürüm?',
    });
    expect(conversation.messages[1]?.role).toBe('assistant');
    expect(conversation.messages[1]?.content).toContain('**İngilizceye**');
    expect(conversation.messages[1]?.content).toContain('```ts\nconst saved = 0.51;\n```');
    expect(conversation.messages[1]?.content).not.toContain('Internal chain of thought');

    await adapter.injectText('Devam edelim');
    expect(document.querySelector<HTMLTextAreaElement>('#chat-input')?.value).toBe('Devam edelim');
  });

  it('self-heals via structural heuristics if DeepSeek DOM class names drift', async () => {
    document.body.innerHTML = `
      <main>
        <div id="drifted-chat">
          <div class="new-bubble-x">Short question about latency?</div>
          <div class="new-bubble-y">A much longer detailed technical answer explaining p99 tail latency and queuing theory in distributed systems.</div>
          <div class="new-bubble-x">Follow-up?</div>
          <div class="new-bubble-y">Another detailed explanation with concrete benchmarks and caching guidelines for production workloads.</div>
        </div>
        <textarea class="new-composer"></textarea>
      </main>
    `;
    document.querySelectorAll<HTMLElement>('#drifted-chat > div, textarea').forEach((el, idx) => {
      el.getBoundingClientRect = () =>
        ({ top: idx * 120, bottom: idx * 120 + 80, width: 600, height: 80, left: 20, right: 620, x: 20, y: idx * 120, toJSON: () => ({}) }) as DOMRect;
    });

    const adapter = new DeepSeekAdapter({
      composer: ['#nonexistent-composer'],
      messageContainer: ['.nonexistent-turn'],
      turnChrome: ['.ds-think-content'],
    });
    const conversation = await adapter.readConversation();
    expect(conversation.messages).toHaveLength(4);
    expect(conversation.messages[0]).toMatchObject({ role: 'user', content: 'Short question about latency?' });
    expect(conversation.messages[1]?.role).toBe('assistant');

    await adapter.injectText('Self-healed injection');
    expect(document.querySelector<HTMLTextAreaElement>('.new-composer')?.value).toBe('Self-healed injection');
  });
});
