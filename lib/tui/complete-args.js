import { loadKeyData } from '../gateway/key-models.js';
import { completeOption } from '../planner/agent-options.js';
import { REVIEW_OPTIONS } from '../planner/review-options.js';
import { MODES } from '../agent/modes.js';
import { LIMITS } from '../agent/limits.js';
import { SETTINGS } from '../config.js';
import { listSkills } from '../agent/skills.js';
import { KINDS } from '../agent/delegates.js';
import { localOllamaModels } from '../session/local-ollama-models.js';
import { runtime } from '../session/runtime.js';
import { commandNames, subcommandsOf } from '../commands/help-detail.js';
import { THINK_VALUES } from '../cli/parse-args.js';
import { ROUTE_AXES } from '../gateway/state.js';
import { bgAgents, bgShells } from '../agent/state.js';
import { completionModels } from '../gateway/model-pick.js';
import { panels } from '../session/state.js';
import { keySectionTitles } from './keys-help.js';
import { recent } from '../events.js';
import { SECTIONS } from '../project/brief-spec.js';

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
      return n === 0 ? ["diff", "git", "status", "net", "quota", "context", "off", "next", "prev"] : [];
    case "/provider":
      return n === 0 ? ["ollama", "gemini", "openai", "freellm", "bridge"] : [];
    case "/fallback":
      return n === 0 ? ["off", ...completionModels()] : [];
    case "/model":
      if(n === 0) {
        if(gatewayRef?.dashboard && !runtime.keyIdsCache.length)
          loadKeyData(gatewayRef)
            .then(d => (runtime.keyIdsCache = d.keys.map(k => k.id)))
            .catch(() => {});
        if(word.includes(",") && !word.startsWith("key:")) return list(word, routed());
        if(listing) return routed();
        return ["when", "list", "health", "likely", "next", "skip", "unskip", "scope", "sweep", "pin", "unpin", "explore", "key:off", ...runtime.keyIdsCache.map(id => `key:${id}`), ...routed()];
      }
      if(n === 1 && args[0] === "list") return ["all"];
      if(n === 1 && args[0] === "scope") return ["off"];
      if(n === 1 && args[0] === "pin") return items(routed());
      if(args[0] === "explore") {
        if(word.startsWith("workers=")) return after("workers=", ["1", "2", "4", "8"]);
        const found = [...providers().map(p => `${p}/*`), ...models()];
        return word.includes(",") ? list(word, found) : ["tier=0", "workers=", ...found];
      }
      if(args[0] === "skip" || args[0] === "unskip") return items([...providers().map(p => `${p}/*`), ...routed()]);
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
      if(n === 0) return ["get", "set", "unset", "session"];
      if(args[0] === "session") return n === 1 ? ["noFailover"] : n === 2 ? ["on", "off"] : [];
      if(n === 1) return Object.keys(SETTINGS);
      if(n === 2 && args[0] === "set") {
        const type = SETTINGS[args[1]];
        if(args[1] === "mode") return MODE_NAMES;
        if(args[1] === "provider") return ["ollama", "gemini", "openai", "freellm", "bridge"];
        if(type === "boolean") return ["true", "false"];
        if(args[1] === "handoffModel" || args[1] === "localModel") return localOllamaModels();
        if(/model|standby/i.test(args[1])) return models();
      }
      return [];
    case "/skill":
      if(n === 0) return ["off", "loaded", ...listSkills().map(sk => sk.name)];
      if(n === 1 && args[0] === "off") return listSkills().map(sk => sk.name);
      return [];
    case "/gateway":
      if(n === 0) return ["can", "usage", "status", "providers", "keys", "forecast", "quota", "limits", "limited", "models", "where", "has", "login"];
      if(n >= 1 && args[0] === "providers") return ["sort:rating", "sort:use"];
      if(n >= 1 && args[0] === "keys") return ["all", "sort:use", "sort:requests", "sort:quota", "sort:ok", "sort:status", "sort:provider", "sort:id"];
      if(n === 1 && ["quota", "limits", "limited", "models"].includes(args[0])) return [...providers(), ...models()];
      if(n === 1 && args[0] === "where") return models();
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
      if(word.startsWith("state=")) return ["state=off", "state=on"];
      const words = args.filter(a => !a.includes("="));
      if(words.length === 1 && (words[0] === "from" || words[0] === "save")) return null;
      const options = ["state=off", "only=", "preload=", "ctx=", "max-chars="];
      return words.length ? options : ["explore", "recon", "condense", "show", "refresh", "save", "copy", "from", ...options];
    }
    case "/handoff-model":
      return n === 0 ? ["default", ...localOllamaModels()] : [];
    case "/handoff": {
      /* options lead; free text follows them */
      const options = ["local=on", "size=", "replace=on"];
      return args.every(a => /^(local|size|replace)=/.test(a)) ? options.filter(o => !args.some(a => a.startsWith(o.split("=")[0] + "="))) : [];
    }
    case "/view":
      return n === 0 ? [...(runtime.planners?.keys() ?? []), ...panels.map((_, i) => String(i + 1))] : [];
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
      return n === 0 ? [...(runtime.planners?.keys() ?? [])] : [];
    case "/review":
      if(n === 0) return [...(runtime.planners?.keys() ?? []), "bridge:deepseek", "bridge:gemini", "bridge:qwen", ...models()];
      return [...REVIEW_OPTIONS.map(o => o.name + "="), "mode=", "max-chars="].filter(o => !args.some(a => a.startsWith(o)));
    case "/agent":
    case "/planner": {
      const sites = ["bridge:deepseek", "bridge:gemini", "bridge:qwen"];
      if(n === 0) return [...(cmd === "/agent" ? ["say", "list", "show", "close", "monitor"] : []), ...sites, ...models()];
      if(args[0] === "monitor") {
        if(n === 1) return [...(runtime.planners?.keys() ?? [])];
        const pin = /^monitor-(replies|tools)=/.exec(word);
        if(pin) return after(pin[0], onoff);
        /* on|off once, each option once */
        const given = args.slice(2).map(a => a.split("=")[0]);
        return [...(given.some(a => onoff.includes(a)) ? [] : onoff), ...["monitor-replies", "monitor-tools"].filter(o => !given.includes(o)).map(o => `${o}=`)];
      }
      if(["say", "list", "show", "close"].includes(args[0])) return [];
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
