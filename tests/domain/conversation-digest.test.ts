import { describe, expect, it } from 'vitest';
import { foldConversationDigest, MAX_DIGEST_MATCHES } from '../../src/domain/conversation-digest.js';

function event(type: string, seq: number, time: number, data: unknown) {
  return { type, seq, time, data };
}

function sampleLog() {
  return [
    event('turn/start', 1, 1000, { turn: 1 }),
    event('user/message', 2, 1100, { id: 'h1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Please inspect the board.' }] }),
    event('model/selection', 3, 1200, { provider: 'acme', model: 'm1', reasoningEffort: 'high' }),
    event('tool/call', 4, 1300, { turn: 1, step: 1, callId: 'root', name: 'run_code', arguments: JSON.stringify({ code: 'inspect()' }) }),
    event('tool/call', 5, 1350, { turn: 1, step: 1, callId: 'root:ptc:0', name: 'bash', arguments: JSON.stringify({ command: 'grep COMMAND_SECRET file' }) }),
    event('tool/ptc-dispatch-start', 6, 1400, { subCallId: 'root:ptc:0', rootCallId: 'root', parentCallId: 'root', name: 'bash', arguments: { command: 'grep COMMAND_SECRET file' } }),
    event('tool/ptc-dispatch', 7, 1500, { subCallId: 'root:ptc:0', rootCallId: 'root', parentCallId: 'root', name: 'bash', arguments: { command: 'grep COMMAND_SECRET file' }, content: [{ type: 'text', text: 'RESULT_SECRET' }] }),
    event('tool/result', 8, 1550, { message: { content: [{ type: 'text', text: 'RESULT_SECRET' }] } }),
    event('tool/call', 9, 1600, { turn: 1, step: 1, callId: 'route1', name: 'set_next_transition', arguments: JSON.stringify({ column_id: 'done', reason: 'r'.repeat(300) }) }),
    event('tool/call', 10, 1700, { turn: 1, step: 1, callId: 'message1', name: 'send_task_message', arguments: JSON.stringify({ message: 'handoff' }) }),
    event('compaction/start', 11, 1800, { compactionId: 'c1', turn: 1 }),
    event('compaction/end', 12, 1900, { compactionId: 'c1', turn: 1 }),
    event('subagent/catalog', 13, 1950, { childId: 'child', version: 2, mode: 'external' }),
    event('unknown/future-event', 14, 2000, { secret: 'UNKNOWN_SECRET' }),
    event('turn/end', 15, 2500, { turn: 1, reason: { kind: 'completed' } }),
    event('turn/start', 16, 3000, { turn: 2 }),
    event('turn/end', 17, 3500, { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } }),
    event('turn/start', 18, 4000, { turn: 3 }),
    event('model/selection', 19, 4100, { provider: 'acme', model: 'm2' }),
    event('user/message', 20, 4200, { id: 'h2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'x'.repeat(400) }] }),
    event('turn/end', 21, 4500, { turn: 3, reason: { kind: 'error', error: { message: 'boom' } } }),
  ];
}

