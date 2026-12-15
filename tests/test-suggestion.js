/* test-suggestion.js: the prompt a yield_control offers is a dark grey proposal while the line is empty: Tab takes it,
   typing or a submit drops it. Headless: the Tui draws into a file. */
import { open, loadFile } from "std";
import { ChatREPL } from "../lib/tui/chat-repl.js";
import { Tui } from "../lib/tui/tui.js";

const readFile = f => loadFile(f) ?? "";

const check = (what, ok) => {
  if(!ok) throw new Error(`test-suggestion: ${what}`);
};

const path = `${process.env.TMPDIR ?? "/tmp"}/phalanx-test-suggestion-${Date.now()}.out`;
const repl = new ChatREPL(
  "m",
  () => {},
  "/tmp",
  () => false,
  `${path}.hist`,
);
const tui = new Tui({ status: () => "status", out: open(path, "w"), mouse: false });
tui.start();
repl.tui = tui;

repl.setPrefill("cover 5 more\nprojects");
check("drawn on the empty line at once", readFile(path).includes("cover 5 more projects"));
check("the line stays empty", repl.cmd === "");
check("shown as ghost, newline made a space", repl.ghost() === "cover 5 more projects");

repl.handleKey("\t");
check("Tab takes it", repl.cmd === "cover 5 more projects" && repl.cursorPos === repl.cmd.length);
check("and it is gone", repl.ghost() === "");

repl.cmd = "";
repl.cursorPos = 0;
repl.setPrefill("again");
repl.cmd = "x";
repl.cursorPos = 1;
check("typed text hides it", repl.ghost() === "");

console.log("test-suggestion: ok");
