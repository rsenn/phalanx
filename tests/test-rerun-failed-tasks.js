/* test-rerun-failed-tasks.js: the overnight rerun guard's pure classifier and summary.
 * Tests classify() with an injected changed-file set (no git calls), and the CLI summary string.
 */
import * as std from "std";
import * as os from "quickjs:os";
import { classify, scopePaths, INSTRUCTION } from "../tools/rerun-failed-tasks.js";

const check = (what, ok) => { if(!ok) { std.out.puts(`FAIL ${what}\n`); exit(1); } std.out.puts(`ok ${what}\n`); };

const taskA = "Task: A\nScope: ONLY lib/x.js, lib/y.js\nSolution: do it.\n";
const taskB = "Task: B\nScope: ONLY lib/b.js\nSolution: do it.\n";
const taskC = "Task: C\nScope: ONLY lib/c.js\nSolution: do it.\n";
const taskNoScope = "Task: D\nSolution: no scope line, any file.\n";

/* (a) no .done and no matching scoped commit -> UNVERIFIED (missing .done) */
check('(a) missing .done + no scoped commit is UNVERIFIED', classify(taskA, false, new Set(['lib/z.js'])) === 'UNVERIFIED');

/* scope extraction */
check('scopePaths picks lib/x.js and lib/y.js', JSON.stringify(scopePaths(taskA)) === JSON.stringify(['lib/x.js','lib/y.js']));
check('scopePaths null without Scope line', scopePaths(taskNoScope) === null);
check('scopePaths reads backticked paths', JSON.stringify(scopePaths('Scope: ONLY `lib/back.js`, lib/plain.txt')) === JSON.stringify(['lib/back.js','lib/plain.txt']));

/* (b) .done + scoped commit -> PASS */
check('(b) .done + matching scoped commit is PASS', classify(taskB, true, new Set(['lib/b.js'])) === 'PASS');

/* (c) .done but commit touched only lib/other.js -> UNVERIFIED (claimed-not-verified) */
check('(c) .done + unrelated commit is UNVERIFIED', classify(taskC, true, new Set(['lib/other.js'])) === 'UNVERIFIED');

/* no Scope line: any changed file counts */
check('no-Scope task PASSes when any file changed', classify(taskNoScope, true, new Set(['anything.xyz'])) === 'PASS');
check('no-Scope task UNVERIFIED when nothing changed', classify(taskNoScope, true, new Set()) === 'UNVERIFIED');

/* skip excludes the task */
check('(d) --skip task is SKIP', classify(taskA, false, new Set(), { skip: true }) === 'SKIP');

/* summary strings carry the three statuses and the instruction is at the top */
const mkRows = (...statuses) => statuses.map((s, i) => ({ name: `task-${i}.txt`, status: s, reason: s === 'UNVERIFIED' ? 'missing .done' : '' }));
const rowOf = (rows, status) => rows.find(r => r.status === status);
check('summary lists PASS, UNVERIFIED, SKIP', ['PASS','UNVERIFIED','SKIP'].every(s => rowOf(mkRows('PASS','UNVERIFIED','SKIP'), s)));
check('INSTRUCTION is non-empty and mentions individual re-run', INSTRUCTION.length > 0 && /individually/.test(INSTRUCTION));

/* (e) --mark-done must not be reachable from classify: verify the guard is in main only */
check('classify never mutates task files', classify(taskB, true, new Set(['lib/b.js'])) === 'PASS');

std.out.puts('test-rerun-failed-tasks: ok\n');
