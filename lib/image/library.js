/**
 * image/library: the /image subcommands over chat-bridge's stored images,
 * their arguments, request bodies and listings, pure.
 *
 * ```js
 * const cmd = parseLibraryArgs('get 1a2b:3 composite');
 * // { cmd: 'get', refs: [], id: '1a2b', version: 3, composite: true }
 * queryPath({ cmd: 'list', text: 'dash' });   // '/images?q=dash'
 * parseLibraryArgs('a red car');              // null: a prompt
 * ```
 */
import { base64, takeToken } from './request.js';

export const LIBRARY_USAGE = `usage: /image list [TEXT] [since=DATE] [until=DATE] [chat=ID]
       /image info ID | ops [STATUS] | link ID[:N] | jobs | cancel JOB | history [N]
       /image get ID[:N] [-o FILE] [composite] [refs] [open]
       /image refine ID[:N] [region=X,Y,W,H | -m MASK.png] [composite=on] [-r REF]... [-p FILE] [-o FILE] [open=on] PROMPT
ID:N is version N of an image, "last" the one made or fetched last`;

/* the options of each subcommand; `name=` takes its value in the same word,
 * a dashed one in the next, a bare one is a switch */
const COMMANDS = {
  list: ['since=', 'until=', 'chat='],
  info: [],
  ops: [],
  link: [],
  jobs: [],
  cancel: [],
  history: [],
  get: ['-o', 'composite', 'refs', 'open'],
  refine: ['region=', 'composite=', 'open=', '-m', '-r', '-p', '-o']
};

const KEYS = { '-o': 'out', '-m': 'mask', '-r': 'refs', '-p': 'promptFile', refs: 'withRefs' };

/* X,Y,W,H in fractions 0..1 of the picture, inside it; chat-bridge's rule */
export function validRegion(text) {
  const r = String(text).split(',').map(v => (v.trim() ? Number(v) : NaN));
  return r.length === 4 && r.every(v => v >= 0 && v <= 1) && r[2] > 0 && r[3] > 0 && r[0] + r[2] <= 1 && r[1] + r[3] <= 1;
}

/* what follows /image, if it starts with a subcommand.
 *
 *   string  line  refine 1a2b region=0,0,.5,.5 a blue sky
 *
 *   returns  null when it is a prompt, { error }, or { cmd, id?, version?,
 *            text?, prompt?, refs, ...options }
 */
export function parseLibraryArgs(line) {
  let rest = String(line);
  const next = () => {
    const t = takeToken(rest);
    if(t) rest = t.rest;
    return t ? t.value : null;
  };

  const cmd = next();
  if(!Object.hasOwn(COMMANDS, cmd ?? '')) return null;

  const job = { cmd, refs: [] };
  const words = [];

  /* refine's prompt starts at the first word after the id that is no option,
   * and is taken as typed */
  const isOption = /^\s*(-|[a-z]+=)/;
  while(rest.trim() && !(cmd === 'refine' && job.id && !isOption.test(rest))) {
    const word = next();
    if(word === '--') break;

    const named = /^([a-z]+)=(.*)$/.exec(word);
    const option = named ? `${named[1]}=` : word;

    if(!COMMANDS[cmd].includes(option)) {
      /* a mistyped option must not end up in a prompt that spends quota */
      if(word.startsWith('-') || (named && (cmd === 'refine' || cmd === 'list'))) return { error: `${cmd}: unknown option ${word}` };
      if(cmd === 'refine') job.id = word;
      else words.push(word);
      continue;
    }
    if(named) {
      if(cmd === 'refine' && named[1] !== 'region') job[named[1]] = named[2] === 'on';
      else job[named[1]] = named[2];
    } else if(!word.startsWith('-')) job[KEYS[word] ?? word] = true;
    else {
      const value = next();
      if(value === null) return { error: `${word} needs a value` };
      if(word === '-r') job.refs.push(value);
      else job[KEYS[word]] = value;
    }
  }

  if(cmd === 'refine') job.prompt = rest.trim();
  if(cmd === 'list') return words.length ? { ...job, text: words.join(' ') } : job;

  /* about the requests running now; a longer line is a prompt */
  if(cmd === 'jobs') return words.length ? null : job;
  if(cmd === 'history') {
    if(!words.length) return job;
    return words.length === 1 && /^\d+$/.test(words[0]) ? { ...job, last: Number(words[0]) } : null;
  }
  if(cmd === 'cancel') {
    if(words.length > 1) return null;
    return /^\d+$/.test(words[0] ?? '') ? { ...job, job: Number(words[0]) } : { error: 'cancel needs a job number, see /image jobs' };
  }

  if(words.length > 1) return { error: `${cmd}: too many arguments` };
  if(cmd === 'ops') return words[0] ? { ...job, status: words[0] } : job;

  const target = job.id ?? words[0];
  if(!target) return { error: `${cmd} needs an image ID` };

  const m = /^([\w-]+)(?::([1-9]\d*))?$/.exec(target);
  if(!m) return { error: `${target}: want ID or ID:N` };
  job.id = m[1];
  if(m[2]) job.version = Number(m[2]);

  if(cmd === 'refine') {
    if(job.region !== undefined && !validRegion(job.region)) return { error: `region=${job.region}: want X,Y,W,H in fractions 0..1, inside the picture` };
    if(job.region !== undefined && job.mask) return { error: 'region= or -m, not both' };
    if(job.composite && job.region === undefined && !job.mask) return { error: 'composite needs region= or -m' };
  }
  return job;
}

