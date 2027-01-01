/* /agent and /planner: the planners of this session.
 *
 *   /agent MODEL [name=value ...]   open a planner; a held bridge:SITE is replaced
 *   /agent say ID TEXT              give it a goal and run it
 *   /say ID                         open it again as it was last opened
 *   /say ID N                       send /view panel N to it again
 *   /agent list | show ID | close ID
 *   /agent replay ID [N]            act on the chat's last N replies (1)
 *   /agent delete ID                delete its chat on the site, asked first
 *   /agent monitor ID [on|off]      send it the main model's turns, or not
 *   /monitor [MODEL|ID] [WORD ...]  the same in plain words
 *   /planner MODEL [name=value ...] GOAL   open and run in one line
 *   /review ID|MODEL [name=value ...] [FILE ...]   review, then commit
 *   /review                                        its form
 *
 * a planner stays open until it is closed, over a restart of the session too;
 * say opens a closed one again with the model and options it had (remember.js)
 */
import { pickMessages } from '../session/context-edit.js';
import { messageText } from '../tui/context-view.js';
import { loadFile } from 'std';
import { note } from '../look.js';
import { logTurn } from '../session/persist.js';
import { renderReport } from '../session/report.js';
import { sessionReport } from '../session/session-report.js';
import { runtime } from '../session/runtime.js';
import { joinPanels, panels } from '../session/state.js';
import { piped } from '../ansi.js';
import { ViewSelector } from '../selector/view.js';
import { agentDialog, runForm } from '../commands/dialogs.js';
import { dialogsOn } from '../config.js';
import { agentSynopsis, parseAgent, parseMonitor, resolveOptions, expandModel, words, modelFault } from './agent-options.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { providerPrefix } from '../agent/provider-prefix.js';
import { parseReview } from './review-options.js';
import { afterReview } from './review-tasks.js';
import { reflow } from './block.js';
import { dropChat, openAgents, rememberAgent, remembered, rememberedAgents, setOpen, publishAgents } from './remember.js';
import { syncText } from './sync.js';
import { openPlanner, ended } from './run.js';
import { commandNote } from '../agent/harness-command.js';

const agents = new Map();
/* id -> model of the planners still opening */
const opening = new Map();
/* the lowest agent-N no open agent has */
function freeId() {
  let n = 1;
  while(agents.has(`agent-${n}`) || opening.has(`agent-${n}`)) n++;
  return `agent-${n}`;
}

const say = (text, look) => {
  commandNote(text, look);
  console.log(note(text, look));
};

/* the id of the open agent that holds `model`'s web chat, else undefined: chat-bridge names the chat after
 * the session, so a second agent on one bridge:SITE would write into it */
export const bridgeHolder = (model, open) => (model.startsWith('bridge:') ? [...open].find(a => a.model === model)?.id : undefined);

/* a word that no list the session knows has is refused; no list accepts.
 * the lists are gathered as lib/commands/model.js gathers them; the first
 * faulty model is thrown.
 */
async function checkModels(models, client) {
  const raw = runtime.opts?.provider === 'openai' ? await client.listModels().catch(() => null) : null,
    remote = raw ? [...raw.map(m => m.name), ...[...runtime.availability?.byModel?.keys() ?? []]] : null;

  for(const m of models) {
    const fault = modelFault(m, { ollama: ollamaModels(), remote, local: runtime.opts?.provider === 'ollama', own: runtime.opts?.label ?? runtime.opts?.provider, named: providerPrefix(m) });
    if(fault) throw new Error(fault);
  }
}

/* a new agent, or the closed one `again` under its old id. `replace`: the
 * open agent holding this web chat makes way, and the new one takes its id
 * unless name= says another
 */
