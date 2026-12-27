# drive the real phalanx in a private tmux server, profile each phase on its own
import subprocess, time, os, sys, signal, shutil, json
S = '/mnt/data/tmp/claude-1000/s/787910883617/scratchpad/prof'
A, O = S + '/app', S + '/app/out'
perf = '--noperf' not in sys.argv
for d in ('home', 'work'):
    shutil.rmtree(A + '/' + d, ignore_errors=True); os.makedirs(A + '/' + d)
tm = lambda *a: subprocess.run(['tmux', '-L', 'qbench', '-f', '/dev/null', *a], capture_output=True, text=True).stdout
mods = f'{S}/bfp;/usr/local/lib/x86_64-linux-gnu/quickjs;/usr/local/lib/quickjs'
env = {'HOME': A + '/home', 'PATH': '/usr/local/bin:/usr/bin:/bin', 'TERM': 'tmux-256color', 'LANG': 'C.UTF-8',
       'LD_LIBRARY_PATH': S + '/qjsbuild', 'QUICKJS_MODULE_PATH': mods, 'FREELLMAPI_URL': 'http://127.0.0.1:18765/v1', 'FREELLMAPI_KEY': 'x', 'HOOK_OUT': O + '/hook.txt'}
cmd = ['env', '-i', *[f'{k}={v}' for k, v in env.items()], S + '/bfp/qjsm', os.environ.get('PH', '/home/roman/Sources/phalanx') + '/repl.js',
       '--provider', 'freellm', '--model', 'mock', '--stream', '--yes', '--root', A + '/work']
mock = subprocess.Popen([sys.executable, '-I', A + '/mock.py', '18765'], stdout=open(O + '/mock.log', 'w'), stderr=subprocess.STDOUT)
results = {}

def cpu(pid):
    f = open(f'/proc/{pid}/stat').read().rsplit(') ', 1)[1].split()
    return (int(f[11]) + int(f[12])) / os.sysconf('SC_CLK_TCK')

def wait_idle(pid, quiet=1.0, limit=120, marker=None):
    end, last, since = time.time() + limit, cpu(pid), time.time()
    while time.time() < end:
        time.sleep(0.1)
        c = cpu(pid)
        if c - last > 0.011: since = time.time()
        last = c
        if time.time() - since >= quiet and (marker is None or marker()): return True
    return False

def phase(name, fn, quiet=1.0, marker=None):
    procs = []
    if perf:
        procs = [subprocess.Popen(['perf', 'record', '-g', '-F', '8000', '-p', str(pid), '-o', f'{O}/{name}.data'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL),
                 subprocess.Popen(['perf', 'stat', '-x,', '-e', 'task-clock,instructions:u', '-p', str(pid), '-o', f'{O}/{name}.stat'])]
        time.sleep(0.4)
    c0, t0, b0 = cpu(pid), time.time(), os.path.getsize(O + '/tty')
    fn()
    ok = wait_idle(pid, quiet, marker=marker)
    results[name] = {'cpu_s': round(cpu(pid) - c0, 2), 'wall_s': round(time.time() - t0 - quiet, 2), 'tty_bytes': os.path.getsize(O + '/tty') - b0, 'ok': ok}
    for p in procs: p.send_signal(signal.SIGINT)
    for p in procs: p.wait()
    print(name, results[name], flush=True)

def type_(text, delay=0.02):
    for ch in text:
        tm('send-keys', '-t', 'b', '-l', '--', ch); time.sleep(delay)

def key(k): tm('send-keys', '-t', 'b', k)
asked = lambda n: (lambda: open(O + '/mock.log').read().count('request ' + n + ' ') >= 1)
def ask(n): type_('BENCH:' + n, 0.01); key('Enter')

try:
    time.sleep(0.5)
    tm('new-session', '-d', '-s', 'b', '-x', '160', '-y', '45', 'sleep 1000')
    tm('set-option', '-g', 'history-limit', '2000')
    open(O + '/tty', 'w').close()
    tm('pipe-pane', '-t', 'b', '-o', f'cat >> {O}/tty')
    t0 = time.time()
    tm('respawn-pane', '-k', '-t', 'b', ' '.join("'" + c + "'" for c in cmd))
    pid = int(tm('display', '-p', '-t', 'b', '#{pane_pid}'))
    wait_idle(pid, 1.5)
    results['startup'] = {'cpu_s': round(cpu(pid), 2), 'wall_s': round(time.time() - t0 - 1.5, 2), 'tty_bytes': os.path.getsize(O + '/tty')}
    print('startup', results['startup'])
    open(O + '/start.screen', 'w').write(tm('capture-pane', '-p', '-t', 'b'))
    keys = 'please profile all of lib/terminal and tell me which code path would profit from native code, thanks. ' * 3
    phase('idle', lambda: time.sleep(10))
    phase('type_empty', lambda: type_(keys))
    key('C-u'); time.sleep(0.5)
    phase('wait_model', lambda: ask('slow'), quiet=2, marker=asked('slow'))
    phase('stream_md', lambda: ask('md'), quiet=2, marker=asked('md'))
    phase('stream_wide', lambda: ask('wide'), quiet=2, marker=asked('wide'))
    phase('stream_bulk', lambda: ask('bulk'), quiet=3, marker=asked('bulk'))
    open(O + '/bulk.screen', 'w').write(tm('capture-pane', '-p', '-t', 'b'))
    replies_done = open(O + '/mock.log').read()
    open(O + '/mock.log', 'a').write('--\n')
    again = lambda n, k: (lambda: open(O + '/mock.log').read().count('request ' + n + ' ') >= k)
    phase('stream_md_cap', lambda: ask('md'), quiet=2, marker=again('md', 2))
    phase('type_cap', lambda: type_(keys))
    key('C-u'); time.sleep(0.5)
    phase('scroll_cap', lambda: [(key('PPage'), time.sleep(0.1)) for i in range(30)] + [(key('NPage'), time.sleep(0.1)) for i in range(30)])
    open(O + '/scroll.screen', 'w').write(tm('capture-pane', '-p', '-t', 'b'))
    phase('resize_cap', lambda: [(tm('resize-window', '-t', 'b', '-x', str(x), '-y', '45'), time.sleep(0.8)) for x in (110, 160, 110, 160)], quiet=2)
    phase('pane_on', lambda: (type_('/split', 0.01), key('Enter'), time.sleep(1)))
    open(O + '/pane.screen', 'w').write(tm('capture-pane', '-p', '-t', 'b'))
    phase('stream_md_pane', lambda: ask('md'), quiet=2, marker=again('md', 3))
    open(O + '/end.screen', 'w').write(tm('capture-pane', '-p', '-t', 'b'))
finally:
    tm('kill-server'); mock.terminate()
    json.dump(results, open(O + '/results.json', 'w'), indent=1)
