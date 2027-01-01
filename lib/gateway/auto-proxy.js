/**
 * /proxy keyless fix: the whole round for the limited keyless providers: their keys go through the proxy, the
 * proxy gets a new exit address (NEWNYM on its control port), the address is probed (does it really differ, from
 * the one before and from ours?), their cooldowns are cleared and one small request per provider shows whether
 * the model works again through the new address. A second round with another address follows for those that
 * still fail. The one question is asked first, it changes the gateway's keys.
 */

import { noteIpChange, loadAvailability, kindsText, untilText } from './availability.js';
import { PrintError } from '../tui/chat-repl.js';
import { externalIp } from './ip-check.js';
import { emit } from '../events.js';
import { Ratings, modelStrength } from './rating.js';
import { ipProxyTargets, ipProxyReleases, ipLimitedPlatforms, routedAll, anonProxy, ipCandidates, setKeyProxy, clearCooldowns, keylessLimited, exhaustedPlatforms as exhaustedByAddress } from './ip-fix.js';
import { ipGroups, ipChangePanel, ipChangeParts } from '../tui/ip-pane.js';
import { exitAfterNewnym, measure, newExit, proxied, proxySettings, torHost } from './proxy-probe.js';
import { note, waveNote, pctCell } from '../look.js';
import { dim, red } from '../ansi.js';
import { runCommand } from '../run-command.js';
import { fitTable } from '../session/usage-stats.js';
import { ERROR } from '../palette.js';
import { Exploration, isTransientProbe } from './exploration.js';
import { runtime } from '../session/runtime.js';
import { makeExploreClient } from '../clients/make-client.js';
import { proxyInfo, inKeyScope } from './state.js';
import { livePanel } from '../tui/session-ui.js';
import { refreshRouteQueue, explored, diagnoseModel, exploreEvent, exploreOrder, refreshExplored } from './explore-run.js';
import { userMessage } from '../data/message.js';

export async function fixKeyless(rows, socks) {
  const { gateway, repl, tui } = runtime;
  const step = text => console.log(waveNote(text));
  const probe = async proxy => (await externalIp({ proxy }))?.ip ?? null;

  const direct = await probe(null);
  let before = await probe(socks);
  if(!before) return void console.log(red(`error: no "what is my IP" host answers through ${socks}, the proxy does not carry traffic`));

  const k = await repl.choose(
    `Fix ${rows.length} limited keyless provider${rows.length > 1 ? "s" : ""} (${rows.map(r => r.platform).join(", ")}): proxy their keys through ${socks} (exit now ${before}), new exit address, check again?`,
    ["Yes", "No"],
  );
  if(k !== 0) return void console.log(note("nothing changed"));

  const set = await setKeyProxy(
    gateway,
    rows.filter(r => !r.routed).map(r => r.id),
    socks,
  );
  if(set.some(r => !r.ok))
    console.log(
      note(
        `proxy not set on key ${set
            .filter(r => !r.ok)
            .map(r => `${r.id} (${r.error})`)
            .join(", ")}`,
        "warn",
      ),
    );
  step(`${set.filter(r => r.ok).length} keys now go through ${socks}`);

  let left = rows;
  const result = new Map();

  for(let round = 1; round <= 2 && left.length; round++) {
    try {
      await newExit({ host: torHost(socks) });
    } catch(e) {
      return void PrintError(e);
    }

    /* a circuit takes a moment to build; Tor answers NEWNYM at most every 10 s */
    const after = await exitAfterNewnym(() => probe(socks), before);

    const changed = !!after && after !== before;
    if(changed) {
      noteIpChange();
      recheckAfterIpChange();
      emit("proxy", `exit address ${before} -> ${after}`, "good");
    }
    console.log(
      ipChangePanel({ before, after, direct, groups: left.map(r => ({ platform: r.platform, models: r.limitedIds.map(id => ({ id, kinds: r.kinds, until: r.until })) })) }, tui?.width ?? 100),
    );
    if(!changed) {
      if(round < 2) await new Promise(res => setTimeout(res, 10000));
      continue;
    }
    before = after;

    await clearCooldowns(
      gateway,
      left.map(r => r.id),
    );

    const still = [];
    for(const r of left) {
      const tier = n => modelStrength(n, runtime.availability?.byModel.get(n)?.intelligence).tier;
      const id = [...r.limitedIds].sort((a, b) => tier(a) - tier(b))[0];
      const c = makeExploreClient(id);
      const timer = setTimeout(() => c.abort(), 40000);
      let ok = false;
      let why = "";

      try {
        const reply = await c.chat([userMessage("Reply with the word OK.")], { max_tokens: 16 });
        ok = String(reply?.content ?? "").trim().length > 0;
        why = ok ? "" : "empty answer";
      } catch(e) {
        why = (e.detail ?? e.message ?? String(e)).split("\n")[0].slice(0, 100);
      } finally {
        clearTimeout(timer);
        c.destroy();
      }

      result.set(r.platform, { id, ok, why, ip: after, round });
      if(!ok) still.push(r);
    }
    left = still;
  }

  runtime.availability = await loadAvailability(gateway, { fresh: true }).catch(() => runtime.availability);
  tui?.drawStatus();
  const lines = [...result].map(
    ([platform, x]) =>
      `${x.ok ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${platform} ${dim(x.id)} ${x.ok ? `answers again through ${x.ip} (round ${x.round})` : `still fails through ${x.ip}: ${x.why}`}`,
  );
  console.log(
    [
      waveNote(`keyless fix: ${[...result.values()].filter(x => x.ok).length} of ${rows.length} providers work again`),
      ...lines,
      dim("/proxy keyless clear takes their keys off the proxy again"),
    ].join("\n"),
  );
}

