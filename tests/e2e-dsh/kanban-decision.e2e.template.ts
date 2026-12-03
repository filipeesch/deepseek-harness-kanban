// Plugin-owned real-composition scenario. The runner copies this file into
// $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane runs.
//
// This lane asserts with plain Vitest polling instead of Playwright matchers:
// the checkout's web vitest lane does not register those matchers, so a
// `toBeVisible`-style assertion fails before reaching any product behavior.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Locator } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import { launchWebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const REPLAY_OVERRIDE = process.env.KANBAN_DECISION_OVERRIDE!;
const REVIEW = 'Review the shipped work.';
const OBSERVATION = 'Please ship the copy.';
const WORKFLOW = [
  'name: Decision flow',
  'initial_column: gate',
  'columns:',
  '  - id: intake',
  '    label: Intake',
  '  - id: gate',
  '    label: Gate',
  '    decision:',
  '      question: How should this review proceed?',
  '      context: |',
  '        Address any findings before shipping.',
  '',
  '        The review is finished and its findings are recorded. Nothing else changes in this delivery: the branch, the checks, and the open pull request stay as they are, and this decision only sets what happens next.',
  '',
  '        Choosing to fix keeps the pull request open and returns the task to Intake, where another pass can address the findings before the review runs again. Choosing to ship sends the task to Review with the findings as they stand and ends this delivery here.',
  '',
  '        Two constraints shape the choice. The checks that already passed stay valid for the current commit, so a fix reopens only the parts that changed. The review pass that follows the decision reads the findings and the observation recorded beside it, so anything left unsaid here is not carried forward.',
  '',
  '        The trade-off is time against completeness. A fix costs another pass through the branch and its checks. Shipping accepts the findings as known work that a later card can own, which keeps the queue moving while making that work visible in the record.',
  '',
  '        Both paths leave the task and its conversations intact, and both can be revisited from the History section after the fact. Neither path rewrites the pull request or the branch, and the observation you write here is quoted in the task history and in the stage instruction that follows.',
  '',
  '        The review record keeps the checks that ran and the findings that were raised, so either path can be explained later without replaying the conversation. The difference is only what the task does next.',
  '',
  '        A fix also keeps the same branch and the same pull request, so the reviewer sees one continuous change instead of a replacement.',
  '',
  '        Shipping keeps the open pull request as the record of what was delivered, and the findings stay available for a later card that can own them.',
  '',
  '        Nothing in this decision changes the project, the board, or another task; it applies to this delivery alone, and it changes no other card in the column.',
  '',
  '      options:',
  '        - id: fix',
  '          title: Fix in place',
  '          to: intake',
  '        - id: ship',
  '          title: Ship it',
  '          description: Send it to review.',
  '          to: review',
  '  - id: review',
  '    label: Review',
  '    on_enter_prompt: |',
  '      ' + REVIEW,
  '    allowed_transitions: []',
  '  - id: done',
  '    label: Done',
  '',
].join(String.fromCharCode(10));

const visible = async (target: Locator) => expect.poll(() => target.first().isVisible(), { timeout: 20_000 }).toBe(true);
const count = async (target: Locator, value: number) => expect.poll(() => target.count(), { timeout: 20_000 }).toBe(value);
const attribute = async (target: Locator, name: string, value: string | null) => expect.poll(() => target.first().getAttribute(name), { timeout: 20_000 }).toBe(value);
const contains = async (target: Locator, text: string) => expect.poll(async () => (await target.first().textContent()) ?? '', { timeout: 20_000 }).toContain(text);

