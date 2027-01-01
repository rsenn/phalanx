/* what each /agent id of this session was opened with, so /say ID can open
 * it again: state.json `planners`, ID -> { model, values }.
 *
 * ```js
 * rememberAgent('agent-1', 'bridge:qwen', { mode: 'auto', chat: 'new' });
 * rememberSendAll('agent-1');
 * remembered('agent-1'); // { model: 'bridge:qwen', values: { mode: 'auto' }, sendAll: true }
 * ```
 *
 * chat=new is not kept: an agent opened again resumes its chat. state.json
 * `openPlanners` lists the ids not closed, which a restart opens again
 */
import { runtime } from '../session/runtime.js';
import { configDir, writeConfigFile } from '../config.js';
import { loadSessionState, saveSessionState, sessionFile } from '../session/session-cache.js';
import { loadFile } from 'std';
import { mkdir, remove } from 'quickjs:os';
import { quoted } from '../form.js';
import { messagesSince } from './sync.js';
import { activityOf } from './activity.js';

export const rememberedAgents = () => (runtime.cacheKey ? (loadSessionState(runtime.cacheKey).planners ?? {}) : {});

export const remembered = id => rememberedAgents()[id];

/* sendAll: "Yes, and stop asking" was answered for this agent */
export function rememberAgent(id, model, values, sendAll = false) {
  if(!runtime.cacheKey) return;

  const { chat, ...rest } = values;

  if(chat !== undefined && chat !== 'new') rest.chat = chat;
  saveSessionState(runtime.cacheKey, { planners: { ...rememberedAgents(), [id]: { model, values: rest, ...(sendAll ? { sendAll } : {}) } } });
  publishAgents();
}

/* the sync mark of each agent (doc/38_AGENT-SYNC.md) */
const syncMarks = () => (runtime.cacheKey ? (loadSessionState(runtime.cacheKey).plannerSync ?? {}) : {});

export const keptSync = id => syncMarks()[id] ?? null;

export function keepSync(id, mark) {
  if(!runtime.cacheKey || !mark) return;

  saveSessionState(runtime.cacheKey, { plannerSync: { ...syncMarks(), [id]: mark } });
  publishAgents();
}

/* the main messages `id` has not seen, null when it was never synced */
export function behindOf(id) {
  const mark = keptSync(id);

  return mark ? messagesSince(runtime.agent?.messages ?? [], mark).length : null;
}

export function rememberSendAll(id) {
  const was = remembered(id);

  if(was) rememberAgent(id, was.model, was.values, true);
}

export const openAgents = () => (runtime.cacheKey ? (loadSessionState(runtime.cacheKey).openPlanners ?? []) : []);

export function setOpen(id, open) {
  if(!runtime.cacheKey) return;

  const others = openAgents().filter(x => x !== id);

  saveSessionState(runtime.cacheKey, { openPlanners: open ? [...others, id] : others });
  publishAgents();
}

/* the web chats the open agents are on.
 *
 *   returns  [{ agent, site, url, chat, monitor, tools, write, style, line }], url '' and the
 *            site's chat id in `chat` for an agent without chat=URL; `line`
 *            is the /agent command that opens it as it is
 */
export function agentChats() {
  return openAgents().flatMap(id => {
    const { model, values } = remembered(id) ?? {},
      site = /^bridge:([\w-]+)$/.exec(model ?? '')?.[1];

    if(!site) return [];

    const url = /^https?:\/\//.test(values.chat ?? '') ? values.chat : '',
      chat = url ? '' : (keptCursor(site, runtime.opts?.name)?.chat ?? ''),
      words = Object.entries({ ...values, name: id }).map(([k, v]) => ` ${k}=${quoted(String(v))}`);

    return url || chat ? [{ agent: id, site, url, chat, monitor: values.monitor === 'on' || values.role === 'monitor', tools: values.tools ?? 'emulated', write: values.write ?? 'files', style: values.style ?? 'readable', role: values.role ?? 'planner', ...(values.live === 'on' ? { live: true } : {}), ...(activityOf(id) ? { activity: activityOf(id) } : {}), ...(keptSync(id) ? { behind: behindOf(id) } : {}), line: `/agent ${model}${words.join('')}` }] : [];
  });
}

/* the open agents by name: [{ name, role }] */
export const agentNames = () => openAgents().map(id => ({ name: id, role: remembered(id)?.values.role ?? 'planner' }));

/* tells the session's clients what agents it has and on which chats */
export const publishAgents = () => runtime.control?.update({ agents: agentNames(), chats: agentChats() });

/* the conversation of an API or local planner: planner-ID.json of the session */
const chatFile = id => sessionFile(runtime.cacheKey, `planner-${encodeURIComponent(id)}.json`);

export function saveChat(id, model, state) {
  if(runtime.cacheKey) writeConfigFile(chatFile(id), JSON.stringify({ model, ...state }));
}

export function dropChat(id) {
  if(runtime.cacheKey) remove(chatFile(id));
}

/* what saveChat() kept for this model under `id`, else null; another
 * model's conversation is dropped
 */
export function loadChat(id, model) {
  if(!runtime.cacheKey) return null;

  let saved = null;

  try {
    saved = JSON.parse(loadFile(chatFile(id)));
  } catch(e) {}
  if(saved && saved.model !== model) dropChat(id);

  return saved?.model === model ? saved : null;
}

/* how far a web chat's replies were handled, for every session on this
 * machine: planner/cursors.json
 *
 * ```js
 * keepCursor('qwen', 'my-session', { chat: 'be5…', cursor: 'c_6' });
 * keptCursor('qwen', 'my-session'); // { chat: 'be5…', cursor: 'c_6' }
 * keptCursor('qwen', 'my-session', 'other'); // null
 * ```
 *
 * without `chat`, the chat the session last had on that site
 */
const cursorFile = () => `${configDir()}/planner/cursors.json`;

function cursors() {
  try {
    return JSON.parse(loadFile(cursorFile())) ?? {};
  } catch(e) {
    return {};
  }
}

export function keepCursor(site, session, { chat, cursor }) {
  const all = cursors(),
    moved = all[`${site}@${session}`] !== chat;

  mkdir(configDir(), 0o700);
  mkdir(`${configDir()}/planner`, 0o700);
  writeConfigFile(cursorFile(), JSON.stringify({ ...all, [`${site}/${chat}`]: cursor, [`${site}@${session}`]: chat }));
  /* a new chat: its agent is found by this id */
  if(moved) publishAgents();
}

export function keptCursor(site, session, chat) {
  const all = cursors(),
    id = chat ?? all[`${site}@${session}`],
    cursor = id && all[`${site}/${id}`];

  return cursor ? { chat: id, cursor } : null;
}
