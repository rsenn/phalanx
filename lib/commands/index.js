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
 * What a command takes is declared in spec/commands.js; a new command needs
 * an entry there and a row here.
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
import { cmdPlanTake } from './plan-take.js';
import { cmdCd, cmdEnv, cmdSkill, cmdConfig, cmdAgents, cmdBounded, cmdDelegate, cmdBrief, cmdJs, cmdRun } from './project.js';
import { cmdTriage, cmdUsage, cmdUsageHistory, cmdBudget, cmdQuota, cmdGateway, cmdProvider } from './gateway.js';
import { cmdModel } from './model.js';
import { cmdAgent, cmdMonitor, cmdPlanner, cmdReview, cmdSay } from '../planner/command.js';
import { cmdFallback, cmdRoute } from './routing.js';
import { cmdReport } from './report.js';
import { SENDS, sendResult } from './send-to.js';
import { takesLine } from './declared.js';
import { takeTo } from '../form.js';

/* [key, declared path or paths, handler], in the order tried */
const TABLE = [
  ["limits", "/limits", (p, client) => cmdLimits(p, client)],
  ["exit", "/exit", p => cmdExit(p)],
  ["goal", "/goal", (p, client) => cmdGoal(p, client)],
  ["task", "/task", (p, client) => cmdTask(p, client)],
  ["outcome", ["/done", "/failed"], p => cmdOutcome(p)],
  ["ledger", "/ledger", p => cmdLedger(p)],
  ["report", "/report", p => cmdReport(p)],
  ["undo", "/undo", p => cmdUndo(p)],
  ["diff", "/diff", p => cmdDiff(p)],
  ["reset", "/reset", p => cmdReset(p)],
  ["clear", "/clear", p => cmdClear(p)],
  ["help", "/help", p => cmdHelp(p)],
  ["redraw", "/redraw", p => cmdRedraw(p)],
  ["mouse", "/mouse", p => cmdMouse(p)],
  ["split", "/split", p => cmdSplit(p)],
  ["proxy", "/proxy", p => cmdProxy(p)],
  ["view", "/view", p => cmdView(p)],
  ["copy", "/copy", p => cmdCopy(p)],
  ["screenshot", "/screenshot", p => cmdScreenshot(p)],
  ["image", "/image", p => cmdImage(p)],
  ["record", "/record", p => cmdRecord(p)],
  ["cd", "/cd", p => cmdCd(p)],
  ["status", "/status", p => cmdStatus(p)],
  ["mode", "/mode", p => cmdMode(p)],
  ["attach", "/attach", p => cmdAttach(p)],
  ["noattach", "/noattach", p => cmdNoattach(p)],
  ["verbose", "/verbose", p => cmdVerbose(p)],
  ["think", "/think", p => cmdThink(p)],
  ["queue", "/queue", p => cmdQueue(p)],
  ["sessions", "/sessions", p => cmdSessions(p)],
  ["env", "/env", p => cmdEnv(p)],
  ["theme", "/theme", p => cmdTheme(p)],
  ["rename", "/rename", p => cmdRename(p)],
  ["triage", "/triage", p => cmdTriage(p)],
  ["usageHistory", "/usage history", p => cmdUsageHistory(p)],
  ["usage", "/usage", p => cmdUsage(p)],
  ["events", "/events", p => cmdEvents(p)],
  ["budget", "/budget", p => cmdBudget(p)],
  ["quota", "/quota", p => cmdQuota(p)],
  ["last", "/last", p => cmdLast(p)],
  ["gateway", "/gateway", p => cmdGateway(p)],
  ["model", "/model", (p, client) => cmdModel(p, client)],
  ["provider", "/provider", p => cmdProvider(p)],
  ["fallback", "/fallback", p => cmdFallback(p)],
  ["skill", "/skill", p => cmdSkill(p)],
  ["config", "/config", p => cmdConfig(p)],
  ["apply", "/apply", (p, client, sending) => cmdApply(p, client, sending)],
  ["bg", "/bg", (p, client) => cmdBg(p, client)],
  ["agent", "/agent", (p, client) => cmdAgent(p, client)],
  ["monitor", "/monitor", (p, client) => cmdMonitor(p, client)],
  ["say", "/say", (p, client) => cmdSay(p, client)],
  ["review", "/review", (p, client) => cmdReview(p, client)],
  ["planner", "/planner", (p, client) => cmdPlanner(p, client)],
  ["planTake", "/plan-take", p => cmdPlanTake(p)],
  ["agents", "/agents", p => cmdAgents(p)],
  ["bounded", "/bounded", (p, client) => cmdBounded(p, client)],
  ["delegate", "/delegate", p => cmdDelegate(p)],
  ["restart", "/restart", p => cmdRestart(p)],
  ["route", "/route", (p, client) => cmdRoute(p, client)],
  ["compact", "/compact", p => cmdCompact(p)],
  ["handoffModel", "/handoff-model", p => cmdHandoffModel(p)],
  ["brief", "/brief", p => cmdBrief(p)],
  ["handoff", "/handoff", (p, client, send) => cmdHandoff(p, false, send)],
  ["tools", "/tools", p => cmdTools(p)],
  ["supervisor", "/supervisor", p => cmdSupervisor(p)],
  ["triad", "/triad", p => cmdTriad(p)],
  ["tandem", "/tandem", (p, client) => cmdTandem(p, client)],
  ["system", "/system", p => cmdSystem(p)],
  ["stream", "/stream", p => cmdStream(p)],
  ["files", "/files", p => cmdFiles(p)],
  ["context", "/context", p => cmdContext(p)],
  ["contextTools", "/context tools", p => cmdContextTools(p)],
  ["logTools", "/log tools", p => cmdLogTools(p)],
  ["contextCompact", "/context compact", p => cmdContextCompact(p)],
  ["contextArg", "/context *", p => cmdContextArg(p)],
  ["contextAll", "/context all", p => cmdContextAll(p)],
  ["log", "/log", p => cmdLog(p)],
  ["export", "/export", (p, client, send) => cmdExport(p, send)],
  ["js", "/js", p => cmdJs(p)],
  ["run", "/run", p => cmdRun(p)],
];

export const commands = TABLE.map(([key, paths, run]) => [key, line => [paths].flat().some(path => takesLine(path, line)), run]);

export function runSlashCommand(prompt, client) {
  const hit = commands.find(([, match]) => match(prompt));
  /* not a promise: what run-line prints next must be there before an await */
  return hit ? runHit(hit, prompt, client) : false;
}

async function runHit(hit, prompt, client) {
  const { line, to } = SENDS.includes(hit[0]) ? takeTo(prompt) : { to: null };

  if(to === null) await hit[2](prompt, client);
  else await sendResult(to, client, () => hit[2](line, client, true), { cmd: hit[0], line: hit[0] === 'apply' ? '/apply' : prompt.trim() });
  return true;
}
