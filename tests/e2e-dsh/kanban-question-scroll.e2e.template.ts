// Plugin-owned real-composition scenario. The runner copies this file into
// $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane runs.
//
// The isolated lane proves the scroll behavior of a real structured-question round in the
// actual host: a seeded round with a long page and a context-free page, keyboard reading,
// Next and Back on settled layouts, one ordinary submitted reply, and the compact fallback.
// It also records the measured conversation and control bounds so the embedded geometry
// that only the browser harness can produce is reported as a stand-in, not as a host fact.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import type { SessionId } from '@deepseek-ai/dsh-session';
import { launchWebScaffold, seedSession, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const SCROLL_FIXTURE = process.env.KANBAN_QUESTION_SCROLL_FIXTURE!;
const SCROLL_OVERRIDE = process.env.KANBAN_QUESTION_SCROLL_OVERRIDE!;
const EVIDENCE = join(KANBAN_ROOT, '.verification');
const FORM = '.kq-strip[aria-label="Questions from the agent"]';

/** One measured presentation fact, recorded for the report. */
interface MeasuredBounds {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly conversation: number;
  readonly strip: number;
  readonly panel: number;
  readonly body: number;
  readonly footer: { readonly top: number; readonly bottom: number };
  readonly surface: 'body' | 'panel' | 'fit';
  readonly cueVisible: boolean;
}

/** Poll one page fact until it holds, and fail with what the page shows when it never does. */
async function pollFor<T>(page: Page, label: string, read: () => T | Promise<T>, expected: T): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (await read() === expected) return;
    if (Date.now() >= deadline) {
      throw new Error(label + ': expected ' + JSON.stringify(expected) + '\n--- page ---\n' + (await page.locator('body').innerText().catch(() => '')).slice(0, 1500));
    }
    await page.waitForTimeout(200);
  }
}

const visible = async (target: Locator): Promise<void> => { await expect.poll(() => target.first().isVisible(), { timeout: 20_000 }).toBe(true); };
const attribute = async (target: Locator, name: string, value: string | null): Promise<void> => { await expect.poll(() => target.first().getAttribute(name), { timeout: 20_000 }).toBe(value); };
const count = async (target: Locator, value: number): Promise<void> => { await expect.poll(() => target.count(), { timeout: 20_000 }).toBe(value); };
const checked = async (target: Locator): Promise<void> => { await expect.poll(() => target.first().isChecked(), { timeout: 20_000 }).toBe(true); };

/** The focused element and the surface the round presents, read from the page. */
async function surfaceState(page: Page): Promise<{ tag: string; className: string; label: string | null; overflow: boolean; scrollTop: number; surface: string }> {
  return page.evaluate((form) => {
    const strip = document.querySelector(form);
    const panel = strip?.querySelector('.kq-panel') ?? null;
    const body = strip?.querySelector('.kq-scroll') ?? null;
    const scrolls = (node: Element | null) => node !== null
      && (getComputedStyle(node).overflowY === 'auto' || getComputedStyle(node).overflowY === 'scroll')
      && node.scrollHeight > node.clientHeight + 1;
    const active = document.activeElement as HTMLElement | null;
    return {
      tag: active?.tagName ?? '',
      className: String(active?.className ?? ''),
      label: active?.getAttribute('aria-label') ?? null,
      overflow: active !== null && active.scrollHeight > active.clientHeight + 1,
      scrollTop: active?.scrollTop ?? 0,
      surface: scrolls(panel) ? 'panel' : scrolls(body) ? 'body' : 'fit',
    };
  }, FORM);
}

