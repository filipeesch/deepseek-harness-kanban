import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectLegible } from './contrast.js';

const HARNESS = new URL('./.tmp/index.html', import.meta.url).href;
const OUT = path.resolve('.verification');
const QUESTION = '.kq-strip[aria-label="Questions from the agent"]';
const GATE = '.kq-strip[aria-label="Decision needed"]';
const BODY = '.kq-scroll';

interface Box { x: number; y: number; width: number; height: number }
interface Focused { className: string; label: string | null; tag: string; scrollTop: number; strip: string | null; overflow: boolean }

async function box(page: Page, selector: string): Promise<Box> {
  const found = await page.locator(selector).first().boundingBox();
  if (found === null) throw new Error('No bounding box for ' + selector);
  return found;
}
async function open(page: Page, query: string): Promise<void> {
  await page.goto(HARNESS + '?scenario=decision&theme=host' + query);
  // The seat measures the strip before its first paint; wait for that measurement so the
  // geometry assertions never read the pre-measurement fallback.
  const measured = () => page.locator('[data-kb-dock-strip]').first().evaluate(element =>
    getComputedStyle(element).getPropertyValue('--kb-dock-budget').trim() !== '' || element.hasAttribute('data-kb-dock-cramped'));
  await expect.poll(measured, { timeout: 5_000 }).toBe(true);
}
async function focusOf(page: Page): Promise<Focused | null> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active === null || active === document.body) return null;
    return {
      className: active.className,
      label: active.getAttribute('aria-label'),
      tag: active.tagName,
      scrollTop: active.scrollTop,
      strip: active.closest('.kq-strip')?.getAttribute('aria-label') ?? null,
      overflow: active.scrollHeight > active.clientHeight,
    };
  });
}
async function capture(page: Page, name: string): Promise<void> {
  await mkdir(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, name) });
}

