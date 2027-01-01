/**
 * A reply that was cut off mid-stream continues instead of starting over (doc/17_ARCHITECTURE.md "Mid-stream failure").
 *
 *   withContinuation(messages, 'The answer is')   // messages + assistant partial + CONTINUE_PROMPT, for one request
 *   isCutConnection(err)                          // "dropped after 18000 ms, 347000 bytes received"
 *   shouldAskAgain(err, { asked, spent, budget }) // one more try on the same route after a cut connection
 *   discardNote(err)                              // what to say before a retry drops a printed partial
 */

import { assistantMessage, userMessage } from '../data/message.js';

/** sent after the partial answer */
export const CONTINUE_PROMPT = 'Your previous reply was cut off by an error. Continue exactly where it stopped, without repeating anything and without any introduction.';

/**
 * The conversation for the request that continues `partial`: a copy, `messages` itself is not changed
 * (the two added messages are never part of the history).
 *
 * @param {object[]} messages
 * @param {string} [partial] the answer text already shown, none: the messages as they are
 */
export const withContinuation = (messages, partial) => (partial ? [...messages, assistantMessage(partial), userMessage(CONTINUE_PROMPT)] : messages);

/** the connection died in the middle of the body (lib/lws/protocols.js onClientHttpDropProtocol) */
export const isCutConnection = err => /^dropped after \d+ ms/.test(String(err?.message ?? ''));

/**
 * A cut connection is asked once more on the same route, not past the token budget.
 *
 * @param {{asked: boolean, spent: number, budget: number}} s  asked: this round already did; budget 0 = none
 */
export const shouldAskAgain = (err, { asked, spent, budget }) => !asked && isCutConnection(err) && !(budget > 0 && spent >= budget);

/**
 * A server error frame (`err.status`) is not a cut reply: its partial is not continued, the retry starts over,
 * and the user has to be told that the text already on screen does not count.
 *
 *   returns  the note to print before such a retry, null when nothing printed is dropped
 */
export const discardNote = err => (err?.partial && err.status ? `the reply above was cut by an error of the server (HTTP ${err.status}): it is dropped and the question is asked again` : null);
