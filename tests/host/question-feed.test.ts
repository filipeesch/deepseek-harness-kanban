import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it } from 'vitest';
import { KanbanController } from '../../src/host/controller.js';
import type { KanbanApp } from '../../src/host/app.js';
import { QuestionIndex } from '../../src/questions/indexer.js';
import { call, end, result } from '../questions/fixtures.js';

function harness(drafts: Record<string, unknown> = {}) {
  const questions = new QuestionIndex();
  // A durable attempt changes what the conversation presents without a canonical event.
  const surface = { revision: 0, pending: false, listeners: new Set<(sessionId: string) => void>() };
  const app = {
    questions,
    rounds: async (sessionId: string) => questions.getRounds(sessionId).map(round => surface.pending && round.pages[0] !== undefined
      ? { ...round, revision: { status: 'pending' as const, requestId: 'request-1', questionId: round.pages[0].questionId, changed: [] } }
      : round),
    questionDrafts: async () => structuredClone(drafts),
    questionSurfaceRevision: () => surface.revision,
    onQuestionSurfaceChange: (listener: (sessionId: string) => void) => { surface.listeners.add(listener); return () => { surface.listeners.delete(listener); }; },
  } as unknown as KanbanApp;
  return { questions, controller: new KanbanController(new Context(), app), surface };
}

async function next<T>(iterator: AsyncGenerator<T>): Promise<T> {
  const value = await iterator.next();
  if (value.done) throw new Error('question feed ended');
  return value.value;
}

describe('conversation-scoped question feed', () => {
  it('opens with a baseline and emits only the changed conversation without board projection', async () => {
    const { questions, controller } = harness();
    const abort = new AbortController();
    const frames = controller.questionsFollow({ sessionId: 'a' }, abort.signal);
    try {
      await expect(next(frames)).resolves.toEqual({ kind: 'baseline', rounds: [] });
      questions.apply('b', result(1, 0, 'other'));
      let settled = false;
      const pending = frames.next().then(value => { settled = true; return value; });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(settled, 'an unrelated session must not emit a frame').toBe(false);
      questions.apply('a', result(2, 0, 'mine'));
      const frame = await pending;
      if (frame.done) throw new Error('question feed ended');
      const update = frame.value;
      expect(update.kind).toBe('update');
      expect(update.rounds.map(round => round.sessionId)).toEqual(['a']);
      expect(update.rounds[0]!.pages[0]!.callId).toBe('mine');
    } finally {
      abort.abort();
      await frames.return(undefined);
    }
  });

  it('emits a frame when a durable attempt changes the presented round', async () => {
    const { questions, controller, surface } = harness();
    questions.apply('a', call(1, 1, 'one'));
    questions.apply('a', result(2, 1, 'one'));
    const abort = new AbortController();
    const frames = controller.questionsFollow({ sessionId: 'a' }, abort.signal);
    try {
      const baseline = await next(frames);
      expect(baseline.rounds[0]!.revision).toBeUndefined();
      surface.pending = true;
      surface.revision += 1;
      for (const listener of surface.listeners) listener('a');
      const update = await next(frames);
      expect(update.kind).toBe('update');
      expect(update.rounds[0]!.revision).toMatchObject({ status: 'pending', questionId: 'question:one' });
    } finally {
      abort.abort();
      await frames.return(undefined);
    }
  });

  it('carries stored drafts on the baseline only', async () => {
    const stored = {
      'question-round:a:4': {
        answers: { one: { choices: [], text: 'Kept answer.', other: '', notes: '' } },
        generalNotes: '',
        active: { kind: 'page', callId: 'one' },
        updatedAt: '2026-11-12T10:00:00.000Z',
      },
    };
    const { questions, controller } = harness(stored);
    questions.apply('a', call(1, 4, 'one'));
    questions.apply('a', result(2, 4, 'one'));
    const abort = new AbortController();
    const frames = controller.questionsFollow({ sessionId: 'a' }, abort.signal);
    try {
      const baseline = await next(frames);
      expect(baseline.kind).toBe('baseline');
      expect(baseline.drafts).toEqual(stored);
      questions.apply('a', end(3, 4));
      const update = await next(frames);
      expect(update.kind).toBe('update');
      expect(update.drafts).toBeUndefined();
    } finally {
      abort.abort();
      await frames.return(undefined);
    }
  });

  it('still yields the rounds baseline when the draft read fails', async () => {
    const questions = new QuestionIndex();
    const app = {
      questions,
      rounds: async (sessionId: string) => [...questions.getRounds(sessionId)],
      questionDrafts: async () => { throw new Error('quarantine'); },
      questionSurfaceRevision: () => 0,
      onQuestionSurfaceChange: () => () => {},
    } as unknown as KanbanApp;
    questions.apply('a', call(1, 4, 'one'));
    questions.apply('a', result(2, 4, 'one'));
    const controller = new KanbanController(new Context(), app);
    const abort = new AbortController();
    const frames = controller.questionsFollow({ sessionId: 'a' }, abort.signal);
    try {
      const baseline = await next(frames);
      expect(baseline.kind).toBe('baseline');
      expect(baseline.drafts).toBeUndefined();
      expect(baseline.rounds).toHaveLength(1);
    } finally {
      abort.abort();
      await frames.return(undefined);
    }
  });

  it('reports a turn ending so Submit eligibility can advance before board projection', async () => {
    const { questions, controller } = harness();
    questions.apply('a', call(1, 4, 'one'));
    questions.apply('a', result(2, 4, 'one'));
    const abort = new AbortController();
    const frames = controller.questionsFollow({ sessionId: 'a' }, abort.signal);
    try {
      const baseline = await next(frames);
      expect(baseline.kind).toBe('baseline');
      expect(baseline.rounds[0]).toMatchObject({ complete: false, answered: false });
      questions.apply('a', end(3, 4));
      const update = await next(frames);
      expect(update.kind).toBe('update');
      expect(update.rounds[0]).toMatchObject({ complete: true, answered: false });
    } finally {
      abort.abort();
      await frames.return(undefined);
    }
  });
});
