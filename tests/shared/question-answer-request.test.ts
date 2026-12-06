import { describe, expect, it } from 'vitest';
import { answeredRoundIdOf, questionAnswerNonce, questionAnswerRequestId } from '../../src/shared/question-answer-request.js';

const NONCE = '0123456789abcdef';

describe('question answer request identity', () => {
  it('round-trips a round identity that contains the separator', () => {
    const roundId = 'question-round:session:with:colons:7';
    expect(answeredRoundIdOf(questionAnswerRequestId(roundId, NONCE))).toBe(roundId);
  });

  it('keeps an encoded round identity whole when it ends in a percent-encoded character', () => {
    // Percent-encoding is what makes the separator unambiguous; a round ID that would
    // otherwise split differently must still decode to exactly itself.
    for (const roundId of ['round.', 'round%3A1', 'round:1.', 'a b/c:d']) {
      expect(answeredRoundIdOf(questionAnswerRequestId(roundId, NONCE))).toBe(roundId);
    }
  });

  it('mints a fixed-width random nonce per call', () => {
    const first = questionAnswerNonce();
    expect(first).toMatch(/^[0-9a-f]{16}$/u);
    expect(questionAnswerNonce()).toMatch(/^[0-9a-f]{16}$/u);
  });

  it('ignores an identity this plugin did not mint', () => {
    const minted = questionAnswerRequestId('round-1', NONCE);
    for (const value of [
      undefined,
      null,
      7,
      {},
      '',
      'round-1',
      'other.v1:' + encodeURIComponent('round-1') + ':' + NONCE,
      // A foreign prefix that merely contains ours.
      'x' + minted,
      minted.slice(0, minted.length - 16),
      minted.slice(0, minted.length - 1) + 'Z',
      questionAnswerRequestId('', NONCE),
    ]) {
      expect(answeredRoundIdOf(value)).toBeUndefined();
    }
  });

  it('mints a distinct identity for every submission of the same round', () => {
    const first = questionAnswerRequestId('round-1', questionAnswerNonce());
    const second = questionAnswerRequestId('round-1', questionAnswerNonce());
    expect(first).not.toBe(second);
    expect(answeredRoundIdOf(first)).toBe('round-1');
    expect(answeredRoundIdOf(second)).toBe('round-1');
  });
});
