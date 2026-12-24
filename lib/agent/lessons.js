/* lessons: what the reviewer learned about a worker model, kept for the planner's next prompts.
 *
 * ```js
 * const lessons = lessonStore('qwen3:4b');
 * lessons.add('name the export to change');
 * lessons.list();                              // ['name the export to change']
 * ```
 */
import { loadFile } from 'std';
import { writeConfigFile } from '../config.js';
import { cacheDir } from '../session/session-cache.js';

const KEEP = 10;

export const lessonsPath = () => `${cacheDir()}/lessons.json`;

const load = () => {
  try {
    return JSON.parse(loadFile(lessonsPath()) ?? '{}');
  } catch(e) {
    return {};
  }
};

export const lessonStore = model => ({
  list: () => load()[model] ?? [],
  /* the newest KEEP, a repeated one moves to the end */
  add(text) {
    const line = String(text ?? '').trim().slice(0, 200);
    if(!line) return;

    const all = load();
    all[model] = [...(all[model] ?? []).filter(l => l !== line), line].slice(-KEEP);
    writeConfigFile(lessonsPath(), JSON.stringify(all, null, 2) + '\n');
  },
});
