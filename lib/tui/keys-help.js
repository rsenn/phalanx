/**
 * keys-help: every keyboard shortcut of phalanx in one table, and the two ways to show it: text for `/keys`
 * and markdown for the manual. Decided in doc/17_ARCHITECTURE.md, "Keyboard help and the context menu".
 *
 * The table is the source: doc/22_MANUAL.md holds keysMarkdown() between `<!-- keys:begin -->` and `<!-- keys:end -->`
 * (tests/test-keys-help.js checks it), `/keys` prints keysText(). A key that is added or changed in chat-repl.js,
 * the base REPL, the pager, the session browser, the theme editor or a dialog is changed here in the same change.
 *
 * ```js
 * console.log(keysText({ filter: 'split', color: true }));
 * ```
 */
import { pad, stringWidth, wrap } from 'terminal';
import { style } from 'terminal/style';

/**
 * [title, [[keys, what, items?], ...]]: `keys` are alternatives separated by ", ", a pair joined with " / " is two
 * actions (first key first action, second key second action).
 *
 * `items` makes the row appear in the context menu: a list of `{ label, run, area, shortcut?, when? }`. `run` is a command
 * line that starts with "/" (submitted as typed) or `{ key }`, the raw bytes to feed as if typed. `shortcut` is what
 * the menu shows in parentheses (none: the command itself is the label). `area` and `when` decide where and whether
 * it is offered (menu-context.js). Rows without `items` (the input-line editing keys) stay out of the menu.
 */
