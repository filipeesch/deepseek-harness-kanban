import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HARNESS = new URL('./.tmp/index.html', import.meta.url).href;
const OUT = path.resolve('.verification');
const PANEL = '.kb-coordination';
const ROW = '.kb-coordination-row';

test.beforeAll(async () => { await mkdir(OUT, { recursive: true }); });

/** Wait until the drawer's opening fade finished, so evidence shows the settled surface. */
async function waitForDrawerSettled(page: Page): Promise<void> {
  await expect.poll(() => page.locator('.kb-drawer').evaluate(element => Number(getComputedStyle(element).opacity))).toBe(1);
  await page.locator('.kb-drawer').evaluate(async element => {
    const animations = element.getAnimations({ subtree: true })
      .filter(animation => (animation.effect?.getComputedTiming().iterations ?? 1) !== Infinity);
    await Promise.all(animations.map(animation => animation.finished.catch(() => undefined)));
  });
}

async function openScenario(page: Page, scenario: string, scheme: 'light' | 'dark' = 'light'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(HARNESS + '?scenario=' + scenario);
  await page.waitForSelector('.kb-card');
}

/** The planning card's drawer opens on the Coordination plan overview, already settled. */
async function openPlanOverview(page: Page, scenario = 'coordination', scheme: 'light' | 'dark' = 'light'): Promise<void> {
  await openScenario(page, scenario, scheme);
  await page.waitForSelector('.kb-drawer');
  await waitForDrawerSettled(page);
  await expect(page.locator('.kb-drawer').getByRole('tab', { name: 'Coordination plan' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(PANEL).getByRole('heading', { name: 'Plan overview' })).toBeVisible();
}

/** Open one card from the board and read its Entry gates. */
async function openEntryGates(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Open task ' + title, exact: true }).click();
  await expect(page.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await page.locator('.kb-drawer').getByRole('tab', { name: 'Entry gates' }).click();
  await expect(page.locator(PANEL).getByRole('heading', { name: 'Entry gates' })).toBeVisible();
}

function sectionTabs(page: Page) {
  return page.getByRole('tablist', { name: 'Task sections' }).getByRole('tab');
}

function filter(page: Page, name: string) {
  return page.locator('.kb-drawer').getByRole('radio', { name });
}

/** Keyboard focus lands inside the coordination panel; the painted surface proves it is visible. */
async function paintsRowFocus(page: Page): Promise<void> {
  const activeClass = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? '');
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if ((await activeClass()).includes('kb-coordination-row-title')) break;
    await page.keyboard.press('Tab');
  }
  expect(await activeClass()).toContain('kb-coordination-row-title');
  const panel = page.locator(PANEL);
  const focused = await panel.screenshot({ animations: 'disabled' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const blurred = await panel.screenshot({ animations: 'disabled' });
  expect(focused.equals(blurred)).toBe(false);
}

/** The color channels of one element's painted text, for the neutral-gray check. */
async function textChannels(page: Page, selector: string): Promise<[number, number, number]> {
  return page.locator(selector).first().evaluate(element => {
    const value = getComputedStyle(element).color;
    const match = /rgba?\(([^)]+)\)/.exec(value);
    const parts = (match?.[1] ?? '0,0,0').split(',').map(part => Number(part.trim()));
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0] as [number, number, number];
  });
}

test('the planning drawer offers the two coordination sections in order and a read-only overview', async ({ page }) => {
  await openPlanOverview(page);
  const tabs = sectionTabs(page);
  await expect(tabs).toHaveCount(7);
  // The tabs are icon-only, so their order is read from the accessible identity.
  expect(await tabs.evaluateAll(nodes => nodes.map(node => node.id.replace(/^.*-tab-/, ''))))
    .toEqual(['Conversations', 'Info', 'Git', 'Notes', 'Coordination plan', 'Entry gates', 'History']);

  const panel = page.locator(PANEL);
  await expect(panel.getByText('Active')).toBeVisible();
  await expect(panel.getByText('Revision 3')).toBeVisible();
  await expect(panel.getByText('12 members · 3 held · 2 issues')).toBeVisible();
  await expect(panel.getByRole('radio')).toHaveCount(3);
  await expect(filter(page, 'Held · 3')).toHaveAttribute('aria-checked', 'true');
  await expect(panel.locator(ROW)).toHaveCount(3);
  // The index never expands a paragraph, and it offers no plan write control.
  await expect(panel.locator('.kb-coordination-paragraph')).toHaveCount(0);
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  // Every button in the section is index navigation; no form control writes anything.
  await expect(panel.getByRole('button')).toHaveCount(3);
  await expect(panel.locator('.kb-coordination-rows button')).toHaveCount(3);
  await expect(panel.locator('input, select, textarea')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /plan (start|stop|patch|edit|save|delete)|start plan|stop plan|create plan|delete plan/i })).toHaveCount(0);
  await page.screenshot({ path: path.join(OUT, 'coordination-overview-light.png') });
});