test('a host dock wrapper that creates no box still bounds the strips', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  // A host slot wrapper with display: contents keeps its entries as flex items of the
  // composer stack without being their DOM parent. The seat must still see them.
  await open(page, '&dcontext=long&nested=1');
  const budget = await page.locator('[data-kb-dock-strip]').first().evaluate(element => getComputedStyle(element).getPropertyValue('--kb-dock-budget').trim());
  expect(budget).not.toBe('');
  expect(Number.parseFloat(budget)).toBeGreaterThan(0);
  const body = page.locator(GATE + ' ' + BODY);
  expect(await body.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
  await expect(body).toHaveAttribute('tabindex', '0');
  await expect(page.locator(GATE + ' .kq-cue')).toBeVisible();
  // The answer controls stay reachable at the end of the explanation.
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(page.getByRole('heading', { name: 'How should this proceed?' })).toBeInViewport();
  await page.getByRole('radio', { name: 'Ship it' }).check();
  await page.getByRole('button', { name: 'Confirm choice' }).click();
  await expect(page.locator(GATE).getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await page.locator(GATE).getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('the dock shows More below only while the question is below the body', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page, '&dcontext=long');
  const body = page.locator(GATE + ' ' + BODY);
  const cue = page.locator(GATE + ' .kq-cue');
  // The explanation is longer than the body the seat can spare.
  expect(await body.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
  await expect(cue).toBeVisible();
  await expect(cue).toHaveText('More below');
  // The cue is chrome: it takes no focus, no pointer, and no place in the accessibility tree.
  expect(await cue.evaluate(element => ({ tabIndex: element.tabIndex, pointer: getComputedStyle(element).pointerEvents, hidden: element.getAttribute('aria-hidden') })))
    .toEqual({ tabIndex: -1, pointer: 'none', hidden: 'true' });
  const cueBox = await cue.boundingBox();
  const bodyBox = await box(page, GATE + ' ' + BODY);
  const footerBox = await box(page, GATE + ' .kq-footer');
  // It sits at the body's lower edge, and a pointer there reaches the body, not the cue.
  expect(cueBox!.y + cueBox!.height).toBeLessThanOrEqual(bodyBox.y + bodyBox.height + 1);
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.kq-cue') !== null, { x: cueBox!.x + cueBox!.width / 2, y: cueBox!.y + cueBox!.height / 2 });
  expect(hit).toBe(false);

  // Part of the way through, the question is still below: the cue stays.
  await body.evaluate(element => { element.scrollTop = 60; });
  await expect(cue).toBeVisible();
  // At the end, the question is in view and nothing is left to scroll: the cue goes, and
  // neither the body nor the footer moved to make room for it.
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(cue).toBeHidden();
  const movedBody = await box(page, GATE + ' ' + BODY);
  const movedFooter = await box(page, GATE + ' .kq-footer');
  expect(Math.abs(movedBody.height - bodyBox.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(movedBody.y - bodyBox.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(movedFooter.y - footerBox.y)).toBeLessThanOrEqual(1);
  // Scrolling back to the beginning brings it back.
  await body.evaluate(element => { element.scrollTop = 0; });
  await expect(cue).toBeVisible();
});

test('the overflowing body is keyboard-reachable before any answer control', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page, '&dcontext=long');
  const body = page.locator(GATE + ' ' + BODY);
  const cue = page.locator(GATE + ' .kq-cue');
  // The surface is named and ordered before the choices.
  await expect(body).toHaveAttribute('role', 'group');
  await expect(body).toHaveAttribute('aria-label', 'Decision details');
  await expect(body).toHaveAttribute('tabindex', '0');
  await page.locator(GATE + ' .kq-header').focus();
  await page.keyboard.press('Tab');
  const focused = await focusOf(page);
  expect(focused?.className).toBe('kq-scroll');
  expect(focused?.label).toBe('Decision details');
  // A visible focus treatment, and the cue yields to it instead of covering it.
  const ring = await body.evaluate(element => ({ style: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }));
  expect(ring.style).not.toBe('none');
  expect(Number.parseFloat(ring.width)).toBeGreaterThanOrEqual(1);
  await expect(cue).toBeHidden();
  await capture(page, 'decision-context-keyboard-focus-1000.png');
  // Native keyboard scrolling: no keys are bound by the product.
  await page.keyboard.press('PageDown');
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  // The next Tab stops at an answer control, not at the footer.
  await page.keyboard.press('Tab');
  const next = await focusOf(page);
  expect(next?.tag).toBe('INPUT');
  await expect(page.getByRole('radio', { name: 'Ship it' })).toBeFocused();
  await capture(page, 'decision-context-keyboard-answer-1000.png');
});

test('Next and Back open an overflowing page at its beginning on its own scroller', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 });
  // One short gate and a two-page round with a long explanation, so the question round
  // keeps its docked body and the pages are the only thing that changes.
  await open(page, '&question=1&qcontext=long&qpages=2&dcontext=none');
  const question = page.locator(QUESTION);
  await expect(question.locator('.kq-question')).toContainText('Which storage should we use?');
  const firstBody = question.locator(BODY);
  expect(await firstBody.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
  await question.getByRole('radio', { name: 'Local' }).check();
  await question.getByRole('button', { name: 'Next' }).click();
  await expect(question.locator('.kq-question')).toContainText('Follow-up page 2');
  // The page opens at its beginning, on the surface that scrolls, inside the round. The
  // seat re-measures the destination, so the focus request resolves once its geometry
  // settles instead of against the departing page.
  const settled = async (overflow: boolean) => {
    await expect.poll(async () => {
      const focused = await focusOf(page);
      return focused === null ? null : { strip: focused.strip, overflow: focused.overflow, scrollTop: focused.scrollTop };
    }, { timeout: 10_000 }).toEqual({ strip: 'Questions from the agent', overflow, scrollTop: 0 });
  };
  await settled(true);
  // The retained answer survives the trip in both directions.
  await question.getByRole('button', { name: 'Back' }).click();
  await expect(question.locator('.kq-question')).toContainText('Which storage should we use?');
  await expect(question.getByRole('radio', { name: 'Local' })).toBeChecked();
  await settled(true);
  // A page that fits keeps the heading as its focus target instead of adding a tab stop.
  await open(page, '&question=1&qcontext=short&qpages=2');
  const shortQuestion = page.locator(QUESTION);
  await shortQuestion.getByRole('radio', { name: 'Local' }).check();
  await shortQuestion.getByRole('button', { name: 'Next' }).click();
  await expect(shortQuestion.locator('.kq-question')).toContainText('Follow-up page 2');
  await expect.poll(async () => (await focusOf(page))?.className, { timeout: 10_000 }).toBe('kq-question');
  await expect(shortQuestion.locator(BODY)).not.toHaveAttribute('tabindex', '0');
  await expect(shortQuestion.locator('.kq-panel')).not.toHaveAttribute('tabindex', '0');
});

