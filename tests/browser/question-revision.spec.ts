import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { borderContrastOf, expectLegible } from './contrast.js';

const HARNESS = new URL('./.tmp/index.html', import.meta.url).href;
const OUT = path.resolve('.verification');

test.beforeAll(async () => { await mkdir(OUT, { recursive: true }); });

const APPEARANCES = [
  { scheme: 'light' as const, width: 390, height: 844, label: 'narrow' },
  { scheme: 'light' as const, width: 1280, height: 900, label: 'wide' },
  { scheme: 'dark' as const, width: 390, height: 844, label: 'narrow' },
  { scheme: 'dark' as const, width: 1280, height: 900, label: 'wide' },
];

async function open(page: Page, revisionCase: string, appearance: (typeof APPEARANCES)[number]): Promise<void> {
  await page.setViewportSize({ width: appearance.width, height: appearance.height });
  await page.emulateMedia({ colorScheme: appearance.scheme });
  await page.goto(HARNESS + '?scenario=question&case=' + revisionCase);
  if (appearance.scheme === 'dark') await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBe('');
  else expect(await page.locator('body').getAttribute('data-ds-dark-theme')).toBeNull();
}

test('the reason step sends one request and never answers the round', async ({ page }) => {
  for (const appearance of APPEARANCES) {
    await open(page, 'revision-updated', appearance);
    await page.getByRole('button', { name: 'Request revision' }).click();
    await expect(page.getByRole('heading', { name: 'Request revision for question 1' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Reason' })).toHaveValue('More context');
    await expect(page.getByText('The reason and these notes go to the chat. Answers and attachments stay in the draft.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Notes for this answer (included in the request)' })).toHaveValue('What counts as one team?');
    await expectLegible(page, '.kq-reason-hint');
    await page.screenshot({ path: path.join(OUT, `revision-request-${appearance.scheme}-${appearance.label}.png`), fullPage: true });

    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'Which storage should we use' })).toBeVisible();
    await expect(page.locator('[data-testid=revision-request]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Request revision' }).click();
    await page.getByRole('button', { name: 'Send revision request' }).click();
    await expect(page.locator('[data-testid=revision-request]')).toHaveText('More context: What counts as one team?');
    await expect(page.getByText('Revising question 1…')).toBeVisible();
  }
});

