/**
 * /ledger: the tasks of the last days and what became of them.
 *
 *   /ledger            the last 7 days, all sessions
 *   /ledger 30         the last 30
 *   /ledger here       this session only
 *   /ledger here 30    both
 */
import { usageOf } from './declared.js';
import { note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { readTurns } from '../session/persist.js';
import { ledgerTasks, ledgerText } from '../session/ledger.js';

export async function cmdLedger(prompt) {
  const args = prompt.slice('/ledger'.length).trim().split(/\s+/).filter(Boolean);
  const here = args.includes('here');
  const rest = args.filter(a => a !== 'here');

  if(rest.length > 1 || (rest.length && !/^\d+$/.test(rest[0]))) return void console.log(note(usageOf('/ledger'), 'warn'));

  const days = +(rest[0] ?? 7);
  const rows = readTurns({ sinceMs: Date.now() - days * 86400e3 });

  console.log(ledgerText(ledgerTasks(here ? rows.filter(r => r.session === runtime.usageSession) : rows)));
}
