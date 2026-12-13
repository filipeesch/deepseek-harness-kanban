// Plugin-owned real-composition scenarios for passive conversation reads, standalone
// task messaging, coordinated multi-board commits, and passive instruction notices.
// The runner copies this file into the DSH checkout's staged test tree and removes it.
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { SessionId } from '@deepseek-ai/dsh-session';
import { chromium } from 'playwright';
import { expect, it, onTestFinished, vi } from 'vitest';
import { launchWebScaffold, seedSession, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const OVERRIDE = process.env.KANBAN_COORDINATION_OVERRIDE;
const READS_OVERRIDE = process.env.KANBAN_COORDINATION_READS_OVERRIDE;
const SEND_OVERRIDE = process.env.KANBAN_COORDINATION_SEND_OVERRIDE;
const ORDINARY_FIXTURE = process.env.KANBAN_ORDINARY_CHAT_FIXTURE!;

function unwrap(receipt: unknown): Record<string, any> {
  const result = receipt as { ok: boolean; value?: Record<string, any>; error?: { code: string; message: string } };
  if (!result.ok) throw new Error(String(result.error?.code) + ': ' + String(result.error?.message));
  return result.value!;
}

async function runTool<T = unknown>(scaffold: WebScaffold, name: string, args: Record<string, unknown>, sessionId: string, callId = 'e2e-' + name + '-call'): Promise<T> {
  const definition = scaffold.ctx.tools.get(name) as ToolDefinition | undefined;
  if (definition === undefined) throw new Error('tool ' + name + ' is not registered');
  const execution = {
    callId, rootCallId: callId, token: 'e2e-' + name + '-token',
    signal: new AbortController().signal,
    agent: { id: SessionId(sessionId) },
    deferContext: () => {}, concludeTurn: () => {},
  } as unknown as ToolRunContext;
  return definition.execute(args, execution) as Promise<T>;
}

function services(scaffold: WebScaffold) {
  const controller = () => {
    const service = scaffold.ctx.get('kanbanController') as { snapshot: (value: unknown) => Promise<unknown>; command: (value: unknown) => Promise<unknown> } | undefined;
    if (service === undefined) throw new Error('The built plugin did not activate its native controller.');
    return service;
  };
  const snapshot = async () => unwrap(await controller().snapshot({}));
  const command = async (value: Record<string, unknown>) => unwrap(await controller().command(value));
  const hub = async () => (await snapshot()).state.hubs[0];
  const card = async (title: string) => (await hub()).tasks.find((task: { title: string }) => task.title === title);
  const events = (sessionId: string) => {
    const session = scaffold.ctx.sessions.get(SessionId(sessionId));
    if (session === undefined) throw new Error('the conversation is not loaded: ' + sessionId);
    return session.snapshotEvents() as Array<{ type: string; data?: any }>;
  };
  return { snapshot, command, hub, card, events };
}

async function projectAndBoard(scaffold: WebScaffold, workflowYaml?: string): Promise<{ hubId: string; boardId: string; projectId: string }> {
  const { command, hub, snapshot } = services(scaffold);
  const first = await snapshot();
  const hubId = String(first.state.hubs[0].id);
  let boardId = String(first.state.hubs[0].boards[0].id);
  await command({ type: 'project.save', hubId, project: { name: 'Coordination', projectPath: scaffold.workspaceCwd, projectKey: 'coordination' } });
  const projectId = String((await hub()).projects.find((project: { projectKey: string }) => project.projectKey === 'coordination').id);
  if (workflowYaml !== undefined) {
    const created = await runTool<{ saved: boolean; id: string }>(scaffold, 'create_board', { hub_id: hubId, name: 'Coordination board ' + Math.random().toString(36).slice(2, 7), workflow_yaml: workflowYaml }, 'e2e-architect');
    if (!created.saved) throw new Error('the coordination board was not created');
    boardId = created.id;
  }
  return { hubId, boardId, projectId };
}

async function taskWithConversation(scaffold: WebScaffold, input: { hubId: string; boardId: string; projectId: string; title: string }): Promise<{ taskId: string; sessionId: string }> {
  const { command, card } = services(scaffold);
  await command({ type: 'task.create', hubId: input.hubId, boardId: input.boardId, projectId: input.projectId, title: input.title, description: '' });
  const taskId = String((await card(input.title)).id);
  const created = await command({ type: 'conversation.create', taskId });
  return { taskId, sessionId: String(created.commandReceipt.id) };
}

async function prompt(scaffold: WebScaffold, sessionId: string, text: string, requestId: string): Promise<void> {
  const value = await scaffold.ctx.sessionController.prompt(
    { sessionId: SessionId(sessionId), requestId: requestId as never, mode: 'queue', content: [{ type: 'text', text }] },
    new AbortController().signal,
  );
  expect(value).toEqual({ accepted: true });
  expect(String(await scaffold.whenTurnSettled(60_000))).toBe(sessionId);
  const agent = scaffold.ctx.agents.get(SessionId(sessionId));
  if (agent === undefined) throw new Error('the conversation has no live agent');
  await agent.whenIdle();
}

async function beginPrompt(scaffold: WebScaffold, sessionId: string, text: string, requestId: string): Promise<void> {
  const value = await scaffold.ctx.sessionController.prompt(
    { sessionId: SessionId(sessionId), requestId: requestId as never, mode: 'queue', content: [{ type: 'text', text }] },
    new AbortController().signal,
  );
  expect(value).toEqual({ accepted: true });
}

async function settleTurn(scaffold: WebScaffold, sessionId: string): Promise<void> {
  expect(String(await scaffold.whenTurnSettled(60_000))).toBe(sessionId);
  const agent = scaffold.ctx.agents.get(SessionId(sessionId));
  if (agent === undefined) throw new Error('the conversation has no live agent');
  await agent.whenIdle();
}

/**
 * A barrier tool the deterministic replay calls: the turn is running and parked in
 * the tool when the test commits the workflow edit, so the next natural request of
 * the same turn is the one that must carry the notice.
 */
function installBarrier(scaffold: WebScaffold): { entered: Promise<void>; release: () => void } {
  let release = (): void => {};
  let entered = (): void => {};
  const enteredGate = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  scaffold.ctx.tools.register({
    name: 'e2e-barrier',
    description: 'Test-only barrier that keeps the current turn running.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { released: { type: 'boolean' } }, required: ['released'] },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async () => { entered(); await gate; return { released: true }; },
  } as unknown as ToolDefinition);
  return { entered: enteredGate, release: () => release() };
}

/** Dispatch one tool call through the host pipeline, not the definition directly. */
async function dispatch(scaffold: WebScaffold, name: string, args: Record<string, unknown>, sessionId: string) {
  // A live agent supplies the real scope; an idle standalone conversation still reaches
  // the dispatch pipeline, which is what a denied call must prove.
  const live = scaffold.ctx.agents.get(SessionId(sessionId));
  return scaffold.ctx.tools.execute({
    calls: [{ type: 'tool-call', id: 'e2e-dispatch-' + name, name, arguments: JSON.stringify(args) } as never],
    signal: new AbortController().signal,
    agent: (live ?? { id: SessionId(sessionId) }) as never,
  });
}

async function modelledScaffold(override: string | undefined = OVERRIDE, label = 'coordination') {
  if (override === undefined) throw new Error('KANBAN_COORDINATION_OVERRIDE is required');
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-' + label + '-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: override,
  });
  onTestFinished(async () => { await scaffold.close(); });
  return scaffold;
}

