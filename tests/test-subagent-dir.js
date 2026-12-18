/* test-subagent-dir.js: taskDir (lib/agent/subagent-dir.js) finds the directory a spawn_agent task names when `files`
   does not already scope the sub-agent - so a bare `README.md` reads inside it, not at the root.
   Extracted from the module like test-likely-models, with a stubbed `fileMode`. */
import { loadFile } from "std";

const check = (what, ok) => {
  if(!ok) throw new Error(`test-subagent-dir: ${what}`);
};

const src = loadFile("lib/agent/subagent-dir.js");
check("subagent-dir.js found", !!src);

const extract = name => {
  const at = src.indexOf(`function ${name}(`);
  check(`${name} found`, at > 0);
  let i = src.indexOf("{", at),
    depth = 0,
    end = -1;
  for(let j = i; j < src.length; j++) {
    if(src[j] === "{") depth++;
    else if(src[j] === "}") {
      depth--;
      if(!depth) {
        end = j + 1;
        break;
      }
    }
  }
  check(`${name} body found`, end > i);
  return src.slice(at, end);
};

/* the directories that exist under the session root */
const DIRS = new Set(["/home/u/src/aurora-synth", "/home/u/src/physical-modelling", "/home/u/src", "/home/u/src/lib", "/home/u/src/web", "/home/u/cache/sessions"]);

const sandbox = {
  S_IFDIR: 0o40000,
  /* expandHome from lib/paths.js - stubbed: only `~` forms matter here */
  expandHome: p => (p.startsWith("~/") ? `/home/u/${p.slice(2)}` : p),
  /* the real one stats: directories from DIRS, everything else not-found */
  fileMode: p => (DIRS.has(p) ? 0o40000 : 0),
};

/* `new Function` keeps the extracted source from binding the test's own identifiers */
const NAMES = Object.keys(sandbox);
const make = new Function(...NAMES, `${extract("taskDir")}\n${extract("subAgentDir")}\nreturn { taskDir, subAgentDir };`);
const { taskDir, subAgentDir } = make(...Object.values(sandbox));

const root = "/home/u/src";

check("the task names the project directory", taskDir(null, "Summarize the project at aurora-synth", root) === "/home/u/src/aurora-synth");
check("an absolute path in the task", taskDir(null, "Summarize /home/u/src/physical-modelling", root) === "/home/u/src/physical-modelling");
check("a ~/ path in the task", taskDir(null, "Summarize ~/src/aurora-synth", root) === "/home/u/src/aurora-synth");
check("a slash path (relative to the session root)", taskDir(null, "Document the src/lib layout", "/home/u") === "/home/u/src/lib");

/* existing spawn_agent behavior wins: any `files` entry means the task text is not consulted */
check("files win - a directory file", subAgentDir([`aurora-synth`], root) === `/home/u/src/aurora-synth`);
check("files win - the task names a different directory", taskDir([`physical-modelling`], "Summarize aurora-synth", root) === null);
check("files win - even a non-directory file", taskDir(["repl.js"], "Summarize aurora-synth", root) === null);
check("no directory in the task", taskDir(null, "Summarize the project at no-such-dir", root) === null);
check("a non-directory path is not a directory", taskDir(null, "Summarize the project at repl.js in aurora-synth", root) === "/home/u/src/aurora-synth");
check("two directories is ambiguous", taskDir(null, "Compare aurora-synth and physical-modelling", root) === null);
check("a bare word is not a directory reference", taskDir(null, "Summarize the project at aurora", root) === null);
check("a directory outside the root is ignored", taskDir(null, "Document ~/cache/sessions/ in aurora-synth", root) === "/home/u/src/aurora-synth");
check("a directory outside the root alone is null", taskDir(null, "Summarize ~/cache/sessions", root) === null);
check("a root-relative path outside the directory keeps the root", taskDir(null, "Write doc/WEB-UI.md documenting the Web UI in web/ and read web/server.js", root) === null);
check("paths inside the directory still pick it", taskDir(null, "Read web/server.js and web/login.html in web/", root) === "/home/u/src/web");
check("the task with no paths at all", taskDir(null, "Summarize the codebase", root) === null);

console.log("ok");