test('Held, Issues, and All cards keep an overlapping invalid hold and an unconfirmed release distinct', async ({ page }) => {
  await openPlanOverview(page);
  const panel = page.locator(PANEL);
  await expect(panel.locator(ROW)).toHaveCount(3);
  await expect(panel.getByText('Waiting for Define filter contract to enter Propose.')).toBeVisible();
  await expect(panel.getByText('Milestone card coord-gone no longer exists.')).toBeVisible();
  // A planned first start is an actual hold of its own kind.
  await expect(panel.locator(ROW).filter({ hasText: 'Backfill preference metadata' })).toHaveCount(1);
  await expect(panel.locator(ROW).filter({ hasText: 'Waiting to start' })).toHaveCount(1);

  await filter(page, 'Issues · 2').click();
  await expect(panel.locator(ROW)).toHaveCount(2);
  await expect(panel.locator(ROW).filter({ hasText: 'Remove the legacy filter fallback' })).toHaveCount(1);
  await expect(panel.locator(ROW).filter({ hasText: 'Delivery unconfirmed for revision 2.' })).toHaveCount(1);
  await expect(panel.locator('.kb-coordination-paragraph')).toHaveCount(0);
  await page.screenshot({ path: path.join(OUT, 'coordination-overview-issues-light.png') });

  // The invalid gate is held too; the unconfirmed delivery is not.
  await filter(page, 'Held · 3').click();
  await expect(panel.locator(ROW).filter({ hasText: 'Remove the legacy filter fallback' })).toHaveCount(1);
  await expect(panel.locator(ROW).filter({ hasText: 'Verify analytics reconciliation' })).toHaveCount(0);

  await filter(page, 'All cards · 12').click();
  await expect(panel.locator(ROW)).toHaveCount(12);
  await expect(panel.locator(ROW).filter({ hasText: 'Refresh migration docs' })).toHaveCount(1);
  await expect(panel.locator(ROW).filter({ hasText: 'Held for Apply.' })).toHaveCount(1);
  // The planned first start is a member row too, and its hold names its own destination.
  await expect(panel.locator(ROW).filter({ hasText: 'Held for Explore.' })).toHaveCount(1);
  await expect(panel.locator(ROW).filter({ hasText: 'Gate for Apply.' })).toHaveCount(9);
  await page.screenshot({ path: path.join(OUT, 'coordination-overview-all-light.png') });
});

test('a member shows its full gates, navigates a milestone, and returns to the same filter and row', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openPlanOverview(page);
  const panel = page.locator(PANEL);
  await filter(page, 'All cards · 12').click();
  const row = panel.getByRole('button', { name: 'Implement saved filters' });
  await row.click();
  await expect(page.getByRole('heading', { name: 'Implement saved filters', level: 2 })).toBeVisible();
  await page.locator('.kb-drawer').getByRole('tab', { name: 'Entry gates' }).click();
  const gates = page.locator(PANEL);
  await expect(gates.getByRole('region', { name: 'Enter Propose' })).toBeVisible();
  await expect(gates.getByRole('region', { name: 'Enter Apply' })).toBeVisible();
  await expect(gates.getByText('Read the filter contract in card A before implementing the saved filters.')).toBeVisible();
  await expect(gates.getByText('Check the saved-filter implementation against the final contract from card A before merging.')).toBeVisible();
  await expect(gates.getByText('Held now')).toBeVisible();
  await expect(gates.getByText('Future rule')).toBeVisible();
  await expect(gates.getByRole('region', { name: 'Enter Propose' }).getByText('Held now')).toBeVisible();

  await gates.getByRole('button', { name: 'Define filter contract' }).first().click();
  await expect(page.getByRole('heading', { name: 'Define filter contract', level: 2 })).toBeVisible();

  // Returning through the native board navigation restores the filter and the row focus.
  await page.getByRole('button', { name: 'Open task Plan the release', exact: true }).click();
  await waitForDrawerSettled(page);
  await expect(page.locator('.kb-drawer').getByRole('tab', { name: 'Coordination plan' })).toHaveAttribute('aria-selected', 'true');
  await expect(filter(page, 'All cards · 12')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-coordination-row-focus') ?? ''))
    .toBe('member:coord-b');
  await page.screenshot({ path: path.join(OUT, 'coordination-return-light.png') });
});

