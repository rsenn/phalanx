/**
 * model-status.js: gather per-model health data from availability and routing state.
 */

import { loadAvailability, backShort, tightestLimit, quotaMark } from './availability.js';
import { formatTable, fmtNum } from '../session/usage-stats.js';
import { probeCells } from './exploration.js';
import { quotaCell as quotaMeter } from '../look.js';
import { ratingCell } from './rating.js';
import { timed } from '../lag.js';
import { loadModalities } from './modalities.js';
import { capsList } from './capabilities.js';
import { modelInfo } from './key-models.js';
import { runtime } from '../session/runtime.js';

/** the capability tags in cyan, dim dash when none */
const capCell = tags => (tags.length ? `\x1b[36m${tags.join(' ')}\x1b[0m` : '\x1b[2m-\x1b[0m');

/**
 * @param {object} av  loadAvailability() result
 * @param {object} [exploration]
 * @param {(id: string) => {ctx?: number, used?: number, budget?: number}|undefined} [info]  context window and monthly token budget of a model id
 * @param {(id: string) => number|null} [rate]  rating 0..100 (lib/gateway/rating.js)
 */
export const modelStatusTable = (...args) => timed('modelStatusTable', () => modelStatusTableNow(...args));
function modelStatusTableNow(av, exploration = null, info = () => undefined, rate = () => null) {
  const now = av?.at ?? Date.now();
  const rows = [];
  const caps = loadModalities();

  for (const [modelId, entry] of av.byModel) {
    // Hide OFFLINE models (permanent, or outside key scope). READY models are shown.
    if (entry.permanent || (entry.kinds?.length === 1 && entry.kinds[0] === 'scope')) continue;

    let statusLabel = 'READY';
    let statusColor = '\x1b[32m'; // green
    let quotaCell = '-';

    if (entry.blocked) {
      if (entry.kinds?.includes('credit') || entry.kinds?.includes('cap')) {
        statusLabel = 'NO_QUOTA';
        statusColor = '\x1b[31m'; // red
      } else if (entry.permanent) {
        statusLabel = 'OFFLINE';
        statusColor = '\x1b[2m'; // dim
      } else {
        statusLabel = 'LIMITED';
        statusColor = '\x1b[33m'; // yellow
      }
      const detail = entry.blocks?.[0]?.detail ?? 'limited';
      /* use backShort for the Quota / Reset cell: "67m · 08:59", colored and formatted */
      const backText = entry.until != null ? backShort(entry.until, now, entry.approx) : '-';
      /* for long details, show just the back time; for short details with until, show "detail · backTime" */
      /* the status column already says why; the cell is the time back, or the reason cut to 15 */
      quotaCell = statusColor + (backText !== '-' ? backText : detail.slice(0, 15)) + '\x1b[0m';
    } else if (entry.until != null) {
      statusLabel = 'COOLDOWN';
      statusColor = '\x1b[33m';
      const backText = backShort(entry.until, now, entry.approx);
      quotaCell = statusColor + backText + '\x1b[0m';
    } else if (entry.status === 'needsKey') {
      /* the model is listed but its platform has no API key configured */
      statusLabel = 'NO_KEY';
      statusColor = '\x1b[35m'; // magenta
      quotaCell = statusColor + 'add a key' + '\x1b[0m';
    }    else {
      /* READY: how full the tightest limit is, "(45% rpd)" */
      const q = tightestLimit(av, entry);
      if(q) quotaCell = quotaMark(q) + (q.next ? ` \x1b[2m${q.next.pct}% ${q.next.what}\x1b[0m` : '');
    }

    /* the first two providers and how many more: 'blaze, google +2' */
    const plats = entry.platforms ?? [];
    const providers = plats.length ? plats.slice(0, 2).join(', ') + (plats.length > 2 ? ` +${plats.length - 2}` : '') : '-';
    const i = info(modelId);
    rows.push([
      modelId,
      ratingCell(rate(modelId)),
      statusColor + statusLabel + '\x1b[0m',
      i?.ctx ? fmtNum(i.ctx) : '-',
      i?.budget > 0 ? quotaMeter(i.used ?? 0, i.budget, 0) : '-',
      quotaCell,
      capCell(capsList(modelId, caps)),
      providers,
      ...(exploration ? (statusLabel === 'READY' ? probeCells(exploration, modelId) : ['', '']) : []),
      entry.intelligence ?? -1,
    ]);
  }

  /* READY models on top, the strongest first (the gateway's intelligence score), then what is waiting, then what is not usable */
  const rank = { READY: 0, COOLDOWN: 1, LIMITED: 2, NO_QUOTA: 3, NO_KEY: 4, OFFLINE: 5 };
  const stat = r => rank[r[2].replace(/\x1b\[[0-9;]*m/g, '')] ?? 4;
  /* worked out once per row: the comparator runs n log n times, and stat() strips colours with a regex */
  const stats = new Map(rows.map(r => [r, stat(r)]));
  const rates = new Map(rows.map(r => [r, rate(r[0]) ?? -1]));
  rows.sort((a, b) => stats.get(a) - stats.get(b) || rates.get(b) - rates.get(a) || b[b.length - 1] - a[a.length - 1] || a[0].localeCompare(b[0]));
  for(const r of rows) r.pop();

  const header = ['Model', 'Rate', 'Status', 'Ctx', 'Tokens/month', 'Quota / Reset', 'Capabilities', 'Providers', ...(exploration ? ['Probe', 'Says'] : [])];
  return { rows, header };
}

/** the providers behind a model id: the gateway's platforms (a unified id may have several), else the owner it names */
export function providerText(m, avail) {
  const p = avail?.byModel.get(m.name)?.platforms ?? [];
  if(p.length) return p.length > 2 ? `${p.slice(0, 2).join(",")}+${p.length - 2}` : p.join(",");
  return m.ownedBy && m.ownedBy !== "freellmapi" ? m.ownedBy : m.provider || "-";
}

/* what is left of the monthly token budget, in percent; null when the gateway knows no cap */
export const leftPct = m => {
  const i = modelInfo(m.name, runtime.gatewayRef);
  return i?.budget > 0 ? Math.max(0, Math.round(100 * (1 - (i.used ?? 0) / i.budget))) : null;
};
