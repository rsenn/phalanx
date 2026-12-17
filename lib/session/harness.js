/**
 * Copies what runs (source: repl.js, ctl.js and lib/ next to .phalanx-snap-PID beside the harness
 * directory, the same depth so lib/'s ../../../quickjs/qjs-lws/lib imports still resolve; installed: the script and its
 * lib/ into the control directory) as the version a restart falls back to when the edited one dies at
 * startup. Snapshots of dead processes are removed.
 */

import { popen } from 'std';
import { getpid, kill, realpath, readdir } from 'os';
import { controlDir } from '../agent/control-socket.js';
import { rmSync } from 'fs';
import { normalizePath } from '../paths.js';
import { setDisplayRoot } from '../rel-path.js';
import { runtime } from './runtime.js';

export function snapshotHarness() {
  const { harness } = runtime;
  purgeSnapshots();

  /* installed: bin/phalanx imports ../lib/phalanx, so the copy keeps that shape (snap/bin/phalanx, snap/lib/phalanx) */
  const snap = harness.source ? `${harness.dir.replace(/\/[^/]*$/, "") || "."}/.phalanx-snap-${getpid()}` : `${controlDir()}/snap-${getpid()}`;
  const libDir = `${harness.dir}/../lib/phalanx`;
  const copy = harness.source
    ? `cp -r '${harness.dir}/repl.js' '${harness.dir}/ctl.js' '${harness.dir}/lib' '${snap}/'`
    : `mkdir -p '${snap}/bin' '${snap}/lib' && cp '${harness.script}' '${snap}/bin/' && cp -r '${libDir}' '${snap}/lib/'`;
  const pipe = popen(`mkdir -p '${snap}' && ${copy} 2>&1`, "r");
  if(!pipe) return;
  pipe.readAsString();

  if(pipe.close() === 0) {
    harness.snapDir = snap;
    harness.snap = harness.source ? `${snap}/repl.js` : `${snap}/bin/${harness.script.replace(/^.*\//, "")}`;
  }
}

/** removes the snapshots of processes that are gone (a crash does not clean up) */
export function purgeSnapshots() {
  const { harness } = runtime;
  for(const [dir, re] of [
    [harness.dir.replace(/\/[^/]*$/, "") || ".", /^\.phalanx-snap-(\d+)$/],
    [controlDir(), /^snap-(\d+)$/],
  ]) {
    const [names] = readdir(dir);

    for(const n of names ?? []) {
      const pid = +(re.exec(n)?.[1] ?? 0);
      if(pid && pid !== getpid() && kill(pid, 0) !== 0) rmSync(`${dir}/${n}`, { recursive: true, force: true });
    }
  }
}

export function initHarness(root) {
  const { harness, isSourceTree } = runtime;
  harness.script = realpath(scriptArgs[0])[0] ?? scriptArgs[0];
  harness.dir = harness.script.replace(/\/[^/]*$/, "") || ".";
  harness.source = isSourceTree(harness.dir);
  retargetHarness(root);
}

/** whether a write tool call would change a file of the running harness (only when it runs from source) */
export function touchesHarness(root, args) {
  const { harness } = runtime;
  if(!harness.target || typeof args?.path !== "string") return false;

  const full = normalizePath(args.path.startsWith("/") ? args.path : `${realpath(root)[0] ?? root}/${args.path}`);
  return full === harness.target || full.startsWith(`${harness.target}/`);
}

/** whether the project the model works in contains the harness (it is then told how to restart it safely) */
export function editsHarness(root) {
  const { harness } = runtime;
  if(!harness.target) return false;

  const r = realpath(root)[0] ?? root;
  return harness.target === r || harness.target.startsWith(`${r}/`) || r.startsWith(`${harness.target}/`);
}

/** the source tree of the harness at or above `root`, or null */
export function findSourceTree(root) {
  const { isSourceTree } = runtime;
  for(let dir = realpath(root)[0] ?? root; dir; dir = dir.replace(/\/[^/]*$/, "")) {
    if(isSourceTree(dir)) return dir;
    if(isSourceTree(`${dir}/examples/phalanx`)) return `${dir}/examples/phalanx`;
    if(!dir.includes("/", 1)) break;
  }

  return null;
}

export function removeSnapshot() {
  const { harness } = runtime;
  if(harness.snapDir) rmSync(harness.snapDir, { recursive: true, force: true });
  harness.snap = harness.snapDir = null;
}

/** also called after /cd: the tree the edits and restarts concern */
export function retargetHarness(root) {
  const { harness } = runtime;
  setDisplayRoot(root, realpath(root)[0]);
  harness.target = harness.source ? harness.dir : findSourceTree(root);
}
