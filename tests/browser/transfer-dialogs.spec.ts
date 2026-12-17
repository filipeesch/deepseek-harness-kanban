import { build } from 'esbuild';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { decodeTransferExportQuery } from '../../src/shared/transfer-routes.js';

/**
 * The Hub transfer dialogs in a real browser: the fixed configuration height with
 * an internal scroll region, the real file chooser, upload, and download adapters,
 * and light and dark captures under .verification/.
 *
 * The shared harness is built by a fixed script, so this spec bundles its own entry
 * (transfer-harness.tsx) and serves it from a small HTTP server that also plays the
 * host's two transfer routes. Nothing here touches the owner's profile.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(HERE, '.tmp');
const OUT = path.resolve('.verification');

let server: Server;
let origin = '';
const uploads: Array<{ bytes: number; contentType: string | undefined }> = [];
const exports: string[] = [];

async function body(request: IncomingMessage): Promise<number> {
  let total = 0;
  for await (const chunk of request) total += (chunk as Buffer).length;
  return total;
}

test.beforeAll(async () => {
  await mkdir(OUT, { recursive: true });
  await mkdir(TMP, { recursive: true });
  await build({
    entryPoints: [path.join(HERE, 'transfer-harness.tsx')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', jsx: 'automatic',
    outfile: path.join(TMP, 'transfer-harness.js'), logLevel: 'silent', loader: { '.css': 'text' },
  });
  await writeFile(path.join(TMP, 'transfer.html'), '<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{margin:0;height:100%;min-height:800px}body{font:13px system-ui,sans-serif}</style></head><body><div id="root"></div><script src="./transfer-harness.js"></script></body></html>');
  server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api/kanban/hub-import' && request.method === 'POST') {
        const bytes = await body(request);
        uploads.push({ bytes, contentType: request.headers['content-type'] });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ uploadId: 'upload-harness', bytes }));
        return;
      }
      if (url.pathname === '/api/kanban/hub-export') {
        exports.push(url.search);
        response.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="kanban-hub-harness-hub.zip"' });
        response.end(Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]));
        return;
      }
      const file = path.join(TMP, path.basename(url.pathname));
      try {
        const content = await readFile(file);
        response.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html' });
        response.end(content);
      } catch { response.writeHead(404); response.end(); }
    })();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port);
});

test.afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

const topTabs = (page: Page) => page.getByRole('tablist', { name: 'Configuration sections', exact: true });
const configuration = (page: Page) => page.getByRole('dialog', { name: 'Kanban configuration' });

async function open(page: Page, variant = 'warnings'): Promise<void> {
  await page.goto(origin + '/transfer.html?variant=' + variant);
  await topTabs(page).getByRole('tab', { name: 'Boards' }).click();
}

async function toDark(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe('');
}

/** The dialog keeps the configuration height, scrolls inside, and keeps its actions on screen. */
async function expectFixedLayout(page: Page, dialog: Locator, configurationHeight: number): Promise<void> {
  const box = (await dialog.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(Math.abs(Math.round(box.height) - Math.round(configurationHeight))).toBeLessThanOrEqual(1);
  expect(box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  const metrics = await dialog.evaluate(node => {
    const panel = node.querySelector<HTMLElement>('.kb-panel')!;
    return { dialogOverflow: node.scrollHeight - node.clientHeight, panelScrolls: panel.scrollHeight > panel.clientHeight, panelWide: panel.scrollWidth - panel.clientWidth };
  });
  // The dialog itself never grows or scrolls; the panel carries the scroll.
  expect(metrics.dialogOverflow).toBeLessThanOrEqual(1);
  expect(metrics.panelWide).toBeLessThanOrEqual(1);
  const actions = dialog.locator('.kb-actions-split');
  const actionsBox = (await actions.boundingBox())!;
  expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(box.y + box.height + 1);
  expect(actionsBox.y).toBeGreaterThanOrEqual(box.y);
}

async function prepareExport(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('radio', { name: 'Configuration and tasks' }).first().click();
  await dialog.getByRole('button', { name: 'Prepare export' }).click();
  await dialog.getByRole('group', { name: 'Estimated size' }).waitFor();
}

for (const viewport of [{ width: 1280, height: 900 }, { width: 480, height: 800 }]) {
  const tag = String(viewport.width);

  test('export dialog keeps the fixed height with an internal scroll at ' + tag, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light' });
    await open(page);
    const height = (await configuration(page).boundingBox())!.height;
    await page.getByRole('button', { name: 'Export hub' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export hub' });
    await dialog.waitFor();
    await expectFixedLayout(page, dialog, height);
    await prepareExport(page, dialog);
    await expect(dialog.getByRole('group', { name: 'Conversations are not encrypted' })).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Uncommitted changes stay behind' })).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Plans left out' })).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Content the archive cannot carry' })).toBeVisible();
    await expectFixedLayout(page, dialog, height);
    // The prepared state is longer than the panel, so it must scroll inside.
    expect(await dialog.locator('.kb-panel').evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await dialog.getByRole('group', { name: 'Estimated size' }).scrollIntoViewIfNeeded();
    // The warning sits inside an amber notice. Its text must read on that background in this theme, which is what the
    // contrast ratio measures: the colors are read from the page, not assumed, and the same check runs again in dark.
    await expectReadableWarning(dialog);
    await page.screenshot({ path: path.join(OUT, 'transfer-export-prepared-' + tag + '-light.png') });
    await toDark(page);
    await dialog.getByRole('group', { name: 'Conversations are not encrypted' }).scrollIntoViewIfNeeded();
    await expectReadableWarning(dialog);
    await page.screenshot({ path: path.join(OUT, 'transfer-export-prepared-' + tag + '-dark.png') });
  });

  test('import dialog keeps the fixed height with an internal scroll at ' + tag, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light' });
    await open(page);
    const height = (await configuration(page).boundingBox())!.height;
    await page.getByRole('button', { name: 'Import hub' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import hub' });
    await dialog.waitFor();
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: /Choose file/ }).click();
    await (await chooser).setFiles({ name: 'hub.zip', mimeType: 'application/zip', buffer: Buffer.from([0x50, 0x4b, 3, 4, 1, 2, 3, 4]) });
    await expect(dialog.getByText(/Exported from/)).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'Projects' })).toBeVisible();
    await expectFixedLayout(page, dialog, height);
    expect(await dialog.locator('.kb-panel').evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
    await page.screenshot({ path: path.join(OUT, 'transfer-import-plan-' + tag + '-light.png') });
    await dialog.getByRole('region', { name: 'Projects' }).scrollIntoViewIfNeeded();
    await toDark(page);
    await page.screenshot({ path: path.join(OUT, 'transfer-import-plan-' + tag + '-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
    await dialog.getByRole('button', { name: 'Adopt Web storefront from a folder' }).click();
    await dialog.getByRole('textbox', { name: 'Folder for Web storefront' }).fill('/work/web');
    await dialog.getByRole('button', { name: 'Ignore Documentation site with a long project name' }).click();
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(dialog.getByRole('status', { name: 'Import result' })).toBeVisible();
    // The import has run: the result is the end of the dialog, so no disabled Import button is left beside Close.
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await expectFixedLayout(page, dialog, height);
    await dialog.getByRole('status', { name: 'Import result' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, 'transfer-import-result-' + tag + '-light.png') });
    await toDark(page);
    await page.screenshot({ path: path.join(OUT, 'transfer-import-result-' + tag + '-dark.png') });
    const commands = await page.evaluate(() => (window as unknown as { __transferCommands: unknown[] }).__transferCommands);
    expect(commands).toEqual([expect.objectContaining({
      type: 'hub.transfer.import', uploadId: 'upload-harness',
      projects: [{ key: 'web', action: 'adopt', path: '/work/web' }, { key: 'docs-site', action: 'ignore' }],
    })]);
  });
}