test('a short page and a page without context add neither a cue nor a tab stop', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page, '&dcontext=short');
  await expect(page.locator(GATE + ' .kq-context')).toBeVisible();
  expect(await page.locator(GATE + ' ' + BODY).evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(false);
  await expect(page.locator(GATE + ' ' + BODY)).not.toHaveAttribute('tabindex', '0');
  await expect(page.locator(GATE + ' .kq-cue')).toBeHidden();

  await open(page, '&dcontext=none');
  // No empty explanation block, and no chrome invented for the missing field.
  await expect(page.locator(GATE + ' .kq-context')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'How should this proceed?' })).toBeVisible();
  await expect(page.locator(GATE + ' ' + BODY)).not.toHaveAttribute('tabindex', '0');
  await expect(page.locator(GATE + ' .kq-cue')).toBeHidden();
  await capture(page, 'decision-context-none-1000.png');
});

test('an embedded conversation bounds the body and keeps both ends reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  // A 520 px tall chat inside a taller browser: the body answers to the chat, not the window.
  await open(page, '&dcontext=long&embed=520&composer=96');
  const conversation = await box(page, '[data-scroll-body]');
  expect(conversation.height).toBeLessThanOrEqual(531);
  const body = page.locator(GATE + ' ' + BODY);
  const header = await box(page, GATE + ' .kq-header-row');
  const footer = await box(page, GATE + ' .kq-footer');
  expect(header.y).toBeGreaterThanOrEqual(conversation.y - 1);
  expect(footer.y + footer.height).toBeLessThanOrEqual(conversation.y + conversation.height + 1);
  await expect(page.locator(GATE + ' .kq-cue')).toBeVisible();
  // The wheel reads the explanation inside the body without moving the transcript or the page.
  await body.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.querySelector('[data-scroll-body]')?.scrollTop ?? -1)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await capture(page, 'decision-context-embed-520.png');
  // The end of the explanation and the question are reachable on the same surface.
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(page.getByRole('heading', { name: 'How should this proceed?' })).toBeInViewport();
  await expect(page.locator(GATE + ' .kq-cue')).toBeHidden();
  // The gate is still answerable here.
  await page.getByRole('radio', { name: 'Ship it' }).check();
  await page.getByRole('button', { name: 'Confirm choice' }).click();
  await expect(page.locator(GATE).getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await page.locator(GATE).getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('a compact overlay keeps the explanation in the panel and adds no cue', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await open(page, '&dcontext=long&question=1&qcontext=long&composer=400&offset=40');
  await expect(page.locator('[data-kb-dock-cramped]')).toHaveCount(2);
  // The cue belongs to the ordinary dock, not to this presentation.
  await expect(page.locator('.kq-cue:visible')).toHaveCount(0);
  const panel = page.locator(GATE + ' .kq-panel');
  // The panel below the pinned header is the one fallback surface, and it is what the
  // keyboard gets.
  expect(await panel.evaluate(element => getComputedStyle(element).overflowY)).toBe('auto');
  expect(await panel.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
  await expect(panel).toHaveAttribute('tabindex', '0');
  await expect(panel).toHaveAttribute('aria-label', 'Decision details');
  await expect(page.locator(GATE)).not.toHaveAttribute('tabindex', '0');
  await expect(page.locator(GATE + ' ' + BODY)).not.toHaveAttribute('tabindex', '0');
  // Native keyboard scrolling reaches the last control, which stays answerable.
  await panel.focus();
  await page.keyboard.press('End');
  await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('radio', { name: 'Ship it' }).check();
  await page.getByRole('button', { name: 'Confirm choice' }).click();
  await expect(page.locator(GATE).getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await page.locator(GATE).getByRole('button', { name: 'Cancel', exact: true }).click();
  await capture(page, 'decision-context-compact-360.png');
});

test('a launcher fallback scrolls its panel as one surface without a cue', async ({ page }) => {
  // A conversation too shallow for a usable panel stacks compact launchers instead.
  await page.setViewportSize({ width: 360, height: 200 });
  await open(page, '&dcontext=long&question=1&qcontext=long&composer=400');
  await expect(page.locator('[data-kb-dock-launcher]')).toHaveCount(2);
  await expect(page.locator('.kq-cue:visible')).toHaveCount(0);
  const active = page.locator('[data-kb-dock-launcher][data-kb-dock-active="true"]');
  const panel = active.locator(GATE + ' .kq-panel');
  // The panel below the header is the surface here, so it carries the tab stop and the
  // body does not.
  expect(await panel.evaluate(element => getComputedStyle(element).overflowY)).toBe('auto');
  expect(await panel.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
  await expect(panel).toHaveAttribute('tabindex', '0');
  await expect(active.locator(GATE + ' ' + BODY)).not.toHaveAttribute('tabindex', '0');
  await panel.focus();
  await page.keyboard.press('End');
  await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await active.getByRole('radio', { name: 'Ship it' }).check();
  await active.getByRole('button', { name: 'Confirm choice' }).click();
  await expect(active.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await active.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('captures the approved scroll states in both appearances', async ({ page }) => {
  await mkdir(OUT, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The narrow conversation: the cue, the overflowing body, and the keyboard focus.
    await page.setViewportSize({ width: 360, height: 640 });
    await open(page, '&dcontext=long&composer=96');
    await expect(page.locator(GATE + ' .kq-cue')).toBeVisible();
    await capture(page, 'decision-context-360-' + scheme + '.png');
    await page.locator(GATE + ' ' + BODY).evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(page.locator(GATE + ' .kq-cue')).toBeHidden();
    await capture(page, 'decision-context-360-' + scheme + '-scrolled.png');
    // A short page that fits, in the same appearance.
    await open(page, '&dcontext=short&composer=96');
    await expect(page.locator(GATE + ' .kq-cue')).toBeHidden();
    await capture(page, 'decision-context-short-360-' + scheme + '.png');
  }
  // The desktop state of the approved reference: the cue at the body's lower edge.
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page, '&dcontext=long');
  await expect(page.locator(GATE + ' .kq-cue')).toBeVisible();
  await capture(page, 'decision-context-desktop-1000.png');
});
test('forward Tab in a compact presentation reaches the named scroll panel before the answers', async ({ page }) => {
  for (const compact of [
    // A tight strip and the compact launcher, the two presentations the reviewer measured.
    { width: 360, height: 420, query: '&dcontext=long&composer=290' },
    { width: 360, height: 200, query: '&dcontext=long&question=1&qcontext=short&composer=400' },
  ]) {
    await page.setViewportSize({ width: compact.width, height: compact.height });
    await open(page, compact.query);
    const gate = page.locator(GATE);
    const panel = gate.locator('.kq-panel');
    const header = gate.locator('.kq-header');
    const transcript = await page.evaluate(() => ({ scroller: document.querySelector('[data-scroll-body]')?.scrollTop ?? -1, window: window.scrollY }));
    // The panel is the tab stop in this presentation, so it is in the order before the answers.
    await expect(panel).toHaveAttribute('tabindex', '0');
    // Reading forward from the header must reach the scrolling panel, not skip it.
    await header.focus();
    await page.keyboard.press('Tab');
    const focused = await focusOf(page);
    expect(focused?.className).toBe('kq-panel');
    expect(focused?.label).toBe('Decision details');
    expect(focused?.overflow).toBe(true);
    const ring = await panel.evaluate(element => ({ style: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }));
    expect(ring.style).not.toBe('none');
    expect(Number.parseFloat(ring.width)).toBeGreaterThanOrEqual(1);
    // Native keys move that surface, never the conversation or the page.
    await page.keyboard.press('PageDown');
    await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.querySelector('[data-scroll-body]')?.scrollTop ?? -1)).toBe(transcript.scroller);
    expect(await page.evaluate(() => window.scrollY)).toBe(transcript.window);
    // The next stop is the first answer control.
    await page.keyboard.press('Tab');
    expect((await focusOf(page))?.tag).toBe('INPUT');
  }
});

test('the cue follows a round that was collapsed and reopened', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 });
  await open(page, '&question=1&qcontext=long&dcontext=none&rounds=2');
  const second = page.locator(QUESTION).nth(1);
  // A round that starts collapsed has no body to observe until it is opened.
  await second.locator('.kq-header').click();
  await expect(second.locator('.kq-panel')).toHaveCount(1);
  const body = second.locator(BODY);
  const cue = second.locator('.kq-cue');
  await body.evaluate(element => { element.scrollTop = 0; });
  await expect(cue).toBeVisible();
  // The expanded round can show its cue before the seat finishes allocating the
  // two strips. Compare geometry only after the footer fits the conversation.
  const footer = second.locator('.kq-footer');
  await expect.poll(async () => {
    const conversation = (await page.locator('[data-scroll-body]').boundingBox())!;
    const footerBox = (await footer.boundingBox())!;
    return footerBox.y + footerBox.height - (conversation.y + conversation.height);
  }).toBeLessThanOrEqual(1);
  await body.hover();
  const bodyBox = (await body.boundingBox())!;
  const footerBox = (await footer.boundingBox())!;
  // Wheel until the heading first enters view, before the end of the explanation.
  for (let step = 0; step < 60; step += 1) {
    const headingInView = await second.evaluate(element => {
      const bodyElement = element.querySelector('.kq-scroll');
      const headingElement = element.querySelector('.kq-question');
      if (bodyElement === null || headingElement === null) return false;
      return headingElement.getBoundingClientRect().top < bodyElement.getBoundingClientRect().bottom - 1;
    });
    if (headingInView) break;
    await page.mouse.wheel(0, 90);
  }
  await expect(cue).toBeHidden();
  // The body and footer keep their bounds: the cue reserved nothing.
  expect(Math.abs((await body.boundingBox())!.height - bodyBox.height)).toBeLessThanOrEqual(1);
  expect(Math.abs((await second.locator('.kq-footer').boundingBox())!.y - footerBox.y)).toBeLessThanOrEqual(1);
  // It stays hidden at zero remaining and returns at the top.
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(cue).toBeHidden();
  await body.evaluate(element => { element.scrollTop = 0; });
  await expect(cue).toBeVisible();
});

