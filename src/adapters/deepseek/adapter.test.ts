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
});
