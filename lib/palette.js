/**
 * palette: every color of the phalanx TUI as a '#rrggbb' string, in
 * one place. look.js (panels, notes, tool lines) and rawcolor.js (the raw
 * content of Ctrl-O verbose mode) take their colors from here; nothing
 * else is defined in this file.
 *
 * ```js
 * import { ACCENT, RAW_KEY } from './palette.js';
 * ```
 *
 * The colours are live: the scalar ones are `export let` and STOPS / TOOL_COLORS are changed in place, so an
 * import sees an edit made by the theme editor (`/theme`, lib/tui/theme-editor.js). Never cache one at load:
 * read it where it is used, or re-derive in an onThemeChange() listener. theme.json in the config directory
 * overrides the defaults below (only the colours that differ), see "Theme editor" in doc/17_ARCHITECTURE.md.
 */
import { loadFile } from 'std';
import { configDir, writeConfigFile } from './config.js';

/** gradient of the look.js widgets, the accent is its first stop */
export const STOPS = ['#2dd4bf', '#a3e635', '#fbbf24'];
export let ACCENT = STOPS[0];
export let WARN = STOPS[2];

/** generic highlighter: file names, token counts, sizes, times, other numbers, arrows */
export let FILE = '#ffcc00';
export let TOKENS = '#38bdf8';
export let SIZES = '#a78bfa';
export let TIMES = '#fba000';
export let NUMBERS = '#fdba74';
export let MODEL = '#f5c638';
export let ARROWS = '#a3e635';

/** text, errors and the dark grey of a line that came over the control socket */
export let TEXT = '#cbd5e1';
export let ERROR = '#f87171';
export let REMOTE = '#8a8a8a';

/** shell command syntax: quoted strings, operators, variables, paths */
export let SHELL_STRING = '#86efac';
export let SHELL_OP = '#f472b6';
export let SHELL_VAR = '#c084fc';
export let SHELL_PATH = '#fde68a';

/** a color per kind of tool: looking is green and blue, changing red and amber, running pink, talking violet */
export const TOOL_COLORS = {
  read_file: '#3ed610',
  list_directory: '#10a0ff',
  grep: '#3e6efa',
  write_file: '#b40035',
  edit_file: '#ff8000',
  insert_above: '#cec03f',
  run_command: '#e52087',
  ask_user: '#8d1fff',
  for_each: '#96c507',
  spawn_agent: '#6148ff',
};

/** raw content: keys, strings, numbers, literals; diff add and del lines */
export let RAW_KEY = '#1f8181';
export let RAW_STRING = '#67ff00';
export let HIGHLIGHT = '#d9a51f';
export let RAW_LITERAL = '#651dff';
export let DIFF_ADD = '#07923a';
export let DIFF_DEL = '#f83171';

/** JSON, island pastels: a soft lagoon for keys, saturated coral, mango and hibiscus for the values */
export let JSON_KEY = '#9fe0d6';
export let JSON_STRING = '#ff8c69';
export let JSON_NUMBER = '#ffd23f';
export let JSON_LITERAL = '#ff4fa7';

/** the background of the selected row of a list (bright enough to stand out on a dark terminal) and of a marked one */
export let SELECT_BG = '#1c7f72';
export let MARK_BG = '#5f3da8';

/** beach / balearic theme: panel border, header, hints */
export let BORDER = '#a000ff';
export let HEADER = '#ffcc00';
export let HINT = '#9C8F7E';

/** the plain text of a model reply: soft light grey, not the terminal's own (often bright white) foreground */
export let REPLY = '#c0c0c0';

/** prose, inline code and code fences of the reasoning text */
export let PROSE = '#999999';
export let INLINE_CODE = '#5080ff';
export let CODE_FENCE = '#4040FF';

/** strings in fenced code, background shading of a fence */
export let CODE_STRING = '#F2CC8F';
export let CODE_BG = '#0f292e';
export let ARG_BG = '#1c1c1c';

/** name of the theme above */
export const THEME = 'beach / balearic';

