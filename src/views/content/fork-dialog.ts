import type { BridgeConversation } from '@domain/conversation/schema';
import { knownPlatforms, platformInfo, platformLabel, type PlatformId } from '@domain/platforms';
import type {
  TransferDelivery,
  TransferMode,
  TransferPackageBuilder,
  TransferScope,
} from '@domain/transfer';
import { t, type Lang } from '@shared/i18n';
import type { CapturedAttachmentMeta } from '@shared/messages';
import { activePersona, type Settings } from '@shared/settings';
import { html, setHtml, type SafeHtml } from '@views/html';
import { BASE_STYLES, copyText, createShadowHost } from './shadow-host';

export const FORK_DIALOG_HOST_ID = 'ulb-fork-dialog-host';

/** Sentinel for the "back where this came from" option in the target list. */
export const RETURN_TARGET = 'origin';

export interface ForkDialogOptions {
  conversation: BridgeConversation;
  settings: Settings;
  attachments: CapturedAttachmentMeta[];
  /**
   * The attachments that can travel as text. The controller decides — the
   * view does not know which formats can be read.
   */
  textDocumentIds?: ReadonlySet<string>;
  /**
   * Reads documents the user picks or drops into the dialog, without their
   * being uploaded to the conversation. They travel as text only.
   */
  addDocuments?: (files: File[]) => Promise<{ id: string; name: string; size: number }[]>;
  /**
   * Offered when the conversation is in a language other than English and the
   * browser can translate it on the device: the conversation's language, as
   * a name to show.
   */
  compact?: { languageLabel: string };
  /**
   * True when Chrome's on-device Summarizer API is available, unlocking
   * summary mode locally even without an Anthropic API key.
   */
  onDeviceSummary?: boolean;
  /** Injected by the controller — the view never builds packages itself. */
  buildPackage: TransferPackageBuilder;
  /** Precomputed by the controller so the view holds no sizing policy. */
  showLengthWarning: boolean;
  /**
   * How many messages each scope covers for a given target, so the view does
   * no index math. It takes the target because "what is new since last time"
   * is a fact about one pair: a platform that has seen nothing must not be
   * offered the latest turns alone.
   */
  scopeCounts: (target: PlatformId) => Record<Exclude<TransferScope, 'selected'>, number>;
  /**
   * Set when this conversation began as a fork of another. Offered as a target
   * of its own: the answer goes back to the chat that asked for it, rather
   * than starting a third conversation nobody wanted.
   */
  origin?: { platform: PlatformId; label: string; url: string };
  onTransfer: (result: {
    target: PlatformId;
    text: string;
    scope: TransferScope;
    /** The ticked messages, set only for the `selected` scope. */
    selected?: readonly number[];
    /** Present when the context travels as a file the controller must store. */
    contextFile?: { name: string; text: string };
    /** Set when the package is going back to the conversation it came from. */
    returnUrl?: string;
    attachmentIds: string[];
  }) => Promise<void>;
  /**
   * Local desktop apps and coding agents (e.g. Antigravity, ChatGPT Desktop,
   * Claude Desktop, Codex) listed right inside the target selector.
   */
  localTargets?: readonly { id: string; label: string; formatTarget: PlatformId }[];
  /** Launches a selected local app/agent directly when the user clicks Transfer. */
  onLaunchLocalTarget?: (result: {
    agentId: string;
    label: string;
    text: string;
    scope: TransferScope;
    selected?: readonly number[];
    personaText?: string;
  }) => Promise<void>;
}

