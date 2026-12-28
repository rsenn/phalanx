/* scenario-bench.js: a local model against the cases of one scenario.
 *
 *   qjsm tools/scenario-bench.js [options] SCENARIO...
 *
 * On a terminal the exchange is shown as marked text; --verbose shows it raw,
 * --quiet not at all. --help lists the options.
 */
import { loadFile, open, popen, exit, getenv } from 'std';
import { mkdir, realpath, isatty } from 'quickjs:os';
import { SCENARIOS, BENCH_USAGE, parseBenchArgs, showMode } from '../lib/project/scenarios.js';
import { colorJson } from '../lib/tui/rawcolor.js';
import { exchangeView } from '../lib/project/scenario-view.js';
import { handoffText } from '../lib/project/scenario-handoff.js';
import { OllamaClient } from '../lib/clients/ollama-client.js';

let opt, names;
try {
  ({ opt, names } = parseBenchArgs(scriptArgs.slice(1)));
} catch(e) {
  console.log(`${e.message}\n\n${BENCH_USAGE}`);
  exit(1);
}
if(opt.help || (!names.length && !opt.list)) {
  console.log(BENCH_USAGE);
  exit(opt.help ? 0 : 1);
}

const dir = scriptArgs[0].replace(/[^/]*$/, '') || './';
const only = opt.case.split(',').filter(Boolean);
const casesOf = name => JSON.parse(loadFile(`${dir}scenarios/${name}.json`)).filter(c => !only.length || only.includes(c.id));

if(opt.list) {
  for(const name of names.length ? names : Object.keys(SCENARIOS)) for(const c of casesOf(name)) console.log(`${name}  ${c.id}  ${String(c.question ?? c.task ?? c.prose ?? c.broken ?? c.commit ?? c.log?.[0]).split('\n')[0]}`);
  exit(0);
}
if(!names.some(n => casesOf(n).length)) {
  console.log(`no case ${opt.case}; see --list`);
  exit(1);
}

const save = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};
/* with --handoff nothing but that file stays */
const scratch = opt.handoff ? `${opt.handoff}.work` : opt.out;
mkdir(scratch, 0o755);
const out = realpath(scratch)[0];
const runs = [];
const client = new OllamaClient({ host: opt.host, port: opt.port, model: opt.model, think: opt.think, numCtx: opt['num-ctx'], temperature: opt.temperature, timeoutSecs: opt.timeout });
const rows = ['| scenario | case | pass | sec | note |', '|---|---|---|---|---|'];

const mode = showMode(opt, isatty(1));
const view = exchangeView({ color: opt.color || (isatty(1) && !getenv('NO_COLOR')), highlight: opt.color });

/* the exchange of the case that runs, one JSON object per line */
let raw = [];
let sent = [];
client.onRaw = (kind, data) => {
  raw.push(JSON.stringify({ [kind]: data }));
  if(kind === 'request' && !sent.length) sent = data.messages.slice();
  if(mode === 'raw') console.log(`${kind === 'request' ? '>>> request' : '<<< response'}\n${opt.color ? colorJson(JSON.stringify(data, null, 2)) : JSON.stringify(data, null, 2)}`);
  if(mode === 'pretty') console.log(view(kind, data));
};

for(const name of names) {
  for(const c of casesOf(name)) {
    for(let n = 1; n <= opt.repeat; n++) {
      raw = [];
      sent = [];
      if(mode !== 'none') console.log(`\n=== ${name} ${c.id} run ${n} ===`);
      const t = Date.now();
      let r;
      try {
        r = await SCENARIOS[name](client, c, { root: opt.root, rounds: opt.rounds, work: `${out}/work` });
      } catch(e) {
        r = { pass: false, note: `error: ${e.message}`, out: '' };
      }
      rows.push(`| ${name} | ${c.id} | ${r.pass ? 'yes' : 'NO'} | ${Math.round((Date.now() - t) / 1000)} | ${r.note} |`);
      if(mode !== 'none') console.log(`--- result\n${r.out}`);
      console.log(rows.at(-1));
      if(opt.handoff) {
        runs.push({ name, id: c.id, pass: r.pass, note: r.note, sent, out: r.out });
        save(opt.handoff, handoffText({ opt, runs }).replaceAll(getenv('HOME'), '~'));
      } else {
        save(`${out}/${name}-${c.id}-${n}.txt`, r.out);
        save(`${out}/${name}-${c.id}-${n}.jsonl`, `${raw.join('\n')}\n`);
        save(`${out}/results.md`, `${rows.join('\n')}\n`);
      }
    }
  }
}
client.destroy();
if(opt.handoff) popen(`rm -rf '${out}'`, 'r').close();
exit(0);
