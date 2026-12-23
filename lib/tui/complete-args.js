import { loadKeyData } from '../gateway/key-models.js';
import { MODES } from '../agent/modes.js';
import { LIMITS } from '../agent/limits.js';
import { SETTINGS } from '../config.js';
import { listSkills } from '../agent/skills.js';
import { KINDS } from '../agent/delegates.js';
import { localOllamaModels } from '../session/local-ollama-models.js';
import { runtime } from '../session/runtime.js';
import { HELP_TEXT } from '../commands/help-text.js';
import { ROUTE_AXES } from '../gateway/state.js';
import { bgAgents, bgShells } from '../agent/state.js';
import { completionModels } from '../gateway/model-pick.js';
import { panels } from '../session/state.js';

export function completeArgs(cmd, args, word) {
  const { gatewayRef } = runtime;
  const n = args.length;
  const MODE_NAMES = MODES;
  const onoff = ["on", "off"];
  const kinds = KINDS;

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
      return n === 0 ? ["diff", "git", "status", "net", "quota", "context", "off"] : [];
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
        return ["when", "list", "health", "next", "skip", "unskip", "key:off", ...runtime.keyIdsCache.map(id => `key:${id}`), ...completionModels()];
      }
      if(n === 1 && args[0] === "list") return ["all"];
      if(n === 1 && (args[0] === "skip" || args[0] === "unskip")) return completionModels();
      if(n === 1 && args[0] === "when") return completionModels();
      return [];
    case "/route":
      if(n === 0) return ["list", ...ROUTE_AXES.map(a => a[0]), "auto", "profile", "new", ...completionModels()];
      return [];
    case "/standby":
      return n === 0 ? ["on", "off", "probe", "switch", "auto", ...completionModels()] : [];
    case "/bounded":
      return n === 0 ? ["on", "off", "auto"] : [];
    case "/limits":
      return n === 0 ? ["set", "off", "reset", "save", "unsave", "group"] : n === 1 && args[0] !== "group" ? Object.keys(LIMITS) : n === 1 ? ["detectors", "bounded"] : [];
    case "/bg":
      if(n === 0) return ["list", "logs", "stop", "wait", "prune"];
      return ["logs", "stop", "wait"].includes(args[0]) ? [...bgShells.list().map(r => r.id), ...(args[0] === "list" ? [] : ["all"])] : [];
    case "/agents":
      if(n === 0) return ["list", "show"];
      if(n === 1 && args[0] === "list") return ["running", "done", "failed"];
      if(n === 1 && args[0] === "show") return bgAgents.list().map(r => r.id);
      return [];
    case "/delegate":
      if(n === 0) return ["on", "off", "add", "remove", "pin", "ban", "unban", "good", "bad", "forget"];
      if(n === 1 && ["add", "remove", "ban", "unban", "good", "bad"].includes(args[0])) return completionModels();
      if(n === 1 && args[0] === "pin") return kinds;
      if(n === 2 && args[0] === "pin") return completionModels();
      if(n >= 2 && (args[0] === "add" || args[0] === "good" || args[0] === "bad")) return kinds;
      return [];
    case "/config":
      if(n === 0) return ["set", "unset"];
      if(n === 1) return Object.keys(SETTINGS);
      if(n === 2 && args[0] === "set") {
        const type = SETTINGS[args[1]];
        if(args[1] === "mode") return MODE_NAMES;
        if(args[1] === "provider") return ["ollama", "gemini", "openai", "freellm", "bridge"];
        if(type === "boolean") return ["true", "false"];
      }
      return [];
    case "/skill":
      if(n === 0) return ["off", "loaded", ...listSkills().map(sk => sk.name)];
      if(n === 1 && args[0] === "off") return listSkills().map(sk => sk.name);
      return [];
    case "/gateway":
      if(n === 0) return ["can", "usage", "status", "providers", "keys", "forecast", "quota", "limits", "limited", "models", "login"];
      if(n >= 1 && args[0] === "providers") return ["sort:rating", "sort:use"];
      if(n >= 1 && args[0] === "keys") return ["all", "sort:use", "sort:requests", "sort:quota", "sort:ok", "sort:status", "sort:provider", "sort:id"];
      if(n === 1 && ["quota", "limits", "limited", "models"].includes(args[0])) return completionModels();
      return [];
    case "/system":
      if(n === 0) return ["default", "file", "off"];
      return n === 1 && args[0] === "file" ? null : [];
    case "/remote-control":
    case "/listen":
      return n === 0 && !/^[/.~]/.test(word) ? ["off"] : null;
    case "/help":
      return n === 0 ? HELP_TEXT.match(/^\/[a-z-]+/gm).map(c => c.slice(1)) : [];
    case "/brief":
      return n === 0 ? ["refresh", "show", "save", "explore"] : [];
    case "/handoff-model":
      return n === 0 ? ["default", ...localOllamaModels()] : [];
    case "/handoff":
      return word.startsWith("-") ? ["--local", "--size", "--replace"] : [];
    case "/view":
      return n === 0 ? panels.map((_, i) => String(i + 1)) : [];
    case "/queue":
      return n === 0 ? ["list", "clear", "drop", "flush", "pick"] : [];
    case "/compact":
    case "/quota":
    case "/last":
    case "/requests":
    case "/sessions":
      return n === 0 ? ["list", "prune"] : [];
    case "/theme":
      return n === 0 ? ["list", "reset"] : [];
    case "/env":
      return n === 0 ? ["forget"] : [];
    case "/restart":
      return n === 0 ? ["force"] : [];
    case "/rename":
    case "/undo":
    case "/diff":
    case "/status":
    case "/usage":
    case "/tools":
    case "/about":
    case "/uptime":
    case "/reset":
    case "/clear":
    case "/stop":
    case "/exit":
    case "/quit":
    case "/files":
    case "/triage":
      if(args[n - 1] === "--sort") return ["edits", "-edits", "score"];
      return n === 0
        ? ["here", "handoff", "--min-edits", "--max-edits", "--sort", "--family", "--model", "--session", "--since"]
        : ["--min-edits", "--max-edits", "--sort", "--family", "--model", "--session", "--since", "--incidents"];
    case "/context":
      return n === 0 ? ["show", "save", "copy", "all", "tools", "usage"] : [];
    case "/log":
      return n === 0 ? ["tools"] : [];
    case "/export":
      return [];
    default:
      return null; /* /cd, /run, /each, /js, an unknown command: file names */
  }
}