export const KEY_SECTIONS = [
  [
    'Input line',
    [
      ['Enter', 'send the line; while a request runs, queue it behind it'],
      ['Alt-Enter, Ctrl-J', 'new line without sending (the input grows to several rows)'],
      ['←, →, Ctrl-B, Ctrl-F', 'move by a character'],
      ['Ctrl-←, Ctrl-→, Alt-B, Alt-F', 'move by a word'],
      ['Home, Ctrl-A / End, Ctrl-E', 'start / end of the line'],
      ['↑, ↓, Ctrl-P, Ctrl-N', 'earlier / later line of the history'],
      ['Ctrl-R / Ctrl-S', 'search the history backward / forward'],
      ['Tab', 'complete a command or a file name; on an empty line, take the dark grey suggested prompt'],
      ['Shift-↑/↓, Space, Insert', 'in the panel box of /copy and /say: select a range, add or remove one; Enter takes all marked'],
      ['Backspace, Ctrl-H / Delete', 'delete the character before / after the cursor'],
      ['Ctrl-K / Alt-K', 'delete to the end / to the start of the line'],
      ['Alt-D', 'delete the next word'],
      ['Ctrl-U', 'delete the whole line'],
      ['Ctrl-Y', 'insert what was deleted last'],
      ['Ctrl-T / Alt-T', 'swap two characters / two words'],
      ['Alt-U / Alt-L', 'upper / lower case the word'],
      ['Ctrl-Q', 'insert the next key as it is'],
      ['Ctrl-V', 'attach the clipboard image (wl-paste or xclip); pasting the path of an image or audio file attaches the file: `[Image #1]` / `[Audio #1]` goes into the line and is sent with the prompt; delete the label to drop it'],
      ['Ctrl-D', 'delete the character under the cursor; on an empty line quit (force quit at once while a request runs)'],
    ],
  ],
  [
    'Running a request',
    [
      ['Esc, Ctrl-C', 'cancel the running request; Esc ×3 or Ctrl-C ×2 within 2 s (or `/stop`) stops the whole loop; queued prompts stay until the next prompt, `/queue next` or `/queue clear` (a lone Esc with nothing running is ignored)', [{ label: 'Cancel the request', run: { key: '\x03' }, shortcut: 'Esc', when: 'running', area: 'request' }]],
      ['Down', 'on an empty prompt while a shell job runs, open the shell jobs panel (`/bg`): ↑/↓ select, Enter details, ← back, `x` stops, Esc/Space close'],
      ['Esc Esc', 'on an empty line, quit', [{ label: 'Quit', run: '/quit', shortcut: 'Esc Esc', area: 'app' }]],
      ['Ctrl-X Ctrl-S', 'send the typed prompt now: it goes ahead of the queue and cancels the running request; on an empty line it sends the whole queue', [{ label: 'Send the prompt now', run: { key: '\x18\x13' }, shortcut: 'C-x C-s', when: 'running', area: 'request' }]],
      ['Shift-Tab, Alt-Tab', 'cycle the mode: plan, auto, manual, edits', [{ label: 'Next mode', run: { key: '\x1b[Z' }, shortcut: 'S-Tab', area: 'app' }]],
      ['Ctrl-O', 'show or hide everything the model gets and says (verbose)', [{ label: 'Verbose on/off', run: { key: '\x0f' }, shortcut: 'C-o', area: 'view' }]],
      ['Alt-R', 'fold or open the reasoning panels (one line: size and what is in it)', [{ label: 'Fold reasoning', run: { key: '\x1br' }, shortcut: 'M-r', when: 'text', area: 'view' }]],
      ['Alt-A', 'fold or open the planner and sub-agent panels', [{ label: 'Fold agent messages', run: { key: '\x1ba' }, shortcut: 'M-a', when: 'text', area: 'view' }]],
    ],
  ],
  [
    'Screen',
    [
      ['PgUp, PgDn', 'scroll the transcript back and forth by a page'],
      ['Ctrl-PgUp, Ctrl-PgDn', 'the same by half a page'],
      ['Alt-PgUp, Alt-PgDn', 'a page of the pane while it is open (Alt-↑/↓ one line, Alt-Home/End its top / bottom, see Split pane), else to the top of the history / back to the end'],
      ['Wheel', 'scroll what is under the pointer (transcript, pane, panel) by 3 lines; Ctrl: 1 line, Alt: a page'],
      ['Mouse wheel', 'scroll the transcript (Shift-drag selects text; /mouse off gives the terminal its selection back)'],
      ['Click', 'a tool line of the compact view opens into a box with the call and its result, again closes it; a panel, prompt or reply opens in the pager, like /view; the transcript scrollbar is dragged or pressed'],
      ['Right click, Alt-M, Ctrl-X then m', 'open the context menu: what applies to the block or pane under the pointer first, then the actions of this table that apply now (arrows and Enter, the underlined letter or a click choose, Esc closes)'],
      ['Ctrl-X then M', 'open the input-event popover (lower right): buttons held, last cell, modifiers and last key on top, then every key and mouse report; keys still work, the mouse does not; Esc closes, `c` clears, Ctrl-X M again closes'],
      ['Ctrl-W', 'raw view on or off: what went over HTTP (headers, JSON, XML, binary as hex) in place of the transcript', [{ label: 'Raw view on/off', run: { key: '\x17' }, shortcut: 'C-w', area: 'view' }]],
      ['Alt-W / Alt-C', 'in the raw view: line wrapping off or on (off: one row per line, cut) / colours off or on', [{ label: 'Raw view: wrap lines', run: { key: '\x1bw' }, shortcut: 'M-w', when: 'raw', area: 'view' }, { label: 'Raw view: colors', run: { key: '\x1bc' }, shortcut: 'M-c', when: 'raw', area: 'view' }]],
      ['Alt-V', 'the main pane shows the next view: conversation, status (gateway and exploration messages), agents (sub-agent output)', [{ label: 'Next view', run: { key: '\x1bv' }, shortcut: 'M-v', area: 'view' }]],
      ['Alt-H', 'in the raw view: also show the other requests (model lists, gateway admin API) or only the chat', [{ label: 'Raw view: all requests', run: { key: '\x1bh' }, shortcut: 'M-h', when: 'raw', area: 'view' }]],
      ['Ctrl-L', 'clear the transcript', [{ label: 'Clear the transcript', run: { key: '\x0c' }, shortcut: 'C-l', when: 'text', area: 'view' }]],
    ],
  ],
  [
    'Commands with a screen of their own',
    [
      ['/theme', 'edit the colours full-screen (see Theme editor below)', [{ label: 'Theme editor', run: '/theme', area: 'app' }]],
      ['/sessions', 'browse the saved sessions (see Session browser below)', [{ label: 'Sessions', run: '/sessions', area: 'app' }]],
      ['/keys [WORD]', 'this table; a word shows only the sections whose title contains it', [{ label: 'Keyboard shortcuts', run: '/keys', area: 'app' }]],
    ],
  ],
  [
    'Split pane',
    [
      ['F2 / Shift-F2', 'next / previous view (off, diff, git, status, net, quota, context, report, proxy)', [{ label: 'Next pane view', run: '/split next', shortcut: 'F2', when: 'pane', area: 'pane' }, { label: 'Previous pane view', run: '/split prev', shortcut: 'S-F2', when: 'onpane', area: 'pane' }]],
      ['Alt-1 to Alt-8', 'diff, git, status, net, quota, context, report, proxy', [{ label: 'Pane: diff', run: '/split diff', shortcut: 'M-1', when: 'onpane', area: 'pane' }, { label: 'Pane: git', run: '/split git', shortcut: 'M-2', when: 'onpane', area: 'pane' }, { label: 'Pane: status', run: '/split status', shortcut: 'M-3', when: 'onpane', area: 'pane' }, { label: 'Pane: net', run: '/split net', shortcut: 'M-4', when: 'onpane', area: 'pane' }, { label: 'Pane: quota', run: '/split quota', shortcut: 'M-5', when: 'onpane', area: 'pane' }, { label: 'Pane: context', run: '/split context', shortcut: 'M-6', when: 'onpane', area: 'pane' }, { label: 'Pane: report', run: '/split report', shortcut: 'M-7', when: 'onpane', area: 'pane' }, { label: 'Pane: proxy', run: '/split proxy', shortcut: 'M-8', when: 'onpane', area: 'pane' }]],
      ['Alt-E, Alt-O', 'changes and git view: the full diffs / a diffstat, one row per file (the bar at its bottom shows them)'],
      ['Alt-G', 'git view: git log; changes view: the ChangeLog of the project, if it has one'],
      ['Click on pane 5 to 8', 'quota, context, report, proxy: open in the pager at the same line; a message row still picks'],
      ['Click on a change', 'changes view: the transcript goes to its tool call (in the stat view, the last one of that file)'],
      ['Alt-0 / Alt-\\', 'turn the pane off / on or off', [{ label: 'Pane off', run: '/split off', shortcut: 'M-0', when: 'pane', area: 'pane' }, { label: 'Open the side pane', run: '/split', shortcut: 'M-\\', when: 'nopane', area: 'pane' }]],
      ['Alt-Shift-↑, Alt-Shift-↓', 'in the context view: a range of messages; Alt-↑, Alt-↓ pick one (click, Shift-click and Ctrl-click do the same)'],
      ['Alt-S, Alt-I', 'in the context view: mark the picked messages so they stay picked / write msg:2,5-7 into the input line'],
      ['Ctrl-X then PgUp, PgDn', 'scroll the pane by a page (the wheel over the pane does the same)'],
      ['Alt-↑, Alt-↓', 'scroll the pane one line up / down; in the net view pick the connection above / below (framed), up from the first picks none'],
      ['Alt-Enter', 'net view: pin the picked connection, its raw traffic below (received light blue, sent yellow-orange); again: back. A click on a connection pins it, a second click lets it go'],
      ['Alt-Home, Alt-End', 'top / bottom of the pane'],
      ['Drag the divider', 'resize the split: a marker follows the pointer, the panes are drawn again when the button is released (/split %30 sets it as a share)'],
      ['Alt-←, Alt-→', 'side pane: scroll sideways, 16 columns at a time (or drag its scrollbar)'],
      ['Alt-Shift-←, Alt-Shift-→', 'move the divider 8 columns left (pane wider) or right (pane narrower)'],
      ['Ctrl-X then [N] <, >', 'move the divider N columns (default 2) left or right, e.g. Ctrl-X 10 < (where the terminal sends no drag reports)'],
      ['Ctrl-X then d g s n q c r p o Tab', 'diff, git, status, net, quota, context, report, proxy, off, next view (where the terminal does not pass the keys above)'],
      ['Ctrl-X then f', 'edit the typed /brief, /handoff or /agent line as a form under it (↑↓ enter it too): ↑↓ field, ←→ and space change, Enter run, Esc close and clear the line, Ctrl-X back to the line (the bare command opens the same form as a dialog)'],
      ['Ctrl-X y', 'copy all model replies, reasoning and tool calls currently visible in the scrollback to the clipboard (tool results are not copied)', [{ label: 'Copy what is shown', run: { key: '\x18y' }, shortcut: 'C-x y', when: 'text', area: 'view' }]],
    ],
  ],
  [
    'Questions (approvals, /model next ...)',
    [
      ['↑, ↓, Enter', 'choose and confirm'],
      ['Tab, Insert, Space', 'in the /model next list: mark rows (Space only while nothing is typed); Enter takes all marked as the model list'],
      ['Ctrl-T', 'in the /model next list: pin the marked models, or the one under the cursor'],
      ['PgUp, PgDn', 'move a page in a long list'],
      ['1 .. 9', 'the option with that number'],
      ['y / n, Esc Esc, Ctrl-C', 'the first / the last option'],
      ['v', 'show the whole change, or the messages to be removed, in the pager'],
      ['typing', 'in a list of models: filter the rows (Esc Esc clears the filter first)'],
    ],
  ],
  [
    'Full-screen views (/view, /model health, ...)',
    [
      ['↑, ↓, j, k', 'one line'],
      ['PgUp, PgDn, b, Space', 'one page'],
      ['Home, End, g, G', 'start, end'],
      ['Mouse wheel', '3 lines'],
      ['y / s', 'texts without rows (/view, ...): copy it all to the clipboard / save it as TIME-TITLE.txt in the current directory'],
      ['h', 'texts without rows: syntax highlighting on or off (JSON, diffs, code blocks, source files)'],
      ['q, Esc Esc, Ctrl-C', 'back'],
      ['Shift-↑↓/PgUp/PgDn/Home/End, J, K', 'lists with rows: mark a range from where it started (also in a filter)'],
      ['Space, a, Ctrl-A, c', 'lists with rows: mark the row, mark all visible rows, clear the marks'],
      ['Click, Shift/Ctrl-click, drag', 'lists with rows: cursor to the row, extend the range, toggle the row, mark a range'],
      ['Enter, e, +', '/model health: use the marked models, explore them again, add a key for the NO_KEY ones (Enter does it for them too)'],
      ['←, →, f, /', 'lists with rows: focus a column header; typing filters the rows on that column'],
      ['click on a column header', 'focus the filter of that column'],
    ],
  ],
  [
    'Session browser (/sessions)',
    [
      ['↑, ↓, j, k, PgUp, PgDn, Home, End', 'move'],
      ['Enter, l', 'load the session'],
      ['i', 'inspect it (the whole conversation in the pager, in colour)'],
      ['d, r', 'delete it (asks: y deletes), rename it; not the open session nor a running one'],
      ['Mouse', 'wheel moves, click selects a row, click on the selected row loads it, click on a column header focuses it'],
      ['←, →, f, /', 'focus a column header: typing filters the rows on that column, Tab sorts by it (ascending, descending, off), ←→ change the column, ↓ or Enter back to the rows'],
      ['Esc Esc', 'in the rows: clear the filters first, then close'],
      ['q, Ctrl-C', 'back'],
    ],
  ],
  [
    'Theme editor (/theme)',
    [
      ['↑, ↓, j, k, PgUp, PgDn, Home, End', 'choose a colour in the list'],
      ['Enter, →, l', 'edit the colour with the sliders (↑ ↓ channel, ← → 1, Shift 16, Home / End 0 / 255, Enter back)'],
      ['Tab, p', 'with the sample screen beside the list (112 columns or more): move a cell cursor in it; arrows move, Enter picks the colour of the cell, Esc back'],
      ['Mouse', 'click a sample cell or a list row to select its colour, click a slider to set it, wheel scrolls the list'],
      ['m', 'on a panel row (group panels): border (a box on the terminal background) or fill (no border, a background); each mode keeps its colour'],
      ['r, R', 'reset this colour, reset all'],
      ['s, u', 'save to theme.json, go back to the saved colours'],
      ['q', 'close (asks once when there are unsaved changes)'],
    ],
  ],
];

