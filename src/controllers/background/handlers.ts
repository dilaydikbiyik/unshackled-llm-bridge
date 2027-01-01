import type * as RepoModule from '@data/store/repo';
import type { summarizeTranscript } from '@data/summarize/client';
import { MAX_ATTACHMENT_BYTES } from '@domain/attachments';
import { serializeConversation } from '@domain/conversation/serializer';
import { conversationToMarkdown, exportFilename } from '@domain/export';
import { distilMemory } from '@domain/memory/distil';
import { platformIds, platformInfo, platformLabel, type PlatformId } from '@domain/platforms';
import { trimToBudget } from '@domain/wrap/limits';
import { wrapForTarget } from '@domain/wrap/templates';
import { base64ToBytes, bytesToBase64 } from '@shared/base64';
import { readComparisons, writeComparisons } from '@shared/comparisons';
import type { AdapterHealth } from '@shared/health';
import type {
  CapturedAttachmentMeta,
  ComparisonState,
  HandlerMap,
  LocalTargetSummary,
  PendingInjection,
  VaultCapsuleSummary,
  VaultSessionSummary,
} from '@shared/messages';
import type { Settings } from '@shared/settings';
import type { KeyValueStore } from '@shared/storage';

export type RepoPort = Pick<
  typeof RepoModule,
  | 'saveAttachment'
  | 'listAttachments'
  | 'rekeyAttachments'
  | 'getAttachment'
  | 'saveConversation'
  | 'getConversation'
  | 'searchConversations'
  | 'listConversations'
  | 'importConversations'
  | 'readArchivePage'
  | 'deleteConversation'
  | 'recordFork'
  | 'listForksFrom'
>;

/**
 * Everything the service worker touches in the outside world. The handlers
 * receive it instead of calling chrome.* themselves, which is what makes the
 * hub unit-testable: index.ts wires the real browser, tests wire fakes.
 */
export interface BackgroundDeps {
  /** Cleared when the browser closes: pending transfers and adapter health. */
  session: KeyValueStore;
  /** Persistent: the comparison log. */
  local: KeyValueStore;
  openTab: (url: string, options: { active: boolean }) => Promise<void>;
  repo: RepoPort;
  summarize: typeof summarizeTranscript;
  getSettings: () => Promise<Settings>;
  sleep: (ms: number) => Promise<void>;
  /** Optional port to the local Chrome Native Messaging host (`com.unshackled.llm_bridge`). */
  sendNative?: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  now?: () => Date;
  newId?: () => string;
}

export const pendingKey = (platform: PlatformId): string => `pending-injection:${platform}`;
export const healthKey = (platform: PlatformId): string => `health:${platform}`;

/** Gap between comparison tab opens: N identical prompts at once is what rate limiters look for. */
/**
 * How long a parked package waits to be collected. Long enough for a slow tab
 * and a slow login; short enough that it cannot surprise the user later.
 */
export const PENDING_TTL_MS = 10 * 60 * 1000;

export const COMPARE_STAGGER_MS = 800;

/**
 * An address the extension is willing to reopen: http or https, and on a host
 * the target site actually claims. Anything else — another scheme, another
 * site — is discarded in favour of that platform's new-chat page, so a bad
 * value loses the return trip rather than opening something unexpected.
 */
export function safeReturnUrl(candidate: string | undefined, target: PlatformId): string | null {
  if (!candidate) return null;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const hosts = platformInfo(target).hosts;
  const allowed = hosts.some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
  );
  return allowed ? url.href : null;
}

