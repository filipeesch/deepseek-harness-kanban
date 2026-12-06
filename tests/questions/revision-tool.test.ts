import { describe, expect, it, vi } from 'vitest';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { questionTools, type QuestionRevisionTargets } from '../../src/host/tools/questions.js';
import { json } from '../../src/shared/json.js';
import { questionIdForCall } from '../../src/shared/question-revision.js';

const explicit = { question: 'Which storage?', type: 'exclusive', options: [{ title: 'Local', description: 'Keep it here.' }, { title: 'Remote', description: 'Use a service.' }] } as const;

function run(callId = 'call-1'): ToolRunContext {
  return { callId, signal: new AbortController().signal, agent: { id: 'session-1' }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
}

function tools(targets: QuestionRevisionTargets = { open: () => [] }) {
  // The native call is recorded before it executes, so a positive path always has an
  // owning turn; tests that need unknown ownership override it.
  const definition = questionTools({ callTurn: () => 1, ...targets }).find(candidate => candidate.name === 'decision_request');
  if (definition === undefined) throw new Error('missing decision_request');
  return definition;
}

const openTarget = (questionIds: readonly string[], questionId = questionIds[0]!, responseTurn: number | undefined = 1) => ({
  open: () => [{ roundId: 'question-round:session-1:1', questionId, questionIds, ...(responseTurn === undefined ? {} : { responseTurn }) }],
});

describe('decision_request identity', () => {
  it('documents that a question identity is accepted only for an eligible request', () => {
    expect(tools(openTarget([questionIdForCall('page-1')])).description).toContain('only in response to an eligible open revision request');
  });

  it('returns a system-generated question ID derived from the call, never the argument', async () => {
    const definition = tools();
    const value = await definition.execute({ ...explicit }, run()) as Record<string, unknown>;
    expect(value.question_id).toBe(questionIdForCall('call-1'));
    expect(value).toMatchObject({ kind: 'kanban.question-page', version: 1 });
    expect((value.page as { question: string }).question).toBe('Which storage?');
  });

  it('resolves a legacy page to the same identity from its call alone', async () => {
    const definition = tools();
    const value = await definition.execute({ question: 'Any other?', type: 'freetext' }, run('legacy-call')) as Record<string, unknown>;
    expect(value.question_id).toBe('question:legacy-call');
  });

  it('states the stable ID and the turn-ending rule in the result the model reads', async () => {
    const definition = tools();
    const value = await definition.execute(explicit, run()) as Record<string, unknown>;
    const rendered = definition.output.render?.({}, json(value)) as Array<{ type: string; text: string }>;
    expect(rendered).toEqual([{ type: 'text', text: 'Question ID: question:call-1. ALWAYS end your turn after finishing all pages or revisions.' }]);
  });
});

describe('decision_request revision', () => {
  it('replaces an open requested page and marks the result as a replacement', async () => {
    const definition = tools(openTarget([questionIdForCall('page-1'), questionIdForCall('page-2')]));
    const value = await definition.execute({ ...explicit, question_id: questionIdForCall('page-1') }, run('revision-call')) as Record<string, unknown>;
    expect(value).toEqual({ kind: 'kanban.question-page', version: 1, page: expect.objectContaining({ question: 'Which storage?' }), question_id: questionIdForCall('page-1'), replaces: questionIdForCall('page-1') });
  });

  it('lets a dependency be replaced with its own ID in the same requested round', async () => {
    const questionIds = [questionIdForCall('page-1'), questionIdForCall('page-2')];
    const definition = tools(openTarget(questionIds, questionIdForCall('page-1')));
    const value = await definition.execute({ ...explicit, question_id: questionIdForCall('page-2') }, run('dependency-call')) as Record<string, unknown>;
    expect(value).toMatchObject({ question_id: questionIdForCall('page-2'), replaces: questionIdForCall('page-2') });
  });

  it('refuses a replacement with no open request, a wrong-round page, or an unknown identity', async () => {
    const definition = tools();
    await expect(definition.execute({ ...explicit, question_id: questionIdForCall('page-1') }, run())).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
    const otherRound = tools({ open: () => [{ roundId: 'question-round:session-1:2', questionId: questionIdForCall('other'), questionIds: [questionIdForCall('other')] }] });
    await expect(otherRound.execute({ ...explicit, question_id: questionIdForCall('page-1') }, run())).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
    await expect(definition.execute({ ...explicit, question_id: '' }, run())).rejects.toMatchObject({ code: 'INVALID_QUESTION_ID' });
  });

  it('creates a page when no question ID is supplied, even with an open request', async () => {
    const definition = tools(openTarget([questionIdForCall('page-1')]));
    const value = await definition.execute({ ...explicit }, run('new-call')) as Record<string, unknown>;
    expect(value).toMatchObject({ question_id: 'question:new-call' });
    expect(value.replaces).toBeUndefined();
  });

  it('accepts a replacement only in the turn that consumes the request', async () => {
    const page = questionIdForCall('page-1');
    const owner = tools({ ...openTarget([page], page, 2), callTurn: () => 2 });
    await expect(owner.execute({ ...explicit, question_id: page }, run('revision-call'))).resolves.toMatchObject({ replaces: page });
    const otherTurn = tools({ ...openTarget([page], page, 2), callTurn: () => 3 });
    await expect(otherTurn.execute({ ...explicit, question_id: page }, run('late-call'))).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
    // Without proof of the consuming execution, a replacement is refused instead of
    // reporting a revision the projection could never publish.
    const unknown = tools({ ...openTarget([page], page, 2), callTurn: () => undefined });
    await expect(unknown.execute({ ...explicit, question_id: page }, run('unrecorded-call'))).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
    // A request that no turn has consumed is not a valid target either.
    const unconsumed = tools({ open: () => [{ roundId: 'question-round:session-1:1', questionId: page, questionIds: [page] }] });
    await expect(unconsumed.execute({ ...explicit, question_id: page }, run('pending-call'))).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
  });

  it('reads the eligible requests from the calling conversation, and only for a replacement', async () => {
    const seen: string[] = [];
    const definition = tools({ open: sessionId => { seen.push(sessionId); return []; } });
    await definition.execute(explicit, run());
    expect(seen).toEqual([]);
    await expect(definition.execute({ ...explicit, question_id: questionIdForCall('page-1') }, run())).rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_ELIGIBLE' });
    expect(seen).toEqual(['session-1']);
  });

  it('describes replacement-only semantics and the context field in the model guidance', () => {
    const description = tools().description;
    expect(description).toMatch(/stable ID/);
    expect(description).toMatch(/question_id/);
    expect(description).toMatch(/replaces that page in place/);
    expect(description).toMatch(/own question_id/);
    expect(description).toMatch(/revised explanation in that question.s context field, not in a chat answer/);
    expect(description).toMatch(/A call with a question_id is never a new page/);
    expect(description).toMatch(/ALWAYS end your turn after finishing all pages of the round/);
  });
});