test('a settled fitting page keeps its heading focused and its body unnamed', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 });
  await open(page, '&question=1&qcontext=short&dcontext=none&qpages=2');
  const question = page.locator(QUESTION);
  await question.getByRole('radio', { name: 'Local' }).check();
  await question.getByRole('button', { name: 'Next' }).click();
  await expect(question.locator('.kq-question')).toContainText('Follow-up page 2');
  await question.getByRole('radio', { name: 'Local' }).check();
  await question.getByRole('button', { name: 'Next' }).click();
  await expect(question.locator('.kq-question')).toContainText('Additional Notes');
  // Let the notes block settle, then navigate back from the settled control.
  await expect.poll(async () => (await question.boundingBox())!.height).toBeGreaterThan(60);
  await question.getByRole('button', { name: 'Back' }).focus();
  await page.keyboard.press('Enter');
  await expect(question.locator('.kq-question')).toContainText('Follow-up page 2');
  await expect.poll(async () => (await focusOf(page))?.className, { timeout: 10_000 }).toBe('kq-question');
  const body = question.locator(BODY);
  expect(await body.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(false);
  await expect(body).not.toHaveAttribute('tabindex', '0');
  await expect(question.locator('.kq-panel')).not.toHaveAttribute('tabindex', '0');
  // A Back that lands on an overflowing page still starts it at the top, on its surface.
  await open(page, '&question=1&qcontext=long&dcontext=none&qpages=2');
  const long = page.locator(QUESTION);
  await long.getByRole('radio', { name: 'Local' }).check();
  await long.getByRole('button', { name: 'Next' }).click();
  await expect(long.locator('.kq-question')).toContainText('Follow-up page 2');
  await long.getByRole('radio', { name: 'Local' }).check();
  await long.getByRole('button', { name: 'Next' }).click();
  await expect(long.locator('.kq-question')).toContainText('Additional Notes');
  const transcript = await page.evaluate(() => ({ scroller: document.querySelector('[data-scroll-body]')?.scrollTop ?? -1, window: window.scrollY }));
  await long.getByRole('button', { name: 'Back' }).focus();
  await page.keyboard.press('Enter');
  await expect(long.locator('.kq-question')).toContainText('Follow-up page 2');
  await expect.poll(async () => {
    const focused = await focusOf(page);
    return focused === null ? null : { strip: focused.strip, overflow: focused.overflow, scrollTop: focused.scrollTop };
  }, { timeout: 10_000 }).toEqual({ strip: 'Questions from the agent', overflow: true, scrollTop: 0 });
  await expect(long.getByRole('radio', { name: 'Local' }).first()).toBeChecked();
  expect(await page.evaluate(() => document.querySelector('[data-scroll-body]')?.scrollTop ?? -1)).toBe(transcript.scroller);
  expect(await page.evaluate(() => window.scrollY)).toBe(transcript.window);
});

