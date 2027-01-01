/* planner session: a chat that plans, a worker that edits, the harness between.
 *
 * ```js
 * const s = createPlanSession({ transport, recon, outbound, worker, check, ...io });
 * const end = await s.run('make greet() take a name');   // { ok, summary, turns }
 * ```
 *
 *   transport  async (messages) => reply text
 *   worker     async (spec, watch) => its final answer
 *   check      async (command) => { ok, output }
 *   diff       async (files) => text
 *   read/write (path) => text or null, (path, text) => void
 *
 * every message to the planner leaves through send(), which filters it.
 * `restored` is an earlier session's { messages, taskNo } to go on from
 */
import { followUp, handOver, parseVerdict, prepareText } from './review-reply.js';
import { gapTasks } from './review-tasks.js';
import { renderBoundedPrompt, validateBoundedPrompt } from '../agent/bounded-prompt.js';
import { shellWrites } from '../agent/check-state.js';
import { WRITE_TOOLS } from '../agent/modes.js';
import { makeWatch } from '../agent/watch.js';
import { checkAnchor } from './anchors.js';
import { fitReply } from './fit-reply.js';
import { heredocWrites, shellBlock, shellFault, shellOutside, withScratch } from './shell-recon.js';
import { parseReply, primingText, dirRules, toSpec, PROBE_TOOLS, WORK_TOOLS, callName, SHELL_LOOK } from './protocol.js';
import { rulesInForce } from './primed.js';
import { callsOnce } from './review-report.js';
import { assistantMessage, isUser, userMessage } from '../data/message.js';

