import type { Context } from '@deepseek-ai/cordis';
import { boundContextSummary, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { answeredRoundIdOf } from '../shared/question-answer-request.js';
import { questionRevisionRequestOf, type QuestionRevisionRequest } from '../shared/question-revision.js';
import type { QuestionRound } from '../shared/types.js';
import { registerPreStepInjection } from './pre-step-injection.js';

/** Durable source kind that marks the open-round notice injected before a step. */
export const QUESTION_NOTICE_SOURCE_KIND = 'question-notice';

/** Producer marker of the model-facing reminder that question rounds are still open. */
export interface KanbanQuestionNoticeSource {
  readonly kind: 'question-notice';
  /** One-off account the host shows on the collapsed context row. */
  readonly form: 'notice';
  readonly summary: string;
  /** The rounds the notice names; the transcript never carries it as the person's reply. */
  readonly roundIds: readonly string[];
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'question-notice': KanbanQuestionNoticeSource;
  }
}

/** The most rounds one notice names; a longer stack is summarized instead of listed. */
export const NOTICE_MAX_ROUNDS = 5;
/** The most question identities a revision notice names; a longer round is summarized. */

/** The longest one question may be in a notice line. */
const NOTICE_MAX_QUESTION = 160;
/** The longest one round's line may be, so a stack of long questions stays bounded. */
const NOTICE_MAX_LINE = 240;

function clip(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= limit ? clean : clean.slice(0, limit - 3) + '...';
}

/** No round of the conversation is excluded from the notice. */
const NOTHING_ANSWERED: ReadonlySet<string> = new Set();

/**
 * The rounds an open-round notice may name: every round of the conversation that is
 * neither retired nor answered by the step that is entering.
 *
 * Exclusion happens before the notice is formatted or bounded, so an answered round
 * neither occupies a line nor counts toward the overflow total.
 */
export function noticeRounds(rounds: readonly QuestionRound[], answeredInStep: ReadonlySet<string>): readonly QuestionRound[] {
  return rounds.filter(round => !round.answered && round.pages.length > 0 && !answeredInStep.has(round.id));
}

/**
 * The exact round identities the entering step's own human messages say a form answered.
 *
 * Only a recognized human prompt carries a submission identity. A notice, a runtime
 * context message, or any other host injection never suppresses a reminder about a round
 * it did not answer, and an identity naming another conversation's round can never match
 * this conversation's projection.
 */
export function answeredRoundIdsInStep(messages: readonly unknown[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) continue;
    const source = (message as { source?: unknown }).source;
    if (typeof source !== 'object' || source === null) continue;
    const { kind, rpcId } = source as { kind?: unknown; rpcId?: unknown };
    if (kind !== 'user') continue;
    const roundId = answeredRoundIdOf(rpcId);
    if (roundId !== undefined) ids.add(roundId);
  }
  return ids;
}

/**
 * The revision request the entering step carries, if any.
 *
 * A request is an ordinary human prompt whose identity names the round and the page to
 * revise. Only that recognized identity counts: prose that resembles a request never does.
 */
export function revisionRequestInStep(messages: readonly unknown[]): QuestionRevisionRequest | undefined {
  let found: QuestionRevisionRequest | undefined;
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) continue;
    const source = (message as { source?: unknown }).source;
    if (typeof source !== 'object' || source === null) continue;
    const { kind, rpcId } = source as { kind?: unknown; rpcId?: unknown };
    if (kind !== 'user') continue;
    const request = questionRevisionRequestOf(rpcId);
    if (request !== undefined) found = request;
  }
  return found;
}

/**
 * The guidance a step that must replace a requested question receives instead of the
 * duplicate rule.
 *
 * The requested ID is always present and exact: it is the one identity the agent must call,
 * so it is never abbreviated or pushed out by the page cap. Other same-round references fill
 * the remaining slots, and the round's remaining count is stated.
 */
function revisionGuidance(round: QuestionRound, request: QuestionRevisionRequest): string | undefined {
  const pages = [...round.pages].sort((left, right) => left.sequence - right.sequence || left.callId.localeCompare(right.callId));
  const requested = pages.findIndex(page => page.questionId === request.questionId);
  if (requested < 0) return undefined;
  // Every same-round ID is listed: a dependent legacy page outside a display window would
  // have no other model-visible identity, and the five-round cap bounds the other rounds.
  const references = [
    { page: pages[requested]!, index: requested },
    ...pages.flatMap((page, index) => index === requested ? [] : [{ page, index }]),
  ].map(entry => (entry.index + 1) + '. ' + entry.page.questionId).join(' | ');
  return [
    'The person asked to revise question ' + (requested + 1) + ' of an open round: ' + clip(pages[requested]!.page.question, NOTICE_MAX_QUESTION),
    'The requested page ID is ' + pages[requested]!.questionId + '. Question IDs in that round: ' + references,
    'Replace the requested question by calling this tool with its question ID and the revised content; revise another question of that round only when it genuinely depends on the change, using its own question ID. Put the revised explanation in the question context field, not in a chat answer. Do not ask the requested question again, and do not change unrelated pages or other rounds.',
  ].join('\n');
}