const STYLES = html`<style>
  ${BASE_STYLES}
  .backdrop {
    position: fixed; inset: 0; z-index: 2147483647;
    background: rgba(0,0,0,0.45);
    display: flex; align-items: center; justify-content: center; padding: 24px;
  }
  .panel {
    width: min(640px, 100%); max-height: 88vh; overflow: auto;
    background: #ffffff; color: #1f1e1c; border-radius: 14px; padding: 20px;
    box-shadow: 0 20px 60px rgba(0,0,0,0.3);
    display: flex; flex-direction: column; gap: 14px;
  }
  @media (prefers-color-scheme: dark) {
    .panel { background: #262624; color: #f1efe8; }
    textarea, select { background: #1f1e1c; color: #f1efe8; border-color: rgba(255,255,255,0.18); }
  }
  h2 { margin: 0; font-size: 16px; font-weight: 500; }
  label { display: block; font-weight: 500; margin-bottom: 4px; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  select, textarea {
    font: inherit; width: 100%; padding: 7px 9px; border-radius: 8px;
    border: 1px solid rgba(0,0,0,0.18); background: transparent; color: inherit;
  }
  textarea { min-height: 190px; font-family: ui-monospace, monospace; font-size: 12px; resize: vertical; }
  .checks { display: flex; flex-direction: column; gap: 6px; }
  .check { display: flex; gap: 7px; align-items: flex-start; font-weight: 400; }
  .warn { padding: 8px 10px; border-radius: 8px; font-size: 12px; background: #FAEEDA; color: #854F0B; }
  .ok { background: #EAF6EE; color: #1E6B3A; }
  .err { background: #FCEBEB; color: #A32D2D; }
  .muted { opacity: 0.7; font-size: 12px; }
  .add-doc { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; font-size: 12px; font-weight: 500; }
  .add-doc input { display: none; }
  .panel.dropping { outline: 2px dashed #534ab7; outline-offset: -6px; }
  .pick-list { max-height: 190px; overflow: auto; display: flex; flex-direction: column; gap: 5px; padding: 8px; border: 1px solid rgba(127,127,127,0.35); border-radius: 8px; }
  .pick-list[hidden] { display: none; }
  .pick-list .check { margin: 0; }
  .pick-all { display: flex; gap: 6px; }
  .pick-all button { padding: 3px 9px; font-size: 12px; }
  .row { display: flex; gap: 8px; justify-content: flex-end; align-items: center; }
  button {
    font: inherit; padding: 7px 13px; border-radius: 8px; cursor: pointer;
    border: 1px solid rgba(0,0,0,0.2); background: transparent; color: inherit;
  }
  button.primary { background: #534ab7; border-color: #534ab7; color: #fff; }
  button[disabled] { opacity: 0.55; cursor: default; }
</style>`;

/**
 * The transfer preview (in-page rather than in the side panel, so it sits next
 * to the message being forked). The package is always editable and always
 * copyable — the clipboard escape hatch is never more than one click away.
 * Returns a function that closes the dialog.
 */
