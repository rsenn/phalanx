/* the pane that follows a typed /report: synopsis, then what was detected and
 * a preview, filled in step by step (doc/26_REPORT.md, "Live pane").
 */
import { setTimeout, clearTimeout } from 'quickjs:os';
import { buildReport, renderReport } from '../session/report.js';
import { parseReportArgs } from '../commands/report.js';
import { renderReply } from './markdown.js';
import { sideScrolled } from './side-scroll.js';
import { reportRequest } from '../agent/report-request.js';

const WORDS = ['all', 'full', 'json', 'copy', 'save', 'save=', 'by=', 'by=local', 'by=main', 'ask', 'off', 'main', 'workers', 'on', 'sections='];
const SYNOPSIS = [
  ['N|all', 'the last N turns (1), or all'],
  ['by=MODEL', 'who writes the overview: local, main, any'],
  ['session=NAME', 'a saved session'],
  ['full', 'nothing clipped, the reasoning too'],
  ['json', 'the data instead of markdown'],
  ['copy, save[=F]', 'clipboard or file instead of the screen'],
  ['ask [who]', 'have models write one: main, workers, all'],
];

const bold = t => `\x1b[1;38;2;45;212;191m${t}\x1b[0m`;
const dim = t => `\x1b[2m${t}\x1b[0m`;

export const isReportLine = line => /^\/report(\s|$)/.test(line);

/* the arguments of a line still being typed: a last word that only begins a
 * known one is left out.
 *
 *   returns  parseReportArgs()'s result, plus `pending`, the word left out
 */
export function typedArgs(line) {
  const args = parseReportArgs(line);
  const word = /\s(\S+)$/.exec(line)?.[1];

  if(!args.error || !word || !WORDS.some(w => w.startsWith(word))) return args;

  return { ...parseReportArgs(line.slice(0, -word.length)), pending: word };
}

const outputOf = a => (a.to === 'copy' ? 'clipboard' : a.to === 'save' ? `file ${a.file || '(named after the session)'}` : a.raw ? 'screen, plain text' : 'screen');

/* the lines of the pane.
 *
 *   string  line    what is typed
 *   object  report  buildReport()'s result, null while it is gathered
 *   object  got     { turns, stats }: which steps are done
 *   number  width   cells
 */
export function reportPaneLines(line, report, got, width, opts = {}) {
  const args = typedArgs(line);
  const lines = [bold('report'), '', '/report [N|all] [by=local|main|MODEL]', '        [session=NAME] [full] [json] [-|copy|save[=FILE]]'];

  for(const [word, what] of SYNOPSIS) lines.push(`  ${word.padEnd(15)}${dim(what)}`);
  lines.push('');

  if(args.error) return [...lines, `\x1b[33m${args.error.split(';')[0]}\x1b[0m`];
  if(args.pending) lines.push(dim(`… ${args.pending}`));
  if(args.ask) {
    const to = args.ask.to || opts.reportAsk || 'off';
    const ask = reportRequest({ reportAsk: 'all', reportSections: args.ask.sections || opts.reportSections }, 'main');

    return [...lines, `asked of  ${to}`, '', dim(to === 'off' ? '─── not added; the text would be ───' : '─── added to the prompt ───'), ...renderReply(ask, width, { reflow: true }).split('\n')];
  }
  if(args.session) return [...lines, `session   ${args.session}`, `output    ${outputOf(args)}`, '', dim('read from its saved state on Enter')];
  if(!got.turns) return [...lines, dim('gathering the turns …')];

  const { range, totals, overview } = report;
  const writer = args.by ? `${args.by === 'main' ? 'the main model' : args.by === 'local' ? 'the local model' : args.by}, on Enter` : overview.by === 'reply' ? "the model's own report" : 'no model';

  lines.push(`turns     ${range.shown} of ${range.total}`);
  lines.push(`activity  ${totals.calls} calls, ${totals.failed} failed, ${totals.written.length} files written`);
  lines.push(`overview  ${writer}`);
  lines.push(`detail    ${args.full ? 'full' : 'short'}${args.json ? ', json' : ''}`);
  lines.push(`output    ${outputOf(args)}`);

  if(!got.stats) return [...lines, '', dim('reading the turn statistics …')];

  const text = args.json ? JSON.stringify(report, null, 2) : renderReply(renderReport(report, { full: args.full }), width, { reflow: true });

  return [...lines, '', dim('─── preview ───'), ...text.split('\n')];
}

/* opens, updates and closes the pane as the input line changes.
 *
 *   object    tui       setPane(), drawPane()
 *   function  messages  () -> the conversation
 *   function  rows      () -> the rows of turns.jsonl
 *   function  session   () -> the session's name
 *   function  opts      () -> the session's options (reportAsk)
 *   function  restore   () puts the /split view back
 */
export class ReportPane {
  #deps;
  #line = null;
  #timer = null;
  #rows = null;
  #report = null;
  #cache = null;
  #view = null;
  #fn = (width, height) => sideScrolled(this.#lines(width), width, 'report');

  constructor(deps) {
    this.#deps = deps;
  }

  /* the lines of the pane as a /split view: the report of the last turn.
   *
   *   number  width  cells
   *
   * gathered again only when the conversation or the width changes
   */
  viewLines(width) {
    const { messages, rows, session, opts } = this.#deps;
    const list = messages();
    const key = `${list.length}:${width}`;

    if(this.#view?.key !== key) {
      const report = buildReport(list, { last: 1, rows: rows(), session: session() });

      this.#view = { key, lines: reportPaneLines('/report', report, { turns: true, stats: true }, width, opts?.()) };
    }

    return this.#view.lines;
  }

  get open() {
    return this.#line !== null;
  }

  /* called on every redraw of the input line */
  update(line) {
    const { tui, restore } = this.#deps;

    if(!isReportLine(line)) {
      if(!this.open) return;
      clearTimeout(this.#timer);
      this.#line = this.#timer = this.#rows = this.#report = this.#cache = null;
      return restore();
    }

    const opening = !this.open;
    if(!opening && line === this.#line && tui.pane === this.#fn) return;

    this.#line = line;
    if(!opening) this.#build();

    if(tui.pane !== this.#fn) tui.setPane(this.#fn, null);
    else tui.drawPane();

    if(opening) this.#step();
  }

  /* one gathering step per tick, each one drawn */
  #step() {
    this.#timer = setTimeout(() => {
      if(this.#report) this.#rows = this.#deps.rows();
      this.#build();
      this.#deps.tui.drawPane();
      if(this.#rows === null) this.#step();
    }, 30);
  }

  #build() {
    const { last = 1 } = typedArgs(this.#line);

    this.#cache = null;
    this.#report = buildReport(this.#deps.messages(), { last, rows: this.#rows ?? [], session: this.#deps.session() });
  }

  #lines(width) {
    if(this.#cache?.width !== width) this.#cache = { width, lines: reportPaneLines(this.#line, this.#report, { turns: !!this.#report, stats: this.#rows !== null }, width, this.#deps.opts?.()) };

    return this.#cache.lines;
  }
}