/** status and neutral colours of the gateway tables, the status line and the model lists (were literals in repl.js) */
export let OK = '#4ade80';
export let MUTED = '#787878';
export let SPENT = '#fb923c';
export let SLATE = '#94a3b8';
export let GREY = '#9ca3af';
export let CYAN = '#22d3ee';
export let FUCHSIA = '#e879f9';
export let WHITE = '#ffffff';
/** net pane card: the reasoning/down-rate accent (was a literal `125;211;252` in net-pane.js) */
export let NET_DOWN = '#7dd3fc';
/** raw traffic of the pinned connection: received, sent */
export let NET_RAW_IN = '#7dd3fc';
export let NET_RAW_OUT = '#fbbf24';
export let NET_SOCKS_BG = '#7c3aed';
export let NET_SOCKS_FG = '#ffffff';
export let NET_DIRECT_BG = '#16a34a';
export let NET_DIRECT_FG = '#04130a';
export let NET_MIXED_BG = '#d97706';
export let NET_MIXED_FG = '#1a1100';
export let CORAL = '#E07A5F';

/* the editable colours: [name, group, what it colours]. a name is the export, STOPS.N or TOOL_COLORS.tool;
   ACCENT and WARN are STOPS.0 and STOPS.2 */
const LIST = [
  ['STOPS.0', 'gradient', 'start of the gradient, the accent (ACCENT): panels, notes, prompt'],
  ['STOPS.1', 'gradient', 'middle of the gradient'],
  ['STOPS.2', 'gradient', 'end of the gradient, warnings (WARN)'],
  ['BORDER', 'frame', 'context menu border'],
  ['HEADER', 'frame', 'headings'],
  ['HINT', 'frame', 'hints'],
  ['SELECT_BG', 'frame', 'background of the selected row'],
  ['MARK_BG', 'frame', 'background of a marked row'],
  ['TEXT', 'text', 'plain text'],
  ['REPLY', 'text', 'text of a model reply'],
  ['PROSE', 'text', 'reasoning text'],
  ['ERROR', 'text', 'errors'],
  ['REMOTE', 'text', 'a line from the control socket'],
  ['FILE', 'highlight', 'file names'],
  ['TOKENS', 'highlight', 'token counts'],
  ['SIZES', 'highlight', 'sizes'],
  ['TIMES', 'highlight', 'times'],
  ['NUMBERS', 'highlight', 'other numbers'],
  ['MODEL', 'highlight', 'model names'],
  ['ARROWS', 'highlight', 'arrows'],
  ['SHELL_STRING', 'shell', 'quoted strings'],
  ['SHELL_OP', 'shell', 'operators'],
  ['SHELL_VAR', 'shell', 'variables'],
  ['SHELL_PATH', 'shell', 'paths'],
  ['TOOL_COLORS.read_file', 'tools', 'read_file'],
  ['TOOL_COLORS.list_directory', 'tools', 'list_directory'],
  ['TOOL_COLORS.grep', 'tools', 'grep'],
  ['TOOL_COLORS.write_file', 'tools', 'write_file'],
  ['TOOL_COLORS.edit_file', 'tools', 'edit_file'],
  ['TOOL_COLORS.insert_above', 'tools', 'insert_above'],
  ['TOOL_COLORS.run_command', 'tools', 'run_command'],
  ['TOOL_COLORS.ask_user', 'tools', 'ask_user'],
  ['TOOL_COLORS.for_each', 'tools', 'for_each'],
  ['TOOL_COLORS.spawn_agent', 'tools', 'spawn_agent'],
  ['RAW_KEY', 'raw', 'keys in raw content'],
  ['RAW_STRING', 'raw', 'strings in raw content'],
  ['HIGHLIGHT', 'raw', 'the secondary hue: numbers, inline code, H2 headings, 4xx'],
  ['RAW_LITERAL', 'raw', 'literals in raw content'],
  ['JSON_KEY', 'raw', 'JSON keys'],
  ['JSON_STRING', 'raw', 'JSON string values'],
  ['JSON_NUMBER', 'raw', 'JSON numbers'],
  ['JSON_LITERAL', 'raw', 'JSON true, false, null'],
  ['DIFF_ADD', 'raw', 'added diff lines'],
  ['DIFF_DEL', 'raw', 'removed diff lines'],
  ['INLINE_CODE', 'code', 'inline code'],
  ['CODE_FENCE', 'code', 'code fence'],
  ['CODE_STRING', 'code', 'strings in fenced code'],
  ['CODE_BG', 'code', 'background of a fence'],
  ['ARG_BG', 'code', 'background of a quoted tool call argument'],
  ['OK', 'status', 'ok, ready'],
  ['MUTED', 'status', 'muted text'],
  ['SPENT', 'status', 'spent, limited'],
  ['SLATE', 'status', 'neutral blue-grey'],
  ['GREY', 'status', 'neutral grey'],
  ['CYAN', 'status', 'cyan'],
  ['FUCHSIA', 'status', 'fuchsia'],
  ['WHITE', 'status', 'white'],
  ['CORAL', 'status', 'coral'],
  ['NET_DOWN', 'net', 'network card down/reasoning accent'],
  ['NET_RAW_IN', 'net', 'raw traffic, received'],
  ['NET_RAW_OUT', 'net', 'raw traffic, sent'],
  ['NET_SOCKS_BG', 'net', 'route chip: socks bg'],
  ['NET_SOCKS_FG', 'net', 'route chip: socks fg'],
  ['NET_DIRECT_BG', 'net', 'route chip: direct bg'],
  ['NET_DIRECT_FG', 'net', 'route chip: direct fg'],
  ['NET_MIXED_BG', 'net', 'route chip: mixed bg'],
  ['NET_MIXED_FG', 'net', 'route chip: mixed fg'],
];

