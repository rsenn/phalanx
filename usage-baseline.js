#!/usr/bin/env qjsm
/**
 * usage-baseline: the numbers of usage.jsonl (the requests of every session, ~/.cache/phalanx/) that the health,
 * exploration and failover changes are measured against, see doc/16_HEALTH-EXPERIMENTS.md.
 *
 *   qjsm usage-baseline.js [--days N] [--since DATE] [--origin URL] [--retries [N]] [--json]
 *
 * --days N     only the last N days (default: all rows)
 * --since DATE only the rows from then on, e.g. 2026-12-05 or '2026-12-05 14:30' (local time); with --days the later wins
 * --origin URL only the rows of one gateway, e.g. http://localhost:3001
 * --retries [N] list the turns that needed N or more tries of a round (default 2) instead of the tables
 * --json       the numbers as JSON instead of the tables
 */
import { exit, out as stdout } from 'std';
import { readUsage } from './lib/session/persist.js';
import { baseline, baselineText, retryTurns, sinceMs } from './lib/session/usage-baseline.js';

const args = scriptArgs.slice(1);
let days = 0, retries = 0, since = '', origin, json = false;

for(let i = 0; i < args.length; i++) {
  if(args[i] === '--days') days = +args[++i];
  else if(args[i] === '--since') since = args[++i];
  else if(args[i] === '--retries') retries = /^\d+$/.test(args[i + 1] ?? '') ? +args[++i] : 2;
  else if(args[i] === '--origin') origin = args[++i];
  else if(args[i] === '--json') json = true;
}

const from = sinceMs({ days, since });
if(Number.isNaN(from)) {
  console.log(`--since: not a date: ${since}`);
  exit(1);
}

const rows = readUsage({ origin, sinceMs: from });
if(retries) {
  const list = retryTurns(rows, retries);
  stdout.puts(json ? `${JSON.stringify(list, null, 1)}\n` : `${list.length} turns with ${retries}+ tries\n${list.map(t => `${new Date(t.at).toISOString().slice(0, 16)}  ${t.session}  ${t.tries} tries ${t.ok ? 'ok' : 'FAILED'}  ${t.models.join(' > ')}  ${t.errors.join(', ')}`).join('\n')}\n`);
  exit(0);
}

const b = baseline(rows);
stdout.puts(`${json ? JSON.stringify(b, null, 1) : baselineText(b)}\n`);
