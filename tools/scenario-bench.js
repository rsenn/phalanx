/* scenario-bench.js: a local model against the cases of one scenario.
 *
 *   qjsm tools/scenario-bench.js [options] recon|shell|edit...
 *
 *   --model NAME   ollama model (default lfm3)
 *   --root DIR     project of recon (default: .)
 *   --repeat N     runs of each case (default 1)
 *   --out DIR      outputs and results.md (default: ./scenario-bench)
 */
import { loadFile, open, exit } from 'std';
import { mkdir, realpath } from 'quickjs:os';
import { SCENARIOS } from '../lib/project/scenarios.js';
import { OllamaClient } from '../lib/clients/ollama-client.js';

const args = scriptArgs.slice(1);
const opt = { model: 'lfm3', root: '.', repeat: '1', out: 'scenario-bench' };
const names = [];
for(let i = 0; i < args.length; i++) {
  if(args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i];
  else names.push(args[i]);
}
if(!names.length || names.some(n => !SCENARIOS[n])) {
  console.log(`usage: scenario-bench.js [options] ${Object.keys(SCENARIOS).join('|')}...`);
  exit(1);
}

const dir = scriptArgs[0].replace(/[^/]*$/, '') || './';
const save = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};
mkdir(opt.out, 0o755);
const out = realpath(opt.out)[0];
const client = new OllamaClient({ model: opt.model, think: false, numCtx: 16384, temperature: 0, timeoutSecs: 900 });
const rows = ['| scenario | case | pass | sec | note |', '|---|---|---|---|---|'];

for(const name of names) {
  for(const c of JSON.parse(loadFile(`${dir}scenarios/${name}.json`))) {
    for(let n = 1; n <= +opt.repeat; n++) {
      const t = Date.now();
      let r;
      try {
        r = await SCENARIOS[name](client, c, { root: opt.root, work: `${out}/work` });
      } catch(e) {
        r = { pass: false, note: `error: ${e.message}`, out: '' };
      }
      rows.push(`| ${name} | ${c.id} | ${r.pass ? 'yes' : 'NO'} | ${Math.round((Date.now() - t) / 1000)} | ${r.note} |`);
      console.log(rows.at(-1));
      save(`${out}/${name}-${c.id}-${n}.txt`, r.out);
      save(`${out}/results.md`, `${rows.join('\n')}\n`);
    }
  }
}
client.destroy();
exit(0);
