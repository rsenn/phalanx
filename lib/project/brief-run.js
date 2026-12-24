/* brief-run: one brief of a root by the mode of its spec. A container root gets
 * the list of its repos; the default mode explores and falls back to recon.
 *
 * ```js
 * const r = await runBrief(root, parseBrief('recon'), { size: 6000, model });
 * // { brief, files, how: 'recon' } or null
 * ```
 *
 *   object  o  what exploreProject, reconProject and buildBrief take;
 *              `cancelled()` stops the fallback
 */
import { buildBrief } from './project-brief.js';
import { exploreProject } from './explore.js';
import { reconProject } from './brief-recon.js';
import { containerBrief, isContainerRoot } from './brief-container.js';
import { isStateFile } from './brief-spec.js';

export async function runBrief(root, spec, o) {
  const { size, cancelled = () => false, onProgress = () => {} } = o;

  if(isContainerRoot(root)) {
    onProgress('brief: a directory of repositories, listing them (no model)');
    return { brief: await containerBrief(root, size), files: 0, how: 'container' };
  }

  if(spec.mode === 'condense') {
    const r = await buildBrief(root, { ...o, refresh: spec.refresh, exclude: spec.noState ? isStateFile : null });
    return r && { ...r, how: 'condense' };
  }

  if(spec.mode !== 'recon') {
    let failed = null;
    const x = await exploreProject(root, {
      ...o,
      spec,
      preload: spec.preload,
      onError: e => {
        failed = e;
        o.onError?.(e);
      },
    });
    if(x) return { ...x, files: x.reads, how: 'explore' };
    /* recon uses the same server: after a dead connection it would only wait again */
    if(spec.mode === 'explore' || cancelled() || failed?.timedOut || /connection|ECONNREFUSED/i.test(failed?.message ?? '')) return null;
    onProgress('brief: explore failed, trying recon');
  }

  const r = await reconProject(root, { ...o, spec });
  return r && { ...r, how: 'recon' };
}