test('the cue stays contained at the body edge across composer heights', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 520 });
  for (const composer of [250, 290, 320]) {
    await open(page, '&question=1&qcontext=long&dcontext=none&composer=' + composer);
    const question = page.locator(QUESTION);
    const cue = question.locator('.kq-cue');
    const header = question.locator('.kq-header');
    const body = question.locator(BODY);
    const panel = question.locator('.kq-panel');
    // One active native surface per strip, never a separate context scroller.
    const surface = await question.evaluate(element => {
      const panelElement = element.querySelector('.kq-panel');
      const bodyElement = element.querySelector('.kq-scroll');
      const scrolls = (node: Element | null) => node !== null
        && (getComputedStyle(node).overflowY === 'auto' || getComputedStyle(node).overflowY === 'scroll')
        && node.scrollHeight > node.clientHeight + 1;
      return scrolls(panelElement) ? 'panel' : scrolls(bodyElement) ? 'body' : 'fit';
    });
    expect(surface).not.toBe('fit');
    await (surface === 'panel' ? panel : body).evaluate(element => { element.scrollTop = 0; });
    if (await cue.isVisible()) {
      const cueBox = (await cue.boundingBox())!;
      const headerBox = (await header.boundingBox())!;
      const bodyBox = (await body.boundingBox())!;
      const footerBox = (await question.locator('.kq-footer').boundingBox())!;
      // It sits at the body's lower edge: never in the header, never in the footer band.
      expect(cueBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);
      expect(cueBox.y).toBeGreaterThanOrEqual(bodyBox.y - 1);
      expect(cueBox.y + cueBox.height).toBeLessThanOrEqual(bodyBox.y + bodyBox.height + 1);
      expect(cueBox.y + cueBox.height).toBeLessThanOrEqual(footerBox.y + 1);
      // A readable line stays beside it.
      expect(bodyBox.height).toBeGreaterThanOrEqual(41);
    }
    // The explanation and the answer controls stay reachable, and the cue reserved nothing.
    // Choosing an answer can change the layout, so the live surface is re-read after that
    // settles instead of reusing the measurement taken before the answer.
    await question.getByRole('radio', { name: 'Local' }).check();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const live = await question.evaluate(element => {
      const panelElement = element.querySelector('.kq-panel');
      const bodyElement = element.querySelector('.kq-scroll');
      const scrolls = (node: Element | null) => node !== null
        && (getComputedStyle(node).overflowY === 'auto' || getComputedStyle(node).overflowY === 'scroll')
        && node.scrollHeight > node.clientHeight + 1;
      return scrolls(panelElement) ? 'panel' : scrolls(bodyElement) ? 'body' : scrolls(element) ? 'panel' : 'fit';
    });
    expect(live).not.toBe('fit');
    const liveScroller = live === 'panel' ? panel : body;
    await liveScroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
    expect(await liveScroller.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(1);
    const next = question.getByRole('button', { name: 'Next' });
    const nextBox = (await next.boundingBox())!;
    expect(nextBox.y).toBeGreaterThanOrEqual(0);
    expect(nextBox.y + nextBox.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
    await next.click();
    await expect(question.locator('.kq-question')).toContainText('Additional Notes');
  }
  // The docked entry state keeps the same containment at desktop width.
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page, '&dcontext=long');
  const gate = page.locator(GATE);
  await expect(gate.locator('.kq-cue')).toBeVisible();
  const gateCue = (await gate.locator('.kq-cue').boundingBox())!;
  const gateBody = (await gate.locator(BODY).boundingBox())!;
  const gateFooter = (await gate.locator('.kq-footer').boundingBox())!;
  expect(gateCue.y).toBeGreaterThanOrEqual(gateBody.y - 1);
  expect(gateCue.y + gateCue.height).toBeLessThanOrEqual(gateBody.y + gateBody.height + 1);
  expect(gateCue.y + gateCue.height).toBeLessThanOrEqual(gateFooter.y + 1);
});

