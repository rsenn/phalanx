/* AgentOptions: the one description of the /agent options.
 *
 * ```js
 * const r = parseAgent('bridge:deepseek role=monitor watches=main');
 * r.ok;                                  // true
 * resolveOptions(r.values).mode;         // { value: 'manual', from: 'recommended' }
 * ```
 *
 * parser, completion, synopsis and dialogs all read OPTIONS
 */

const BOOL = ['on', 'off'];
const ALLOW = ['prompt', 'interrupt', 'turn_spec', 'stop_when', 'explore', 'compact', 'condense', 'handoff', 'brief', 'status'];
const SUBCOMMANDS = ['list', 'say', 'show', 'close', 'monitor', 'replay', 'delete', 'set'];

/* the chat-bridge sites, best first (SITES in chat-bridge.js) */
export const BRIDGES = ['deepseek', 'qwen', 'gemini', 'kimi', 'mistral', 'chatgpt', 'grok', 'openrouter', 'duck', 'deepai'].map(s => `bridge:${s}`);

const ROLES = ['planner', 'monitor', 'reviewer'];

/* a size in characters */
const SIZE = /^[1-9]\d{0,5}$/;

/* /monitor's name=N words and the option each sets */
export const MONITOR_SIZES = { replies: 'monitor-reply-max', tools: 'monitor-args-max', results: 'monitor-result-max', reasoning: 'monitor-reasoning-max' };

/* one row per option
 *
 *   values  fixed choices
 *   test    accepts a free value
 *   list    comma separated
 *   bridge  only for a bridge:SITE model
 */
