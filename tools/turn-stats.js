#!/usr/bin/env qjsm
/**
 * turn-stats: what turns.jsonl says per model (the ground truth of finished turns, doc/17_ARCHITECTURE.md "Turn outcomes").
 *
 *   qjsm tools/turn-stats.js [--days N] [--since DATE] [--agents] [--guards] [--json]
 *
 * --days N, --since DATE  the window (as in usage-baseline.js)
 * --agents                include the runs of sub-agents
 * --guards                the guard scoreboard: fired, edit within 6 calls
 * --json                  the numbers as JSON
 */
import { out as stdout, exit } from 'std';
import { readTurns } from '../lib/session/persist.js';
import { sinceMs } from '../lib/session/usage-baseline.js';
import { turnStats, turnStatsText, guardStats, guardStatsText } from '../lib/session/turn-stats.js';

const args = scriptArgs.slice(1);
let days = 0, since = '', agents = false, guards = false, json = false;

for(let i = 0; i < args.length; i++) {
  if(args[i] === '--days') days = +args[++i];
  else if(args[i] === '--since') since = args[++i];
  else if(args[i] === '--agents') agents = true;
  else if(args[i] === '--json') json = true;
  else if(args[i] === '--guards') guards = true;
}

const from = sinceMs({ days, since });
if(Number.isNaN(from)) {
  console.log(`--since: not a date: ${since}`);
  exit(1);
}

const rows = readTurns({ sinceMs: from });
const stats = guards ? guardStats(rows) : turnStats(rows, { agents });
stdout.puts(`${json ? JSON.stringify(stats, null, 1) : `${rows.filter(r => !r.type).length} turns, ${rows.filter(r => r.type === 'undo').length} undos\n${guards ? guardStatsText(stats) : turnStatsText(stats)}`}\n`);