async function open(model, { name, ...values }, client, { again, replace = false, sendAll = false } = {}) {
  const holder = bridgeHolder(model, agents.values());
  if(holder && !replace) throw new Error(`${holder} already uses ${model}: /say ${holder} GOAL, or /agent close ${holder} first`);
  if(name && name !== holder && agents.has(name)) throw new Error(`${name} is open: /agent close ${name} first`);

  const pending = bridgeHolder(model, [...opening].map(([id, model]) => ({ id, model })));
  if(pending) throw new Error(`${pending} is still opening ${model}`);

  const id = again ?? name ?? holder ?? freeId();
  if(opening.has(id)) throw new Error(`${id} is still opening`);
  opening.set(id, model);

  const old = agents.get(holder ?? id),
    agent = await openPlanner({ model, options: resolveOptions(values, {}, model), client, id, sendAll }).finally(() => opening.delete(id));

  /* only now: a failed open keeps the old one */
  old?.close();
  if(holder) agents.delete(holder);

  agents.set(id, agent);
  rememberAgent(id, model, values, sendAll);
  if(holder && holder !== id) setOpen(holder, false);
  setOpen(id, true);
  runtime.planners = agents; /* the status pane lists them */
  runtime.monitorRound = monitorRound;
  runtime.tui?.drawPane();
  runtime.repl?.addCleanupHandler(() => agent.close());
  say(`${id}: ${old ? 'replaced, ' : ''}planner ${model}; transcript ${agent.transcript}`, 'architect');
  await catchUp(agent);
  /* typed, not a reopen: the chat is told its role */
  if(!again && values.role === 'reviewer') await introduce(agent);
  return agent;
}

/* replies of the agent's chat that never reached the harness; a chat that
 * cannot be read does not stop the agent
 */
async function catchUp(agent, last = 0, ask = true) {
  try {
    const end = await agent.catchUp(last, ask);

    if(end) ended(agent.id, `${end.ok ? 'done' : 'stopped'} after ${end.turns} replies`, reflow(end.summary), end.ok ? 'architect' : 'warn');
  } catch(e) {
    say(`${agent.id}: the chat's replies were not read back: ${e.message}`, 'warn');
  }
}

/* a new reviewer's chat, and what it suggests to do next */
async function introduce(agent) {
  try {
    const end = await agent.introduce();

    if(!end) return;
    ended(agent.id, 'reviewer', end.summary, 'architect');
    await afterReview({ ...end, ok: true }, {}, {
      choose: runtime.repl?.choose && ((q, choices) => runtime.repl.choose(q, choices, { message: q })),
      prepare: option => agent.prepare(option),
      run: goal => run(agent, goal),
      queue: runtime.repl && (line => runtime.repl.restoreQueue([line])),
      say: text => say(`${agent.id}: ${text}`, 'architect'),
    });
  } catch(e) {
    say(`${agent.id}: the chat was not told its role: ${e.message}`, 'warn');
  }
}

/* the open agent `id`, else the remembered one opened again, else undefined */
async function revive(id, client) {
  const was = agents.get(id) ? null : remembered(id);

  return was ? open(was.model, was.values, client, { again: id, sendAll: was.sendAll }) : agents.get(id);
}

/* opens the agents the session was left with, one that fails is reported
 * and stays listed for the next start
 */
export async function reopenAgents(client) {
  for(const id of openAgents()) {
    try {
      await revive(id, client);
    } catch(e) {
      say(`/agent: ${id} not opened again: ${e.message}`, 'warn');
    }
  }
}

/* a GOAL of only numbers (or #number) is those /view panels, sent again;
 * msg:SEL is those messages of the context, report:[N|all] TEXT is TEXT and
 * the report of those turns.
 */
async function run(agent, goal) {
  const selection = /^msg:\s*([\s\S]*)$/i.exec(goal.trim())?.[1];

  if(selection !== undefined) {
    const { picked, error } = pickMessages(selection, runtime.agent.messages);

    if(error) return say(`${agent.id}: ${error}`, 'warn');
    goal = picked.map(i => messageText(runtime.agent.messages[i], i)).join('\n\n');
  }

  const [, turns, ask] = /^report:\s*(\d+|all)?(?:\s+([\s\S]*))?$/i.exec(goal.trim()) ?? [];

  if(/^report:/i.test(goal.trim())) goal = [ask, renderReport(sessionReport({ last: turns === 'all' ? Infinity : +(turns ?? 1) }))].filter(Boolean).join('\n\n');

  /* numbers and ids of running planners send those panels, words are a goal */
  const sel = ViewSelector.parse(goal.trim()),
    wanted = !sel.error && sel.items.length > 0 && sel.items.every(({ value: v }) => v.panel !== undefined || runtime.planners?.has(v.agent)),
    picked = wanted ? sel.named(panels) : null;

  if(picked?.missing) {
    const bad = sel.items.find(({ value: v }) => v.panel !== undefined && !panels[v.panel - 1]).value.panel;
    return say(`${agent.id}: no /view ${bad}${panels.length ? `, panels are 1-${panels.length}` : ''}`, 'warn');
  }

  const list = picked?.list.length ? picked.list : null,
    text = !list ? goal : list.length === 1 ? list[0].text : joinPanels(list),
    now = agent.interject(text);

  if(now) return say(now === 'sent' ? `${agent.id}: sent now, in place of the reply it was waiting for` : `${agent.id}: it is running a task, this goes out with its next message`);

  const end = await (list ? agent.resend(text) : agent.run(goal));
  const tasks = end.done.map(d => `${d.id} ${d.files.join(', ')}`).join('; ');

  /* for /report */
  if(runtime.usageSession) logTurn(runtime.client, runtime.usageSession, { type: 'agent-run', at: Date.now(), agent: agent.id, model: agent.model, goal: goal.slice(0, 200), ok: end.ok, replies: end.turns, summary: String(end.summary ?? '').slice(0, 1500), files: [...new Set(end.done.flatMap(d => d.files))] });

  /* reflowed here: the changed line must not keep the summary on one */
  ended(agent.id, `${end.ok ? 'done' : 'stopped'} after ${end.turns} replies`, `${reflow(end.summary)}${tasks ? `\n\nchanged: ${tasks}` : ''}`, end.ok ? 'architect' : 'warn');
}

