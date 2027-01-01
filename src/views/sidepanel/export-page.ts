import type { BridgeConversation } from '@domain/conversation/schema';
import { platformLabel } from '@domain/platforms';
import { html, type SafeHtml } from '@views/html';

const STYLES = html`<style>
  :root { color-scheme: light; }
  body { max-width: 46rem; margin: 2rem auto; padding: 0 1.25rem; background: #fff; color: #1f1e1c; font: 15px/1.6 system-ui, -apple-system, sans-serif; }
  h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 .25rem; }
  .facts { color: #6b6963; font-size: .85rem; margin: 0 0 1.5rem; }
  article { border-top: 1px solid #dddad2; padding: .9rem 0; }
  h2 { font-size: .85rem; margin: 0 0 .35rem; color: #534ab7; break-after: avoid; }
  p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre { margin: .6rem 0; padding: .7rem .85rem; background: #f5f4ef; border-radius: 8px; font: 12.5px/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  @media print { body { margin: 0; max-width: none; } }
</style>`;

/**
 * A conversation as a page that stands on its own: no script, no outside file,
 * laid out for paper as well. The browser's own print dialog turns it into a
 * PDF, with selectable text, without bundling a PDF writer.
 */
export function conversationPage(conversation: BridgeConversation, lang: string): string {
  const source = platformLabel(conversation.sourcePlatform);
  const title = conversation.title ?? 'Conversation';
  const page = html`<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${STYLES}</head>
<body>
<h1>${title}</h1>
<p class="facts">${source}${conversation.model && ` · ${conversation.model}`} · ${conversation.createdAt.slice(0, 10)}</p>
${conversation.messages.map(
  (message) => html`<article><h2>${message.role === 'user' ? 'User' : source}</h2>${blocks(message.content)}</article>
`,
)}
</body></html>`;
  return `<!doctype html>\n${page.value}`;
}

/** Fenced code is set apart; everything else keeps its own line breaks. */
function blocks(content: string): SafeHtml[] {
  return content.split(/^(```[^\n]*\n[\s\S]*?^```[ \t]*)$/m).flatMap((part, i) => {
    if (i % 2 === 1) {
      const lines = part.split('\n');
      return [html`<pre>${lines.slice(1, -1).join('\n')}</pre>`];
    }
    const prose = part.trim();
    return prose ? [html`<p>${prose}</p>`] : [];
  });
}
