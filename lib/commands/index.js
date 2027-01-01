/**
 * commands: the slash commands in the order they are tried.
 *
 * ```js
 * if(await runSlashCommand(prompt, client)) return;   // handled
 * ```
 *
 *   string  prompt  the trimmed input line
 *   object  client  the chat client (/model, /route, /bounded)
 *
 *   returns  true when a command took the line, false otherwise
 *
 * The first entry that matches wins, so an earlier one shadows a later
 * one: `usageHistory` stands before `usage`.
 */
import { cmdExit, cmdUndo, cmdDiff, cmdReset, cmdClear, cmdSessions, cmdRename, cmdLast, cmdRestart, cmdCompact, cmdHandoffModel, cmdHandoff, cmdFiles, cmdExport } from './session.js';
import { cmdHelp, cmdRedraw, cmdMouse, cmdSplit, cmdView, cmdCopy, cmdStatus, cmdMode, cmdVerbose, cmdNoattach, cmdAttach, cmdThink, cmdQueue, cmdTheme, cmdEvents, cmdTools, cmdSupervisor, cmdTriad, cmdTandem, cmdSystem, cmdStream, cmdContext, cmdContextTools, cmdContextCompact, cmdLogTools, cmdContextArg, cmdContextAll, cmdLog } from './view.js';
import { cmdScreenshot, cmdRecord } from './capture.js';
import { cmdImage } from './image.js';
import { cmdLimits } from './limits.js';
import { cmdTask, cmdOutcome } from './task.js';
import { cmdGoal } from './goal.js';
import { cmdLedger } from './ledger.js';
import { cmdBg } from './bg.js';
import { cmdApply } from './apply.js';
import { cmdProxy } from './proxy.js';
import { cmdCd, cmdEnv, cmdSkill, cmdConfig, cmdAgents, cmdBounded, cmdDelegate, cmdBrief, cmdJs, cmdRun } from './project.js';
import { cmdTriage, cmdUsage, cmdUsageHistory, cmdBudget, cmdQuota, cmdGateway, cmdProvider } from './gateway.js';
import { cmdModel } from './model.js';
import { cmdAgent, cmdMonitor, cmdPlanner, cmdReview, cmdSay } from '../planner/command.js';
import { cmdFallback, cmdRoute } from './routing.js';
import { cmdReport } from './report.js';
import { SENDS, sendResult } from './send-to.js';
import { takeTo } from '../form.js';