/* a single failed round (a stalled gateway) is nothing to tell, the next one
 * usually succeeds
 */
let routingFails = 0;

export async function autoProxy(why = "") {
  const { availability, direct, gateway, ipLimitedAt, opts } = runtime;
  if(opts.noAutoProxy || runtime.autoProxyBusy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge) return;
  runtime.autoProxyBusy = true;

  try {
    const socks = /^socks/.test(proxyInfo.settings?.url ?? "") ? proxyInfo.settings.url : anonProxy();
    const keys = await gateway.api("/api/keys");
    /* a keyed provider goes direct unless it is limited per IP address (ARCHITECTURE, proxy policy): its keys come off the proxy again 30 minutes after the limit */
    for(const p of ipLimitedPlatforms(availability)) ipLimitedAt.set(p, Date.now());
    const releases = ipProxyReleases(keys, availability, socks, ipLimitedAt);
    if(releases.length) {
      const gone = await setKeyProxy(
        gateway,
        releases.map(k => k.id),
        "",
      );
      const ok = gone.filter(r => r.ok).length;
      if(ok) emit("proxy", `${ok} key${ok > 1 ? "s" : ""} of ${[...new Set(releases.map(k => k.platform))].slice(0, 4).join(", ")} go direct again: no IP limit lately`, "info");
      if(gone.some(r => !r.ok))
        emit(
          "proxy",
          `the proxy could not be taken off key ${gone
              .filter(r => !r.ok)
              .map(r => `${r.id} (${r.error})`)
              .join(", ")}`,
          "bad",
        );
      if(ok) await loadProxy(false);
    }

    const targets = ipProxyTargets(
      keys.map(k => (releases.some(r => r.id === k.id) ? { ...k, maskedProxyUrl: undefined } : k)),
      availability,
      socks,
      platform => proxied(proxyInfo.settings, platform) === true,
    ).filter(t => !direct.has(t.platform));
    if(!targets.length) return void (routingFails = 0);

    const m = /\/\/(?:[^@/]*@)?([^/:]+):(\d+)/.exec(socks);
    const up = m && (await runCommand(`timeout 2 bash -c 'exec 3<>/dev/tcp/${m[1]}/${m[2]}'`, { timeoutMs: 4000 }).catch(() => ({ status: 1 }))).status === 0;
    if(!up) {
      const sig = targets.map(t => t.id).join(",");
      if(runtime.autoProxyUnreachable !== sig)
        emit(
          "proxy",
          `${targets.length} key${targets.length > 1 ? "s" : ""} would profit from the socks proxy (${[...new Set(targets.map(t => t.platform))].slice(0, 4).join(", ")}) but nothing answers at ${m?.[1]}:${m?.[2]}`,
          "warn",
        );
      runtime.autoProxyUnreachable = sig;
      routingFails = 0;
      return;
    }
    runtime.autoProxyUnreachable = null;

    const done = await setKeyProxy(
      gateway,
      targets.map(t => t.id),
      socks,
    );
    const ok = done.filter(r => r.ok);
    const names = [...new Set(targets.filter(t => ok.some(r => r.id === t.id)).map(t => `${t.platform}${t.why === "multi-key" ? " (several keys)" : ""}`))];
    if(ok.length)
      emit(
        "proxy",
        `${ok.length} key${ok.length > 1 ? "s" : ""} now go through ${socks} to profit from an exit change: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}${why ? ` (${why})` : ""}`,
        "good",
      );
    if(done.some(r => !r.ok))
      emit(
        "proxy",
        `the proxy could not be set on key ${done
            .filter(r => !r.ok)
            .map(r => `${r.id} (${r.error})`)
            .join(", ")}`,
        "bad",
      );
    await loadProxy(false);
    routingFails = 0;
  } catch(e) {
    if(++routingFails === 2)
      emit(
        "proxy",
        `automatic proxy routing failed twice in a row: ${String(e.detail ?? e.message)
            .split("\n")[0]
            .slice(0, 100)}`,
        "bad",
      );
  } finally {
    runtime.autoProxyBusy = false;
  }
}

