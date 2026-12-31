import { panelLine } from './complete-popup.js';
import { signed } from '../selector.js';
import { selectionCandidates } from '../session/context-selector.js';
import { imageRows } from '../commands/model-image.js';
import { loadKeyData } from '../gateway/key-models.js';
import { rememberedAgents } from '../planner/remember.js';
import { BRIDGES, SAMPLES, completeOption } from '../planner/agent-options.js';
import { REVIEW_OPTIONS } from '../planner/review-options.js';
import { MODES } from '../agent/modes.js';
import { LIMITS } from '../agent/limits.js';
import { SETTINGS, CHOICES } from '../config.js';
import { listSkills } from '../agent/skills.js';
import { KINDS } from '../agent/delegates.js';
import { localOllamaModels } from '../session/local-ollama-models.js';
import { runtime } from '../session/runtime.js';
import { commandNames, subcommandsOf } from '../commands/help-detail.js';
import { THINK_VALUES } from '../cli/parse-args.js';
import { CAPS } from '../gateway/capabilities.js';
import { ROUTE_AXES } from '../gateway/state.js';
import { bgAgents, bgShells } from '../agent/state.js';
import { completionModels } from '../gateway/model-pick.js';
import { agentColor } from '../agent-colors.js';
import { fgSgr } from '../ansi.js';
import { fmtBytes, num, panels, size } from '../session/state.js';
import { keySectionTitles } from './keys-help.js';
import { recent } from '../events.js';
import { SECTIONS } from '../project/brief-spec.js';
import { SECTIONS as REPORT_SECTIONS } from '../agent/report-request.js';

const SIZES = ['4000', '6000', '12000', '24000'];

/* `name=` while its name is typed, then `name=value`; each option once */
function options(table, args, word) {
  const at = word.indexOf('=');
  if(at < 0) return Object.keys(table).filter(n => !args.some(a => a.startsWith(`${n}=`))).map(n => `${n}=`);

  const name = word.slice(0, at),
    value = word.slice(at + 1),
    head = value.slice(0, value.lastIndexOf(',') + 1);
  return (table[name] ?? []).filter(v => !head.split(',').includes(v)).map(v => `${name}=${head}${v}`);
}

/* the gateway's image model ids; the first Tab starts the loading */
function imageIds() {
  if(!runtime.imageModels) imageRows().catch(() => {});
  return runtime.imageModels ?? [];
}

/* what the completion box shows for a candidate, null for the word itself.
 *
 *   string  line  the input line, '/view 2'
 *   string  name  the candidate, the space Tab adds included
 *
 *   returns  for a panel number of /view: number, size, main or agent-N, kind,
 *            first words; coloured
 */
export function argLabel(line, name) {
  const n = name.trimEnd(),
    p = panelLine(line) && /^\d+$/.test(n) ? panels[Number(n) - 1] : null;
  if(!p) return null;

  const flat = text => String(text).slice(0, 300).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\s+/g, ' ').trim(),
    widest = pick => Math.max(...panels.map(x => pick(x).length)),
    bytes = x => fmtBytes(String(x.text).length),
    who = p.who ?? 'main',
    agent = /\d+$/.exec(who)?.[0],
    title = flat(p.title),
    kind = title.startsWith(`${who} `) ? title.slice(who.length + 1) : title,
    origin = who.padEnd(widest(x => x.who ?? 'main'));

  return [
    num(n.padStart(String(panels.length).length)),
    size(bytes(p).padStart(widest(bytes))),
    who === 'main' ? origin : `${fgSgr(agentColor(agent))}${origin}\x1b[39m`,
    kind.length > 20 ? `${kind.slice(0, 19)}…` : kind,
    flat(p.text),
  ].join('  ');
}

/* completeArgs: the candidates for the argument being typed.
 *
 *   string    cmd   the command, '/brief'
 *   string[]  args  the words before the one being typed
 *   string    word  that word
 *
 *   returns  words, [] when there is nothing to offer, null only where a
 *            file or directory name is expected
 */