/** Measure the round and the conversation container it actually lives in. */
async function measure(page: Page, options: { cue: boolean }): Promise<MeasuredBounds> {
  return page.evaluate(({ form, cueVisible }) => {
    const strip = document.querySelector(form) as HTMLElement | null;
    const panel = strip?.querySelector('.kq-panel') as HTMLElement | null;
    const body = strip?.querySelector('.kq-scroll') as HTMLElement | null;
    const footer = strip?.querySelector('.kq-footer') as HTMLElement | null;
    const conversation = document.querySelector('[data-conversation-scroll]') as HTMLElement | null;
    const scrolls = (node: Element | null) => node !== null
      && (getComputedStyle(node).overflowY === 'auto' || getComputedStyle(node).overflowY === 'scroll')
      && node.scrollHeight > node.clientHeight + 1;
    const footerBox = footer?.getBoundingClientRect();
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      conversation: conversation?.clientHeight ?? -1,
      strip: Math.round(strip?.getBoundingClientRect().height ?? -1),
      panel: Math.round(panel?.getBoundingClientRect().height ?? -1),
      body: Math.round(body?.getBoundingClientRect().height ?? -1),
      footer: { top: Math.round(footerBox?.top ?? -1), bottom: Math.round(footerBox?.bottom ?? -1) },
      surface: scrolls(panel) ? 'panel' : scrolls(body) ? 'body' : 'fit',
      cueVisible,
    } as MeasuredBounds;
  }, { form: FORM, cueVisible: options.cue });
}

async function openSeededChat(page: Page, scaffold: WebScaffold): Promise<SessionId> {
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd);
  const sessionId = await seedSession(scaffold, await readFile(SCROLL_FIXTURE, 'utf8'), 'kanban-question-scroll-chat');
  await scaffold.ctx.sessionController.rename({ sessionId, title: 'Scroll chat' });
  await workspace.attachSession(sessionId);
  await page.reload({ waitUntil: 'load' });
  await page.getByLabel('Sessions', { exact: true }).getByText('Scroll chat', { exact: true }).click();
  await pollFor(page, 'dock round', () => page.locator('form.kq-strip').count(), 1);
  return sessionId;
}

