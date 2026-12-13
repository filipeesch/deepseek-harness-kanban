// Plugin-owned real-composition scenario for Coordination Plan entry gates.
// The runner copies this file into the staged test tree and removes it afterwards.
//
// Two scenarios share this lane:
// 1. The declared-route scenario authors a real plan through the planner-preset
//    product tools and drives two successive auto-mode-off gated routes on one card
//    with the real mounted set_next_transition tool (replayed model turns). Each hold
//    asserts zero destination entries and zero sends; each release asserts exactly one
//    entry and one exact native append carrying that release's own frozen paragraph.
//    The second gate is stopped, patched, and restarted (Stop-patch-Start), and a
//    native plugin reload sits between the held request and Start and after the final
//    append to prove exact identity survives a restart without a blind resend.
// 2. The manual scenario keeps positive no-agent coverage: a manual move is held while
//    the milestone is missing, the milestone move commits exactly one release, and the
//    destination instruction delivers the frozen paragraph once.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Locator } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import { SessionId } from '@deepseek-ai/dsh-session';
import './kanban-e2e-setup.ts';
import { launchWebScaffold, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';
import type { Agent } from '@deepseek-ai/dsh-agent';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const MANUAL_OVERRIDE = process.env.KANBAN_COORDINATION_MANUAL_OVERRIDE!;
const DECLARED_OVERRIDE = process.env.KANBAN_COORDINATION_DECLARED_OVERRIDE!;
const PLANNER = 'kanban-project-planner';
const OWNER = 'Plan the coordination';
const MEMBER = 'Implement saved filters';
const MILESTONE_A = 'Define filter contract';
const MILESTONE_B = 'Approve the filter rollout';
const TODO_INSTRUCTION = 'Begin the Todo stage.';
const ALPHA_INSTRUCTION = 'Begin the Alpha stage.';
const BETA_INSTRUCTION = 'Begin the Beta stage.';
const PARAGRAPH_A = 'Read the filter contract in the milestone card before implementing the saved filters.';
const PARAGRAPH_B = 'Wait for the rollout approval before publishing the saved filters.';
const PATCHED_PARAGRAPH_B = 'Ship the saved filters only after the approved rollout revision is recorded.';
const WORKFLOW = [
  'name: Coordination flow',
  'initial_column: todo',
  'columns:',
  '  - id: todo',
  '    label: Todo',
  '    on_enter_prompt: |',
  '      ' + TODO_INSTRUCTION,
  '    allowed_transitions: [alpha, milestone-a, milestone-b]',
  '  - id: alpha',
  '    label: Alpha',
  '    on_enter_prompt: |',
  '      ' + ALPHA_INSTRUCTION,
  '    allowed_transitions: [beta]',
  '  - id: beta',
  '    label: Beta',
  '    on_enter_prompt: |',
  '      ' + BETA_INSTRUCTION,
  '    allowed_transitions: []',
  '  - id: milestone-a',
  '    label: Milestone A',
  '  - id: milestone-b',
  '    label: Milestone B',
  '',
].join('\n');

const visible = async (target: Locator) => expect.poll(() => target.first().isVisible(), { timeout: 20_000 }).toBe(true);
const count = async (target: Locator, value: number) => expect.poll(() => target.count(), { timeout: 20_000 }).toBe(value);
const attribute = async (target: Locator, name: string, value: string | null) => expect.poll(() => target.first().getAttribute(name), { timeout: 20_000 }).toBe(value);
const contains = async (target: Locator, text: string) => expect.poll(async () => (await target.first().textContent()) ?? '', { timeout: 20_000 }).toContain(text);

/** The tools one agent is actually offered on a step, after every activation gate. */
async function admitted(scaffold: WebScaffold, agent: Agent): Promise<string[]> {
  const set = await scaffold.ctx.tools.resolve({
    agent,
    modelSelection: { provider: 'test', model: 'test' },
    signal: new AbortController().signal,
  });
  const names = [...set.view(agent).keys()];
  set.dispose();
  return names;
}

/** Run one tool the way a model step does: resolve the admitted set, then execute. */
async function run(scaffold: WebScaffold, agent: Agent, name: string, args: Record<string, unknown>) {
  const toolSet = await scaffold.ctx.tools.resolve({
    agent,
    modelSelection: { provider: 'test', model: 'test' },
    signal: new AbortController().signal,
  });
  try {
    const batch = await scaffold.ctx.tools.execute({
      agent,
      signal: new AbortController().signal,
      toolSet,
      calls: [{ type: 'tool-call', id: ('coordination-' + name) as never, name, arguments: JSON.stringify(args) }],
    });
    expect(batch.results).toHaveLength(1);
    return batch.results[0]!.result;
  } finally { toolSet.dispose(); }
}

function unwrap(result: any): any {
  if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message);
  return result.value;
}

/** One card's host identity, read from the board the person is looking at. */
async function cardId(page: Awaited<ReturnType<typeof newEnglishPage>>, title: string): Promise<string> {
  const card = page.locator('[data-task-id]').filter({ hasText: title }).first();
  await visible(card);
  const value = await card.getAttribute('data-task-id');
  if (value === null || value.length === 0) throw new Error('card id is unavailable for ' + title);
  return value;
}