/* the scalar bindings, set by name (a live binding can only be assigned inside this module) */
const SET = {
  BORDER: v => (BORDER = v), HEADER: v => (HEADER = v), HINT: v => (HINT = v), SELECT_BG: v => (SELECT_BG = v), MARK_BG: v => (MARK_BG = v),
  TEXT: v => (TEXT = v), REPLY: v => (REPLY = v), PROSE: v => (PROSE = v), ERROR: v => (ERROR = v), REMOTE: v => (REMOTE = v),
  FILE: v => (FILE = v), TOKENS: v => (TOKENS = v), SIZES: v => (SIZES = v), TIMES: v => (TIMES = v), NUMBERS: v => (NUMBERS = v), MODEL: v => (MODEL = v), ARROWS: v => (ARROWS = v),
  SHELL_STRING: v => (SHELL_STRING = v), SHELL_OP: v => (SHELL_OP = v), SHELL_VAR: v => (SHELL_VAR = v), SHELL_PATH: v => (SHELL_PATH = v),
  RAW_KEY: v => (RAW_KEY = v), RAW_STRING: v => (RAW_STRING = v), HIGHLIGHT: v => (HIGHLIGHT = v), RAW_LITERAL: v => (RAW_LITERAL = v), JSON_KEY: v => (JSON_KEY = v), JSON_STRING: v => (JSON_STRING = v), JSON_NUMBER: v => (JSON_NUMBER = v), JSON_LITERAL: v => (JSON_LITERAL = v), DIFF_ADD: v => (DIFF_ADD = v), DIFF_DEL: v => (DIFF_DEL = v),
  INLINE_CODE: v => (INLINE_CODE = v), CODE_FENCE: v => (CODE_FENCE = v), CODE_STRING: v => (CODE_STRING = v), CODE_BG: v => (CODE_BG = v), ARG_BG: v => (ARG_BG = v),
  OK: v => (OK = v), MUTED: v => (MUTED = v), SPENT: v => (SPENT = v), SLATE: v => (SLATE = v), GREY: v => (GREY = v), CYAN: v => (CYAN = v), FUCHSIA: v => (FUCHSIA = v), WHITE: v => (WHITE = v), CORAL: v => (CORAL = v), NET_DOWN: v => (NET_DOWN = v), NET_RAW_IN: v => (NET_RAW_IN = v), NET_RAW_OUT: v => (NET_RAW_OUT = v), NET_SOCKS_BG: v => (NET_SOCKS_BG = v), NET_SOCKS_FG: v => (NET_SOCKS_FG = v), NET_DIRECT_BG: v => (NET_DIRECT_BG = v), NET_DIRECT_FG: v => (NET_DIRECT_FG = v), NET_MIXED_BG: v => (NET_MIXED_BG = v), NET_MIXED_FG: v => (NET_MIXED_FG = v),
};
const GET = {
  BORDER: () => BORDER, HEADER: () => HEADER, HINT: () => HINT, SELECT_BG: () => SELECT_BG, MARK_BG: () => MARK_BG,
  TEXT: () => TEXT, REPLY: () => REPLY, PROSE: () => PROSE, ERROR: () => ERROR, REMOTE: () => REMOTE,
  FILE: () => FILE, TOKENS: () => TOKENS, SIZES: () => SIZES, TIMES: () => TIMES, NUMBERS: () => NUMBERS, MODEL: () => MODEL, ARROWS: () => ARROWS,
  SHELL_STRING: () => SHELL_STRING, SHELL_OP: () => SHELL_OP, SHELL_VAR: () => SHELL_VAR, SHELL_PATH: () => SHELL_PATH,
  RAW_KEY: () => RAW_KEY, RAW_STRING: () => RAW_STRING, HIGHLIGHT: () => HIGHLIGHT, RAW_LITERAL: () => RAW_LITERAL, JSON_KEY: () => JSON_KEY, JSON_STRING: () => JSON_STRING, JSON_NUMBER: () => JSON_NUMBER, JSON_LITERAL: () => JSON_LITERAL, DIFF_ADD: () => DIFF_ADD, DIFF_DEL: () => DIFF_DEL,
  INLINE_CODE: () => INLINE_CODE, CODE_FENCE: () => CODE_FENCE, CODE_STRING: () => CODE_STRING, CODE_BG: () => CODE_BG, ARG_BG: () => ARG_BG,
  OK: () => OK, MUTED: () => MUTED, SPENT: () => SPENT, SLATE: () => SLATE, GREY: () => GREY, CYAN: () => CYAN, FUCHSIA: () => FUCHSIA, WHITE: () => WHITE, CORAL: () => CORAL, NET_DOWN: () => NET_DOWN, NET_RAW_IN: () => NET_RAW_IN, NET_RAW_OUT: () => NET_RAW_OUT, NET_SOCKS_BG: () => NET_SOCKS_BG, NET_SOCKS_FG: () => NET_SOCKS_FG, NET_DIRECT_BG: () => NET_DIRECT_BG, NET_DIRECT_FG: () => NET_DIRECT_FG, NET_MIXED_BG: () => NET_MIXED_BG, NET_MIXED_FG: () => NET_MIXED_FG,
};

