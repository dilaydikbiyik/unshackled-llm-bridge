import { launchableAgents } from '@domain/bridge/agents';
import { knownPlatforms, platformLabel } from '@domain/platforms';
import { t, type Lang } from '@shared/i18n';
import {
  sendToBackground,
  type LocalTargetSummary,
  type VaultCapsuleSummary,
  type VaultSessionSummary,
} from '@shared/messages';
import { html, type SafeHtml } from '@views/html';
import { el, flash } from '../dom';

/**
 * Agent-to-agent & Agent-to-web transfer panel.
 *
 * Reads live local coding-agent sessions (Antigravity, Codex, Claude Code),
 * installed local desktop apps & CLIs (including both Antigravity standalone
 * App and Antigravity IDE), and saved vault capsules via Chrome Native
 * Messaging — transferring cleanly to any agent, desktop app, universal
 * clipboard, or web chat tab, unsent (ADR-006).
 */
export type BridgeVaultState =
  | {
      connected: true;
      sessions: VaultSessionSummary[];
      capsules: VaultCapsuleSummary[];
      targets?: LocalTargetSummary[];
    }
  | { connected: false; sessions: []; capsules: []; targets?: LocalTargetSummary[] };

const AGENT_LABELS: Record<VaultSessionSummary['agent'], string> = {
  antigravity: 'Antigravity',
  codex: 'Codex',
  'claude-code': 'Claude Code',
};

function defaultLocalTargets(): LocalTargetSummary[] {
  return launchableAgents().map((a) => ({
    id: a.id,
    label: a.label,
    kind: a.kind ?? 'universal',
    format: a.format,
    installed: a.kind === 'universal',
  }));
}

export async function fetchVaultCapsules(): Promise<BridgeVaultState> {
  try {
    const [sessionsRes, capsulesRes, targetsRes] = await Promise.all([
      sendToBackground({ type: 'bridge/list-sessions', limit: 15 }),
      sendToBackground({ type: 'bridge/list-capsules', limit: 10 }),
      sendToBackground({ type: 'bridge/list-targets' }).catch(() => null),
    ]);
    if (sessionsRes.ok || capsulesRes.ok) {
      return {
        connected: true,
        sessions: sessionsRes.ok ? sessionsRes.sessions : [],
        capsules: capsulesRes.ok ? capsulesRes.capsules : [],
        targets: targetsRes && targetsRes.ok ? targetsRes.targets : defaultLocalTargets(),
      };
    }
    return { connected: false, sessions: [], capsules: [] };
  } catch {
    return { connected: false, sessions: [], capsules: [] };
  }
}

function sessionLabel(s: VaultSessionSummary): string {
  const folder = s.cwd ? `${s.cwd.split('/').pop() ?? ''}: ` : '';
  const snippet = s.preview.length > 52 ? `${s.preview.slice(0, 51)}…` : s.preview;
  return `[${AGENT_LABELS[s.agent]}] ${folder}${snippet} (${String(s.messageCount)})`;
}

function localTargetLabel(item: LocalTargetSummary, lang: Lang): string {
  if (item.id === 'clipboard') return t(lang, 'forkLocalUniversal');
  return item.label;
}

export function renderBridge(lang: Lang, state: BridgeVaultState): SafeHtml {
  const webTargets = knownPlatforms();
  const localTargets = state.targets?.length ? state.targets : defaultLocalTargets();
  const hasItems = state.sessions.length > 0 || state.capsules.length > 0;

  return html`
    <section>
      <h2>${t(lang, 'bridgeSection')}</h2>
      <p class="hint">${t(lang, 'bridgeHint')}</p>

      ${!state.connected &&
      html`
        <p class="hint" id="bridge-disconnected">${t(lang, 'bridgeNotConnected')}</p>
        <div class="row end">
          <button id="bridge-connect">${t(lang, 'bridgeConnect')}</button>
        </div>
      `}

      ${state.connected &&
      !hasItems &&
      html`
        <p class="hint" id="bridge-empty">${t(lang, 'bridgeEmpty')}</p>
        <div class="row end">
          <button id="bridge-refresh">${t(lang, 'bridgeRefresh')}</button>
        </div>
      `}

      ${state.connected &&
      hasItems &&
      html`
        ${state.sessions.length + state.capsules.length >= 4 &&
        html`
          <div class="field">
            <input
              type="search"
              id="bridge-filter"
              placeholder="${t(lang, 'bridgeFilterPlaceholder')}"
            />
          </div>
        `}
        <div class="field">
          <label for="bridge-capsule">${t(lang, 'bridgeCapsuleLabel')}</label>
          <select id="bridge-capsule">
            ${state.sessions.length > 0 &&
            html`
              <optgroup label="${t(lang, 'bridgeSessionsGroup')}">
                ${state.sessions.map(
                  (s) => html`<option value="session:${s.agent}:${s.sessionId}">
                    ${sessionLabel(s)}
                  </option>`,
                )}
              </optgroup>
            `}
            ${state.capsules.length > 0 &&
            html`
              <optgroup label="${t(lang, 'bridgeCapsulesGroup')}">
                ${state.capsules.map(
                  (c) => html`<option value="capsule:${c.id}">
                    [${c.source}] ${c.title} (${String(c.messages)})
                  </option>`,
                )}
              </optgroup>
            `}
          </select>
        </div>
        <div class="field">
          <label for="bridge-target">${t(lang, 'bridgeTargetLabel')}</label>
          <select id="bridge-target">
            <optgroup label="${t(lang, 'forkLocalGroup')}">
              ${localTargets.map(
                (item) => html`<option value="local:${item.id}">
                  ${localTargetLabel(item, lang)}
                </option>`,
              )}
            </optgroup>
            <optgroup label="${t(lang, 'bridgeWebGroup')}">
              ${webTargets.map(
                (site) => html`<option value="web:${site.id}">${platformLabel(site.id)}</option>`,
              )}
            </optgroup>
          </select>
        </div>
        <div class="row end">
          <button id="bridge-refresh">${t(lang, 'bridgeRefresh')}</button>
          <button class="primary" id="bridge-pull">${t(lang, 'bridgePull')}</button>
        </div>
        <span class="hint" id="bridge-status"></span>
      `}
    </section>
  `;
}