async function silentScaffold() {
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] } });
  onTestFinished(async () => { await scaffold.close(); });
  return scaffold;
}

it('reads an executor conversation passively from another card, two pages across an append, with no new turn', { timeout: 180_000 }, async () => {
  const scaffold = await modelledScaffold(READS_OVERRIDE, 'coordination-reads');
  const { command, card, events } = services(scaffold);
  const scope = await projectAndBoard(scaffold);
  const manager = await taskWithConversation(scaffold, { ...scope, title: 'Coordination manager' });
  const executor = await taskWithConversation(scaffold, { ...scope, title: 'Coordination executor' });

  await prompt(scaffold, executor.sessionId, 'Please inspect the failure.', 'e2e-coordination-read-1');
  const turnsBefore = events(executor.sessionId).filter(event => event.type === 'turn/start').length;

  const index = await runTool<{ conversations: Array<{ sessionId: string; open: boolean; role: string; currentStageOwner: boolean }> }>(scaffold, 'get_card', { task_id: executor.taskId }, manager.sessionId);
  expect(index.conversations.find(value => value.sessionId === executor.sessionId)).toMatchObject({ open: true, role: 'main', currentStageOwner: true });

  const first = await runTool<{ messages: Array<{ seq: number; text: string; sender: { kind: string } }>; next?: string; hasMore: boolean }>(scaffold, 'read_conversation', { session_id: executor.sessionId, limit: 1 }, manager.sessionId);
  expect(first.messages.map(message => message.text)).toEqual(['The visible answer.']);
  expect(first.messages[0]!.sender).toEqual({ kind: 'assistant' });
  expect(JSON.stringify(first)).not.toContain('SECRET REASONING');
  expect(first.next).toEqual(expect.any(String));

  const architect = String(await seedSession(scaffold, await readFile(ORDINARY_FIXTURE, 'utf8'), 'kanban-coordination-architect'));
  const architectWorkspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd);
  await architectWorkspace.attachSession(SessionId(architect));
  const architectNewest = await runTool<{ messages: Array<{ text: string }>; next?: string }>(scaffold, 'read_conversation', { session_id: executor.sessionId, limit: 1 }, architect);
  expect(architectNewest.messages.map(message => message.text)).toEqual(['The visible answer.']);
  expect(architectNewest.next).toEqual(expect.any(String));

  // Both roles begin paging before a new turn appends to the target.
  await prompt(scaffold, executor.sessionId, 'A second question.', 'e2e-coordination-read-2');
  const older = await runTool<{ messages: Array<{ text: string }> }>(scaffold, 'read_conversation', { session_id: executor.sessionId, limit: 1, before: first.next }, manager.sessionId);
  expect(older.messages.map(message => message.text)).toEqual(['Please inspect the failure.']);
  const architectOlder = await runTool<{ messages: Array<{ text: string }> }>(scaffold, 'read_conversation', { session_id: executor.sessionId, limit: 1, before: architectNewest.next! }, architect);
  expect(architectOlder.messages.map(message => message.text)).toEqual(['Please inspect the failure.']);
  const tail = await runTool<{ messages: Array<{ text: string }> }>(scaffold, 'read_conversation', { session_id: executor.sessionId, limit: 2 }, manager.sessionId);
  expect(tail.messages.map(message => message.text)).toEqual(['A second question.', 'A second visible answer.']);

  // Reading never started a turn or a model request.
  expect(events(executor.sessionId).filter(event => event.type === 'turn/start').length).toBe(turnsBefore + 1);
  expect(events(executor.sessionId).filter(event => event.type === 'step/start').length).toBe(2);

  // A closed conversation stays readable under the same authorization, without reopen.
  await command({ type: 'conversation.close', taskId: executor.taskId, sessionId: executor.sessionId });
  expect((await card('Coordination executor')).closedSessionIds).toContain(executor.sessionId);
  const closed = await runTool<{ conversation: { open: boolean }; messages: Array<{ text: string }> }>(scaffold, 'read_conversation', { session_id: executor.sessionId, limit: 5 }, manager.sessionId);
  expect(closed.conversation.open).toBe(false);
  expect(closed.messages.map(message => message.text)).toEqual(['Please inspect the failure.', 'The visible answer.', 'A second question.', 'A second visible answer.']);
});

