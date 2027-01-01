import type { BridgeConversation } from '@domain/conversation/schema';
import { parseConversation } from '@domain/conversation/serializer';
import { exportFilename } from '@domain/export';
import { knownPlatforms, platformLabel, type PlatformId } from '@domain/platforms';
import { t, type Lang } from '@shared/i18n';
import { sendToBackground, type ArchiveHit, type ArchivePage, type ImportSummary } from '@shared/messages';
import { updateSettings, type Settings } from '@shared/settings';
import { html, setHtml, type SafeHtml } from '@views/html';
import { buildArchiveZip, inBatches, readImportFile } from '../archive-files';
import { downloadFile, el, flash } from '../dom';
import { conversationPage } from '../export-page';

/**
 * Universal archive: adapters can already read a conversation, so visited chats
 * can be indexed locally to answer "did I discuss this on ChatGPT or Claude?".
 * Opt-in — nothing is archived until the user says so.
 */
export function renderArchive(settings: Settings, hits: ArchiveHit[]): SafeHtml {
  const lang: Lang = settings.language;
  return html`
    <section>
      <h2>${t(lang, 'archiveSection')}</h2>
      <label class="row" style="font-weight:400">
        <input type="checkbox" id="archive-toggle" ${settings.archiveEnabled ? 'checked' : ''} />
        <span>${t(lang, 'archiveToggle')}</span>
      </label>
      ${settings.archiveEnabled
        ? html`<div class="row archive-find">
              <input type="search" id="archive-search" placeholder="${t(lang, 'archiveSearchPlaceholder')}" />
              <select id="archive-platform" aria-label="${t(lang, 'archivePlatformFilter')}">
                <option value="">${t(lang, 'archiveAllPlatforms')}</option>
                ${knownPlatforms().map((site) => html`<option value="${site.id}">${site.label}</option>`)}
              </select>
            </div>
            <ul class="archive-list" id="archive-results">
              ${hits.length > 0 ? renderHits(lang, hits) : html`<li class="hint">${t(lang, 'archiveNothingYet')}</li>`}
            </ul>
            <div class="row archive-files">
              <button id="archive-export-all">${t(lang, 'archiveExportAll')}</button>
              <button id="archive-import">${t(lang, 'archiveImport')}</button>
              <input type="file" id="archive-import-file" accept=".zip,.json" hidden />
            </div>
            <p class="hint" id="archive-status" role="status"></p>
            <p class="hint">${t(lang, 'archiveFilesHint')}</p>`
        : // A search box over a store the user has not opted into is furniture:
          // it can only ever return nothing, and says nothing about why.
          html`<p class="hint">${t(lang, 'archiveOffHint')}</p>`}
    </section>
  `;
}

/** Debounce for the search box: one query per pause, not one per keystroke. */
export const SEARCH_DEBOUNCE_MS = 250;

export function bindArchive(root: ParentNode, settings: Settings, onChanged: () => void): void {
  const lang = settings.language;

  el<HTMLInputElement>(root, '#archive-toggle').addEventListener('change', (event) => {
    const archiveEnabled = (event.target as HTMLInputElement).checked;
    void updateSettings({ archiveEnabled }).then(onChanged);
  });

  // Absent while archiving is off: there is nothing to search, so the box is
  // not rendered at all rather than sitting there able only to return nothing.
  const search = root.querySelector<HTMLInputElement>('#archive-search');
  const results = root.querySelector<HTMLUListElement>('#archive-results');
  if (!search || !results) return;
  const platform = el<HTMLSelectElement>(root, '#archive-platform');
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;

  const refresh = async (): Promise<void> => {
    // A slow answer to an earlier query must not replace a newer one.
    latest += 1;
    const query = latest;
    const hits = await searchArchive(search.value, platform.value as PlatformId | '');
    if (query !== latest) return;
    setHtml(results, renderHits(lang, hits));
    bindHits(results, lang, refresh);
  };

  search.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => void refresh(), SEARCH_DEBOUNCE_MS);
  });
  platform.addEventListener('change', () => void refresh());

  bindHits(results, lang, refresh);
  bindFiles(root, lang, refresh);
}

export async function searchArchive(query: string, platform: PlatformId | '' = ''): Promise<ArchiveHit[]> {
  try {
    return await sendToBackground({ type: 'archive/search', query, ...(platform ? { platform } : {}) });
  } catch {
    return [];
  }
}

