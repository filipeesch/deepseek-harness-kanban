import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { worstPhaseContrast } from './contrast.js';

const HARNESS = new URL('./.tmp/index.html', import.meta.url).href;
const OUT = path.resolve('.verification');
const RUNNING_RING = '.kb-tab-execution';

test.beforeAll(async () => { await mkdir(OUT, { recursive: true }); });

function tabs(page: Page): Locator {
  return page.locator('.kb-agent-tabs [role="tab"]');
}

function activeTab(page: Page): Locator {
  return page.locator('.kb-agent-tabs [role="tab"][aria-selected="true"]');
}

/**
 * The tooltip the browser would show at one element's centre: the nearest titled
 * ancestor. A decorative mark without its own title resolves to the tab's tooltip.
 */
async function hoverTitleAt(page: Page, target: Locator): Promise<string | null> {
  // The strip scrolls: reveal the mark before hit-testing the point it paints at.
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error('missing hover target');
  return page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return element?.closest('[title]')?.getAttribute('title') ?? null;
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
}

/**
 * Whether a tab paints keyboard focus where the person can see it. The toolbar capture
 * must change once focus leaves the tab while selection and scroll stay put; a computed
 * outline or a :focus-visible match alone is not painted evidence.
 */
async function paintsFocus(page: Page, toolbar: Locator, target: Locator): Promise<boolean> {
  await target.focus();
  const focused = await toolbar.screenshot({ animations: 'disabled' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const blurred = await toolbar.screenshot({ animations: 'disabled' });
  return !focused.equals(blurred);
}

/** Open the task whose drawer carries several conversations, each with its own facts. */
async function openDrawer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open task Long column task 0', exact: true }).click();
  await expect(page.locator('.kb-drawer')).toBeVisible();
  await expect(tabs(page)).toHaveCount(4);
}

test('paints the running ring on its own tab and keeps it legible in both appearances', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => { try { localStorage.setItem('dsh-kanban.drawer.width', '704'); } catch { /* storage is optional */ } });
  await page.goto(HARNESS + '?scenario=drawer-tabs');
  await openDrawer(page);

  const strip = page.locator('.kb-agent-tabs');
  const main = tabs(page).nth(0);
  const review = tabs(page).nth(1);
  const design = tabs(page).nth(2);
  const background = tabs(page).nth(3);

  // Only the two conversations whose own agent is running carry the mark.
  await expect(main.locator(RUNNING_RING)).toHaveCount(0);
  await expect(review.locator(RUNNING_RING)).toHaveCount(1);
  await expect(design.locator(RUNNING_RING)).toHaveCount(1);
  await expect(background.locator(RUNNING_RING)).toHaveCount(0);
  await expect(review).toHaveText(/Agent running/);
  await expect(design).toHaveText(/Agent running, Unread messages/);
  await expect(strip.getByRole('tab', { name: /Agent running/ })).toHaveCount(2);
  // The tab's own tooltip carries its full title and every applicable fact together.
  const designTitle = 'UX Designer — refine the running ring against the approved prototype — Agent running, Unread messages';
  await expect(main).toHaveAttribute('title', 'Main — investigate the flaky filter regression in the narrow drawer — Unread messages');
  await expect(review).toHaveAttribute('title', 'Code Review — verify the conversation tab strip under load — Agent running');
  await expect(design).toHaveAttribute('title', designTitle);
  await expect(background).toHaveAttribute('title', 'Agent 4 — reconcile the recorded transition with the current board');
  // The decorative marks inherit that tooltip instead of offering their own.
  expect(await review.locator(RUNNING_RING).getAttribute('title')).toBeNull();
  expect(await review.locator(RUNNING_RING).locator('xpath=..').evaluate(element => element.querySelectorAll('[title]').length)).toBe(0);
  expect(await hoverTitleAt(page, review.locator(RUNNING_RING))).toBe('Code Review — verify the conversation tab strip under load — Agent running');
  expect(await hoverTitleAt(page, design.locator('.kb-attention-dots .kb-dot'))).toBe(designTitle);
  expect(await hoverTitleAt(page, design)).toBe(designTitle);
  // The ring is decorative and never a tab stop or a live region.
  await expect(review.locator(RUNNING_RING)).toHaveAttribute('aria-hidden', 'true');
  expect(await review.locator(RUNNING_RING).getAttribute('tabindex')).toBeNull();
  await expect(review.locator('[role="status"]')).toHaveCount(0);
  // The unread dot stays independent of the ring, after it, inside the same button.
  await expect(design.locator('.kb-attention-dots .kb-dot')).toHaveCount(1);
  expect(await design.evaluate(element => {
    const ring = element.querySelector('.kb-tab-execution');
    return ring?.nextElementSibling?.classList.contains('kb-attention-dots') ?? false;
  })).toBe(true);

  // Nine layout pixels of open ring; the pulse scales the painted box, not the layout.
  expect(await review.locator(RUNNING_RING).evaluate(element => (element as HTMLElement).offsetWidth)).toBe(9);
  expect(await review.locator(RUNNING_RING).evaluate(element => (element as HTMLElement).offsetHeight)).toBe(9);
  expect(await review.locator(RUNNING_RING).evaluate(element => getComputedStyle(element).borderTopWidth)).toBe('2px');
  expect(await review.locator(RUNNING_RING).evaluate(element => element.getAnimations().length)).toBeGreaterThan(0);

  // The least visible phase of the real pulse still clears 3:1 on an inactive tab.
  const inactiveRing = '.kb-tab-item:nth-child(2) .kb-tab-execution';
  expect(await worstPhaseContrast(page, inactiveRing)).toBeGreaterThanOrEqual(3);
  await expect(activeTab(page)).toHaveText(/Main —/);
  await page.screenshot({ path: path.join(OUT, 'drawer-tabs-desktop-light.png') });

  // The same ring on the selected tab, whose background differs from the strip's.
  await design.click();
  await expect(activeTab(page)).toHaveText(/UX Designer —/);
  await expect(design.locator(RUNNING_RING)).toHaveCount(1);
  expect(await worstPhaseContrast(page, '.kb-tab-item[data-active=true] .kb-tab-execution')).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: path.join(OUT, 'drawer-tabs-desktop-light-selected.png') });

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe('');
  expect(await worstPhaseContrast(page, '.kb-tab-item[data-active=true] .kb-tab-execution')).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: path.join(OUT, 'drawer-tabs-desktop-dark-selected.png') });
  await review.click();
  await expect(activeTab(page)).toHaveText(/Code Review —/);
  expect(await worstPhaseContrast(page, '.kb-tab-item[data-active=true] .kb-tab-execution')).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: path.join(OUT, 'drawer-tabs-desktop-dark.png') });

  // The strip keeps a stable height and the marks stay inside the scroller.
  expect(await strip.evaluate(element => element.scrollWidth >= element.clientWidth)).toBe(true);
});

