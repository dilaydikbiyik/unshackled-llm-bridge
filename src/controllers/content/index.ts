import { createAdapter } from '@adapters/registry';
import type { PlatformAdapter } from '@adapters/types';
import { loadSelectorConfig } from '@data/config/selector-config';
import {
  conversationKey,
  mountAttachmentCapture,
  replayAttachments,
  storeGeneratedFile,
} from '@controllers/attachments';
import {
  createTransferPackageBuilder,
  exceedsTransferBudget,
  messagesInScope,
  relayPointAfter,
} from '@controllers/fork';
import { t, type Lang } from '@shared/i18n';
import { launchableAgents } from '@domain/bridge/agents';
import { detectPlatform, platformIds, platformLabel } from '@domain/platforms';
import { sendToBackground } from '@shared/messages';
import { isForkCommand } from '@shared/commands';
import { guardContext } from '@shared/lifecycle';
import { watchForAnswer } from './compare-watch';
import { bindOrigin, readOrigin, rememberOrigin } from './origin';
import { markRelayed, readRelayPoints } from './relay';
import { loadRegisteredSites } from '@shared/sites';
import { getSettings } from '@shared/settings';
import { mountForkButtons } from '@views/content/fork-button';
import { mountNativeForks } from '@views/content/native-fork';
import type { DraggedConversation } from '@views/content/drag-out';
import { openForkDialog } from '@views/content/fork-dialog';
import { copyText } from '@views/content/shadow-host';
import { showToast } from '@views/content/toast';
import { alignCutIndex } from '@domain/conversation/align';
import type { ExtractedDocument } from '@domain/documents/landmarks';
import { canExtractText, extractDocument } from '@data/documents/extract';
import {
  createTranslation,
  detectLanguage,
  summarizeOnDevice,
  summarizerAvailability,
  translationAvailability,
} from '@data/language/on-device';
import { base64ToBytes } from '@shared/base64';
import type { BridgeConversation } from '@domain/conversation/schema';

/**
 * Content-script entry: detect the platform, wire adapter ⟷ background, mount
 * the in-page UI, and claim any package targeted at this platform.
 */
/** Everything this script added to the page, undone when it is orphaned. */
const teardowns: (() => void)[] = [];
let orphaned = false;

/**
 * Reloading the extension leaves this script running in every open tab, bound
 * to a runtime that no longer exists. Rather than throwing on every listener
 * that fires afterwards, it removes its own UI and stops; reloading the tab
 * brings back a live script.
 */
function abandonPage(): void {
  if (orphaned) return;
  orphaned = true;
  for (const teardown of teardowns.splice(0)) {
    try {
      teardown();
    } catch {
      // Nothing left to report to: the runtime is gone.
    }
  }
}

async function main(): Promise<void> {
  // A site the user added is only detectable once it is in the registry.
  await loadRegisteredSites();
  // The full host: a local model is identified by its port.
  const platform = detectPlatform(location.host);
  if (!platform) return;

  const config = await loadSelectorConfig();
  const adapter = createAdapter(platform, config);
  if (!adapter) return;

  await guardContext(async () => {
    // The page's own UI goes up first, and without waiting on the service
    // worker. Health was reported before anything mounted, so when that first
    // message failed — a cold worker, most often — the whole in-page UI was
    // never mounted and the extension looked absent on the page.
    teardowns.push(mountAttachmentCapture(adapter));
    teardowns.push(mountFork(adapter, (await getSettings()).language));
    teardowns.push(listenForShortcut(adapter));
    void watchConversation(adapter);

    // Both talk to the worker, and neither is a reason to lose the UI.
    await reportHealth(adapter).catch(() => undefined);
    await claimPendingInjection(adapter);
  }, abandonPage);
}

async function reportHealth(adapter: PlatformAdapter): Promise<void> {
  const health = await adapter.healthCheck();
  await sendToBackground({ type: 'adapter/health-report', health });
}