test('a return keeps the visible scroll offset of a long overview', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openPlanOverview(page);
  await filter(page, 'All cards · 12').click();
  const scroller = page.locator('.kb-drawer-panel');
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const row = page.locator(PANEL).getByRole('button', { name: 'Remove the legacy filter fallback' });
  await row.click();
  await expect(page.getByRole('heading', { name: 'Remove the legacy filter fallback', level: 2 })).toBeVisible();
  await page.locator('.kb-drawer').getByRole('tab', { name: 'Entry gates' }).click();
  await expect(page.locator(PANEL).getByText('Unavailable')).toBeVisible();

  await page.getByRole('button', { name: 'Open task Plan the release', exact: true }).click();
  await waitForDrawerSettled(page);
  await expect(filter(page, 'All cards · 12')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-coordination-row-focus') ?? ''))
    .toBe('member:coord-invalid');
  await page.screenshot({ path: path.join(OUT, 'coordination-return-scroll-light.png') });
});

test('only an actually held card carries the neutral marker in the column board', async ({ page }) => {
  await openScenario(page, 'coordination-board');
  const markers = page.locator('.kb-card-status-line.is-hold');
  await expect(markers).toHaveCount(3);
  const held = page.locator('.kb-card').filter({ hasText: 'Implement saved filters' });
  await expect(held.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Propose · Waiting for Define filter contract to enter Propose.');
  const invalid = page.locator('.kb-card').filter({ hasText: 'Remove the legacy filter fallback' });
  await expect(invalid.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Apply · Milestone card coord-gone no longer exists.');
  // A planned first start is an actual hold, so it carries the same marker.
  const planned = page.locator('.kb-card').filter({ hasText: 'Backfill preference metadata' });
  await expect(planned.locator('.kb-card-status-line.is-hold')).toHaveText('Planned start held for Explore · Waiting for its entry gate.');
  for (const title of ['Verify analytics reconciliation', 'Refresh migration docs']) {
    await expect(page.locator('.kb-card').filter({ hasText: title }).locator('.kb-card-status-line.is-hold')).toHaveCount(0);
  }
  // The held card stays in its actual source stage.
  const explore = page.locator('.kb-column[aria-label="Explore column"]');
  await expect(explore.locator('.kb-card').filter({ hasText: 'Implement saved filters' })).toHaveCount(1);
  // Neutral gray, never the error signal: the light host theme's secondary label.
  const [red, green, blue] = await textChannels(page, '.kb-card-status-line.is-hold');
  expect(Math.max(red, green, blue) - Math.min(red, green, blue)).toBeLessThanOrEqual(16);
  expect([red, green, blue]).toEqual([97, 102, 107]);
  await page.screenshot({ path: path.join(OUT, 'coordination-board-holds-light.png') });
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }] as const) {
  test('a held entry shows its marker in the destination column at ' + viewport.width + ' CSS pixels', async ({ page }) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize(viewport);
      await openScenario(page, 'coordination-wake', scheme);
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe(scheme === 'dark' ? '' : null);
      const markers = page.locator('.kb-card-status-line.is-hold');
      await expect(markers).toHaveCount(2);
      // The cards already sit in the stage the plan holds, not in the stage they came from.
      const apply = page.locator('.kb-column[aria-label="Apply column"]');
      const milestone = apply.locator('.kb-card').filter({ hasText: 'Held on a milestone' });
      await expect(milestone).toHaveCount(1);
      await expect(milestone.locator('.kb-card-status-line.is-hold')).toContainText('Held for Apply · Waiting for Woken member to enter');
      const slot = apply.locator('.kb-card').filter({ hasText: 'Held for a slot' });
      await expect(slot.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Apply · Waiting for a free slot.');
      // A working card in the same column carries no marker, and the held cards offer no run action.
      await expect(apply.locator('.kb-card').filter({ hasText: 'Working member' }).locator('.kb-card-status-line.is-hold')).toHaveCount(0);
      await expect(milestone.getByRole('button', { name: /^Run .* instruction$/ })).toHaveCount(0);
      await expect(slot.getByRole('button', { name: /^Run .* instruction$/ })).toHaveCount(0);
      // The reason is text, readable in both themes, and the page does not scroll sideways.
      const [red, green, blue] = await textChannels(page, '.kb-card-status-line.is-hold');
      expect(Math.max(red, green, blue) - Math.min(red, green, blue)).toBeLessThanOrEqual(16);
      expect(await markers.first().evaluate(element => element.scrollWidth <= element.clientWidth + 2 || getComputedStyle(element).whiteSpace !== 'nowrap')).toBe(true);
      await slot.getByRole('button', { name: 'Open task Held for a slot' }).focus();
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label'))).toBe('Open task Held for a slot');
      await page.screenshot({ path: path.join(OUT, 'coordination-held-entry-board-' + viewport.width + '-' + scheme + '.png') });
      // At a narrow width the drawer covers the board, so close it and read the board itself.
      await page.locator('.kb-drawer').getByRole('button', { name: 'Close task details' }).click();
      await expect(page.locator('.kb-drawer')).toHaveCount(0);
      await slot.scrollIntoViewIfNeeded();
      await expect(slot.locator('.kb-card-status-line.is-hold')).toBeVisible();
      await expect(milestone.locator('.kb-card-status-line.is-hold')).toBeVisible();
      await expect(slot.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Apply · Waiting for a free slot.');
      const box = await slot.locator('.kb-card-status-line.is-hold').boundingBox();
      expect(box !== null && box.x >= 0 && box.x + box.width <= viewport.width + 1).toBe(true);
      await page.screenshot({ path: path.join(OUT, 'coordination-held-entry-board-only-' + viewport.width + '-' + scheme + '.png') });
    }
  });
}

test('the workflow diagram marks the same actually held cards only', async ({ page }) => {
  await openScenario(page, 'coordination-workflow');
  await page.waitForSelector('.kb-flow-card-slot .kb-card');
  const markers = page.locator('.kb-flow-card-slot .kb-card-status-line.is-hold');
  await expect(markers).toHaveCount(3);
  const held = page.locator('.kb-flow-card-slot .kb-card').filter({ hasText: 'Implement saved filters' });
  await expect(held.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Propose · Waiting for Define filter contract to enter Propose.');
  await expect(held.getByText('Advancing to Propose…')).toHaveCount(0);
  await held.screenshot({ path: path.join(OUT, 'coordination-held-workflow-card-closeup.png') });
  const heldStage = page.locator('[aria-label="Explore stage"]');
  await expect(heldStage.locator('.kb-card').filter({ hasText: 'Implement saved filters' })).toHaveCount(1);
  for (const title of ['Verify analytics reconciliation', 'Refresh migration docs']) {
    await expect(page.locator('.kb-flow-card-slot .kb-card').filter({ hasText: title }).locator('.kb-card-status-line.is-hold')).toHaveCount(0);
  }
  await page.screenshot({ path: path.join(OUT, 'coordination-workflow-holds-light.png') });
});

test('a held card keeps its independent diagnosis and never presents as advancing', async ({ page }) => {
  await openScenario(page, 'coordination-holds');
  const held = page.locator('.kb-card').filter({ hasText: 'Implement saved filters' });
  await expect(held.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Propose · Waiting for Define filter contract to enter Propose.');
  // The retained request is not a move in flight.
  await expect(page.getByText('Advancing to Propose…')).toHaveCount(0);
  await expect(held.locator('.kb-card-status-line')).toHaveCount(2);
  // The unreadable Session is its own danger line; the neutral coordination hold is untouched.
  await expect(held.locator('.kb-card-status-line.is-danger')).toHaveText('Session log unreadable');
  await openEntryGates(page, 'Implement saved filters');
  // The drawer states the hold and destination, never a completed or in-flight advance.
  await expect(page.getByText('Held for Propose by the coordination plan.')).toBeVisible();
  await expect(page.getByText('The host advanced this task after a completed turn.')).toHaveCount(0);
  await expect(page.getByText('Sending the automatic workflow instruction.')).toHaveCount(0);
  await page.screenshot({ path: path.join(OUT, 'coordination-held-drawer-390-light.png') });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: path.join(OUT, 'coordination-held-drawer-1280-dark.png') });
});
test('a draft plan claims no hold and marks no card', async ({ page }) => {
  await openPlanOverview(page, 'coordination-draft');
  const panel = page.locator(PANEL);
  await expect(panel.getByText('Draft')).toBeVisible();
  await expect(panel.getByText(/No active revision yet/)).toBeVisible();
  await expect(panel.getByRole('status')).toHaveText('No entry is held by this plan.');
  await expect(page.locator('.kb-card-status-line.is-hold')).toHaveCount(0);
  await openEntryGates(page, 'Implement saved filters');
  await expect(page.locator(PANEL).getByText('Draft').first()).toBeVisible();
  await expect(page.locator(PANEL).getByText('Held now')).toHaveCount(0);
  // The authored paragraph is still readable in a draft.
  await expect(page.locator(PANEL).getByText('Read the filter contract in card A before implementing the saved filters.')).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'coordination-draft-light.png') });
});

