import { afterEach, describe, expect, it } from 'vitest';
import { KanbanApp } from '../../src/host/app.js';
import {
  ConversationReadTracker,
  EventLoopDelayRecorder,
  HostWorkMetrics,
  WORK_KINDS,
} from '../../src/host/host-metrics.js';
import { fixture, taskWithConversation } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

describe('HostWorkMetrics', () => {
  it('reports count, latest, max, p95, and breaches inside the window', () => {
    let now = 0;
    const metrics = new HostWorkMetrics({ now: () => now, windowMs: 30_000, budgetMs: 50 });
    now = 1000; metrics.record('question-apply', 10);
    now = 2000; metrics.record('question-apply', 60);
    now = 3000; metrics.record('question-apply', 20);
    const summary = metrics.summary().work['question-apply'];
    expect(summary).toEqual({ count: 3, latestMs: 20, maxMs: 60, p95Ms: 60, breaches: 1 });
    // Another kind keeps its own ring.
    expect(metrics.summary().work['snapshot']).toEqual({ count: 0, latestMs: 0, maxMs: 0, p95Ms: 0, breaches: 0 });
    now = 60_000;
    expect(metrics.summary().work['question-apply'].count).toBe(0);
  });

  it('keeps a bounded ring per kind and accepts no invalid sample', () => {
    let now = 0;
    const metrics = new HostWorkMetrics({ now: () => now, windowMs: 1_000_000, capacity: 3 });
    for (let index = 1; index <= 10; index += 1) { now = index; metrics.record('snapshot', index); }
    const summary = metrics.summary().work['snapshot'];
    expect(summary.count).toBe(3);
    expect(summary.latestMs).toBe(10);
    expect(summary.maxMs).toBe(10);
    metrics.record('snapshot', Number.NaN);
    metrics.record('snapshot', -1);
    expect(metrics.summary().work['snapshot'].count).toBe(3);
  });

  it('keeps no sample while disabled and measures without changing the result', () => {
    const disabled = new HostWorkMetrics({ enabled: false, now: () => 0 });
    disabled.record('snapshot', 500);
    expect(disabled.time('snapshot', () => 7)).toBe(7);
    for (const kind of WORK_KINDS) {
      expect(disabled.summary().work[kind]).toEqual({ count: 0, latestMs: 0, maxMs: 0, p95Ms: 0, breaches: 0 });
    }
    const enabled = new HostWorkMetrics();
    expect(enabled.time('question-apply', () => 42)).toBe(42);
    expect(enabled.summary().work['question-apply'].count).toBe(1);
  });
});

describe('ConversationReadTracker', () => {
  it('caps one caller at the sliding-window limit and counts callers and targets', () => {
    let now = 0;
    const tracker = new ConversationReadTracker({ limit: 3, windowMs: 1_000, now: () => now });
    expect(tracker.allow('caller-a', 'target-x')).toBe(true);
    now = 100; expect(tracker.allow('caller-a', 'target-x')).toBe(true);
    now = 200; expect(tracker.allow('caller-a', 'target-x')).toBe(true);
    expect(tracker.allow('caller-a', 'target-x')).toBe(false);
    expect(tracker.allow('caller-b', 'target-x')).toBe(true);
    const summary = tracker.summary();
    expect(summary.callers).toEqual({ 'caller-a': 3, 'caller-b': 1 });
    expect(summary.targets).toEqual({ 'target-x': 4 });
    // Every earlier caller-a admission leaves the window and opens the cap again.
    now = 1_201;
    expect(tracker.allow('caller-a', 'target-y')).toBe(true);
    expect(tracker.summary().callers).toEqual({ 'caller-a': 1 });
    expect(tracker.summary().targets).toEqual({ 'target-y': 1 });
  });

  it('keeps bounded key memory and disables recording when asked', () => {
    let now = 0;
    const tracker = new ConversationReadTracker({ limit: 100, windowMs: 60_000, now: () => now, maxKeys: 2 });
    for (const caller of ['a', 'b', 'c']) expect(tracker.allow(caller, 'target')).toBe(true);
    expect(Object.keys(tracker.summary().callers).length).toBeLessThanOrEqual(2);
    const disabled = new ConversationReadTracker({ enabled: false, now: () => 0 });
    expect(disabled.allow('a', 'b')).toBe(true);
    expect(disabled.summary().callers).toEqual({});
  });

  it('drops expired keys and evicts the least recently used caller', () => {
    let now = 0;
    const tracker = new ConversationReadTracker({ limit: 100, windowMs: 1_000, now: () => now, maxKeys: 2 });
    expect(tracker.allow('a', 't')).toBe(true);
    expect(tracker.allow('b', 't')).toBe(true);
    now = 900;
    expect(tracker.allow('a', 't')).toBe(true);
    now = 1_001;
    expect(tracker.allow('c', 't')).toBe(true);
    expect(tracker.summary().callers).toEqual({ a: 1, c: 1 });
  });

  it('enforces the cap while counters are disabled', () => {
    let now = 0;
    const tracker = new ConversationReadTracker({ enabled: false, limit: 2, windowMs: 1_000, now: () => now });
    expect(tracker.allow('a', 't')).toBe(true);
    expect(tracker.allow('a', 't')).toBe(true);
    expect(tracker.allow('a', 't')).toBe(false);
    expect(tracker.summary().callers).toEqual({});
    now = 1_001;
    expect(tracker.allow('a', 't')).toBe(true);
  });

  it('counts record recovery reads without consuming the page cap and bounds them separately', () => {
    let now = 0;
    const tracker = new ConversationReadTracker({ limit: 2, windowMs: 1_000, now: () => now });
    expect(tracker.allow('a', 't')).toBe(true);
    expect(tracker.allow('a', 't')).toBe(true);
    for (let index = 0; index < 200; index += 1) expect(tracker.allowRecovery('a', 't')).toBe(true);
    expect(tracker.summary().callers['a']).toBe(202);
    expect(tracker.summary().targets['t']).toBe(202);
    // Recovery neither refuses nor refills or extends the page allowance.
    expect(tracker.allow('a', 't')).toBe(false);
    const bounded = new ConversationReadTracker({ windowMs: 60_000, now: () => 0 });
    for (let index = 0; index < 2_000; index += 1) expect(bounded.allowRecovery('a', 't')).toBe(true);
    expect(bounded.allowRecovery('a', 't')).toBe(false);
    expect(bounded.summary().callers['a']).toBe(2_000);
  });
});