export function openForkDialog(options: ForkDialogOptions): () => void {
  const { conversation, settings, attachments } = options;
  const lang: Lang = settings.language;
  const persona = activePersona(settings);
  const hasApiKey = settings.anthropicApiKey.length > 0;
  const canSummarize = hasApiKey || Boolean(options.onDeviceSummary);
  const summaryLabel =
    !hasApiKey && options.onDeviceSummary ? t(lang, 'forkModeSummaryLocal') : t(lang, 'forkModeSummary');
  const targets = knownPlatforms()
    .map((site) => site.id)
    .filter((p) => p !== conversation.sourcePlatform);

  // A conversation that came from somewhere defaults to going back there: the
  // round trip is the reason to have forked in the first place.
  const firstTarget = (options.origin ? options.origin.platform : targets[0]) as PlatformId;
  const initialCounts = options.scopeCounts(firstTarget);

  const state = {
    target: (options.origin ? options.origin.platform : targets[0]) as PlatformId,
    localTarget: null as { id: string; label: string; formatTarget: PlatformId } | null,
    returning: options.origin !== undefined,
    // Whole conversation by default: moving a chat is the common case, and
    // forking one message was never worth opening a dialog for.
    // A conversation already linked to another defaults to sending only what
    // the other side has missed: that is what keeps a pair usable past the
    // first exchange.
    scope: (initialCounts.sinceLast > 0 ? 'sinceLast' : 'whole') as TransferScope,
    // Attached by default where the target accepts files: continuing a
    // conversation means the history is context, not the user's next message.
    // Asked of the target that is actually selected — which is the origin when
    // there is one. Read from targets[0] instead, a return trip to a site that
    // takes no uploads would have tried to send it a file.
    /** Everything ticked to begin with: unticking the odd one out is the job. */
    selected: conversation.messages.map((m) => m.index),
    delivery: (platformInfo(firstTarget).acceptsFileUpload
      ? 'attachment'
      : 'inline') as TransferDelivery,
    mode: 'full' as TransferMode,
    includePersona: false,
    attachmentIds: attachments.map((a) => a.id),
    // As text by default: an outline and the sections the conversation was
    // about cost a fraction of the whole file, and reach targets that cannot
    // open the file at all.
    documentsAsText: (options.textDocumentIds?.size ?? 0) > 0,
    /** Picked in the dialog: there is no stored file to upload, only text. */
    pickedIds: [] as string[],
    // Off by default: translation can lose nuance, so it is the user's call.
    compact: false,
    text: '',
    contextFile: undefined as { name: string; text: string } | undefined,
  };

  const shadow = createShadowHost(FORK_DIALOG_HOST_ID);
  setHtml(
    shadow,
    html`
      ${STYLES}
      <div class="ulb backdrop">
        <div class="panel" role="dialog" aria-modal="true" aria-labelledby="ulb-fork-title">
          <h2 id="ulb-fork-title">${t(lang, 'forkTitle')}</h2>

          <div class="field">
            <label for="target">${t(lang, 'forkTarget')}</label>
            <select id="target">
              ${options.origin &&
              html`<option value="${RETURN_TARGET}">
                ⤺ ${t(lang, 'forkReturnTo').replace('{name}', options.origin.label)}
              </option>`}
              ${targets.map((p) => html`<option value="${p}">${platformLabel(p)}</option>`)}
              ${options.localTargets &&
              options.localTargets.length > 0 &&
              html`<optgroup label="${t(lang, 'forkLocalGroup')}">
                ${options.localTargets.map(
                  (local) => html`<option value="agent:${local.id}">${local.label}</option>`,
                )}
              </optgroup>`}
            </select>
            ${options.origin && html`<span class="muted">${t(lang, 'forkReturnHint')}</span>`}
          </div>

          <div class="field">
            <label for="scope">${t(lang, 'forkScope')}</label>
            <select id="scope">
              <option value="sinceLast" id="scope-since">
                ${t(lang, 'forkScopeSinceLast')}
              </option>
              <option value="whole" id="scope-whole">${t(lang, 'forkScopeWhole')}</option>
              <option value="upToMessage" id="scope-upto">${t(lang, 'forkScopeUpTo')}</option>
              <option value="selected" id="scope-selected">${t(lang, 'forkScopeSelected')}</option>
            </select>
            <div class="pick-list" id="pick-list" hidden>
              <div class="pick-all">
                <button id="pick-all">${t(lang, 'forkPickAll')}</button>
                <button id="pick-none">${t(lang, 'forkPickNone')}</button>
              </div>
              ${conversation.messages.map(
                (m) => html`<label class="check">
                  <input type="checkbox" class="pick" value="${m.index}" checked />
                  <span>
                    <span class="muted">${m.role === 'user' ? t(lang, 'forkPickYou') : platformLabel(conversation.sourcePlatform)}</span>
                    ${excerpt(m.content)}
                  </span>
                </label>`,
              )}
            </div>
          </div>

          <div class="field">
            <label for="delivery">${t(lang, 'forkDelivery')}</label>
            <select id="delivery">
              <option value="attachment">${t(lang, 'forkDeliveryAttachment')}</option>
              <option value="inline">${t(lang, 'forkDeliveryInline')}</option>
            </select>
            <span class="muted" id="delivery-hint"></span>
          </div>

          <div class="field">
            <label for="mode">${t(lang, 'forkMode')}</label>
            <select id="mode">
              <option value="full">${t(lang, 'forkModeFull')}</option>
              <option value="trimmed" id="mode-trimmed" ${options.showLengthWarning ? '' : 'disabled'}>
                ${options.showLengthWarning ? t(lang, 'forkModeTrimmed') : t(lang, 'forkModeTrimmedFits')}
              </option>
              <option value="summary" ${canSummarize ? '' : 'disabled'}>
                ${summaryLabel}
              </option>
            </select>
          </div>

          <div id="notice"></div>

          <div class="checks">
            ${options.compact &&
            html`<label class="check">
              <input type="checkbox" id="compact" />
              <span>
                ${t(lang, 'forkCompact')}
                <span class="muted">— ${t(lang, 'forkCompactHint').replace('{lang}', options.compact.languageLabel)}</span>
              </span>
            </label>`}
            ${persona &&
            html`<label class="check">
              <input type="checkbox" id="persona" />
              <span>${t(lang, 'forkPersonaInclude')} — ${persona.name}</span>
            </label>`}
            ${attachments.length > 0 &&
            html`<div>
              <div class="muted">${t(lang, 'forkAttachments')}</div>
              ${attachments.map(
                (a) => html`<label class="check">
                  <input type="checkbox" class="att" value="${a.id}" checked />
                  <span>${a.name} <span class="muted">(${formatSize(a.size)})</span></span>
                </label>`,
              )}
              ${(options.textDocumentIds?.size ?? 0) > 0 &&
              html`<div class="field" id="documents-field">
                <label for="documents">${t(lang, 'forkDocuments')}</label>
                <select id="documents">
                  <option value="text">${t(lang, 'forkDocumentsText')}</option>
                  <option value="file">${t(lang, 'forkDocumentsFile')}</option>
                </select>
                <span class="muted">${t(lang, 'forkDocumentsHint')}</span>
              </div>`}
            </div>`}
          </div>

          ${options.addDocuments &&
          html`<div class="field">
            <div id="picked"></div>
            <label class="add-doc">
              <input type="file" id="add-docs" multiple
                accept=".pdf,.docx,.pptx,.xlsx,.odt,.odp,.ods,.epub,.rtf,.html,.htm,.ipynb,.txt,.md,.csv,.tsv,.json,text/*" />
              <span>＋ ${t(lang, 'forkAddDocuments')}</span>
            </label>
            <span class="muted">${t(lang, 'forkAddDocumentsHint')}</span>
          </div>`}

          <div class="field">
            <label for="preview">${t(lang, 'forkPreview')}</label>
            <textarea id="preview" spellcheck="false"></textarea>
            <div class="muted" id="tokens"></div>
          </div>

          <div class="row">
            <button id="cancel">${t(lang, 'forkCancel')}</button>
            <button id="copy">${t(lang, 'forkCopy')}</button>
            <button class="primary" id="transfer">${t(lang, 'forkTransfer')}</button>
          </div>
        </div>
      </div>
    `,
  );

  const $ = <T extends HTMLElement>(id: string) => shadow.getElementById(id) as T;
  const preview = $<HTMLTextAreaElement>('preview');
  const notice = $<HTMLDivElement>('notice');
  const tokens = $<HTMLDivElement>('tokens');
  const transferButton = $<HTMLButtonElement>('transfer');
  const close = () => shadow.host.remove();

  /**
   * Scope labels carry their size, and the sizes change with the target: the
   * same conversation may be new to one assistant and half-known to another.
   */
  function refreshScopes(): void {
    const counts = options.scopeCounts(state.target);
    // Local apps & agents do not share a web platform's relay cursor.
    const sinceCount = state.localTarget ? 0 : counts.sinceLast;
    const since = $<HTMLOptionElement>('scope-since');
    since.hidden = sinceCount === 0;
    since.disabled = sinceCount === 0;
    since.textContent = `${t(lang, 'forkScopeSinceLast')} (${String(sinceCount)})`;
    $('scope-whole').textContent = `${t(lang, 'forkScopeWhole')} (${String(counts.whole)})`;
    $('scope-upto').textContent = `${t(lang, 'forkScopeUpTo')} (${String(counts.upToMessage)})`;

    $('scope-selected').textContent = `${t(lang, 'forkScopeSelected')} (${String(state.selected.length)})`;
    $('pick-list').hidden = state.scope !== 'selected';

    // The chosen scope may have just become meaningless for this target.
    if (state.scope === 'sinceLast' && sinceCount === 0) state.scope = 'whole';
    $<HTMLSelectElement>('scope').value = state.scope;
  }

  /** The chosen attachments that travel as text rather than as files. */
  function documentIds(): string[] {
    const stored = state.documentsAsText
      ? state.attachmentIds.filter((id) => options.textDocumentIds?.has(id))
      : [];
    return [...stored, ...state.pickedIds];
  }

  /** Documents the user brings to the dialog itself, by picker or by drop. */
  async function addPicked(files: File[]): Promise<void> {
    if (!options.addDocuments || files.length === 0) return;
    const added = await options.addDocuments(files);
    const list = shadow.getElementById('picked');
    for (const doc of added) {
      state.pickedIds.push(doc.id);
      const row = document.createElement('label');
      row.className = 'check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = true;
      box.className = 'picked';
      box.value = doc.id;
      box.addEventListener('change', () => {
        state.pickedIds = [...shadow.querySelectorAll<HTMLInputElement>('.picked')]
          .filter((b) => b.checked)
          .map((b) => b.value);
        void rebuild();
      });
      const name = document.createElement('span');
      name.textContent = `${doc.name} (${formatSize(doc.size)}) — ${t(lang, 'forkPickedAsText')}`;
      row.append(box, name);
      list?.append(row);
    }
    void rebuild();
  }

  // Builds overlap: a translation started for one choice can finish after the
  // package for the next. Only the newest may fill the dialog, or the transfer
  // would carry something other than what is selected.
  let latestBuild = 0;

  async function rebuild(): Promise<void> {
    latestBuild += 1;
    const build = latestBuild;
    refreshScopes();
    transferButton.disabled = true;
    if (state.scope === 'selected' && state.selected.length === 0) {
      state.text = '';
      state.contextFile = undefined;
      preview.value = '';
      tokens.textContent = '';
      setHtml(notice, html`<div class="warn">${t(lang, 'forkPickEmpty')}</div>`);
      return;
    }
    setHtml(
      notice,
      html`${state.mode === 'summary' && html`<div class="warn">${t(lang, 'forkSummaryLoading')}</div>`}${
        state.compact && state.mode !== 'summary' && html`<div class="warn">${t(lang, 'forkCompactLoading')}</div>`
      }`,
    );

    const built = await options.buildPackage({
      target: state.target,
      mode: state.mode,
      scope: state.scope,
      ...(state.scope === 'selected' ? { selected: state.selected } : {}),
      delivery: state.delivery,
      ...(state.includePersona && persona ? { personaText: persona.text } : {}),
      ...(documentIds().length > 0 ? { documentIds: documentIds() } : {}),
      ...(state.compact ? { compact: true } : {}),
    });

    if (build !== latestBuild) return;
    state.text = built.text;
    state.contextFile = built.contextFile;
    preview.value = built.text;
    tokens.textContent =
      built.uncompactedTokens && built.uncompactedTokens > built.estimatedTokens
        ? `~${built.estimatedTokens.toLocaleString()} tokens (${t(lang, 'forkCompactSaved')
            .replace('{before}', built.uncompactedTokens.toLocaleString())
            .replace('{percent}', String(Math.round(100 * (1 - built.estimatedTokens / built.uncompactedTokens))))})`
        : `~${built.estimatedTokens.toLocaleString()} tokens`;
    // The composer shows one sentence, so say where the rest of it went.
    $('delivery-hint').textContent = built.contextFile
      ? t(lang, 'forkDeliveryFile').replace(
          '{file}',
          `${built.contextFile.name} (${formatSize(built.contextFile.text.length)})`,
        )
      : '';

    const notes: SafeHtml[] = [];
    if (built.summaryError) {
      notes.push(html`<div class="warn err">${t(lang, 'forkSummaryError')}</div>`);
    }
    if (built.compactFailed) {
      notes.push(html`<div class="warn err">${t(lang, 'forkCompactFailed')}</div>`);
    }
    if (state.mode === 'full' && options.showLengthWarning) {
      notes.push(html`<div class="warn">${t(lang, 'forkLengthWarning')}</div>`);
    }
    setHtml(notice, html`${notes}`);
    transferButton.disabled = false;
  }

  const deliverySelect = $<HTMLSelectElement>('delivery');
  let preferredWebDelivery: TransferDelivery = state.delivery;
  // The opening state has to be shown, not only held: a target that takes no
  // uploads starts on inline delivery, and a select still reading "attached as
  // a file" would promise something the transfer is not doing.
  deliverySelect.value = state.delivery;
  deliverySelect.disabled = !platformInfo(state.target).acceptsFileUpload;
  $<HTMLSelectElement>('target').addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value.startsWith('agent:')) {
      const id = value.slice('agent:'.length);
      const local = options.localTargets?.find((item) => item.id === id) ?? null;
      state.localTarget = local;
      state.returning = false;
      if (local) state.target = local.formatTarget;
      deliverySelect.disabled = true;
      state.delivery = 'inline';
      deliverySelect.value = 'inline';
      void rebuild();
      return;
    }
    state.localTarget = null;
    state.returning = value === RETURN_TARGET;
    state.target = state.returning
      ? (options.origin?.platform as PlatformId)
      : (value as PlatformId);
    // A target that takes no uploads cannot receive the context as a file;
    // switching back to one that does restores the user's web delivery choice.
    const canAttach = platformInfo(state.target).acceptsFileUpload;
    deliverySelect.disabled = !canAttach;
    state.delivery = canAttach ? preferredWebDelivery : 'inline';
    deliverySelect.value = state.delivery;
    void rebuild();
  });
  $<HTMLSelectElement>('delivery').addEventListener('change', (event) => {
    state.delivery = (event.target as HTMLSelectElement).value as TransferDelivery;
    if (!state.localTarget) preferredWebDelivery = state.delivery;
    void rebuild();
  });
  $<HTMLSelectElement>('scope').addEventListener('change', (event) => {
    state.scope = (event.target as HTMLSelectElement).value as TransferScope;
    // Someone explicitly selecting the whole conversation expects nothing elided.
    if (state.scope === 'whole' && state.mode === 'trimmed') {
      state.mode = 'full';
      $<HTMLSelectElement>('mode').value = 'full';
    }
    void rebuild();
  });
  const picks = [...shadow.querySelectorAll<HTMLInputElement>('.pick')];
  const readPicks = (): void => {
    state.selected = picks.filter((box) => box.checked).map((box) => Number(box.value));
    void rebuild();
  };
  picks.forEach((box) => box.addEventListener('change', readPicks));
  const pickEvery = (checked: boolean) => () => {
    picks.forEach((box) => (box.checked = checked));
    readPicks();
  };
  $('pick-all').addEventListener('click', pickEvery(true));
  $('pick-none').addEventListener('click', pickEvery(false));
  $<HTMLSelectElement>('mode').addEventListener('change', (event) => {
    state.mode = (event.target as HTMLSelectElement).value as TransferMode;
    void rebuild();
  });
  shadow.getElementById('compact')?.addEventListener('change', (event) => {
    state.compact = (event.target as HTMLInputElement).checked;
    void rebuild();
  });
  shadow.getElementById('persona')?.addEventListener('change', (event) => {
    state.includePersona = (event.target as HTMLInputElement).checked;
    void rebuild();
  });
  shadow.querySelectorAll<HTMLInputElement>('.att').forEach((box) => {
    box.addEventListener('change', () => {
      state.attachmentIds = [...shadow.querySelectorAll<HTMLInputElement>('.att')]
        .filter((b) => b.checked)
        .map((b) => b.value);
      // Only a document carried as text changes the package; rebuilding for
      // a plain file would throw away edits made in the preview.
      if (state.documentsAsText && options.textDocumentIds?.has(box.value)) void rebuild();
    });
  });
  shadow.getElementById('add-docs')?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    void addPicked([...(input.files ?? [])]);
    input.value = '';
  });
  // Dropped on the dialog, a file is for the dialog: kept from the page,
  // which would otherwise upload it into the conversation.
  const panel = shadow.querySelector<HTMLElement>('.panel');
  if (panel && options.addDocuments) {
    panel.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      panel.classList.add('dropping');
    });
    panel.addEventListener('dragleave', () => panel.classList.remove('dropping'));
    panel.addEventListener('drop', (event) => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      panel.classList.remove('dropping');
      void addPicked([...event.dataTransfer.files]);
    });
  }
  shadow.getElementById('documents')?.addEventListener('change', (event) => {
    state.documentsAsText = (event.target as HTMLSelectElement).value === 'text';
    void rebuild();
  });
  preview.addEventListener('input', () => {
    state.text = preview.value;
  });

  $<HTMLButtonElement>('cancel').addEventListener('click', close);
  $<HTMLButtonElement>('copy').addEventListener('click', () => {
    // When delivery is "attachment", `state.text` is only the short handoff
    // preamble while the actual conversation lives in `state.contextFile`.
    // Copying to clipboard must carry the conversation itself, not a stub
    // promising a file that isn't attached.
    const clipboardPayload = state.contextFile
      ? `${state.text}\n\n---\n\n${state.contextFile.text}`
      : state.text;
    void copyText(clipboardPayload).then((ok) => {
      if (ok) $<HTMLButtonElement>('copy').textContent = t(lang, 'forkCopied');
    });
  });
  transferButton.addEventListener('click', () => {
    close();
    if (state.localTarget && options.onLaunchLocalTarget) {
      void options.onLaunchLocalTarget({
        agentId: state.localTarget.id,
        label: state.localTarget.label,
        text: state.text,
        scope: state.scope,
        ...(state.scope === 'selected' ? { selected: state.selected } : {}),
        ...(state.includePersona && persona ? { personaText: persona.text } : {}),
      });
      return;
    }
    void options.onTransfer({
      target: state.target,
      text: state.text,
      scope: state.scope,
      ...(state.scope === 'selected' ? { selected: state.selected } : {}),
      ...(state.returning && options.origin ? { returnUrl: options.origin.url } : {}),
      ...(state.contextFile ? { contextFile: state.contextFile } : {}),
      // A document carried as text is not uploaded as well.
      attachmentIds: state.attachmentIds.filter((id) => !documentIds().includes(id)),
    });
  });
  /**
   * A modal has to be operable without a mouse, and has to give the keyboard
   * back when it closes. Escape dismisses it, Tab stays inside it while it is
   * open, and focus starts on the target list — the first decision to make.
   */
  const focusable = (): HTMLElement[] =>
    [...shadow.querySelectorAll<HTMLElement>('select, textarea, button, input')].filter(
      (el) => !(el as HTMLButtonElement).disabled,
    );

  shadow.addEventListener('keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    if (key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (key !== 'Tab') return;

    const items = focusable();
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) return;
    const active = shadow.activeElement as HTMLElement | null;

    if ((event as KeyboardEvent).shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!(event as KeyboardEvent).shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  });
  $<HTMLSelectElement>('target').focus();

  shadow.querySelector('.backdrop')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) close();
  });

  void rebuild();
  return close;
}

/** Enough of a message to recognise it by, on one line. */
function excerpt(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim();
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
