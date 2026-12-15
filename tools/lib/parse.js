/* tools/lib/parse.js: the one place that knows where the JS parser lives.
 *
 * Every tool that parses JS runs with bun, not qjsm: bun has a JIT and
 * parsing repl.js with meriyah is several times faster there.
 */

if(typeof process !== "undefined" && process.argv0?.startsWith("qjsm")) {
  console.error("this tool parses JS with meriyah: run it with bun (bun tools/<name>.js ...), not qjsm");
  process.exit(2);
}

export { parse } from "../../../plot-cv/lib/meriyah.js";
