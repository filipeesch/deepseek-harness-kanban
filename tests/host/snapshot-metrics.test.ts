import { afterEach, describe, expect, it } from 'vitest';
import { KanbanApp } from '../../src/host/app.js';
import { SnapshotMetrics } from '../../src/host/snapshot-metrics.js';
import { fixture, taskWithConversation } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

describe('SnapshotMetrics window math', () => {
  it('reports count, latest, max, p95, and per-second over the recent window', () => {
    let now = 0;
    const metrics = new SnapshotMetrics({ now: () => now, windowMs: 30_000 });
    for (let index = 1; index <= 20; index += 1) {
      now = index * 1000;
      metrics.record(index);
    }
    expect(metrics.summary()).toEqual({ count: 20, latestMs: 20, maxMs: 20, p95Ms: 19, perSecond: 20 / 19 });
    now = 60_000;
    expect(metrics.summary()).toEqual({ count: 0, latestMs: 0, maxMs: 0, p95Ms: 0, perSecond: 0 });
  });

  it('reports the elapsed rate during the first 30 seconds', () => {
    let now = 0;
    const metrics = new SnapshotMetrics({ now: () => now, windowMs: 30_000 });
    for (const at of [1000, 6000, 11000]) {
      now = at;
      metrics.record(5);
    }
    const summary = metrics.summary();
    expect(summary.count).toBe(3);
    expect(summary.perSecond).toBeCloseTo(3 / 10, 10);
  });

  it('keeps a bounded ring of 256 samples', () => {
    let now = 0;
    const metrics = new SnapshotMetrics({ now: () => now, windowMs: 1_000_000 });
    for (let index = 0; index < 300; index += 1) {
      now = index;
      metrics.record(index);
    }
    const summary = metrics.summary();
    expect(summary.count).toBe(256);
    expect(summary.latestMs).toBe(299);
    expect(summary.maxMs).toBe(299);
    // The retained ring spans 255 ms from the oldest of the last 256 samples to now.
    expect(summary.perSecond).toBeCloseTo(256 / 0.255, 10);
  });

  it('records nothing while disabled', () => {
    const metrics = new SnapshotMetrics({ enabled: false, now: () => 0 });
    metrics.record(5);
    expect(metrics.summary()).toEqual({ count: 0, latestMs: 0, maxMs: 0, p95Ms: 0, perSecond: 0 });
  });
});

describe('KanbanApp snapshot metrics', () => {
  it('measures published snapshots without changing their content', async () => {
    const f = await fixture();
    const disabled = new KanbanApp(f.hubs, f.sessions, f.git, { snapshotMetrics: false });
    cleanups.push(async () => { await disabled.close(); await f.close(); });
    const enabledSnapshot = await f.app.snapshot();
    const disabledSnapshot = await disabled.snapshot();
    expect(disabledSnapshot).toEqual(enabledSnapshot);
    expect(f.app.snapshotMetrics().count).toBe(1);
    expect(disabled.snapshotMetrics().count).toBe(0);
  });

  it('reports count and assembly duration under several task conversations', async () => {
    const f = await fixture();
    cleanups.push(async () => { await f.close(); });
    const tasks = [
      await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Metrics A', description: '' }),
      await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Metrics B', description: '' }),
      await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Metrics C', description: '' }),
    ];
    for (const task of tasks) f.app.observe(task.sessionIds[0]!, { type: 'turn/start', seq: 1, data: { turn: 1 } });
    const before = f.app.snapshotMetrics().count;
    await f.app.snapshot();
    await f.app.snapshot({}, 'cache');
    const metrics = f.app.snapshotMetrics();
    expect(metrics.count).toBe(before + 2);
    expect(metrics.latestMs).toBeGreaterThanOrEqual(0);
    expect(metrics.maxMs).toBeGreaterThanOrEqual(metrics.latestMs);
    expect(metrics.p95Ms).toBeGreaterThanOrEqual(0);
    expect(metrics.p95Ms).toBeLessThanOrEqual(metrics.maxMs);
    expect(metrics.perSecond).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(metrics.perSecond)).toBe(true);
  });
});
