import { note } from '../look.js';
import { dim, red } from '../ansi.js';
import { formatTable } from '../session/usage-stats.js';
import { LIMITS, groupNames, layersOf, limitRows, parseLimitValue, setSessionLimit } from '../agent/limits.js';
import { setLimitSetting } from '../config.js';
import { profileFor } from '../agent/model-profiles.js';
import { runtime } from '../session/runtime.js';

/* the groups with an on/off switch: `detectors` zeroes every detector, `bounded` is the /bounded flag */
const SWITCHES = ['detectors', 'bounded'];

const USAGE = '/limits [set NAME N|off NAME|reset NAME|save NAME [N]|unsave NAME|group detectors|bounded on|off]';

/* /limits - the loop limits and detectors, where each value comes from.
 *
 *   /limits                  the table: name, value, source
 *   /limits set NAME N       this session; 0 switches a detector off
 *   /limits off NAME         0 for a detector
 *   /limits reset NAME       back to the profile, settings or default
 *   /limits save NAME [N]    keep the value in settings.json for every session
 *   /limits unsave NAME      drop it from settings.json
 *   /limits group G on|off   all detectors, or the bounded guard
 *
 *   string  prompt  the line the user typed
 *   object  client  the chat client (names the model profile)
 */
export async function cmdLimits(prompt, client) {
  const { opts, statsRef } = runtime;
  const [verb = '', name, ...rest] = prompt.slice('/limits'.length).trim().split(/\s+/).filter(Boolean);
  const profile = () => profileFor(statsRef?.last()?.routedVia ?? client?.model ?? opts.model);
  const fail = text => void console.log(red(`error: ${text}`));
  const known = n => n in LIMITS;

  if(!verb) {
    const layers = layersOf(opts, profile());
    const rows = limitRows(layers).map(r => [r.name, String(r.value), r.from === 'profile' ? `profile (${profile().family})` : r.from, dim(r.text)]);

    return void console.log(`${formatTable([['name', 'value', 'from', ''], ...rows])}\n${dim(`${USAGE}`)}`);
  }

  if(verb === 'group') {
    const on = rest[0] === 'on' ? true : rest[0] === 'off' ? false : null;
    if(!SWITCHES.includes(name) || on === null) return fail(`usage: /limits group ${SWITCHES.join('|')} on|off`);

    if(name === 'bounded') opts.bounded = on;
    else for(const n of groupNames('detectors')) if(LIMITS[n].off) setSessionLimit(opts, n, on ? undefined : 0);

    return void console.log(note(`${name}: ${on ? 'on' : 'off'}`));
  }

  if(!['set', 'off', 'reset', 'save', 'unsave'].includes(verb)) return fail(`usage: ${USAGE}`);
  if(!name) return fail(`usage: /limits ${verb} NAME${verb === 'set' ? ' N' : ''}`);
  if(!known(name)) return fail(parseLimitValue(name, '0').error);

  if(verb === 'reset') {
    setSessionLimit(opts, name, undefined);
    return void console.log(note(`${name} reset`));
  }

  if(verb === 'unsave') {
    const err = setLimitSetting(name, undefined);
    return void (err ? fail(err) : console.log(note(`${name} removed from settings.json`)));
  }

  if(verb === 'off' && !LIMITS[name].off) return fail(`${name} has no off switch (0 is just 0); use /limits set ${name} N`);

  const text = verb === 'off' ? '0' : rest[0] ?? (verb === 'save' ? String(limitRows(layersOf(opts, profile())).find(r => r.name === name).value) : undefined);
  if(text === undefined) return fail(`usage: /limits set ${name} N`);

  const { value, error } = parseLimitValue(name, text);
  if(error) return fail(error);

  if(verb === 'save') {
    const err = setLimitSetting(name, value);
    return void (err ? fail(err) : console.log(note(`${name} = ${value} saved in settings.json, used by the next start`)));
  }

  setSessionLimit(opts, name, value);
  console.log(note(`${name} = ${value}${value === 0 && LIMITS[name].off ? ' (off)' : ''}`));
}