/** The current full snapshot from the real mounted controller. */
async function snapshot(scaffold: WebScaffold): Promise<any> {
  const controller = scaffold.ctx.get('kanbanController') as any;
  if (controller === undefined) throw new Error('The built plugin did not activate its native controller.');
  return unwrap(await controller.snapshot({}));
}

function taskOf(state: any, taskId: string): any {
  for (const hub of state.state.hubs) {
    const task = hub.tasks.find((value: any) => value.id === taskId);
    if (task !== undefined) return { hub, task };
  }
  return undefined;
}

function releasesOf(state: any, taskId: string): any[] {
  return state.state.hubs.flatMap((hub: any) => (hub.coordination?.releases ?? []).filter((value: any) => value.taskId === taskId));
}

/**
 * Every durable stage-instruction append of one task's conversations for one
 * destination stage: the exact native evidence the receipt settles on.
 */
async function stageAppends(scaffold: WebScaffold, task: any, columnId: string): Promise<any[]> {
  const query = scaffold.ctx.get('sessionQuery') as any;
  if (query === undefined) throw new Error('The scaffold did not compose sessionQuery.');
  const found: any[] = [];
  for (const sessionId of task.sessionIds) {
    const observation = await query.observeSession(SessionId(sessionId), { projectionMode: 'none', signal: AbortSignal.timeout(10_000) });
    try {
      for (const event of observation.events) {
        if (event.type === 'user/message' && event.data?.source?.kind === 'stage-instruction' && event.data.source.columnId === columnId) found.push({ sessionId, event });
      }
    } finally { observation[Symbol.dispose]?.(); }
  }
  return found;
}

function textOf(event: any): string {
  return JSON.stringify(event.data?.content ?? '');
}

/** Every durable event of one conversation, read through the native query service. */
async function sessionEvents(scaffold: WebScaffold, sessionId: string): Promise<any[]> {
  const query = scaffold.ctx.get('sessionQuery') as any;
  if (query === undefined) throw new Error('The scaffold did not compose sessionQuery.');
  const observation = await query.observeSession(SessionId(sessionId), { projectionMode: 'none', signal: AbortSignal.timeout(10_000) });
  try { return [...observation.events]; } finally { observation[Symbol.dispose]?.(); }
}

/** Reload the native plugin through the public plugin manager: a real restart over the same storage. */
async function reloadPlugin(scaffold: WebScaffold): Promise<void> {
  const manager = scaffold.ctx.get('pluginManager') as any;
  expect(manager, 'Native profile must compose the public plugin manager.').toBeDefined();
  expect((await manager.setBundleEnabled('dsh-kanban', false)).application).toBe('applied');
  expect((await manager.setBundleEnabled('dsh-kanban', true)).application).toBe('applied');
  await expect.poll(() => Boolean(scaffold.ctx.get('kanbanController')), { timeout: 30_000 }).toBe(true);
}

