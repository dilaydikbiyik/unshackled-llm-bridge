import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { Page } from '@playwright/test';
import { expect, forkFrom, test } from './extension';

/**
 * The archive as something that can be filled, emptied and moved — driven in
 * the built extension, against its real service worker and database.
 */
const panelUrl = (id: string) => `chrome-extension://${id}/src/views/sidepanel/index.html`;

async function openArchive(page: Page, extensionId: string): Promise<void> {
  await page.goto(panelUrl(extensionId));
  await page.locator('#archive-toggle').check();
  await expect(page.locator('#archive-search')).toBeVisible();
}

const claudeChat = (i: number) => ({
  uuid: `claude-uuid-${String(i)}`,
  name: `Imported ${String(i)}`,
  created_at: new Date(Date.UTC(2024, 0, 1) + i * 60_000).toISOString(),
  updated_at: new Date(Date.UTC(2024, 0, 1) + i * 60_000).toISOString(),
  chat_messages: [
    { sender: 'human', text: `Question number ${String(i)}.` },
    { sender: 'assistant', text: `Reply ${String(i)}. ${'Filler text. '.repeat(40)}` },
  ],
});

const exportZip = (count: number) => ({
  name: 'claude-export.zip',
  mimeType: 'application/zip',
  buffer: Buffer.from(
    zipSync({ 'conversations.json': strToU8(JSON.stringify(Array.from({ length: count }, (_, i) => claudeChat(i)))) }),
  ),
});

test('a provider export is imported, searched to its oldest entry, exported and restored', async ({
  context,
  extensionId,
}) => {
  const panel = await context.newPage();
  await openArchive(panel, extensionId);
  const status = panel.locator('#archive-status');

  await panel.locator('#archive-import-file').setInputFiles(exportZip(1200));
  await expect(status).toContainText('1200', { timeout: 20_000 });
  await expect(panel.locator('#archive-import')).toBeEnabled({ timeout: 20_000 });

  // The oldest of them, far beyond what the search used to read.
  await panel.locator('#archive-search').fill('question number 0.');
  await expect(panel.locator('#archive-results .archive-title')).toHaveText(['Imported 0']);

  const [download] = await Promise.all([
    panel.waitForEvent('download'),
    panel.locator('#archive-export-all').click(),
  ]);
  const zip = new Uint8Array(readFileSync(await download.path()));
  const files = unzipSync(zip);
  expect(Object.keys(files)).toHaveLength(1201);
  expect(strFromU8(files['claude/imported-7.md']!)).toContain('Question number 7.');

  // Deleted, then brought back from the file that was just written.
  const row = panel.locator('.archive-item').first();
  await row.locator('.archive-delete').click();
  await row.locator('.archive-delete').click();
  await expect(panel.locator('.archive-item')).toHaveCount(0);
  await panel.locator('#archive-import-file').setInputFiles({
    name: 'backup.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zip),
  });
  await expect(panel.locator('#archive-results .archive-title')).toHaveText(['Imported 0'], { timeout: 20_000 });
  await expect(status).toContainText('1199');
});

test('an archived conversation continues on another platform', async ({ context, extensionId }) => {
  const panel = await context.newPage();
  await openArchive(panel, extensionId);
  await panel.locator('#archive-import-file').setInputFiles(exportZip(1));
  await expect(panel.locator('.archive-item')).toHaveCount(1);

  const before = context.pages().length;
  await panel.locator('.archive-continue').selectOption('chatgpt');
  await expect.poll(() => context.pages().length).toBe(before + 1);

  // The tab the extension opens cannot be routed, so the target is loaded anew.
  const target = await context.newPage();
  await target.goto('https://chatgpt.com/');
  await expect(target.locator('[contenteditable="true"]').first()).toContainText(/Claude/, { timeout: 15_000 });
  expect(await target.evaluate(() => (window as { __sendClicks?: number }).__sendClicks ?? 0)).toBe(0);
});

test('PDF opens a printable page that holds the conversation', async ({ context, extensionId }) => {
  await context.addInitScript(() => {
    window.print = () => document.documentElement.setAttribute('data-printed', 'yes');
  });
  const panel = await context.newPage();
  await openArchive(panel, extensionId);
  await panel.locator('#archive-import-file').setInputFiles(exportZip(1));
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    panel.locator('[data-export="pdf"]').first().click(),
  ]);
  await expect(page.locator('h1')).toHaveText('Imported 0');
  await expect(page.locator('body')).toContainText('Question number 0.');
  await expect(page.locator('html[data-printed="yes"]')).toBeAttached();
});

test('only the ticked messages are transferred', async ({ context }) => {
  const chat = await context.newPage();
  await chat.goto('https://chatgpt.com/c/pick-1');
  await forkFrom(chat.locator('[data-content-search-unit-key$=":assistant"]'));
  const dialog = chat.locator('#ulb-fork-dialog-host');
  await dialog.locator('#delivery').selectOption('inline');
  await dialog.locator('#scope').selectOption('selected');
  const preview = dialog.locator('#preview');
  await expect(preview).toHaveValue(/role="assistant"/);
  await dialog.locator('#pick-none').click();
  await expect(dialog.locator('#transfer')).toBeDisabled();
  await dialog.locator('.pick').first().check();
  await expect(preview).toHaveValue(/role="user"/);
  await expect(preview).not.toHaveValue(/role="assistant"/);
  await expect(dialog.locator('#transfer')).toBeEnabled();
});
