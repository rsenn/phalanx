/**
 * compact-trigger: when a conversation is big enough to compact, from the tokens the model really counted.
 *
 * ```js
 * usedTokens({ estimate: 21000, lastPrompt: 27500 })   // 27500: the model's own count is the larger
 * shouldCompact({ used: 27500, window: 32768, compactAt: 80 })   // true: 84% of the window
 * ```
 *
 *   number  estimate    characters / 2.5 of the messages (lib/agent/state.js estimateTokens)
 *   number  lastPrompt  usage.prompt of the last request of this conversation, 0 or undefined when unknown
 *
 *   returns  the larger of the two: the estimate misses the tool schemas and the system prompt, the count is stale
 *            only by the messages added since (a compaction has its own guard, 20000 chars of growth)
 */
export const usedTokens = ({ estimate = 0, lastPrompt = 0 } = {}) => Math.max(estimate, lastPrompt > 0 ? lastPrompt : 0);

/** whether `used` tokens reach compactAt percent of the window; false without a window or with compactAt 0 (off) */
export const shouldCompact = ({ used, window, compactAt }) => !!window && compactAt > 0 && used >= (window * compactAt) / 100;