/* who monitors the main model, and how */
function listMonitors() {
  say([...agents.values()].map(a => `${a.id}  ${a.model}  monitor ${a.monitoring ? `on  ${a.monitorSettings}` : 'off'}  ${syncText(a.behind)}`).join('\n') || 'no agents');
}

/* change what an open agent is sent; also what /say reopens it with */
async function switchMonitor(agent, values, recap = false) {
  agent.setMonitor(values);
  const was = remembered(agent.id);

  if(was) rememberAgent(agent.id, was.model, { ...was.values, ...values, monitor: agent.monitoring ? 'on' : 'off' }, was.sendAll);
  say(`${agent.id}: monitor ${agent.monitoring ? `on, ${agent.monitorSettings}` : 'off'}`);
  if(!agent.monitoring) return;
  if(recap) {
    const n = await agent.recap();

    say(n ? `${agent.id}: recap of ${n} messages sent` : `${agent.id}: no recap sent, in sync or nothing to tell`);
    if(piped) await agent.drain();
  } else if(agent.behind !== 0) say(`${agent.id}: ${syncText(agent.behind)}; /monitor ${agent.id} recap sends ${agent.behind ? 'them' : 'the context'}`);
}

/* style=, tools= and write= of an open agent, in effect from its next message */
function switchModes(agent, { live, ...values }) {
  if(live) {
    agent.setLive(live === 'on');

    const kept = remembered(agent.id);

    if(kept) rememberAgent(agent.id, kept.model, { ...kept.values, live }, kept.sendAll);
    say(`${agent.id}: live=${live}, ${agent.live ? 'replies of its chat take effect now' : 'its replies take effect during a run'}`);
    if(!Object.keys(values).length) return;
  }

  agent.setModes(values);
  const was = remembered(agent.id);

  if(was) rememberAgent(agent.id, was.model, { ...was.values, ...values }, was.sendAll);
  say(`${agent.id}: tools=${agent.modes.tools} write=${agent.modes.write} style=${agent.modes.style}, the chat is told with the next message`);
}

/* /monitor: parseMonitor's words applied to an agent, opened for a MODEL */
export async function cmdMonitor(prompt, client) {
  const { ok, target, values, errors, recap } = parseMonitor(prompt.slice('/monitor'.length).trim());

  if(!ok) return say(`/monitor: ${errors.join('; ')}`, 'warn');
  if(!target && !recap && !Object.keys(values).length) return listMonitors();

  const agent = target ? (agents.get(target) ?? [...agents.values()].find(a => a.model === target)) : agents.size === 1 ? agents.values().next().value : null,
    set = { monitor: 'on', ...values };

  try {
    if(agent) return await switchMonitor(agent, set, recap);
    if(!target) return say(`/monitor: ${agents.size ? `which agent? ${[...agents.keys()].join(', ')}` : 'no agents: /monitor MODEL opens one'}`, 'warn');

    const closed = remembered(target);
    if(closed || /^agent-\d+$/.test(target) || set.monitor === 'off') return say(`/monitor: no open agent ${target}${closed ? `: /say ${target} opens it again` : ''}`, 'warn');

    await checkModels(expandModel(target), client);
    for(const m of expandModel(target)) {
      const opened = await open(m, set, client, { replace: true });

      if(recap) await switchMonitor(opened, {}, true);
    }
    listMonitors();
  } catch(e) {
    say(`/monitor: ${e.message}`, 'warn');
  }
}