/* the GET path, without /v1, that answers a list, ops or info command */
export function queryPath({ cmd, id, text, since, until, chat }) {
  if(cmd === 'ops') return '/images/operations';
  if(cmd !== 'list') return `/images/${id}`;

  const query = Object.entries({ q: text, since, until, chat })
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return query ? `/images?${query}` : '/images';
}

/* the POST /images/edits that revises a stored image.
 *
 *   object  edit  { model, prompt, id, version?, region?, composite?,
 *                   mask?, refs } pictures as { mime, bytes }
 *
 *   returns  { path, type, body }
 */
export function editRequest({ model, prompt, id, version, region, composite, mask = null, refs = [] }) {
  const url = p => `data:${p.mime};base64,${base64(p.bytes)}`;

  return {
    path: '/images/edits',
    type: 'application/json',
    body: JSON.stringify({ model, prompt, n: 1, response_format: 'b64_json', image_id: id, version, region, composite: composite || undefined, mask: mask ? url(mask) : undefined, image: refs.length ? refs.map(url) : undefined })
  };
}

const when = date => String(date ?? '').slice(0, 16).replace('T', ' ') || '-';
const short = (text, max = 60) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

export function formatList(images) {
  if(!images.length) return '(no images)';
  return images.map(i => `${i.id}  ${when(i.updated)}  ${i.versions} version${i.versions === 1 ? ' ' : 's'}  ${short(i.prompt)}`).join('\n');
}

const operation = o => {
  const head = [o.status, o.op, o.image ?? '(no chat)', when(o.started), o.error].filter(Boolean).join('  ');
  return o.prompt ? `${head}\n    ${o.prompt.replace(/\n/g, '\n    ')}` : head;
};

/* operations with their exact prompt; without a status, those not done */
export function formatOps(ops, status) {
  const wanted = ops.filter(o => (status ? o.status === status : o.status !== 'done'));
  return wanted.length ? wanted.map(operation).join('\n') : `(no ${status ?? 'failed or unfinished'} operations)`;
}

export function formatInfo(image) {
  const version = v => {
    const size = v.width ? `${v.width}x${v.height}` : '';
    const marks = [v.parent && `from v${v.parent}`, v.region && `region ${[v.region].flat().join(',')}`, v.composite && 'composite', v.refs?.length && `${v.refs.length} ref${v.refs.length > 1 ? 's' : ''}`];
    return `  v${v.id}  ${[v.op, size, ...marks, short(v.prompt)].filter(Boolean).join('  ')}`;
  };
  const failed = (image.operations ?? []).filter(o => o.status !== 'done');

  return [`${image.id}  created ${when(image.created)}, updated ${when(image.updated)}`, `chat: ${image.url}`, ...image.versions.map(version), ...(failed.length ? ['not done:', ...failed.map(operation)] : [])].join('\n');
}