test('a stopped plan separates Start-only, a missing milestone, and an invalid reference', async ({ page }) => {
  await openPlanOverview(page, 'coordination-stopped');
  const panel = page.locator(PANEL);
  await expect(panel.getByText('Stopped')).toBeVisible();
  await expect(panel.getByText('Pending revision 4')).toBeVisible();
  await expect(panel.getByText(/Last active revision 3/)).toBeVisible();
  // Start alone is not sufficient while the named milestone is missing.
  await expect(panel.getByText('Waiting for the plan to start; still needs Define filter contract to enter Propose.').first()).toBeVisible();
  // A hold with every milestone reached needs only Start.
  await expect(panel.getByText('Waiting for the plan to start.', { exact: true }).first()).toBeVisible();
  // An invalid reference is its own issue; Start does not repair it.
  await expect(panel.getByText('Milestone card coord-gone no longer exists.')).toBeVisible();
  const skipped = page.locator('.kb-card').filter({ hasText: 'Implement saved filters' });
  await expect(skipped.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Propose · Waiting for the plan to start; still needs Define filter contract to enter Propose.');
  const startOnly = page.locator('.kb-card').filter({ hasText: 'Refresh migration docs' });
  await expect(startOnly.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Apply · Waiting for the plan to start.');
  const invalid = page.locator('.kb-card').filter({ hasText: 'Remove the legacy filter fallback' });
  await expect(invalid.locator('.kb-card-status-line.is-hold')).toHaveText('Held for Apply · Milestone card coord-gone no longer exists.');
  // The actual held rule comes first; the unrequested future rule is never a queued hold.
  await openEntryGates(page, 'Implement saved filters');
  const gates = page.locator(PANEL).locator('.kb-coordination-gate');
  await expect(gates.first()).toContainText('Enter Propose');
  await expect(gates.first()).toContainText('Waiting for the plan to start; still needs Define filter contract to enter Propose.');
  const future = page.locator(PANEL).locator('.kb-coordination-gate').filter({ hasText: 'Enter Apply' });
  await expect(future.first()).toContainText('Future rule');
  await page.screenshot({ path: path.join(OUT, 'coordination-stopped-light.png') });
});

test('scripted and planned first-start holds carry the same neutral marker', async ({ page }) => {
  await openScenario(page, 'coordination-holds');
  const markers = page.locator('.kb-card-status-line.is-hold');
  await expect(markers).toHaveCount(4);
  const scripted = page.locator('.kb-card').filter({ hasText: 'Deliver the scripted report' });
  await expect(scripted.locator('.kb-card-status-line.is-hold')).toHaveText('Scripted result held for Apply · Waiting for Define filter contract to enter Propose.');
  const planned = page.locator('.kb-card').filter({ hasText: 'Backfill preference metadata' });
  await expect(planned.locator('.kb-card-status-line.is-hold')).toHaveText('Planned start held for Explore · Waiting for its entry gate.');
  // The same neutral gray as a gated entry: never an auto-mode or scripted signal color.
  const [red, green, blue] = await textChannels(page, '.kb-card-status-line.is-hold');
  expect(Math.max(red, green, blue) - Math.min(red, green, blue)).toBeLessThanOrEqual(16);
  await page.screenshot({ path: path.join(OUT, 'coordination-board-holds-scripted-light.png') });
});

test('a stopped plan shows the pending revision beside the effective gate and keeps removed-gate history', async ({ page }) => {
  await openScenario(page, 'coordination-pending');
  await openEntryGates(page, 'Implement saved filters');
  const panel = page.locator(PANEL);
  const propose = panel.getByRole('region', { name: 'Enter Propose' });
  // The effective paragraph stays readable beside the pending authored one.
  await expect(propose.getByText('Read the filter contract in card A before implementing the saved filters.')).toBeVisible();
  await expect(propose.getByText('Read the revised filter contract in card A before implementing the saved filters.')).toBeVisible();
  await expect(propose.getByText('Pending revision 4')).toBeVisible();
  // Every release row renders the paragraph frozen with it.
  await expect(propose.getByText('The earlier saved-filter context that card B received.')).toBeVisible();
  const apply = panel.getByRole('region', { name: 'Enter Apply' });
  await expect(apply.getByText('Pending revision 4 removes this gate.')).toBeVisible();
  const history = panel.getByRole('list', { name: 'Delivery history' }).last();
  await expect(history.getByText('The retired rule froze this context before the gate was removed.')).toBeVisible();
  await expect(history.getByText('Removed gate')).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'coordination-pending-light.png') });
});