/** The whole archive out as one ZIP, and export files back in. */
function bindFiles(root: ParentNode, lang: Lang, refresh: () => Promise<void>): void {
  const status = el<HTMLElement>(root, '#archive-status');
  const exportAll = el<HTMLButtonElement>(root, '#archive-export-all');
  const importButton = el<HTMLButtonElement>(root, '#archive-import');
  const picker = el<HTMLInputElement>(root, '#archive-import-file');

  const progress = (count: number): void => {
    status.textContent = t(lang, 'archiveWorking').replace('{count}', String(count));
  };
  const run = (work: () => Promise<string>): void => {
    exportAll.disabled = importButton.disabled = true;
    void work()
      .catch(() => t(lang, 'archiveFailed'))
      .then((message) => {
        status.textContent = message;
        exportAll.disabled = importButton.disabled = false;
      });
  };

  exportAll.addEventListener('click', () =>
    run(async () => {
      const items: ArchivePage['items'] = [];
      let after: string | undefined;
      do {
        progress(items.length);
        const page = await sendToBackground({ type: 'archive/page', ...(after ? { after } : {}) });
        items.push(...page.items);
        after = page.next;
      } while (after);
      if (items.length === 0) return t(lang, 'archiveNothingToExport');
      const exportedAt = new Date().toISOString();
      const zip = buildArchiveZip(items, exportedAt);
      downloadFile(
        `unshackled-archive-${exportedAt.slice(0, 10)}.zip`,
        zip.slice().buffer,
        'application/zip',
      );
      return t(lang, 'archiveExported').replace('{count}', String(items.length));
    }),
  );

  importButton.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    if (!file) return;
    run(async () => {
      progress(0);
      const found = await readImportFile(file);
      picker.value = '';
      if (!found) return t(lang, 'archiveImportUnknown');
      const total: ImportSummary = { added: 0, updated: 0, kept: 0 };
      for (const entries of inBatches(found.entries)) {
        const done = await sendToBackground({ type: 'archive/import', entries });
        total.added += done.added;
        total.updated += done.updated;
        total.kept += done.kept;
        progress(total.added + total.updated + total.kept);
      }
      await refresh();
      const summary = t(lang, 'archiveImported')
        .replace('{added}', String(total.added))
        .replace('{updated}', String(total.updated))
        .replace('{kept}', String(total.kept));
      if (found.skipped === 0) return summary;
      return `${summary} ${t(lang, 'archiveImportSkipped').replace('{count}', String(found.skipped))}`;
    });
  });
}

function bindHits(root: ParentNode, lang: Lang, refresh: () => Promise<void>): void {
  // A click that does nothing is worse than a failure that says so — and an
  // uncaught rejection here is invisible until it takes something else down
  // with it.
  root.querySelectorAll<HTMLButtonElement>('[data-export]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset['id'];
      if (!id) return;
      void exportOne(id, button.dataset['export'] as ItemFormat, lang)
        .catch(() => false)
        .then((ok) => {
          if (!ok) flash(button, t(lang, 'archiveExportFailed'), 2600);
        });
    });
  });

  root.querySelectorAll<HTMLSelectElement>('.archive-continue').forEach((select) => {
    select.addEventListener('change', () => {
      const id = select.dataset['id'];
      const target = select.value as PlatformId | '';
      select.value = '';
      if (!id || !target) return;
      void sendToBackground({ type: 'archive/continue', id, target }).catch(() => undefined);
    });
  });

  root.querySelectorAll<HTMLButtonElement>('.archive-delete').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset['id'];
      if (!id) return;
      // Asked twice, in place: there is no undo for this one.
      if (button.dataset['armed'] !== 'true') {
        button.dataset['armed'] = 'true';
        button.textContent = t(lang, 'archiveDeleteConfirm');
        setTimeout(() => {
          delete button.dataset['armed'];
          button.textContent = t(lang, 'archiveDelete');
        }, 4000);
        return;
      }
      void sendToBackground({ type: 'archive/delete', id })
        .then(refresh)
        .catch(() => flash(button, t(lang, 'archiveFailed'), 2600));
    });
  });
}

type ItemFormat = 'markdown' | 'json' | 'html' | 'pdf';

async function exportOne(id: string, format: ItemFormat, lang: Lang): Promise<boolean> {
  if (format === 'markdown' || format === 'json') {
    const file = await sendToBackground({ type: 'archive/export', id, format });
    if (!file) return false;
    downloadFile(file.filename, file.content, format === 'markdown' ? 'text/markdown' : 'application/json');
    return true;
  }
  const file = await sendToBackground({ type: 'archive/export', id, format: 'json' });
  if (!file) return false;
  const conversation: BridgeConversation = parseConversation(JSON.parse(file.content));
  const page = conversationPage(conversation, lang);
  if (format === 'html') {
    downloadFile(exportFilename(conversation, 'html'), page, 'text/html');
    return true;
  }
  const url = URL.createObjectURL(new Blob([page], { type: 'text/html' }));
  const tab = window.open(url);
  if (!tab) return false;
  tab.addEventListener('load', () => tab.print());
  return true;
}

export function renderHits(lang: Lang, hits: ArchiveHit[]): SafeHtml {
  if (hits.length === 0) return html`<li class="muted">${t(lang, 'archiveEmpty')}</li>`;
  const formats: [ItemFormat, string][] = [
    ['markdown', t(lang, 'archiveExportMd')],
    ['json', t(lang, 'archiveExportJson')],
    ['html', t(lang, 'archiveExportHtml')],
    ['pdf', t(lang, 'archiveExportPdf')],
  ];
  return html`${hits.map(
    (hit) => html`
      <li class="archive-item">
        <div class="archive-title">${hit.title}</div>
        <div class="archive-snippet">
          ${platformLabel(hit.sourcePlatform)} · ${hit.updatedAt.slice(0, 10)}
          ${hit.snippet && `— ${hit.snippet}`}
        </div>
        <div class="row archive-actions">
          ${formats.map(
            ([format, label]) =>
              html`<button class="link" data-export="${format}" data-id="${hit.id}">${label}</button>`,
          )}
          <button class="link archive-delete" data-id="${hit.id}">${t(lang, 'archiveDelete')}</button>
          <select class="archive-continue" data-id="${hit.id}" aria-label="${t(lang, 'archiveContinue')}">
            <option value="">${t(lang, 'archiveContinue')}</option>
            ${knownPlatforms().map((site) => html`<option value="${site.id}">${site.label}</option>`)}
          </select>
        </div>
      </li>
    `,
  )}`;
}
