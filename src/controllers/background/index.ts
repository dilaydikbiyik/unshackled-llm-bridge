import * as repo from '@data/store/repo';
import { summarizeTranscript } from '@data/summarize/client';
import { FORK_COMMAND } from '@shared/commands';
import { onRuntimeMessage } from '@shared/messages';
import { getSettings } from '@shared/settings';
import { loadRegisteredSites } from '@shared/sites';
import { chromeStore, watchChromeKey } from '@shared/storage';
import { createHandlers } from './handlers';
import { syncSiteScripts } from './sites';

/**
 * MV3 background entry: wires the real browser into the handler map.
 * All behaviour lives in handlers.ts, where it is unit-tested against fakes;
 * this file is exercised end to end by the Playwright suite.
 *
 * Works across Chrome, Edge, Yandex, Brave, Arc, Vivaldi, Opera (`sidePanel`),
 * Firefox (`sidebar_action`), and Safari (`action.default_popup` / tab fallback).
 */
if (chrome.sidePanel?.setPanelBehavior) {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
} else if (chrome.action?.onClicked) {
  chrome.action.onClicked.addListener(() => {
    const firefoxSidebar = (
      globalThis as { browser?: { sidebarAction?: { toggle?: () => Promise<void> } } }
    ).browser?.sidebarAction;
    if (firefoxSidebar?.toggle) {
      void firefoxSidebar.toggle();
      return;
    }
    void chrome.tabs.create({
      url: chrome.runtime.getURL('src/views/sidepanel/index.html'),
      active: true,
    });
  });
}

onRuntimeMessage(
  createHandlers({
    session: chromeStore('session'),
    local: chromeStore('local'),
    openTab: async (url, { active }) => {
      await chrome.tabs.create({ url, active });
    },
    repo,
    summarize: summarizeTranscript,
    getSettings,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    sendNative: async (message) => {
      if (!chrome.runtime.sendNativeMessage) {
        throw new Error('native-permission-not-granted');
      }
      return (await chrome.runtime.sendNativeMessage(
        'com.unshackled.llm_bridge',
        message,
      )) as Record<string, unknown>;
    },
  }),
);

/**
 * The user's own sites. Their content scripts are registered at runtime rather
 * than declared in the manifest, so the extension's reach is exactly the list
 * the user can see and edit — and a site removed here loses its script too.
 *
 * The content script's built filename is read from the manifest instead of
 * being hard-coded: the bundler hashes it, and a stale path would register a
 * script that cannot load.
 */
function contentScriptPath(): string | null {
  return chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0] ?? null;
}

async function syncSites(): Promise<void> {
  const path = contentScriptPath();
  if (!path || !chrome.scripting) return;
  const sites = await loadRegisteredSites();
  await syncSiteScripts(
    sites.flatMap((site) => site.hosts),
    chrome.scripting,
    (host) => chrome.permissions.contains({ origins: [`https://${host}/*`] }),
    path,
  );
}

void syncSites();
// The side panel edits the list; the worker reacts rather than being told.
watchChromeKey('local', 'settings', () => void syncSites());
chrome.runtime.onStartup.addListener(() => void syncSites());

/**
 * The keyboard shortcut. The worker hears the key; the page has to act, so the
 * message is passed to the tab the user is looking at. A tab with no content
 * script — any page that is not a bridged site — simply does not answer, and
 * the failure is swallowed rather than logged as an error.
 */
chrome.commands?.onCommand.addListener((command) => {
  if (command !== FORK_COMMAND) return;
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id === undefined) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'command/fork' });
    } catch {
      // No content script on this page: nothing to fork, nothing to report.
    }
  })();
});