it('denies an unverified caller and an unknown target before any history is read', { timeout: 120_000 }, async () => {
  const scaffold = await silentScaffold();
  const { events } = services(scaffold);
  const scope = await projectAndBoard(scaffold);
  const manager = await taskWithConversation(scaffold, { ...scope, title: 'Denial manager' });
  const executor = await taskWithConversation(scaffold, { ...scope, title: 'Denial executor' });

  await expect(runTool(scaffold, 'read_conversation', { session_id: executor.sessionId }, 'ghost-caller')).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
  await expect(runTool(scaffold, 'read_conversation', { session_id: 'ghost-session' }, manager.sessionId)).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
  expect(events(executor.sessionId).filter(event => event.type === 'turn/start')).toHaveLength(0);
});

it('commits a three-board coordinated set together and releases notices only for changed instructions', { timeout: 120_000 }, async () => {
  const scaffold = await silentScaffold();
  const { snapshot, hub, card } = services(scaffold);
  const scope = await projectAndBoard(scaffold);
  const yaml = (instruction: string) => ['name: Coordinated flow', 'initial_column: todo', 'columns:', '  - id: todo', '    label: Todo', '    on_enter_prompt: ' + instruction, '  - id: done', '    label: Done', ''].join('\n');
  const board = async (name: string, instruction: string) => {
    const created = await runTool<{ saved: boolean; id: string }>(scaffold, 'create_board', { hub_id: scope.hubId, name, workflow_yaml: yaml(instruction) }, 'e2e-architect');
    expect(created.saved).toBe(true);
    return created.id;
  };
  const one = await board('Coordinated one', 'First instruction.');
  const two = await board('Coordinated two', 'First instruction.');
  const three = await board('Coordinated three', 'First instruction.');
  const first = await taskWithConversation(scaffold, { hubId: scope.hubId, boardId: one, projectId: scope.projectId, title: 'Coordinated card one' });
  const second = await taskWithConversation(scaffold, { hubId: scope.hubId, boardId: two, projectId: scope.projectId, title: 'Coordinated card two' });
  const third = await taskWithConversation(scaffold, { hubId: scope.hubId, boardId: three, projectId: scope.projectId, title: 'Coordinated card three' });
  const revision = (await snapshot()).state.hubs[0].revision;

  const preview = await runTool<{ previewed: boolean; previewId: string; manifestSha256: string; boardCount: number }>(scaffold, 'preview_workflow_batch', {
    hub_id: scope.hubId,
    expected_revision: revision,
    boards: [
      { board_id: one, operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Second instruction one.' }] },
      { board_id: two, operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Second instruction two.' }] },
      { board_id: three, operations: [{ op: 'set_layout', positions: { todo: { x: 40, y: 40 } } }] },
    ],
  }, 'e2e-architect');
  expect(preview.previewed).toBe(true);
  expect(preview.boardCount).toBe(3);
  expect(preview.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
  expect((await card('Coordinated card one')).instructionUpdate).toBeUndefined();

  const applied = await runTool<{ saved: boolean; verified: boolean; committedRevision: number; boards: Array<{ boardId: string }> }>(scaffold, 'apply_workflow_batch', { preview_id: preview.previewId, expect_sha256: preview.manifestSha256 }, 'e2e-architect');
  expect(applied).toMatchObject({ saved: true, verified: true });
  expect(applied.boards).toHaveLength(3);
  expect((await hub()).revision).toBe(revision + 1);
  expect((await card('Coordinated card one')).instructionUpdate).toMatchObject({ instruction: 'Second instruction one.', version: revision + 1 });
  expect((await card('Coordinated card two')).instructionUpdate).toMatchObject({ instruction: 'Second instruction two.' });
  // The third board changed, but its instruction did not: its card is not eligible.
  expect((await card('Coordinated card three')).instructionUpdate).toBeUndefined();
  expect(first.taskId).not.toBe(second.taskId);
  expect(third.sessionId).toEqual(expect.any(String));
});

it('delivers one passive instruction notice in an already-admitted turn and never duplicates it', { timeout: 240_000 }, async () => {
  const workflow = (instruction: string) => ['name: Notice flow', 'initial_column: todo', 'columns:', '  - id: todo', '    label: Todo', '    on_enter_prompt: ' + instruction, '  - id: done', '    label: Done', ''].join('\n');
  const noticeSection = (events: Array<{ type: string; data?: any }>) => events.flatMap(event => event.type === 'user/message' && event.data?.source?.kind === 'runtime-context' && event.data.source.form === 'snapshot'
    ? (event.data.source.sections ?? []).filter((section: { name?: string }) => section.name === 'kanban:stage-instruction-update')
    : []);
  const counts = (events: Array<{ type: string }>) => ({
    turns: events.filter(event => event.type === 'turn/start').length,
    steps: events.filter(event => event.type === 'step/start').length,
    requests: events.filter(event => event.type === 'request/header').length,
    // One durable attempt per successful response plus any failed attempt frame.
    attempts: events.filter(event => event.type === 'assistant/message' || event.type === 'assistant/attempt').length,
    replies: events.filter(event => event.type === 'assistant/message').length,
  });

  // The control run has the same deterministic input and replay with no committed edit.
  // Both runs call a barrier tool, so the edit is committed while the turn is running
  // and the next natural request of that same turn is the one that can carry a notice.
  const control = await modelledScaffold();
  const controlScope = await projectAndBoard(control);
  await services(control).command({ type: 'board.workflow.save', hubId: controlScope.hubId, boardId: controlScope.boardId, yaml: workflow('First instruction.') });
  const controlTask = await taskWithConversation(control, { ...controlScope, title: 'Notice control' });
  const controlBarrier = installBarrier(control);
  const controlFirstTurn = beginPrompt(control, controlTask.sessionId, 'Continue the work.', 'e2e-notice-control-1');
  await controlBarrier.entered;
  controlBarrier.release();
  await controlFirstTurn;
  await settleTurn(control, controlTask.sessionId);
  const controlEvents = services(control).events(controlTask.sessionId);
  const controlFirst = counts(controlEvents);
  expect(controlFirst.steps).toBe(2);
  await prompt(control, controlTask.sessionId, 'Continue again.', 'e2e-notice-control-2');
  const controlTotal = counts(services(control).events(controlTask.sessionId));
  expect(noticeSection(controlEvents)).toHaveLength(0);

  const scaffold = await modelledScaffold();
  const { command, snapshot, card, events } = services(scaffold);
  const scope = await projectAndBoard(scaffold);
  await command({ type: 'board.workflow.save', hubId: scope.hubId, boardId: scope.boardId, yaml: workflow('First instruction.') });
  const task = await taskWithConversation(scaffold, { ...scope, title: 'Notice executor' });
  const barrier = installBarrier(scaffold);
  const firstTurn = beginPrompt(scaffold, task.sessionId, 'Continue the work.', 'e2e-notice-1');
  await barrier.entered;
  const revision = (await snapshot()).state.hubs[0].revision;
  const preview = await runTool<{ previewed: boolean; previewId: string; sha256: string }>(scaffold, 'preview_workflow_batch', {
    board_id: scope.boardId, expected_revision: revision,
    operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Second instruction.' }],
  }, 'e2e-architect');
  expect(preview.previewed).toBe(true);
  const applied = await runTool<{ saved: boolean }>(scaffold, 'apply_workflow_batch', { preview_id: preview.previewId, expect_sha256: preview.sha256 }, 'e2e-architect');
  expect(applied.saved).toBe(true);
  expect((await card('Notice executor')).instructionUpdate).toMatchObject({ version: revision + 1 });
  // A second edit before delivery replaces the pending version, so only the latest applies.
  const removalRevision = (await snapshot()).state.hubs[0].revision;
  const removal = await runTool<{ previewed: boolean; previewId: string; sha256: string }>(scaffold, 'preview_workflow_batch', {
    board_id: scope.boardId, expected_revision: removalRevision,
    operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: null }],
  }, 'e2e-architect');
  expect(removal.previewed).toBe(true);
  const removed = await runTool<{ saved: boolean }>(scaffold, 'apply_workflow_batch', { preview_id: removal.previewId, expect_sha256: removal.sha256 }, 'e2e-architect');
  expect(removed.saved).toBe(true);
  expect((await card('Notice executor')).instructionUpdate).toMatchObject({ instruction: null, version: removalRevision + 1 });
  barrier.release();
  await firstTurn;
  await settleTurn(scaffold, task.sessionId);
  // The notice rode the admitted turn instead of adding a turn, step, or model request.
  expect(counts(events(task.sessionId))).toEqual(controlFirst);
  const firstNotices = noticeSection(events(task.sessionId));
  expect(firstNotices).toHaveLength(1);
  expect(firstNotices[0]!.text).toContain('Kanban notice: the stage instruction changed.');
  expect(firstNotices[0]!.text).toContain('Stage: Todo (todo).');
  expect(firstNotices[0]!.text).toContain('supersedes the earlier instruction');
  expect(firstNotices[0]!.text).toContain('The earlier instruction was removed and no longer applies.');
  expect(firstNotices[0]!.text).not.toContain('Second instruction.');
  // The durable append clears the pending version, and the card did not move or pause.
  await expect.poll(async () => (await card('Notice executor')).instructionUpdate, { timeout: 15_000 }).toBeUndefined();
  expect((await card('Notice executor')).columnId).toBe('todo');
  await prompt(scaffold, task.sessionId, 'Continue again.', 'e2e-notice-2');
  expect(noticeSection(events(task.sessionId))).toHaveLength(1);
  expect(counts(events(task.sessionId))).toEqual(controlTotal);
  // Terminal: after the natural answer the conversation makes no further request or turn.
  const terminal = counts(events(task.sessionId));
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(counts(events(task.sessionId))).toEqual(terminal);
  // A commit at rest must not start a turn; the next natural input carries its notice.
  const restRevision = (await snapshot()).state.hubs[0].revision;
  const resting = await runTool<{ previewed: boolean; previewId: string; sha256: string }>(scaffold, 'preview_workflow_batch', {
    board_id: scope.boardId, expected_revision: restRevision,
    operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Third instruction.' }],
  }, 'e2e-architect');
  expect(resting.previewed).toBe(true);
  await runTool(scaffold, 'apply_workflow_batch', { preview_id: resting.previewId, expect_sha256: resting.sha256 }, 'e2e-architect');
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(counts(events(task.sessionId))).toEqual(terminal);
  await prompt(scaffold, task.sessionId, 'Continue once more.', 'e2e-notice-3');
  expect(noticeSection(events(task.sessionId))).toHaveLength(2);
  expect(counts(events(task.sessionId)).turns).toBe(terminal.turns + 1);
  // Native attempt lifecycle: one durable attempt per response, none from the edit at rest,
  // and exactly one more for the natural input. (No retry occurs in this fixture, so a
  // failed attempt frame would add to the same count.)
  expect(controlFirst.attempts).toBe(2);
  expect(controlTotal.attempts).toBe(3);
  expect(counts(events(task.sessionId)).attempts).toBe(terminal.attempts + 1);
  // The notice reuses the native context row where the person reads the conversation.
  const browser = await chromium.launch();
  onTestFinished(async () => { await browser.close(); });
  const page = await newEnglishPage(browser);
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await page.getByRole('button', { name: 'Open task Notice executor' }).click();
  await page.locator('.kb-drawer [data-kanban-conversation-window]').waitFor({ state: 'visible' });
  const drawer = page.locator('.kb-drawer');
  // The native transcript keeps context rows inside the turn and step disclosures;
  // the person expands those and then the context row itself.
  const expandAll = async (selector: string): Promise<void> => {
    const buttons = drawer.locator(selector);
    for (let index = 0; index < await buttons.count(); index += 1) {
      if (await buttons.nth(index).getAttribute('aria-expanded') === 'false') await buttons.nth(index).click();
    }
  };
  await expandAll('button[data-turn-process]');
  await expandAll('[data-step-process] button[aria-expanded]');
  const runtimeRows = drawer.locator('[data-context-source="true"]', { hasText: 'runtime-context' }).locator('xpath=ancestor::*[@data-disclosure-row][1]');
  await expect.poll(() => runtimeRows.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const notice = drawer.getByText('Kanban notice: the stage instruction changed.');
  for (let index = 0; index < await runtimeRows.count(); index += 1) await runtimeRows.nth(index).click();
  await expect.poll(() => notice.first().isVisible(), { timeout: 15_000 }).toBe(true);
  await notice.first().scrollIntoViewIfNeeded();
  await expect.poll(async () => (await drawer.textContent()) ?? '').toContain('The earlier instruction was removed and no longer applies.');
  // It is context, never a human message row.
  expect(await drawer.locator('[data-chat-flow-kind="user"]').filter({ hasText: 'Kanban notice: the stage instruction changed.' }).count()).toBe(0);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification/coordination-notice-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: join(KANBAN_ROOT, '.verification/coordination-notice-dark.png') });
  await mkdir(join(KANBAN_ROOT, '.verification'), { recursive: true });
  await writeFile(join(KANBAN_ROOT, '.verification/coordination-notice-report.json'), JSON.stringify({
    controlFirst,
    controlTotal,
    notice: counts(events(task.sessionId)),
    noticeText: firstNotices[0]!.text,
    pendingAfter: (await card('Notice executor')).instructionUpdate ?? null,
  }, null, 2) + '\n');
});

