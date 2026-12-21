import { BaseAdapter } from '@adapters/base-adapter';
import { extractMarkdown } from '@adapters/dom-markdown';
import type { AdapterCapabilities, ReadOptions } from '@adapters/types';
import { resolveSelector, safeMatches } from '@data/config/selector-config';
import { createConversation, type BridgeConversation, type ChatMessage } from '@domain/conversation/schema';
import type { PlatformId } from '@domain/platforms';

const ROLE_ATTR = 'data-message-author-role';

/**
 * Each turn carries a stable key — `fallback-turn-3:2:assistant` — that
 * survives the turn being destroyed and recreated as it scrolls. The number
 * after `turn-` is its position in the conversation, which is also how a
 * missing stretch is noticed.
 */
const TURN_KEY_ATTR = 'data-content-search-unit-key';
const TURN_KEY = /turn-(\d+):(\d+)/;

type Turn = Omit<ChatMessage, 'index'>;

/** ChatGPT (chatgpt.com) adapter. */
export class ChatGptAdapter extends BaseAdapter {
  readonly platform: PlatformId = 'chatgpt';
  protected readonly conversationPath = /\/c\/([\w-]+)/;
  readonly capabilities: AdapterCapabilities = {
    readConversation: true,
    injectText: true,
    uploadFile: true,
    readModelMode: true,
    openNewChat: true,
  };

  override async readConversation(options: ReadOptions = {}): Promise<BridgeConversation> {
    const turns = await this.readTurns(options, (turn) => this.readTurn(turn));
    const messages: ChatMessage[] =
      turns.length > 0 ? turns.map((turn, index) => ({ ...turn, index })) : this.readHeuristicTurns();
    const modelMode = await this.getModelMode();
    return createConversation({
      id: this.conversationId(),
      sourcePlatform: 'chatgpt',
      createdAt: new Date().toISOString(),
      messages,
      attachments: [],
      ...(modelMode.model ? { model: modelMode.model } : {}),
    });
  }

  /**
   * Each turn carries a stable key — `fallback-turn-3:2:assistant` — that
   * survives the turn being destroyed and recreated as it scrolls: turn 3,
   * part 2. ChatGPT virtualizes long conversations, two or so turns in the
   * DOM at a time, and a fork read straight from the DOM carried only those.
   */
  protected override turnOrder(turn: Element): [number, number] | null {
    const match = TURN_KEY.exec(turn.getAttribute(TURN_KEY_ATTR) ?? '');
    return match ? [Number(match[1]), Number(match[2])] : null;
  }

  /** One turn, read while it is in the DOM. */
  private readTurn(container: Element): Turn {
    // Which turns are the user's is selector knowledge, so it comes from
    // config (ADR 002). It used to be read from a `data-message-author-role`
    // attribute hard-coded here; when ChatGPT's October 2026 rebuild dropped
    // that attribute, every turn silently became an assistant turn — the
    // adapter could not even be repaired remotely, which is the whole point of
    // shipping selectors as configuration.
    const userSelectors = this.selectors['userMessage'] ?? [];
    const isUser =
      userSelectors.some((selector) => safeMatches(container, selector)) ||
      container.matches(`[${ROLE_ATTR}="user"]`) ||
      container.querySelector(`[${ROLE_ATTR}="user"]`) !== null;
    const role = isUser ? 'user' : 'assistant';

    const roleEl = container.matches(`[${ROLE_ATTR}]`)
      ? container
      : container.querySelector(`[${ROLE_ATTR}]`);
    // Assistant turns render their answer in a dedicated node; which node is
    // selector knowledge, so it comes from config (ADR 002). User turns and
    // unmatched markup fall back to the whole turn — never to nothing.
    const contentEl =
      (role === 'assistant'
        ? resolveSelector(container, this.selectors['assistantContent'])?.element
        : null) ??
      roleEl ??
      container;
    const canvasCards = contentEl.querySelectorAll('[data-testid*="canvas"], [class*="canvas-card"]');
    if (canvasCards.length === 0) {
      return { role, content: extractMarkdown(contentEl), attachmentRefs: [] };
    }
    const clone = contentEl.cloneNode(true) as Element;
    clone.querySelectorAll('[data-testid*="canvas"], [class*="canvas-card"]').forEach((card) => {
      const title =
        card.querySelector('h1, h2, h3, h4, [data-testid*="title"]')?.textContent?.trim() ||
        card.getAttribute('aria-label')?.trim() ||
        '';
      const marker =
        title && title.length <= 80
          ? `\n\n[canvas from ChatGPT: ${title} — not transferred]\n\n`
          : '\n\n[canvas from ChatGPT — not transferred]\n\n';
      card.replaceWith(document.createTextNode(marker));
    });
    return { role, content: extractMarkdown(clone), attachmentRefs: [] };
  }
}
