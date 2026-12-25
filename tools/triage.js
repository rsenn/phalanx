#!/usr/bin/env qjsm
/*
 * triage.js: raids the phalanx session caches (<cache>/sessions/<key>/ and <cache>/usage.jsonl) and reports,
 * per model family (agnes, nemotron-3-ultra), the clean turnarounds against the problematic ones, with `grep -C N`
 * slices of the incidents and one clean baseline per model, as a bounded handoff for Claude or Gemini.
 *
 *   qjsm tools/triage.js [--cache DIR]... [--family agnes|nemotron-3-ultra|NAME]... [--all]
 *                               [--model SUBSTR] [--session SUBSTR] [-C N | --context N]
 *                               [--min-edits N] [--max-edits N] [--sort edits|-edits|score]
 *                               [--target claude|gemini] [--max-chars N] [--incidents N] [-i] [REGEX...]
 *
 *   --cache     a phalanx cache directory (default $XDG_CACHE_HOME/phalanx or ~/.cache/phalanx); repeatable
 *   --family    keep only that family (default: agnes and nemotron-3-ultra); --all adds every other model as "other"
 *   --context   lines before and after an incident, like grep -C (default 3)
 *   --max-chars size of the report (default 14000); -1, 0 or a word such as unlimited: no limit
 *   --tools     all (default) or a comma list (run_command,grep,read_file): only marks of those tools' calls, only
 *               turnarounds that called one, and only those tools' rows of shell.jsonl (the shell diagnostics)
 *   REGEX       every non-option argument: only failed tool calls whose name + arguments match one of them
 *               (-i: ignore case), e.g. 'run_command.*shish'; -- ends the options
 *
 * A turnaround is one user request up to the next. It is problematic when it shows: an interrupt (Ctrl-C), a harness
 * nudge, a stop gate, a tool/command/file error, a no-op edit, identical or overlapping tool calls, more than 3
 * read-only rounds in a row without a change, or a tool/command output over 4 KB. Dirs named tmp.* are skipped.
 * Every shell a tool ran (run_command, grep, background shells) that exited non-zero or printed a diagnostic (command not
 * found, syntax error, permission, ...) is a row of <session>/shell.jsonl (lib/shell-record.js); the report lists them
 * under "Shell diagnostics". Method and findings: doc/12_TRIAGE.md.
 */
import * as std from "std";
import * as os from "quickjs:os";

const NUDGE_START = "You have not changed anything yet";
const SCAN_START = "(automatic project scan";
const BIG_OUTPUT = 4096;
const READ_STREAK = 3;
const WRITE_TOOLS = new Set(["write_file", "edit_file", "insert_above", "for_each", "shell_splice"]);
const READ_TOOLS = new Set(["read_file", "list_directory", "grep", "shell_parse"]);
const FAMILIES = [
  ["agnes", /agnes/i],
  ["nemotron-3-ultra", /nemotron-3-ultra/i],
];
/* doubt, discovery and re-decision phrasing in assistant prose */
const RUMINATION = /didn'?t expect|turns? out|on closer inspection|not (?:entirely |quite )?sure|re-?think|second thoughts?|let me (?:double[- ]check|re-?consider|reconsider)|before making (?:any )?changes|wait,|actually,|hmm/i;

const SEVERITY = {
  interrupted: 5,
  "stop-gate": 5,
  nudge: 4,
  "noop-edit": 4,
  "read-only-streak": 4,
  rumination: 3,
  "token-spike": 4,
  duplicate: 3,
  overlap: 3,
  "tool-error": 3,
  timeout: 3,
  "write-exists": 3,
  "big-output": 2,
  "too-large": 2,
  "not-found": 2,
  "cmd-fail": 1,
};

/* ---- arguments ---- */

const args = scriptArgs.slice(1);
const opt = {
  caches: [],
  families: [],
  all: false,
  patterns: [],
  ignoreCase: false,
  model: "",
  session: "",
  context: 3,
  target: "claude",
  maxChars: 14000,
  incidents: 3,
  minEdits: 0,
  maxEdits: Infinity,
  sort: "score",
};

for(let i = 0; i < args.length; i++) {
  const a = args[i];
  const val = () => args[++i] ?? usage(`${a} needs a value`);

  if(a === "--all") opt.all = true;
  else if(a === "--cache") opt.caches.push(val());
  else if(a === "--family") opt.families.push(val());
  else if(a === "--model") opt.model = val();
  else if(a === "--session") opt.session = val();
  else if(a === "--tools") {
    const v = val().split(",").map(x => x.trim()).filter(Boolean);
    opt.tools = v.length && !v.includes("all") ? new Set(v) : null;
  }
  else if(a === "--since") opt.since = Date.parse(val()) || usage("--since needs a date such as 2026-12-09 or 2026-12-09T14:00");
  else if(a === "--build") opt.build = val();
  else if(a === "-C" || a === "--context") opt.context = Math.max(0, +val() || 0);
  else if(a === "--target") opt.target = val();
  else if(a === "--max-chars") {
    const n = Number(val());
    opt.maxChars = n > 0 ? n : Infinity; // -1, 0 or any non-number: no limit
  } else if(a === "--json") opt.json = true;
  else if(a === "-i" || a === "--ignore-case") opt.ignoreCase = true;
  else if(a === "--min-edits") opt.minEdits = Math.max(0, +val() || 0);
  else if(a === "--max-edits") opt.maxEdits = Math.max(0, +val());
  else if(a === "--sort") opt.sort = ["edits", "-edits", "score", "recent"].includes(args[i + 1]) ? val() : usage("--sort is edits, -edits, score or recent");
  else if(a === "--incidents") opt.incidents = Math.max(1, +val() || 3);
  else if(a === "-h" || a === "--help") usage();
  else if(a === "--") {
    opt.patterns.push(...args.slice(i + 1));
    break;
  } else if(a.startsWith("-") && a !== "-") usage(`unknown option ${a}`);
  else opt.patterns.push(a);
}

