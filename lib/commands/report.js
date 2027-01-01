/* /report: arguments, the optional model-written overview, and where the
 * report goes. The report itself is lib/session/report.js (doc/26_REPORT.md).
 */
import { open as fopen } from 'std';
import { getcwd } from 'quickjs:os';
import { renderReport } from '../session/report.js';
import { savedReport, sessionReport } from '../session/session-report.js';
import { pickMessages } from '../session/context-edit.js';
import { copyText, saveText } from '../attach/clipboard.js';
import { askForText } from '../clients/empty-reply.js';
import { OllamaClient } from '../clients/ollama-client.js';
import { makeClient } from '../clients/make-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { runtime } from '../session/runtime.js';
import { ASK_TARGETS, SECTIONS, reportRequest } from '../agent/report-request.js';
import { note } from '../look.js';
import { piped } from '../ansi.js';
import { renderReply } from '../tui/markdown.js';
import { systemMessage, userMessage } from '../data/message.js';

/* characters of report one model call gets, and tokens of its answer */
const INPUT_CHARS = 12000;
const ANSWER_TOKENS = 2048;

const SYSTEM = `You write the overview of a work report from the record of an assistant's session.
Say, in short markdown: what was asked, what was done, the result, what is open or failed.
Use only facts that are in the record; do not invent checks or files. At most 25 lines, no preamble.`;

/* the words after `/report ask`: { ask: { to, sections } }, '' for unchanged */
function parseAsk(words) {
  const ask = { to: '', sections: '' };

  for(const word of words) {
    const list = word.startsWith('sections=') && word.slice(9).split(',');

    if(ASK_TARGETS.includes(word)) ask.to = word;
    else if(word === 'on') ask.to = 'all';
    else if(list && list.every(s => Object.hasOwn(SECTIONS, s))) ask.sections = list.join(',');
    else return { error: `/report ask: unknown argument ${word}; /report ask [off|main|workers|all] [sections=${Object.keys(SECTIONS).join(',')}]` };
  }

  return { ask };
}

/* sets and shows what models are asked for */
function cmdAsk({ to, sections }) {
  const { opts, saveSession } = runtime;

  if(to) opts.reportAsk = to;
  if(sections) opts.reportSections = sections;
  if(to || sections) saveSession?.();

  const who = opts.reportAsk ?? 'off';
  console.log(note(`report asked of: ${who}`, 'ok'));
  console.log(reportRequest({ ...opts, reportAsk: 'all' }, 'main').replace(/^/gm, '  '));
  if(who === 'off') console.log(note('nothing is added to a prompt; /report ask on asks for the text above'));
}

/* the words after /report.
 *
 *   returns  { last, by, full, json, raw, to: 'print' | 'copy' | 'save', file } or
 *            { error }
 */
export function parseReportArgs(line) {
  const args = { last: 1, by: '', session: '', full: false, json: false, raw: false, to: 'print', file: '', msg: '' };
  /* `msg:` takes the rest of the line */
  let rest = line.slice('/report'.length);
  const msg = /(?:^|\s)msg:\s*([\s\S]*)$/i.exec(rest);

  if(msg) {
    args.msg = msg[1].trim();
    args.last = Infinity;
    rest = rest.slice(0, msg.index);
    if(!args.msg) return { error: '/report msg: needs a selection, /report msg:3-9' };
  }

  const words = rest.trim().split(/\s+/).filter(Boolean);

  if(words[0] === 'ask') return parseAsk(words.slice(1));

  for(const word of words) {
    if(/^[1-9]\d*$/.test(word)) args.last = +word;
    else if(word === 'all') args.last = Infinity;
    else if(word === 'full' || word === 'json') args[word] = true;
    else if(word.startsWith('by=') && word.length > 3) args.by = word.slice(3);
    else if(word.startsWith('session=') && word.length > 8) args.session = word.slice(8);
    else if(word === '-') args.raw = true;
    else if(word === 'copy' || word === 'save') args.to = word;
    else if(word.startsWith('save=') && word.length > 5) Object.assign(args, { to: 'save', file: word.slice(5) });
    else return { error: `/report: unknown argument ${word}; /report [N|all] [by=local|main|MODEL] [session=NAME] [full] [json] [-|copy|save[=FILE]] [msg:SEL]` };
  }

  if(args.session && args.msg) return { error: '/report: msg: selects in this conversation, not with session=' };

  return args;
}

/* the client that writes the overview: local, main or a gateway model */
function writer(by) {
  const { client, opts } = runtime;

  if(by === 'main') return { client, name: client.model ?? opts.model };

  if(by === 'local') {
    const model = opts.summarizeModel ?? opts.handoffModel ?? HANDOFF_MODEL;
    return { client: new OllamaClient({ host: opts.host, port: opts.port, model, think: false, numCtx: 8192, temperature: 0.2, timeoutSecs: 180 }), name: model };
  }

  return { client: makeClient(by), name: by };
}

/* `report` with its overview written by a model; unchanged, with one line why,
 * when that fails.
 *
 *   function  ask  (messages) -> the reply; default: a chat of `by`'s client
 */
export async function overviewBy(report, by, { ask, name = by } = {}) {
  const messages = [
    systemMessage(SYSTEM),
    userMessage(renderReport(report).slice(0, INPUT_CHARS)),
  ];

  try {
    if(!ask) {
      const w = writer(by);
      ask = m => w.client.chat(m, { numPredict: ANSWER_TOKENS });
      name = w.name;
    }

    const reply = await askForText(ask, messages);
    const written = reply?.content?.trim();
    if(!written) throw new Error('empty answer');

    return { ...report, overview: { by: name, text: written } };
  } catch(e) {
    console.log(note(`/report: ${name} did not write the overview: ${String(e?.message ?? e).split('\n')[0]}`, 'warn'));
    return report;
  }
}

/* /report - what was asked, done and answered in the last turns.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdReport(prompt) {
  const args = parseReportArgs(prompt);

  if(args.error) return void console.log(note(args.error, 'warn'));
  if(args.ask) return cmdAsk(args.ask);

  let picked;

  if(args.msg) {
    const { messages } = runtime.agent;
    const found = pickMessages(args.msg, messages);
    if(found.error) return void console.log(note(`/report: ${found.error}`, 'warn'));
    picked = found.picked.map(i => messages[i]);
  }

  let report = args.session ? savedReport(args.session, { last: args.last }) : sessionReport({ last: args.last, picked });

  if(report.error) return void console.log(note(`/report: ${report.error}`, 'warn'));

  if(args.by && report.turns.length) report = await overviewBy(report, args.by);

  const out = args.json ? JSON.stringify(report, null, 2) : renderReport(report, { full: args.full });

  /* drawn as markdown on a screen; `-` and a pipe get the text itself */
  if(args.to === 'print') {
    console.log(!args.json && !args.raw && !piped && runtime.tui?.active ? renderReply(out, runtime.tui.width, { reflow: true }) : out);
    return out;
  }
  if(args.to === 'copy') {
    copyText(out, 'Report');
    return out;
  }

  let path = args.file;

  if(!path) path = saveText(getcwd()[0], `${report.session}-report`, out);
  else {
    const f = fopen(path, 'w');
    if(f) {
      f.puts(out);
      f.close();
    } else path = null;
  }

  console.log(path ? note(`report saved to ${path}`, 'ok') : note(`/report: cannot write ${args.file || 'the report'}`, 'warn'));
  return out;
}