/**
 * The rounds one notice names, in the order the text names them.
 *
 * The requested round counts inside the same five-round budget as every other round, and
 * this list is the metadata source: the text and the recorded identities cannot disagree.
 */
export function shownNoticeRounds(rounds: readonly QuestionRound[], request?: QuestionRevisionRequest): readonly QuestionRound[] {
  const plan = noticePlan(rounds, request);
  return plan.requested === undefined ? plan.open.slice(0, NOTICE_MAX_ROUNDS) : [plan.requested, ...plan.open.slice(0, NOTICE_MAX_ROUNDS - 1)];
}

interface NoticePlan {
  readonly guidance: string | undefined;
  readonly requested: QuestionRound | undefined;
  readonly open: readonly QuestionRound[];
}

function noticePlan(rounds: readonly QuestionRound[], request?: QuestionRevisionRequest): NoticePlan {
  const requested = request === undefined ? undefined : rounds.find(round => round.id === request.roundId);
  const guidance = requested === undefined ? undefined : revisionGuidance(requested, request!);
  // A request the notice cannot explain is not special: its round keeps the ordinary line.
  const effective = guidance === undefined ? undefined : requested;
  return { guidance, requested: effective, open: noticeRounds(rounds, NOTHING_ANSWERED).filter(round => round.id !== effective?.id) };
}

/**
 * What the agent is told about the conversation's unanswered rounds.
 *
 * The transcript already carries the pages the agent asked for; this notice only names
 * the rounds that are still open, so the agent can avoid repeating them. A step handling a
 * revision request gets replacement guidance for that round instead of the duplicate
 * rule, while every other round keeps the normal reminder. The notice is bounded in
 * rounds and characters, and it never states or invents an answer.
 *
 * @param rounds - the conversation's open rounds.
 * @param request - the revision request the entering step carries, when it carries one.
 */
export function openRoundNotice(rounds: readonly QuestionRound[], request?: QuestionRevisionRequest): string | undefined {
  const plan = noticePlan(rounds, request);
  const { guidance, requested, open } = plan;
  const budget = requested === undefined ? NOTICE_MAX_ROUNDS : NOTICE_MAX_ROUNDS - 1;
  const parts: string[] = [];
  if (guidance !== undefined) parts.push(guidance);
  if (open.length > 0) {
    const shown = open.slice(0, budget);
    const lines = shown.map((round, index) => {
      const pages = [...round.pages].sort((left, right) => left.sequence - right.sequence || left.callId.localeCompare(right.callId));
      const questions = pages.map(page => clip(page.page.question, NOTICE_MAX_QUESTION)).join(' | ');
      const count = pages.length === 1 ? '1 page' : pages.length + ' pages';
      return clip('Round ' + (index + 1) + ' (' + count + '): ' + questions, NOTICE_MAX_LINE);
    });
    if (open.length > shown.length) lines.push((open.length - shown.length) + ' more unanswered rounds are open.');
    parts.push([
      'Open question rounds in this conversation: the person has not answered them yet.',
      ...lines,
      'Do not ask these questions again; wait for the answer, and build on it when it arrives.',
    ].join('\n'));
  }
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

export interface QuestionNoticeOptions {
  /** The conversation's rounds, as its question projection currently holds them. */
  rounds(sessionId: string): readonly QuestionRound[];
}

/**
 * Tell the agent, before a step, which question rounds of its conversation are still
 * open. The notice goes before the step's own messages and carries a host source, so the
 * question projection never counts it as the person's reply and no round is retired by it.
 */
export function registerQuestionNotice(ctx: Context, options: QuestionNoticeOptions): () => void {
  return registerPreStepInjection(ctx, {
    async select({ agent, messages, signal }) {
      if (signal.aborted) return undefined;
      // A reply the step already carries has answered its round, whether or not the
      // durable retirement has been recorded yet.
      const rounds = noticeRounds(options.rounds(agent.id), answeredRoundIdsInStep(messages));
      const request = revisionRequestInStep(messages);
      const text = openRoundNotice(rounds, request);
      if (text === undefined) return undefined;
      const named = shownNoticeRounds(rounds, request);
      const source: KanbanQuestionNoticeSource = {
        kind: QUESTION_NOTICE_SOURCE_KIND,
        form: 'notice',
        summary: boundContextSummary('Open questions'),
        // Only the rounds the text names, so a long stack cannot flood the recorded context.
        roundIds: named.map(round => round.id),
      };
      const message: UserMessage = createUserMessage({ content: [{ type: 'text', text }], source });
      return message;
    },
  });
}