describe('conversation digest fold', () => {
  it('reports turn outcomes, models, visible human messages, calls, routes, and counters', () => {
    const digest = foldConversationDigest(sampleLog(), { matches: ['grep', 'COMMAND', 'absent'] });
    expect(digest.turns).toEqual([
      { turn: 1, start: 1000, end: 2500, durationMs: 1500, outcome: 'completed' },
      { turn: 2, start: 3000, end: 3500, durationMs: 500, outcome: 'aborted' },
      { turn: 3, start: 4000, end: 4500, durationMs: 500, outcome: 'error' },
    ]);
    expect(digest.models).toEqual([
      { provider: 'acme', model: 'm1', reasoningEffort: 'high' },
      { provider: 'acme', model: 'm2' },
    ]);
    expect(digest.humanMessages.map(message => message.excerpt)).toEqual(['Please inspect the board.', 'x'.repeat(200)]);
    expect(digest.humanMessages.map(message => message.time)).toEqual([1100, 4200]);
    // The wrapper is counted once under its own name and the nested call once under bash.
    expect(digest.calls).toEqual({ bash: 1, run_code: 1, send_task_message: 1, set_next_transition: 1 });
    expect(digest.callsTotal).toBe(4);
    expect(digest.taskMessagesSent).toBe(1);
    expect(digest.routes).toEqual([{ destination: 'done', reason: 'r'.repeat(200) }]);
    expect(digest.compactions).toBe(1);
    expect(digest.agentCatalogs).toBe(1);
    expect(digest.matches).toEqual([
      { match: 'grep', count: 1 },
      { match: 'COMMAND', count: 1 },
      { match: 'absent', count: 0 },
    ]);
    const serialized = JSON.stringify(digest);
    expect(serialized).not.toContain('RESULT_SECRET');
    expect(serialized).not.toContain('COMMAND_SECRET');
    expect(serialized).not.toContain('UNKNOWN_SECRET');
  });

  it('cuts by time window and keeps only events inside it', () => {
    const digest = foldConversationDigest(sampleLog(), { window: { from: 2900, to: 3600 } });
    expect(digest.window).toEqual({ from: 2900, to: 3600 });
    expect(digest.turns).toEqual([{ turn: 2, start: 3000, end: 3500, durationMs: 500, outcome: 'aborted' }]);
    expect(digest.humanMessages).toEqual([]);
    expect(digest.calls).toEqual({});
    expect(digest.matches).toEqual([]);
  });

  it('keeps the newest turns up to maxTurns and states the omission', () => {
    const digest = foldConversationDigest(sampleLog(), { maxTurns: 2 });
    expect(digest.turns.map(turn => turn.turn)).toEqual([2, 3]);
    expect(digest.turnsTotal).toBe(3);
    expect(digest.turnsOmitted).toBe(1);
  });

  it('clips a large result to the render budget with explicit omission counts', () => {
    const events = [event('turn/start', 1, 1000, { turn: 1 })];
    for (let index = 0; index < 120; index += 1) {
      events.push(event('user/message', index + 2, 1100 + index, { id: 'h' + index, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'message ' + index + ' ' + 'x'.repeat(300) }] }));
    }
    events.push(event('turn/end', 200, 2000, { turn: 1, reason: { kind: 'completed' } }));
    const digest = foldConversationDigest(events);
    expect(JSON.stringify(digest, null, 2).length).toBeLessThanOrEqual(7600);
    expect(digest.humanMessagesTotal).toBe(120);
    expect(digest.humanMessages.length + digest.humanMessagesOmitted).toBe(120);
    expect(digest.humanMessagesOmitted).toBeGreaterThan(0);
    // The newest human message survives the oldest-first trim.
    expect(digest.humanMessages.at(-1)?.excerpt.startsWith('message 119')).toBe(true);
  });

  it('caps literal matches at the declared maximum in the fold input', () => {
    const digest = foldConversationDigest(sampleLog(), { matches: Array.from({ length: MAX_DIGEST_MATCHES + 2 }, (_, index) => 'm' + index) });
    expect(digest.matches).toHaveLength(MAX_DIGEST_MATCHES);
    expect(digest.matchesTotal).toBe(MAX_DIGEST_MATCHES);
  });

  it('counts each shell command once through run_code and matches raw command fields', () => {
    const log = [
      // A run_code wrapper whose program text embeds the command it dispatches.
      event('tool/call', 1, 1000, { turn: 1, step: 1, callId: 'root-1', name: 'run_code', arguments: JSON.stringify({ code: 'await tools.bash({ command: "./gradlew build" })' }) }),
      event('tool/ptc-dispatch-start', 2, 1100, { subCallId: 'root-1:ptc:0', rootCallId: 'root-1', parentCallId: 'root-1', name: 'bash', arguments: { command: './gradlew build' } }),
      event('tool/ptc-dispatch', 3, 1200, { subCallId: 'root-1:ptc:0', rootCallId: 'root-1', parentCallId: 'root-1', name: 'bash', arguments: { command: './gradlew build' }, content: [] }),
      // A direct bash call.
      event('tool/call', 4, 1300, { turn: 1, step: 1, callId: 'direct', name: 'bash', arguments: JSON.stringify({ command: './gradlew test' }) }),
      // Raw quotes and newlines inside the command field.
      event('tool/call', 5, 1400, { turn: 1, step: 1, callId: 'escaped', name: 'bash', arguments: JSON.stringify({ command: 'printf \'a"b\' && echo one\ntwo' }) }),
      // A run_code wrapper with program text but no nested shell dispatch.
      event('tool/call', 6, 1500, { turn: 1, step: 1, callId: 'program-only', name: 'run_code', arguments: JSON.stringify({ code: 'const x = "./gradlew build";' }) }),
    ];
    const digest = foldConversationDigest(log, { matches: ['gradlew', 'a"b', 'one\ntwo'] });
    expect(digest.calls).toEqual({ bash: 3, run_code: 2 });
    expect(digest.matches).toEqual([
      { match: 'gradlew', count: 2 },
      { match: 'a"b', count: 1 },
      { match: 'one\ntwo', count: 1 },
    ]);
    expect(JSON.stringify(digest)).not.toContain('gradlew build" })');
  });

  it('does not report a queued human message withdrawn by a canceled splice', () => {
    const log = [
      event('agent/inbox/spliced', 1, 1000, { target: 'next-turn', start: 0, inserted: [{ id: 'queued-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'withdrawn prompt' }] }] }),
      event('agent/inbox/spliced', 2, 1100, { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }),
    ];
    const digest = foldConversationDigest(log);
    expect(digest.humanMessages).toEqual([]);
    expect(digest.humanMessagesTotal).toBe(0);
  });

  it('maps interrupted turns to aborted and blocked, max-tokens, and forked to error', () => {
    const log = [
      event('turn/start', 1, 1000, { turn: 1 }),
      event('turn/end', 2, 1500, { turn: 1, reason: { kind: 'interrupted' } }),
      event('turn/start', 3, 2000, { turn: 2 }),
      event('turn/end', 4, 2500, { turn: 2, reason: { kind: 'blocked' } }),
      event('turn/start', 5, 3000, { turn: 3 }),
      event('turn/end', 6, 3500, { turn: 3, reason: { kind: 'max-tokens' } }),
      event('turn/start', 7, 4000, { turn: 4 }),
      event('turn/end', 8, 4500, { turn: 4, reason: { kind: 'forked' } }),
    ];
    const digest = foldConversationDigest(log);
    expect(digest.turns.map(turn => turn.outcome)).toEqual(['aborted', 'error', 'error', 'error']);
  });

  it('keeps turn outcome counts and total duration when clipping removes the turn list', () => {
    const events = [];
    let seq = 1;
    let nextTime = 1000;
    let completed = 0;
    let aborted = 0;
    let error = 0;
    let totalDuration = 0;
    for (let turn = 1; turn <= 38; turn += 1) {
      const outcome = turn <= 20 ? 'completed' : turn <= 30 ? 'aborted' : 'error';
      const duration = 500 + turn * 10;
      const start = nextTime;
      const end = start + duration;
      events.push(event('turn/start', seq++, start, { turn }));
      if (turn <= 14) {
        events.push(event('user/message', seq++, start + 1, { id: 'human-' + turn, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Human prompt ' + turn + ' ' + 'h'.repeat(180) }] }));
      }
      if (turn <= 27) {
        events.push(event('tool/call', seq++, start + 2, { turn, step: 1, callId: 'route-' + turn, name: 'set_next_transition', arguments: JSON.stringify({ column_id: 'stage-' + (turn % 5), reason: 'Route reason ' + turn + ' ' + 'r'.repeat(160) }) }));
      }
      events.push(event('turn/end', seq++, end, { turn, reason: outcome === 'completed' ? { kind: 'completed' } : outcome === 'aborted' ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'error', error: { message: 'boom' } } }));
      if (outcome === 'completed') completed += 1;
      else if (outcome === 'aborted') aborted += 1;
      else error += 1;
      totalDuration += duration;
      nextTime = end + 100;
    }
    const digest = foldConversationDigest(events);
    expect(JSON.stringify(digest, null, 2).length).toBeLessThanOrEqual(7600);
    expect(digest.turnsTotal).toBe(38);
    expect(digest.turns.length).toBeLessThan(38);
    expect(digest.turns.length + digest.turnsOmitted).toBe(38);
    expect(digest.turnOutcomes).toEqual({ completed: 20, aborted: 10, error: 8, unknown: 0 });
    expect(digest.turnOutcomes.completed + digest.turnOutcomes.aborted + digest.turnOutcomes.error + digest.turnOutcomes.unknown).toBe(38);
    expect(digest.turnsDurationMs).toBe(totalDuration);
  });

  it('lists all three turns in a short window and carries the same aggregate', () => {
    const events = [
      event('turn/start', 1, 1000, { turn: 1 }),
      event('turn/end', 2, 1200, { turn: 1, reason: { kind: 'completed' } }),
      event('turn/start', 3, 2000, { turn: 2 }),
      event('turn/end', 4, 2400, { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } }),
      event('turn/start', 5, 3000, { turn: 3 }),
      event('turn/end', 6, 3300, { turn: 3, reason: { kind: 'error', error: { message: 'boom' } } }),
    ];
    const digest = foldConversationDigest(events, { window: { from: 1000, to: 3300 } });
    expect(digest.turns.map(turn => [turn.turn, turn.durationMs, turn.outcome])).toEqual([
      [1, 200, 'completed'],
      [2, 400, 'aborted'],
      [3, 300, 'error'],
    ]);
    expect(digest.turnsOmitted).toBe(0);
    expect(digest.turnOutcomes).toEqual({ completed: 1, aborted: 1, error: 1, unknown: 0 });
    expect(digest.turnsDurationMs).toBe(900);
  });

  it('keeps newest human messages, routes, and recent turns when clipping a long card', () => {
    const events = [];
    let seq = 1;
    let time = 1000;
    for (let turn = 1; turn <= 80; turn += 1) {
      events.push(event('turn/start', seq++, time++, { turn }));
      events.push(event('tool/call', seq++, time++, { turn, step: 1, callId: 'route-' + turn, name: 'set_next_transition', arguments: JSON.stringify({ column_id: 'stage-' + (turn % 7), reason: 'Route reason ' + turn + ' ' + 'r'.repeat(120) }) }));
      events.push(event('user/message', seq++, time++, { id: 'human-' + turn, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Human message ' + turn + ' ' + 'h'.repeat(180) }] }));
      events.push(event('turn/end', seq++, time++, { turn, reason: { kind: 'completed' } }));
    }
    const digest = foldConversationDigest(events);
    expect(JSON.stringify(digest, null, 2).length).toBeLessThanOrEqual(7600);
    expect(digest.humanMessagesTotal).toBe(80);
    expect(digest.routesTotal).toBe(80);
    expect(digest.humanMessages.length).toBeGreaterThan(0);
    expect(digest.routes.length).toBeGreaterThan(0);
    expect(digest.humanMessages.at(-1)?.excerpt.startsWith('Human message 80')).toBe(true);
    expect(digest.routes.at(-1)?.reason?.startsWith('Route reason 80')).toBe(true);
    // Older turns are dropped or the turn list is bounded before messages and routes are lost.
    expect(digest.turnsOmitted + digest.humanMessagesOmitted + digest.routesOmitted).toBeGreaterThan(0);
  });
});
