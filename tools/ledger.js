#!/usr/bin/env qjsm
/**
 * ledger: what became of each task in turns.jsonl (doc/17_ARCHITECTURE.md
 * "Checked or not, tasks, /ledger").
 *
 *   qjsm tools/ledger.js [--days N] [--since DATE] [--session NAME]
 *                        [--rows N] [--json]
 *
 * --days N, --since DATE  the window, as in usage-baseline.js
 * --session NAME          one session only
 * --rows N                tasks listed, 20 when not given
 * --json                  every task as JSON
 */
import { out as stdout, exit } from 'std';
import { readTurns } from '../lib/session/persist.js';
import { sinceMs } from '../lib/session/usage-baseline.js';
import { ledgerTasks, ledgerText } from '../lib/session/ledger.js';

const args = scriptArgs.slice(1);
let days = 0, since = '', session = '', rows = 20, json = false;

for(let i = 0; i < args.length; i++) {
  if(args[i] === '--days') days = +args[++i];
  else if(args[i] === '--since') since = args[++i];
  else if(args[i] === '--session') session = args[++i];
  else if(args[i] === '--rows') rows = +args[++i];
  else if(args[i] === '--json') json = true;
}

const from = sinceMs({ days, since });

if(Number.isNaN(from)) {
  console.log(`--since: not a date: ${since}`);
  exit(1);
}

const all = readTurns({ sinceMs: from });
const tasks = ledgerTasks(session ? all.filter(r => r.session === session) : all);

stdout.puts(`${json ? JSON.stringify(tasks, null, 1) : ledgerText(tasks, { rows })}\n`);
