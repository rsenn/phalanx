/**
 * skipSummary - the one event line for a batch of skipped models.
 *
 * skipSummary({ providers: ['electronhub'], count: 34, ms: 90000, reason: 'every key ran out', keys: 3, back: 'in 2m' })
 * -> 'electronhub: 34 models skipped for 2 min: every key ran out (3 keys), back in 2m'
 *
 *   Array   providers  names shown (3 at most, then "+N more")
 *   number  count      models skipped
 *   number  ms         skip time
 *   string  reason     why
 *   number  keys       keys of those providers (0: not shown)
 *   string  back       when they return (empty: not shown)
 */
export function skipSummary({ providers = [], count = 0, ms = 0, reason = '', keys = 0, back = '' }) {
  const names = providers.slice(0, 3).join(', ') + (providers.length > 3 ? ` +${providers.length - 3} more` : '');
  const mins = Math.max(1, Math.ceil(ms / 60000));
  const keyText = keys > 0 ? ` (${keys} ${keys === 1 ? 'key' : 'keys'})` : '';

  return `${names || 'providers'}: ${count} ${count === 1 ? 'model' : 'models'} skipped for ${mins} min: ${reason}${keyText}${back ? `, back ${back}` : ''}`;
}
