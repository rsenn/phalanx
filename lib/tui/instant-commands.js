/* instant-commands: the lines that run at once, beside a running request.
 *
 * ```js
 * isInstant('/config get model'); // true
 * isInstant('/clear');            // false, waits its turn
 * ```
 *
 * the rule is in doc/17_ARCHITECTURE.md, "how to add a command"
 */

import { takeTo } from '../form.js';

export const GATEWAY_VIEW = /^\/gateway(\s+(usage|providers|keys|forecast|quota|limits|limited|models|api))?(\s|$)/;
export const INSTANT = [
  GATEWAY_VIEW,
  /* settings and views: nothing goes to the main model, the conversation stays */
  /^\/(delegate|standby|fallback|handoff-model|theme|sessions|env|config)(\s|$)/,
  /^\/(mode|think|stream|verbose|noattach|attach|split|mouse)(\s|$)/,
  /^\/(route|limits|budget|bounded|triad|queue|rename|cd|remote-control|listen)(\s|$)/,
  /^\/(help|keys|shortcuts|status|usage|about|uptime|mode|last|requests|events|ledger|plan-take)(\s|$)/,
  /^\/(done|failed)$/,
  /^\/(context|files|diff|log|view|copy|export|redraw|screenshot|record|run)(\s|$)/,
  /^\/(tools(?!\s+probe)|triage(?!\s+handoff)|tandem(?!\s+run)|proxy(?!\s+keyless\s+fix))(\s|$)/,
  /^\/(model|provider|system|goal|task)$/, // bare: only shows
  /^\/skill(\s+(loaded|list))?$/,
  /^\/model\s+(list|health|skip|unskip)(\s|$)/,
  /^\/report(?!.*\sby=)(\s|$)/, // by= asks a model: waits its turn
  /^\/brief\s+(show|copy|save(\s.*)?)$/, // only read the stored brief
  /^\/image\s+\S/, // the image model, not the main one; bare is a form
  /^\/bg(\s+(list|logs|stop|prune)\b.*)?$/,
  /* other agents never wait for the main one; bare /agent and /review are forms */
  /^\/(agents|monitor)(\s|$)/,
  /^\/(agent|review)\s+\S/,
  /^\/planner\s+\S+\s+\S/,
  /^\/say\s+\S+\s+\S/, // goes to its planner at once
];

/* with to= it ends in a model's run and waits its turn */
export const isInstant = line => takeTo(line).to === null && INSTANT.some(re => re.test(line.trim()));