/* the sections whose title contains `filter` (case-insensitive); all of them without one */
const pick = filter => (filter ? KEY_SECTIONS.filter(([title]) => title.toLowerCase().includes(String(filter).toLowerCase())) : KEY_SECTIONS);

/**
 * the items of the context menu, in table order: `{ group, label, run, shortcut, when }` (see KEY_SECTIONS); `group`
 * is the section title, the menu draws a separator where it changes
 *
 * @returns {object[]}
 */
export const menuItems = () => KEY_SECTIONS.flatMap(([group, rows]) => rows.flatMap(([, , items = []]) => items.map(it => ({ group, ...it }))));

/** the titles of the sections, for the error line of a filter that matches nothing */
export const keySectionTitles = () => KEY_SECTIONS.map(([title]) => title);

/**
 * the table as text: a title per section, the keys padded into a column, the description after it.
 *
 * @param {object} [o]
 * @param {string} [o.filter]  only the sections whose title contains it
 * @param {boolean} [o.color]  keys and titles in colour (SGR); plain when false
 * @param {string} [o.keyColor]  '#rrggbb' of the keys
 * @param {number} [o.width]  the columns the text may use: a description that does not fit continues on the lines below it, under itself; no limit without it
 * @returns {string}
 */
export function keysText({ filter, color = false, keyColor = '#2dd4bf', width: max = 0 } = {}) {
  const sections = pick(filter);
  const out = [];

  for(const [title, rows] of sections) {
    const width = Math.min(34, Math.max(...rows.map(([k]) => stringWidth(k))));

    if(out.length) out.push('');
    out.push(color ? style(title, { bold: true }) : title);

    for(const [keys, what] of rows) {
      const k = stringWidth(keys) > width ? keys : pad(keys, width);
      const lines = max > 0 ? wrap(what, Math.max(20, max - 4 - stringWidth(k))) : [what];

      out.push(`  ${color ? style(k, { fg: keyColor }) : k}  ${lines[0]}`);
      for(const more of lines.slice(1)) out.push(`  ${' '.repeat(stringWidth(k))}  ${more}`);
    }
  }

  return out.join('\n');
}

/* the keys cell of the manual: alternatives each in code; a cell that says "/" or "then" is one piece of code */
const keyCell = keys => (/ \/ | then /.test(keys) ? `\`${keys}\`` : keys.split(', ').map(k => `\`${k}\``).join(', '));

/** the table as markdown for the manual: a heading and a two-column table per section */
export function keysMarkdown() {
  return KEY_SECTIONS.map(([title, rows]) => [`#### ${title}`, '', '| Keys | What it does |', '| --- | --- |', ...rows.map(([keys, what]) => `| ${keyCell(keys)} | ${what} |`)].join('\n')).join('\n\n');
}