function usage(msg) {
  if(msg) std.err.puts(`triage: ${msg}\n\n`);
  std.out.puts(`usage: qjsm tools/triage.js [options]

Clean against problematic turnarounds of the phalanx session caches, per model family, as a bounded handoff report.

  --cache DIR         a phalanx cache directory (default $XDG_CACHE_HOME/phalanx or ~/.cache/phalanx); repeatable
  --family NAME       only that family (default: agnes and nemotron-3-ultra); repeatable
  --all               every other model too, as "other"
  --model SUBSTR      only sessions that used a model with this in its name
  --since DATE        only turnarounds that started at or after DATE (2026-12-09, 2026-12-09T14:00)
  --build HASH        only turnarounds whose requests carry this build id (prefix; usage rows since 2026-12-09)
  --tools LIST        all (default) or tool names, comma separated (run_command,grep,write_file,read_file,...): only the
                      marks and shell diagnostics of those tools' calls
  --session SUBSTR    only sessions with this in their key or name
  -C N, --context N   lines before and after an incident, like grep -C (default 3)
  --min-edits N       only sessions with at least N edits (calls of write_file, edit_file, insert_above, for_each, shell_splice)
  --max-edits N       only sessions with at most N edits (0: sessions that changed nothing)
  --sort ORDER        edits (most edits first), -edits (fewest first), recent (newest first) or score (worst first, default): incidents and sessions
  --incidents N       incidents shown per model (default 3)
  --target T          claude (markdown) or gemini (plain text), default claude
  --max-chars N       size of the report (default 14000); -1, 0 or any non-number (unlimited): no limit
  REGEX...            only failed tool calls whose name + arguments match one of the regexes (all families, one failure is enough)
                      the text tested is NAME {json args}: 'run_command.*shish' is the failed shish shell calls
                      (from /triage the words split at spaces: use no spaces in a regex there)
  -i, --ignore-case   ignore case in the regexes
  --                  the rest are regexes, even if they start with a dash
  --json              the incidents and the table as JSON (for /triage handoff)
  -h, --help          this text

Method and findings: doc/12_TRIAGE.md
`);
  std.exit(msg ? 2 : 0);
}

if(!["claude", "gemini"].includes(opt.target)) usage("--target is claude or gemini");

for(const p of opt.patterns) {
  try {
    new RegExp(p);
  } catch(e) {
    usage(`bad regular expression ${p}: ${e.message}`);
  }
}

opt.re = opt.patterns.length ? new RegExp(opt.patterns.map(p => `(?:${p})`).join("|"), opt.ignoreCase ? "i" : "") : null;

const home = std.getenv("HOME");
if(!opt.caches.length) opt.caches.push(`${std.getenv("XDG_CACHE_HOME") || `${home}/.cache`}/phalanx`);

/* ---- helpers ---- */

const readJson = file => {
  try {
    return JSON.parse(std.loadFile(file));
  } catch(e) {
    return null;
  }
};
const ls = dir => (os.readdir(dir)[0] ?? []).filter(n => n !== "." && n !== "..");
const shortHome = p => p.replace(home, "~");
const text = c => (typeof c === "string" ? c : JSON.stringify(c ?? ""));
const norm = s => text(s).replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const fmtK = n => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "-");
const isRealUser = m => m.role === "user" && !text(m.content).startsWith(SCAN_START) && !text(m.content).startsWith(NUDGE_START);
const familyOf = name => FAMILIES.find(([, re]) => re.test(String(name ?? "")))?.[0] ?? null;
const callText = tc => `${tc.name} ${JSON.stringify(tc.args ?? {})}`;
const LINE = opt.target === "gemini" ? 150 : 200;

function logPrompts(file) {
  const out = [];
  for(const m of (std.loadFile(file) ?? "").matchAll(/^\[(\d{4}-[^\]]+)\] YOU: (.*)$/gm)) out.push({ at: Date.parse(m[1]), text: m[2].trim() });
  return out;
}

