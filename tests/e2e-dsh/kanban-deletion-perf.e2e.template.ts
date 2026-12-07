// Plugin-owned measurement lane for task deletion.
// The runner stages this template next to the pinned DSH scaffold. It boots the
// real composition with a seeded profile, then drives confirmation and cleanup
// through the plugin's own controller command lane — no browser, so the numbers
// describe the deletion path rather than a page. Evidence is written under the
// ignored .verification/ directory; nothing here is committed as a run result.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { it, onTestFinished } from 'vitest';
import { launchWebScaffold } from './scaffold.ts';

const ROOT = process.env.KANBAN_ROOT!;
const exec = promisify(execFile);
const LABEL = process.env.KANBAN_PERF_LABEL ?? 'unlabelled';
const REPORT_DIR = process.env.KANBAN_PERF_REPORT_DIR ?? join(ROOT, '.verification/deletion-perf');
const REPEATS = Number(process.env.KANBAN_PERF_REPEATS ?? '3');
const BATCH = Number(process.env.KANBAN_PERF_BATCH ?? '4');
const INVENTORY = Number(process.env.KANBAN_PERF_INVENTORY ?? '32');
// Cold sessions whose recorded directory is gone: the ownership scan must read those
// exactly, which is the expensive branch a production profile carries.
const STALE = Number(process.env.KANBAN_PERF_STALE ?? '8');
const RETAINED = Number(process.env.KANBAN_PERF_RETAINED ?? '4');
const POLL_MS = Number(process.env.KANBAN_PERF_POLL_MS ?? '15');
const BUILD = process.env.KANBAN_PERF_BUILD ?? 'unlabelled';
const TIMEOUT_MS = 180_000;

function unwrap(result: any): any {
  if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message);
  return result.value;
}