export async function cmdAgent(prompt, client, formed = false) {
  const r = parseAgent(prompt.slice('/agent'.length).trim());

  if(!r.ok) return say(`/agent: ${r.errors.join('; ')}`, 'warn');
  if(r.action === 'dialog' && !formed && !piped && runtime.repl && dialogsOn()) {
    const line = await runForm('/agent');

    if(line === null) return;
    return line === undefined ? agentDialog() : cmdAgent(line, client, true);
  }
  if(r.action === 'dialog') return say(`${agentSynopsis()}\n/agent say ID GOAL | monitor ID [on|off] | set ID tools=recon|emulated write=files|heredoc style=terse|readable live=on|off | list | show ID | close ID | replay ID [N] | delete ID`);
  if(r.action === 'list') return say([...agents.values()].map(a => `${a.id}  ${a.model}  ${a.goals} goals, ${a.session.messages.length / 2} replies${a.monitoring ? ', monitor' : ''}`).join('\n') || 'no agents');

  try {
    if(r.action === 'start') {
      const models = expandModel(r.model);
      if(r.values.name && models.length > 1) return say('/agent: name= is for one model', 'warn');
      await checkModels(models, client);
      for(const m of models) await open(m, r.values, client, { replace: true });
      return;
    }

    if(r.action === 'monitor' && !r.id && !Object.keys(r.values).length) return listMonitors();

    /* show, monitor and close without an id mean the only open agent */
    const id = r.id ?? (agents.size === 1 ? agents.keys().next().value : null);
    if(!id) return say(`/agent ${r.action}: ${agents.size ? `which agent? ${[...agents.keys()].join(', ')}` : 'no agents'}`, 'warn');

    const agent = r.action === 'say' ? await revive(id, client) : agents.get(id);
    if(!agent) return say(`/agent: no agent ${id}`, 'warn');
    if(r.action === 'say') return await run(agent, r.text);
    if(r.action === 'monitor') return switchMonitor(agent, r.values);
    if(r.action === 'set') return switchModes(agent, r.values);
    /* new: the unanswered ones, without asking (live=on queues it) */
    if(r.action === 'replay') return r.text === 'new' ? await catchUp(agent, 0, false) : await catchUp(agent, Number(r.text || 1));
    /* a chat that stays leaves its agent open */
    if(r.action === 'delete' && !(await agent.deleteChat())) return;
    if(r.action === 'show') {
      const transcript = loadFile(agent.transcript) ?? '(nothing yet)';

      commandNote(transcript);
      return console.log(transcript);
    }

    agent.close();
    agents.delete(id);
    setOpen(id, false);
    dropChat(id);
    runtime.tui?.drawPane();
    say(`${id} closed${agent.model.startsWith('bridge:') ? '; its web chat stays' : ''}`);
  } catch(e) {
    say(`/agent: ${e.message}`, 'warn');
  }
}

/* every monitor=on planner gets the turn that just ended; piped input waits
 * for the answers, a terminal does not
 */
export async function monitorTurn() {
  for(const agent of agents.values()) {
    try {
      await agent.observe();
      if(piped) await agent.drain();
    } catch(e) {
      say(`${agent.id}: ${e.message}`, 'warn');
    }
    if(runtime.stopRequested) break;
  }
  runtime.stopRequested = false;
  /* the clients show how far behind each agent is */
  publishAgents();
}

/* a tool round of the main model ended.
 *
 *   returns  the advice of act=auto monitors to add to the turn, or ''
 */
export async function monitorRound() {
  const out = [];

  for(const agent of agents.values()) {
    try {
      out.push(await agent.round());
    } catch(e) {
      say(`${agent.id}: ${e.message}`, 'warn');
    }
  }
  return out.filter(Boolean).join('\n');
}

