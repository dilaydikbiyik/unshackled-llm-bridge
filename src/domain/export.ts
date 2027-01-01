import type { BridgeConversation } from '@domain/conversation/schema';
import { platformLabel, type PlatformId } from '@domain/platforms';

/** Renders a conversation as a self-contained Markdown document. */
/** Where a conversation was forked to — recorded at transfer time. */
export interface ForkNote {
  targetPlatform: PlatformId;
  cutIndex: number;
  createdAt: string;
}

export function conversationToMarkdown(
  conversation: BridgeConversation,
  forks: ForkNote[] = [],
): string {
  const source = platformLabel(conversation.sourcePlatform);
  const lines = [
    `# ${conversation.title ?? 'Conversation'}`,
    '',
    `- Source: ${source}${conversation.model ? ` (${conversation.model})` : ''}`,
    `- Exported from: Unshackled LLM Bridge`,
    `- Created: ${conversation.createdAt}`,
    '',
  ];
  for (const message of conversation.messages) {
    lines.push(`## ${message.role === 'user' ? 'User' : source}`, '', message.content, '');
  }
  if (forks.length > 0) {
    lines.push('## Forks', '');
    for (const fork of forks) {
      lines.push(
        `- ${fork.createdAt.slice(0, 10)} → ${platformLabel(fork.targetPlatform)}, ` +
          `continued after message ${fork.cutIndex + 1}`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * The same document with its facts as front matter, which is what Obsidian,
 * Logseq and static-site tools index. JSON strings are valid YAML strings, so
 * a title with quotes or colons cannot break the block.
 */
export function conversationToNote(
  conversation: BridgeConversation,
  updatedAt: string,
  forks: ForkNote[] = [],
): string {
  const facts = [
    ['title', conversation.title ?? 'Conversation'],
    ['source', platformLabel(conversation.sourcePlatform)],
    ...(conversation.model ? [['model', conversation.model]] : []),
    ['created', conversation.createdAt],
    ['updated', updatedAt],
  ];
  return [
    '---',
    ...facts.map(([key, value]) => `${key ?? ''}: ${JSON.stringify(value)}`),
    '---',
    '',
    conversationToMarkdown(conversation, forks),
  ].join('\n');
}

const EXTENSIONS = { markdown: 'md', json: 'json', html: 'html' } as const;

export function exportFilename(
  conversation: BridgeConversation,
  format: keyof typeof EXTENSIONS,
): string {
  const base = (conversation.title ?? conversation.id)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'conversation'}.${EXTENSIONS[format]}`;
}