/**
 * /proxy keyless [apply|clear|fix]: the keyless providers (their quotas are counted per IP address) whose models are
 * limited right now could work again through another address. Without an argument they are listed; apply sends
 * their keys through the anonymizing SOCKS proxy (a key's own proxy in the gateway, after asking, optionally
 * clearing their cooldowns); clear takes them off it again. /proxy exit gets the proxy a new exit address.
 */
export async function keylessProxy(sub) {
  const { gateway, opts, repl, tui } = runtime;
  if(!gateway?.hasLimits) return void console.log(red("error: this needs a dashboard session: /gateway login"));
  if(sub && sub !== "apply" && sub !== "clear" && sub !== "fix") return void console.log("usage: /proxy keyless [apply|clear|fix]");

  const socks = /^socks/.test(proxyInfo.settings?.url ?? "") ? proxyInfo.settings.url : anonProxy();
  const keys = await gateway.api("/api/keys");
  runtime.availability = await loadAvailability(gateway, { fresh: true }).catch(() => runtime.availability);

  if(sub === "clear") {
    const mine = routedAll(keys, socks);
    opts.noAutoProxy = true; /* taking them off the proxy is a choice: the automatic routing does not put them back */
    if(!mine.length) return void console.log(note(`no key is routed through ${socks} (automatic proxy routing is off)`));
    const done = await setKeyProxy(
      gateway,
      mine.map(k => k.id),
      "",
    );
    emit("proxy", `${done.filter(r => r.ok).length} keys taken off ${socks}; automatic proxy routing is off (/proxy auto on)`, "warn");
    return void console.log(
      note(
        `${done.filter(r => r.ok).length} of ${mine.length} keys go direct again; automatic proxy routing is off (/proxy auto on turns it back on)${
            done.some(r => !r.ok)
              ? ` (failed: ${done
                  .filter(r => !r.ok)
                  .map(r => `${r.id}: ${r.error}`)
                  .join("; ")})`
              : ""
          }`,
      ),
    );
  }

  const rows = ipCandidates(keys, runtime.availability, socks);
  if(!rows.length) return void console.log(note("no keyless provider is limited right now, nothing to route through another address"));

  const width = tui?.active ? tui.width - 5 : 0;
  console.log(
    `${waveNote(`${rows.length} keyless provider${rows.length > 1 ? "s" : ""} limited per IP address (their quotas count per address), could work again through another`)}\n${fitTable(width, bar => [["provider", "key", "models limited", "limited by", "back", "proxy"], ...rows.map(r => [r.platform, r.id, `${pctCell(r.blocked / r.total, bar)} ${r.blocked}/${r.total}`, r.kinds.join(", "), r.until ? untilText(r.until, runtime.availability.at) : "-", r.routed ? `\x1b[32m✔ ${socks}\x1b[0m` : r.via ? `\x1b[33m${r.via}\x1b[0m` : "\x1b[2mdirect\x1b[0m"])], 0)}`,
  );

  const todo = rows.filter(r => !r.routed);
  if(!sub)
    return void console.log(
      dim(
        todo.length
          ? `/proxy keyless apply sends ${todo.length} of them through ${socks}; /proxy exit gets the proxy a new exit address`
          : `all of them already go through ${socks}; /proxy exit gets the proxy a new exit address`,
      ),
    );
  if(!todo.length && sub !== "fix") return void console.log(note("all of them already go through the proxy"));

  /* is something listening there at all? */
  const m = /\/\/(?:[^@/]*@)?([^/:]+):(\d+)/.exec(socks);
  const up = m && (await runCommand(`timeout 2 bash -c 'exec 3<>/dev/tcp/${m[1]}/${m[2]}'`, { timeoutMs: 4000 }).catch(() => ({ status: 1 }))).status === 0;
  if(!up) return void console.log(red(`error: nothing answers at ${m?.[1]}:${m?.[2]}, start the anonymizing proxy first`));

  if(sub === "fix") return void (await fixKeyless(rows, socks));

  const k = await repl.choose(`Send ${todo.length} keyless key${todo.length > 1 ? "s" : ""} (${todo.map(r => r.platform).join(", ")}) through ${socks} in the gateway?`, [
    "Yes, and clear their cooldowns",
    "Yes, only the proxy",
    "No",
  ]);
  if(k === 2 || k === undefined || k < 0) return void console.log(note("nothing changed"));

  const set = await setKeyProxy(
    gateway,
    todo.map(r => r.id),
    socks,
  );
  const cleared =
    k === 0
      ? await clearCooldowns(
          gateway,
          set.filter(r => r.ok).map(r => r.id),
        )
      : [];
  const bad = [...set, ...cleared].filter(r => !r.ok);
  await loadProxy(true).catch(() => {});
  runtime.availability = await loadAvailability(gateway, { fresh: true }).catch(() => runtime.availability);
  tui?.drawStatus();
  console.log(
    note(
      `${set.filter(r => r.ok).length} of ${todo.length} keys now go through ${socks}${k === 0 ? ", their cooldowns are cleared" : ""}${bad.length ? ` (failed: ${bad.map(r => `${r.id}: ${r.error}`).join("; ")})` : ""}; /proxy keyless clear undoes it`,
    ),
  );
}

export async function autoExit() {
  const { AUTO_EXIT_GAP_MS, autoExitBackoff, availability, bypassManaged, directBlocked, gateway, opts, tui } = runtime;
  if(opts.noAutoProxy || runtime.autoExitBusy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge || Date.now() - runtime.autoExitAt < AUTO_EXIT_GAP_MS || !autoExitBackoff.ready(Date.now())) return;
  if(![...(availability?.byModel ?? [])].some(([, e]) => e.blocked)) return;
  runtime.autoExitBusy = true;
  let stage = "starting";

  try {
    const socks = /^socks/.test(proxyInfo.settings?.url ?? "") ? proxyInfo.settings.url : anonProxy();
    stage = "reading the keys from the gateway";
    let keys = await gateway.api("/api/keys");
    await directCheck();
    let ex = keylessLimited(keys, availability, socks);
    if(!ex) return;

    /* speed before privacy: the own address first, then a new exit */
    const now0 = Date.now();
    const tryNow = ex.platforms.filter(p => !direct.has(p) && (directBlocked.get(p) ?? 0) < now0);
    if(tryNow.length) {
      stage = "trying the provider without the proxy";
      const ids = ex.keys.filter(k => tryNow.includes(k.platform)).map(k => k.id);
      for(const p of tryNow) (direct.set(p, { since: now0, said: false }), bypassManaged.add(p));
      await setBypass();
      await setKeyProxy(gateway, ids, "");
      await clearCooldowns(gateway, ids);
      const ownIp = (await externalIp({ proxy: null }).catch(() => null))?.ip ?? "?";
      emit("proxy", `${tryNow.join(", ")} limited per IP address on the exit: trying without the proxy first (own address ${ownIp})`, "warn");
      recheckAfterIpChange();
      return;
    }

    /* a trial is still running: nothing else to do for those; the rest goes to a new exit */
    const rest = ex.platforms.filter(p => !direct.has(p));
    if(!rest.length) return;
    ex = { platforms: rest, keys: ex.keys.filter(k => rest.includes(k.platform)) };

    if(ex.keys.some(k => !k.routed)) {
      await autoProxy("a keyless provider is limited per IP address");
      keys = await gateway.api("/api/keys");
      ex = keylessLimited(keys, availability, socks);
      if(!ex || ex.keys.some(k => !k.routed)) return;
    }

    runtime.autoExitAt = Date.now();
    autoExitBackoff.ok();
    const probe = async proxy => (await externalIp({ proxy }).catch(() => null))?.ip ?? null;
    const before = await probe(socks);
    if(!before) return void emit("proxy", `a keyless provider is limited per IP address, but no "what is my IP" host answers through ${socks}: the exit address is not changed`, "bad");

    const groups = ipGroups(availability, keys);
    emit("proxy", `keyless provider${ex.platforms.length > 1 ? "s" : ""} ${ex.platforms.join(", ")} limited per IP address: the exit address of ${socks} changes`, "warn");
    const pane = tui?.active ? livePanel("⚠ keyless provider limited per IP address", dim(`${ex.platforms.join(", ")}: asking for a new exit address …`), { type: "warn" }) : null;

    stage = "asking Tor for a new exit (control port)";
    try {
      await newExit({ host: torHost(socks) });
    } catch(e) {
      emit("proxy", `the exit address could not be changed: ${String(e.message).split("\n")[0]}`, "bad");
      return void pane?.update("⚠ exit address not changed", `\x1b[31m${String(e.message).split("\n")[0]}\x1b[0m`, { border: ERROR });
    }

    /* a circuit takes a moment to build; Tor answers NEWNYM at most every 10 s */
    stage = "checking the new address";
    const after = await exitAfterNewnym(() => probe(socks), before);

    const direct = await probe(null);
    if(pane) pane.update(...ipChangeParts({ before, after, direct, groups }));
    else console.log(ipChangePanel({ before, after, direct, groups }, 100));

    if(after && after !== before) {
      noteIpChange();
      runtime.lastExit = { ip: after, at: Date.now() };
      emit("proxy", `new exit address ${after} (was ${before})`, "good");
      await clearCooldowns(
        gateway,
        ex.keys.map(k => k.id),
      );
      recheckAfterIpChange();
    } else emit("proxy", `the exit address stayed ${before}: Tor keeps the circuit`, "warn");
  } catch(e) {
    const why = `${stage}: ${String(e.detail ?? e.message).split("\n")[0].slice(0, 100)}`;
    const r = autoExitBackoff.fail(Date.now(), why);
    if(r.report) emit("proxy", `automatic exit change failed while ${why} (next try in ${Math.round(r.delay / 60e3)} min)`, "bad");
  } finally {
    runtime.autoExitBusy = false;
  }
}

/* a trial that ended: the provider answers direct (said once), or is limited direct too (back to the proxy, retried in 30 min) */
export async function directCheck() {
  const { DIRECT_MIN_MS, DIRECT_RETRY_MS, availability, direct, directBlocked } = runtime;
  if(!direct.size) return;
  const limited =
    keylessLimited(
      [...direct.keys()].map(platform => ({ platform, keyless: true, enabled: true })),
      availability,
    )?.platforms ?? [];
  const own = async () => (await externalIp({ proxy: null }).catch(() => null))?.ip ?? "?";
  let changed = false;

  for(const [p, d] of [...direct]) {
    if(Date.now() - d.since < DIRECT_MIN_MS) continue;

    if(limited.includes(p)) {
      direct.delete(p);
      directBlocked.set(p, Date.now() + DIRECT_RETRY_MS);
      changed = true;
      emit("proxy", `${p} is limited on the own address too (${await own()}): back to the proxy, direct again in 30 minutes`, "warn");
    } else if(!d.said) {
      d.said = true;
      emit("proxy", `${p} answers without the proxy (own address ${await own()})`, "good");
    }
  }
  if(changed) {
    await setBypass().catch(e => emit("proxy", `the proxy bypass could not be set: ${String(e.message).split("\n")[0].slice(0, 90)}`, "bad"));
    runtime.autoExitAt = 0;
  }
}

export function watchPace() {
  const { AVAILABILITY_REFRESH_MS, autoProxyBusy, exhaustSeen, exploration, gateway, ipSeen, paceSeen, repl, tui } = runtime;
  setTimeout(async () => {
    try {
      /* a provider that just turned out to be limited per IP address: its keys go through the proxy at once; otherwise every 5 minutes */
      const ipNow = [...ipLimitedPlatforms(runtime.availability)].filter(p => !ipSeen.has(p));

      /* a provider that is exhausted (all its models limited per address): its keys go through the proxy now if they do not yet, not at the next 5 minute round */
      const exhausted = exhaustedByAddress(runtime.availability);
      for(const p of [...exhaustSeen]) if(!exhausted.has(p)) exhaustSeen.delete(p);
      const exhNow = autoProxyBusy ? [] : [...exhausted].filter(p => !exhaustSeen.has(p));

      runtime.paceTicks++;
      if(ipNow.length || exhNow.length) {
        for(const p of ipNow) ipSeen.add(p);
        for(const p of exhNow) exhaustSeen.add(p);
        autoProxy([ipNow.length ? `${ipNow.join(", ")} limited per IP address` : "", exhNow.length ? `${exhNow.join(", ")} exhausted` : ""].filter(Boolean).join("; "));
      } else if(runtime.paceTicks % 30 === 0) autoProxy();
      if(runtime.paceTicks % 10 === 1) mitigateDeadKeys().catch(() => {});
      refreshRouteQueue();
      autoExit();

      const now = Date.now();
      const due = [...(runtime.availability?.byModel ?? [])].filter(([id, e]) => e.blocked && e.until != null && e.until <= now && !paceSeen.has(`${id}|${e.until}`));

      if(due.length) {
        for(const [id, e] of due) paceSeen.add(`${id}|${e.until}`);
        emit(
          "gateway",
          `the pace time of ${due.length} model${due.length > 1 ? "s" : ""} has run out: ${due
              .slice(0, 3)
              .map(([id, e]) => `${id} (was ${kindsText(e)})`)
              .join(", ")}${due.length > 3 ? ` and ${due.length - 3} more` : ""} - checking the gateway`,
          "info",
        );
        runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);

        const still = due.filter(([id]) => runtime.availability?.byModel.get(id)?.blocked);
        if(still.length)
          emit(
            "gateway",
            `${still.length} of them still limited: ${still
                .slice(0, 3)
                .map(([id]) => `${id} (${kindsText(runtime.availability.byModel.get(id))}, back ${untilText(runtime.availability.byModel.get(id).until)})`)
                .join(", ")}`,
            "warn",
          );
        tui?.drawStatus();
      } else if(gateway?.hasLimits && !repl?.busy && !exploration?.pending.size && (!runtime.availability || now - runtime.availability.at >= AVAILABILITY_REFRESH_MS)) {
        /* nothing was due: the timed refresh, so skips are released and the routing-health numbers move (ARCHITECTURE "The timed refresh") */
        runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
        tui?.drawStatus();
      }
    } finally {
      watchPace();
    }
  }, 10000);
}

/**
 * a preventable block: keys whose own proxy is a loopback address (the gateway in a container cannot reach the host
 * that way, ECONNREFUSED 127.0.0.1) are set to the gateway's own proxy URL, when that one is not loopback; said as a key event
 */
export async function mitigateDeadKeys() {
  const { gateway, opts } = runtime;
  const url = proxyInfo.settings?.url ?? "";
  const loop = /^[a-z0-9+.-]+:\/\/(?:[^@/]*@)?(127\.|localhost|\[?::1)/i;
  if(opts.noAutoProxy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge || !/^socks/.test(url) || loop.test(url)) return;

  const dead = (await gateway.api("/api/keys")).filter(k => k.enabled !== false && /ECONNREFUSED (127\.|::1|localhost)/.test(k.lastHealthError ?? "") && loop.test(k.maskedProxyUrl ?? ""));
  if(!dead.length) return;

  const done = await setKeyProxy(
    gateway,
    dead.map(k => k.id),
    url,
  );
  const ok = done.filter(r => r.ok).map(r => r.id);
  if(ok.length) {
    await clearCooldowns(gateway, ok);
    emit(
      "key",
      `${ok.length} key${ok.length > 1 ? "s" : ""} of ${[...new Set(dead.filter(k => ok.includes(k.id)).map(k => k.platform))].join(", ")} had a loopback proxy the gateway cannot reach: set to ${url}`,
      "good",
    );
    await loadProxy(false);
  }
  if(done.some(r => !r.ok))
    emit(
      "key",
      `the proxy of key ${done
          .filter(r => !r.ok)
          .map(r => `${r.id} (${r.error})`)
          .join(", ")} could not be fixed`,
      "bad",
    );
}

/**
 * after the exit address changed: the models of the keyless providers (their quotas and blocks are counted per IP
 * address) that are usable now but not verified yet - never probed, or failed under the old address - are explored
 * in the background; the ones that passed before are not asked again
 */
export async function exploreKeylessAgain() {
  const { deepFor, gateway, lastExit, tui } = runtime;
  if(!gateway?.enabled || !gateway.hasLimits || gateway.isBridge) return;

  const [keys, av] = await Promise.all([gateway.api("/api/keys").catch(() => []), loadAvailability(gateway).catch(() => null)]);
  if(!av) return;
  runtime.availability = av;

  const keyless = new Set(keys.filter(k => k.keyless && k.enabled).map(k => k.platform));
  if(!keyless.size) return;

  runtime.exploration ??= new Exploration(gateway.origin);
  runtime.ratings ??= new Ratings(gateway.origin);
  await refreshExplored(av);

  const ids = [...av.byModel]
    .filter(
      ([id, e]) =>
        !e.blocked &&
        !e.permanent &&
        e.until == null &&
        e.status !== "needsKey" &&
        id !== "auto" &&
        id !== "fusion" &&
        !id.startsWith("auto:") &&
        e.platforms?.some(p => keyless.has(p)) &&
        inKeyScope(id) &&
        !runtime.exploration.verified(id),
    )
    .map(([id]) => id);
  if(!ids.length) return void emit("explore", "after the address change every usable keyless model is verified already");

  const tools = {};
  for(const m of gateway.modelsCached() ?? []) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;

  const okAgain = [];
  const queued = runtime.exploration.run(ids, makeExploreClient, {
    ...exploreOrder(),
    tools,
    deep: deepFor(ids),
    force: true /* a failure from before the change is not fresh news */,
    diagnose: diagnoseModel,
    onEvent: exploreEvent,
    onResult: (id, r) => {
      runtime.ratings?.recordProbe(id, { ok: r.ok, toolOk: r.toolOk, systemOk: r.systemOk, latencyMs: r.latencyMs ?? r.ms, deep: r.deep, transient: isTransientProbe(r) });
      explored(id, r, true);
      if(r.ok) okAgain.push(id);
    },
    onDone: ({ explored: n, usable }) => {
      runtime.exploreLanes = [];
      tui?.drawStatus();
      /* kind 'proxy' so that both UIs show it: which models answer under the new address */
      const names = okAgain.length > 4 ? `${okAgain.slice(0, 4).join(", ")} and ${okAgain.length - 4} more` : okAgain.join(", ");
      emit("proxy", `after the address change ${usable} of ${n} keyless models answer${lastExit ? ` (exit ${lastExit.ip})` : ""}${names ? `: ${names}` : ""}`, usable ? "good" : "warn");
    },
  });

  if(queued) emit("explore", `${queued} keyless model${queued > 1 ? "s are" : " is"} explored in the background (new exit address)`);
}

export function recheckAfterIpChange() {
  const { gateway, tui } = runtime;
  if(!gateway?.enabled || !gateway.hasLimits) return;
  for(const ms of [6000, 30000])
    setTimeout(() => {
      loadAvailability(gateway, { fresh: true })
        .then(av => ((runtime.availability = av), tui?.drawStatus()))
        .catch(() => {});
    }, ms);

  /* the keyless providers' models are explored again: what failed under the old address may answer under the new one */
  clearTimeout(runtime.ipExploreTimer);
  runtime.ipExploreTimer = setTimeout(
    () =>
      exploreKeylessAgain().catch(e =>
        emit(
          "explore",
          `exploration after the address change failed: ${String(e.detail ?? e.message)
              .split("\n")[0]
              .slice(0, 100)}`,
          "bad",
        ),
      ),
    8000,
  );
}

/* the gateway's global proxy skips these platforms (PUT /api/settings/proxy bypassPlatforms), the others as set */
export async function setBypass() {
  const { bypassManaged, direct, gateway } = runtime;
  const cur = await gateway.api("/api/settings/proxy");
  const list = [...(cur?.bypassPlatforms ?? []).filter(p => !bypassManaged.has(p)), ...direct.keys()];
  await gateway.api("/api/settings/proxy", { method: "PUT", body: { bypassPlatforms: list } });
  await loadProxy(false);
}

export const loadProxy = async probe => {
  const { gateway, tui } = runtime;
  try {
    proxyInfo.settings = await proxySettings(gateway);
  } catch(e) {
    proxyInfo.settings = null;
    return;
  }

  if(probe && proxyInfo.settings.active && proxyInfo.settings.url && !proxyInfo.measuring) {
    proxyInfo.measuring = true;
    measure(proxyInfo.settings.url, { runs: 1 })
      .then(m => (proxyInfo.probe = m))
      .catch(() => {})
      .finally(() => ((proxyInfo.measuring = false), tui?.drawStatus()));
  }
};