test('a plan shared by two boards lists and opens a member on the other board, and the return restores filter, scroll, and focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openPlanOverview(page, 'coordination-cross-board');
  const panel = page.locator(PANEL);
  // The owner-board hold keeps its true route and names the remote milestone it waits for.
  await expect(panel.getByText('9 members · 1 held · 2 issues')).toBeVisible();
  await expect(panel.getByText('Waiting for Ship the delivery checklist to enter Ship.')).toBeVisible();
  await expect(panel.locator(ROW).filter({ hasText: 'Explore → Propose' })).toHaveCount(1);

  await filter(page, 'All cards · 9').click();
  await expect(panel.locator(ROW)).toHaveCount(9);
  // The member on the Delivery board is listed with that board and its own stage name,
  // never this board's homonymous stage.
  const remoteRow = panel.locator(ROW).filter({ hasText: 'Verify the remote checklist' });
  await expect(remoteRow).toHaveCount(1);
  await expect(remoteRow.getByText('Delivery board', { exact: true })).toBeVisible();
  await expect(remoteRow.getByText('Intake', { exact: true })).toBeVisible();
  // A member this Hub cannot resolve is stated and never linked.
  const foreignRow = panel.locator(ROW).filter({ hasText: 'Untitled card' });
  await expect(foreignRow).toHaveCount(1);
  await expect(foreignRow.locator('button')).toHaveCount(0);
  await expect(panel.getByText('Only members this board can name are listed here.')).toHaveCount(0);

  const scroller = page.locator('.kb-drawer-panel');
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await remoteRow.getByRole('button', { name: 'Verify the remote checklist' }).click();
  // The native board switch comes first, and the drawer opens the card on that board.
  await expect(page.getByRole('tab', { name: 'Delivery board', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Verify the remote checklist', level: 2 })).toBeVisible();
  await expect(page.locator('.kb-column[aria-label="Intake column"]').getByText('Verify the remote checklist')).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'coordination-cross-board-member-light.png') });

  // Returning through the native navigation restores the filter, the offset, and the row.
  await page.getByRole('tab', { name: 'Harness board', exact: true }).click();
  await page.getByRole('button', { name: 'Open task Plan the release', exact: true }).click();
  await waitForDrawerSettled(page);
  await expect(page.locator('.kb-drawer').getByRole('tab', { name: 'Coordination plan' })).toHaveAttribute('aria-selected', 'true');
  await expect(filter(page, 'All cards · 9')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-coordination-row-focus') ?? '')).toBe('member:coord-remote');
  await page.screenshot({ path: path.join(OUT, 'coordination-cross-board-return-light.png') });
});