it('reads, navigates, and submits a long structured question in the real host', { timeout: 180_000 }, async () => {
  if (SCROLL_OVERRIDE === undefined) throw new Error('KANBAN_QUESTION_SCROLL_OVERRIDE is required');
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-question-scroll-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: SCROLL_OVERRIDE,
  });
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });
  browser = await chromium.launch();
  const page = await newEnglishPage(browser, 900);
  await mkdir(EVIDENCE, { recursive: true });
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  // The seeded conversation is opened at the default window width, where the host's sidebar
  // lists it, and only then narrowed to the measured desktop size.
  await openSeededChat(page, scaffold);
  await page.setViewportSize({ width: 1_000, height: 900 });
  await expect.poll(() => page.locator(FORM + ' .kq-panel').count(), { timeout: 20_000 }).toBe(1);

  const strip = page.locator(FORM);
  const body = strip.locator('.kq-scroll');
  const cue = strip.locator('.kq-cue');
  const header = strip.locator('.kq-header');
  await expect.poll(() => body.evaluate(element => element.scrollHeight > element.clientHeight + 1), { timeout: 20_000 }).toBe(true);
  // The docked body is the named surface the keyboard reaches, and the cue marks the
  // question that is still below it.
  await attribute(body, 'tabindex', '0');
  await attribute(body, 'aria-label', 'Question details');
  await visible(cue);
  await body.evaluate(element => { element.scrollTop = 0; });
  const docked = await measure(page, { cue: true });
  expect(docked.surface).toBe('body');
  await page.screenshot({ path: join(EVIDENCE, 'e2e-question-scroll-desktop.png') });

  // Reading forward from the header keeps the explanation in place.
  await header.focus();
  await page.keyboard.press('Tab');
  await expect.poll(() => page.evaluate(() => String((document.activeElement as HTMLElement | null)?.className ?? ''))).toBe('kq-scroll');
  const ring = await body.evaluate(element => ({ style: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }));
  expect(ring.style).not.toBe('none');
  expect(await cue.isVisible()).toBe(false);
  const conversationBefore = await page.evaluate(() => document.querySelector('[data-conversation-scroll]')?.scrollTop ?? -1);
  await page.keyboard.press('PageDown');
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.querySelector('[data-conversation-scroll]')?.scrollTop ?? -1)).toBe(conversationBefore);

  // Next opens the context-free page at its beginning with the heading focused, and Back
  // returns to the long page at the top of its own surface.
  await strip.getByRole('radio', { name: 'Local' }).check();
  await strip.getByRole('button', { name: 'Next', exact: true }).click();
  await visible(strip.getByRole('heading', { name: 'What constraint matters most here?' }));
  await pollFor(page, 'fitting page keeps the heading focused', async () => (await surfaceState(page)).className, 'kq-question');
  expect((await surfaceState(page)).surface).toBe('fit');
  await page.screenshot({ path: join(EVIDENCE, 'e2e-question-scroll-fitting-page.png') });
  await strip.getByRole('button', { name: 'Back', exact: true }).click();
  await visible(strip.getByRole('heading', { name: 'Which destination should we use?' }));
  const afterBack = await (async () => { await pollFor(page, 'overflowing page focuses its surface', async () => (await surfaceState(page)).className, 'kq-scroll'); return surfaceState(page); })();
  expect(afterBack.surface).toBe('body');
  expect(afterBack.scrollTop).toBe(0);
  await checked(strip.getByRole('radio', { name: 'Local' }));
  await page.screenshot({ path: join(EVIDENCE, 'e2e-question-scroll-back.png') });

  // A taller browser grows the conversation; the panel keeps answering to it, and the
  // measured bounds are recorded so the embedded 520 case is reported as a stand-in.
  await page.setViewportSize({ width: 1_000, height: 1_200 });
  await expect.poll(async () => (await measure(page, { cue: true })).conversation, { timeout: 10_000 }).toBeGreaterThan(docked.conversation);
  const tall = await measure(page, { cue: await cue.isVisible() });
  expect(tall.footer.bottom).toBeLessThanOrEqual(tall.conversation + tall.viewport.height);
  const tap: MeasuredBounds[] = [docked, tall];
  await writeFile(join(EVIDENCE, 'e2e-question-scroll-bounds.json'), JSON.stringify({
    note: 'Measured in the isolated DSH host. The 520 px embedded conversation is produced by the plugin browser harness (stand-in); these bounds corroborate that the strip answers to its own conversation container at both heights.',
    bounds: tap,
  }, null, 2) + '\n');

  // The compact fallback keeps one active scroll surface and its footer stays usable.
  await page.setViewportSize({ width: 360, height: 200 });
  await expect.poll(() => page.locator('.kq-panel[tabindex="0"]').count(), { timeout: 20_000 }).toBe(1);
  await expect.poll(async () => (await surfaceState(page)).surface, { timeout: 10_000 }).toBe('panel');
  const compactPanel = page.locator(FORM + ' .kq-panel');
  await compactPanel.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const next = strip.getByRole('button', { name: 'Next', exact: true });
  const nextBox = (await next.boundingBox())!;
  const headerBox = (await header.boundingBox())!;
  expect(nextBox.y + nextBox.height / 2).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  await next.click();
  await visible(strip.getByRole('heading', { name: 'What constraint matters most here?' }));
  await page.screenshot({ path: join(EVIDENCE, 'e2e-question-scroll-compact.png') });

  // One ordinary submitted reply leaves the dock and appears in the conversation.
  await page.setViewportSize({ width: 1_000, height: 900 });
  await strip.getByRole('textbox', { name: 'Your answer' }).fill('Scroll answer submitted.');
  await strip.getByRole('button', { name: 'Next', exact: true }).click();
  await strip.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect.poll(async () => (await page.getByText('Scroll answer submitted.').count()) > 0, { timeout: 20_000 }).toBe(true);
  await expect.poll(() => page.getByText('Answer received.').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await pollFor(page, 'the answered round leaves the dock', () => page.locator('form.kq-strip').count(), 0);
  await page.screenshot({ path: join(EVIDENCE, 'e2e-question-scroll-submitted.png') });
});