/* a goal that only asks for a reply: 'hi! answer with BLAH' */
const REPLY_ONLY = /^\s*(?:(?:hello|hi|hey)\b[^.!?\n]{0,30}[.!?,]\s*)?(?:please\s+)?(?:(?:answer|reply|respond)(?:\s+(?:only|just))?\s+with|(?:just\s+)?say)\s+(?!(?:what|which|where|how|why|who|when|whether|if)\b)["'`]?[\w-]+(?:\s+[\w-]+){0,2}["'`]?\s*[.!]?\s*$/i;
const TEST_FILE = /(^|\/)tests?\/|(^|\/)test[-_]|\.(test|spec)\./;
const CHANGES = /(^|[;&|]\s*)(sudo\s+)?(rm|mv|cp|ln|chmod|chown|truncate|dd|mkfs|git\s+(commit|push|reset|checkout|restore|clean|stash|rebase|merge|apply))\b/;
const GATED = { push: /\bgit\b[^;|&\n]*\bpush\b/, commit: /\bgit\b[^;|&\n]*\bcommit\b/, install: /(\s|^)(--install|install)\b/ };
const BUSY = /\b429\b|too_fast|input_busy|rate.?limit|too many requests/i;
/* chat-bridge lost its tab or the browser; a new request opens another */
const TAB_LOST = /nothing answers on the browser's debugging port/i;
/* chat-bridge is gone or restarting, for up to 2 minutes of retries; asked
 * the same again it reads the reply it already has a prompt for
 */
const LOST = /\bECONNREFUSED\b|server closed before responding/i;
/* a chat site's login page, which only the user can get past */
const LOGIN = /\bwants a login\b/i;

/* chat-bridge's error object: { code, message, retry_after, reset_at, ... } */
function bridgeError(e) {
  try {
    return JSON.parse(e?.body).error ?? {};
  } catch {
    return {};
  }
}

/* what only the user can get past, or what waiting will not change */
function failureText(e, why) {
  const { code, reset_at } = bridgeError(e);

  if(code === 'verification_required') return `${why}: the site asks for a verification, solve it in the bridge browser tab, then send again`;
  if(reset_at) return `${why}: the quota resets ${new Date(reset_at * 1000).toLocaleString()}`;
  return why;
}

/* what to do about a failed send: { seconds, note } to try again, else null.
 * a prompt the bridge already typed into the page is not typed again
 */
function retryPause(error, why, tries) {
  const { code, retry_after, reset_at } = bridgeError(error);

  if(code === 'verification_required' || code === 'context_length_exceeded') return null;
  if(reset_at) {
    /* a used up quota: waiting helps only when it is back soon */
    const seconds = Math.ceil(reset_at - Date.now() / 1000);

    return seconds <= 300 && tries < 3 ? { seconds: Math.max(seconds, 1), note: 'planner quota is used up' } : null;
  }
  if(code === 'too_fast' && retry_after) return tries < 5 ? { seconds: Math.min(retry_after, 300), note: 'planner takes no prompt yet' } : null;
  if(BUSY.test(why)) return tries < 3 ? { seconds: Math.min(Number(error?.retryAfter) || 20 * (tries + 1), 300), note: 'planner is busy' } : null;
  if(TAB_LOST.test(why)) return tries < 2 && !/"prompt_sent":\s*true/.test(error?.body ?? '') ? { seconds: 5, note: 'planner lost its browser tab' } : null;
  if(LOST.test(why)) return tries < 24 ? { seconds: 5, note: 'planner connection lost (/stop gives up)' } : null;
  if(LOGIN.test(why)) return tries < 20 ? { seconds: 30, note: 'log in to the site in the bridge browser window (/stop gives up)' } : null;
  return null;
}

/* waits `seconds`, less when stopped() turns true: /stop ends a long retry
 * pause within half a second. sleepMs(ms) is the timer */
export async function waitOrStop(seconds, stopped, sleepMs) {
  for(let left = seconds * 1000; left > 0 && !stopped(); left -= 500) await sleepMs(Math.min(left, 500));
}

const tail = (text, n) => String(text ?? '').trimEnd().split('\n').slice(-n).join('\n');
const clip = (text, n) => (text.length > n ? `${text.slice(0, n)}\n[cut: ${text.length - n} more characters]` : text);
const inside = p => !!p && !p.startsWith('/') && !p.split('/').includes('..');

/* why a command may not run with these permissions, '' when it may */
export function forbidden(command, permissions = {}) {
  const hit = Object.keys(GATED).find(p => !permissions[p] && GATED[p].test(String(command ?? '')));

  return hit ? `${hit} is not permitted` : '';
}

/* a reply that meant to change files */
const WRITES = /\{\s*"(tasks|patch|redo)"|^(TASK|REDO):|^[ \t]*(\*\*)?(WRITE|PATCH)_FILE:/m;

/* a reply that meant to be a block, however broken */
export const TRIED_BLOCK = /\{\s*"(calls|tasks|redo|accept|patch|probe|explore|done)"|^(WRITE|PATCH)_FILE:|^(READ|TASK|REDO|DONE|PROBE|EXPLORE):|^ACCEPT[ \t]*$/m;

/* why a session ends when the user says no to a message */
const DECLINED = 'not sent, by your choice';

export function createPlanSession({
  transport,
  recon,
  outbound,
  worker,
  check,
  diff = async () => '',
  read,
  write,
  commit = async () => ({ ok: false, output: 'no commit' }),
  saveBrief = () => {},
  confirm = async () => true,
  propose = null /* (options) -> the result of the user's yes or no to /agent */,
  sleep = async () => {},
  log = () => {},
  stopped = () => false,
  wasCut = () => false,
  promptRead = () => 0,
  stopText = () => 'stopped by the user',
  permissions = {},
  maxChars = 12000,
  maxTurns = 40,
  maxRedo = 2,
  tokenCap = 100000,
  maxAsk = 2,
  watchEvery = 4,
  watching = true, /* or () => rounds between worker checks, 0 never */
  calls = ['explore'],
  fence = 'text',
  takenOver = false,
  rulesSent = false, /* the chat has them, the first goal goes alone */
  readable = false,
  shellLook = false, /* it may look with a ```sh block */
  shell = async () => null, /* asks, runs that block: output, null declined */
  dirs = {}, /* { root, scratch }: absolute, what a block may name freely */
  writeHeredocs = async () => null, /* asked for; null when declined */
  shellWrite = false, /* it writes files by here-document, not file blocks */
  restored = null,
  moved = '', /* goes on top of the rules: the chat saw another project */
  newDirs = false, /* it has the rules, with another scratchpad */
}) {
  const messages = [...(restored?.messages ?? [])],
    done = [];
  let queue = [],
    current = null,
    redos = 0,
    rejected = '', /* the task whose check failed last: no accept */
    refused = 0,
    taskNo = restored?.taskNo ?? 0,
    turns = 0,
    halted = '',
    primed = rulesSent || messages.length > 0, /* the planner has its rules */
    interjected = null, /* a /say made during a run */
    heading = '', /* goes on top of the next message, once */
    typed = false, /* the awaited reply answers words the user typed */
    waiting = false, /* for the planner's reply */
    unseen = false, /* a taken over chat that has not looked at anything */
    unwritten = ''; /* why the last writes of the planner were not made */
  /* a message that got no reply is not sent twice */
  if(isUser(messages.at(-1))) messages.pop();

  /* id -> files of a task whose check did not pass */
  const failed = new Map();

  /* the calls a shell block replaces */
  const LOOKS = ['file', 'grep', 'list', 'outline', 'imports', 'heads'];

  /* the modes the chat was last told */
  let told = { readable, shellLook: false, shellWrite: false };

  const rulesOfDirs = () => (dirs.root ? dirRules({ ...dirs, shellLook, shellWrite }) : '');
  /* the directory rules keep their paths, the rest of a message is cleaned */
  const cleaned = text => {
    const rules = rulesOfDirs();
    return rules
      ? String(text)
          .split(rules)
          .map(t => outbound.clean(t))
          .join(rules)
      : outbound.clean(text);
  };

  /* what changed since, '' for nothing */
  function modeNotice() {
    const lines = [];

    if(told.readable !== readable)
      lines.push(readable ? '» From here on, say in 1 to 3 short plain sentences what you learned and what you do next, before any block.' : '» From here on, no prose: send only the block, or the line, that is asked for.');
    if(told.shellLook !== shellLook)
      lines.push(
        shellLook
          ? `» From here on, ${SHELL_LOOK} Everything else stays as before.`
          : '» From here on, look at the project with READ: lines again, not with shell blocks.',
      );
    if(told.shellWrite !== shellWrite)
      lines.push(
        shellWrite
          ? "» From here on, write files with one ```sh block that holds only cat > PATH <<'EOF' here-documents (mkdir -p if needed), every file of the reply in it, each whole; the user sees the diff and decides. No WRITE_FILE:/PATCH_FILE: blocks."
          : '» From here on, write files as WRITE_FILE:/PATCH_FILE: blocks again, not by shell here-documents.',
      );
    if((newDirs || told.shellLook !== shellLook || told.shellWrite !== shellWrite) && dirs.root) lines.push(rulesOfDirs());
    newDirs = false;
    told = { readable, shellLook, shellWrite };
    return lines.join('\n');
  }

  const exists = path => read(path) != null;
  /* a plain line on top of a message, for the person who reads the web chat */
  const titled = (head, text) => (readable ? `» ${head}\n\n${text}` : text);
  const asked_for = c => [callName(c), c.path ?? c.pattern, c.from && `lines ${c.from}-${c.to ?? ''}`, c.in && `in ${c.in}`].filter(Boolean).join(' ');
  /* a worker that may build or test has to be able to run what it wrote */
  const tools = permissions.build || permissions.testsuite ? [...WORK_TOOLS, 'run_command'] : WORK_TOOLS;
  const usable = path => inside(path) && !outbound.hidden(path);

  let resumed = null;

  /* one message to the planner, null when the session has to end */
  async function send(text, what = 'message', files = '', resumable = false) {
    if(stopped()) halted = stopText();
    else if(turns >= maxTurns) halted = `${maxTurns} messages sent, giving up`;
    if(halted) return null;

    /* named files go whole, after the cut */
    let content = (what === 'repeat' ? cleaned(text) : clip(cleaned(text), maxChars * 2)) + (files && `\n\nFILES NAMED BY THE GOAL\n${outbound.clean(files)}`);

    if(!(await confirm(what, content))) {
      halted = DECLINED;
      return null;
    }

    /* a mode change is read first, then what else is announced */
    const notice = [modeNotice(), heading].filter(Boolean).join('\n');

    if(notice) content = `${notice}\n\n${content}`;
    heading = '';
    if(interjected !== null) typed = true;
    /* a /say made while no reply was awaited goes on top */
    messages.push(userMessage(interjected === null ? content : `${outbound.clean(interjected)}\n\n${content}`));
    interjected = null;
    log('harness', messages.at(-1).content);

    let cut = false;

    for(let tries = 0; ; tries++) {
      let reply = null,
        error = null;

      waiting = true;
      try {
        reply = String((await transport(messages, { resumable })) ?? '');
      } catch(e) {
        error = e;
      }
      waiting = false;

      /* a /say during the wait replaces the message, its reply is dropped */
      if(interjected !== null && !stopped()) {
        messages[messages.length - 1] = userMessage([notice, outbound.clean(interjected)].filter(Boolean).join('\n\n'));
        interjected = null;
        typed = true;
        log('harness', messages.at(-1).content);
        tries = -1;
        continue;
      }

      /* the site read only the start of it: that reply is not to be used */
      const read = error || cut ? 0 : promptRead();

      if(read > 200) {
        cut = true;
        maxChars = Math.min(maxChars, Math.floor((read - 100) / 2));
        messages[messages.length - 1] = userMessage(clip(messages.at(-1).content, read - 100));
        log('note', `the site read ${read} characters of the message: it is sent again, shorter`);
        tries = -1;
        continue;
      }

      if(!error) {
        turns++;
        messages.push(assistantMessage(reply));
        log('planner', reply);
        return reply;
      }

      /* the chat holds an unanswered reply the user wants handled first */
      if(error.code === 'chat_unanswered') {
        resumed = { reply: error.reply, text: messages.pop().content };
        return null;
      }

      {
        const e = error,
          why = String(e?.message ?? e),
          { code, max_chars } = bridgeError(e);

        /* a message the site cannot take is cut to what it can, once */
        if(!cut && !stopped() && code === 'context_length_exceeded' && max_chars > 200) {
          cut = true;
          maxChars = Math.min(maxChars, Math.floor((max_chars - 100) / 2));
          messages[messages.length - 1] = userMessage(clip(messages.at(-1).content, max_chars - 100));
          log('note', `the site takes ${max_chars} characters: the message is cut`);
          tries = -1;
          continue;
        }

        const pause = !stopped() && retryPause(e, why, tries);

        if(pause) {
          log('note', `${pause.note}, waiting ${pause.seconds} s: ${why}`);
          await sleep(pause.seconds);
          if(!stopped()) continue;
        }
        halted = stopped() ? stopText() : `planner: ${failureText(e, why)}`;
        return null;
      }
    }
  }

  /* guard and correction for one worker run */
  function watchFor(spec, { probe = false, changed }) {
    let steered = 0;
    /* a web chat adds code-block chrome around the one line asked for, and
     likes "STOP" where the verdict is INTERRUPT */
  const line = reply => {
    const m = /^[\s>*`_]*(NONE|NUDGE|AMEND|INTERRUPT|TASK_COMPLETE|STOP)\b[*`_]*[:!.,]?[*`_]*\s*(.*?)[*`_\s]*$/m.exec(String(reply ?? ''));

    if(!m) return 'NONE';
    if(m[1] === 'STOP') return `INTERRUPT: ${m[2] || 'the planner says stop'}`;
    return m[1] === 'NONE' ? 'NONE' : `${m[1]}: ${m[2]}`;
  };
  const every = typeof watching === 'function' ? watching() : watching ? watchEvery : 0;
    const ask = async prompt => {
      const reply = await send(titled('Checking on the worker while it works', `${prompt}\n\nAnswer with that one line only.`), 'observation');

      /* a check the user declines is left out, the worker goes on */
      if(reply === null && halted === DECLINED) halted = '';
      return line(reply);
    };
    const watch = makeWatch({ spec, reviewer: every ? { ask } : null, every: every || watchEvery, maxSteers: 3 });
    const { guard, round } = watch;

    watch.guard = call => {
      const path = String(call.args?.path ?? call.args?.file ?? '').replace(/^\.\//, ''),
        command = String(call.args?.command ?? '');

      if(WRITE_TOOLS.has(call.name)) {
        if(probe) return 'error: this run changes nothing';
        if(outbound.hidden(path)) return `error: ${path} may not be touched`;
        if(permissions.write_tests === false && TEST_FILE.test(path)) return 'error: writing tests is not permitted';
      }
      if(command) {
        if(forbidden(command, permissions)) return `error: ${forbidden(command, permissions)}`;
        if(shellWrites(command).some(p => outbound.hidden(String(p).replace(/^\.\//, '')))) return 'error: the command writes a file that may not be touched';
        if(probe && (CHANGES.test(command) || shellWrites(command).length)) return 'error: this run changes nothing, the command would';
      }
      return guard.call(watch, call);
    };

    watch.round = async view => {
      for(const c of view.calls ?? []) if(WRITE_TOOLS.has(c.name) && !/^(error|\(declined)/.test(String(c.result ?? ''))) changed.add(String(c.args?.path ?? '').replace(/^\.\//, ''));
      if(stopped()) return watch.halt(stopText());

      const verdict = await round.call(watch, view);

      if(verdict.steer) steered++;
      if(verdict.steer) log('note', verdict.steer);
      if(halted) return watch.halt(halted);
      return verdict;
    };

    /* the report follows at once, so the end needs no question of its own */
    watch.finish = async () => ({});
    Object.defineProperty(watch, 'corrections', { get: () => steered });
    return watch;
  }

  /* a worker run, with its questions answered by the planner */
  async function runWorker(spec, opts) {
    const changed = new Set();
    const asked = [];
    let watch, answer;

    for(;;) {
      const notes = [spec.notes, ...asked, maxAsk ? 'If you cannot decide something yourself, end your answer with one line: ASK_PLANNER: your question' : ''].filter(Boolean).join('\n');

      watch = watchFor(spec, { ...opts, changed });
      log('worker', renderBoundedPrompt({ ...spec, notes }));
      answer = String((await worker({ ...spec, notes }, watch)) ?? '');

      const question = /^\s*ASK_PLANNER:\s*(.+)$/m.exec(answer)?.[1];
      if(!question || asked.length >= maxAsk || watch.stop) break;

      const reply = await send(titled(`The worker has a question about task ${spec.id}`, `THE WORKER ASKS (task ${spec.id}): ${question}\nAnswer briefly, in plain text.`), 'answer');
      if(reply == null) break;
      asked.push(`You asked: ${question}\nThe planner answered: ${reply}`);
    }

    return { answer, watch, changed };
  }

  const ANSWER = 'Answer ACCEPT, REDO: with the task corrected, or DONE: and what was achieved.';

  const FAILED_ANSWER = 'It cannot be accepted. Answer REDO: with the task corrected, new TASK: lines, or DONE: to give up.';

  /* the result of a change: check it, commit it, tell the planner */
  async function report({ id, goal, files, gate, answer = '', stop = '', changed }) {
    let verdict = { ok: true, output: '', said: 'none given' };

    if(gate) {
      const no = forbidden(gate, permissions);
      const result = stop ? { ok: false, output: 'not run: the worker was stopped' } : no ? { ok: false, output: no } : await check(gate);

      verdict = { ...result, said: `\`${gate}\` -> ${result.ok ? 'passed' : 'FAILED'}` };
    }

    const ok = verdict.ok && !stop;
    rejected = ok ? '' : id;
    if(ok) refused = 0;
    const lines = [`REPORT ${id}: ${goal}`, `check: ${verdict.said}`];

    if(stop) lines.push(`the worker was stopped: ${stop}`);
    if(!changed.size) lines.push('no file was changed');

    if(!ok) {
      failed.set(id, [...changed]);
      if(queue.length) lines.push(`the ${queue.length} tasks after it were dropped; send them again if still wanted`);
      queue = [];
    } else {
      failed.delete(id);
      done.push({ id, goal, files: [...changed] });
      if(permissions.commit && changed.size) {
        const c = await commit([...changed], goal, { push: !!permissions.push });

        lines.push(c.ok ? [`committed${permissions.push ? ' and pushed' : ''}`, c.note].filter(Boolean).join('; ') : `commit failed: ${tail(c.output, 3)}`);
      }
      if(queue.length) lines.push(`${queue.length} more tasks queued, ACCEPT runs the next`);
    }

    const shown = [...new Set([...files, ...changed])].filter(usable);
    const patchText = await diff(shown);
    const item = (title, full, short) => ({ title, variants: [{ text: full }, { text: short, note: 'shortened' }], start: 0 });
    const items = [
      ...(verdict.output ? [item('check output', tail(verdict.output, 60), tail(verdict.output, 15))] : []),
      ...(patchText ? [item('changes', patchText, clip(patchText, 2000))] : []),
      ...(answer ? [item('the worker says', clip(answer, 1500), clip(answer, 400))] : []),
    ];

    log('note', `${id}: ${ok ? 'check passed' : 'failed'}`);
    const head = `Task ${id} ${ok ? 'passed' : 'FAILED'}: ${goal} (${changed.size ? `changed ${[...changed].join(', ')}` : 'no file changed'})`;
    return titled(head, `${lines.join('\n')}\n\n${items.length ? fitReply(items, maxChars - 600).text + '\n\n' : ''}${ok ? ANSWER : FAILED_ANSWER}`);
  }

  async function runNext() {
    const { spec, anchors } = (current = queue.shift());
    const errors = validateBoundedPrompt(spec, { exists }),
      /* the planner saw the masked text: match an anchor against the cleaned line,
       * then keep the real line for the worker */
      found = anchors.map(a => {
        const r = checkAnchor(a, p => (usable(p) ? outbound.clean(read(p)) : null));
        if(r.ok && a.line && usable(a.path)) {
          const real = read(a.path);
          if(real != null) r.text = String(real).split('\n')[r.line - 1] ?? '';
        }
        return r;
      });

    for(const f of spec.files) if(!usable(f)) errors.push(`files: ${f} may not be touched`);
    for(const f of found) if(!f.ok) errors.push(`anchor ${f.path}: ${f.error}`);
    if(forbidden(spec.gate, permissions)) errors.push(`check: ${forbidden(spec.gate, permissions)}`);

    if(errors.length) {
      queue = [];
      rejected = spec.id;
      log('note', `${spec.id} not run: ${errors.join('; ')}`);
      return titled(`Task ${spec.id} could not be started`, `TASK ${spec.id} was not run:\n- ${errors.join('\n- ')}\nSend it again, corrected, as REDO:.`);
    }

    const at = found.map(f => `${f.path}:${f.line}: ${f.line ? f.text.trim() : ''}`);
    /* a small worker fails when left to choose, so it is told not to */
    const full = { ...spec, notes: [spec.notes, ...(at.length ? ['Places to change, find each by its text; if one is not there, stop and report it:', ...at] : [])].filter(Boolean).join('\n') };

    if(!(await confirm('task', renderBoundedPrompt(full)))) {
      halted = 'task refused by you';
      return '';
    }

    const { answer, watch, changed } = await runWorker(full, {});
    for(const f of changed) if(usable(f)) recon.add?.(f);

    return report({ id: spec.id, goal: spec.goal, files: spec.files, gate: spec.gate, answer, stop: watch.stop, changed });
  }

  async function runPatch(edits, gate) {
    const id = `p${++taskNo}`,
      next = new Map(),
      errors = [];

    for(const { path, old, new: to, content } of edits) {
      const rel = String(path ?? '').replace(/^\.\//, ''),
        text = next.get(rel) ?? (usable(rel) ? read(rel) : null);

      if(permissions.write_tests === false && TEST_FILE.test(rel)) errors.push(`${rel}: writing tests is not permitted`);
      else if(content != null) {
        /* only a new file, a change to an existing one is a patch */
        if(!usable(rel) || text != null) errors.push(`${rel}: ${text != null ? 'the file exists, patch it' : 'not a file that may be written'}`);
        else {
          const r = outbound.matchMasked('', '', String(content), { newFile: true });
          if(r.error) errors.push(`${rel}: ${r.error}`);
          else next.set(rel, r.text);
        }
      } else if(text == null) errors.push(`${rel}: not a file that may be changed`);
      else if(!old) errors.push(`${rel}: "old" is not in the file`);
      else {
        const r = outbound.matchMasked(text, old, to);
        if(r.error) errors.push(`${rel}: ${r.error}${outbound.clean(old) !== old ? ' (the text was masked before it was sent)' : ''}`);
        else next.set(rel, r.text);
      }
    }

    if(errors.length) {
      unwritten = errors.join('; ');
      return titled(`The patch could not be applied`, `PATCH ${id} was not applied:\n- ${errors.join('\n- ')}`);
    }

    const what = edits.map(e => (e.content != null ? `${e.path} (new file)\n${e.content}` : `${e.path}\n- ${e.old}\n+ ${e.new}`)).join('\n');
    if(!(await confirm('patch', what))) {
      halted = 'patch refused by you';
      return '';
    }
    const written = [];

    try {
      for(const [path, text] of next) {
        write(path, text);
        written.push(path);
      }
    } catch(e) {
      return `PATCH ${id} stopped: ${e.message} (does its directory exist?). Written before that: ${written.join(', ') || 'nothing'}`;
    }
    for(const path of next.keys()) recon.add?.(path);

    current = { spec: { id } };
    return report({ id, goal: 'patch', files: [...next.keys()], gate: String(gate ?? '').trim(), changed: new Set(next.keys()) });
  }

  /* probe and explore: a run that changes nothing, answered with what it says */
  async function runLook(kind, ask) {
    const id = `${kind[0]}${++taskNo}`,
      goal = String(ask.goal ?? ask.question ?? ''),
      files = [ask.files ?? []].flat().map(String).filter(usable),
      spec = {
        id,
        goal: kind === 'explore' ? `Find out: ${goal}\nAnswer with a brief of at most ${Math.floor(maxChars / 2)} characters: what is where, as path:line with the text of that line.` : goal,
        files,
        tools: PROBE_TOOLS,
        tokenCap,
        review: true,
      };

    if(!goal) return `${kind}: no ${kind === 'explore' ? 'question' : 'goal'} given`;
    if(!(await confirm('task', renderBoundedPrompt(spec)))) {
      halted = `${kind} refused by you`;
      return '';
    }

    const { answer, watch } = await runWorker({ ...spec, files: [] }, { probe: true });

    if(kind === 'explore') saveBrief(id, answer);
    return titled(`What the worker found: ${goal}`, `${kind === 'explore' ? 'BRIEF' : 'PROBE RESULT'} ${id}${watch.stop ? ` (stopped: ${watch.stop})` : ''}\n${clip(answer, maxChars - 600)}`);
  }

  /* the one call that needs a model: a worker reads the file and shortens
   it; answered in the shape of a recon result */
  async function condense({ path, about, size }) {
    const rel = String(path ?? '').replace(/^\.\//, ''),
      say = text => ({ title: `condense ${rel}`, variants: [{ text }] });

    if(!usable(rel) || read(rel) == null) return say(`${rel || '(no path)'}: not a file that can be read`);

    const max = Math.min(Number(size) || Math.floor(maxChars / 3), Math.floor(maxChars / 2));
    const goal = `Condense ${rel} to at most ${max} characters${about ? `, about: ${about}` : ''}. Keep names, signatures and numbers, each with its path:line. Change nothing.`;
    const spec = { id: `c${++taskNo}`, goal, files: [rel], tools: PROBE_TOOLS, tokenCap, review: true };

    if(!(await confirm('task', renderBoundedPrompt(spec)))) {
      halted = 'condense refused by you';
      return say('');
    }

    return say(clip((await runWorker({ ...spec, files: [] }, { probe: true })).answer, max));
  }

  let replaced = false;

  /* a reviewer's call: to set itself up, or to look at the project */
  const lookup = async c => {
    if(callName(c) === 'condense') return condense(c);
    if(callName(c) !== 'agent' || !propose) return recon.call(callName(c), c);

    const text = await propose(String(c.options ?? ''));

    /* agreed: the chat is no reviewer any more */
    if(text.startsWith('queued')) replaced = true;

    return { title: 'agent', variants: [{ text }] };
  };

  const end = (ok, summary) => ({ ok, summary, turns, done });

  /* the planner's "done" does not overrule a red check */
  function close(said) {
    if(!failed.size) return end(true, said);

    const which = [...failed].map(([id, files]) => (files.length ? `${id} (left changed: ${files.join(', ')})` : id));

    return end(false, `${said}\n  did not pass its check: ${which.join('; ')}`);
  }

  const CUT = 'Your reply was cut off before its end, nothing of it was run. Send it again, shorter.';

  /* send `text` and act on the replies until the planner is done or halted */
  async function go(text, what, files = '', pending = []) {
    let bad = 0,
      results = [],
      /* a report sent without a next step, the result if DONE: follows */
      report = '';

    for(;;) {
      /* replies read back from the chat are acted on first, what they gave
         goes out in one message */
      const replayed = pending.length > 0;
      let reply;

      if(replayed) {
        results.push(text);
        reply = pending.shift();
        if(!parseReply(reply).kind && !TRIED_BLOCK.test(reply) && !((shellLook || shellWrite) && shellBlock(reply))) {
          text = '';
          continue;
        }
      } else {
        text = [...results, text].filter(Boolean).join('\n\n');
        results = [];
        if(!text) return end(true, 'the replies held nothing to run');
        resumed = null;
        reply = await send(text, what, files, true);
        if(resumed) {
          /* the message goes out with what that reply asked for */
          pending = [resumed.reply];
          text = resumed.text;
          continue;
        }
        what = 'message';
        files = '';
      }
      if(reply == null) return end(false, halted);
      if(!replayed && wasCut()) {
        if(++bad > 3) return end(false, 'the planner\'s reply was cut off four times');
        text = titled('Your reply was cut off', CUT);
        continue;
      }

      const r = parseReply(reply),
        docs = (shellLook || shellWrite) && !r.kind ? heredocWrites(shellBlock(reply, true)) : null,
        script = shellLook && !r.kind && !docs ? shellBlock(reply) : null,
        answered = typed && !r.kind && !docs && !script && !TRIED_BLOCK.test(reply);

      const kept = report;

      report = '';
      typed = false;
      if(docs) {
        const hidden = docs.find(x => outbound.hidden(x.path)),
          output = hidden ? null : await writeHeredocs(docs);

        if(stopped()) return end(false, stopText());
        bad = 0;
        text = hidden
          ? titled('Your files were not written', `${hidden.path} is never sent, so it is not written either.`)
          : output == null
            ? titled('Your files were not written', 'The user declined it. Go on without it, or say done.')
            : titled('Your files were written', clip(outbound.clean(output), maxChars - 200));
        continue;
      }
      if(script) {
        const run = withScratch(script, dirs.scratch),
          why = shellFault(run, p => outbound.hidden(p)),
          output = why ? null : await shell(run, shellOutside(run, [dirs.root, dirs.scratch]));

        if(stopped()) return end(false, stopText());
        bad = 0;
        if(output !== null) unseen = false;
        text = why
          ? titled('Your shell block was not run', `${why}. Send a block without it, or use READ: lines.`)
          : output === null
            ? titled('Your shell block was not run', 'The user declined it. Use READ: lines, or go on without it.')
            : titled('The output of your shell block', clip(output, maxChars - 200));
        continue;
      }
      /* prose answers the user's words; it has been shown already */
      if(answered) {
        text = titled('Your answer was shown to the user', `Go on: send the next \`\`\`${fence} block, or DONE: if nothing is left.`);
        continue;
      }

      if(!r.kind) {
        if(WRITES.test(reply)) unwritten = r.error;
        if(!TRIED_BLOCK.test(reply) && !WRITES.test(reply)) report = reply.trim();
        if(++bad > 3) return end(false, 'the planner gave no usable reply four times');
        text = titled('I could not read your last reply', `Your reply was not usable: ${r.error}. Nothing of it was done. Send it again: one \`\`\`${fence} block of keyword lines, or WRITE_FILE:/PATCH_FILE: blocks without it. Prose may stand before it, never alone: add the block that looks further${shellLook ? ' (a \`\`\`sh block)' : ''}, or, if that was your report, DONE: and one line; the report is kept.`);
        continue;
      }
      bad = 0;

      /* a taken over chat may call done from memory, on a project it has not seen */
      if(r.kind === 'done' && unseen) {
        unseen = false;
        text = 'You have not seen the project in this session. Look with READ: lines first; say DONE: only for what you see there.';
        continue;
      }
      unseen = false;

      /* "done" after refused writes may claim files that do not exist */
      if(r.kind === 'done' && unwritten) {
        text = `Nothing was written for your reply that was refused (${unwritten}). Send those edits again, or DONE: once more if none are needed.`;
        unwritten = '';
        continue;
      }
      if(r.kind === 'tasks' || r.kind === 'patch' || r.kind === 'redo') unwritten = '';

      if(r.kind === 'done') return close([kept, String(r.value)].filter(Boolean).join('\n\n'));

      if(r.kind === 'calls') {
        const found = [];
        for(const c of r.value) {
          found.push(await (callName(c) === 'condense' ? condense(c) : recon.call(callName(c), c)));
          if(stopped()) halted = stopText();
          if(halted) break;
        }
        /* a chat told to look by shell is told again */
        const again = shellLook && r.value.some(c => LOOKS.includes(callName(c))) ? `Next time, ${SHELL_LOOK}\n\n` : '';

        if(!halted) text = titled(`Here is what you asked to see: ${r.value.map(asked_for).join(' · ')}`, again + fitReply(found, maxChars - 300).text);
      } else if(r.kind === 'tasks') {
        queue = r.value.map(t => toSpec(t, `t${++taskNo}`, { tools, tokenCap }));
        redos = 0;
        text = await runNext();
      } else if(r.kind === 'accept' && rejected) {
        if(++refused > maxRedo) return end(false, `task ${rejected} failed and was only accepted`);
        text = `Task ${rejected} FAILED, it is not accepted. ${FAILED_ANSWER}`;
      } else if(r.kind === 'accept') {
        redos = 0;
        if(queue.length) text = await runNext();
        else text = 'Accepted. Send the next tasks, or DONE:.';
      } else if(r.kind === 'redo') {
        if(!current) {
          text = 'There is no task to redo; send TASK: lines.';
          continue;
        }
        /* only a failed task is being corrected; maxTurns bounds the rest */
        if(rejected && ++redos > maxRedo) return end(false, `task ${current.spec.id} still fails after ${maxRedo} corrections`);
        queue.unshift(toSpec(r.value, current.spec.id, { tools, tokenCap }));
        text = await runNext();
      } else if(r.kind === 'patch') {
        text = await runPatch(r.value, r.check);
      } else if(r.kind === 'explore' && !calls.includes('explore')) {
        text = 'EXPLORE: is not offered here; use READ: lines.';
      } else {
        text = await runLook(r.kind, r.value);
      }

      if(halted) return end(false, halted);
    }
  }

  return {
    messages,
    done,
    get taskNo() {
      return taskNo;
    },
    get turns() {
      return turns;
    },
    /* why the last send gave up, '' when it did not */
    get halted() {
      return halted;
    },

    /* one review of `message`.
     *
     *   returns  { approved: true, message } or { approved: false, summary }
     */
    async review(message, size = maxChars, { recon: looks = true } = {}) {
      const usual = maxChars;

      maxChars = size; /* send() cuts by it */
      turns = 0;
      replaced = false;
      halted = '';

      try {
        /* send() would cut it, and a cut diff must not be approved */
        if(outbound.clean(message).length > maxChars * 2) return { approved: false, summary: 'the diff is too large for one message: name fewer files, or raise max-chars=' };

        let text = callsOnce(message, messages),
          bad = 0;

        for(;;) {
          const reply = await send(text, 'review request');
          if(reply == null) return { approved: false, summary: halted };
          if(wasCut()) {
            if(++bad > 3) return { approved: false, summary: 'the reviewer\'s reply was cut off four times' };
            text = titled('Your reply was cut off', CUT);
            continue;
          }

          const r = parseReply(reply),
            asked = r.kind === 'calls' ? r.value : [],
            /* a verdict may bring calls of its own: not looks */
            v = asked.every(c => ['ask', 'agent'].includes(callName(c))) ? parseVerdict(reply) : null,
            followup = looks ? followUp(asked.find(c => callName(c) === 'ask')) : null;

          if(v) {
            if(looks) for(const c of asked) if(callName(c) === 'agent') await lookup(c);
            const gone = replaced && { gone: true };

            const must = v.gaps.filter(g => g.severity === 'must'),
              minor = v.gaps.filter(g => g.severity === 'minor').map(g => g.title);

            /* a must gap outweighs the word approved */
            if(!v.approved || must.length) return { approved: false, summary: v.summary, gaps: gapTasks(must, v.summary), minor, ...(followup && { followup }), ...gone };
            if(v.message) return { approved: true, message: v.message, minor, ...(followup && { followup }), ...gone };
          }

          const said = String(asked.find(c => callName(c) === 'commit')?.message ?? '').trim();

          if(said) return { approved: true, message: said };

          const no = asked.find(c => callName(c) === 'gaps'),
            why = String(no?.summary ?? (r.kind === 'done' ? r.value : '')).trim();

          if(no || r.kind === 'done') return { approved: false, summary: why, gaps: gapTasks(no?.tasks, why) };

          if(looks && asked.length && !asked.some(c => callName(c) === 'commit')) {
            const found = [];
            for(const c of asked) found.push(await lookup(c));
            if(replaced) return { approved: false, summary: 'not reviewed, the reviewer was reconfigured', gone: true };
            text = titled(`Here is what you asked to see: ${asked.map(asked_for).join(' · ')}`, fitReply(found, maxChars - 200).text);
            continue;
          }

          if(++bad > 3) return { approved: false, summary: 'the reviewer gave no usable reply four times' };
          text = titled('I could not read your last reply', 'Answer with exactly one code block that starts with VERDICT: approved and has a COMMIT: message, or VERDICT: not approved and one ## GAP 1: section per gap.');
        }
      } finally {
        maxChars = usual;
      }
    },

    /* tells a chat its role as reviewer.
     *
     *   returns  { summary, followup, gone }, or null when nothing was sent
     */
    async introduce(message, size = maxChars) {
      const usual = maxChars;

      maxChars = size;
      turns = 0;
      halted = '';
      replaced = false;

      try {
        let text = moved ? `${moved}\n\n${rulesOfDirs()}\n\n${message}` : message,
          followup = null;

        moved = '';

        for(let looked = 0; ; looked++) {
          const reply = await send(text, 'reviewer role');
          if(reply == null) return null;

          const r = parseReply(reply),
            asked = r.kind === 'calls' ? r.value : [],
            looks = asked.filter(c => callName(c) !== 'ask'),
            found = [];

          followup = followUp(asked.find(c => callName(c) === 'ask')) ?? followup;
          for(const c of looks) found.push(await lookup(c));

          if(replaced || looked >= 3 || !looks.some(c => callName(c) !== 'agent')) break;
          text = titled(`Here is what you asked to see: ${looks.map(asked_for).join(' · ')}`, fitReply(found, maxChars - 200).text);
        }
        return { summary: 'the chat was told it is the reviewer', followup, gone: replaced };
      } finally {
        maxChars = usual;
      }
    },

    /* the user chose a follow-up of the last review: the reviewer looks
     * further and hands it over.
     *
     *   returns  { goal } for plan, { name, tasks } for handoff, or null
     */
    async prepare(option, size = maxChars) {
      const usual = maxChars,
        want = option.do === 'plan' ? 'planner' : 'handoff';

      maxChars = size;
      turns = 0;
      halted = '';
      replaced = false;

      try {
        let text = titled('The user chose what follows', prepareText(option)),
          bad = 0;

        for(;;) {
          const reply = await send(text, 'follow-up request');
          if(reply == null) return null;

          const cut = wasCut(),
            r = cut ? {} : parseReply(reply),
            asked = r.kind === 'calls' ? r.value : [],
            call = asked.find(c => callName(c) === want),
            made = call && handOver(call, option.do);

          if(made) return made;

          if(asked.length && !call) {
            const found = [];
            for(const c of asked) found.push(await lookup(c));
            if(replaced) return { gone: true };
            text = titled(`Here is what you asked to see: ${asked.map(asked_for).join(' · ')}`, fitReply(found, maxChars - 200).text);
            continue;
          }

          if(++bad > 3) return null;
          text = cut ? titled('Your reply was cut off', CUT) : titled('I could not read your last reply', prepareText(option));
        }
      } finally {
        maxChars = usual;
      }
    },

    /* a second run goes on in the same chat with the next goal */
    async run(goal, { index = '', files = '' } = {}) {
      /* a review asked in this chat since has replaced the rules */
      const known = primed && rulesInForce(messages) !== 'other';
      let text = known ? `NEXT GOAL\n${goal}` : primingText({ goal, index, permissions, maxChars, fence, takenOver, readable, shellLook, shellWrite, explore: calls.includes('explore'), dirs: rulesOfDirs() });

      /* the rules say what is in force now */
      if(!known) {
        told = { readable, shellLook, shellWrite };
        newDirs = false;
        if(moved) text = `${moved}\n\n${text}`;
        moved = '';
      }

      unseen = takenOver && !primed && !REPLY_ONLY.test(goal);
      /* a later goal may be a question, the opening one is a task */
      typed = primed;
      primed = true;
      turns = 0;
      redos = 0;
      queue = [];
      current = null;
      rejected = '';
      refused = 0;
      halted = '';
      failed.clear();

      return go(text, messages.length ? 'message' : 'opening message', files);
    },

    /* acts on replies the chat holds and the harness never handled */
    async replay(replies) {
      primed = true;
      typed = false;
      turns = 0;
      redos = 0;
      queue = [];
      current = null;
      rejected = '';
      refused = 0;
      halted = '';
      failed.clear();

      return go('', 'message', '', [...replies]);
    },

    /* changes the modes, the chat is told with the next message */
    setModes(modes) {
      readable = modes.readable ?? readable;
      shellLook = modes.shellLook ?? shellLook;
      shellWrite = modes.shellWrite ?? shellWrite;
    },

    /* `line` is read first by whoever gets the next message */
    announce(line) {
      heading = line;
    },

    /* one message outside a run; what comes back is only shown, null on failure */
    async observe(text) {
      turns = 0;
      halted = '';
      if(isUser(messages.at(-1))) messages.pop();

      return send(text, 'observation');
    },

    /* `text` goes out now: true when a reply was awaited, which the caller
     * then cancels; else it goes on top of the next message
     */
    interject(text) {
      interjected = text;
      return waiting;
    },
    /* a /say that no message has taken, null when none */
    takeInterjection() {
      const left = interjected;

      interjected = null;
      return left;
    },

    /* send `text` again and go on: the tasks and checks of the run stay.
     * A message that got no reply leaves the history first
     */
    async resend(text) {
      if(isUser(messages.at(-1))) messages.pop();
      turns = 0;
      halted = '';

      typed = true;

      return go(text, 'repeat');
    },
  };
}
