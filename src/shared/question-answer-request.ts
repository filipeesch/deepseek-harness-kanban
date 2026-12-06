/**
 * The native prompt request ID that carries one submitted question round.
 *
 * The dock submits an answer as an ordinary human prompt, so the host records that
 * prompt's request ID on the message source it admits. The identity therefore travels
 * with the reply itself, which lets the pre-step notice recognize the rounds the
 * entering step already answers even while durable retirement is still pending. It is a
 * correlation key only: it never authorizes a retirement, and it never reaches the
 * model-facing reply text.
 */

/** Namespace and format version of the request IDs this plugin mints. */
export const QUESTION_ANSWER_REQUEST_PREFIX = 'kanban.question-answer.v1:';

/** Separator between the encoded round identity and the submission nonce; encodeURIComponent never emits it. */
const SEPARATOR = ':';

/** How many random bytes one submission nonce carries; fixed by the format version above. */
const NONCE_BYTES = 8;

/** The exact nonce shape this version mints, so a foreign or truncated identity is not read as one of ours. */
const NONCE_PATTERN = /^[0-9a-f]{16}$/;

/**
 * The request ID one form submission carries, naming the round it answers.
 *
 * The round identity is percent-encoded, so a round ID that itself contains the
 * separator still decodes whole. The nonce keeps two submissions of the same round from
 * coalescing under native prompt deduplication.
 *
 * @param roundId - the submitted round's identity.
 * @param nonce - a fresh nonce from {@link questionAnswerNonce}.
 * @returns the request ID to hand to the native prompt.
 */
export function questionAnswerRequestId(roundId: string, nonce: string): string {
  return QUESTION_ANSWER_REQUEST_PREFIX + encodeURIComponent(roundId) + SEPARATOR + nonce;
}

/**
 * A fresh submission nonce.
 *
 * @returns 16 lowercase hexadecimal characters from the platform's random source.
 */
export function questionAnswerNonce(): string {
  const bytes = new Uint8Array(NONCE_BYTES);
  const source = globalThis.crypto;
  if (typeof source?.getRandomValues === 'function') source.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The round identity one request ID names.
 *
 * @param requestId - a message source's request identity, of any shape.
 * @returns the round identity, or undefined when the identity is malformed or was not
 * minted by this plugin.
 */
export function answeredRoundIdOf(requestId: unknown): string | undefined {
  if (typeof requestId !== 'string' || !requestId.startsWith(QUESTION_ANSWER_REQUEST_PREFIX)) return undefined;
  const rest = requestId.slice(QUESTION_ANSWER_REQUEST_PREFIX.length);
  const at = rest.indexOf(SEPARATOR);
  if (at <= 0) return undefined;
  if (!NONCE_PATTERN.test(rest.slice(at + 1))) return undefined;
  let roundId: string;
  try { roundId = decodeURIComponent(rest.slice(0, at)); } catch { return undefined; }
  return roundId === '' ? undefined : roundId;
}