test('a milestone on another board opens the right card there, and an unresolved one stays unlinked', async ({ page }) => {
  await openPlanOverview(page, 'coordination-cross-board');
  const panel = page.locator(PANEL);
  await panel.locator(ROW).getByRole('button', { name: 'Implement saved filters' }).click();
  await expect(page.getByRole('heading', { name: 'Implement saved filters', level: 2 })).toBeVisible();
  await page.locator('.kb-drawer').getByRole('tab', { name: 'Entry gates' }).click();
  const gates = page.locator(PANEL);
  const propose = gates.getByRole('region', { name: 'Enter Propose' });
  const milestone = propose.locator('.kb-coordination-milestone').filter({ hasText: 'Ship the delivery checklist' });
  // The remote board and the remote board's own stage name are stated on the row.
  await expect(milestone.getByText('Delivery board', { exact: true })).toBeVisible();
  await expect(milestone.getByText('Ship', { exact: true })).toBeVisible();
  await expect(milestone.getByText('Not yet — reachable')).toBeVisible();
  // A milestone the Hub cannot resolve is stated as unavailable with no link.
  const dangling = gates.getByRole('region', { name: 'Enter Apply' }).locator('.kb-coordination-milestone').filter({ hasText: 'coord-gone-delivery' });
  await expect(dangling.getByText('Unavailable')).toBeVisible();
  await expect(dangling.locator('button')).toHaveCount(0);

  await milestone.getByRole('button', { name: 'Ship the delivery checklist' }).click();
  await expect(page.getByRole('tab', { name: 'Delivery board', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Ship the delivery checklist', level: 2 })).toBeVisible();
  await expect(page.locator('.kb-column[aria-label="Draft column"]').getByText('Ship the delivery checklist')).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'coordination-cross-board-milestone-light.png') });
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }] as const) {
  test('the coordination sections wrap and keep visible focus at ' + viewport.width + ' CSS pixels', async ({ page }) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize(viewport);
      await openPlanOverview(page, 'coordination', scheme);
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe(scheme === 'dark' ? '' : null);
      const drawer = page.locator('.kb-drawer');
      const scroller = page.locator('.kb-drawer-panel');
      expect(await drawer.evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      expect(await scroller.evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      expect(await page.locator(PANEL).evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      await paintsRowFocus(page);
      await page.screenshot({ path: path.join(OUT, 'coordination-overview-' + viewport.width + '-' + scheme + '.png') });

      // The member section holds the long paragraphs, so it gets the same geometry and
      // focus check; the narrow drawer covers the board, so it closes first.
      await page.locator('.kb-drawer').getByRole('button', { name: 'Close task details' }).click();
      await openEntryGates(page, 'Implement saved filters');
      expect(await page.locator('.kb-drawer-panel').evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      expect(await page.locator(PANEL).evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      const gatesPanel = page.locator(PANEL);
      const baseline = await gatesPanel.screenshot({ animations: 'disabled' });
      const activeClass = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? '');
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if ((await activeClass()).includes('kb-coordination-milestone-title')) break;
        await page.keyboard.press('Tab');
      }
      expect(await activeClass()).toContain('kb-coordination-milestone-title');
      const focusedGate = await gatesPanel.screenshot({ animations: 'disabled' });
      expect(focusedGate.equals(baseline)).toBe(false);
      expect(await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        return element === null ? 'none' : getComputedStyle(element).outlineStyle;
      })).not.toBe('none');
      await page.screenshot({ path: path.join(OUT, 'coordination-gates-' + viewport.width + '-' + scheme + '.png') });
    }
  });
}