/* the rows of a session's shell.jsonl (lib/shell-record.js), [] when there is none */
function shellRows(file) {
  const out = [];
  for(const line of (std.loadFile(file) ?? "").split("\n")) {
    if(!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch(e) {}
  }
  return out;
}

const callName = hay => (hay ?? "").split(" ", 1)[0];

/* a tool result: which kinds of trouble it shows */
function toolKinds(m) {
  const c = text(m.content);
  const k = [];

  if(/^error/i.test(c)) k.push(/identical/.test(c) ? "noop-edit" : /already exists/.test(c) ? "write-exists" : /already made this exact|repeating it will not/.test(c) ? "duplicate" : "tool-error");
  if(/^\(not found/.test(c)) k.push("not-found");
  if(/too large/.test(c.slice(0, 120))) k.push("too-large");
  if(/^\(cached result from earlier/.test(c)) k.push("duplicate");
  if(/timed out/.test(c.slice(0, 80))) k.push("timeout");

  const ex = /^\(exit (\d+)/.exec(c);
  if(ex && +ex[1] !== 0 && !/timed out/.test(c.slice(0, 80))) k.push("cmd-fail");
  return k;
}

/* ---- load: sessions of every cache -> turnarounds ---- */

const turns = [];
let nSessions = 0;
let nTurnsAll = 0;
let nSkippedSince = 0;
let nSkippedBuild = 0;

for(const cache of opt.caches) {
  const usageBy = new Map();
  for(const line of (std.loadFile(`${cache}/usage.jsonl`) ?? "").split("\n")) {
    if(!line) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch(e) {
      continue;
    }
    if(!usageBy.has(r.session)) usageBy.set(r.session, []);
    usageBy.get(r.session).push(r);
  }

  for(const key of ls(`${cache}/sessions`)) {
    if(/^tmp\./.test(key)) continue;

    const dir = `${cache}/sessions/${key}`;
    const conv = readJson(`${dir}/session.json`);
    const state = readJson(`${dir}/state.json`) ?? {};
    if(!conv?.messages) continue;

    const rows = usageBy.get(key) ?? usageBy.get(state.name) ?? [];
    const names = [state.model, ...rows.map(r => r.model), ...rows.map(r => r.routedVia)].filter(Boolean);
    const hay = `${key} ${state.name ?? ""} ${names.join(" ")}`.toLowerCase();

    if(opt.model && !hay.includes(opt.model.toLowerCase())) continue;
    if(opt.session && !`${key} ${state.name ?? ""}`.toLowerCase().includes(opt.session.toLowerCase())) continue;

    nSessions++;
    const s = { key, dir, cache, state, messages: conv.messages, rows, prompts: logPrompts(`${dir}/session.log`), shell: shellRows(`${dir}/shell.jsonl`) };
    const ms = s.messages;
    const starts = ms.map((m, i) => (isRealUser(m) ? i : -1)).filter(i => i >= 0);
    let cursor = 0;

    starts.forEach((a, n) => {
      const b = n + 1 < starts.length ? starts[n + 1] : ms.length;
      const t = { s, n: n + 1, a, b, prompt: norm(ms[a].content), kinds: new Map(), marks: [], rounds: 0, calls: 0, writes: 0, reads: 0, firstAction: null, spill: 0, rows: [] };
      const sigs = new Map();
      const ranges = new Map();
      let streak = 0;
      let streakFlagged = false;

      for(let i = a + 1; i < b; i++) {
        const m = ms[i];

        if(m.role === "assistant") {
          t.rounds++;
          const calls = m.toolCalls ?? [];
          const prose = text(m.content);
          const rm = prose.match(RUMINATION);
          if(rm) t.marks.push({ i, kind: "rumination", note: `"${clip(norm(prose.slice(Math.max(0, rm.index - 20))), 60)}"` });
          const onlyReads = calls.length > 0 && calls.every(tc => READ_TOOLS.has(tc.name));
          const writes = calls.some(tc => WRITE_TOOLS.has(tc.name));

          for(const tc of calls) {
            t.calls++;
            if(WRITE_TOOLS.has(tc.name)) {
              t.writes++;
              if(t.firstAction === null) t.firstAction = t.rounds;
            } else if(READ_TOOLS.has(tc.name)) t.reads++;

            const sig = tc.name + JSON.stringify(tc.args ?? {});
            const dup = sigs.has(sig) && !WRITE_TOOLS.has(tc.name);
            if(dup) t.marks.push({ i, kind: "duplicate", note: `${tc.name} repeated (first at #${sigs.get(sig)})`, hay: callText(tc) });
            else sigs.set(sig, i);

            /* a write invalidates the pre-write run_command/read_file sigs, so a post-edit verification re-run isn't flagged as a duplicate */
            if(WRITE_TOOLS.has(tc.name)) for(const k of [...sigs.keys()]) if(k.startsWith("run_command") || k.startsWith("read_file")) sigs.delete(k);

            /* read_file slices of one file that overlap */
            if(tc.name === "read_file" && tc.args?.path) {
              const lo = +tc.args.start || 1;
              const hi = +tc.args.end || Infinity;
              const prev = ranges.get(tc.args.path) ?? [];
              if(!dup && prev.some(([x, y]) => lo <= y && x <= hi))
                t.marks.push({ i, kind: "overlap", note: `${tc.args.path} ${lo}-${hi === Infinity ? "end" : hi} overlaps an earlier read`, hay: callText(tc) });
              prev.push([lo, hi]);
              ranges.set(tc.args.path, prev);
            }
          }

          if(writes) {
            streak = 0;
            streakFlagged = false;
          } else if(onlyReads) {
            streak++;
            if(streak > READ_STREAK && !streakFlagged) {
              streakFlagged = true;
              t.marks.push({ i, kind: "read-only-streak", note: `${streak} read-only rounds in a row without a change` });
            }
          }
        } else if(m.role === "tool") {
          /* the call this result answers, for the regexes */
          let call = null;
          for(let j = i - 1; j > a && !call; j--) call = (ms[j].toolCalls ?? []).find(tc => (m.toolCallId ? tc.id === m.toolCallId : tc.name === m.name)) ?? null;
          const hay = call ? callText(call) : undefined;

          for(const k of toolKinds(m)) t.marks.push({ i, kind: k, hay });
          const len = text(m.content).length;
          if(len > BIG_OUTPUT) {
            t.spill += len;
            t.marks.push({ i, kind: "big-output", note: `${m.name ?? "tool"} returned ${len} chars`, hay });
          }
        } else if(m.role === "user" && text(m.content).startsWith(NUDGE_START)) t.marks.push({ i, kind: "nudge" });
        else if(m.role === "system" && /STOP GATE TRIGGERED/.test(text(m.content))) t.marks.push({ i, kind: "stop-gate" });
      }

      /* the time window of the turn from the prompts of session.log, to find its requests in usage.jsonl */
      const key2 = t.prompt.slice(0, 40);
      const hit = s.prompts.findIndex((p, j) => j >= cursor && norm(p.text).startsWith(key2));
      if(hit >= 0) {
        cursor = hit + 1;
        const from = s.prompts[hit].at;
        const to = s.prompts[hit + 1]?.at ?? Infinity;
        t.rows = rows.filter(r => r.at >= from && r.at < to);
        t.from = from;
        /* a turn that ended in yield_control finished by itself: an interrupted request in its window is not a Ctrl-C */
        t.yielded = ms[b - 1]?.role === "tool" && ms[b - 1]?.name === "yield_control";
        for(const r of t.rows)
          if(r.error === "interrupted" && !t.yielded) t.marks.push({ i: Math.min(b - 1, a + t.rounds * 2), kind: "interrupted", note: `usage log ${new Date(r.at).toISOString()} (position approximate)` });
      }

      t.tokens = t.rows.reduce(
        (o, r) => ({
          prompt: o.prompt + (r.usage?.prompt ?? 0),
          completion: o.completion + (r.usage?.completion ?? 0),
          cached: o.cached + (r.usage?.cached ?? 0),
          reasoning: o.reasoning + (r.usage?.reasoning ?? 0),
          n: o.n + 1,
        }),
        { prompt: 0, completion: 0, cached: 0, reasoning: 0, n: 0 },
      );

      /* the family of the model that answered: the requests' routes first, then the session's model */
      const fam = {};
      for(const r of t.rows) {
        const f = familyOf(r.routedVia) ?? familyOf(r.model);
        if(f) fam[f] = (fam[f] ?? 0) + 1;
      }
      t.family = Object.keys(fam).sort((x, y) => fam[y] - fam[x])[0] ?? familyOf(state.model) ?? familyOf(s.key) ?? "other";
      t.model = t.rows.at(-1)?.routedVia ?? t.rows.at(-1)?.model ?? state.model ?? "?";

      t.build = t.rows.findLast(r => r.build)?.build;
      if(opt.since && (t.from ?? 0) < opt.since) return void nSkippedSince++;
      if(opt.build && !(t.build ?? "").startsWith(opt.build)) return void nSkippedBuild++;

      /* regexes: only the turnarounds with a matching call, and of those only the failures of a matching call */
      if(opt.re) {
        const hit = ms.slice(a + 1, b).some(m => (m.toolCalls ?? []).some(tc => opt.re.test(callText(tc))));
        if(!hit) return;
        t.marks = t.marks.filter(m => m.hay !== undefined && opt.re.test(m.hay));
      }

      /* --tools: only turnarounds that called one of them, and only the marks of their calls */
      if(opt.tools) {
        if(!ms.slice(a + 1, b).some(m => (m.toolCalls ?? []).some(tc => opt.tools.has(tc.name)))) return;
        t.marks = t.marks.filter(m => m.hay !== undefined && opt.tools.has(callName(m.hay)));
      }

      nTurnsAll++;
      turns.push(t);
    });
  }
}

/* sessions by their edits: the sum of the write calls of their turnarounds in scope; a session is kept or dropped whole */
const sessions = new Map();
for(const t of turns) {
  const e = sessions.get(t.s) ?? { s: t.s, edits: 0, turns: 0, failed: 0, model: t.model };
  e.edits += t.writes;
  e.turns++;
  e.model = t.model;
  sessions.set(t.s, e);
}

const editFilter = opt.minEdits > 0 || opt.maxEdits < Infinity;
if(editFilter) {
  for(const [s, e] of sessions) if(e.edits < opt.minEdits || e.edits > opt.maxEdits) sessions.delete(s);
  turns.splice(0, turns.length, ...turns.filter(t => sessions.has(t.s)));
  nSessions = sessions.size;
  nTurnsAll = turns.length;
}

/* the scope: the two families, or the ones asked for, or everything */
const wanted = opt.families.length ? opt.families : opt.all || opt.re || opt.tools ? null : FAMILIES.map(([f]) => f);
const inScope = wanted ? turns.filter(t => wanted.includes(t.family)) : turns;

/* an outlier: far more tokens than the other turns (95th percentile, at least 150k) */
const totals = inScope
  .map(t => t.tokens.prompt + t.tokens.completion)
  .filter(x => x > 0)
  .sort((x, y) => x - y);
const spikeAt = Math.max(150000, totals[Math.floor(totals.length * 0.95)] ?? Infinity);

for(const t of inScope) {
  if(!opt.re && t.tokens.prompt + t.tokens.completion >= spikeAt) t.marks.push({ i: t.b - 1, kind: "token-spike", note: `${t.tokens.prompt + t.tokens.completion} tokens in ${t.tokens.n} requests` });
  for(const m of t.marks) t.kinds.set(m.kind, (t.kinds.get(m.kind) ?? 0) + 1);

  /* one failed command or one missing file is part of work; two, or any worse kind, is a problem */
  const hard = [...t.kinds.keys()].filter(k => k !== "cmd-fail" && k !== "not-found" && k !== "big-output" && k !== "rumination");
  t.bad = opt.re || opt.tools ? t.marks.length > 0 : hard.length > 0 || (t.kinds.get("cmd-fail") ?? 0) >= 2 || (t.kinds.get("not-found") ?? 0) >= 2 || (t.kinds.get("big-output") ?? 0) >= 1;
  t.score = t.marks.reduce((n, m) => n + (SEVERITY[m.kind] ?? 1), 0);
}

const scoped = new Set(inScope.map(t => t.s));
for(const t of inScope) if(t.bad) sessions.get(t.s).failed++;

/* the order of incidents and sessions: --sort edits puts the sessions with the most edits first, ties by score */
const editsOf = t => sessions.get(t.s)?.edits ?? 0;
const lastAt = new Map();
for(const t of inScope) lastAt.set(t.s, Math.max(lastAt.get(t.s) ?? 0, t.from ?? 0));
const byOrder = (x, y) => (opt.sort === "recent" ? (y.from ?? 0) - (x.from ?? 0) : opt.sort === "edits" ? editsOf(y) - editsOf(x) : opt.sort === "-edits" ? editsOf(x) - editsOf(y) : 0) || y.score - x.score;
const sessionList = [...sessions.values()].filter(e => scoped.has(e.s)).sort((x, y) => (opt.sort === "recent" ? (lastAt.get(y.s) ?? 0) - (lastAt.get(x.s) ?? 0) : opt.sort === "-edits" ? x.edits - y.edits : y.edits - x.edits) || y.failed - x.failed);
const groups = [...new Set(inScope.map(t => t.family))].sort();

/* ---- the table ---- */

const avg = (list, f) => (list.length ? list.reduce((n, t) => n + f(t), 0) / list.length : 0);
const num = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "-");

function column(list) {
  const withTok = list.filter(t => t.tokens.n > 0);
  const acts = list.filter(t => t.firstAction !== null);
  const tk = withTok.reduce((o, t) => ({ prompt: o.prompt + t.tokens.prompt, cached: o.cached + t.tokens.cached }), { prompt: 0, cached: 0 });
  const causes = new Map();
  for(const t of list) for (const [k, n] of t.kinds) causes.set(k, (causes.get(k) ?? 0) + 1);

  return {
    turns: String(list.length),
    rounds: num(avg(list, t => t.rounds)),
    toAction: acts.length ? `${num(avg(acts, t => t.firstAction))} (${acts.length}/${list.length})` : "-",
    calls: num(avg(list, t => t.calls)),
    prompt: withTok.length ? fmtK(avg(withTok, t => t.tokens.prompt)) : "-",
    cached: pct(tk.cached, tk.prompt),
    reasoning: withTok.length ? fmtK(avg(withTok, t => t.tokens.reasoning)) : "-",
    completion: withTok.length ? fmtK(avg(withTok, t => t.tokens.completion)) : "-",
    spill: `${num(avg(list, t => t.spill) / 1024)}KB`,
    causes:
      [...causes]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 4)
        .map(([k, n]) => `${k} ${n}`)
        .join(", ") || "-",
  };
}

const ROWS = [
  ["turnarounds", "turns"],
  ["avg rounds to answer", "rounds"],
  ["avg rounds to 1st change (n)", "toAction"],
  ["avg tool calls", "calls"],
  ["avg prompt tokens", "prompt"],
  ["cached share of prompt", "cached"],
  ["avg reasoning tokens", "reasoning"],
  ["avg completion tokens", "completion"],
  ["avg spill (outputs >4KB)", "spill"],
  ["top causes (turns)", "causes"],
];

function table() {
  const cols = [];
  for(const g of groups) {
    const all = inScope.filter(t => t.family === g);
    cols.push([`${g} clean`, column(all.filter(t => !t.bad))], [`${g} FAILED`, column(all.filter(t => t.bad))]);
  }

  const w = [Math.max(...ROWS.map(([l]) => l.length)), ...cols.map(([h, c]) => Math.min(30, Math.max(h.length, ...ROWS.map(([, k]) => String(c[k]).length))))];
  const cell = (s, n, i) => (i === 0 ? String(s).padEnd(n) : String(s).padStart(n));
  const wrap = s => (String(s).length > 30 ? `${String(s).slice(0, 29)}…` : String(s));
  const line = cells => cells.map((c, i) => cell(wrap(c), w[i], i)).join(" | ");

  return [line(["", ...cols.map(([h]) => h)]), w.map(n => "-".repeat(n)).join("-+-"), ...ROWS.map(([label, k]) => line([label, ...cols.map(([, c]) => c[k])]))].join("\n");
}

/* ---- slices ---- */

function msgLine(t, i, hot) {
  const m = t.s.messages[i];
  const c = norm(m.content);
  let body;

  if(m.role === "assistant") {
    const calls = (m.toolCalls ?? []).map(tc => `${tc.name}(${clip(JSON.stringify(tc.args ?? {}), 70)})`);
    body = `assistant${calls.length ? ` calls ${calls.join(", ")}` : ""}${c ? ` "${clip(c, 70)}"` : ""}`;
  } else if(m.role === "tool") body = `tool ${m.name ?? ""} -> ${clip(c, LINE - 40)} [${text(m.content).length} chars]`;
  else if(m.role === "user") body = c.startsWith(NUDGE_START) ? "user [NUDGE from harness]" : `user "${clip(c, LINE - 30)}"`;
  else body = `${m.role} ${clip(c, 100)}`;

  return `${hot ? ">>" : "  "} #${i} ${clip(body, LINE)}`;
}

/* the lines around message i, N before and N after (grep -C N), not leaving the turn */
function slice(t, i, n) {
  const out = [];
  for(let j = Math.max(t.a, i - n); j <= Math.min(t.b - 1, i + n); j++) out.push(msgLine(t, j, j === i));
  return out;
}

function incident(t, rank) {
  const kinds = [...t.kinds].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(", ");
  const worst = [...t.marks].sort((x, y) => (SEVERITY[y.kind] ?? 0) - (SEVERITY[x.kind] ?? 0) || x.i - y.i)[0];
  const when = t.from ? new Date(t.from).toISOString().slice(0, 16) : "time unknown";
  const out = [
    `[${rank}] ${t.s.key} turn ${t.n} (messages #${t.a}-#${t.b - 1}, ${when}): ${kinds}`,
    `    request: "${clip(t.prompt, LINE - 20)}"`,
    `    ${t.rounds} rounds, ${t.calls} calls, 1st change ${t.firstAction ?? "never"}, ${t.tokens.n ? `${fmtK(t.tokens.prompt + t.tokens.completion)} tokens in ${t.tokens.n} requests` : "no usage rows"}, spill ${fmtK(t.spill)} chars; ${t.model}`,
    `    main incident: ${worst.kind}${worst.note ? ` (${worst.note})` : ""} at #${worst.i}  [${shortHome(t.s.dir)}/session.json]`,
    ...slice(t, worst.i, opt.context),
  ];
  const second = t.marks.find(m => m.kind !== worst.kind && Math.abs(m.i - worst.i) > opt.context * 2);
  if(second) out.push(`    also ${second.kind}${second.note ? ` (${second.note})` : ""} at #${second.i}:`, ...slice(t, second.i, Math.min(1, opt.context)));
  return out.join("\n");
}

function baseline(t) {
  const out = [
    `[clean ${t.family}] ${t.s.key} turn ${t.n} (messages #${t.a}-#${t.b - 1}): ${t.rounds} rounds, ${t.calls} calls, ${t.writes} changes, 1st change ${t.firstAction ?? "none"}, ${t.tokens.n ? `${fmtK(t.tokens.prompt + t.tokens.completion)} tokens` : "no usage rows"}; ${t.model}`,
    `    request: "${clip(t.prompt, LINE - 20)}"`,
  ];
  let shown = 0;

  for(let i = t.a + 1; i < t.b && shown < 8; i++) {
    const m = t.s.messages[i];
    if(m.role === "assistant" && m.toolCalls?.length) {
      out.push(`    #${i} ${m.toolCalls.map(tc => `${tc.name}(${clip(JSON.stringify(tc.args ?? {}), 60)})`).join(", ")}`);
      shown++;
    }
  }

  out.push(`    #${t.b - 1} ${t.s.messages[t.b - 1].role}: "${clip(norm(t.s.messages[t.b - 1].content), 120)}"`);
  return out.join("\n");
}

/* the cleanest typical turn of a family: no marks, tool calls, a usage row, fewest rounds above one */
function pickBaseline(g) {
  const pool = inScope.filter(t => t.family === g && !t.bad && t.calls >= 1 && t.tokens.n > 0);
  return pool.sort((x, y) => x.rounds - y.rounds || y.writes - x.writes)[0] ?? inScope.find(t => t.family === g && !t.bad && t.calls >= 1) ?? null;
}

/* ---- shell diagnostics ---- */

/* the rows of shell.jsonl of the sessions in scope, newest window of --since, of the --tools: [{ ...row, session }] */
function shellList() {
  const out = [];
  for(const s of scoped)
    for(const r of s.shell) {
      if(opt.since && Date.parse(r.at) < opt.since) continue;
      if(opt.tools && !opt.tools.has(r.tool)) continue;
      out.push({ ...r, session: s.key });
    }
  return out.sort((x, y) => (x.at < y.at ? 1 : -1));
}

/* counts by kind, then the distinct commands with a diagnostic, most frequent first */
function shellSection(list) {
  if(!list.length) return ["(no shell failures or diagnostics recorded: sessions before shell.jsonl have none)"];

  const kinds = new Map();
  const cmds = new Map();
  for(const r of list) {
    for(const k of new Set(r.diag.map(d => d.kind))) kinds.set(k, (kinds.get(k) ?? 0) + 1);
    const key = `${r.tool} ${clip(norm(r.command), 90)}`;
    const e = cmds.get(key) ?? { n: 0, r };
    e.n++;
    cmds.set(key, e);
  }

  const out = [`${list.length} shells failed or printed a diagnostic; by kind: ${[...kinds].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(", ") || "exit code only"}`];
  for(const [key, { n, r }] of [...cmds].sort((x, y) => y[1].n - x[1].n || (x[1].r.at < y[1].r.at ? 1 : -1)).slice(0, 12)) {
    const d = r.diag[0];
    out.push(`${n > 1 ? `${n}x ` : ""}${key}  [exit ${r.exit}${r.timedOut ? ", timed out" : ""}] ${r.session} ${r.at.slice(0, 16)}`);
    out.push(`    ${d ? `${d.kind}: ${d.line}` : clip(r.tail.at(-1) ?? "(no output)", LINE - 10)}`);
  }
  if(cmds.size > 12) out.push(`(${cmds.size - 12} more distinct commands)`);
  return out;
}

/* the traced runs (PHALANX_SHELL_TRACE): commands that were missing, unsupported syntax, the slowest commands, one timing sketch */
function traceSection(list) {
  const rows = list.filter(r => r.trace);
  if(!rows.length) return [];

  const count = (pick) => {
    const m = new Map();
    for(const r of rows) for(const x of pick(r)) m.set(x, (m.get(x) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} x${n}`).join(", ") || "none";
  };
  const wall = rows.reduce((n, r) => n + (r.trace.wall ?? 0), 0);
  const slow = new Map();
  for(const r of rows) for(const c of r.trace.slow ?? []) {
    const e = slow.get(c.name) ?? { n: 0, ms: 0, max: 0 };
    e.n++; e.ms += c.ms ?? 0; e.max = Math.max(e.max, c.ms ?? 0);
    slow.set(c.name, e);
  }
  const worst = [...rows].sort((a, b) => (b.trace.wall ?? 0) - (a.trace.wall ?? 0))[0];
  const out = [
    `${rows.length} traced runs, ${num(wall)} s in the shell; commands not found: ${count(r => r.trace.missing.map(m => m.name))}`,
    `unsupported: ${count(r => r.trace.unsupported.map(u => `${u.event} ${u.detail}`))}`,
    `slowest commands (total ms, calls, longest ms): ${[...slow].sort((a, b) => b[1].ms - a[1].ms).slice(0, 6).map(([k, e]) => `${k} ${Math.round(e.ms)}/${e.n}/${Math.round(e.max)}`).join(", ") || "none"}`,
  ];
  if(worst.trace.slow?.length) {
    out.push(`longest run ${num(worst.trace.wall, 3)} s: ${clip(norm(worst.command), 100)} (${worst.session})`);
    for(const c of [...worst.trace.slow].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) out.push(`    +${num(c.at ?? 0, 3)}s ${String(c.ms).padStart(8)} ms  ${c.status === null ? "?" : `exit ${c.status}`}  ${clip((c.argv ?? c.name).replace(/^\[|\]$/g, "").replace(/", "/g, " ").replace(/"/g, ""), 70)}${c.loc ? `  ${c.loc}` : ""}`);
  }
  return out;
}

/* ---- assembling ---- */

const FRAME = {
  claude: {
    open: '<handoff source="phalanx triage">',
    close: "</handoff>",
    head: s => `## ${s}`,
    ask: "You get a triage of phalanx (a QuickJS coding-agent harness) session turnarounds of the agnes and nemotron-3-ultra model families. Compare the failed turnarounds with the clean baselines, name the root causes by failure mode (wasted rounds, spilled tokens, duplicates, interrupts), and propose concrete harness changes (tool guards, prompt rules, loop limits), each tied to the message numbers below. Do not invent data that is not in this report.",
  },
  gemini: {
    open: "HANDOFF REPORT (phalanx triage)",
    close: "END OF REPORT",
    head: s => `=== ${s.toUpperCase()} ===`,
    ask: "TASK: below is a triage of phalanx (QuickJS coding-agent harness) session turnarounds of the agnes and nemotron-3-ultra model families. 1) Group the failures by root cause. 2) Say what the clean baselines do differently. 3) Propose concrete harness fixes (tool guards, prompt rules, loop limits), citing session and message numbers. Use only the data in this report.",
  },
}[opt.target];

/** `, N older than --since and M of other builds not read` (empty without filters), so a short report is not read as a quiet day */
function skippedNote() {
  const parts = [];
  if(nSkippedSince) parts.push(`${nSkippedSince} before --since`);
  if(nSkippedBuild) parts.push(`${nSkippedBuild} of other builds`);
  return parts.length ? ` (${parts.join(", ")} left out)` : "";
}

function scopeLine() {
  return `${nSessions} sessions, ${nTurnsAll} turnarounds read${skippedNote()}, ${inScope.length} in scope`;
}

function build() {
  const caches = opt.caches.map(shortHome).join(", ");
  const parts = [
    FRAME.open,
    FRAME.ask,
    "",
    FRAME.head("Scope"),
    `${opt.tools ? `tools: ${[...opt.tools].join(", ")}\n` : ""}${opt.re ? `regex ${opt.patterns.join(" | ")}${opt.ignoreCase ? " (ignore case)" : ""}: turnarounds with a matching call, failures of matching calls only\n` : ""}caches: ${caches}\n${nSessions} sessions, ${nTurnsAll} turnarounds read${skippedNote()}, ${inScope.length} in scope (${groups.join(", ") || "none"}${opt.all ? " + other" : ""}); failed = interrupt, nudge, stop gate, error, no-op edit, duplicate/overlapping call, >${READ_STREAK} read-only rounds, output >4KB`,
    "",
  ];
  const room = () => opt.maxChars - parts.join("\n").length - FRAME.close.length - 100;

  const byBuild = new Map();
  for(const t of inScope) {
    const e = byBuild.get(t.build ?? "unknown") ?? { n: 0, bad: 0, first: t.from ?? Infinity };
    e.n++;
    e.first = Math.min(e.first, t.from ?? Infinity);
    if(t.bad) e.bad++;
    byBuild.set(t.build ?? "unknown", e);
  }
  /* oldest build first, so the rate reads as before -> after the fixes */
  const buildLine = ([b, e]) => `${b}: ${e.n} turnarounds, ${e.bad} failed (${Math.round((100 * e.bad) / e.n)}%), first ${e.first < Infinity ? new Date(e.first).toISOString().slice(0, 16) : "?"}`;
  if(byBuild.size > 1 || opt.build || opt.since) parts.push(FRAME.head("By build"), [...byBuild].sort((x, y) => x[1].first - y[1].first).map(buildLine).join("\n"), "");

  if(editFilter || opt.sort !== "score") {
    parts.push(FRAME.head(`Sessions by edits (${sessionList.length})`));
    for(const e of sessionList.slice(0, 30)) parts.push(`${String(e.edits).padStart(4)} edits  ${e.turns} turnarounds, ${e.failed} failed  ${e.s.state.name ?? e.s.key}  ${e.model}`);
    if(sessionList.length > 30) parts.push(`(${sessionList.length - 30} more)`);
    parts.push("");
  }

  parts.push(FRAME.head("Clean vs failed"), inScope.length ? table() : "(no turnarounds in scope)", "");

  const baselines = groups.map(pickBaseline).filter(Boolean).map(baseline);
  const reserve = baselines.join("\n\n").length + 400;

  parts.push(FRAME.head(`Incidents (grep -C ${opt.context}, worst first, ${opt.incidents} per model)`));
  let shown = 0;
  let hidden = 0;

  for(const g of groups) {
    const bad = inScope.filter(t => t.family === g && t.bad).sort(byOrder);
    parts.push(`-- ${g}: ${bad.length} failed turnarounds`);

    bad.forEach((t, k) => {
      const block = incident(t, `${g}#${k + 1}`);
      if(k < opt.incidents && block.length + 2 <= room() - reserve) {
        parts.push(block, "");
        shown++;
      } else hidden++;
    });
  }

  if(hidden) parts.push(`(${hidden} more failed turnarounds not shown: --incidents N, --max-chars N, --family, --model or --session narrow or widen it)`, "");

  parts.push(FRAME.head(`Shell diagnostics${opt.tools ? ` (tools: ${[...opt.tools].join(", ")})` : ""}`), ...shellSection(shellList()), ...traceSection(shellList()), "");

  parts.push(FRAME.head("Clean baselines (one per model)"));
  if(!baselines.length) parts.push("(none: no clean turnaround with tool calls in scope)");
  for(const b of baselines) if(b.length + 2 <= room()) parts.push(b, "");

  parts.push(FRAME.close);
  let out = parts.join("\n");
  if(out.length > opt.maxChars) out = `${out.slice(0, opt.maxChars - 60)}\n… (cut at --max-chars ${opt.maxChars})\n${FRAME.close}`;
  return out;
}

/* the incidents as data: the failing call and its result next to the lines around the main mark */
function jsonReport() {
  const out = [];

  for(const g of groups) {
    inScope
      .filter(t => t.family === g && t.bad)
      .sort(byOrder)
      .slice(0, opt.incidents)
      .forEach((t, k) => {
        const worst = [...t.marks].sort((x, y) => (SEVERITY[y.kind] ?? 0) - (SEVERITY[x.kind] ?? 0) || x.i - y.i)[0];
        const ms = t.s.messages;
        let at = worst.i;
        let call = null;
        let result = "";

        if(ms[at]?.role === "tool") {
          result = text(ms[at].content);
          for(let j = at - 1; j > t.a && !call; j--) call = (ms[j].toolCalls ?? []).find(tc => tc.name === ms[at].name) ?? null;
        } else call = ms[at]?.toolCalls?.[0] ?? null;

        out.push({
          id: `${g}#${k + 1}`,
          family: g,
          model: t.model,
          session: t.s.key,
          root: t.s.state.root ?? null,
          turn: t.n,
          request: clip(t.prompt, 400),
          kinds: Object.fromEntries(t.kinds),
          worst: { kind: worst.kind, note: worst.note ?? "", message: worst.i },
          call: call ? { name: call.name, args: call.args ?? {} } : null,
          result: clip(result, 600),
          reproOutput: clip(result, 600),
          edits: editsOf(t),
          rounds: t.rounds,
          calls: t.calls,
          tokens: t.tokens.prompt + t.tokens.completion,
          slice: slice(t, worst.i, opt.context),
        });
      });
  }

  return {
    scope: scopeLine(),
    table: inScope.length ? table() : "",
    sessions: sessionList.map(e => ({ session: e.s.key, name: e.s.state.name ?? null, edits: e.edits, turns: e.turns, failed: e.failed })),
    incidents: out,
    shell: shellList().slice(0, 50),
  };
}

std.out.puts(opt.json ? `${JSON.stringify(jsonReport())}\n` : `${build()}\n`);
