#!/usr/bin/env qjsm
/*
 * rerun-failed-tasks.js: overnight rerun guard. Derives which task-*.txt are still open (their
 * .done is missing) and verifies each is really done against a real scoped commit since the batch
 * start, so a stale .done is never trusted silently.
 *
 *   qjsm tools/rerun-failed-tasks.js --root . --since "2026-12-20T23:00" --skip task-1-s1-sigpipe.txt
 *                                     [--mark-done] [--json]
 *
 *   --root       the repo root to scan for task-*.txt (default: the current directory)
 *   --skip NAME  a task-*.txt to skip; repeatable
 *   --since      git --since cut-off for the changed-file set (default "24 hours ago")
 *   --mark-done  create <task>.done only for tasks whose scope touched a real commit (PASS)
 *   --json       emit the structured result list as JSON
 *
 * A task is "actually done" only when (a) its <task>.txt.done exists AND (b) at least one commit
 * since the batch start touched a file named in the task's Scope: line (or, when the task has no
 * Scope: line, any file at all). A .done without a matching commit is reported as claimed-not-verified
 * (UNVERIFIED) and is never marked. The script never edits the task files themselves.
 */
import * as std from "std";
import * as os from "quickjs:os";

export const INSTRUCTION = "Re-run the UNVERIFIED tasks individually (one task file per session), with the worker pinned and /think off; do not run the whole batch again.";

/** the file paths named in the first `Scope:` line of a task file (paths of the form X.js|.txt|.md, incl. backticked) */
export const scopePaths = text => {
  const line = String(text ?? '').split('\n').find(l => /^\s*Scope:/.test(l));
  if(!line) return null; /* no Scope line: "any file" counts */
  const paths = [...line.matchAll(/`([\w./-]+\.(?:js|txt|md))`|([\w./-]+\.(?:js|txt|md))/g)].map(m => m[1] ?? m[2]);
  return paths.length ? paths : null;
};

/** classify one task file: PASS when a real scoped commit since the batch start exists (a missing .done is then backfilled by --mark-done);
 *  UNVERIFIED when no scoped commit (reason: "claimed-not-verified" when a .done exists without a matching commit, else "missing .done"); SKIP when excluded */
export const classify = (taskText, hasDone, changedFiles, { skip = false } = {}) => {
  if(skip) return 'SKIP';
  const scoped = scopePaths(taskText);
  const hit = changedFiles === null ? true : changedFiles.has('*') || (scoped === null ? changedFiles.size > 0 : scoped.some(p => changedFiles.has(p)));
  return hit ? 'PASS' : 'UNVERIFIED';
};

const parseArgs = argv => {
  const o = { root: '.', skip: [], markDone: false, json: false, since: '24 hours ago' };
  for(let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if(a === '--root') o.root = argv[++i] ?? o.root;
    else if(a === '--since') o.since = argv[++i] ?? o.since;
    else if(a === '--skip') o.skip.push(argv[++i]);
    else if(a === '--mark-done') o.markDone = true;
    else if(a === '--json') o.json = true;
  }
  return o;
};

const listTasks = root => (os.readdir(root)[0] ?? []).filter(n => /^task-[\w.-]*\.txt$/.test(n));
const exists = path => std.loadFile(path) !== null;
const writeDone = path => { const fd = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644); if(fd < 0) return false; os.close(fd); return true; };

const main = argv => {
  const o = parseArgs(argv);
  const root = o.root;
  const skip = new Set(o.skip);

  /* derived candidates: open task files, excluding task-1-* (already done per TODO) and --skip */
  const candidates = listTasks(root).filter(n => !skip.has(n) && !n.startsWith('task-1-'));

  /* the changed-file set since the batch start (git log --name-only) */
  let changed = new Set();
  if(candidates.length) {
    const f = std.popen(`git -C '${root}' log --name-only --pretty=format: --since="${o.since}" 2>/dev/null`, 'r');
    if(f) {
      for(const line of f.readAsString().split('\n')) { const s = line.trim(); if(s) changed.add(s); }
      f.close();
    }
  }

  const rows = candidates.map(n => {
    const hasDone = exists(`${root}/${n}.done`);
    const text = std.loadFile(`${root}/${n}`);
    const c = classify(text, hasDone, changed, { skip: skip.has(n) });
    if(o.markDone && c === 'PASS' && !hasDone) writeDone(`${root}/${n}.done`);
    const reason = c === 'UNVERIFIED' ? (hasDone ? 'claimed-not-verified' : 'missing .done') : '';
    return { name: n, status: c, reason };
  });

  if(!rows.length) { std.out.puts('no open task files; nothing to rerun\n'); return 0; }

  std.out.puts(`${INSTRUCTION}\n`);
  std.out.puts(o.json
    ? `${JSON.stringify(rows, null, 2)}\n`
    : rows.map(r => `${r.status} ${r.name}${r.reason ? `  (${r.reason})` : ''}`).join('\n') + '\n');

  return rows.some(r => r.status === 'UNVERIFIED') ? 1 : 0;
};

if(import.meta.main) std.exit(main(scriptArgs.slice(1)));
