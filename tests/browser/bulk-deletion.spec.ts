import { expect, test } from '@playwright/test';

const HARNESS = new URL('./.tmp/index.html', import.meta.url).href;

test('bulk deletion closes its confirmation without a result dialog', async ({ page }) => {
  await page.goto(HARNESS + '?scenario=board');
  await page.getByRole('button', { name: 'Select cards to delete' }).click();
  await page.getByRole('checkbox').first().check();
  await page.getByRole('button', { name: /^Delete \d+$/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete selected tasks' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete selected', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Deletion results' })).toHaveCount(0);
  // Selection mode is left immediately, so the board is usable right away.
  await expect(page.getByRole('button', { name: 'Select cards to delete' })).toBeVisible();
  await page.screenshot({ path: '.verification/bulk-deletion-admission.png', fullPage: false });
});

test('a mixed selection distinguishes removable from attached checkouts', async ({ page }) => {
  await page.goto(HARNESS + '?scenario=board');
  await page.getByRole('button', { name: 'Select cards to delete' }).click();
  await page.getByRole('checkbox', { name: 'Select Delete target' }).check();
  await page.getByRole('checkbox', { name: 'Select Attached target' }).check();
  await page.getByRole('button', { name: 'Delete 2' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete selected tasks' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('1 worktree created by Kanban will be removed; branches are kept.')).toBeVisible();
  await expect(dialog.getByText('1 attached or non-Git checkout will remain on disk.')).toBeVisible();
  await expect(dialog.getByText('2 worktrees will be removed; branches are kept.')).toHaveCount(0);
  const geometry = await dialog.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
  await dialog.screenshot({ path: '.verification/bulk-deletion-mixed-desktop.png' });
  await page.setViewportSize({ width: 760, height: 900 });
  const narrow = await dialog.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1);
  await dialog.screenshot({ path: '.verification/bulk-deletion-mixed-narrow.png' });
});
