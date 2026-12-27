/* model-compare.js: the harness's local-model jobs, one model after another.
 *
 *   qjsm tools/model-compare.js [options] MODEL...
 *
 *   --tasks LIST     recon,explore,compact,handoff (default: all four)
 *   --root DIR       project of recon and explore (default: .)
 *   --session FILE   session.json that compact and handoff summarize
 *   --size N         characters of brief (default 6000)
 *   --out DIR        outputs and results.md (default: ./model-compare)
 *
 * Each task calls the function /brief, /compact or /handoff calls, with the
 * context size that function sets. A model is unloaded before the next.
 * A task whose model is not wholly in VRAM at that size is skipped: by
 * `ollama ps`, and by `nvidia-smi` against the model's file size.
 *
 * Columns: seconds (the first task includes no model load), characters,
 * `paths` = real/named (of the project, or of the session), `kept` = files
 * the session wrote that the text still names.
 */
import { loadFile, open, exit } from 'std';
import { mkdir } from 'quickjs:os';
import { reconProject } from '../lib/project/brief-recon.js';
import { exploreProject } from '../lib/project/explore.js';
import { parseBrief, toolSupport } from '../lib/project/brief-spec.js';
import { listFiles } from '../lib/project/project-brief.js';
import { buildHandoff, buildKnowledge, writtenFiles } from '../lib/failover/handoff.js';
import { OllamaClient } from '../lib/clients/ollama-client.js';
import { scorePaths, pathsIn, recall, placement, fileMiB } from '../lib/project/model-score.js';
import { runCommand } from '../lib/run-command.js';

const args = scriptArgs.slice(1);
const opt = { tasks: 'recon,explore,compact,handoff', root: '.', session: '', size: '6000', out: 'model-compare' };
const models = [];
for(let i = 0; i < args.length; i++) {
  if(args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i];
  else models.push(args[i]);
}
const tasks = opt.tasks.split(',');
const size = +opt.size;
if(!models.length || (tasks.some(t => t === 'compact' || t === 'handoff') && !opt.session)) {
  console.log('usage: qjsm tools/model-compare.js [--tasks LIST] [--root DIR] [--session FILE] [--size N] [--out DIR] MODEL...');
  exit(2);
}
mkdir(opt.out, 0o755);

const files = new Set(await listFiles(opt.root));
const session = opt.session ? JSON.parse(loadFile(opt.session)) : { messages: [] };
const messages = session.messages ?? session;
const base = session.baseMessageCount ?? 1;
const said = new Set(pathsIn(JSON.stringify(messages).replace(/\\[nt]/g, ' ')));
const wrote = writtenFiles(messages, opt.root).map(p => p.replace(/ \(no longer on disk\)$/, ''));

/* task name -> the text the model made, null when it failed */
const RUN = {
  recon: async model => (await reconProject(opt.root, { spec: parseBrief('recon'), size, model }))?.brief,
  explore: async model => (await exploreProject(opt.root, { spec: parseBrief(''), size, model }))?.brief,
  compact: async model => {
    const h = await buildHandoff(messages, base, { model, reason: 'compact', clipAlone: false, keepTurns: 1 });
    return h && h.cut ? h.messages[base]?.content : null;
  },
  handoff: async model => (await buildKnowledge(messages, base, { model }))?.doc,
};

const rows = [['model', 'task', 'sec', 'chars', 'paths', 'kept']];
const table = () => rows.map(r => `| ${r.join(' | ')} |`).join('\n').replace('\n', `\n|${'---|'.repeat(rows[0].length)}\n`) + '\n';
const save = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};

/* MiB of the card, `used` or `free`; null without nvidia-smi */
const vram = async what => {
  const n = parseInt((await runCommand(`nvidia-smi --query-gpu=memory.${what} --format=csv,noheader,nounits`)).output, 10);
  return Number.isNaN(n) ? null : n;
};
const unload = model => runCommand(`ollama stop '${model}'; sleep 3`, { cwd: '.' });
const listed = (await runCommand('ollama list')).output;

for(const model of models) {
  /* from an unloaded model, so that loading it shows as growth */
  await unload(model);
  const fileSize = fileMiB(listed, model);
  const used = await vram('used');
  const free = await vram('free');
  const probe = new OllamaClient({ model, think: false, numCtx: 8192 });
  const tools = await toolSupport(probe);

  for(const task of tasks) {
    if(task === 'explore' && tools === 'cannot call tools') {
      rows.push([model, task, '-', 'no tools', '-', '-']);
      continue;
    }
    console.log(`== ${model} ${task}`);
    const skip = why => {
      rows.push([model, task, '-', why, '-', '-']);
      save(`${opt.out}/results.md`, table());
      console.log(rows.at(-1).join('  '));
    };
    if(free !== null && fileSize > free) {
      skip(`${fileSize} MiB, ${free} free`);
      continue;
    }
    /* load it outside the timing, at the window the task uses: another size would reload it */
    const warm = new OllamaClient({ model, think: false, numCtx: task === 'recon' || task === 'explore' ? 16384 : 8192 });
    await warm.chat([{ role: 'user', content: 'hi' }], { numPredict: 1 }).catch(e => console.log(`load: ${e.message}`));
    warm.destroy();
    /* only models wholly in VRAM are compared: a split one runs many times slower */
    const on = placement((await runCommand('ollama ps')).output, model);
    if(on !== '100% GPU') {
      skip(on ?? 'not loaded');
      continue;
    }
    const grew = used === null ? null : (await vram('used')) - used;
    if(grew !== null && grew < fileSize) {
      skip(`${fileSize - grew} of ${fileSize} MiB off the GPU`);
      continue;
    }

    const t = Date.now();
    let text = null;
    try {
      text = await RUN[task](model);
    } catch(e) {
      console.log(`error: ${e.message}`);
    }
    const sec = Math.round((Date.now() - t) / 1000);
    const summary = task === 'compact' || task === 'handoff';
    const p = text ? scorePaths(text, summary ? said : files) : null;
    rows.push([model, task, sec, text ? text.length : 'FAILED', p ? `${p.real}/${p.named}` : '-', text && summary && wrote.length ? `${recall(text, wrote)}/${wrote.length}` : '-']);
    if(text) save(`${opt.out}/${task}-${model.replace(/[^\w.-]/g, '_')}.md`, `${text}\n\n<!-- invented paths: ${p.invented.join(', ') || 'none'} -->\n`);
    save(`${opt.out}/results.md`, table());
    console.log(rows.at(-1).join('  '));
  }

  probe.destroy();
  await unload(model);
}

console.log(`\n${table()}`);
exit(0);
