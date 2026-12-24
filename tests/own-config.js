/* own-config: imported first by a test that changes settings, so the user's settings.json stays */
import { getenv, setenv } from 'std';
import { getpid, mkdir } from 'quickjs:os';

const dir = `${getenv('TMPDIR') || '/tmp'}/phalanx-test-config-${getpid()}`;

mkdir(dir, 0o700);
setenv('XDG_CONFIG_HOME', dir);
