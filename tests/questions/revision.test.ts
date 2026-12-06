import { describe, expect, it } from 'vitest';
import { QuestionIndex } from '../../src/questions/index.js';
import { questionIdForCall } from '../../src/shared/question-revision.js';
import { abortedEnd, call, choice, end, multi, revisionPtcResult, revisionRequest, revisionResult, ptcStart, result, roundPage, turnStart } from './fixtures.js';

const ROUND = 'question-round:a:1';
const target = questionIdForCall('one');

/** One open round whose pages arrived in turn 1, answered by nothing yet. */
function indexOf(events: Parameters<QuestionIndex['apply']>[1][]): QuestionIndex {
  const index = new QuestionIndex();
  for (const event of events) index.apply('a', event);
  return index;
}

const base = [call(1, 1, 'one'), result(2, 1, 'one'), call(3, 1, 'two'), result(4, 1, 'two', multi), end(5, 1)];

describe('question identity', () => {
  it('derives the same stable identity for a page and its call', () => {
    const round = indexOf([call(1, 1, 'one'), result(2, 1, 'one')]).getRounds('a')[0]!;
    expect(round.pages[0]).toMatchObject({ questionId: 'question:one', contentRevision: 0 });
  });

  it('keeps a page identity, position, and draft key across revisions', () => {
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'rev'),
      revisionResult(8, 2, 'rev', target, { ...choice, context: 'Clearer context.' }),
      end(9, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.pages.map(page => page.callId)).toEqual(['one', 'two']);
    expect(round.pages[0]!.questionId).toBe(target);
    // A context-only revision keeps the answer the person already gave.
    expect(round.pages[0]!.contentRevision).toBe(0);
    expect(round.pages[0]!.page.context).toBe('Clearer context.');
  });
});

