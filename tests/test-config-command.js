/* test-config-command.js: /config get, and every /config form runs at once */
import { setenv, exit } from 'std';
import { exec } from 'quickjs:os';
import { isInstant } from '../lib/tui/instant-commands.js';
import { cmdConfig } from '../lib/commands/project.js';
import { setSetting } from '../lib/config.js';
import { runtime } from '../lib/session/runtime.js';

let failed = 0;
const check = (what, ok) => ok || (failed++, console.log(`FAIL ${what}`));

for(const line of ['/config', '/config get model', '/config set model a', '/config unset model', '/config session noFailover on', '/config ?', ' /config '])
  check(`at once: ${line}`, isInstant(line));
check('others wait', !isInstant('/configure it') && !isInstant('/clear'));

const tmp = `/mnt/data/tmp/phalanx-config-cmd-${Date.now()}`;
setenv('XDG_CONFIG_HOME', tmp);
setSetting('model', 'a/b');
runtime.opts = { model: 'c/d' };

const said = async line => {
  const log = console.log;
  let out = '';
  console.log = (...a) => (out += a.join(' '));
  try {
    await cmdConfig(line);
  } finally {
    console.log = log;
  }
  return out.replace(/\x1b\[[0-9;]*m/g, '');
};

check('saved and now', (await said('/config get model')).includes('model: saved a/b, now c/d'));
check('nothing saved', (await said('/config get mode')).includes('mode: saved -, now -'));
check('unknown key', (await said('/config get nope')).includes('unknown setting "nope"'));
check('no key', (await said('/config get')).includes('usage: /config get KEY'));
exec(['rm', '-rf', tmp]);

console.log(failed ? `${failed} failed` : 'ok test-config-command');
exit(failed ? 1 : 0);