/* panel types: [name, description, default mode, default border colour, default fill colour]. A type keeps a colour per
   mode (the stored names `PANEL.<type>.border` and `.fill`, and the mode `PANEL.<type>.mode`); its one visible entry
   `PANEL.<type>` is the colour of the active mode. The defaults are the colours the panels had before they were typed */
const PANEL_LIST = [
  ['thinking', 'the reasoning panel', 'border', '#e07a5f', '#3a1f18'],
  ['tool', 'tool call, result and diff panels', 'border', '#c084fc', '#2a1f3d'],
  ['request', 'verbose request and reply panels', 'border', '#c084fc', '#2a1f3d'],
  ['error', 'error panels', 'border', '#f87171', '#3d1a1a'],
  ['remote', 'lines typed into this session from elsewhere', 'border', '#9b111e', '#2e0a0f'],
  ['warn', 'give-up and exhausted panels', 'border', '#fbbf24', '#3d2e0f'],
  ['info', 'quota, help, keys, about, ip change, /view', 'border', '#2dd4bf', '#0f3d3a'],
  ['net.model', 'net pane card: model', 'fill', '#2dd4bf', '#0f3d3a'],
  ['net.sub', 'net pane card: sub-agent', 'fill', '#38bdf8', '#17304f'],
  ['net.standby', 'net pane card: standby', 'fill', '#8b5cf6', '#2b2350'],
  ['net.explore', 'net pane card: exploration', 'fill', '#f59e0b', '#4a3410'],
  ['net.compact', 'net pane card: compaction', 'fill', '#c026d3', '#43204a'],
  ['net.cdp', 'net pane card: CDP', 'fill', '#22c55e', '#15401f'],
  ['net.http', 'net pane card: http', 'fill', '#60a5fa', '#1d3347'],
  ['net.tcp', 'net pane card: tcp', 'fill', '#9ca3af', '#2a2a2a'],
];