export const OPTIONS = [
  { name: 'tools', values: ['emulated', 'recon', 'native', 'none'], def: 'emulated', help: 'how tool calls travel' },
  { name: 'role', values: ROLES, test: v => /^["']|^@.|^\S+\.md$|\S\s+\S/.test(v), def: 'planner', help: 'preset, your own text or @file' },
  { name: 'system', test: v => v.length > 0, help: '"text" or @file added to the role prompt' },
  { name: 'feed', values: ['brief', 'index', 'handoff', 'files', 'none'], test: v => /^turns:[1-9]\d*$/.test(v), list: true, def: 'brief,index', help: 'sent at start' },
  { name: 'allow', values: ALLOW, list: true, def: ALLOW.join(','), help: 'harness calls it may make' },
  { name: 'may', values: ['write_tests', 'build', 'testsuite', 'install', 'commit', 'push', 'none'], list: true, def: 'write_tests,build,testsuite', help: 'what a task may do' },
  { name: 'live', values: BOOL, def: 'off', bridge: true, help: 'its chat\'s replies take effect between runs too' },
  { name: 'monitor', values: BOOL, def: 'off', help: 'is sent every turn of the main model' },
  { name: 'act', values: ['show', 'ask', 'auto'], def: 'show', help: 'monitor: what its advice does' },
  { name: 'monitor-replies', values: BOOL, def: 'on', help: 'monitor: with its replies' },
  { name: 'monitor-tools', values: BOOL, def: 'on', help: 'monitor: with tool calls and results' },
  { name: 'monitor-reply-max', test: v => SIZE.test(v), def: '4000', help: 'monitor: characters of a reply' },
  { name: 'monitor-args-max', test: v => SIZE.test(v), def: '200', help: 'monitor: characters of a call' },
  { name: 'monitor-result-max', test: v => SIZE.test(v), def: '800', help: 'monitor: characters of a result' },
  { name: 'monitor-reasoning-max', test: v => v === '0' || SIZE.test(v), def: '0', help: 'monitor: characters of reasoning, 0 none' },
  { name: 'drives', values: ['main'], def: 'main', help: 'prompts the main model' },
  { name: 'watches', values: ['main'], help: 'reads the main model' },
  { name: 'on', values: ['ask', 'turn', 'stop', 'failure'], test: v => /^rounds:[1-9]\d*$/.test(v), def: 'ask', help: 'what wakes it' },
  { name: 'mode', values: ['manual', 'auto'], def: 'manual', help: 'send by hand or by itself' },
  { name: 'write', values: ['files', 'heredoc'], def: 'files', help: 'how it sends files: file blocks, or shell here-documents' },
  { name: 'style', values: ['readable', 'terse'], def: 'readable', help: 'chat a person can follow, or bare protocol' },
  { name: 'chat', values: ['resume', 'new'], test: v => v.trim().length > 0, def: 'resume', bridge: true, help: 'web chat to use: URL or "TITLE"' },
  { name: 'max-chars', test: v => /^[1-9]\d{2,6}$/.test(v), bridge: true, help: 'size of one message' },
  { name: 'turns', test: v => /^[1-9]\d{0,2}$/.test(v), def: '40', help: 'messages before it gives up' },
  { name: 'cap', test: v => /^[1-9]\d{3,5}$|^1000000$/.test(v), def: '100000', help: 'tokens one worker run may use' },
  { name: 'rounds', test: v => /^[1-9]\d?$/.test(v), def: '3', help: 'recon rounds before it asks' },
  { name: 'name', test: v => /^[A-Za-z][\w-]{0,31}$/.test(v) && !/^(monitor|list|say|show|close|replay|delete|set|on|off)$/.test(v), help: 'the id, default the lowest free agent-N' },
];

const byName = new Map(OPTIONS.map(o => [o.name, o]));
export const OPTION_DEFAULTS = Object.fromEntries(OPTIONS.flatMap(o => (o.def ? [[o.name, o.def]] : [])));
const accepts = (o, v) => (o.values?.includes(v) ?? false) || (o.test?.(v) ?? false);

/* words of a command line, quotes keep spaces: a system="x y" -> ['a', 'system=x y'] */
export function words(line) {
  return [...String(line).matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(m => m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
}

/* the options in one line, choices written out where they are few:
 * 'tools=emulated|recon|native|none role ... name'
 */
export const optionUsage = () => OPTIONS.map(o => (o.values?.length <= 4 ? `${o.name}=${o.values.join('|')}` : o.name)).join(' ');

/* the problem of one name=value, '' when it is fine */
export function optionFault(name, value) {
  const o = byName.get(name);

  if(!o) return `unknown option ${name}=`;
  const bad = (o.list ? value.split(',') : [value]).filter(v => !accepts(o, v));
  if(bad.length && name === 'role') return `role=: ${JSON.stringify(bad[0])} is not ${o.values.join(', ')}, @file or a sentence`;
  if(bad.length) return `${name}=: ${JSON.stringify(bad[0])} is not one of ${o.values?.join(', ') ?? o.help}`;
  return '';
}

/* a model may be braced, /agent bridge:{gemini,deepseek} opens one agent per name.
 *
 *   string  model  the first word of /agent, braced or not
 *
 *   returns  the model names to open
 */
export function expandModel(model) {
  const m = /\{([^}]+)\}/.exec(model);
  if(!m) return [model];
  return m[1].split(',').map(p => model.replace(/\{[^}]+\}/, p.trim()));
}

/* a model word that no list the session knows has; '' when it is in one.
 * a bridge: must be in BRIDGES; auto, auto:... and fusion are always ok;
 * an empty or null list accepts, so nothing is checked for that kind.
 */
export function modelFault(model, { ollama = null, remote = null, local = false, own = null, named = null } = {}) {
  /* another provider's model (named: providerPrefix(model)): no list of it
     is at hand */
  if(named && !['ollama', 'bridge'].includes(named.provider) && (!['freellm', 'openai'].includes(named.provider) || (own && own !== named.provider))) return '';

  if(model === 'fusion' || /^auto(:|$)/.test(model)) return '';

  if(model.startsWith('bridge:')) return BRIDGES.includes(model) ? '' : `${model}: not a model (/model list)`;

  let name = model, list = local ? ollama : remote;
  if(model.startsWith('ollama:') || model.startsWith('ollama/')) { name = model.slice(7); list = ollama; }
  else if(model.startsWith('freellm:') || model.startsWith('openai:')) { name = model.slice(model.indexOf(':') + 1); list = remote; }

  if(!list || !list.length) return '';
  return list.includes(name) || list.includes(`${name}:latest`) ? '' : `${model}: not a model (/model list)`;
}

/* the system prompt of role= and system=, '' without either.
 *
 *   string    role, system  text, @FILE, or for role a preset or *.md path;
 *                           quotes around a role's text are dropped
 *   function  read          path -> its text, null when it cannot be read
 */
export function systemPrompt(role, system, read) {
  const part = (name, v) => {
    if(!v || (name === 'role' && ROLES.includes(v))) return '';

    const file = v.startsWith('@') ? v.slice(1) : name === 'role' && /^\S+\.md$/.test(v) ? v : null;
    if(file === null) return name === 'role' ? v.replace(/^(["'])([\s\S]*?)\1?$/, '$2').trim() : v;

    const text = read(file);
    if(text == null) throw new Error(`${name}=: cannot read ${file}`);
    return text.trim();
  };

  return [part('role', role), part('system', system)].filter(Boolean).join('\n\n');
}

/* parse the argument text of /monitor.
 *
 *   string  args  everything after "/monitor", e.g. 'agent-1 auto tools'
 *
 *   returns  { ok, target: agent id, model or null, values, errors }
 */
export function parseMonitor(args) {
  const r = { ok: true, target: null, values: {}, errors: [] },
    channels = [];
  const put = (name, value, w) => {
    if(name in r.values) r.errors.push(`${JSON.stringify(w)}: ${name} given twice`);
    else r.values[name] = value;
  };

  if(/["']/.test(String(args).replace(/"[^"]*"|'[^']*'/g, ''))) r.errors.push('a quote is not closed');

  words(args).forEach((w, i) => {
    const prompt = /^(role|system)=([\s\S]*)$/.exec(w),
      size = /^(replies|tools|results|reasoning)=(.*)$/.exec(w);

    if(prompt) {
      const fault = optionFault(prompt[1], prompt[2]);

      if(fault) r.errors.push(fault);
      else put(prompt[1], prompt[2], w);
    } else if(size) {
      const name = MONITOR_SIZES[size[1]];

      if(optionFault(name, size[2])) r.errors.push(`${JSON.stringify(w)}: a size is a number of characters`);
      else put(name, size[2], w);
    } else if(w === 'off') put('monitor', 'off', w);
    else if(/^(show|ask|auto)$/.test(w)) put('act', w, w);
    else if(/^(turn|rounds:[1-9]\d*)$/.test(w)) put('on', w, w);
    else if(w === 'replies' || w === 'tools') channels.push(w);
    else if(w === 'recap') r.recap = true;
    else if(i === 0 && !w.includes('=')) r.target = w;
    else r.errors.push(`${JSON.stringify(w)} is not off, show, ask, auto, turn, rounds:N, replies, tools, recap, a size=N, role= or system=`);
  });

  if(channels.length) for(const c of ['replies', 'tools']) r.values[`monitor-${c}`] = channels.includes(c) ? 'on' : 'off';
  if(r.values.monitor === 'off' && (r.recap || Object.keys(r.values).length > 1)) r.errors.push('off goes alone');

  r.ok = !r.errors.length;
  return r;
}

/* parse the argument text of /agent.
 *
 *   string  args  everything after "/agent"
 *
 *   returns  { ok, action: 'dialog'|'start'|'list'|'say'|'show'|'close'|'replay'|'delete'|'set', model, id, text, values, errors }
 */
export function parseAgent(args) {
  const [first, ...rest] = words(args);
  const r = { ok: true, action: 'dialog', model: null, id: null, text: '', values: {}, errors: [] };

  if(first === undefined) return r;

  if(SUBCOMMANDS.includes(first)) {
    /* the text of say goes through as typed, quotes and spacing included */
    const raw = /^\s*\S+\s*(\S*)\s*([\s\S]*)$/.exec(args);

    r.action = first;
    r.id = raw[1] || null;
    r.text = raw[2].trimEnd();

    /* /agent monitor off: a switch, not an id */
    if(first == 'monitor' && /^(on|off)$|^monitor|=/.test(r.id ?? '')) {
      r.text = `${r.id} ${r.text}`.trimEnd();
      r.id = null;
    }
    /* /agent replay 2: the count, with no id */
    if(first == 'replay') {
      if(/^(\d+|new)$/.test(r.id ?? '')) [r.id, r.text] = [null, `${r.id} ${r.text}`.trimEnd()];
      if(r.text && !/^([1-9]\d*|new)$/.test(r.text)) r.errors.push('replay: the count of replies, a number, or new');
    }
    /* /agent set style=terse: no id */
    if(first == 'set') {
      if(/=/.test(r.id ?? '')) [r.id, r.text] = [null, `${r.id} ${r.text}`.trimEnd()];
      for(const w of words(r.text)) {
        const [name, value] = w.split('=');

        if((/^(style|write)$/.test(name) && !optionFault(name, value)) || (name === 'tools' && /^(emulated|recon)$/.test(value)) || (name === 'live' && !optionFault(name, value))) r.values[name] = value;
        else r.errors.push(`set: ${JSON.stringify(w)} is not tools=emulated|recon, write=files|heredoc, style=readable|terse or live=on|off`);
      }
      if(!r.text) r.errors.push('set: tools=emulated|recon, write=files|heredoc, style=readable|terse or live=on|off');
    }
    if(first == 'say' && !r.id) r.errors.push('say: which agent?');
    if(first == 'say' && !r.text) r.errors.push('say: no text');
    if(first == 'monitor')
      for(const w of words(r.text)) {
        const [name, value] = /^(on|off)$/.test(w) ? ['monitor', w] : w.split('=');

        const known = name.startsWith('monitor') || name === 'act' || (name === 'on' && /^(turn|rounds:[1-9]\d*)$/.test(value));

        if(known && value !== undefined && !optionFault(name, value)) r.values[name] = value;
        else r.errors.push(`monitor: ${JSON.stringify(w)} is not on, off, act=show|ask|auto, on=turn|rounds:N, monitor-replies=on|off or monitor-tools=on|off`);
      }
  } else {
    r.action = 'start';
    r.model = first;

    if(first.includes('=')) r.errors.push('the model comes first: /agent MODEL name=value');
    if(/["']/.test(String(args).replace(/"[^"]*"|'[^']*'/g, ''))) r.errors.push('a quote is not closed');

    for(const w of rest) {
      const at = w.indexOf('='),
        name = w.slice(0, at),
        value = w.slice(at + 1),
        fault = at < 1 ? `${JSON.stringify(w)} is not name=value` : optionFault(name, value);

      if(fault) r.errors.push(fault);
      else if(name in r.values) r.errors.push(`${name}= given twice`);
      else r.values[name] = value;
    }

    if('drives' in r.values && 'watches' in r.values) r.errors.push('drives= and watches= exclude each other');
    if(!r.model.startsWith('bridge:')) for(const n in r.values) if(byName.get(n).bridge) r.errors.push(`${n}= is for bridge:SITE models`);
  }

  r.ok = !r.errors.length;
  return r;
}

/* the value of every option and where it comes from.
 *
 *   object  typed       name -> value from the command line
 *   object  remembered  name -> value chosen last time
 *   string  model       bridge options are left out for other models
 *
 *   returns  name -> { value, from: 'typed'|'remembered'|'recommended' }
 */
export function resolveOptions(typed = {}, remembered = {}, model = '') {
  const out = {};

  for(const o of OPTIONS) {
    if(o.bridge && model && !model.startsWith('bridge:')) continue;
    if(o.name in typed) out[o.name] = { value: typed[o.name], from: 'typed' };
    else if(o.name in remembered && !optionFault(o.name, remembered[o.name])) out[o.name] = { value: remembered[o.name], from: 'remembered' };
    else if(o.def !== undefined) out[o.name] = { value: o.def, from: 'recommended' };
  }

  /* a reviewer follows lap by lap: it is sent the work, while it runs */
  if(out.role.value === 'reviewer' && !typed.drives) {
    if(out.monitor.from === 'recommended') out.monitor = { value: 'on', from: 'recommended' };
    if(out.on.from === 'recommended') out.on = { value: 'rounds:4', from: 'recommended' };
  }

  /* asking for reports is asking to be sent them */
  if(wanted(out) && out.monitor.from === 'recommended') out.monitor = { value: 'on', from: 'recommended' };

  /* a monitor or reviewer watches unless told to drive */
  if(['monitor', 'reviewer'].includes(out.role.value) && !out.watches && !typed.drives) out.watches = { value: 'main', from: 'recommended' };

  /* one target: the typed one wins, else watching */
  if(typed.drives) delete out.watches;
  else if(out.watches) delete out.drives;
  return out;
}

/* the on= that was said: 'turn' or 'rounds:N', '' for the default */
function wanted({ on }) {
  return on && on.from !== 'recommended' && /^(turn|rounds:\d+)$/.test(on.value) ? on.value : '';
}

/* every how many tool rounds a planner checks its own worker.
 *
 *   object  options  resolved, { name: { value, from } }
 *   string  mode     'manual' | 'auto', as it is now
 *
 *   returns  rounds, Infinity on trouble only, 0 never
 */
export function workerWatch(options, mode) {
  const said = wanted(options);

  if(!(options.allow?.value ?? '').split(',').includes('interrupt')) return 0;
  if(said) return said === 'turn' ? Infinity : Number(said.slice(7));
  return mode === 'auto' ? 4 : 0;
}

/* completions for the last word of an /agent option list.
 *
 *   'ro'          -> ['role=', 'rounds=']
 *   'mode=a'      -> ['mode=auto']
 *   'feed=brief,' -> ['feed=brief,index', ...]
 */
export function completeOption(word, typed = {}) {
  const at = word.indexOf('=');

  if(at < 0) return OPTIONS.filter(o => !(o.name in typed) && o.name.startsWith(word)).map(o => o.name + '=');

  const o = byName.get(word.slice(0, at)),
    value = word.slice(at + 1),
    comma = o?.list ? value.lastIndexOf(',') + 1 : 0,
    done = value.slice(0, comma).split(','),
    head = word.slice(0, at + 1) + value.slice(0, comma);

  return (o?.values ?? []).filter(v => v.startsWith(value.slice(comma)) && !done.includes(v)).map(v => head + v);
}

/* values offered where any number is taken */
export const SAMPLES = { turns: ['10', '40', '100'], cap: ['100000', '300000', '1000000'], rounds: ['1', '3', '5'], 'max-chars': ['20000', '50000', '100000'] };

/* what an option takes besides its listed values */
const FREE = { role: ['FILE'], system: ['TEXT'], feed: ['turns:N'], on: ['rounds:N'], chat: ['URL'], name: ['NAME'] };

/* paneSynopsis: the lines of the help pane for '/agent' or '/planner': the
 * command forms, then every option with every value it can be marked at.
 */
export function paneSynopsis(cmd) {
  const sites = `bridge:${BRIDGES.map(b => b.slice('bridge:'.length)).join('|')}|MODEL`;
  const options = OPTIONS.map(o => `[${o.name}=${[...(o.values ?? SAMPLES[o.name] ?? []), ...(FREE[o.name] ?? [])].join('|')}]`).join(' ');

  return [
    `${cmd} ${sites}${cmd === '/planner' ? ' GOAL' : ''}`,
    ...(cmd === '/agent' ? ['/agent say ID GOAL · list · show ID · close ID · replay ID [N] · delete ID · monitor ID [on|off]'] : []),
    options,
  ];
}

/* the usage line: /agent MODEL [tools=emulated|recon|...] ... */
export function agentSynopsis() {
  return '/agent MODEL ' + OPTIONS.map(o => `[${o.name}=${o.name == 'allow' ? 'CALL,...' : (o.values?.join('|') ?? o.name.toUpperCase())}]`).join(' ');
}