export const commands = [
  ["limits", p => p === "/limits" || p.startsWith("/limits "), (p, client) => cmdLimits(p, client)],
  ["exit", p => p === "/exit" || p === "/quit", p => cmdExit(p)],
  ["goal", p => p === "/goal" || p.startsWith("/goal "), (p, client) => cmdGoal(p, client)],
  ["task", p => p === "/task" || p.startsWith("/task "), (p, client) => cmdTask(p, client)],
  ["outcome", p => p === "/done" || p === "/failed", p => cmdOutcome(p)],
  ["ledger", p => p === "/ledger" || p.startsWith("/ledger "), p => cmdLedger(p)],
  ["report", p => p === "/report" || p.startsWith("/report "), p => cmdReport(p)],
  ["undo", p => p === "/undo" || p === "/undo context", p => cmdUndo(p)],
  ["diff", p => p === "/diff", p => cmdDiff(p)],
  ["reset", p => p === "/reset", p => cmdReset(p)],
  ["clear", p => p === "/clear" || p.startsWith("/clear msg:"), p => cmdClear(p)],
  ["help", p => p === "/help" || p.startsWith("/help "), p => cmdHelp(p)],
  ["redraw", p => p === "/redraw", p => cmdRedraw(p)],
  ["mouse", p => p === "/mouse" || p === "/mouse on" || p === "/mouse off", p => cmdMouse(p)],
  ["split", p => p === "/split" || p.startsWith("/split "), p => cmdSplit(p)],
  ["proxy", p => p === "/proxy" || p.startsWith("/proxy "), p => cmdProxy(p)],
  ["view", p => p === "/view" || p.startsWith("/view "), p => cmdView(p)],
  ["copy", p => p === "/copy" || p.startsWith("/copy "), p => cmdCopy(p)],
  ["screenshot", p => p === "/screenshot" || p.startsWith("/screenshot "), p => cmdScreenshot(p)],
  ["image", p => p === "/image" || p.startsWith("/image "), p => cmdImage(p)],
  ["record", p => p === "/record" || p.startsWith("/record "), p => cmdRecord(p)],
  ["cd", p => p === "/cd" || p.startsWith("/cd "), p => cmdCd(p)],
  ["status", p => p === "/status", p => cmdStatus(p)],
  ["mode", p => p === "/mode" || p.startsWith("/mode "), p => cmdMode(p)],
  ["attach", p => p === "/attach" || p.startsWith("/attach "), p => cmdAttach(p)],
  ["noattach", p => p === "/noattach" || p === "/noattach on" || p === "/noattach off", p => cmdNoattach(p)],
  ["verbose", p => p === "/verbose" || p === "/verbose on" || p === "/verbose off", p => cmdVerbose(p)],
  ["think", p => p === "/think" || p.startsWith("/think ") || /^\/set\s+think(\s|$)/.test(p), p => cmdThink(p)],
  ["queue", p => p === "/queue" || p.startsWith("/queue "), p => cmdQueue(p)],
  ["sessions", p => p === "/sessions" || p.startsWith("/sessions "), p => cmdSessions(p)],
  ["env", p => p === "/env" || p === "/env forget", p => cmdEnv(p)],
  ["theme", p => p === "/theme" || p.startsWith("/theme "), p => cmdTheme(p)],
  ["rename", p => p === "/rename" || p.startsWith("/rename "), p => cmdRename(p)],
  ["triage", p => p === "/triage" || p.startsWith("/triage "), p => cmdTriage(p)],
  ["usageHistory", p => p === "/usage history" || p.startsWith("/usage history "), p => cmdUsageHistory(p)],
  ["usage", p => p === "/usage" || p.startsWith("/usage ") || p === "-u" || p.startsWith("-u "), p => cmdUsage(p)],
  ["events", p => p === "/events" || p.startsWith("/events "), p => cmdEvents(p)],
  ["budget", p => p === "/budget" || p.startsWith("/budget "), p => cmdBudget(p)],
  ["quota", p => p === "/quota", p => cmdQuota(p)],
  ["last", p => p === "/last" || p.startsWith("/last "), p => cmdLast(p)],
  ["gateway", p => p === "/gateway" || p.startsWith("/gateway ") || p === "-g" || p.startsWith("-g "), p => cmdGateway(p)],
  ["model", p => p === "/model" || p.startsWith("/model ") || p === "-m" || p.startsWith("-m "), (p, client) => cmdModel(p, client)],
  ["provider", p => p === "/provider" || p.startsWith("/provider "), p => cmdProvider(p)],
  ["fallback", p => p === "/fallback" || p.startsWith("/fallback "), p => cmdFallback(p)],
  ["skill", p => p === "/skill" || p.startsWith("/skill "), p => cmdSkill(p)],
  ["config", p => p === "/config" || p.startsWith("/config "), p => cmdConfig(p)],
  ["apply", p => p === "/apply" || p.startsWith("/apply "), (p, client) => cmdApply(p, client)],
  ["bg", p => p === "/bg" || p.startsWith("/bg "), (p, client) => cmdBg(p, client)],
  ["agent", p => p === "/agent" || p.startsWith("/agent "), (p, client) => cmdAgent(p, client)],
  ["monitor", p => p === "/monitor" || p.startsWith("/monitor "), (p, client) => cmdMonitor(p, client)],
  ["say", p => p === "/say" || p.startsWith("/say "), (p, client) => cmdSay(p, client)],
  ["review", p => p === "/review" || p.startsWith("/review "), (p, client) => cmdReview(p, client)],
  ["planner", p => p === "/planner" || p.startsWith("/planner "), (p, client) => cmdPlanner(p, client)],
  ["agents", p => p === "/agents" || p.startsWith("/agents "), p => cmdAgents(p)],
  ["bounded", p => p === "/bounded" || p.startsWith("/bounded "), (p, client) => cmdBounded(p, client)],
  ["delegate", p => p === "/delegate" || p.startsWith("/delegate "), p => cmdDelegate(p)],
  ["restart", p => p === "/restart" || p === "/restart force", p => cmdRestart(p)],
  ["route", p => p === "/route" || p.startsWith("/route "), (p, client) => cmdRoute(p, client)],
  ["compact", p => p === "/compact" || p.startsWith("/compact "), p => cmdCompact(p)],
  ["handoffModel", p => p === "/handoff-model" || p.startsWith("/handoff-model "), p => cmdHandoffModel(p)],
  ["brief", p => p === "/brief" || p.startsWith("/brief "), p => cmdBrief(p)],
  ["handoff", p => p === "/handoff" || p.startsWith("/handoff "), (p, client, send) => cmdHandoff(p, false, send)],
  ["tools", p => p === "/tools" || p.startsWith("/tools "), p => cmdTools(p)],
  ["supervisor", p => p === "/supervisor" || p.startsWith("/supervisor "), p => cmdSupervisor(p)],
  ["triad", p => p === "/triad" || p.startsWith("/triad "), p => cmdTriad(p)],
  ["tandem", p => p === "/tandem" || p.startsWith("/tandem "), (p, client) => cmdTandem(p, client)],
  ["system", p => p === "/system" || p.startsWith("/system "), p => cmdSystem(p)],
  ["stream", p => p === "/stream" || p === "/stream on" || p === "/stream off", p => cmdStream(p)],
  ["files", p => p === "/files", p => cmdFiles(p)],
  ["context", p => p === "/context" || p === "/context usage", p => cmdContext(p)],
  ["contextTools", p => p === "/context tools", p => cmdContextTools(p)],
  ["logTools", p => p === "/log tools", p => cmdLogTools(p)],
  ["contextCompact", p => p === "/context compact", p => cmdContextCompact(p)],
  ["contextArg", p => /^\/context\s+\S/.test(p) && p !== "/context all", p => cmdContextArg(p)],
  ["contextAll", p => p === "/context all", p => cmdContextAll(p)],
  ["log", p => p === "/log", p => cmdLog(p)],
  ["export", p => p === "/export" || p.startsWith("/export "), (p, client, send) => cmdExport(p, send)],
  ["js", p => /^\/js(\s|$)/.test(p), p => cmdJs(p)],
  ["run", p => p.startsWith("/run "), p => cmdRun(p)],
];

export function runSlashCommand(prompt, client) {
  const hit = commands.find(([, match]) => match(prompt));
  /* not a promise: what run-line prints next must be there before an await */
  return hit ? runHit(hit, prompt, client) : false;
}

async function runHit(hit, prompt, client) {
  const { line, to } = SENDS.includes(hit[0]) ? takeTo(prompt) : { to: null };

  if(to === null) await hit[2](prompt, client);
  else await sendResult(to, client, () => hit[2](line, client, true), { cmd: hit[0] });
  return true;
}