export async function cmdSay(prompt, client) {
  const m = /^\/say\s+(\S+)(?:\s+([\s\S]+))?$/.exec(prompt.trim());
  if(!m) return say(`usage: /say ID [GOAL] (short for /agent say ID GOAL)${Object.entries(rememberedAgents()).map(([id, a]) => `\n  ${id}  ${a.model}`).join('')}`, 'warn');
  if(m[2]) return cmdAgent(`/agent say ${m[1]} ${m[2]}`, client);

  try {
    const isOpen = agents.has(m[1]),
      agent = await revive(m[1], client);

    if(!agent) return say(`/say: no agent ${m[1]}`, 'warn');
    if(isOpen) say(`${agent.id}: already open, planner ${agent.model}; /say ${agent.id} GOAL`);
  } catch(e) {
    say(`/say: ${e.message}`, 'warn');
  }
}

/* the agents of the session: open now, or left open for a restart */
export const allAgents = () => [...new Set([...agents.keys(), ...openAgents()])];

/* is `id` an open agent, or a closed one /say can open again */
export const knownAgent = id => agents.has(id) || !!remembered(id);

/* give the agent `id` a text made by a command: as /say does, or as
 * background when it is a brief
 */
export async function sayTo(id, text, client, { brief = false } = {}) {
  try {
    const agent = await revive(id, client);

    if(!agent) return say(`to=${id}: no agent ${id}`, 'warn');
    if(brief) await agent.tell(text);
    else await run(agent, text);
  } catch(e) {
    say(`to=${id}: ${e.message}`, 'warn');
  }
}

/* words up to the last name=value are options, the rest is the goal */
export async function cmdPlanner(prompt, client) {
  const m = /^\/planner\s+(\S+)((?:\s+[\w-]+=(?:"[^"]*"|'[^']*'|\S+))*)\s+([\s\S]+)$/.exec(prompt.trim());

  if(!m) return say('usage: /planner MODEL [name=value ...] GOAL, e.g. /planner bridge:deepseek mode=auto add a --help option', 'warn');

  const r = parseAgent(m[1] + m[2]);
  if(!r.ok) return say(`/planner: ${r.errors.join('; ')}`, 'warn');

  try {
    await checkModels([r.model], client);
    const agent = await open(r.model, r.values, client);

    await run(agent, m[3].trim());
    say(`${agent.id} stays open: /agent say ${agent.id} NEXT GOAL, or /agent close ${agent.id}`);
  } catch(e) {
    say(`/planner: ${e.message}`, 'warn');
  }
}

/* ID is an open planner; a MODEL is opened first. A bare /review is its form */
export async function cmdReview(prompt, client, formed = false) {
  const args = words(prompt.trim()).slice(1);
  const usage = 'usage: /review ID|MODEL [history=N] [include=...] [files=session|all] [note="..."] [plan=ask|yes|no] [recon=yes|no] [tasks=NAME] [mode=manual|auto] [FILE ...]';

  if(!args.length && !formed && !piped && runtime.repl) {
    const line = await runForm('/review');

    if(line === null) return;
    if(line !== undefined) return cmdReview(line, client, true);
  }

  const { who, paths, open: more, how, errors } = parseReview(args);

  if(!who) return say(usage, 'warn');
  if(errors.length) return say(`/review: ${errors.join('; ')}`, 'warn');

  try {
    let agent = await revive(who, client);

    if(!agent) {
      if(/^agent-\d+$/.test(who)) return say(`/review: no agent ${who}`, 'warn');

      const r = parseAgent([who, ...more].join(' '));
      if(!r.ok || r.action !== 'start') return say(`/review: ${r.errors.join('; ') || usage}`, 'warn');
      await checkModels([r.model], client);
      agent = await open(r.model, r.values, client);
    } else if(more.length) return say(`/review: ${more[0]} is for opening a planner, ${who} is open`, 'warn');

    const end = await agent.review(paths, how);

    ended(agent.id, 'review', end.summary, end.ok ? 'architect' : 'warn');

    /* in auto mode nothing is asked: only plan=yes starts a round */
    const ask = !end.auto && runtime.repl?.choose;

    await afterReview(end, how, {
      choose: ask && ((q, choices) => runtime.repl.choose(q, choices, { message: q, detail: end.summary })),
      prepare: how.recon ? option => agent.prepare(option, how) : undefined,
      run: goal => run(agent, goal),
      queue: runtime.repl && (line => runtime.repl.restoreQueue([line])),
      say: text => say(`/review: ${text}`, 'architect'),
    });
  } catch(e) {
    say(`/review: ${e.message}`, 'warn');
  }
}