interface PhaseSample { phase: string; atMs: number }
interface CardMeasurement {
  taskId: string;
  issuedMs: number;
  firstCheckingMs: number | null;
  leftCheckingMs: number | null;
  removalMs: number | null;
  phases: PhaseSample[];
}
interface WorkloadMeasurement {
  workload: 'individual' | 'batch';
  repeat: number;
  completionMs: number;
  settleMs: number;
  cards: CardMeasurement[];
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

it('measures individual and same-repository batch deletion in a seeded profile', { timeout: 600_000 }, async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'kanban-deletion-perf-'));
  const overlay = join(fixture, 'native-test-policy.yaml');
  // Explicit deployment policy for this disposable world, not script escalation.
  await writeFile(overlay, '- id: sandbox-policy\n  config:\n    mode: danger-full-access\n    workspaceRoot: !!js process.cwd()\n- id: permission\n  config:\n    defaultPreset: danger-full-access\n');
  const worktreeBase = join(fixture, 'worktrees');
  await mkdir(worktreeBase, { recursive: true });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: ROOT, enabled: true }] },
    extraOverlayPath: overlay,
    compareReplaySession: false,
  });
  onTestFinished(async () => {
    try { await scaffold.close(); } finally { await rm(fixture, { recursive: true, force: true }); }
  });

  const controller = () => {
    const service = scaffold.ctx.get('kanbanController') as any;
    if (!service) throw new Error('The built plugin did not activate its native controller.');
    return service;
  };
  const snapshot = async () => unwrap(await controller().snapshot({}));
  const command = async (value: any) => unwrap(await controller().command(value));
  const allTasks = (state: any) => state.state.hubs.flatMap((hub: any) => hub.tasks) as any[];
  const taskById = async (taskId: string) => allTasks(await snapshot()).find((task: any) => task.id === taskId);

  const repository = join(scaffold.workspaceCwd, 'repo');
  await mkdir(repository, { recursive: true });
  await writeFile(join(repository, 'tracked.txt'), 'tracked\n');
  await exec('git', ['init', '-b', 'main'], { cwd: repository });
  await exec('git', ['add', 'tracked.txt'], { cwd: repository });
  await exec('git', ['-c', 'user.name=Kanban fixture', '-c', 'user.email=kanban@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'initial'], { cwd: repository });

  const seeded = await snapshot();
  const hubId = seeded.state.hubs[0].id;
  const boardId = seeded.state.hubs[0].boards[0].id;
  await command({ type: 'settings.save', settings: { worktreeBasePath: worktreeBase } });
  // The command lane stores what it is given: naming the Git root is what makes
  // the project Git-backed for worktree and deletion commands.
  await command({ type: 'project.save', hubId, project: { name: 'Perf lane', projectPath: repository, gitRootPath: repository, projectKey: 'perf-lane' } });
  const projectId = (await snapshot()).state.hubs[0].projects[0].id;

  // Unrelated conversation inventory: every one of these is listed by the host
  // and appears in the native workspace registry the deletion preflight scans.
  for (let index = 0; index < INVENTORY; index += 1) {
    const directory = join(fixture, 'inventory', 'agent-' + index);
    await mkdir(directory, { recursive: true });
    await scaffold.ctx.sessionController.create({ cwd: directory });
  }

  // Stale inventory: the session exists and keeps its recorded directory in the
  // registry, but the directory itself is gone, so the scan cannot resolve it cheaply.
  for (let index = 0; index < STALE; index += 1) {
    const directory = join(fixture, 'stale', 'agent-' + index);
    await mkdir(directory, { recursive: true });
    await scaffold.ctx.sessionController.create({ cwd: directory });
    await rm(directory, { recursive: true, force: true });
  }

  let nextTitle = 0;
  /** Create a task with a clean, unshared worktree and one retained conversation. */
  const createCard = async () => {
    nextTitle += 1;
    const title = 'Perf card ' + nextTitle;
    const branch = 'perf-card-' + nextTitle;
    const path = join(worktreeBase, branch);
    await command({ type: 'task.create', hubId, boardId, projectId, title, description: '' });
    const task = allTasks(await snapshot()).find((value: any) => value.title === title);
    if (task === undefined) throw new Error('The created card is missing from the snapshot.');
    await command({ type: 'worktree.create', taskId: task.id, mode: 'new', path, branchName: branch });
    const ready = await taskById(task.id);
    if (ready?.worktree?.status !== 'ready') throw new Error('The worktree did not become ready: ' + JSON.stringify(ready?.worktree));
    await command({ type: 'conversation.create', taskId: task.id });
    const withConversation = await taskById(task.id);
    if (!withConversation || withConversation.sessionIds.length === 0) throw new Error('The card did not retain a conversation.');
    // Admission compares the recorded canonical binding, never the spelled request.
    return { taskId: task.id as string, title, path: ready.worktree.path as string };
  };

  /**
   * Poll the board from the moment the workload starts until every measured card
   * is gone, so a card issued after a sibling is still measured from its own
   * confirmation and the last card's removal closes the batch.
   */
  const measure = async (
    workload: 'individual' | 'batch',
    repeat: number,
    cards: readonly { taskId: string }[],
    issue: (mark: (taskId: string) => void) => Promise<void>,
  ): Promise<WorkloadMeasurement> => {
    const records = new Map<string, CardMeasurement>();
    for (const card of cards) records.set(card.taskId, { taskId: card.taskId, issuedMs: 0, firstCheckingMs: null, leftCheckingMs: null, removalMs: null, phases: [] });
    const startedAt = performance.now();
    const mark = (taskId: string): void => { const record = records.get(taskId); if (record !== undefined) record.issuedMs = performance.now() - startedAt; };
    const lastPhase = new Map<string, string>();
    const polling = (async () => {
      for (;;) {
        const state = await snapshot();
        const tasks = allTasks(state);
        const now = performance.now() - startedAt;
        for (const [taskId, record] of records) {
          const task = tasks.find((value: any) => value.id === taskId);
          const phase = task === undefined ? 'gone' : (task.operation?.phase ?? 'idle');
          if (lastPhase.get(taskId) === phase) continue;
          lastPhase.set(taskId, phase);
          if (phase === 'preflight' && record.firstCheckingMs === null) record.firstCheckingMs = now;
          if (phase !== 'preflight' && record.firstCheckingMs !== null && record.leftCheckingMs === null && phase !== 'idle') record.leftCheckingMs = now;
          if (phase === 'gone' && record.removalMs === null) record.removalMs = now;
          record.phases.push({ phase, atMs: now });
        }
        if ([...records.values()].every(record => record.removalMs !== null)) return;
        if (now > TIMEOUT_MS) throw new Error('Deletion did not finish: ' + JSON.stringify([...records.values()]));
        await sleep(POLL_MS);
      }
    })();
    await issue(mark);
    // Command settlement is recorded separately from the user-visible disappearance.
    const settleMs = performance.now() - startedAt;
    await polling;
    const gone = [...records.values()].map(record => record.removalMs ?? 0);
    return { workload, repeat, completionMs: Math.max(...gone), settleMs, cards: [...records.values()] };
  };

  // A handful of unrelated cards keep worktree bindings and conversations in the
  // profile while the measured cards are deleted.
  for (let index = 0; index < RETAINED; index += 1) await createCard();

  const workloads: WorkloadMeasurement[] = [];
  for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
    const card = await createCard();
    workloads.push(await measure('individual', repeat, [card], async mark => {
      mark(card.taskId);
      await command({ type: 'task.delete', hubId, taskId: card.taskId, confirmed: true, expectedWorktreePath: card.path });
    }));
  }
  for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
    // The cards exist before the batch is confirmed, exactly as a bulk action
    // selects them; only the confirmations themselves are timed.
    const cards = [];
    for (let index = 0; index < BATCH; index += 1) cards.push(await createCard());
    workloads.push(await measure('batch', repeat, cards, async mark => {
      // The board's bulk deletion fans every selection out at once instead of
      // awaiting each admission, so the lane must too: one slow admission may not
      // delay its siblings, and the queue residence this measures is the real one.
      await Promise.all(cards.map(async card => {
        mark(card.taskId);
        await command({ type: 'task.delete', hubId, taskId: card.taskId, confirmed: true, expectedWorktreePath: card.path });
      }));
    }));
  }

  const summary = workloads.map(entry => {
    const checking = entry.cards.map(card => card.firstCheckingMs === null || card.leftCheckingMs === null ? null : card.leftCheckingMs - card.firstCheckingMs).filter((value): value is number => value !== null);
    const removal = entry.cards.map(card => card.removalMs).filter((value): value is number => value !== null);
    // Queue residence is the time a confirmation spends behind its repository lane
    // before its own preflight starts.
    const queue = entry.cards.map(card => card.firstCheckingMs === null ? null : card.firstCheckingMs - card.issuedMs).filter((value): value is number => value !== null);
    const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)]!; };
    const rounded = (values: number[]) => values.length === 0 ? null : Math.round(median(values)!);
    return {
      workload: entry.workload, repeat: entry.repeat,
      completionMs: Math.round(entry.completionMs),
      settleMs: Math.round(entry.settleMs),
      medianCheckingMs: checking.length === 0 ? null : Math.round(median(checking)!),
      medianQueueMs: queue.length === 0 ? null : Math.round(median(queue)!),
      lastQueueMs: queue.length === 0 ? null : Math.round(Math.max(...queue)),
      medianRemovalMs: Math.round(median(removal)!),
      lastRemovalMs: Math.round(Math.max(...removal)),
    };
  });

  await mkdir(REPORT_DIR, { recursive: true });
  const report = {
    label: LABEL, build: BUILD, node: process.version, inventory: INVENTORY, retainedCards: RETAINED, repeats: REPEATS, batchSize: BATCH, pollMs: POLL_MS,
    staleSessions: STALE, workloads, summary,
  };
  await writeFile(join(REPORT_DIR, LABEL + '.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('deletion-perf ' + LABEL + ': ' + JSON.stringify(summary));
});