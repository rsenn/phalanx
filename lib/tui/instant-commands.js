/* instant-commands: the lines that run at once, beside a running request.
 *
 * ```js
 * isInstant('/config get model'); // true
 * isInstant('/clear');            // false, waits its turn
 * ```
 *
 * the rule is in doc/17_ARCHITECTURE.md, "how to add a command"
 */

export const GATEWAY_VIEW = /^\/gateway(\s+(usage|providers|keys|forecast|quota|limits|limited|models|api))?(\s|$)/;
export const INSTANT = [
  GATEWAY_VIEW,
  /^\/budget(\s|$)/,
  /^\/usage\s+history(\s|$)/,
  /^\/events(\s|$)/,
  /^\/(verbose|noattach)(\s|$)/,
  /^\/report(?!.*\sby=)(\s|$)/, // by= asks a model: waits its turn
  /^\/split(\s|$)/,
  /^\/(screenshot|record)(\s|$)/,
  /^\/(mouse|stream|diff|log|view|copy|export|context)(\s|$)/,
  /^\/(remote-control|listen)(\s|$)/,
  /^\/run\s/,
  /^\/(model|provider)$/,
  /^\/(fallback|handoff-model)(\s|$)/,
  /^\/route(\s+list)?$/,
  /^\/brief\s+(show|copy|save(\s.*)?)$/, // only read the stored brief
  /^\/image\s+(jobs|cancel(\s+\d+)?)$/,
  /^\/proxy(\s+(on|off|keyless))?$/,
  /^\/(help|keys|shortcuts|status|usage|about|uptime|tools|mode|last|requests)(\s|$)/,
  /^\/gateway(\s+(usage|providers|keys|forecast|quota|limits|limited|models|api)\b.*)?$/,
  /^\/standby(\s+(on|off))?$/,
  /^\/bounded(\s+(on|off|auto))?$/,
  /^\/delegate(\s+(on|off|add|remove|pin)\b.*)?$/,
  /^\/agents(\s|$)/,
  /^\/agent\s+\S/, // another agent never waits; bare /agent is a form
  /^\/planner\s+\S+\s+\S/,
  /^\/monitor(\s|$)/, // like /say, a MODEL opens its planner at once
  /^\/say\s+\S+\s+\S/, // goes to its planner at once
  /^\/bg(\s+(list|logs|stop|prune)\b.*)?$/,
  /^\/config(\s|$)/, // every form: show, get, set, unset, session, ?
  /^\/skill(\s+loaded)?$/,
  /^\/rename(\s|$)/,
  /^\/queue(\s|$)/,
  /^\/(context|files)(\s|$)/,
  /^\/system$/,
  /^\/cd(\s|$)/,
  /^\/model\s+list\b/,
  /^\/model\s+health\b/,
  /^\/model\s+(skip|unskip)(\s|$)/,
  /^\/(theme|sessions|env)(\s|$)/,
];

export const isInstant = line => INSTANT.some(re => re.test(line.trim()));
