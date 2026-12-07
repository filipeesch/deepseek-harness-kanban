import { expect, test } from '@playwright/test';

const HARNESS = new URL('./.tmp/index.html', import.meta.url).href;

test('failed deletion recovery is visible from Info and Notes', async ({ page }) => {
  await page.goto(HARNESS + '?scenario=board');
  await page.getByRole('button', { name: 'Open task Failed delete' }).click();
  await page.getByRole('tab', { name: 'Info' }).click();
  const status = page.locator('.kb-status-stack');
  await expect(status).toBeVisible();
  await expect(status.getByText('Task deletion needs attention').first()).toBeVisible();
  await expect(status.getByRole('button', { name: 'Retry deletion' })).toBeVisible();
  await expect(status.getByRole('button', { name: 'Return chats to project' })).toHaveCount(0);
  await expect(status.getByRole('button', { name: 'Force remove checkout…' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Notes' }).click();
  await expect(status).toBeVisible();
  await expect(status.getByText('Task deletion needs attention').first()).toBeVisible();
  const statusBox = await status.boundingBox();
  const headerBox = await page.locator('.kb-drawer-header').boundingBox();
  expect(statusBox).not.toBeNull();
  expect(headerBox).not.toBeNull();
  expect(statusBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1);
  await expect(page.locator('.kb-drawer-panel .kb-operation')).toHaveCount(0);
});

test('failed preflight deletion keeps Return visible from Notes', async ({ page }) => {
  await page.goto(HARNESS + '?scenario=board');
  await page.getByRole('button', { name: 'Open task Failed return' }).click();
  await page.getByRole('tab', { name: 'Notes' }).click();
  const status = page.locator('.kb-status-stack');
  await expect(status).toBeVisible();
  await expect(status.getByRole('button', { name: 'Retry deletion' })).toBeVisible();
  await expect(status.getByRole('button', { name: 'Return chats to project' })).toBeVisible();
  // A deletion that recorded a sharing failure by an older build offers no force.
  await expect(status.getByRole('button', { name: 'Force remove checkout…' })).toHaveCount(0);
});