it('delivers one task message from a verified standalone chat and refuses an unverified one', { timeout: 180_000 }, async () => {
  const scaffold = await modelledScaffold(SEND_OVERRIDE, 'coordination-send');
  const { command, events } = services(scaffold);
  const scope = await projectAndBoard(scaffold);
  const target = await taskWithConversation(scaffold, { ...scope, title: 'Standalone target' });
  const standalone = String(await seedSession(scaffold, await readFile(ORDINARY_FIXTURE, 'utf8'), 'kanban-coordination-standalone'));
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd);
  await workspace.attachSession(SessionId(standalone));

  // Load the standalone conversation as a live agent without a model turn, so a real
  // agent dispatches the tool rather than a stub.
  const resolvedStandalone = await scaffold.ctx.sessionController.resolveAgent(SessionId(standalone));
  if ('error' in resolvedStandalone) throw resolvedStandalone.error;
  // Let the real call enter native recipient resolution, then revoke only the
  // sender's tool mask. Workspace affiliation and the execution signal remain valid.
  const controller = scaffold.ctx.sessionController;
  const resolveAgent = controller.resolveAgent.bind(controller);
  let releaseMask: (() => void) | undefined;
  const resolveSpy = vi.spyOn(controller, 'resolveAgent').mockImplementation(async id => {
    if (id === target.sessionId && releaseMask === undefined) {
      releaseMask = resolvedStandalone.agent.ctx.tools.restrict({ deny: ['send_task_message'] });
    }
    return resolveAgent(id);
  });
  try {
    const denied = await dispatch(scaffold, 'send_task_message', { task_id: target.taskId, message: 'Permission revoked during delivery.' }, standalone);
    expect(releaseMask).toBeTypeOf('function');
    expect(denied.results[0]!.result).toMatchObject({ isError: true, error: { message: 'This standalone conversation no longer has permission to send task messages.' } });
    const recipient = scaffold.ctx.agents.get(SessionId(target.sessionId))!;
    expect(recipient.inbox.nextStep).toEqual([]);
    expect(recipient.inbox.nextTurn).toEqual([]);
    expect(events(target.sessionId).filter(event => event.type === 'turn/start')).toEqual([]);
  } finally {
    resolveSpy.mockRestore();
    releaseMask?.();
  }
  const sent = await dispatch(scaffold, 'send_task_message', { task_id: target.taskId, message: 'Please report the handoff.' }, standalone);
  const sentResult = sent.results[0]!.result as { isError: boolean; value?: { delivered: boolean; senderTaskId?: string; target: { sessionId: string; taskId: string } } };
  expect(sentResult.isError).toBe(false);
  const value = sentResult.value!;
  expect(value.delivered).toBe(true);
  expect(value.senderTaskId).toBeUndefined();
  expect(value.target.sessionId).toBe(target.sessionId);
  expect(String(await scaffold.whenTurnSettled(60_000))).toBe(target.sessionId);
  const agent = scaffold.ctx.agents.get(SessionId(target.sessionId));
  if (agent === undefined) throw new Error('the target conversation has no live agent');
  await agent.whenIdle();

  const received = () => events(target.sessionId).flatMap(event => event.type === 'user/message' && event.data?.source?.kind === 'task-message' ? [event.data] : []);
  expect(received()).toHaveLength(1);
  expect(received()[0]!.source).toMatchObject({ kind: 'task-message', senderKind: 'standalone', senderSessionId: standalone });
  expect(received()[0]!.source.senderTaskId).toBeUndefined();
  expect(JSON.stringify(received()[0]!.content)).toContain('standalone DSH agent conversation');
  expect(JSON.stringify(received()[0]!.content)).toContain('no task to reply to');
  expect(JSON.stringify(received()[0]!.content)).toContain('Please report the handoff.');

  // The same read and send paths run through the host dispatch pipeline. A restricted
  // mask is refused before any side effect; the authorized call returns its value.
  const readOk = await dispatch(scaffold, 'read_conversation', { session_id: target.sessionId, limit: 3 }, target.sessionId);
  expect((readOk.results[0]!.result as unknown as { isError: boolean }).isError).toBe(false);
  // A restriction is agent-scoped, so the denial applies to the same live agent the
  // authorized call used, and the model would have seen the tool removed.
  const deniedAgent = scaffold.ctx.agents.get(SessionId(target.sessionId))!;
  const liftRead = deniedAgent.ctx.tools.restrict({ deny: ['read_conversation'] });
  try {
    const readDenied = await dispatch(scaffold, 'read_conversation', { session_id: target.sessionId, limit: 3 }, target.sessionId);
    expect((readDenied.results[0]!.result as unknown as { isError: boolean }).isError).toBe(true);
  } finally { liftRead(); }
  const liftSend = deniedAgent.ctx.tools.restrict({ deny: ['send_task_message'] });
  try {
    const sendDenied = await dispatch(scaffold, 'send_task_message', { task_id: target.taskId, message: 'Never delivered.' }, target.sessionId);
    expect((sendDenied.results[0]!.result as unknown as { isError: boolean }).isError).toBe(true);
  } finally { liftSend(); }
  expect(received()).toHaveLength(1);

  // A verified standalone chat also reads the same conversation passively.
  const read = await runTool<{ messages: Array<{ text: string; sender: { kind: string } }>; conversation: { taskId: string } }>(scaffold, 'read_conversation', { session_id: target.sessionId, limit: 5 }, standalone);
  expect(read.conversation.taskId).toBe(target.taskId);
  expect(read.messages.some(message => message.text.includes('Please report the handoff.'))).toBe(true);


  // A caller with no verified Hub membership is refused before any delivery or turn.
  const turnsBefore = events(target.sessionId).filter(event => event.type === 'turn/start').length;
  await expect(runTool(scaffold, 'send_task_message', { task_id: target.taskId, message: 'Unverified attempt.' }, 'ghost-caller', 'e2e-standalone-denied'))
    .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(received()).toHaveLength(1);
  expect(events(target.sessionId).filter(event => event.type === 'turn/start').length).toBe(turnsBefore);

  // A retry is still the same delivery even after the host selects a new open tab.
  await command({ type: 'conversation.close', taskId: target.taskId, sessionId: target.sessionId });
  const replacement = await command({ type: 'conversation.create', taskId: target.taskId });
  const replacementId = String(replacement.commandReceipt.id);
  expect(replacementId).not.toBe(target.sessionId);
  const replayed = await dispatch(scaffold, 'send_task_message', { task_id: target.taskId, message: 'Please report the handoff.' }, standalone);
  const replayedResult = replayed.results[0]!.result as unknown as typeof sentResult;
  expect(replayedResult.isError).toBe(false);
  expect(replayedResult.value?.target.sessionId).toBe(target.sessionId);
  const replacementAgent = await scaffold.ctx.sessionController.resolveAgent(SessionId(replacementId));
  if ('error' in replacementAgent) throw replacementAgent.error;
  expect(events(replacementId).filter(event => event.type === 'turn/start' || (event.type === 'user/message' && event.data?.source?.kind === 'task-message'))).toEqual([]);
  expect(received()).toHaveLength(1);
  await mkdir(join(KANBAN_ROOT, '.verification'), { recursive: true });
  await writeFile(join(KANBAN_ROOT, '.verification/coordination-standalone-send.json'), JSON.stringify({
    delivered: value,
    senderSource: received()[0]!.source,
    turns: turnsBefore,
  }, null, 2) + '\n');
});