describe('EventLoopDelayRecorder', () => {
  it('reports zero when disabled and a bounded window when enabled', async () => {
    const disabled = new EventLoopDelayRecorder({ enabled: false });
    expect(disabled.summary()).toEqual({ p99Ms: 0, maxMs: 0 });
    disabled.dispose();
    const enabled = new EventLoopDelayRecorder({ resolutionMs: 10 });
    await new Promise(resolve => setTimeout(resolve, 25));
    const summary = enabled.summary();
    expect(Number.isFinite(summary.p99Ms)).toBe(true);
    expect(Number.isFinite(summary.maxMs)).toBe(true);
    expect(summary.p99Ms).toBeGreaterThanOrEqual(0);
    expect(summary.maxMs).toBeGreaterThanOrEqual(summary.p99Ms);
    enabled.dispose();
  });
});

describe('KanbanApp host metrics', () => {
  it('exposes event-loop delay, per-kind work, and read counters beside snapshot metrics', async () => {
    const f = await fixture();
    cleanups.push(async () => { await f.close(); });
    const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Metrics', description: '' });
    const sessionId = task.sessionIds[0]!;
    f.app.observe(sessionId, { type: 'turn/start', seq: 1, data: { turn: 1 } });
    f.app.observe(sessionId, { type: 'tool/call', seq: 2, data: { turn: 1, step: 0, callId: 'c1', name: 'decision_request', arguments: '{}' } });
    await f.app.snapshot();
    const metrics = f.app.hostMetrics();
    expect(metrics.work.work['question-apply'].count).toBeGreaterThanOrEqual(2);
    expect(metrics.work.work['snapshot'].count).toBeGreaterThanOrEqual(1);
    expect(metrics.work.work['snapshot'].latestMs).toBeGreaterThanOrEqual(0);
    expect(metrics.work.windowMs).toBe(30_000);
    expect(metrics.work.budgetMs).toBe(50);
    expect(Number.isFinite(metrics.eventLoopDelay.p99Ms)).toBe(true);
    expect(metrics.eventLoopDelay.maxMs).toBeGreaterThanOrEqual(metrics.eventLoopDelay.p99Ms);
    expect(metrics.readConversation.limit).toBe(60);
    expect(metrics.readConversation.windowMs).toBe(60_000);
    // The diagnostic accessor adds no state and can be read repeatedly.
    expect(f.app.hostMetrics().work.work['question-apply'].count).toBeGreaterThanOrEqual(2);
  });

  it('keeps no samples and changes no published snapshot while measurement is disabled', async () => {
    const f = await fixture();
    const disabled = new KanbanApp(f.hubs, f.sessions, f.git, { hostMetrics: false });
    cleanups.push(async () => { await disabled.close(); await f.close(); });
    const enabledSnapshot = await f.app.snapshot();
    const disabledSnapshot = await disabled.snapshot();
    expect(disabledSnapshot).toEqual(enabledSnapshot);
    const metrics = disabled.hostMetrics();
    expect(metrics.eventLoopDelay).toEqual({ p99Ms: 0, maxMs: 0 });
    for (const kind of WORK_KINDS) {
      expect(metrics.work.work[kind].count).toBe(0);
    }
    expect(metrics.readConversation.callers).toEqual({});
    expect(metrics.readConversation.targets).toEqual({});
  });
});