/** Reload the page after a plugin reload so the client binds the restarted controller. */
async function reopenBoard(page: Awaited<ReturnType<typeof newEnglishPage>>): Promise<void> {
  await page.reload({ waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
}

it('declares two successive gated routes, releases each once, and survives Stop-patch-Start and native reloads', { timeout: 360_000 }, async () => {
  if (DECLARED_OVERRIDE === undefined) throw new Error('KANBAN_COORDINATION_DECLARED_OVERRIDE is required');
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-coordination-declared-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: DECLARED_OVERRIDE,
  });
  const browserPromise = chromium.launch();
  onTestFinished(async () => { try { await (await browserPromise).close(); } finally { await scaffold.close(); } });
  const browser = await browserPromise;
  const page = await newEnglishPage(browser);

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();

  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog', { name: 'New project' });
  await projectDialog.getByRole('textbox', { name: 'Project name' }).fill('Coordination');
  await projectDialog.getByRole('textbox', { name: 'Project path' }).fill(scaffold.workspaceCwd);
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
  await expect.poll(async () => (await editor.innerText()).includes('Coordination flow'), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(500);
  const save = page.getByRole('button', { name: 'Save workflow' });
  await expect.poll(() => save.isEnabled()).toBe(true);
  await save.click();
  await count(page.locator('[data-column-id="alpha"]'), 1);
  await count(page.locator('[data-column-id="beta"]'), 1);
  await page.getByRole('button', { name: /^Close Board configuration · / }).click();
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();

  for (const title of [OWNER, MEMBER, MILESTONE_A, MILESTONE_B]) {
    await page.getByRole('button', { name: 'New task' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.getByRole('textbox', { name: 'Title' }).fill(title);
    await dialog.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'Coordination' });
    const start = dialog.getByRole('checkbox', { name: 'Start execution now' });
    if (await start.isVisible().catch(() => false) && await start.isChecked().catch(() => false)) await start.uncheck();
    await dialog.getByRole('button', { name: 'Create task' }).click();
    await visible(page.getByRole('button', { name: 'Open task ' + title }));
  }
  await count(page.locator('[data-column-id="todo"] [data-task-id]'), 4);
  const ownerId = await cardId(page, OWNER);
  const memberId = await cardId(page, MEMBER);
  const milestoneAId = await cardId(page, MILESTONE_A);
  const milestoneBId = await cardId(page, MILESTONE_B);

  const created = await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd, agentPreset: PLANNER });
  const planner = scaffold.ctx.agents.get(created.sessionId)!;
  expect(planner).toBeDefined();
  expect(scaffold.ctx.agentPresets.presetForSession(planner.session)).toBe(PLANNER);

  const plan = await run(scaffold, planner, 'create_coordination_plan', {
    owner_task_id: ownerId,
    members: [memberId, milestoneAId, milestoneBId],
  });
  expect(plan.isError).toBe(false);
  const createdPlan = plan.value as { planId: string; state: string; revision: number };
  expect(createdPlan.state).toBe('draft');
  expect(createdPlan.revision).toBe(1);

  const patched = await run(scaffold, planner, 'patch_coordination_plan', {
    plan_id: createdPlan.planId,
    expected_revision: 1,
    upsert_gates: [
      {
        task_id: memberId,
        column_id: 'alpha',
        prerequisites: [{ task_id: milestoneAId, column_id: 'milestone-a' }],
        unlock_context: PARAGRAPH_A,
      },
      {
        task_id: memberId,
        column_id: 'beta',
        prerequisites: [{ task_id: milestoneBId, column_id: 'milestone-b' }],
        unlock_context: PARAGRAPH_B,
      },
    ],
  });
  expect(patched.isError).toBe(false);
  const patchedPlan = patched.value as { revision: number; gates: Array<{ id: string; taskId: string; columnId: string; unlockContext: string }> };
  expect(patchedPlan.revision).toBe(2);
  expect(patchedPlan.gates).toHaveLength(2);
  const gateA = patchedPlan.gates.find(gate => gate.columnId === 'alpha')!;
  const gateB = patchedPlan.gates.find(gate => gate.columnId === 'beta')!;
  expect(gateA.unlockContext).toBe(PARAGRAPH_A);
  expect(gateB.unlockContext).toBe(PARAGRAPH_B);

  const started = await run(scaffold, planner, 'start_coordination_plan', {
    plan_id: createdPlan.planId,
    expected_revision: 2,
  });
  expect(started.isError).toBe(false);
  expect((started.value as { state: string; activeRevision?: number }).state).toBe('active');
  expect((started.value as { activeRevision?: number }).activeRevision).toBe(2);

  await reopenBoard(page);
  await count(page.locator('[data-column-id="todo"] [data-task-id]'), 4);
  const openMember = page.getByRole('button', { name: 'Open task ' + MEMBER, exact: true });
  const memberIn = (columnId: string) => page.locator('[data-column-id="' + columnId + '"] [data-task-id]').filter({ has: openMember });
  const cardInTodo = memberIn('todo');
  await count(cardInTodo, 1);
  // Auto mode is never enabled on either leg.
  await attribute(cardInTodo.locator('.kb-auto-chip'), 'aria-pressed', 'false');

  // Leg one source turn: the real mounted set_next_transition tool declares Alpha.
  const firstTurn = scaffold.whenTurnSettled(90_000);
  await cardInTodo.getByRole('button', { name: 'Run Todo instruction' }).click();
  const worktreeQuestion = page.getByRole('dialog', { name: 'Create a worktree?' });
  if (await worktreeQuestion.isVisible().catch(() => false)) {
    await worktreeQuestion.getByRole('button', { name: 'Continue in base project' }).click();
    await expect(worktreeQuestion).toHaveCount(0);
  }
  await firstTurn;

  await expect.poll(async () => taskOf(await snapshot(scaffold), memberId)?.task.pendingTransition?.coordination?.gateId, { timeout: 20_000 }).toBe(gateA.id);
  const afterFirstDeclaration = await snapshot(scaffold);
  const firstMember = taskOf(afterFirstDeclaration, memberId)!;
  expect(firstMember.task.columnId).toBe('todo');
  expect(firstMember.task.recordedTransition?.columnId).toBe('alpha');
  expect(firstMember.task.pendingTransition?.origin).toBe('agent');
  expect(firstMember.task.pendingTransition?.mode).toBe('run');
  expect(firstMember.task.pendingTransition?.coordination?.gateId).toBe(gateA.id);
  expect(releasesOf(afterFirstDeclaration, memberId)).toHaveLength(0);
  let todoAppends = await stageAppends(scaffold, firstMember.task, 'todo');
  expect(todoAppends).toHaveLength(1);
  expect(await stageAppends(scaffold, firstMember.task, 'alpha')).toHaveLength(0);
  expect(await stageAppends(scaffold, firstMember.task, 'beta')).toHaveLength(0);
  await count(memberIn('todo'), 1);
  const hold = cardInTodo.locator('.kb-card-status-line.is-hold');
  await count(hold, 1);
  await contains(hold, 'Held for Alpha · Waiting for ' + MILESTONE_A + ' to enter Milestone A.');

  // Real restart boundary while the request is held: no destination entry, no send.
  const heldGate = firstMember.task.pendingTransition.id;
  await reloadPlugin(scaffold);
  await reopenBoard(page);
  await count(page.locator('[data-column-id="todo"] [data-task-id]'), 4);
  const heldAfterRestart = taskOf(await snapshot(scaffold), memberId)!;
  expect(heldAfterRestart.task.columnId).toBe('todo');
  expect(heldAfterRestart.task.pendingTransition?.id).toBe(heldGate);
  expect(heldAfterRestart.task.pendingTransition?.coordination?.gateId).toBe(gateA.id);
  expect(await stageAppends(scaffold, heldAfterRestart.task, 'alpha')).toHaveLength(0);
  expect(await stageAppends(scaffold, heldAfterRestart.task, 'beta')).toHaveLength(0);
  await attribute(cardInTodo.locator('.kb-auto-chip'), 'aria-pressed', 'false');

  // The milestone move releases the held entry without another source turn. The
  // released Alpha instruction starts the destination turn, which declares Beta.
  const alphaTurn = scaffold.whenTurnSettled(90_000);
  await page.getByRole('button', { name: 'Open task ' + MILESTONE_A, exact: true }).click();
  const drawer = page.locator('.kb-drawer');
  await visible(drawer);
  await drawer.getByLabel('Move task to').selectOption({ label: 'Milestone A' });
  await count(page.locator('[data-column-id="milestone-a"] [data-task-id]').filter({ has: page.getByRole('button', { name: 'Open task ' + MILESTONE_A, exact: true }) }), 1);
  await page.getByRole('button', { name: 'Close task details' }).click();
  await alphaTurn;

  await expect.poll(async () => taskOf(await snapshot(scaffold), memberId)?.task.columnId, { timeout: 20_000 }).toBe('alpha');
  await expect.poll(async () => (await stageAppends(scaffold, taskOf(await snapshot(scaffold), memberId)!.task, 'alpha')).length, { timeout: 20_000 }).toBe(1);
  await expect.poll(async () => taskOf(await snapshot(scaffold), memberId)?.task.pendingTransition?.coordination?.gateId, { timeout: 20_000 }).toBe(gateB.id);
  const afterAlphaRelease = await snapshot(scaffold);
  const alphaMember = taskOf(afterAlphaRelease, memberId)!;
  expect(alphaMember.task.columnId).toBe('alpha');
  expect(alphaMember.task.recordedTransition?.columnId).toBe('beta');
  expect(alphaMember.task.pendingTransition?.origin).toBe('agent');
  expect(alphaMember.task.pendingTransition?.mode).toBe('run');
  expect(alphaMember.task.pendingTransition?.coordination?.gateId).toBe(gateB.id);
  // The member moves on the ordinary agent surface: it holds the real mounted
  // transition tool and never the planner-only coordination plan tools.
  const memberAgent = scaffold.ctx.agents.get(SessionId(alphaMember.task.sessionIds[0]))!;
  const memberTools = await admitted(scaffold, memberAgent);
  expect(memberTools).toContain('set_next_transition');
  for (const name of ['create_coordination_plan', 'patch_coordination_plan', 'start_coordination_plan', 'stop_coordination_plan']) {
    expect(memberTools, name).not.toContain(name);
  }
  const alphaAppends = await stageAppends(scaffold, alphaMember.task, 'alpha');
  expect(alphaAppends).toHaveLength(1);
  expect(textOf(alphaAppends[0]!.event)).toContain(PARAGRAPH_A);
  expect(textOf(alphaAppends[0]!.event)).not.toContain(PARAGRAPH_B);
  const alphaReleases = releasesOf(afterAlphaRelease, memberId);
  expect(alphaReleases).toHaveLength(1);
  const alphaRelease = alphaReleases[0]!;
  expect(alphaRelease.columnId).toBe('alpha');
  expect(alphaRelease.paragraph).toBe(PARAGRAPH_A);
  expect(alphaRelease.outcome).toBe('confirmed');
  expect(alphaRelease.entryId).toBe(alphaMember.task.stageEntry.id);
  expect(alphaRelease.requestId).toBe(alphaAppends[0]!.event.data.source.requestId);
  expect(alphaRelease.sessionId).toBe(alphaAppends[0]!.sessionId);
  expect(await stageAppends(scaffold, alphaMember.task, 'beta')).toHaveLength(0);
  await count(page.locator('[data-column-id="beta"] [data-task-id]'), 0);
  const betaHold = memberIn('alpha').locator('.kb-card-status-line.is-hold');
  await count(betaHold, 1);
  await contains(betaHold, 'Held for Beta · Waiting for ' + MILESTONE_B + ' to enter Milestone B.');

  // Stop the plan, prove the milestone move does not release while stopped, and
  // patch only the second gate's paragraph to a new reviewed revision.
  const stopped = await run(scaffold, planner, 'stop_coordination_plan', { plan_id: createdPlan.planId });
  expect(stopped.isError).toBe(false);
  expect((stopped.value as { state: string }).state).toBe('stopped');

  await page.getByRole('button', { name: 'Open task ' + MILESTONE_B, exact: true }).click();
  await visible(drawer);
  await drawer.getByLabel('Move task to').selectOption({ label: 'Milestone B' });
  await count(page.locator('[data-column-id="milestone-b"] [data-task-id]').filter({ has: page.getByRole('button', { name: 'Open task ' + MILESTONE_B, exact: true }) }), 1);
  await page.getByRole('button', { name: 'Close task details' }).click();
  await new Promise(resolve => setTimeout(resolve, 400));
  const whileStopped = await snapshot(scaffold);
  const stoppedMember = taskOf(whileStopped, memberId)!;
  expect(stoppedMember.task.columnId).toBe('alpha');
  expect(stoppedMember.task.pendingTransition?.coordination?.planState).toBe('stopped');
  expect(await stageAppends(scaffold, stoppedMember.task, 'beta')).toHaveLength(0);
  expect(releasesOf(whileStopped, memberId)).toHaveLength(1);

  const repatched = await run(scaffold, planner, 'patch_coordination_plan', {
    plan_id: createdPlan.planId,
    expected_revision: 2,
    upsert_gates: [{
      gate_id: gateB.id,
      task_id: memberId,
      column_id: 'beta',
      prerequisites: [{ task_id: milestoneBId, column_id: 'milestone-b' }],
      unlock_context: PATCHED_PARAGRAPH_B,
    }],
  });
  expect(repatched.isError).toBe(false);
  const repatchedPlan = repatched.value as { revision: number; gates: Array<{ id: string; columnId: string; unlockContext: string }> };
  expect(repatchedPlan.revision).toBe(3);
  expect(repatchedPlan.gates.find(gate => gate.id === gateB.id)!.unlockContext).toBe(PATCHED_PARAGRAPH_B);
  expect(await stageAppends(scaffold, taskOf(await snapshot(scaffold), memberId)!.task, 'beta')).toHaveLength(0);
  expect(releasesOf(await snapshot(scaffold), memberId)).toHaveLength(1);

  // Restart boundary between the patched reviewed revision and Start: the stopped
  // hold survives with zero destination entries and zero sends.
  await reloadPlugin(scaffold);
  await reopenBoard(page);
  const heldAcrossPatch = taskOf(await snapshot(scaffold), memberId)!;
  expect(heldAcrossPatch.task.columnId).toBe('alpha');
  expect(heldAcrossPatch.task.pendingTransition?.coordination?.planState).toBe('stopped');
  expect(await stageAppends(scaffold, heldAcrossPatch.task, 'beta')).toHaveLength(0);
  expect(releasesOf(await snapshot(scaffold), memberId)).toHaveLength(1);

  // Fault around the append: the native append is durable, but every classification
  // of it reports 'queued' so the receipt stays pending after the drain finishes. A
  // native reload must then confirm from that exact append without resending it.
  const faultingApp = (scaffold.ctx.get('kanbanController') as any).app;
  const nativeClassify = faultingApp.classifyStageDelivery.bind(faultingApp);
  let faultFired = false;
  faultingApp.classifyStageDelivery = async (sessionId: string, requestId: string) => {
    const evidence = await nativeClassify(sessionId, requestId);
    if (evidence === 'appended') { faultFired = true; return 'queued'; }
    return evidence;
  };

  // Start of the patched revision is the only edge that releases the second gate.
  const startPlanner = await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd, agentPreset: PLANNER });
  const plannerAfterReload = scaffold.ctx.agents.get(startPlanner.sessionId)!;
  expect(plannerAfterReload).toBeDefined();
  const betaTurn = scaffold.whenTurnSettled(90_000);
  const restarted = await run(scaffold, plannerAfterReload, 'start_coordination_plan', {
    plan_id: createdPlan.planId,
    expected_revision: 3,
  });
  expect(restarted.isError).toBe(false);
  expect((restarted.value as { state: string; activeRevision?: number }).state).toBe('active');
  expect((restarted.value as { activeRevision?: number }).activeRevision).toBe(3);
  await betaTurn;
  await expect.poll(async () => taskOf(await snapshot(scaffold), memberId)?.task.pendingTransition === undefined, { timeout: 20_000 }).toBe(true);

  // The native append is durable while the release receipt is still pending and the
  // drain has finished. This is the injection point for the reload.
  const inFlight = await snapshot(scaffold);
  const inFlightMember = taskOf(inFlight, memberId)!.task;
  expect(inFlightMember.columnId).toBe('beta');
  expect(inFlightMember.pendingTransition).toBeUndefined();
  const inFlightAppends = await stageAppends(scaffold, inFlightMember, 'beta');
  expect(inFlightAppends).toHaveLength(1);
  const inFlightRelease = releasesOf(inFlight, memberId).find(release => release.columnId === 'beta')!;
  expect(inFlightRelease.outcome).toBe('pending');
  expect(inFlightRelease.requestId).toBe(inFlightAppends[0]!.event.data.source.requestId);
  expect(faultFired).toBe(true);

  // Reload the plugin while the receipt has not settled: startup recovery must
  // confirm from the exact append and never resend it.
  await reloadPlugin(scaffold);
  await reopenBoard(page);

  await expect.poll(async () => taskOf(await snapshot(scaffold), memberId)?.task.columnId, { timeout: 20_000 }).toBe('beta');
  await expect.poll(async () => (await stageAppends(scaffold, taskOf(await snapshot(scaffold), memberId)!.task, 'beta')).length, { timeout: 20_000 }).toBe(1);
  await expect.poll(async () => releasesOf(await snapshot(scaffold), memberId).find(release => release.columnId === 'beta')?.outcome, { timeout: 20_000 }).toBe('confirmed');
  const afterBetaRelease = await snapshot(scaffold);
  const betaMember = taskOf(afterBetaRelease, memberId)!;
  expect(betaMember.task.columnId).toBe('beta');
  const betaAppends = await stageAppends(scaffold, betaMember.task, 'beta');
  expect(betaAppends).toHaveLength(1);
  expect(textOf(betaAppends[0]!.event)).toContain(PATCHED_PARAGRAPH_B);
  expect(textOf(betaAppends[0]!.event)).not.toContain(PARAGRAPH_B);
  const betaReleases = releasesOf(afterBetaRelease, memberId);
  expect(betaReleases).toHaveLength(2);
  const betaRelease = betaReleases.find(release => release.columnId === 'beta')!;
  expect(betaRelease.paragraph).toBe(PATCHED_PARAGRAPH_B);
  expect(betaRelease.planRevision).toBe(3);
  expect(betaRelease.outcome).toBe('confirmed');
  expect(betaRelease.entryId).toBe(betaMember.task.stageEntry.id);
  expect(betaRelease.requestId).toBe(betaAppends[0]!.event.data.source.requestId);
  expect(betaRelease.requestId).toBe(inFlightRelease.requestId);
  expect(betaRelease.sessionId).toBe(betaAppends[0]!.sessionId);
  // Recovery settled the exact receipt from the native append; the append was not
  // duplicated and no blind resend was attempted.
  expect(betaMember.task.pendingTransition).toBeUndefined();
  expect(await stageAppends(scaffold, betaMember.task, 'alpha')).toHaveLength(1);
  expect(await stageAppends(scaffold, betaMember.task, 'todo')).toHaveLength(todoAppends.length);

  // Exact-identity reopen after the terminal append: the same release stays confirmed
  // with one native append and no blind resend.
  const beforeReopen = await snapshot(scaffold);
  const releaseIdsBefore = releasesOf(beforeReopen, memberId).map(release => release.id).sort();
  const alphaRequestBefore = (await stageAppends(scaffold, betaMember.task, 'alpha'))[0]!.event.data.source.requestId;
  const betaRequestBefore = betaAppends[0]!.event.data.source.requestId;
  await reloadPlugin(scaffold);
  await reopenBoard(page);
  const afterReopen = await snapshot(scaffold);
  const reopenedMember = taskOf(afterReopen, memberId)!;
  const reopenedAlpha = await stageAppends(scaffold, reopenedMember.task, 'alpha');
  const reopenedBeta = await stageAppends(scaffold, reopenedMember.task, 'beta');
  expect(reopenedAlpha).toHaveLength(1);
  expect(reopenedBeta).toHaveLength(1);
  expect(reopenedAlpha[0]!.event.data.source.requestId).toBe(alphaRequestBefore);
  expect(reopenedBeta[0]!.event.data.source.requestId).toBe(betaRequestBefore);
  const reopenedReleases = releasesOf(afterReopen, memberId);
  expect(reopenedReleases.map(release => release.id).sort()).toEqual(releaseIdsBefore);
  expect(reopenedReleases.every(release => release.outcome === 'confirmed')).toBe(true);
  expect(reopenedReleases.find(release => release.id === betaRelease.id)?.paragraph).toBe(PATCHED_PARAGRAPH_B);
  await attribute(memberIn('beta').locator('.kb-auto-chip'), 'aria-pressed', 'false');

  // No extra source turn: three stage-instruction turns (Todo, Alpha, Beta), each
  // opened by its own entry instruction, and no human prompt in the member conversation.
  const memberEvents = await sessionEvents(scaffold, betaMember.task.sessionIds[0]);
  const turnStarts = memberEvents.filter(event => event.type === 'turn/start').length;
  const humanPrompts = memberEvents.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'user').length;
  const allAppends = memberEvents.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'stage-instruction');
  expect(turnStarts).toBe(3);
  expect(humanPrompts).toBe(0);
  expect(allAppends).toHaveLength(3);

  const evidence = {
    autoMode: 'off',
    sourceTurns: { turnStarts, humanPrompts, stageAppends: allAppends.length },
    declaredRoutes: ['todo->alpha', 'alpha->beta'],
    holds: [
      { destination: 'alpha', entries: 0, sends: 0 },
      { destination: 'beta', entries: 0, sends: 0 },
    ],
    releases: [
      { destination: 'alpha', paragraph: PARAGRAPH_A, entries: 1, sends: 1, requestId: alphaRelease.requestId },
      { destination: 'beta', paragraph: PATCHED_PARAGRAPH_B, entries: 1, sends: 1, requestId: betaRelease.requestId },
    ],
    stopPatchStart: { stoppedRelease: false, patchedRevision: 3, releaseOnlyAfterStart: true },
    receiptFault: { receiptAtReload: 'pending', appendAtReload: 1, recoveredOutcome: 'confirmed', resend: false },
    pluginReloads: 4,
    reopen: { alphaEntries: 1, betaEntries: 1, releases: reopenedReleases.length, allConfirmed: true, blindResend: false },
  };
  console.log('COORDINATION_DECLARED_E2E ' + JSON.stringify(evidence));
  await mkdir(join(KANBAN_ROOT, '.verification'), { recursive: true });
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification/coordination-declared-two-gate.png') });
});

