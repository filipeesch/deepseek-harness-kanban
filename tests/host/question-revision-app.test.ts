import { afterEach, describe, expect, it } from 'vitest';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { KanbanApp } from '../../src/host/app.js';
import { productToolDefinitions } from '../../src/host/tools.js';
import { questionIdForCall } from '../../src/shared/question-revision.js';
import { fixture } from './helpers.js';
import { call, choice, end, revisionRequest, revisionResult, result } from '../questions/fixtures.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });

const SESSION = 'session-revision';
const ROUND = 'question-round:' + SESSION + ':1';
const requested = questionIdForCall('page-1');

function tool(app: KanbanApp, callId: string) {
  const definition = productToolDefinitions(app).find(candidate => candidate.name === 'decision_request');
  if (definition === undefined) throw new Error('missing decision_request');
  return { definition, exec: { callId, signal: new AbortController().signal, agent: { id: SESSION }, deferContext: () => {}, concludeTurn: () => {} } as unknown as ToolRunContext };
}

async function setup() {
  const f = await fixture();
  active.push(f);
  // The native log the host observes: one open round, then the person's revision request.
  for (const event of [call(1, 1, 'page-1'), result(2, 1, 'page-1'), call(3, 1, 'page-2'), result(4, 1, 'page-2', choice), end(5, 1), revisionRequest(6, ROUND, requested)]) {
    f.app.observe(SESSION, event);
  }
  return f;
}

describe('revision request through the live host', () => {
  it('offers the requested round to the tool while the response turn is open', async () => {
    const f = await setup();
    const open = await f.app.openQuestionRevisions(SESSION);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ roundId: ROUND, questionId: requested });
    expect(open[0]!.questionIds).toEqual([requested, questionIdForCall('page-2')]);
    // A replacement for a page the request did not name in that round is accepted as a
    // dependency; an unrelated page of the same round would also pass the tool gate and be
    // filtered by the projection's requested-page rule instead.
    const { definition, exec } = tool(f.app, 'replacement-1');
    await expect(definition.execute({ question: 'Which storage may we use?', type: 'freetext' }, exec)).resolves.toMatchObject({ question_id: 'question:replacement-1' });
  });

  it('publishes an accepted replacement after the response turn ends', async () => {
    const f = await setup();
    // The native log records the call before it executes, which is how the tool proves it
    // runs inside the turn that consumes the request.
    f.app.observe(SESSION, call(7, 2, 'replacement-1'));
    const { definition, exec } = tool(f.app, 'replacement-1');
    const value = await definition.execute({ ...choice, context: 'A team decision.' , question_id: requested }, exec) as Record<string, unknown>;
    expect(value).toMatchObject({ replaces: requested, question_id: requested });
    // The projection accepts it only once the response turn exists and ended.
    for (const event of [
      revisionResult(8, 2, 'replacement-1', requested, { ...choice, context: 'A team decision.' }),
      end(9, 2),
    ]) f.app.observe(SESSION, event);
    const rounds = await f.app.rounds(SESSION);
    expect(rounds[0]!.revision).toMatchObject({ status: 'updated' });
    expect(rounds[0]!.pages[0]).toMatchObject({ questionId: requested, contentRevision: 0 });
    // A context-only revision keeps the answer the person already gave.
    expect(rounds[0]!.pages[0]!.page.context).toBe('A team decision.');
    expect(await f.app.openQuestionRevisions(SESSION)).toEqual([]);
  });

  it('refuses a replacement once the response turn has ended', async () => {
    const f = await setup();
    for (const event of [call(7, 2, 'replacement-1'), end(8, 2)]) f.app.observe(SESSION, event);
    const { definition, exec } = tool(f.app, 'replacement-2');
    await expect(definition.execute({ ...choice, question_id: requested }, exec)).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
  });

  it('leaves another conversation untouched', async () => {
    const f = await setup();
    const { definition, exec } = tool(f.app, 'replacement-1');
    const other = { ...exec, agent: { id: 'other-session' } } as unknown as ToolRunContext;
    await expect(definition.execute({ ...choice, question_id: requested }, other)).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
  });
});