test('a pending revision holds only its round on the originating page', async ({ page }) => {
  for (const appearance of APPEARANCES) {
    await open(page, 'revision-pending', appearance);
    await expect(page.getByRole('heading', { name: 'Which storage should we use' })).toBeVisible();
    await expect(page.getByText('Revising question 1…')).toBeVisible();
    await expect(page.getByText('This round stays on question 1. Your draft is saved and you can still use the chat.')).toBeVisible();
    await expectLegible(page, '.kq-notice-title');
    await expectLegible(page, '.kq-notice .kq-hint');
    await expect(page.getByRole('radio', { name: 'Local' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Request revision' })).toHaveCount(0);
    // The round disclosure still works while the round waits, and the collapsed header
    // keeps reporting the wait.
    await page.getByRole('button', { name: /Questions from the agent/ }).click();
    await expect(page.locator('.kq-notice')).toBeHidden();
    await expect(page.locator('.kq-collapsed-status')).toContainText('Revising question 1…');
    await expect(page.locator('.kq-progress')).toContainText('Revising ·');
    await page.getByRole('button', { name: /Questions from the agent/ }).click();
    await expect(page.locator('.kq-notice')).toBeVisible();
    await page.screenshot({ path: path.join(OUT, `revision-waiting-${appearance.scheme}-${appearance.label}.png`), fullPage: true });
  }
});

test('an accepted revision reports kept answers and the page that needs a new one', async ({ page }) => {
  for (const appearance of APPEARANCES) {
    await open(page, 'revision-updated', appearance);
    await expect(page.getByText('Questions 1 and 3 updated')).toBeVisible();
    await expect(page.getByText('1: Answer kept · 3: Answer again')).toBeVisible();
    await expectLegible(page, '.kq-notice-title');
    // The completed revision never moved the page.
    await expect(page.getByRole('heading', { name: 'Which storage should we use' })).toBeVisible();
    await expect(page.locator('.kq-context')).toContainText('A team is a group with one lead and a shared queue.');
    await expect(page.getByRole('radio', { name: 'Local' })).toBeChecked();
    await page.screenshot({ path: path.join(OUT, `revision-updated-${appearance.scheme}-${appearance.label}.png`), fullPage: true });

    await page.getByRole('button', { name: 'Go to question 3' }).click();
    await expect(page.getByRole('heading', { name: /How many teams should join the pilot/ })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Your answer' })).toHaveValue('');
    await expect(page.getByRole('textbox', { name: 'Notes for this answer' })).toHaveValue('Keep the rollout small.');
    await expect(page.getByText('pilot-outline.pdf')).toBeVisible();
    // The current page states its own redo and what survived, and offers no jump to itself.
    await expect(page.getByText('Question updated · Answer again')).toBeVisible();
    await expect(page.getByText('Answer again. Your notes and files are still here.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to question 3' })).toHaveCount(0);
    // A direct jump puts the keyboard at the destination, never on the departed page.
    await expect.poll(() => page.evaluate(() => {
      const active = document.activeElement;
      return active?.getAttribute('role') === 'heading' || active?.getAttribute('role') === 'group';
    })).toBe(true);
    await page.screenshot({ path: path.join(OUT, `revision-redo-${appearance.scheme}-${appearance.label}.png`), fullPage: true });

    // Giving the new answer clears the redo state without moving the page.
    await page.getByRole('textbox', { name: 'Your answer' }).fill('Three teams.');
    await expect(page.getByText('3: New answer saved')).toBeVisible();
    await expect(page.getByText('Question updated · Answer again')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Go to question 3' })).toHaveCount(0);
    // Additional Notes kept their own text and the round notice stays available there; the
    // skipped page was already loaded, so it is not announced as a new arrival.
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: 'Additional Notes' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Additional Notes' })).toHaveValue('Share the decision at the next planning session.');
    await expect(page.getByText('Questions 1 and 3 updated')).toBeVisible();
    await expect(page.getByText('New question received.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Answer new question' })).toHaveCount(0);
    await page.screenshot({ path: path.join(OUT, `revision-submit-${appearance.scheme}-${appearance.label}.png`), fullPage: true });
  }
});

test('a failed revision restores the original question and offers a retry', async ({ page }) => {
  for (const appearance of APPEARANCES) {
    await open(page, 'revision-failed', appearance);
    await expect(page.getByText('Question 1 wasn’t revised')).toBeVisible();
    await expect(page.getByText('Keep answering the original question or try again. Your draft is saved.')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Local' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Next' })).toBeEnabled();
    await page.screenshot({ path: path.join(OUT, `revision-failed-${appearance.scheme}-${appearance.label}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Request revision again' }).click();
    await expect(page.getByRole('heading', { name: 'Request revision for question 1' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    // Canceling the retry returns to the failure state it came from.
    await expect(page.getByText('Question 1 wasn’t revised')).toBeVisible();
  }
});

test('a retry cancel returns to the page and trigger it started from', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(HARNESS + '?scenario=question&case=revision-failed');
  const retry = page.getByRole('button', { name: 'Request revision again' });
  // Open the retry from question 2, not from the page it addresses.
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: 'Which theme should we use' })).toBeVisible();
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Request revision for question 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  // Cancel restores question 2 and the retry control that received the action.
  await expect(page.getByRole('heading', { name: 'Which theme should we use' })).toBeVisible();
  await expect(retry).toBeFocused();
  await expect(page.locator('[data-testid=revision-request]')).toHaveCount(0);
  // The same rule holds when the retry is opened on the page it addresses.
  await page.getByRole('button', { name: 'Back' }).click();
  await retry.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: /Which storage should we use/ })).toBeVisible();
  await expect(retry).toBeFocused();
  await page.screenshot({ path: path.join(OUT, 'revision-retry-cancel-origin-dark-narrow.png'), fullPage: true });
});

test('a real page arrival is still announced while a skipped page is not', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(HARNESS + '?scenario=question&case=new-page');
  await page.getByRole('radio', { name: 'Local' }).check();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: 'Additional Notes' })).toBeVisible();
  await page.getByRole('button', { name: 'Add page' }).click();
  await expect(page.getByText('New question received.')).toBeVisible();
  await page.getByRole('button', { name: 'Answer new question' }).click();
  await expect(page.getByRole('heading', { name: 'Which theme should we use' })).toBeVisible();
});

test('the notice copy and the reason fields keep their contrast in both themes', async ({ page }) => {
  for (const appearance of APPEARANCES) {
    await open(page, 'revision-updated', appearance);
    await expectLegible(page, '.kq-notice .kq-hint');
    await page.getByRole('button', { name: 'Go to question 3' }).click();
    await expectLegible(page, '.kq-redo-hint');
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Request revision' }).click();
    // The Reason select and the request Notes field carry a visible 3:1 boundary without
    // focus; the global native theme is unchanged.
    expect(await borderContrastOf(page, '.kq-select')).toBeGreaterThanOrEqual(3);
    expect(await borderContrastOf(page, '.kq-revision-input')).toBeGreaterThanOrEqual(3);
  }
});

test('the reason step keeps a usable target in the real seat on a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(HARNESS + '?scenario=question&case=revision-updated&seat=1');
  // The strip lives in the compact seat with the composer, not in a page-sized mount.
  await expect(page.locator('[data-composer-input]')).toBeVisible();
  await expect(page.locator('[data-kb-dock-strip]')).toBeVisible();
  await page.getByRole('button', { name: 'Request revision' }).click();
  const reason = await page.getByRole('combobox', { name: 'Reason' }).boundingBox();
  const send = await page.getByRole('button', { name: 'Send revision request' }).boundingBox();
  expect(reason!.height).toBeGreaterThanOrEqual(44);
  expect(send!.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('button', { name: 'Send revision request' })).toBeInViewport();
  // The scroll surface and the composer are both reachable in the same short composition.
  const scroll = page.locator('.kq-scroll, .kq-panel').first();
  await expect(scroll).toBeVisible();
  await page.getByRole('combobox', { name: 'Reason' }).focus();
  await expect(page.getByRole('combobox', { name: 'Reason' })).toBeFocused();
  const seat = await page.locator('[data-composer-seat]').boundingBox();
  expect(seat!.y + seat!.height).toBeLessThanOrEqual(560);
  await page.screenshot({ path: path.join(OUT, 'revision-request-short-seat-dark-narrow.png'), fullPage: true });
});