it('holds one gated instructed entry, releases it once, and delivers its paragraph', { timeout: 240_000 }, async () => {
  if (MANUAL_OVERRIDE === undefined) throw new Error('KANBAN_COORDINATION_MANUAL_OVERRIDE is required');
  // An override-only replay script: the fixture path stays absent so the override
  // supplies every response (same shape as the declared-transition lane).
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-coordination-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: MANUAL_OVERRIDE,
  });
  const browserPromise = chromium.launch();
  onTestFinished(async () => { try { await (await browserPromise).close(); } finally { await scaffold.close(); } });
  const browser = await browserPromise;
  const page = await newEnglishPage(browser);

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();

  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog', { name: 'New project' });
  await projectDialog.getByRole('textbox', { name: 'Project name' }).fill('Coordination');
  await projectDialog.getByRole('textbox', { name: 'Project path' }).fill(scaffold.workspaceCwd);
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
  await expect.poll(async () => (await editor.innerText()).includes('Coordination flow'), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(500);
  const save = page.getByRole('button', { name: 'Save workflow' });
  await expect.poll(() => save.isEnabled()).toBe(true);
  await save.click();
  await count(page.locator('[data-column-id="alpha"]'), 1);
  await count(page.locator('[data-column-id="beta"]'), 1);
  await page.getByRole('button', { name: /^Close Board configuration · / }).click();
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();

  // Three cards: the planning card that owns the plan, the gated member, and the
  // milestone card on another stage of the same board.
  for (const title of [OWNER, MEMBER, MILESTONE_A]) {
    await page.getByRole('button', { name: 'New task' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.getByRole('textbox', { name: 'Title' }).fill(title);
    await dialog.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'Coordination' });
    const start = dialog.getByRole('checkbox', { name: 'Start execution now' });
    if (await start.isVisible().catch(() => false) && await start.isChecked().catch(() => false)) await start.uncheck();
    await dialog.getByRole('button', { name: 'Create task' }).click();
    await visible(page.getByRole('button', { name: 'Open task ' + title }));
  }
  await count(page.locator('[data-column-id="todo"] [data-task-id]'), 3);
  const ownerId = await cardId(page, OWNER);
  const memberId = await cardId(page, MEMBER);
  const milestoneId = await cardId(page, MILESTONE_A);

  const created = await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd, agentPreset: PLANNER });
  const baseline = await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd });
  const planner = scaffold.ctx.agents.get(created.sessionId)!;
  const ordinary = scaffold.ctx.agents.get(baseline.sessionId)!;
  expect(planner).toBeDefined();
  expect(ordinary).toBeDefined();
  expect(scaffold.ctx.agentPresets.presetForSession(planner.session)).toBe(PLANNER);
  const plannerTools = await admitted(scaffold, planner);
  const ordinaryTools = await admitted(scaffold, ordinary);
  for (const name of ['create_coordination_plan', 'patch_coordination_plan', 'start_coordination_plan']) {
    expect(plannerTools, name).toContain(name);
    expect(ordinaryTools, name).not.toContain(name);
  }

  const plan = await run(scaffold, planner, 'create_coordination_plan', {
    owner_task_id: ownerId,
    members: [memberId, milestoneId],
  });
  expect(plan.isError).toBe(false);
  const createdPlan = plan.value as { planId: string; state: string; revision: number; members: string[] };
  expect(createdPlan.state).toBe('draft');
  expect(createdPlan.revision).toBe(1);
  expect([...createdPlan.members].sort()).toEqual([memberId, milestoneId].sort());

  const patched = await run(scaffold, planner, 'patch_coordination_plan', {
    plan_id: createdPlan.planId,
    expected_revision: 1,
    upsert_gates: [{
      task_id: memberId,
      column_id: 'alpha',
      prerequisites: [{ task_id: milestoneId, column_id: 'milestone-a' }],
      unlock_context: PARAGRAPH_A,
    }],
  });
  expect(patched.isError).toBe(false);
  const patchedPlan = patched.value as { revision: number; gates: Array<{ taskId: string; columnId: string; unlockContext: string; prerequisites: Array<{ taskId: string; columnId: string }> }> };
  expect(patchedPlan.revision).toBe(2);
  expect(patchedPlan.gates).toHaveLength(1);
  expect(patchedPlan.gates[0]!.taskId).toBe(memberId);
  expect(patchedPlan.gates[0]!.columnId).toBe('alpha');
  expect(patchedPlan.gates[0]!.unlockContext).toBe(PARAGRAPH_A);
  expect(patchedPlan.gates[0]!.prerequisites).toEqual([{ id: expect.any(String), taskId: milestoneId, columnId: 'milestone-a', stageIdentity: expect.any(String) }]);

  const started = await run(scaffold, planner, 'start_coordination_plan', {
    plan_id: createdPlan.planId,
    expected_revision: 2,
  });
  expect(started.isError).toBe(false);
  const activePlan = started.value as { state: string; revision: number; activeRevision?: number };
  expect(activePlan.state).toBe('active');
  expect(activePlan.activeRevision).toBe(2);

  // Re-read the board so its coordination projection carries the committed plan.
  await page.reload({ waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await count(page.locator('[data-column-id="todo"] [data-task-id]'), 3);

  const openMember = page.getByRole('button', { name: 'Open task ' + MEMBER, exact: true });
  const memberCard = page.locator('[data-column-id="todo"] [data-task-id]').filter({ has: openMember });
  await count(memberCard, 1);
  await openMember.click();
  const drawer = page.locator('.kb-drawer');
  await visible(drawer);
  await drawer.getByLabel('Move task to').selectOption({ label: 'Alpha' });
  // The authorized entry is held: the card stays in its source stage and names the
  // missing milestone, and no stage instruction is delivered.
  await count(page.locator('[data-column-id="todo"] [data-task-id]').filter({ has: openMember }), 1);
  await count(page.locator('[data-column-id="alpha"] [data-task-id]'), 0);
  const hold = memberCard.locator('.kb-card-status-line.is-hold');
  await count(hold, 1);
  await contains(hold, 'Held for Alpha · Waiting for ' + MILESTONE_A + ' to enter Milestone A.');
  const entriesBefore = await page.locator('[data-disclosure-row]').filter({ hasText: 'stage-instruction' }).count();
  expect(entriesBefore).toBe(0);
  expect(await page.locator('.kb-conversation-window').count()).toBe(0);
  await page.getByRole('button', { name: 'Close task details' }).click();

  // The milestone move commits exactly one release; the placement happens without
  // an agent turn because this was a manual move.
  const openMilestone = page.getByRole('button', { name: 'Open task ' + MILESTONE_A, exact: true });
  await openMilestone.click();
  await visible(drawer);
  await drawer.getByLabel('Move task to').selectOption({ label: 'Milestone A' });
  await count(page.locator('[data-column-id="milestone-a"] [data-task-id]').filter({ has: openMilestone }), 1);
  const releasedMember = page.locator('[data-column-id="alpha"] [data-task-id]').filter({ has: openMember });
  await count(releasedMember, 1);
  await page.getByRole('button', { name: 'Close task details' }).click();
  await count(releasedMember.locator('.kb-card-status-line.is-hold'), 0);
  // Zero sends at release: the manual move placed the card and froze the paragraph.
  expect(await page.locator('.kb-conversation-window').count()).toBe(0);

  await openMember.click();
  await visible(drawer);
  await count(drawer.locator('.kb-conversation-window'), 0);
  await drawer.getByRole('tab', { name: 'Entry gates' }).click();
  const panel = page.locator('.kb-coordination');
  const alphaRegion = panel.getByRole('region', { name: 'Enter Alpha' });
  await visible(alphaRegion);
  await count(alphaRegion.locator('.kb-coordination-release'), 1);
  const pendingRelease = alphaRegion.locator('.kb-coordination-release').first();
  expect(await pendingRelease.getAttribute('data-outcome')).toBe('pending');
  await contains(pendingRelease, PARAGRAPH_A);
  await page.getByRole('button', { name: 'Close task details' }).click();

  // Running the destination instruction is the one model turn: the released
  // paragraph rides that entry exactly once. The play action belongs to the card.
  const runButton = releasedMember.getByRole('button', { name: 'Run Alpha instruction' });
  await visible(runButton);
  const destinationTurn = scaffold.whenTurnSettled(90_000);
  await runButton.click();
  const worktreeQuestion = page.getByRole('dialog', { name: 'Create a worktree?' });
  if (await worktreeQuestion.isVisible().catch(() => false)) {
    await worktreeQuestion.getByRole('button', { name: 'Continue in base project' }).click();
    await expect(worktreeQuestion).toHaveCount(0);
  }
  await destinationTurn;
  await openMember.click();
  await visible(drawer);
  const conversationTab = drawer.getByRole('tab', { name: 'Conversations' });
  if (await conversationTab.isVisible().catch(() => false) && await conversationTab.getAttribute('aria-selected') !== 'true') await conversationTab.click();
  const conversation = drawer.locator('.kb-conversation-window');
  await visible(conversation);
  const stageRows = conversation.locator('[data-disclosure-row]').filter({ hasText: 'stage-instruction' });
  await count(stageRows, 1);
  await contains(stageRows.first(), 'Stage: Alpha');
  await stageRows.first().click();
  const bodies = conversation.locator('[data-context-injection-body]');
  await contains(bodies.last(), ALPHA_INSTRUCTION);
  await contains(bodies.last(), PARAGRAPH_A);
  await count(conversation.getByText(PARAGRAPH_A, { exact: false }), 1);
  const entriesAfter = await page.locator('[data-disclosure-row]').filter({ hasText: 'stage-instruction' }).count();
  expect(entriesAfter).toBe(1);

  // The release settles as delivered and is still exactly one record.
  await drawer.getByRole('tab', { name: 'Entry gates' }).click();
  const deliveredRegion = page.locator('.kb-coordination').getByRole('region', { name: 'Enter Alpha' });
  await visible(deliveredRegion);
  await count(deliveredRegion.locator('.kb-coordination-release'), 1);
  const delivered = deliveredRegion.locator('.kb-coordination-release').first();
  await contains(delivered, PARAGRAPH_A);
  // The host committed exactly one release and the paragraph landed once; the exact
  // native append settles the receipt as confirmed.
  await expect.poll(() => delivered.getAttribute('data-outcome'), { timeout: 30_000 }).toBe('confirmed');
  const releaseOutcome = await delivered.getAttribute('data-outcome');
  console.log('COORDINATION_E2E ' + JSON.stringify({ entriesBefore, sendsAtRelease: 0, entriesAfter, releaseOutcome, paragraph: PARAGRAPH_A }));
  expect(releaseOutcome).toBe('confirmed');

  await mkdir(join(KANBAN_ROOT, '.verification'), { recursive: true });
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification/coordination-e2e-delivered.png') });
});