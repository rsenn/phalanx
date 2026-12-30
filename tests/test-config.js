/* test-config.js: settings.json, the env file and system.md of lib/config.js */
import { getenv, setenv, loadFile } from 'std';
import { mkdir } from 'quickjs:os';
import { globalSettings, loadEnvFile, setSetting, unsetSetting, userSystemPrompt, writeConfigFile, settingsPath, configDir } from '../lib/config.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-config: ${what}`); process.exit(1); }
};

const dir = `/mnt/data/tmp/phalanx-config-test-${Date.now()}`;
mkdir('/mnt/data/tmp', 0o755);
setenv('XDG_CONFIG_HOME', dir);
check('configDir follows XDG', configDir() === `${dir}/phalanx`);

check('no file: no settings', JSON.stringify(globalSettings()) === '{}');

/* setSetting parses by type and refuses the rest */
check('number', setSetting('maxRounds', '25') === null && globalSettings().maxRounds === 25);
check('boolean on', setSetting('stream', 'on') === null && globalSettings().stream === true);
check('boolean off', setSetting('stream', '0') === null && globalSettings().stream === false);
check('string', setSetting('model', 'a/b') === null && globalSettings().model === 'a/b');
check('unknown key', /unknown setting/.test(setSetting('nope', '1')));
check('bad number', /takes a number/.test(setSetting('numCtx', 'abc')) && globalSettings().numCtx === undefined);
check('bad boolean', /takes a boolean/.test(setSetting('stream', 'maybe')));
check('unset', unsetSetting('model') === null && !('model' in globalSettings()));

/* a wrong type or an unknown key in the file is ignored, not fatal */
writeConfigFile(settingsPath(), JSON.stringify({ maxRounds: 'many', provider: 'x', bogus: 1, stream: true }));
check('wrong types dropped', JSON.stringify(globalSettings()) === '{"provider":"x","stream":true}');
writeConfigFile(settingsPath(), '{ not json');
check('broken json', JSON.stringify(globalSettings()) === '{}');

/* env file */
writeConfigFile(`${configDir()}/env`, ['# comment', 'PHX_A=one', 'export PHX_B = "two words"', "PHX_C='q'", 'PHX_SET=file', 'bad line', ''].join('\n'));
setenv('PHX_SET', 'shell');
check('env: count', loadEnvFile() === 3);
check('env: values', getenv('PHX_A') === 'one' && getenv('PHX_B') === 'two words' && getenv('PHX_C') === 'q');
check('env: a variable already set wins', getenv('PHX_SET') === 'shell');

/* system.md */
check('no system.md', userSystemPrompt() === null);
writeConfigFile(`${configDir()}/system.md`, '  \n');
check('blank system.md', userSystemPrompt() === null);
writeConfigFile(`${configDir()}/system.md`, '\nBe brief.\n');
check('system.md trimmed', userSystemPrompt() === 'Be brief.');

/* a setting with a fixed set of words refuses others */
check('spinner pattern', setSetting('spinner', 'wave') === null && globalSettings().spinner === 'wave');
check('unknown pattern refused', setSetting('spinner', 'wav').startsWith('spinner takes one of: orbit') && globalSettings().spinner === 'wave');

console.log('ok test-config');