function mountFork(
  adapter: PlatformAdapter,
  lang: Lang,
): () => void {
  const onFork = (messageIndex: number) => void openDialogFor(adapter, messageIndex);
  const prepareDrag = () => prepareConversationDrag(adapter);
  // Both affordances ask for the turns on every pointer move and every page
  // change; one query per 100ms answers them all.
  const turns = recent(() => adapter.locateTurns(), 100);
  // In the site's own action bar where it has one; floating everywhere else.
  const native = mountNativeForks({
    locateMessages: turns,
    locateActionBar: (turn) => adapter.locateActionBar(turn),
    onFork,
    prepareDrag,
    label: 'Fork',
    hint: t(lang, 'forkHint'),
  });
  const floating = mountForkButtons({
    hint: t(lang, 'forkHint'),
    // Asked of the adapter: on a site the user added there are no configured
    // selectors, and only the generic adapter knows where its turns are.
    locateMessages: turns,
    onFork,
    prepareDrag,
    hasNative: native.has,
  });
  return () => {
    floating();
    native.unmount();
  };
}

/**
 * The keyboard shortcut, which forks the conversation as a whole — there is no
 * pointer resting on a message to take a cut point from.
 */
function listenForShortcut(adapter: PlatformAdapter): () => void {
  const listener = (message: unknown, sender: chrome.runtime.MessageSender): undefined => {
    if (!isForkCommand(message, sender.id ?? '', chrome.runtime.id)) return undefined;
    void openDialogFor(adapter, 'last');
    return undefined;
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

/**
 * The conversation, ready to be dragged out of the page and let go anywhere —
 * another tab, another window, another browser, a desktop app. The drop target
 * needs to know nothing about this extension; it receives a file.
 *
 * Always the whole conversation: a drag has no dialog to choose a scope in,
 * and moving the chat is what the gesture means.
 */
async function prepareConversationDrag(
  adapter: PlatformAdapter,
): Promise<DraggedConversation | null> {
  const [conversation, settings] = await Promise.all([adapter.readConversation(), getSettings()]);
  if (conversation.messages.length === 0) return null;

  const cutIndex = conversation.messages.length - 1;
  const build = createTransferPackageBuilder({
    conversation,
    cutIndex,
    language: settings.language,
  });
  const asFile = await build({
    target: adapter.platform,
    mode: 'full',
    scope: 'whole',
    delivery: 'attachment',
  });
  const asText = await build({
    target: adapter.platform,
    mode: 'full',
    scope: 'whole',
    delivery: 'inline',
  });
  if (!asFile.contextFile) return null;

  return {
    fileName: asFile.contextFile.name,
    fileText: asFile.contextFile.text,
    plainText: asText.text,
  };
}

/**
 * The conversation for a fork — all of it, even where the page keeps only the
 * turns near the screen — and the pointed-at message's place in it.
 */
async function readForFork(
  adapter: PlatformAdapter,
  pointed: number | 'last',
  language: Lang,
): Promise<{ conversation: BridgeConversation; messageIndex: number }> {
  const visible = await adapter.readConversation();
  const conversation = await adapter.readConversation({
    complete: true,
    onCollecting: () => showToast(t(language, 'readingWhole')),
  });
  const last = conversation.messages.at(-1)?.index ?? 0;
  const messageIndex =
    pointed === 'last' ? last : alignCutIndex(visible.messages, conversation.messages, pointed);
  return { conversation, messageIndex };
}

async function openDialogFor(adapter: PlatformAdapter, pointed: number | 'last'): Promise<void> {
  const language = (await getSettings()).language;
  const { conversation, messageIndex } = await readForFork(adapter, pointed, language);
  const documents = documentLoader();
  // Asked alongside the rest, so a slow answer from the browser's language
  // models never holds the dialog back on its own.
  const [compact, onDeviceSummaryAvail, settings, attachments, origin, relayPoints, detectedTargetsRes] =
    await Promise.all([
      compactOffer(conversation, language),
      summarizerAvailability(language),
      getSettings(),
      sendToBackground({
        type: 'attachment/list',
        conversationKey: conversationKey(adapter.platform),
      }),
      readOrigin(conversationKey(adapter.platform)),
      readRelayPoints(conversationKey(adapter.platform), platformIds()),
      sendToBackground({ type: 'bridge/list-targets' }).catch(() => null),
    ]);
  const rawLocalTargets =
    detectedTargetsRes && detectedTargetsRes.ok
      ? detectedTargetsRes.targets
      : launchableAgents().map((a) => ({
          id: a.id,
          label: a.label,
          kind: a.kind ?? 'universal',
          format: a.format,
          installed: false,
        }));
  const localTargets = rawLocalTargets.map((item) => ({
    id: item.id,
    label: item.id === 'clipboard' ? t(settings.language, 'forkLocalUniversal') : item.label,
    formatTarget: (item.format === 'xml' ? 'claude' : 'chatgpt') as 'claude' | 'chatgpt',
  }));
  const useOnDeviceSummary =
    settings.anthropicApiKey.length === 0 && onDeviceSummaryAvail !== 'unavailable';

  openForkDialog({
    conversation,
    settings,
    attachments,
    textDocumentIds: new Set(
      attachments.filter((a) => canExtractText(a.name, a.mime)).map((a) => a.id),
    ),
    buildPackage: createTransferPackageBuilder({
      conversation,
      cutIndex: messageIndex,
      language: settings.language,
      relayedThrough: (target) => relayPoints.get(target),
      loadDocuments: documents.load,
      ...(compact ? { compact: compact.context } : {}),
      ...(useOnDeviceSummary
        ? {
            summarize: async (transcript, lang) => {
              const summary = await summarizeOnDevice(transcript, { outputLanguage: lang });
              return summary
                ? { ok: true as const, summary }
                : { ok: false as const, error: 'on-device-summarizer-failed' };
            },
          }
        : {}),
    }),
    ...(compact ? { compact: { languageLabel: compact.label } } : {}),
    ...(useOnDeviceSummary ? { onDeviceSummary: true } : {}),
    addDocuments: documents.add,
    // The warning is sized for the default scope, the whole conversation.
    showLengthWarning: exceedsTransferBudget(conversation, messageIndex, 'whole'),
    ...(origin
      ? {
          origin: {
            platform: origin.platform,
            label: platformLabel(origin.platform),
            url: origin.url,
          },
        }
      : {}),
    // Per target: the same conversation may be new to one assistant and
    // half-known to another.
    scopeCounts: (target) => {
      const relayed = relayPoints.get(target);
      return {
        whole: conversation.messages.length,
        upToMessage: messagesInScope(conversation, messageIndex, 'upToMessage').length,
        sinceLast:
          relayed === undefined
            ? 0
            : messagesInScope(conversation, messageIndex, 'sinceLast', relayed).length,
      };
    },
    onTransfer: async ({ target, text, scope, selected, contextFile, returnUrl, attachmentIds }) => {
      // The context travels as a file: store it, then reference it like any
      // other attachment so the target replays it through the same path.
      const contextId = contextFile
        ? await storeGeneratedFile(adapter.platform, contextFile.name, contextFile.text)
        : null;
      // The pair is now in step up to here, so the next leg carries only what
      // comes after it.
      const relayedTo = relayPointAfter(conversation, messageIndex, scope);
      if (relayedTo !== undefined) {
        await markRelayed(conversationKey(adapter.platform), target, relayedTo);
      }

      await sendToBackground({
        type: 'inject/initiate',
        request: {
          targetPlatform: target,
          ...(returnUrl ? { openUrl: returnUrl } : {}),
          injection: {
            text,
            attachmentIds: contextId ? [contextId, ...attachmentIds] : attachmentIds,
            // Nothing is lost if the upload fails on the far side.
            ...(contextFile
              ? { fallbackText: contextFile.text, contextFileName: contextFile.name }
              : {}),
          },
          lineage: {
            sourceConversationId: conversation.id,
            sourcePlatform: conversation.sourcePlatform,
            sourceUrl: location.href,
            // A whole-conversation fork branches from the end, not from the
            // message the dialog happened to be opened from.
            cutIndex:
              scope === 'whole'
                ? conversation.messages.length - 1
                : scope === 'selected'
                  ? (selected?.at(-1) ?? messageIndex)
                  : messageIndex,
          },
        },
      });
    },
    localTargets,
    onLaunchLocalTarget: async ({ agentId, label, text, scope, selected, personaText }) => {
      const slice = messagesInScope(conversation, messageIndex, scope, undefined, selected);
      const res = await sendToBackground({
        type: 'bridge/send-capsule',
        source: conversation.sourcePlatform,
        target: agentId,
        launch: true,
        text,
        ...(conversation.model ? { model: conversation.model } : {}),
        ...(personaText ? { personaText } : {}),
        messages: slice
          .filter((m): m is typeof m & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({ role: m.role, content: m.content })),
      });
      if (res.ok && res.launched) {
        showToast(t(settings.language, 'forkLocalLaunched').replace('{app}', res.appName ?? label));
        return;
      }
      await copyText(text);
      showToast(t(settings.language, 'forkLocalCopied').replace('{app}', label));
    },
  });
}

async function claimPendingInjection(adapter: PlatformAdapter): Promise<void> {
  const pending = await sendToBackground({
    type: 'inject/pending-check',
    platform: adapter.platform,
  });
  if (!pending) return;

  const settings = await getSettings();
  // Remembered before injection: this is what makes the trip back possible.
  rememberOrigin(pending.lineage);
  try {
    await waitUntilReady(adapter);
    // Injection fills the composer only; sending stays a user action.
    await adapter.injectText(pending.text);
    if (pending.attachmentIds.length) {
      const replayed = await replayAttachments(adapter, pending.attachmentIds);
      // A continuation note with no conversation attached is worse than a
      // plain paste. A synthetic drop is dispatched rather than acknowledged,
      // so a count of attempts proves nothing — the page is asked whether the
      // file actually arrived.
      const landed =
        replayed > 0 && pending.contextFileName
          ? await waitForAttachment(adapter, pending.contextFileName)
          : replayed > 0;

      if (!landed && pending.fallbackText) {
        await adapter.injectText(pending.fallbackText);
        showToast(t(settings.language, 'contextFileFailed'));
      }
    }
  } catch {
    // The package is never lost: offer it on the clipboard instead.
    showToast(t(settings.language, 'injectFailed'), {
      label: t(settings.language, 'copyAction'),
      text: pending.fallbackText ?? pending.text,
    });
  }

  if (pending.comparisonId) void reportComparisonAnswer(adapter, pending.comparisonId);
}

/**
 * Parallel comparison: once the user sends the injected prompt, capture the
 * assistant's reply and hand it to the side panel's side-by-side view.
 *
 * The watching itself lives in compare-watch.ts, where it is tested: it has to
 * cope with a streaming answer, with having no way to ask the page whether
 * generation finished, and with the user carrying on in the tab afterwards.
 */
function reportComparisonAnswer(adapter: PlatformAdapter, comparisonId: string): void {
  const stop = watchForAnswer(adapter, (content) =>
    guardContext(
      () =>
        sendToBackground({
          type: 'compare/report',
          comparisonId,
          platform: adapter.platform,
          content,
        }).then(() => undefined),
      abandonPage,
    ).then(() => undefined),
  );
  teardowns.push(stop);
}

/** Opt-in passive archiving of whatever conversation the user is looking at. */
/**
 * One observer over the conversation, doing two jobs that used to be one.
 *
 * Binding the origin lived inside the archive watcher, behind the archiving
 * setting — which is off by default. A conversation created by a fork
 * therefore forgot where it came from as soon as the page reloaded, for almost
 * everyone, and the trip back quietly stopped being offered. Binding happens
 * whatever the setting; archiving is the part that is opt-in.
 */
async function watchConversation(adapter: PlatformAdapter): Promise<void> {
  let lastSignature = '';
  /** The key this page started under, before the platform gave the chat a URL. */
  let keyAtStart = conversationKey(adapter.platform);
  let healthResent = false;

  const capture = (): void => {
    if (orphaned) return;
    void guardContext(async () => {
      const conversation = await adapter.readConversation();
      if (conversation.messages.length === 0) return;

      // Health is first measured at document_idle, which on these single-page
      // apps is before the conversation exists — so it described an empty
      // shell and was never corrected. The side panel then showed targets as
      // broken that were fine, and missed ones that were not. Once there is a
      // conversation on the page, the answer is worth something: say it again.
      if (!healthResent) {
        healthResent = true;
        await reportHealth(adapter).catch(() => undefined);
      }

      // The platform assigns a conversation id at some point after the first
      // message; this is where a fork's origin becomes attachable to it.
      const key = conversationKey(adapter.platform);
      await bindOrigin(key);

      // And where files attached before the chat had a URL catch up with it.
      // Without this they stay under the bare path and a fork never finds
      // them — the plainest case being: new chat, attach a document, fork.
      if (key !== keyAtStart) {
        await sendToBackground({ type: 'attachment/rekey', from: keyAtStart, to: key });
        keyAtStart = key;
      }

      // Read each time rather than once at load: the setting was captured when
      // the page opened, so turning archiving on in the side panel did nothing
      // for any tab already open until the user happened to reload it.
      if (!(await getSettings()).archiveEnabled) return;
      const signature = `${conversation.id}:${conversation.messages.length}`;
      if (signature === lastSignature) return;
      lastSignature = signature;
      await sendToBackground({ type: 'archive/save', conversation });
    }, abandonPage);
  };

  // Once on arrival, then on every change. The observer alone meant a
  // conversation the user opened and did not touch was never archived: its DOM
  // stops changing the moment it has rendered, and the archive is meant to hold
  // what was visited, not only what was typed into.
  capture();

  // The longest-lived listener in the page, and so the one most likely to fire
  // after the extension has been reloaded out from under it.
  const stop = adapter.observeMessages(capture);
  teardowns.push(stop);
}

/**
 * Gives the platform a moment to show the dropped file. Uploads render
 * asynchronously, so a single check right after the drop would call every
 * transfer a failure.
 */
export const ATTACHMENT_WAIT_MS = 4000;
const ATTACHMENT_POLL_MS = 250;

async function waitForAttachment(adapter: PlatformAdapter, name: string): Promise<boolean> {
  const deadline = Date.now() + ATTACHMENT_WAIT_MS;
  while (Date.now() < deadline) {
    if (adapter.attachmentVisible(name)) return true;
    await new Promise((resolve) => setTimeout(resolve, ATTACHMENT_POLL_MS));
  }
  return false;
}

async function waitUntilReady(adapter: PlatformAdapter, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await adapter.isReady()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${adapter.platform}: not ready within ${timeoutMs}ms`);
}

void main();

/**
 * Reads uploaded documents as text from the local sandbox, each once: the
 * dialog rebuilds its package on every change, and a PDF is not re-parsed for
 * each. Nothing leaves the machine.
 */
function documentLoader(): {
  load: (ids: string[]) => Promise<ExtractedDocument[]>;
  add: (files: File[]) => Promise<{ id: string; name: string; size: number }[]>;
} {
  const cache = new Map<string, Promise<ExtractedDocument | null>>();
  let picked = 0;
  const read = async (id: string): Promise<ExtractedDocument | null> => {
    const payload = await sendToBackground({ type: 'attachment/get', id });
    if (!payload) return null;
    const bytes = base64ToBytes(payload.dataBase64).slice().buffer;
    return extractDocument(bytes, payload.meta.name, payload.meta.mime).catch(() => null);
  };
  const load = async (ids: string[]): Promise<ExtractedDocument[]> => {
    const docs = await Promise.all(
      ids.map((id) => {
        if (!cache.has(id)) cache.set(id, read(id));
        return cache.get(id)!;
      }),
    );
    return docs.filter((d): d is ExtractedDocument => d !== null);
  };
  // Picked in the dialog: read straight from the File, never stored.
  const add = async (files: File[]) => {
    const readable = files.filter((f) => canExtractText(f.name, f.type));
    return readable.map((file) => {
      picked += 1;
      const id = `picked:${String(picked)}`;
      cache.set(
        id,
        file
          .arrayBuffer()
          .then((bytes) => extractDocument(bytes, file.name, file.type))
          .catch(() => null),
      );
      return { id, name: file.name, size: file.size };
    });
  };
  return { load, add };
}

/**
 * Compact context is offered for a conversation in a language other than
 * English, when this browser can translate that language on the device. The
 * translator is created on first use: that may download a model, which
 * Chrome allows only right after the user ticks the option.
 */
async function compactOffer(
  conversation: BridgeConversation,
  uiLanguage: Lang,
): Promise<{ label: string; context: { from: string; translator: () => Promise<((text: string) => Promise<string>) | null> } } | null> {
  const sample = conversation.messages
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .join('\n');
  const from = await detectLanguage(sample);
  if (!from || from === 'en') return null;
  if ((await translationAvailability(from, 'en')) === 'unavailable') return null;
  let translator: Promise<((text: string) => Promise<string>) | null> | null = null;
  const label = (() => {
    try {
      return new Intl.DisplayNames([uiLanguage], { type: 'language' }).of(from) ?? from;
    } catch {
      return from;
    }
  })();
  return {
    label,
    context: {
      from,
      // A failed attempt is not kept: ticking the option again retries it.
      translator: async () => {
        const made = await (translator ??= createTranslation(from, 'en'));
        if (!made) translator = null;
        return made;
      },
    },
  };
}

/** The value of `read`, reused for `ms` before it is read again. */
function recent<T>(read: () => T, ms: number): () => T {
  let value: T;
  let at = Number.NEGATIVE_INFINITY;
  return () => {
    const now = performance.now();
    if (now - at > ms) {
      value = read();
      at = now;
    }
    return value;
  };
}