/** the panel types: { name, desc, mode, border, fill } (the defaults) */
export const PANEL_TYPES = PANEL_LIST.map(([name, desc, mode, border, fill]) => ({ name, desc, mode, border, fill }));

/* the two colours a panel type stores, and its modes: a box (border), a rectangle (fill) or a box on a rectangle (both) */
const PANEL_SIDES = ['border', 'fill'];
const PANEL_MODES = new Set([...PANEL_SIDES, 'both']);
const panelMode = {};
for(const t of PANEL_TYPES) panelMode[t.name] = t.mode;

/** the editable colours in list order: { name, group, desc }; a panel type is one entry (its colour in the active mode) */
export const ENTRIES = [...LIST.map(([name, group, desc]) => ({ name, group, desc })), ...PANEL_TYPES.map(t => ({ name: `PANEL.${t.name}`, group: 'panels', desc: t.desc }))];

/** a '#rrggbb' string, lower-cased, or null */
export const normalizeHex = v => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : null);

/** [r, g, b] of '#rrggbb' */
export const hexToRgb = hex => [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16));

/** '#rrggbb' of [r, g, b] */
export const rgbToHex = rgb => `#${rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

/** the current colour of an entry, undefined for an unknown name */
export function getColor(name) {
  if(name.startsWith('STOPS.')) return STOPS[+name.slice(6)];
  if(name.startsWith('TOOL_COLORS.')) return TOOL_COLORS[name.slice(12)];
  if(name in panelStore) return panelStore[name];
  if(panelType(name)) return panelColor(name.slice(6));
  return GET[name]?.();
}

/* the stored colours of the panel types, by their full name `PANEL.<type>.border` / `.fill` */
const panelStore = {};
for(const t of PANEL_TYPES) (panelStore[`PANEL.${t.name}.border`] = t.border), (panelStore[`PANEL.${t.name}.fill`] = t.fill);

/* a panel entry name is `PANEL.<type>` (the active mode), `PANEL.<type>.border` or `.fill` (stored), or `PANEL.<type>.mode` */
const panelType = name => PANEL_TYPES.find(t => name === `PANEL.${t.name}`)?.name;
/* the colour of a type's mode: `both` shows its border colour (the entry's colour); the background is `.fill` */
const sideOf = type => (panelMode[type] === 'fill' ? 'fill' : 'border');
const panelColor = (type, side = sideOf(type)) => panelStore[`PANEL.${type}.${side}`];

/* the defaults are lower-case, as setColor() stores them, so a colour put back compares equal */
const DEFAULTS = { ...Object.fromEntries(LIST.map(([name]) => [name, getColor(name).toLowerCase()])), ...panelStore };
const MODE_DEFAULTS = Object.fromEntries(PANEL_TYPES.map(t => [`PANEL.${t.name}.mode`, t.mode]));
const listeners = new Set();
let version = 0;

/** the default colour of an entry */
export const defaultColor = name => (panelType(name) ? DEFAULTS[`${name}.${sideOf(name.slice(6))}`] : DEFAULTS[name]);

/** the default mode of a panel type ('border', 'fill' or 'both'), undefined for an unknown type */
export const defaultPanelMode = type => MODE_DEFAULTS[`PANEL.${type}.mode`];

/** counts the changes, so a cache can tell it is stale */
export const themeVersion = () => version;

/** fn() runs after every change; returns the function that removes it */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const changed = () => {
  ACCENT = STOPS[0];
  WARN = STOPS[2];
  version++;
  for(const fn of listeners) fn();
};

function put(name, hex) {
  if(name.startsWith('STOPS.')) STOPS[+name.slice(6)] = hex;
  else if(name.startsWith('TOOL_COLORS.')) TOOL_COLORS[name.slice(12)] = hex;
  else if(name in panelStore) panelStore[name] = hex;
  else if(panelType(name)) panelStore[`${name}.${sideOf(name.slice(6))}`] = hex;
  else SET[name](hex);
}

/** sets an entry; false for an unknown name or a value that is not '#rrggbb' (nothing changes) */
export function setColor(name, value) {
  const hex = normalizeHex(value);
  if(!hex || !(name in DEFAULTS || panelType(name))) return false;
  if(getColor(name) !== hex) {
    put(name, hex);
    changed();
  }
  return true;
}

/** puts every entry of `colors` ({ name: '#rrggbb' }, panel modes as `PANEL.<type>.mode`) in, the others back to their
    default; one change event. The entry `PANEL.<type>` itself sets the colour of the type's mode in `colors` */
export function loadTheme(colors = {}) {
  for(const name of Object.keys(DEFAULTS)) put(name, normalizeHex(colors?.[name]) ?? DEFAULTS[name]);
  for(const name of Object.keys(MODE_DEFAULTS)) panelMode[name.slice(6, -5)] = PANEL_MODES.has(colors?.[name]) ? colors[name] : MODE_DEFAULTS[name];
  for(const t of PANEL_TYPES) if(normalizeHex(colors?.[`PANEL.${t.name}`])) put(`PANEL.${t.name}`, normalizeHex(colors[`PANEL.${t.name}`]));
  changed();
}

/** an entry back to its default; a panel type goes back in mode and in both colours */
export function resetColor(name) {
  const type = panelType(name);
  if(!type) return setColor(name, DEFAULTS[name]);
  panelMode[type] = MODE_DEFAULTS[`${name}.mode`];
  for(const m of PANEL_SIDES) panelStore[`${name}.${m}`] = DEFAULTS[`${name}.${m}`];
  changed();
  return true;
}

/** the mode of a panel type, 'border', 'fill' or 'both' (undefined for an unknown type) */
export const getPanelMode = type => panelMode[type];

/** sets the mode of a panel type; false for an unknown type or mode (nothing changes) */
export function setPanelMode(type, mode) {
  if(!(type in panelMode) || !PANEL_MODES.has(mode)) return false;
  if(panelMode[type] !== mode) {
    panelMode[type] = mode;
    changed();
  }
  return true;
}

/** the options of `widgets.panel` for a panel type: a box with a border on the terminal's background, a borderless
    panel on a background, or a box on a background (`both`); {} for an unknown type */
export function panelStyle(type) {
  const mode = panelMode[type];
  if(!mode) return {};
  if(mode === 'both') return { kind: 'box', border: panelColor(type, 'border'), background: panelColor(type, 'fill') };
  return mode === 'fill' ? { kind: 'plain', background: panelColor(type, 'fill') } : { kind: 'box', border: panelColor(type, 'border') };
}

/** { type: { mode, border, fill } } of every panel type, as the web UI takes it */
export const panelTheme = () => Object.fromEntries(PANEL_TYPES.map(t => [t.name, { mode: panelMode[t.name], border: panelColor(t.name, 'border'), fill: panelColor(t.name, 'fill') }]));

/** { name: value } of what differs from the defaults: the colours as hex and the panel modes: what theme.json holds */
export const themeOverrides = () => ({
  ...Object.fromEntries(Object.keys(DEFAULTS).filter(n => getColor(n) !== DEFAULTS[n]).map(n => [n, getColor(n)])),
  ...Object.fromEntries(Object.keys(MODE_DEFAULTS).filter(n => panelMode[n.slice(6, -5)] !== MODE_DEFAULTS[n]).map(n => [n, panelMode[n.slice(6, -5)]])),
});

export const themePath = () => `${configDir()}/theme.json`;

/** the colours saved in theme.json ({} when there is none or it cannot be read) */
export function readTheme(path = themePath()) {
  try {
    const data = JSON.parse(loadFile(path) ?? '{}');
    return data && typeof data === 'object' ? Object.fromEntries(Object.entries(data).filter(([n, v]) => (n in DEFAULTS && normalizeHex(v)) || (n in MODE_DEFAULTS && PANEL_MODES.has(v)))) : {};
  } catch(e) {
    return {};
  }
}

/** writes the overrides to theme.json (an empty set writes `{}`); returns whether it worked */
export const saveTheme = (path = themePath()) => writeConfigFile(path, `${JSON.stringify(themeOverrides(), null, 2)}\n`);

/* the saved theme applies before any consumer builds a cache (no event: nobody listens yet) */
for(const name of Object.keys(DEFAULTS)) put(name, DEFAULTS[name]);
for(const [name, value] of Object.entries(readTheme())) {
  if(name in MODE_DEFAULTS) panelMode[name.slice(6, -5)] = value;
  else put(name, normalizeHex(value));
}

ACCENT = STOPS[0];
WARN = STOPS[2];