test('a real pointer activates the footer action in the shallowest presentation', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 520 });
  // The tight window at this composer height would be shorter than an action, so the panel
  // is presented above the conversation and its real footer control is used.
  await open(page, '&question=1&qcontext=long&dcontext=none&composer=375');
  const question = page.locator(QUESTION);
  await expect(page.locator('[data-kb-dock-cramped]')).toHaveCount(2);
  await question.getByRole('radio', { name: 'Local' }).check();
  await question.locator('.kq-panel').evaluate(element => { element.scrollTop = element.scrollHeight; });
  const next = question.getByRole('button', { name: 'Next' });
  const nextBox = (await next.boundingBox())!;
  const headerBox = (await question.locator('.kq-header').boundingBox())!;
  const centerX = nextBox.x + nextBox.width / 2;
  const centerY = nextBox.y + nextBox.height / 2;
  // The header cannot intercept the click: its bottom stays above the action.
  expect(centerY).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  expect(await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return element !== null && element.closest('.kq-footer') !== null;
  }, { x: centerX, y: centerY })).toBe(true);
  await next.click();
  await expect(question.locator('.kq-question')).toContainText('Additional Notes');
  // The nearby usable tight presentation answers with a real pointer too.
  await open(page, '&question=1&qcontext=long&dcontext=none&composer=320');
  const tight = page.locator(QUESTION);
  await expect(page.locator('[data-kb-dock-tight]').first()).toBeVisible();
  await tight.getByRole('radio', { name: 'Local' }).check();
  await tight.locator('.kq-panel').evaluate(element => { element.scrollTop = element.scrollHeight; });
  const tightNext = tight.getByRole('button', { name: 'Next' });
  const tightBox = (await tightNext.boundingBox())!;
  const tightHeader = (await tight.locator('.kq-header').boundingBox())!;
  expect(tightBox.y + tightBox.height / 2).toBeGreaterThanOrEqual(tightHeader.y + tightHeader.height);
  await tightNext.click();
  await expect(tight.locator('.kq-question')).toContainText('Additional Notes');
});
test('a settled Back to one fitting question focuses its heading and keeps the note', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 });
  // The reviewer's exact repro: one question page and Additional Notes, no extra pages.
  await open(page, '&question=1&qcontext=short&dcontext=none');
  const question = page.locator(QUESTION);
  await question.getByRole('radio', { name: 'Local' }).check();
  await question.getByRole('textbox', { name: 'Notes for this answer' }).fill('Keep this note.');
  await question.getByRole('button', { name: 'Next' }).click();
  await expect(question.locator('.kq-question')).toContainText('Additional Notes');
  // Let the Notes layout settle before navigating from it.
  await page.evaluate(() => new Promise<void>(resolve => {
    let left = 3;
    const step = (): void => { left -= 1; if (left <= 0) { resolve(); return; } requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }));
  const notes = await question.evaluate(element => ({
    client: (element.querySelector('.kq-scroll') as HTMLElement | null)?.clientHeight ?? -1,
    scroll: (element.querySelector('.kq-scroll') as HTMLElement | null)?.scrollHeight ?? -1,
  }));
  expect(notes.client).toBe(notes.scroll);
  await question.getByRole('button', { name: 'Back' }).focus();
  const transcript = await page.evaluate(() => ({ scroller: document.querySelector('[data-scroll-body]')?.scrollTop ?? -1, window: window.scrollY }));
  await page.keyboard.press('Enter');
  await expect(question.locator('.kq-question')).toContainText('Which storage should we use?');
  // The destination fits, so the heading holds focus and neither scroll element keeps a tab
  // stop or a name.
  await expect.poll(async () => (await focusOf(page))?.className, { timeout: 10_000 }).toBe('kq-question');
  const body = question.locator(BODY);
  await expect(body).not.toHaveAttribute('tabindex', '0');
  await expect(body).not.toHaveAttribute('aria-label', 'Question details');
  await expect(question.locator('.kq-panel')).not.toHaveAttribute('tabindex', '0');
  await expect(question.locator('.kq-panel')).not.toHaveAttribute('aria-label', 'Question details');
  await expect(question.getByRole('textbox', { name: 'Notes for this answer' })).toHaveValue('Keep this note.');
  await expect(question.getByRole('radio', { name: 'Local' })).toBeChecked();
  expect(await page.evaluate(() => document.querySelector('[data-scroll-body]')?.scrollTop ?? -1)).toBe(transcript.scroller);
  expect(await page.evaluate(() => window.scrollY)).toBe(transcript.window);
  await capture(page, 'decision-context-fit-back-1000.png');
});