export function createHandlers(deps: BackgroundDeps): HandlerMap {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());

  return {
    'adapter/health-report': async ({ health }) => {
      await deps.session.set(healthKey(health.platform), health);
      return { ok: true };
    },

    'health/list-request': async () => {
      const all = await Promise.all(
        platformIds().map((platform: PlatformId) => deps.session.get<AdapterHealth>(healthKey(platform))),
      );
      return all.filter((health): health is AdapterHealth => health !== undefined);
    },

    'inject/initiate': async ({ request }) => {
      // Hand-off across tabs: park the package, open the target, and let the
      // target's content script claim it once its composer is ready.
      // The lineage travels with the package: the target needs it to offer the
      // trip back, and only the forking side knows it.
      await deps.session.set(pendingKey(request.targetPlatform), {
        ...request.injection,
        parkedAt: now().toISOString(),
        ...(request.lineage ? { lineage: request.lineage } : {}),
      });
      if (request.lineage) await deps.repo.recordFork(request.lineage, request.targetPlatform);
      // A return trip reopens the origin conversation; a fork starts a new one.
      // The address is checked rather than trusted: it reaches the worker from
      // a content script, and "open whatever you are handed" is how an
      // extension becomes a way to open anything.
      const fallback = platformInfo(request.targetPlatform).newChatUrl;
      await deps.openTab(safeReturnUrl(request.openUrl, request.targetPlatform) ?? fallback, {
        active: true,
      });
      return { ok: true };
    },

    'inject/pending-check': async ({ platform }) => {
      const key = pendingKey(platform);
      const pending = await deps.session.get<PendingInjection>(key);
      if (!pending) return null;
      // Claimed exactly once: a second tab on the same platform must not re-inject it.
      await deps.session.remove(key);

      // A package nobody collected is stale, not pending. Handing it to a tab
      // opened long afterwards would drop a prompt into unrelated work.
      if (pending.parkedAt && now().getTime() - Date.parse(pending.parkedAt) > PENDING_TTL_MS) {
        return null;
      }
      return pending;
    },

    'attachment/capture': async ({ meta, dataBase64 }) => {
      const bytes = base64ToBytes(dataBase64);
      if (bytes.length > MAX_ATTACHMENT_BYTES) return { ok: false, error: 'too-large' };
      return deps.repo.saveAttachment(meta, bytes);
    },

    // Only the user's own files. A transcript this extension generated for an
    // earlier fork lives in the same store, and offering it back would make
    // each fork carry every previous fork's transcript with it.
    'attachment/list': async ({ conversationKey }) =>
      (await deps.repo.listAttachments(conversationKey)).filter((meta) => !isGenerated(meta)),

    'attachment/rekey': async ({ from, to }) => ({
      moved: await deps.repo.rekeyAttachments(from, to),
    }),

    'attachment/get': async ({ id }) => {
      const stored = await deps.repo.getAttachment(id);
      if (!stored) return null;
      const bytes = new Uint8Array(await stored.blob.arrayBuffer());
      return { meta: stored.meta, dataBase64: bytesToBase64(bytes) };
    },

    'archive/save': async ({ conversation }) => {
      // Archiving is opt-in, and the check lives here so no caller can bypass it.
      if (!(await deps.getSettings()).archiveEnabled) return { ok: false };
      await deps.repo.saveConversation(conversation);
      return { ok: true };
    },

    'archive/search': ({ query, platform }) => deps.repo.searchConversations(query, platform),

    'archive/page': ({ after }) => deps.repo.readArchivePage(after),

    'archive/import': async ({ entries }) => {
      // The same opt-in as visiting: nothing enters an archive that is off.
      if (!(await deps.getSettings()).archiveEnabled) throw new Error('archive-off');
      return deps.repo.importConversations(entries);
    },

    'archive/delete': async ({ id }) => {
      await deps.repo.deleteConversation(id);
      return { ok: true };
    },

    'archive/continue': async ({ id, target }) => {
      const conversation = await deps.repo.getConversation(id);
      if (!conversation) return { ok: false };
      const { sourcePlatform, model } = conversation;
      // A file holds the whole history; a message box has a limit.
      const { messages, trimmedCount, truncatedCount } = platformInfo(target).acceptsFileUpload
        ? { messages: conversation.messages, trimmedCount: 0, truncatedCount: 0 }
        : trimToBudget(conversation.messages);
      const text = wrapForTarget(
        { sourcePlatform, messages, trimmedCount, truncatedCount, ...(model ? { model } : {}) },
        target,
      );
      await deps.repo.recordFork(
        {
          sourceConversationId: id,
          sourcePlatform,
          cutIndex: conversation.messages.length - 1,
        },
        target,
      );
      const title = conversation.title ?? 'archived conversation';
      await parkWebHandoff(deps, now, target, text, platformLabel(sourcePlatform), title);
      return { ok: true };
    },

    // Distilled in the worker, where the archive lives. Nothing leaves the
    // browser: the profile is counted from the user's own conversations.
    'memory/distil': async () => distilMemory(await deps.repo.listConversations()),

    'archive/export': async ({ id, format }) => {
      const conversation = await deps.repo.getConversation(id);
      if (!conversation) return null;
      const content =
        format === 'markdown'
          ? conversationToMarkdown(conversation, await deps.repo.listForksFrom(conversation.id))
          : JSON.stringify(JSON.parse(serializeConversation(conversation)), null, 2);
      return { filename: exportFilename(conversation, format), content };
    },

    'compare/start': async ({ text, targets }) => {
      const comparison: ComparisonState = {
        id: newId(),
        text,
        targets,
        createdAt: now().toISOString(),
        responses: {},
      };
      await writeComparisons(deps.local, [comparison, ...(await readComparisons(deps.local))]);
      for (const [index, target] of targets.entries()) {
        if (index > 0) await deps.sleep(COMPARE_STAGGER_MS);
        await deps.session.set(pendingKey(target), {
          text,
          attachmentIds: [],
          comparisonId: comparison.id,
        } satisfies PendingInjection);
        await deps.openTab(platformInfo(target).newChatUrl, { active: false });
      }
      return { comparisonId: comparison.id };
    },

    'compare/report': async ({ comparisonId, platform, content }) => {
      const comparisons = await readComparisons(deps.local);
      const comparison = comparisons.find((c) => c.id === comparisonId);
      if (!comparison) return { ok: false };
      comparison.responses[platform] = { content, updatedAt: now().toISOString() };
      await writeComparisons(deps.local, comparisons);
      return { ok: true };
    },

    'summarize/run': async ({ transcript, language }) => {
      const settings = await deps.getSettings();
      if (!settings.anthropicApiKey) return { ok: false, error: 'no-api-key' };
      try {
        const summary = await deps.summarize({
          apiKey: settings.anthropicApiKey,
          model: settings.summaryModel,
          transcript,
          language,
        });
        return { ok: true, summary };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    'bridge/send-capsule': async ({ source, target, title, model, personaText, text, launch, messages }) => {
      if (!deps.sendNative) return { ok: false, error: 'native-host-unavailable' };
      try {
        const res = await deps.sendNative({
          type: launch ? 'capsule/launch' : 'capsule/save',
          source,
          ...(target ? { target } : {}),
          ...(title ? { title } : {}),
          ...(model ? { model } : {}),
          ...(personaText ? { personaText } : {}),
          ...(text ? { text } : {}),
          messages,
        });
        if (res['ok'] === true && typeof res['capsuleId'] === 'string') {
          return {
            ok: true,
            capsuleId: res['capsuleId'],
            ...(typeof res['title'] === 'string' ? { title: res['title'] } : {}),
            ...(typeof res['launched'] === 'boolean' ? { launched: res['launched'] } : {}),
            ...(typeof res['copied'] === 'boolean' ? { copied: res['copied'] } : {}),
            ...(typeof res['appName'] === 'string' ? { appName: res['appName'] } : {}),
          };
        }
        return {
          ok: false,
          error: typeof res['error'] === 'string' ? res['error'] : 'native-host-rejected',
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    'bridge/list-capsules': async ({ limit }) => {
      if (!deps.sendNative) return { ok: false, error: 'native-host-unavailable' };
      try {
        const res = await deps.sendNative({ type: 'capsule/list', ...(limit ? { limit } : {}) });
        if (res['ok'] === true && Array.isArray(res['capsules'])) {
          return { ok: true, capsules: res['capsules'] as VaultCapsuleSummary[] };
        }
        return {
          ok: false,
          error: typeof res['error'] === 'string' ? res['error'] : 'native-host-rejected',
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    'bridge/list-sessions': async ({ limit }) => {
      if (!deps.sendNative) return { ok: false, error: 'native-host-unavailable' };
      try {
        const res = await deps.sendNative({ type: 'session/list', ...(limit ? { limit } : {}) });
        if (res['ok'] === true && Array.isArray(res['sessions'])) {
          return { ok: true, sessions: res['sessions'] as VaultSessionSummary[] };
        }
        return {
          ok: false,
          error: typeof res['error'] === 'string' ? res['error'] : 'native-host-rejected',
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    'bridge/list-targets': async () => {
      if (!deps.sendNative) return { ok: false, error: 'native-host-unavailable' };
      try {
        const res = await deps.sendNative({ type: 'targets/list' });
        if (res['ok'] === true && Array.isArray(res['targets'])) {
          return { ok: true, targets: res['targets'] as LocalTargetSummary[] };
        }
        return {
          ok: false,
          error: typeof res['error'] === 'string' ? res['error'] : 'native-host-rejected',
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    'bridge/transfer': async ({ sourceKind, sourceAgent, sessionId, capsuleId, targetKind, target }) => {
      if (!deps.sendNative) return { ok: false, error: 'native-host-unavailable' };
      try {
        const payload =
          sourceKind === 'session'
            ? {
                type: 'session/transfer',
                ...(sourceAgent ? { sourceAgent } : {}),
                ...(sessionId ? { sessionId } : {}),
                target,
              }
            : targetKind === 'local'
              ? {
                  type: 'capsule/launch',
                  ...(capsuleId ? { capsuleId } : {}),
                  target,
                }
              : {
                  type: capsuleId ? 'capsule/get' : 'capsule/latest',
                  ...(capsuleId ? { capsuleId } : {}),
                  target,
                };
        const res = await deps.sendNative(payload);
        if (res['ok'] !== true) {
          return {
            ok: false,
            error: typeof res['error'] === 'string' ? res['error'] : 'transfer-failed',
          };
        }

        if (targetKind === 'web') {
          if (typeof res['text'] !== 'string') return { ok: false, error: 'missing-handoff-text' };
          await parkWebHandoff(
            deps,
            now,
            target as PlatformId,
            res['text'],
            typeof res['source'] === 'string' ? res['source'] : sourceAgent ?? 'local-agent',
            typeof res['title'] === 'string' ? res['title'] : 'Session handoff',
          );
          return {
            ok: true,
            ...(typeof res['capsuleId'] === 'string' ? { capsuleId: res['capsuleId'] } : {}),
          };
        }

        return {
          ok: true,
          ...(typeof res['capsuleId'] === 'string' ? { capsuleId: res['capsuleId'] } : {}),
          ...(typeof res['launched'] === 'boolean' ? { launched: res['launched'] } : {}),
          ...(typeof res['copied'] === 'boolean' ? { copied: res['copied'] } : {}),
          ...(typeof res['appName'] === 'string' ? { appName: res['appName'] } : {}),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

async function parkWebHandoff(
  deps: BackgroundDeps,
  now: () => Date,
  target: PlatformId,
  fullText: string,
  source: string,
  title: string,
): Promise<void> {
  const info = platformInfo(target);
  let injection: PendingInjection;
  if (info.acceptsFileUpload) {
    const fileName = `${source}-handoff.md`;
    const bytes = new TextEncoder().encode(fullText);
    const stored = await deps.repo.saveAttachment(
      {
        name: fileName,
        mime: 'text/markdown',
        size: bytes.length,
        sourcePlatform: target,
        conversationKey: `${target}:/handoff`,
        capturedAt: now().toISOString(),
        generated: true,
      },
      bytes,
    );
    injection = {
      text: `Continuing a session from ${source} (${title}). Its handoff brief is attached as ${fileName} — read it first, then pick up where it left off.`,
      attachmentIds: [stored.id],
      fallbackText: fullText,
      contextFileName: fileName,
      parkedAt: now().toISOString(),
    };
  } else {
    injection = {
      text: fullText,
      attachmentIds: [],
      parkedAt: now().toISOString(),
    };
  }
  await deps.session.set(pendingKey(target), injection);
  await deps.openTab(info.newChatUrl, { active: true });
}

/**
 * A transcript this extension wrote. Marked as such since 1.2.0; before that
 * the mark was lost on the way into storage, so a file named the way a
 * transcript is named — `chatgpt-conversation.md` from a ChatGPT fork — is
 * taken to be one as well.
 */
function isGenerated(meta: CapturedAttachmentMeta): boolean {
  return meta.generated === true || (meta.mime === 'text/markdown' && meta.name === `${meta.sourcePlatform}-conversation.md`);
}