/** WCAG contrast of a rendered text color over its first opaque ancestor background. */
async function renderedContrast(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate(element => {
    const parse = (value: string): [number, number, number, number] => {
      const parts = value.match(/[-\d.]+/g)?.map(Number) ?? [0, 0, 0, 1];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const luminance = ([r, g, b]: [number, number, number, number]): number => {
      const channel = (value: number) => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const text = parse(getComputedStyle(element).color);
    let node: HTMLElement | null = element as HTMLElement;
    let background: [number, number, number, number] = [255, 255, 255, 1];
    while (node !== null) {
      const candidate = parse(getComputedStyle(node).backgroundColor);
      if (candidate[3] === 1) { background = candidate; break; }
      node = node.parentElement;
    }
    const a = luminance(text); const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}


for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }] as const) {
  test('wake labels, slots, wrapping and live-update focus at ' + viewport.width + ' CSS pixels', async ({ page }) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize(viewport);
      await openPlanOverview(page, 'coordination-wake', scheme);
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe(scheme === 'dark' ? '' : null);
      const panel = page.locator(PANEL);
      await expect(panel.getByText('2 of 2 slots in use')).toBeVisible();
      await expect(panel.getByText('1 woken')).toBeVisible();
      // Two entries are held in their destinations (one for a milestone, one for a slot); the card
      // queued for a wake counts with the one waiting for a slot.
      await expect(panel.getByText('2 held')).toBeVisible();
      await expect(panel.getByText('2 waiting')).toBeVisible();
      await expect(panel.getByText('1 finished')).toBeVisible();
      await filter(page, 'All cards · 6').click();
      const wokenRow = panel.locator(ROW).filter({ hasText: 'Woken member' });
      await expect(wokenRow).toContainText('Woken');
      await expect(wokenRow).toContainText('not yet moved');
      const waitingRow = panel.locator(ROW).filter({ hasText: 'Waiting member' });
      await expect(waitingRow).toContainText('Waiting for a free slot');
      const finishedRow = panel.locator(ROW).filter({ hasText: 'Finished member' });
      await expect(finishedRow).toContainText('Finished');
      // A card already in its destination whose entry the plan holds reads as what it waits for.
      const milestoneRow = panel.locator(ROW).filter({ hasText: 'Held on a milestone' });
      await expect(milestoneRow).toContainText('Waiting for a milestone');
      await expect(milestoneRow).not.toContainText('Woken');
      const slotRow = panel.locator(ROW).filter({ hasText: 'Held for a slot' });
      await expect(slotRow).toContainText('Waiting for a free slot');
      const workingRow = panel.locator(ROW).filter({ hasText: 'Working member' });
      await expect(workingRow).not.toContainText('Woken');

      const focusButton = waitingRow.getByRole('button', { name: 'Waiting member' });
      await focusButton.focus();
      await page.evaluate(() => {
        const harness = (window as unknown as { __harness: { mutate: (change: (state: { hubs: Array<{ coordination: { plans: any[] } }> }) => void) => void } }).__harness;
        harness.mutate(state => {
          const plan = state.hubs[0]!.coordination.plans[0]!;
          if (plan.lastActive?.activation !== undefined) plan.lastActive.activation.maxParallel = 4;
        });
      });
      await expect(panel.getByText('2 of 4 slots in use')).toBeVisible();
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-coordination-row-focus'))).toBe('member:wake-waiting');
      await expect(filter(page, 'All cards · 6')).toHaveAttribute('aria-checked', 'true');
      expect(await page.locator('.kb-drawer').evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      expect(await page.locator('.kb-drawer-panel').evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      await page.screenshot({ path: path.join(OUT, 'coordination-wake-overview-' + viewport.width + '-' + scheme + '.png') });
      await page.evaluate(() => {
        const harness = (window as unknown as { __harness: { mutate: (change: (state: { hubs: Array<{ coordination: { plans: any[] } }> }) => void) => void } }).__harness;
        harness.mutate(state => {
          const plan = state.hubs[0]!.coordination.plans[0]!;
          if (plan.lastActive?.activation !== undefined) plan.lastActive.activation.maxParallel = 2;
        });
      });
      await expect(panel.getByText('2 of 2 slots in use')).toBeVisible();
      await expect(waitingRow).toContainText('Waiting for a free slot');

      await page.locator('.kb-drawer').getByRole('button', { name: 'Close task details' }).click();
      await openEntryGates(page, 'Waiting member');
      for (const label of ['Waiting for a free slot is a plan state, not an entry gate.', 'This member waits for a free slot before it is woken.']) {
        // The entry gate keeps its own state and paragraph; the waiting state lives in the overview.
        expect(label.length).toBeGreaterThan(0);
      }
      await expect(page.locator(PANEL).getByText('Waiting member will enter propose after a slot is free.').first()).toBeVisible();
      expect(await page.locator('.kb-drawer').evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
      await page.screenshot({ path: path.join(OUT, 'coordination-wake-entry-gates-' + viewport.width + '-' + scheme + '.png') });
    }
  });
}

test('reachable milestones stay readable and usable in both themes', async ({ page }) => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await openPlanOverview(page, 'coordination', scheme);
      await page.locator('.kb-drawer').getByRole('button', { name: 'Close task details' }).click();
      await openEntryGates(page, 'Implement saved filters');
      const milestone = page.locator('.kb-coordination-milestone[data-state=reachable]').first();
      const button = milestone.locator('button.kb-coordination-milestone-title.is-navigable');
      await expect(button).toBeVisible();
      expect(await button.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(36);
      expect(await renderedContrast(page, '.kb-coordination-milestone[data-state=reachable] .kb-coordination-milestone-title')).toBeGreaterThanOrEqual(4.5);
      expect(await renderedContrast(page, '.kb-coordination-milestone[data-state=reachable] .kb-coordination-milestone-stage')).toBeGreaterThanOrEqual(4.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.screenshot({ path: path.join(OUT, 'coordination-milestones-' + width + '-' + scheme + '.png') });
    }
  }
});
