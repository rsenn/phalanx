/**
 * image/history: what was asked of the image models, one JSON line each in
 * the cache, for every session.
 *
 * ```js
 * recordImage({ model: 'gemini-image', served: null, prompt: 'a dash', inputs: [], files: ['/p/dash.png'] });
 * formatHistory(readHistory(), 20);   // the last 20 and today's count
 * ```
 */
import { loadFile, open } from 'std';
import { cacheDir } from '../session/session-cache.js';

export const historyPath = () => `${cacheDir()}/images.jsonl`;

export function recordImage(entry) {
  const f = open(historyPath(), 'a');
  if(!f) return;
  f.puts(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  f.close();
}

export const readHistory = () =>
  (loadFile(historyPath()) ?? '')
    .split('\n')
    .flatMap(line => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch(e) {
        return [];
      }
    });

/* pictures made with `model` on the day of `now` (UTC) */
export const countToday = (entries, model, now = new Date()) =>
  entries.filter(e => e.model === model && e.at.startsWith(now.toISOString().slice(0, 10))).reduce((n, e) => n + e.files.length, 0);

const short = (text, max) => {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

export function formatHistory(entries, last = 20, now = new Date()) {
  if(!entries.length) return '(no pictures made yet)';

  const lines = entries.slice(-last).map(e => {
    const by = e.served && e.served !== e.model ? `${e.model} (${e.served})` : e.model;
    const from = e.inputs?.length ? `  from ${e.inputs.join(', ')}` : '';
    const made = e.error ? `failed after ${e.secs}s: ${short(e.error, 100)}` : e.files.join('  ');
    return `${e.at.slice(0, 16).replace('T', ' ')}  ${by}  ${short(e.prompt, 60)}${from}\n    ${made}`;
  });
  const today = [...new Set(entries.map(e => e.model))].flatMap(m => (countToday(entries, m, now) ? [`${m}: ${countToday(entries, m, now)}`] : []));

  return `${lines.join('\n')}\n${today.length ? `today: ${today.join(', ')}` : 'none today'}`;
}
