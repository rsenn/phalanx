/* brief-bench.js: times the /brief modes on project roots.
 *
 *   qjsm tools/brief-bench.js [--size N] [--model M] [--skip-condense] ROOT...
 *
 * Modes: condense (buildBrief, refresh), explore, explore+pre3 (the harness
 * reads the 3 top docs first). Prints seconds, rounds, tokens, chars and
 * grounding: backticked path-like tokens of the brief that exist in the
 * project (crude: a brief that uses no backticks scores 0/0 or 0/1).
 * The condense mode takes minutes on a project with many documents.
 */
import { exploreProject } from "../lib/project/explore.js";
import { buildBrief, listFiles } from "../lib/project/project-brief.js";

const args = scriptArgs.slice(1);
let size = 6000;
let model;
let skipCondense = false;
const roots = [];
for(let i = 0; i < args.length; i++) {
  if(args[i] === "--size") size = +args[++i];
  else if(args[i] === "--model") model = args[++i];
  else if(args[i] === "--skip-condense") skipCondense = true;
  else roots.push(args[i]);
}

const ground = async (root, text) => {
  const files = new Set(await listFiles(root));
  const dirs = new Set(
    [...files].flatMap(f => {
      const p = f.split("/");
      return p.slice(0, -1).map((_, i) => p.slice(0, i + 1).join("/"));
    }),
  );
  const toks = [...new Set([...text.matchAll(/`([A-Za-z0-9_.\/-]+)`/g)].map(m => m[1].replace(/\/$/, "")).filter(t => /[.\/]/.test(t)))];
  const ok = toks.filter(t => files.has(t) || dirs.has(t) || [...files].some(f => f.endsWith("/" + t)));
  return `${ok.length}/${toks.length}`;
};

for(const root of roots) {
  console.log("==", root);
  for(const [name, run] of [
    ...(skipCondense
      ? []
      : [
          [
            "condense",
            async () => {
              const r = await buildBrief(root, { size, model, refresh: true });
              return r && { brief: r.brief, rounds: "-", tokens: "?" };
            },
          ],
        ]),
    ["explore", () => exploreProject(root, { size, model, preload: 0 })],
    ["explore+pre3", () => exploreProject(root, { size, model, preload: 3 })],
  ]) {
    const t = Date.now();
    const r = await run();
    const s = ((Date.now() - t) / 1000).toFixed(0);
    console.log(name.padEnd(13), r ? `${s}s rounds=${r.rounds} tok=${r.tokens} chars=${r.brief.length} grounded=${await ground(root, r.brief)}` : `${s}s NULL`);
  }
}