export function completeArgs(cmd, typed, word) {
  const { gatewayRef } = runtime;
  /* `a, b` and `a ,b` are one argument: its earlier pieces leave `args` */
  const args = [...typed];
  let piece = word;
  while(cmd === "/model" && args.length && (piece.startsWith(",") || args.at(-1).endsWith(","))) piece = args.pop() + piece;
  const listing = args.length < typed.length;
  const n = args.length;
  const MODE_NAMES = MODES;
  const onoff = ["on", "off"];
  const kinds = KINDS;
  const models = completionModels;
  /* what one item of a model list can be: PROVIDER/MODEL once a `/` is typed */
  const routed = () => {
    if(!word.slice(word.lastIndexOf(",") + 1).includes("/")) return models();
    const byModel = runtime.availability?.byModel;
    return [...models(), ...models().flatMap(m => (byModel?.get(m)?.platforms ?? []).map(p => `${p}/${m}`))];
  };
  /* `values`, or the next item once a comma is typed */
  const items = values => (word.includes(",") ? list(word, values) : values);
  /* gateway ids read `platform/model` */
  const providers = () => [...new Set(models().filter(id => id.includes("/")).map(id => id.split("/")[0]))];
  /* `head` + each value, for the word after `worker=` or `a,b,` */
  const after = (head, values) => values.map(v => head + v);
  /* the `+cap -cap` of a selector: the words with the sign of `word` */
  const caps = () => signed(CAPS, word);
  /* a message selection: after `msg:`, and bare for /context */
  if(word.startsWith("msg:") || args.some(a => a.startsWith("msg:")) || cmd === "/context") {
    const found = selectionCandidates(word);
    if(found.length) return found;
  }
  /* the next item of a comma list: the ones named already are left out */
  const list = (head, values) => {
    const done = head.slice(0, head.lastIndexOf(",") + 1);
    const used = done.slice(done.indexOf("=") + 1).split(",");
    return after(done, values.filter(v => !used.includes(v)));
  };

  switch (cmd) {
    case "/mode":
      return n === 0 ? MODE_NAMES : [];
    case "/verbose":
    case "/noattach":
    case "/stream":
    case "/mouse":
      return n === 0 ? onoff : [];
    case "/usage":
      /* which key regains quota in the next days; day is the default granularity, week a 7-day matrix, month scrolled-back */
      return n === 0 ? ["day", "week", "month", "stats", "history"] : [];
    case "/proxy":
      if(n === 0) return ["on", "off", "auto", "probe", "exit", "keyless"];
      return n === 1 && args[0] === "keyless" ? ["apply", "clear", "fix"] : n === 1 && args[0] === "auto" ? ["on", "off"] : [];
    case "/split":
      return n === 0 ? ["diff", "git", "status", "net", "quota", "context", "report", "proxy", "off", "next", "prev"] : [];
    case "/provider":
      return n === 0 ? ["ollama", "gemini", "openai", "freellm", "bridge"] : [];
    case "/fallback":
      return n === 0 ? ["off", ...completionModels()] : [];
    case "/model":
      if(word.startsWith("+") || word.startsWith("-")) return caps();
      if(args[0] === "image" && n === 1) return ["off", "gemini-image", ...imageIds()];
      if(n === 0) {
        if(gatewayRef?.dashboard && !runtime.keyIdsCache.length)
          loadKeyData(gatewayRef)
            .then(d => (runtime.keyIdsCache = d.keys.map(k => k.id)))
            .catch(() => {});
        if(word.includes(",") && !word.startsWith("key:")) return list(word, routed());
        if(listing) return routed();
        return ["when", "list", "caps", "health", "likely", "next", "skip", "unskip", "scope", "sweep", "pin", "unpin", "explore", "api", "direct", "key:off", ...runtime.keyIdsCache.map(id => `key:${id}`), ...routed()];
      }
      if(n === 1 && args[0] === "list") return ["all"];
      if(args[0] === "caps") return n === 1 ? [...CAPS, ...models()] : [...CAPS];
      if(n === 1 && args[0] === "scope") return ["off"];
      if(n === 1 && args[0] === "pin") return items(routed());
      if(args[0] === "explore") {
        if(word.startsWith("workers=")) return after("workers=", ["1", "2", "4", "8"]);
        const found = [...providers().map(p => `${p}/*`), ...models()];
        return word.includes(",") ? list(word, found) : ["tier=0", "workers=", ...found];
      }
      if(args[0] === "skip" || args[0] === "unskip") return items([...providers().map(p => `${p}/*`), ...routed()]);
      if(n === 1 && (args[0] === "api" || args[0] === "direct")) return models();
      if(n === 2 && args[0] === "api") return ["curl", "fetch"];
      if(n === 1 && args[0] === "when") return items(models());
      return [];
    case "/route":
      if(n === 0) return ["list", ...ROUTE_AXES.map(a => a[0]), "auto", "profile", "new", ...completionModels()];
      return [];
    case "/standby":
      return n === 0 ? ["on", "off", "probe", "switch", "auto", ...completionModels()] : [];
    case "/bounded":
      return n === 0 ? ["on", "off", "auto"] : [];
    case "/limits":
      if(args[0] === "bounded") return n === 1 ? onoff : [];
      return n === 0 ? ["set", "off", "reset", "save", "unsave", "group", "bounded"] : n === 1 && args[0] !== "group" ? Object.keys(LIMITS) : n === 1 ? ["detectors", "bounded"] : [];
    case "/bg":
      if(n === 0) return ["list", "logs", "stop", "wait", "prune"];
      return ["logs", "stop", "wait"].includes(args[0]) ? [...bgShells.list().map(r => r.id), ...(args[0] === "list" ? [] : ["all"])] : [];
    case "/agents":
      if(n === 0) return ["list", "show"];
      if(n === 1 && args[0] === "list") return ["running", "done", "failed"];
      if(n === 1 && args[0] === "show") return bgAgents.list().map(r => r.id);
      return [];
    case "/delegate":
      if(n === 0) return ["models", "on", "off", "add", "remove", "pin", "ban", "unban", "good", "bad", "forget"];
      if(n === 1 && args[0] === "forget") return models();
      if(n === 1 && ["add", "remove", "ban", "unban", "good", "bad"].includes(args[0])) return [...completionModels(), ...localOllamaModels().map(m => `ollama/${m}`)];
      if(n === 1 && args[0] === "pin") return kinds;
      if(n === 2 && args[0] === "pin") return completionModels();
      if(n >= 2 && (args[0] === "add" || args[0] === "good" || args[0] === "bad")) return kinds;
      return [];
    case "/config":
      if(n === 0) return ["get", "set", "unset", "session", "?"];
      if(args[0] === "session") return n === 1 ? ["noFailover"] : n === 2 ? ["on", "off"] : [];
      if(n === 1) return Object.keys(SETTINGS);
      if(n === 2 && args[0] === "set") {
        const type = SETTINGS[args[1]];
        if(CHOICES[args[1]]) return CHOICES[args[1]];
        if(args[1] === "mode") return MODE_NAMES;
        if(args[1] === "provider") return ["ollama", "gemini", "openai", "freellm", "bridge"];
        if(type === "boolean") return ["true", "false"];
        if(args[1] === "handoffModel" || args[1] === "localModel") return localOllamaModels();
        if(/model|standby/i.test(args[1])) return models();
        if(args[1] === "attachRoots") return null;
        /* a number or a host: what is in use now */
        if(runtime.opts?.[args[1]] !== undefined) return [String(runtime.opts[args[1]])];
      }
      return [];
    case "/skill":
      if(n === 0) return ["off", "loaded", ...listSkills().map(sk => sk.name)];
      if(n === 1 && args[0] === "off") return listSkills().map(sk => sk.name);
      return [];
    case "/gateway":
      if(n === 0) return ["can", "usage", "status", "providers", "keys", "forecast", "quota", "limits", "limited", "models", "where", "has", "api", "media", "login"];
      if(args[0] === "media") return n === 1 ? ["image", "video", "tts", "stt"] : ["all"];
      if(n >= 1 && args[0] === "providers") return ["sort:rating", "sort:use"];
      if(n >= 1 && args[0] === "keys") return ["all", "sort:use", "sort:requests", "sort:quota", "sort:ok", "sort:status", "sort:provider", "sort:id"];
      if(n === 1 && ["quota", "limits", "limited", "models"].includes(args[0])) return [...providers(), ...models()];
      if(n === 1 && (args[0] === "where" || args[0] === "api")) return models();
      if(n === 2 && args[0] === "api") return ["curl", "fetch"];
      if(n === 1 && args[0] === "has") return providers();
      return [];
    case "/system":
      if(n === 0) return ["default", "file", "off"];
      return n === 1 && args[0] === "file" ? null : [];
    case "/remote-control":
    case "/listen":
      if(n > 0) return [];
      return /^[/.~]/.test(word) ? null : "off".startsWith(word) && word ? ["off"] : null;
    case "/keys":
    case "/shortcuts":
      return n === 0 ? keySectionTitles().map(t => t.split(/[ ,]/)[0].toLowerCase()) : [];
    case "/events":
      return n === 0 ? [...new Set(recent({ n: 200 }).map(e => e.kind))] : [];
    case "/help":
      if(n === 0) return commandNames();
      return n === 1 ? subcommandsOf(args[0].replace(/^\//, "")) : [];
    case "/brief": {
      if(word.startsWith("only=")) return list(word.includes(",") ? word : "only=", SECTIONS).map(v => (v.startsWith("only=") ? v : `only=${v}`));
      const table = { state: ["off", "on"], only: SECTIONS, preload: ["0", "1", "3", "5"], ctx: ["0", "2", "5"], "max-chars": SIZES, model: [] };
      /* the installed models are asked only when one is being typed */
      if(word.startsWith("model=")) table.model = localOllamaModels();
      if(word.includes("=")) return options(table, args, word);

      const words = args.filter(a => !a.includes("="));
      if(words.length === 1 && (words[0] === "from" || words[0] === "save")) return null;
      if(words[0] === "report") return words.length === 1 ? ["all", "1", "3", "10"] : [];
      /* from FILE CHARS */
      if(words[0] === "from") return words.length === 2 ? SIZES : [];
      /* state=on is the default, so a partial name goes to off */
      const names = options(table, args, word).map(o => (o === "state=" ? "state=off" : o));
      if(!words.length) return ["explore", "recon", "condense", "show", "refresh", "save", "copy", "from", "report", ...SIZES, ...names];
      return ["explore", "recon", "condense"].includes(words[0]) || words[0] === "refresh" ? [...SIZES, "refresh", ...names] : names;
    }
    case "/handoff-model":
      return n === 0 ? ["default", ...localOllamaModels()] : [];
    case "/handoff":
      /* options lead; free text follows them */
      return args.every(a => /^(local|size|replace|model)=/.test(a)) ? options({ local: onoff, size: SIZES, replace: onoff, model: word.startsWith("model=") ? localOllamaModels() : [] }, args, word) : [];
    case "/compact":
      return args.some(a => a.startsWith("model=")) ? [] : options({ model: word.startsWith("model=") ? localOllamaModels() : [] }, args, word);
    case "/view":
    case "/copy":
      if(n === 0) return [...(runtime.planners?.keys() ?? []), ...panels.map((_, i) => String(i + 1))];
      /* more numbers after the first */
      return args.every(x => /^#?\d+$/.test(x)) ? panels.map((_, i) => String(i + 1)) : [];
    case "/record":
      /* off, or a file name */
      return n === 0 && "off".startsWith(word) ? ["off"] : n === 0 ? null : [];
    case "/image":
      /* a subcommand first, its options, else a file name */
      if(args[n - 1] === "--model") return ["gemini-image", ...imageIds()];
      if(args[0] === "list") return ["since=", "until=", "chat="];
      if(args[0] === "get" && n > 1) return ["-o", "composite", "refs", "open"];
      if(args[0] === "refine" && n > 1) return word.startsWith("-") ? ["-m", "-r", "-p", "-o"] : ["region=", "composite=on", "open=on"];
      if(word.startsWith("-")) return ["-p", "-r", "-e", "-m", "-o", "-s", "-n", "--model", "--open"];
      return n === 0 && ["list", "info", "ops", "link", "get", "refine", "jobs", "cancel", "history"].some(c => c.startsWith(word)) ? ["list", "info", "ops", "link", "get", "refine", "jobs", "cancel", "history"] : null;
    case "/screenshot":
      return n === 0 ? null : [];
    case "/queue":
      return n === 0 ? ["list", "next", "clear", "drop", "flush", "pick"] : [];
    case "/sessions":
      return n === 0 ? ["list", "prune"] : [];
    case "/theme":
      return n === 0 ? ["list", "reset"] : [];
    case "/env":
      return n === 0 ? ["forget"] : [];
    case "/restart":
      return n === 0 ? ["force"] : [];
    case "/tools":
      return n === 0 ? ["auto", "on", "off", "emulated", "probe"] : [];
    case "/think":
      return n === 0 ? THINK_VALUES.filter(v => v !== "true" && v !== "false") : [];
    case "/budget":
      if(n === 0) return ["requests", "off"];
      return n === 1 && args[0] === "requests" ? ["off"] : [];
    case "/supervisor":
      return n === 0 ? ["off", ...completionModels()] : [];
    case "/triad": {
      const pin = /^(worker|supervisor|architect)=/.exec(word);
      if(pin) return after(pin[0], models());
      if(word.startsWith("auto-refine=")) return ["auto-refine=on"];
      return [...(n === 0 ? ["solo", "watch", "refine", "off"] : []), ...["worker=", "supervisor=", "architect=", "auto-refine=on"].filter(o => !args.some(a => a.startsWith(o.split("=")[0] + "=")))];
    }
    case "/say":
      if(n === 0) return [...new Set([...(runtime.planners?.keys() ?? []), ...Object.keys(rememberedAgents())])];
      /* after the id: panel numbers, unless it is a goal in words */
      return args.slice(1).every(x => /^#?\d+$/.test(x)) ? panels.map((_, i) => String(i + 1)) : [];
    case "/review": {
      if(n === 0) return [...(runtime.planners?.keys() ?? []), ...BRIDGES, ...models()];
      const table = Object.fromEntries(REVIEW_OPTIONS.map(o => [o.name, o.values ?? []]));
      Object.assign(table, { history: ["all", "none", "3", "10"], mode: ["manual", "auto"], "max-chars": SAMPLES["max-chars"] });
      const names = options(table, args, word);
      /* any other word is a FILE */
      return word && !word.includes("=") && !names.some(o => o.startsWith(word)) ? null : names;
    }
    case "/monitor": {
      const acts = ["show", "ask", "auto"];
      /* off goes alone, one of show|ask|auto, each word once */
      const left = [...[...(args.length > 1 ? [] : ["off"]), ...(args.some(a => acts.includes(a)) ? [] : acts), ...(args.some(a => /^(turn$|rounds:)/.test(a)) ? [] : ["turn", "rounds:3"]), "replies", "tools"].filter(w => !args.includes(w)), ...["replies", "tools", "results", "reasoning"].concat("role", "system").filter(w => !args.some(a => a.startsWith(`${w}=`))).map(w => `${w}=`)];
      if(args.includes("off")) return [];
      return n === 0 ? [...(runtime.planners?.keys() ?? []), ...left, ...BRIDGES, ...models()] : left;
    }
    case "/agent":
    case "/planner": {
      if(n === 0) return [...(cmd === "/agent" ? ["say", "list", "show", "close", "monitor"] : []), ...BRIDGES, ...models()];
      if(args[0] === "monitor") {
        if(n === 1) return [...(runtime.planners?.keys() ?? [])];
        const pin = /^monitor-(replies|tools)=/.exec(word);
        if(pin) return after(pin[0], onoff);
        /* on|off once, each option once */
        const given = args.slice(2).map(a => a.split("=")[0]);
        return [...(given.some(a => onoff.includes(a)) ? [] : onoff), ...["monitor-replies", "monitor-tools"].filter(o => !given.includes(o)).map(o => `${o}=`)];
      }
      if(["say", "show", "close"].includes(args[0])) return n === 1 ? [...(runtime.planners?.keys() ?? [])] : [];
      if(args[0] === "list") return [];
      const key = word.slice(0, word.indexOf("="));
      if(word.includes("=") && SAMPLES[key]) return SAMPLES[key].map(v => `${key}=${v}`);
      return completeOption(word, Object.fromEntries(args.slice(1).map(a => [a.split("=")[0], true])));
    }
    case "/tandem": {
      const role = /^(worker|supervisor|architect)=/.exec(word);
      if(role) return after(role[0], models());
      const free = ["worker=", "supervisor=", "architect="].filter(r => !args.some(a => a.startsWith(r)));
      return n === 0 ? [...free, "off"] : free;
    }
    case "/task":
      return n === 0 ? ["run", "check"] : args[0] === "run" && n === 2 ? ["check="] : [];
    case "/report":
      if(word.startsWith("by=")) return after("by=", ["local", "main", ...models()]);
      if(args[0] === "ask") return word.startsWith("sections=") ? after("sections=", Object.keys(REPORT_SECTIONS)) : ["off", "main", "workers", "all", "sections="];
      return ["all", "by=", "full", "json", "copy", "save", "ask", "-"];
    case "/ledger":
      return args.includes("here") ? [] : ["here"];
    case "/triage": {
      if(word.startsWith("sort=")) return after("sort=", ["edits", "-edits", "score", "recent"]);
      if(word.startsWith("tools=")) return list(word.includes(",") ? word : "tools=", ["all", "run_command", "read_file", "grep", "edit_file", "write_file"]).map(v => (v.startsWith("tools=") ? v : `tools=${v}`));
      if(word.startsWith("model=")) return after("model=", models());
      const options = ["min-edits=", "max-edits=", "sort=", "tools=", "family=", "model=", "session=", "since=", "all=on"];
      return n === 0 ? ["here", "handoff", "help", ...options] : [...options, "incidents="];
    }
    case "/context":
      if(n === 0) return ["show", "save", "copy", "all", "tools", "usage"];
      if(args[0] === "save" && n >= 2) return null; /* SELECTION, then FILE */
      return n === 1 && ["show", "save", "copy"].includes(args[0]) ? ["all"] : [];
    case "/log":
      return n === 0 ? ["tools"] : [];
    case "/cd":
    case "/run":
    case "/each":
      return null;
    default:
      return []; /* a command that takes no file name */
  }
}