describe('revision projection', () => {
  it('reports a pending request on the originating round until its response turn ends', () => {
    const index = indexOf([...base, revisionRequest(6, ROUND, target)]);
    expect(index.getRounds('a')[0]!.revision).toMatchObject({ status: 'pending', questionId: target });
    expect(index.openRevisions('a')).toEqual([{ roundId: ROUND, questionId: target, questionIds: [target, questionIdForCall('two')], responseTurn: 2 }]);
  });

  it('publishes the requested page and its dependency together after the turn ends', () => {
    const dependency = questionIdForCall('two');
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'rev-one'),
      revisionResult(8, 2, 'rev-one', target, { ...choice, question: 'Which storage may we use?', context: 'A team decision.' }),
      call(9, 2, 'rev-two'),
      revisionResult(10, 2, 'rev-two', dependency, { ...multi, question: 'Which capabilities are in scope?' }),
      end(11, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toEqual({
      status: 'updated',
      requestId: round.revision!.requestId,
      questionId: target,
      responseTurn: 2,
      changed: [
        { questionId: target, requiresNewAnswer: true },
        { questionId: dependency, requiresNewAnswer: true },
      ],
    });
    expect(round.pages[0]!.contentRevision).toBe(1);
    expect(round.pages[1]!.contentRevision).toBe(1);
    // Once the response turn ended, no further replacement is eligible.
    expect(index.openRevisions('a')).toEqual([]);
  });

  it('distinguishes a context-only change from a change that needs a new answer', () => {
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'rev'),
      revisionResult(8, 2, 'rev', target, { ...choice, context: 'Same answers, better context.' }),
      end(9, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision!.changed).toEqual([{ questionId: target, requiresNewAnswer: false }]);
    expect(round.pages[0]!.contentRevision).toBe(0);
    expect(round.pages[1]!.contentRevision).toBe(0);
  });

  it('fails the request when the turn returns no replacement for the requested page', () => {
    const dependency = questionIdForCall('two');
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'rev-two'),
      revisionResult(8, 2, 'rev-two', dependency, { ...multi, question: 'Only a dependency.' }),
      end(9, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'failed', changed: [] });
    expect(round.pages[0]!.contentRevision).toBe(0);
    expect(round.pages[1]!.contentRevision).toBe(0);
    expect(round.pages[1]!.page.question).toBe(multi.question);
  });

  it('ignores replacements in another turn or after the response turn ended', () => {
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'rev'),
      // The response turn ends without a replacement for the requested page.
      end(8, 2),
      // Neither a later turn nor a page result after the turn end can rescue it.
      revisionResult(9, 3, 'late', target, { ...choice, question: 'A later turn.' }),
      revisionResult(10, 2, 'after-end', target, { ...choice, question: 'After the end.' }),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'failed' });
    expect(round.pages[0]!.page.question).toBe(choice.question);
    expect(round.pages[0]!.contentRevision).toBe(0);
  });

  it('rejects replay of the same request and reports only the newest outcome', () => {
    const index = new QuestionIndex();
    const request = revisionRequest(6, ROUND, target);
    const events = [...base, request, call(7, 2, 'rev'), revisionResult(8, 2, 'rev', target, { ...choice, context: 'One.' }), end(9, 2)];
    for (const event of events) index.apply('a', event);
    expect(index.apply('a', request)).toBe(false);
    expect(index.getRounds('a')[0]!.pages[0]!.page.context).toBe('One.');
    expect(index.getRounds('a')[0]!.pages[0]!.contentRevision).toBe(0);
  });

  it('does not offer a retired round or an unknown page as revisable', () => {
    const index = indexOf([...base, revisionRequest(6, ROUND, target)]);
    index.dismiss('a', [ROUND]);
    expect(index.openRevisions('a')).toEqual([]);
    const second = indexOf([...base, revisionRequest(6, ROUND, 'question:missing')]);
    expect(second.getRounds('a')[0]!.revision).toBeUndefined();
  });

  it('keeps pending state across serialization and restore without replaying the request', () => {
    const index = indexOf([...base, revisionRequest(6, ROUND, target)]);
    const stored = index.serializeSession('a')!;
    const restored = new QuestionIndex();
    restored.restoreSession(JSON.parse(JSON.stringify(stored)));
    expect(restored.getRounds('a')[0]!.revision).toMatchObject({ status: 'pending', questionId: target });
    // Applying the same stored events again neither sends nor changes anything.
    for (const event of stored.events) restored.apply('a', event as never);
    expect(restored.getRounds('a')[0]!.revision!.status).toBe('pending');
  });

  it('holds a request that arrives before any later turn rather than resolving it', () => {
    const index = new QuestionIndex();
    for (const event of [call(1, 1, 'one'), result(2, 1, 'one'), revisionRequest(3, ROUND, target)]) index.apply('a', event);
    expect(index.getRounds('a')[0]!.revision).toMatchObject({ status: 'pending' });
    expect(index.openRevisions('a')[0]!.questionIds).toEqual([target]);
  });

  it('binds the request to its consuming turn when an earlier call shares that turn', () => {
    const index = indexOf([
      turnStart(1, 1), call(2, 1, 'one'), result(3, 1, 'one'), turnStart(4, 1), end(5, 1),
      // The person's request is delivered into a turn that already made a tool call.
      turnStart(6, 2),
      call(7, 2, 'unrelated'),
      revisionRequest(8, ROUND, target),
      call(9, 2, 'rev'),
      revisionResult(10, 2, 'rev', target, { ...choice, context: 'Consumed in turn two.' }),
      end(11, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'updated', responseTurn: 2 });
    expect(round.pages[0]!.page.context).toBe('Consumed in turn two.');
  });

  it('publishes nothing when the consuming turn is aborted, even with a valid replacement', () => {
    const index = indexOf([
      call(1, 1, 'one'), result(2, 1, 'one'), end(3, 1),
      turnStart(4, 2), revisionRequest(5, ROUND, target),
      call(6, 2, 'rev'),
      revisionResult(7, 2, 'rev', target, { ...choice, question: 'A replacement the turn staged.' }),
      abortedEnd(8, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'failed' });
    expect(round.pages[0]!.page.question).toBe(choice.question);
    expect(round.pages[0]!.contentRevision).toBe(0);
  });

  it('keeps a valid answer when only the option order changed', () => {
    const orderable = { question: 'Which storage?', type: 'exclusive' as const, options: [{ title: 'Local', description: 'Here.' }, { title: 'Remote', description: 'There.' }] };
    const reordered = { ...orderable, options: [{ title: 'Remote', description: 'There.' }, { title: 'Local', description: 'Here.' }] };
    const index = indexOf([
      call(1, 1, 'one'), result(2, 1, 'one', orderable), end(3, 1),
      turnStart(4, 2), revisionRequest(5, ROUND, target),
      call(6, 2, 'rev'), revisionResult(7, 2, 'rev', target, reordered), end(8, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'updated', changed: [{ questionId: target, requiresNewAnswer: false }] });
    expect(round.pages[0]!.contentRevision).toBe(0);
  });

  it('publishes only the final staged replacement and compares it with the pre-request page', () => {
    const index = indexOf([
      call(1, 1, 'one'), result(2, 1, 'one'), end(3, 1),
      turnStart(4, 2), revisionRequest(5, ROUND, target),
      // An intermediate staged wording change that is never published on its own...
      call(6, 2, 'rev-1'), revisionResult(7, 2, 'rev-1', target, { ...choice, question: 'Intermediate wording.' }),
      // ...and a final call that restores the wording and adds context.
      call(8, 2, 'rev-2'), revisionResult(9, 2, 'rev-2', target, { ...choice, context: 'Final context.' }),
      end(10, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'updated', changed: [{ questionId: target, requiresNewAnswer: false }] });
    expect(round.pages[0]!.contentRevision).toBe(0);
    expect(round.pages[0]!.page.question).toBe(choice.question);
    expect(round.pages[0]!.page.context).toBe('Final context.');
  });

  it('clears an answer only for the page whose final replacement changed', () => {
    const other = questionIdForCall('two');
    const index = indexOf([
      call(1, 1, 'one'), result(2, 1, 'one'),
      call(3, 1, 'two'), result(4, 1, 'two', { ...choice, question: 'Second page?' }), end(5, 1),
      turnStart(6, 2), revisionRequest(7, ROUND, target),
      call(8, 2, 'rev-1'), revisionResult(9, 2, 'rev-1', target, { ...choice, context: 'Context only.' }),
      call(10, 2, 'rev-2'), revisionResult(11, 2, 'rev-2', other, { ...choice, question: 'Second page changed?' }),
      end(12, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.pages[0]!.contentRevision).toBe(0);
    expect(round.pages[1]!.contentRevision).toBe(1);
    expect(round.revision?.changed).toEqual([
      { questionId: target, requiresNewAnswer: false },
      { questionId: other, requiresNewAnswer: true },
    ]);
  });

  it('applies a replacement returned through a nested dispatch', () => {
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'root', 'run_code'),
      ptcStart(8, 'root', 'nested:ptc:1'),
      revisionPtcResult(9, 'root', 'nested:ptc:1', target, { ...choice, context: 'Nested.' }),
      end(10, 2),
    ]);
    const round = index.getRounds('a')[0]!;
    expect(round.revision).toMatchObject({ status: 'updated' });
    expect(round.pages[0]!.page.context).toBe('Nested.');
    expect(round.pages).toHaveLength(2);
  });

  it('keeps the dependency order of the round in changed pages', () => {
    const dependency = questionIdForCall('two');
    const index = indexOf([
      ...base,
      revisionRequest(6, ROUND, target),
      call(7, 2, 'rev-two'),
      revisionResult(8, 2, 'rev-two', dependency, { ...multi, context: 'Dependency context.' }),
      call(9, 2, 'rev-one'),
      revisionResult(10, 2, 'rev-one', target, { ...choice, context: 'Root context.' }),
      end(11, 2),
    ]);
    expect(index.getRounds('a')[0]!.revision!.changed.map(change => change.questionId)).toEqual([target, dependency]);
  });
});