test('uploads the chosen file as the request body through the real adapter', async ({ page }) => {
  uploads.length = 0;
  await open(page);
  await page.getByRole('button', { name: 'Import hub' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import hub' });
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Choose file/ }).click();
  await (await chooser).setFiles({ name: 'hub.zip', mimeType: 'application/zip', buffer: Buffer.alloc(5000, 7) });
  await expect(dialog.getByText(/Exported from/)).toBeVisible();
  expect(uploads).toEqual([{ bytes: 5000, contentType: 'application/octet-stream' }]);
});

test('downloads the archive from the encoded export route', async ({ page }) => {
  exports.length = 0;
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, 'clean');
  await page.getByRole('button', { name: 'Export hub' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export hub' });
  await prepareExport(page, dialog);
  await dialog.getByRole('group', { name: 'Conversations are not encrypted' }).getByRole('checkbox').check();
  await expect(dialog.getByRole('button', { name: 'Download archive' })).toBeEnabled();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download archive' }).click();
  expect((await download).suggestedFilename()).toBe('kanban-hub-harness-hub.zip');
  expect(exports).toHaveLength(1);
  const decoded = decodeTransferExportQuery(new URLSearchParams(exports[0]));
  expect(decoded.ok).toBe(true);
  if (decoded.ok) {
    expect(decoded.value.boards.find(entry => entry.boardId === 'board')?.level).toBe('tasks');
    expect(decoded.value.categories).toEqual({ conversations: true, attachments: true, code: true });
  }
  await expect(dialog.getByText(/The archive was written/)).toBeVisible();
});

test('lists active tasks and keeps the download unavailable', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, 'active');
  await page.getByRole('button', { name: 'Export hub' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export hub' });
  await prepareExport(page, dialog);
  const refusal = dialog.getByRole('alert', { name: 'Active tasks block this export' });
  await expect(refusal).toBeVisible();
  await expect(refusal.getByRole('button', { name: 'Check again' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Download archive' })).toBeDisabled();
  await page.screenshot({ path: path.join(OUT, 'transfer-export-active-light.png') });
});
/** WCAG contrast ratio of the warning text against the first opaque background above it. */
async function expectReadableWarning(dialog: Locator): Promise<void> {
  const ratio = await dialog.locator('.kb-notice .kb-warning').first().evaluate((node: Element) => {
    const parse = (value: string): [number, number, number, number] => {
      const m = value.match(/rgba?\(([^)]+)\)|color\(srgb ([^)]+)\)/);
      if (m === null) return [0, 0, 0, 1];
      if (m[2] !== undefined) { const [r, g, b, a] = m[2].split(/[ /]+/).map(Number); return [r! * 255, g! * 255, b! * 255, a ?? 1]; }
      const [r, g, b, a] = m[1]!.split(/[ ,/]+/).map(Number);
      return [r!, g!, b!, a ?? 1];
    };
    const lum = ([r, g, b]: number[]): number => { const f = (c: number): number => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
    let background: [number, number, number, number] = [255, 255, 255, 1];
    for (let el: Element | null = node; el !== null; el = el.parentElement) {
      const color = parse(getComputedStyle(el).backgroundColor);
      if (color[3] > 0.9) { background = color; break; }
    }
    const text = parse(getComputedStyle(node).color);
    const [hi, lo] = [Math.max(lum(text), lum(background)), Math.min(lum(text), lum(background))];
    return (hi + 0.05) / (lo + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