test('keeps title and marks together at the narrow width and scrolls keyboard focus into view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => { try { localStorage.setItem('dsh-kanban.drawer.width', '704'); } catch { /* storage is optional */ } });
  await page.goto(HARNESS + '?scenario=drawer-tabs');
  await openDrawer(page);

  const scroller = page.locator('.kb-agent-tabs');
  // The plus action and the closed-conversation menu sit outside the tab scroller; the
  // active tab's close action travels inside it with the tab it belongs to.
  await expect(page.locator('.kb-session-toolbar > .kb-button.kb-icon-button')).toHaveCount(1);
  expect(await page.getByRole('button', { name: 'New conversation' }).evaluate(element => element.closest('.kb-agent-tabs') === null)).toBe(true);
  expect(await page.getByRole('button', { name: '1 closed conversation' }).evaluate(element => element.closest('.kb-agent-tabs') === null)).toBe(true);
  await expect(page.getByRole('button', { name: '1 closed conversation' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New conversation' })).toBeVisible();

  // Long titles, several tabs and one running tab overflow the strip.
  expect(await scroller.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);

  const design = tabs(page).nth(2);
  const ringButton = tabs(page).nth(2);
  await expect(ringButton.locator(RUNNING_RING)).toHaveCount(1);
  // The title and its marks stay inside one control as the strip scrolls.
  await expect(ringButton).toHaveText(/UX Designer — refine the running ring/);
  expect(await ringButton.evaluate(element => {
    const ring = element.querySelector('.kb-tab-execution');
    return ring?.closest('[role="tab"]') === element;
  })).toBe(true);

  await tabs(page).nth(0).focus();
  await page.keyboard.press('End');
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('tab');
  await expect(activeTab(page)).toHaveText(/Agent 4 —/);
  const focused = page.locator('.kb-agent-tabs [role="tab"]:focus');
  await expect(focused).toHaveCount(1);
  const rects = await focused.evaluate(element => {
    const scroller = element.closest('.kb-agent-tabs');
    if (scroller === null) return null;
    const outer = scroller.getBoundingClientRect();
    const inner = element.getBoundingClientRect();
    return { outerLeft: outer.left, outerRight: outer.right, innerLeft: inner.left, innerRight: inner.right, scrollLeft: (scroller as HTMLElement).scrollLeft, clientWidth: (scroller as HTMLElement).clientWidth };
  });
  expect(rects).not.toBeNull();
  // A keyboard choice reveals the chosen tab: its start is always in view, and a tab
  // narrower than the strip is revealed whole.
  expect(rects!.innerLeft).toBeGreaterThanOrEqual(rects!.outerLeft - 1);
  if (rects!.innerRight - rects!.innerLeft <= rects!.clientWidth) expect(rects!.innerRight).toBeLessThanOrEqual(rects!.outerRight + 1);
  expect(await scroller.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  // The keyboard focus ring stays visible on the scrolled tab.
  expect(await focused.evaluate(element => element.matches(':focus-visible'))).toBe(true);
  expect(await focused.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe('none');
  await page.locator('.kb-drawer').screenshot({ path: path.join(OUT, 'drawer-tabs-narrow-light.png') });

  // Back to a running conversation by keyboard, still revealed and focused.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(activeTab(page)).toHaveText(/UX Designer —/);
  await expect(tabs(page).nth(2).locator(RUNNING_RING)).toHaveCount(1);
  const runningRects = await tabs(page).nth(2).evaluate(element => {
    const scrollerElement = element.closest('.kb-agent-tabs')!;
    return { outerLeft: scrollerElement.getBoundingClientRect().left, innerLeft: element.getBoundingClientRect().left };
  });
  expect(runningRects.innerLeft).toBeGreaterThanOrEqual(runningRects.outerLeft - 1);
  await page.locator('.kb-drawer').screenshot({ path: path.join(OUT, 'drawer-tabs-narrow-light-running.png') });

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe('');
  await page.locator('.kb-drawer').screenshot({ path: path.join(OUT, 'drawer-tabs-narrow-dark.png') });

  // Reduced motion keeps every ring fully visible and static.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBeNull();
  const reduced = tabs(page).nth(2).locator(RUNNING_RING);
  await expect(reduced).toHaveCount(1);
  expect(await reduced.evaluate(element => element.getAnimations().length)).toBe(0);
  expect(await reduced.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
  expect(await reduced.evaluate(element => (element as HTMLElement).offsetWidth)).toBe(9);
  await page.locator('.kb-drawer').screenshot({ path: path.join(OUT, 'drawer-tabs-narrow-reduced-motion.png') });

  // Keyboard focus is painted inside the visible strip: the oversized running tab, the
  // first tab at the scrollport start, and the last tab reached by the keyboard.
  const toolbar = page.locator('.kb-session-toolbar');
  expect(await paintsFocus(page, toolbar, tabs(page).nth(2))).toBe(true);
  expect(await paintsFocus(page, toolbar, tabs(page).nth(0))).toBe(true);
  await tabs(page).nth(0).focus();
  await page.keyboard.press('End');
  await expect(activeTab(page)).toHaveText(/Agent 4 —/);
  expect(await paintsFocus(page, toolbar, tabs(page).nth(3))).toBe(true);
  // Select the oversized running tab by keyboard so the capture shows its painted focus.
  await tabs(page).nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(activeTab(page)).toHaveText(/UX Designer —/);
  await page.locator('.kb-drawer').screenshot({ path: path.join(OUT, 'drawer-tabs-narrow-focus-light.png') });

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe('');
  expect(await paintsFocus(page, toolbar, tabs(page).nth(2))).toBe(true);
  await tabs(page).nth(2).focus();
  await page.locator('.kb-drawer').screenshot({ path: path.join(OUT, 'drawer-tabs-narrow-focus-dark.png') });

  // Close, the closed-conversation menu, and the plus stay available while a tab is focused.
  await expect(page.getByRole('button', { name: 'Close UX Designer — refine the running ring against the approved prototype' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '1 closed conversation' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New conversation' })).toBeVisible();
});

test('a stage change and a stage agent binding do not displace the selected conversation', async ({ page }) => {
  await page.goto(HARNESS + '?scenario=drawer-tabs');
  await openDrawer(page);
  const review = tabs(page).nth(1);
  await review.click();
  await expect(activeTab(page)).toHaveText(/Code Review —/);

  // The task moves on and its new stage names an agent whose conversation is already open.
  await page.evaluate(() => {
    const harness = (window as unknown as { __harness: { mutate: (change: (state: { hubs: Array<{ tasks: Array<Record<string, unknown>>; boards: Array<{ workflow: { columns: Array<Record<string, unknown>> } }> }> }) => void) => void } }).__harness;
    harness.mutate(state => {
      const task = state.hubs[0]!.tasks.find(value => value['id'] === 'long-0')!;
      task['columnId'] = 'propose';
      task['sessionRoles'] = { 's-long-2': { agent: 'designer' } };
      state.hubs[0]!.boards[0]!.workflow.columns.find(column => column['id'] === 'propose')!['agent'] = 'designer';
    });
  });
  await expect(page.locator('.kb-drawer')).toBeVisible();
  await expect(activeTab(page)).toHaveText(/Code Review —/);
  await expect(tabs(page).nth(2)).toHaveAttribute('aria-selected', 'false');

  // The stage agent's conversation can still be selected explicitly.
  await tabs(page).nth(2).click();
  await expect(activeTab(page)).toHaveText(/UX Designer —/);
});