export function bindBridge(
  root: ParentNode,
  lang: Lang,
  state: BridgeVaultState,
  onRefresh: () => void,
  requestNativePermission: () => Promise<boolean> = defaultRequestNative,
): void {
  if (!state.connected) {
    root.querySelector<HTMLButtonElement>('#bridge-connect')?.addEventListener('click', () => {
      void requestNativePermission().then(() => onRefresh());
    });
    return;
  }
  root.querySelector<HTMLButtonElement>('#bridge-refresh')?.addEventListener('click', onRefresh);
  if (state.sessions.length === 0 && state.capsules.length === 0) return;

  const pullBtn = el<HTMLButtonElement>(root, '#bridge-pull');
  const status = el<HTMLElement>(root, '#bridge-status');
  const sourceSelect = el<HTMLSelectElement>(root, '#bridge-capsule');
  const filterInput = root.querySelector<HTMLInputElement>('#bridge-filter');
  filterInput?.addEventListener('input', () => {
    const q = filterInput.value.trim().toLowerCase();
    let firstVisible: HTMLOptionElement | null = null;
    for (const opt of sourceSelect.querySelectorAll<HTMLOptionElement>('option')) {
      const match = !q || (opt.textContent ?? '').toLowerCase().includes(q);
      opt.hidden = !match;
      if (match && !firstVisible) firstVisible = opt;
    }
    if (firstVisible && sourceSelect.selectedOptions[0]?.hidden) {
      sourceSelect.value = firstVisible.value;
    }
  });

  pullBtn.addEventListener('click', () => {
    const rawSource = el<HTMLSelectElement>(root, '#bridge-capsule').value;
    const rawTarget = el<HTMLSelectElement>(root, '#bridge-target').value;
    const targetKind = rawTarget.startsWith('local:') ? 'local' : 'web';
    const target = rawTarget.slice(targetKind.length + 1);

    let req: Parameters<typeof sendToBackground<'bridge/transfer'>>[0];
    if (rawSource.startsWith('session:')) {
      const rest = rawSource.slice('session:'.length);
      const sep = rest.indexOf(':');
      const sourceAgent = rest.slice(0, sep) as VaultSessionSummary['agent'];
      const sessionId = rest.slice(sep + 1);
      req = {
        type: 'bridge/transfer',
        sourceKind: 'session',
        sourceAgent,
        sessionId,
        targetKind,
        target,
      };
    } else {
      req = {
        type: 'bridge/transfer',
        sourceKind: 'capsule',
        capsuleId: rawSource.slice('capsule:'.length),
        targetKind,
        target,
      };
    }

    pullBtn.disabled = true;
    status.textContent = '';
    void sendToBackground(req)
      .then((res) => {
        if (!res.ok) {
          status.textContent = t(lang, 'bridgePullFailed');
          return;
        }
        flash(pullBtn, t(lang, 'bridgePulled'));
        if (targetKind === 'local') {
          const app = res.appName ?? target;
          status.textContent = res.launched
            ? t(lang, 'forkLocalLaunched').replace('{app}', app)
            : t(lang, 'forkLocalCopied').replace('{app}', app);
        }
      })
      .catch(() => {
        status.textContent = t(lang, 'bridgePullFailed');
      })
      .finally(() => {
        pullBtn.disabled = false;
      });
  });
}

async function defaultRequestNative(): Promise<boolean> {
  try {
    return await chrome.permissions.request({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}