test('resizing a settled question does not move its heading focus', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1100 });
  await open(page, '&question=1&qcontext=short&dcontext=none&qpages=2');
  const question = page.locator(QUESTION);
  await question.getByRole('radio', { name: 'Local' }).check();
  await question.getByRole('button', { name: 'Next', exact: true }).click();
  const heading = question.getByRole('heading', { name: 'Follow-up page 2' });
  await expect(heading).toBeFocused();
  await expect(question.locator(BODY)).not.toHaveAttribute('tabindex', '0');
  const settle = () => page.evaluate(() => new Promise<void>(resolve => {
    let frames = 8;
    function step() { if (--frames === 0) resolve(); else requestAnimationFrame(step); }
    requestAnimationFrame(step);
  }));
  await settle();

  await page.setViewportSize({ width: 360, height: 520 });
  const scroller = question.getByRole('group', { name: 'Question details' });
  await expect(scroller).toHaveAttribute('tabindex', '0');
  expect(await scroller.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await settle();
  await expect(heading).toBeFocused();
  await capture(page, 'decision-context-resize-focus-360.png');
});
test('the More below cue keeps readable contrast in both appearances', async ({ page }) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1000, height: 900 });
    await open(page, '&dcontext=long');
    const cue = page.locator(GATE + ' .kq-cue');
    await expect(cue).toBeVisible();
    // Small text on the body surface: the theme's secondary label tone is required, and the
    // approved light reference paints the cue at that tone.
    await expectLegible(page, GATE + ' .kq-cue');
    await capture(page, 'decision-context-cue-' + scheme + '.png');
  }
});
