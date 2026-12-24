/** Shows the model list with strength coloring and skip status. */

import { leftPct } from '../gateway/model-status.js';
import { loadAvailability, kindsText, backText, untilText } from '../gateway/availability.js';
import { IP_KINDS } from '../gateway/ip-fix.js';
import { loadModalities, capabilitiesOf, parseListFilter } from '../gateway/modalities.js';
import { compactTable } from '../session/usage-stats.js';
import { probeBrief } from '../gateway/exploration.js';
import { rateOf } from '../gateway/rating.js';
import { listWidth } from '../tui/tui.js';
import { fgHex } from '../tui/rawcolor.js';
import { note, waveNote } from '../look.js';
import { dim, red } from '../ansi.js';
import { CYAN, ERROR, OK, SPENT, WARN } from '../palette.js';
import { runtime } from '../session/runtime.js';
import { cleanupSkips, getFilteredModels, skippedModels, strengthColor } from '../gateway/state.js';

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export async function showModelList(remote, known, provider, showAll = false, filter = "") {
  const { exploration, gatewayRef } = runtime;
  if(gatewayRef?.hasLimits) runtime.availability = await loadAvailability(gatewayRef).catch(() => runtime.availability);
  const released = cleanupSkips();
  if(released.length) console.log(dim(`the gateway says ${released.length} skipped model(s) are usable again, skip ended: ${released.join(", ")}`));
  let all = getFilteredModels(known, remote);
  const wanted = parseListFilter(filter);
  if(wanted.error) return void console.log(red(`error: ${wanted.error}`));
  filter = wanted.name;
  if(wanted.tags.length) {
    const cache = loadModalities();
    all = all.filter(m => wanted.tags.every(t => capabilitiesOf(cache, m.name).includes(t)));
  }
  /* F12: a FILTER (substring or glob on the model name) narrows the list; the header count reflects the match set */
  if(filter) {
    const re = filter.includes("*")
      ? new RegExp(`^${filter.split("*").map(escapeRegExp).join(".*")}$`)
      : new RegExp(escapeRegExp(filter));
    all = all.filter(m => re.test(m.name));
  }
  const models = all.filter(m => m.available && !m.limited?.blocked);
  const hidden = all.filter(m => !m.available && !m.limited?.blocked);
  const limited = all.filter(m => m.limited?.blocked).sort((a, b) => (a.limited.until ?? Infinity) - (b.limited.until ?? Infinity) || a.name.localeCompare(b.name));

  if(!models.length) {
    return console.log(note("no models available", "warn"));
  }

  console.log(
    `Models for ${provider} (${models.length} available${limited.length ? `, ${limited.length} limited` : ""}${hidden.length ? `, ${hidden.length} ${showAll ? "without key or disabled" : "hidden: /model list all"}` : ""}):`,
  );

  /* one line per model: a column is as wide as its longest cell (up to its cap), the name takes what is left,
     so a window of 80 columns or more never wraps */
  const width = listWidth();
  const hasCaps = models.some(m => m.inputTokens || m.outputTokens) && width >= 100;
  const mark = m => (m.skipped ? `⏸ ${Math.ceil((m.skipUntil - Date.now()) / 60000)}m` : m.available ? "✓" : "✗");
  const caps = m => [m.inputTokens && `${m.inputTokens} in`, m.outputTokens && `${m.outputTokens} out`].filter(Boolean).join(" ");

  /* the name column is as wide as 90% of the names need (at least 18, at most 34): a few very long ids are cut, not the whole column widened */
  const lens = models.map(m => m.name.length).sort((a, b) => a - b);
  const nameWidth = Math.max(18, Math.min(34, lens[Math.floor(lens.length * 0.9)] ?? 18));

  const capCache = loadModalities();
  const capsOf = m => capabilitiesOf(capCache, m.name).join(" ");
  const anyCaps = models.some(m => capsOf(m));
  const anyQuota = models.some(m => leftPct(m) !== null);
  /* green plenty, yellow less, orange little, red (nearly) depleted */
  const leftColor = p => (p > 60 ? OK : p > 30 ? WARN : p > 10 ? SPENT : ERROR);

  /* narrow windows lose columns, strength first, then the provider; the name and the mark stay */
  const spec = [
    ["#", m => 0, 4, true],
    ["name", m => m.name, nameWidth, true],
    ["provider", m => m.provider, 28, width >= 56],
    ["rate", m => (rateOf(m.name) != null ? String(rateOf(m.name)) : "-"), 5, width >= 64 && !!gatewayRef?.enabled],
    ["strength", m => m.strengthLabel, 8, width >= 72],
    /* two trailing blanks in the header make the column two cells wider than its title: room before the next one */
    ["quota  ", m => (leftPct(m) !== null ? `${leftPct(m)}%` : "-"), 7, anyQuota && width >= 78],
    ["capabilities  ", capsOf, 29, anyCaps && width >= 96],
    ["probe", m => probeBrief(exploration, m.name), 30, !!exploration?.any && width >= 84],
    ["limits", caps, 16, hasCaps],
    ["", mark, 8, true],
  ].filter(c => c[3]);

  const idx = spec.findIndex(c => c[0] === "name");
  const lines = compactTable(
    [spec.map(c => c[0]), ...models.map((m, i) => spec.map(c => (c[0] === "#" ? String(i + 1) : c[1](m))))],
    width,
    idx,
    spec.map(c => c[2]),
    (r, c, text) =>
      r === 0
        ? `\x1b[1m${text}\x1b[0m`
        : c === idx
          ? fgHex(strengthColor(models[r - 1].strength), text)
          : spec[c][0] === "#" || spec[c][0] === "provider"
            ? dim(text)
            : spec[c][0] === "quota  "
              ? leftPct(models[r - 1]) === null
                ? dim(text)
                : fgHex(leftColor(leftPct(models[r - 1])), text)
              : spec[c][0] === "capabilities  "
                ? fgHex(CYAN, text)
                : text,
  );
  for(const l of lines) console.log(l);

  if(limited.length) {
    const now = runtime.availability.at;
    console.log(`\n${waveNote(`${limited.length} limited right now, not selectable until they recover`)}`);
    const wide = width >= 70;
    const rows = limited.map(m => [m.name, ...(wide ? [m.provider] : []), kindsText(m.limited) + (IP_KINDS.has(m.limited?.kind) ? ` (ip:${m.provider})` : ""), backText(m.limited, now)]);
    for(const l of compactTable([["name", ...(wide ? ["provider"] : []), "limit", "back"], ...rows], width, 0, [0, ...(wide ? [14] : []), 13, 18], (r, c, text) =>
      r === 0 ? `\x1b[1m${text}\x1b[0m` : c === 0 ? dim(text) : text,
    ))
      console.log(l);
  }

  /* skipped here: getFilteredModels leaves them out of the list above, so they would just vanish */
  const mine = [...skippedModels].filter(([, k]) => k.until > Date.now());
  if(mine.length) {
    console.log(`\n${waveNote(`${mine.length} skipped in this session, not selectable until the skip ends (/model unskip <name>)`)}`);
    for(const l of compactTable(
      [
        ["name", "why", "back"],
        ...mine
          .sort((a, b) => a[1].until - b[1].until)
          .slice(0, 12)
          .map(([n, k]) => [n, k.reason, untilText(k.until)]),
      ],
      width,
      0,
      [0, 24, 18],
      (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : dim(text)),
    ))
      console.log(l);
  }

  if(showAll && hidden.length) {
    console.log(`\n${waveNote(`${hidden.length} without a key or disabled in the gateway, not selectable`)}`);
    const wide = width >= 56;
    for(const l of compactTable([["name", ...(wide ? ["provider"] : [])], ...hidden.map(m => [m.name, ...(wide ? [m.provider] : [])])], width, 0, [0, 14], (r, c, text) =>
      r === 0 ? `\x1b[1m${text}\x1b[0m` : dim(text),
    ))
      console.log(l);
  }

  console.log("\nUsage: /model <number|name|pattern|skip|unskip>  (list all: also the unavailable ones)");
}
