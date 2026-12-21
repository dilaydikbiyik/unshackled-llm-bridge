import { BaseAdapter } from '@adapters/base-adapter';
import { extractMarkdown } from '@adapters/dom-markdown';
import { assignRoles, findComposer, findTurns } from '@adapters/generic/detect';
import type { AdapterCapabilities, ReadOptions } from '@adapters/types';
import { resolveSelector, safeMatches } from '@data/config/selector-config';
import { createConversation, type BridgeConversation, type ChatMessage } from '@domain/conversation/schema';
import type { PlatformId } from '@domain/platforms';

/**
 * DeepSeek Web (chat.deepseek.com) adapter.
 *
 * Assistant turns render Markdown inside `.ds-markdown` blocks; reasoning-mode
 * (DeepSeek-R1) turns also include a collapsible thinking block (`.ds-think-content`),
 * which is listed in `turnChrome` and stripped so internal scratchpad text does
 * not bloat or poison the transferred answer.
 *
 * If DeepSeek shifts its DOM before `selectors.json` updates, `locateTurns`,
 * `composerElement`, and `readConversation` gracefully fall back to the
 * structural heuristic detector while `healthCheck` still reports drift.
 */
export class DeepSeekAdapter extends BaseAdapter {
  readonly platform: PlatformId = 'deepseek';
  protected readonly conversationPath = /\/a\/chat\/s\/([\w-]+)/;
  readonly capabilities: AdapterCapabilities = {
    readConversation: true,
    injectText: true,
    uploadFile: true,
    readModelMode: false,
    openNewChat: true,
  };

  protected override composerElement(): HTMLElement | null {
    return super.composerElement() ?? findComposer(document);
  }

  override locateTurns(): Element[] {
    const matched = super.locateTurns();
    return matched.length > 0 ? matched : findTurns(document);
  }

  override async readConversation(options: ReadOptions = {}): Promise<BridgeConversation> {
    const userSelectors = this.selectors['userMessage'] ?? [];
    const assistantSelectors = this.selectors['assistantContent'] ?? [];
    const selectorTurns = super.locateTurns();

    let messages: ChatMessage[];
    if (selectorTurns.length > 0) {
      messages = (
        await this.readTurns(options, (container) => {
          const cleaned = this.stripChrome(container);
          const assistantRoot = resolveSelector(cleaned, assistantSelectors)?.element;
          const isUser =
            !assistantRoot && userSelectors.some((selector) => safeMatches(container, selector));
          const role = isUser ? ('user' as const) : ('assistant' as const);
          const content = extractMarkdown(assistantRoot ?? cleaned);
          return { role, content, attachmentRefs: [] };
        })
      ).map((turn, index) => ({ ...turn, index }));
    } else {
      const heuristicTurns = findTurns(document);
      const roles = assignRoles(heuristicTurns);
      messages = heuristicTurns.map((el, index) => ({
        role: roles[index] ?? 'assistant',
        content: extractMarkdown(this.stripChrome(el)),
        index,
        attachmentRefs: [],
      }));
    }

    return createConversation({
      id: this.conversationId(),
      sourcePlatform: 'deepseek',
      createdAt: new Date().toISOString(),
      messages,
      attachments: [],
    });
  }

  private stripChrome(container: Element): Element {
    const chrome = this.selectors['turnChrome'] ?? [];
    if (chrome.length === 0) return container;
    const clone = container.cloneNode(true) as Element;
    for (const selector of chrome) {
      try {
        clone.querySelectorAll(selector).forEach((el) => el.remove());
      } catch {
        // Ignore malformed remote selector candidates.
      }
    }
    return clone;
  }
}