it('holds a decision gate, cancels its window, and routes the chosen option with its reason', { timeout: 240_000 }, async () => {
  if (REPLAY_OVERRIDE === undefined) throw new Error('KANBAN_DECISION_OVERRIDE is required');
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-decision-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: REPLAY_OVERRIDE,
  });
  const browserPromise = chromium.launch();
  onTestFinished(async () => { try { await (await browserPromise).close(); } finally { await scaffold.close(); } });
  const browser = await browserPromise;
  const page = await newEnglishPage(browser);
  const projectPath = scaffold.workspaceCwd;

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();

  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog', { name: 'New project' });
  await projectDialog.getByRole('textbox', { name: 'Project name' }).fill('Decision');
  await projectDialog.getByRole('textbox', { name: 'Project path' }).fill(projectPath);
  await projectDialog.getByRole('textbox', { name: 'Project path' }).press('Tab');
  await visible(projectDialog.getByText('No Git repository found'));
  await projectDialog.getByRole('button', { name: 'Save project' }).click();
  await visible(page.getByText('Project saved.'));

  await page.getByRole('tab', { name: 'Boards' }).click();
  await page.getByRole('button', { name: /^Edit board / }).click();
  await page.getByRole('tab', { name: 'Workflow' }).click();
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.insertText(WORKFLOW);
  await expect.poll(async () => (await editor.innerText()).includes('Decision flow'), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(500);
  const save = page.getByRole('button', { name: 'Save workflow' });
  await expect.poll(() => save.isEnabled()).toBe(true);
  await save.click();
  await count(page.locator('[data-column-id="gate"]'), 1);
  await page.getByRole('button', { name: /^Close Board configuration · / }).click();
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();

  await page.getByRole('button', { name: 'New task' }).first().click();
  const newTask = page.getByRole('dialog', { name: 'New task' });
  await newTask.getByRole('textbox', { name: 'Title' }).fill('Gated delivery');
  await newTask.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'Decision' });
  const startNow = newTask.getByRole('checkbox', { name: 'Start execution now' });
  if (await startNow.count()) await startNow.uncheck();
  await newTask.getByRole('button', { name: 'Create task' }).click();
  const openTask = page.getByRole('button', { name: 'Open task Gated delivery' });
  await visible(openTask);
  const card = page.locator('[data-column-id="gate"] [data-task-id]').filter({ has: openTask });
  await count(card, 1);
  await attribute(card, 'data-presence', 'decision');
  await visible(card.locator('.kb-dot[aria-label="Decision needed"]'));
  await contains(card, 'Decision needed');

  // Auto mode on: the gate still holds, because the stage owns its routing.
  await card.locator('.kb-auto-chip').click();
  await attribute(card.locator('.kb-auto-chip'), 'aria-pressed', 'true');

  await openTask.click();
  const drawer = page.locator('.kb-drawer');
  // No conversation means no gate: the card's attention is the only signal.
  await visible(drawer);
  await expect.poll(() => page.locator('.kb-decision').count()).toBe(0);
  // A completed turn must not cross the gate either: open a conversation, send a
  // message, let the replayed turn finish, and assert the card never leaves.
  await drawer.getByRole('button', { name: 'New conversation' }).click();
  await visible(drawer.locator('.kb-preset-cards'));
  await drawer.getByRole('button', { name: /^Standard mode/ }).first().click();
  const composer = drawer.locator('[data-composer-input][contenteditable="true"]').last();
  await visible(composer);
  await composer.fill('Review this while the gate waits.');
  await composer.press('Enter');
  await visible(drawer.getByText('Gate turn received.'));
  await count(page.locator('[data-column-id="gate"] [data-task-id]').filter({ has: openTask }), 1);
  await attribute(card.locator('.kb-auto-chip'), 'aria-pressed', 'true');
  const panel = drawer.locator('.kb-decision');
  await visible(panel);
  await contains(panel, 'How should this review proceed?');
  await contains(panel, 'Address any findings before shipping.');
  // The gate is docked above the composer, not pinned to the drawer's top, and the
  // drawer shows exactly one of them.
  const gateBox = await panel.boundingBox();
  const composerBox = await composer.boundingBox();
  expect(gateBox !== null && composerBox !== null && gateBox.y + gateBox.height <= composerBox.y + 1).toBe(true);
  expect(await page.locator('.kb-decision').count()).toBe(1);
  // The gate lives in the same composer seat as the native input, not above the drawer.
  const composerHandle = await composer.elementHandle();
  const sharesSeat = await panel.evaluate((element, composerElement) => {
    const gateSeat = element.closest('[data-composer-seat]');
    const composerSeat = (composerElement as Element).closest('[data-composer-seat]');
    return gateSeat !== null && gateSeat === composerSeat;
  }, composerHandle);
  expect(sharesSeat).toBe(true);
  // The gate starts unanswered and its confirm action is unavailable until a choice is made.
  const confirm = panel.getByRole('button', { name: 'Confirm choice' });
  expect(await confirm.isDisabled()).toBe(true);
  // Collapsing keeps the header above the composer and preserves an answer already entered.
  const gateHeader = panel.getByRole('button', { name: /Decision needed/ });
  await panel.getByRole('radio', { name: 'Ship it' }).check();
  await panel.getByRole('textbox', { name: 'Observation' }).fill('Keep this observation.');
  await gateHeader.click();
  await attribute(gateHeader, 'aria-expanded', 'false');
  await count(panel.locator('.kq-scroll'), 0);
  await gateHeader.click();
  await attribute(gateHeader, 'aria-expanded', 'true');
  await count(panel.locator('.kq-scroll'), 1);
  await expect.poll(() => panel.getByRole('textbox', { name: 'Observation' }).inputValue()).toBe('Keep this observation.');
  await expect.poll(() => panel.getByRole('radio', { name: 'Ship it' }).isChecked()).toBe(true);
  // A retained draft keeps the gate answerable.
  await expect.poll(() => confirm.isEnabled()).toBe(true);

  // The explanation is longer than the docked body, so the body scrolls. This block is the
  // real-composition check of the interaction the change adds, and its captures are the
  // current evidence for the approved v1.1 reference.
  await mkdir(join(KANBAN_ROOT, '.verification'), { recursive: true });
  await page.setViewportSize({ width: 1_000, height: 900 });
  const gateBody = panel.locator('.kq-scroll');
  const gateCue = panel.locator('.kq-cue');
  const reading = () => panel.evaluate(element => {
    const strip = element.querySelector('.kq-strip');
    const panelBody = element.querySelector('.kq-panel');
    const body = element.querySelector('.kq-scroll');
    if (strip === null || body === null) return { overflow: false, surface: null as string | null, docked: false };
    const scrolls = (node: Element | null) => {
      if (node === null) return false;
      const overflow = getComputedStyle(node).overflowY;
      return (overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1;
    };
    // The fallbacks scroll the panel below the header; the ordinary dock scrolls the body.
    const surface = scrolls(panelBody) ? 'panel' : scrolls(body) ? 'body' : scrolls(strip) ? 'panel' : null;
    return { overflow: surface !== null, surface, docked: strip.closest('[data-kb-dock-tight],[data-kb-dock-panel],[data-kb-dock-launcher]') === null };
  });
  await expect.poll(async () => (await reading()).overflow, { timeout: 20_000 }).toBe(true);
  expect((await reading()).docked).toBe(true);
  expect((await reading()).surface).toBe('body');
  // The entry state: the explanation starts at the top with the decision still below the
  // body, so the cue marks the lower edge.
  await gateBody.evaluate(element => { element.scrollTop = 0; });
  await expect.poll(() => gateCue.isVisible(), { timeout: 5_000 }).toBe(true);
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification', 'e2e-decision-context-desktop.png') });
  // The surface is named and enters the tab order before the answer controls.
  await gateHeader.focus();
  await page.keyboard.press('Tab');
  const focusedSurface = await page.evaluate(() => ({
    label: document.activeElement?.getAttribute('aria-label') ?? null,
    scrolls: document.activeElement !== null && (document.activeElement as HTMLElement).scrollHeight > (document.activeElement as HTMLElement).clientHeight + 1,
  }));
  expect(focusedSurface.label).toBe('Decision details');
  expect(focusedSurface.scrolls).toBe(true);
  // The cue yields to the focus ring it would otherwise cover.
  expect(await gateCue.isVisible()).toBe(false);
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification', 'e2e-decision-context-keyboard.png') });
  await page.keyboard.press('PageDown');
  await expect.poll(() => gateBody.evaluate(element => element.scrollTop), { timeout: 5_000 }).toBeGreaterThan(0);
  // The end of the explanation shows the question, and the cue goes without moving the footer.
  const footerBefore = await panel.locator('.kq-footer').boundingBox();
  await gateBody.evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect(await gateCue.isVisible()).toBe(false);
  const footerAfter = await panel.locator('.kq-footer').boundingBox();
  expect(footerBefore !== null && footerAfter !== null && Math.abs(footerBefore.y - footerAfter.y) <= 1).toBe(true);
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification', 'e2e-decision-context-scrolled.png') });
  // The narrow conversation in both appearances keeps its header, body, and action inside
  // the visible conversation.
  await page.setViewportSize({ width: 360, height: 640 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')), { timeout: 5_000 }).toBe(colorScheme === 'dark');
    const strip = await panel.locator('.kq-strip').boundingBox();
    const footer = await panel.locator('.kq-footer').boundingBox();
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    expect(strip !== null && strip.y >= 0).toBe(true);
    expect(footer !== null && footer.y + footer.height <= viewportHeight + 1).toBe(true);
    await page.screenshot({ path: join(KANBAN_ROOT, '.verification', 'e2e-decision-context-360-' + colorScheme + '.png') });
  }
  await page.emulateMedia({ colorScheme: null });
  // A conversation too short for the fixed controls keeps the explanation reachable in its
  // own fallback surface, without the dock's cue.
  await page.setViewportSize({ width: 360, height: 420 });
  await expect.poll(async () => (await reading()).overflow, { timeout: 20_000 }).toBe(true);
  const compact = await reading();
  if (!compact.docked) expect(await gateCue.isVisible()).toBe(false);
  const compactSurface = compact.surface === 'panel' ? panel.locator('.kq-strip') : gateBody;
  await compactSurface.evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect(await confirm.boundingBox() !== null).toBe(true);
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification', 'e2e-decision-context-compact.png') });
  // Back to the ordinary conversation for the rest of the scenario.
  await page.setViewportSize({ width: 1_680, height: 1_000 });
  await expect.poll(async () => (await reading()).docked, { timeout: 20_000 }).toBe(true);

  // Choose, start the window, and cancel it: nothing may be applied.
  await panel.getByRole('radio', { name: 'Ship it' }).check();
  await expect.poll(() => confirm.isEnabled()).toBe(true);
  await confirm.click();
  await visible(panel.getByRole('button', { name: 'Cancel', exact: true }));
  await visible(card.getByRole('button', { name: /Moving to Review in \d+ seconds/ }));
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await count(panel.getByRole('button', { name: 'Cancel', exact: true }), 0);
  await count(card, 1);
  await page.waitForTimeout(5_500);
  await count(page.locator('[data-column-id="gate"] [data-task-id]').filter({ has: openTask }), 1);

  // Confirm again and let the window close; the host routes the card.
  await panel.getByRole('textbox', { name: 'Observation' }).fill(OBSERVATION);
  await confirm.click();
  const cardInReview = page.locator('[data-column-id="review"] [data-task-id]').filter({ has: openTask });
  await count(cardInReview, 1);
  await count(page.locator('.kb-card-countdown'), 0);

  const conversation = drawer.locator('.kb-conversation-window');
  const stageRows = () => conversation.locator('[data-disclosure-row]').filter({ hasText: 'stage-instruction' });
  await count(stageRows(), 1);
  await stageRows().first().click();
  const body = conversation.locator('[data-context-injection-body]').last();
  await contains(body, REVIEW);
  await contains(body, 'Transition reason (from Gate):');
  await contains(body, 'Decision: Ship it');
  await contains(body, 'Observation: ' + OBSERVATION);

  await drawer.getByRole('tab', { name: 'History' }).click();
  const history = drawer.locator('.kb-history');
  await contains(history, 'Moved by a decision');
  await contains(history, 'Decision: Ship it');
  await contains(history, OBSERVATION);
});