/* project-brief.js: /brief as a command, with files in and out.
 *
 *   qjsm tools/project-brief.js [options] INPUT... [SIZE]
 *
 * MODE    --mode ingest   (default) the harness reads the docs upfront
 *                         and the model only condenses them
 *         --mode explore  the model calls read-only tools and explores
 *                         the directory itself (/brief explore); needs a
 *                         directory. --explore, --ingest are shorthands
 *
 * INPUT   a directory      the project: its docs and a tree (/brief)
 *         a file           a text that names doc files (/brief from FILE)
 *         -                the same, read from stdin
 *         --docs           the files are the docs themselves
 *
 * SIZE      characters of brief (a bare number, or --size N, or
 *           --ctx TOKENS for the size /brief picks for that window)
 * model     --model M (default HANDOFF_MODEL)  --host H  --port P
 * refs      --depth N  levels of references to follow (default 1)
 * out       --out FILE  '-' is stdout (default), 'auto' is
 *           <YYYY-MM-DD-HHMMSS>-brief.txt here (as /brief save)
 *           --format text|md|json  --append  --store (also make it the
 *           project's last brief, so /brief show and save find it)
 *           --last  print the project's stored brief, build nothing
 * state     --state FILE  every finished step is kept there and a rerun
 *           continues; 'auto' picks a file in the config directory;
 *           --fresh ignores what the file holds
 * noise     verbose on stderr by default; -q quiet, -v adds the model's
 *           retries
 *
 * Exit: 0 done, 1 the model failed (state is kept), 2 bad usage.
 */
import { loadFile, out as stdout, err as stderr, in as stdin, exit } from "std";
import { stat, getcwd, remove, S_IFDIR, S_IFMT } from "quickjs:os";
import { OllamaClient } from "../lib/clients/ollama-client.js";
import { HANDOFF_MODEL } from "../lib/failover/handoff.js";
import { configDir, writeConfigFile } from "../lib/config.js";
import { expandHome } from "../lib/paths.js";
import { collectRefs } from "../lib/project/brief-from.js";
import { briefSize, condense, lastBrief, listFiles, pickDocs, renderTree, storeBrief } from "../lib/project/project-brief.js";
import { exploreProject } from "../lib/project/explore.js";

const READ_CHARS = 250000;

/* a short string for a state key */
const hash = s => {
  let h = 5381;
  for(let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

const isDir = p => {
  const [st] = stat(p);
  return !!st && (st.mode & S_IFMT) === S_IFDIR;
};

/* the state file: { steps: { KEY: { text, at, secs } } }, saved after
 * every finished step, so an interrupted run loses at most one call */
export function openState(path, { fresh = false } = {}) {
  let data = { steps: {} };
  if(path && !fresh) {
    try {
      data = JSON.parse(loadFile(path)) ?? data;
      data.steps ??= {};
    } catch(e) {}
  }

  return {
    path,
    size: Object.keys(data.steps).length,
    get: key => data.steps[key]?.text ?? null,
    put(key, text, secs) {
      data.steps[key] = { text, at: Date.now(), secs };
      if(path) writeConfigFile(path, JSON.stringify(data));
    },
  };
}

/**
 * condenses the docs into one brief, step by step, resumable
 *
 *   Array   docs    { name, text } in reading order
 *   number  size    characters of brief
 *   object  client  anything with chatStream (an OllamaClient)
 *   object  state   from openState; its steps are reused when the key fits
 *   object  tree    { text } the rendered layout, or null (project mode)
 *   string  head    first line of the brief
 *   string  mode    'project' (shares of the size by count) or 'from' (by sqrt of length)
 *   function log    (line) one line per event
 *
 *   returns  { brief, files, steps, kept } or null when the model fails
 */
export async function condenseDocs({ docs, size, client, state, tree = null, head, mode = "from", log = () => {}, onError = () => {} }) {
  const budget = tree ? size - tree.length : size;
  const weight = docs.map(d => Math.sqrt(d.text.length));
  const wsum = weight.reduce((a, b) => a + b, 0) || 1;
  const model = client.model;
  const sections = [];
  const stats = { steps: 0, kept: 0, short: 0 };

  /* one model step: from the state when its key fits, else run and save */
  const step = async (what, key, fn) => {
    const known = state.get(key);
    if(known !== null) {
      stats.kept++;
      log(`${what}: kept from the state`);
      return known;
    }

    const t = Date.now();
    const text = await fn();
    if(text === null) throw new Error("the model sent an empty reply");
    const secs = (Date.now() - t) / 1000;
    state.put(key, text, secs);
    stats.steps++;
    log(`${what}: ${text.length} chars in ${secs.toFixed(1)}s`);
    return text;
  };

  try {
    for(const [i, d] of docs.entries()) {
      const each = mode === "project" ? Math.max(250, Math.min(2500, Math.round((budget * 1.6) / Math.max(1, docs.length)))) : Math.max(600, Math.round((size * weight[i]) / wsum));
      const tag = `[${i + 1}/${docs.length}] ${d.name}`;

      if(d.text.length <= each * 1.3) {
        stats.short++;
        log(`${tag}: ${d.text.length} chars, short, kept as is`);
        sections.push(`## ${d.name}\n${d.text}`);
        continue;
      }

      log(`${tag}: ${d.text.length} -> ~${each} chars`);
      const key = `doc|${model}|${each}|${d.name}|${d.text.length}|${hash(d.text)}`;
      const s = await step(`  ${d.name}`, key, () => condense(client, d.text, each, `file ${d.name}`, l => log(`  ${l}`)));
      sections.push(`## ${d.name}\n${s}`);
    }

    let body = sections.join("\n\n");
    const limit = mode === "project" ? budget : size * 1.5;

    if(body.length > limit) {
      log(`[all] ${sections.length} documents together: ${body.length} -> ${Math.round(limit)} chars`);
      const key = `all|${model}|${Math.round(limit)}|${body.length}|${hash(body)}`;
      body = await step("  together", key, () => condense(client, body, Math.round(limit), "set of documents (each starts with ## FILENAME, keep those headings)", l => log(`  ${l}`)));

      /* still over: every document gets an equal cut, none lost to the end */
      if(mode === "project" && body.length > budget * 1.25) {
        const per = Math.floor(budget / sections.length);
        body = sections.map(x => (x.length > per ? `${x.slice(0, per).trimEnd()}\n...` : x)).join("\n\n");
        log(`[all] still over: ${sections.length} equal cuts of ${per} chars`);
      }
    }

    const brief = tree ? `${head}\n\nLayout:\n${tree}\n\n${body}` : `${head}\n\n${body}`;
    return { brief, files: docs.length, ...stats };
  } catch(e) {
    onError(e);
    return null;
  }
}

const USAGE = "usage: qjsm tools/project-brief.js [options] DIR|FILE|- [SIZE]   (see the header of the script)";

/** the options of `argv`; throws a usage error as a string */
export function parseArgs(argv) {
  const o = { inputs: [], format: "text", depth: 1, model: HANDOFF_MODEL, host: "localhost", port: 11434, verbose: 1 };
  const val = (a, i) => {
    const eq = a.indexOf("=");
    if(eq > 0) return [a.slice(eq + 1), i];
    if(i + 1 >= argv.length) throw `${a} needs a value`;
    return [argv[i + 1], i + 1];
  };

  for(let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.split("=")[0] : a;
    let v;
    switch (name) {
      case "--size":
      case "-s":
        [v, i] = val(a, i);
        o.size = +v;
        break;
      case "--ctx":
        [v, i] = val(a, i);
        o.size = briefSize(+v);
        break;
      case "--model":
      case "-m":
        [v, i] = val(a, i);
        o.model = v;
        break;
      case "--host":
        [v, i] = val(a, i);
        o.host = v;
        break;
      case "--port":
        [v, i] = val(a, i);
        o.port = +v;
        break;
      case "--depth":
        [v, i] = val(a, i);
        o.depth = +v;
        break;
      case "--out":
      case "-o":
        [v, i] = val(a, i);
        o.out = v;
        break;
      case "--format":
        [v, i] = val(a, i);
        o.format = v;
        break;
      case "--state":
        [v, i] = val(a, i);
        o.state = v;
        break;
      case "--append":
        o.append = true;
        break;
      case "--store":
        o.store = true;
        break;
      case "--last":
        o.last = true;
        break;
      case "--docs":
        o.docs = true;
        break;
      case "--explore":
        o.mode = "explore";
        break;
      case "--ingest":
        o.mode = "ingest";
        break;
      case "--mode":
        [v, i] = val(a, i);
        o.mode = v;
        break;
      case "--fresh":
        o.fresh = true;
        break;
      case "-q":
      case "--quiet":
        o.verbose = 0;
        break;
      case "-v":
      case "--verbose":
        o.verbose = 2;
        break;
      case "-h":
      case "--help":
        o.help = true;
        break;
      default:
        if(/^\d+$/.test(a)) o.size = +a;
        else if(a.startsWith("-") && a !== "-") throw `unknown option ${a}`;
        else o.inputs.push(a);
    }
  }

  o.mode ??= "ingest";
  if(!["ingest", "explore"].includes(o.mode)) throw `--mode is ingest or explore, not ${o.mode}`;
  if(!["text", "md", "json"].includes(o.format)) throw `--format is text, md or json, not ${o.format}`;
  if(o.size !== undefined && !(o.size >= 200)) throw `the size is characters, 200 or more, not ${o.size}`;
  if(!o.help && !o.inputs.length) throw "no input: a directory, a file or - (stdin)";
  return o;
}

const stamp = () => new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");

/* the output text for a format */
export function render(r, format) {
  if(format === "json") return `${JSON.stringify(r, null, 2)}\n`;
  if(format === "md") return `# ${r.brief.split("\n")[0]}\n\n${r.brief.split("\n").slice(1).join("\n").trim()}\n\n---\n${r.chars} chars by ${r.by}, ${r.at}\n`;
  return `${r.brief}\n`;
}

function writeOut(path, text, append) {
  if(path === "-") return void stdout.puts(text);

  const abs = path.startsWith("/") ? path : `${getcwd()[0]}/${path}`;
  const old = append ? (loadFile(abs) ?? "") : "";
  if(!writeConfigFile(abs, old + (old && !old.endsWith("\n") ? "\n" : "") + text)) throw `cannot write ${abs}`;
  return abs;
}

async function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch(e) {
    stderr.puts(`error: ${e}\n${USAGE}\n`);
    return 2;
  }
  if(o.help) {
    stdout.puts(`${loadFile(scriptArgs[0]).split("*/")[0]}*/\n`);
    return 0;
  }

  const log = l => o.verbose && stderr.puts(`${l}\n`);
  const dirs = o.inputs.filter(p => p !== "-" && isDir(expandHome(p)));
  const files = o.inputs.filter(p => !dirs.includes(p));
  if(dirs.length > 1 || (dirs.length && files.length)) {
    stderr.puts(`error: one directory, or files; not both\n${USAGE}\n`);
    return 2;
  }

  const root = dirs.length ? expandHome(dirs[0]).replace(/(.)\/$/, "$1") : null;
  const t0 = Date.now();
  const mode = o.mode === "explore" ? "explore" : root ? "project" : "from";
  if(o.mode === "explore" && !root) {
    stderr.puts("error: --mode explore needs a directory\n");
    return 2;
  }

  let stdinFile = null;
  let r = null;
  let missing = [];
  let inputs = o.inputs;

  if(o.last) {
    if(!root) {
      stderr.puts("error: --last needs a directory\n");
      return 2;
    }
    const last = lastBrief(root);
    if(!last) {
      stderr.puts("no brief yet for that project\n");
      return 1;
    }
    r = { brief: last.brief, by: last.by, files: null };
    log(`stored brief of ${root}: ${last.brief.length} chars by ${last.by}`);
  } else {
    const size = o.size ?? 6000;
    const statePath =
      o.state === "auto" ? `${configDir()}/brief-state-${hash(JSON.stringify([mode, o.inputs.map(expandHome), size, o.model, o.depth, o.docs]))}.json` : o.state ? expandHome(o.state) : null;
    const state = openState(statePath, { fresh: o.fresh });
    log(`brief: ${mode} of ${o.inputs.join(", ")}; ${size} chars; ${o.model}@${o.host}:${o.port}`);
    if(statePath) log(`state: ${statePath} (${state.size} steps${o.fresh ? ", ignored: --fresh" : ""})`);

    const client = new OllamaClient({
      host: o.host,
      port: o.port,
      model: o.model,
      think: false,
      numCtx: mode === "explore" ? 16384 : 8192,
      temperature: 0.2,
      timeoutSecs: mode === "explore" ? 240 : 180,
    });
    let error = null;
    const onError = e => (error = e);

    try {
      if(mode === "explore") {
        /* one round trip of tools is not resumable in the middle; the result is */
        const key = `explore|${o.model}|${size}|${root}`;
        const known = state.get(key);
        if(known) {
          r = JSON.parse(known);
          log("explore: kept from the state");
        } else {
          const x = await exploreProject(root, {
            size,
            model: o.model,
            host: o.host,
            port: o.port,
            client: undefined,
            onProgress: l => o.verbose > 1 && log(`  ${l}`),
            onStep: ev => ev.type === "begin" && log(`  ${ev.text}`),
          });
          if(x) {
            r = { brief: x.brief, files: x.reads, rounds: x.rounds, tokens: x.tokens };
            state.put(key, JSON.stringify(r), (Date.now() - t0) / 1000);
          }
        }
      } else {
        let docs;
        let tree = null;
        let head;

        if(root) {
          const paths = await listFiles(root);
          const picked = pickDocs(paths);
          tree = renderTree(paths, Math.round(size * 0.3));
          docs = picked.map(p => ({ name: p, text: (loadFile(`${root}/${p}`) ?? "").slice(0, 40000).trim() }));
          head = `Project brief (condensed by ${o.model} from ${docs.length} documents; read the real files for detail)`;
          log(`project: ${paths.length} files, ${docs.length} documents, layout ${tree.length} chars`);
        } else {
          let from = files.filter(f => f !== "-").map(expandHome);
          if(files.includes("-")) {
            /* a pipe is not a regular file, loadFile cannot read it: through a temp file */
            stdinFile = `${configDir()}/stdin-${Date.now()}.tmp`;
            writeConfigFile(stdinFile, stdin.readAsString());
            from.push(stdinFile);
          }

          let paths = [];
          if(o.docs) paths = from.filter(f => loadFile(f) !== null);
          else
            for(const f of from) {
              const c = collectRefs(f, { depth: o.depth, cwd: getcwd()[0] });
              paths.push(...c.paths.filter(p => !paths.includes(p)));
              missing.push(...c.missing);
            }

          if(o.docs) missing = from.filter(f => !paths.includes(f));
          if(!paths.length) {
            stderr.puts(`error: ${o.inputs.join(", ")} names no readable doc files${missing.length ? ` (not found or not a doc: ${missing.slice(0, 8).join(", ")})` : ""}\n`);
            return 1;
          }

          docs = paths.map(p => ({ name: p, text: (loadFile(p) ?? "").slice(0, READ_CHARS).trim() })).filter(d => d.text);
          const src = from.map(f => (f === stdinFile ? "standard input" : f)).join(", ");
          head = o.docs
            ? `Brief of ${docs.length} documents (condensed by ${o.model}; read the real files for detail)`
            : `Brief of the ${docs.length} documents named in ${src} (condensed by ${o.model}; read the real files for detail)`;
          log(`from: ${docs.length} documents${missing.length ? `, ${missing.length} not found or not a doc` : ""}`);
          if(o.verbose > 1) for(const m of missing) log(`  missing: ${m}`);
        }

        const c = await condenseDocs({ docs, size, client, state, tree, head, mode: root ? "project" : "from", log, onError });
        if(c) r = { brief: c.brief, files: c.files, steps: c.steps, kept: c.kept };
      }
    } catch(e) {
      error = e;
    } finally {
      if(stdinFile) remove(stdinFile);
      client.destroy();
    }

    if(!r) {
      stderr.puts(
        `error: ${o.model} failed${
          error
            ? `: ${String(error.message ?? error)
                .split("\n")[0]
                .slice(0, 200)}`
            : ""
        }\n`,
      );
      if(statePath) stderr.puts(`the finished steps are in ${statePath}: run again to continue\n`);
      return 1;
    }
  }

  const res = {
    brief: r.brief,
    chars: r.brief.length,
    by: r.by ?? o.model,
    mode,
    inputs,
    files: r.files,
    missing,
    seconds: +((Date.now() - t0) / 1000).toFixed(1),
    at: new Date().toISOString(),
    size: o.size ?? null,
  };
  if(o.store && root) {
    storeBrief(root, r.brief, res.by);
    log("stored as the last brief of the project (/brief show finds it)");
  }

  const dest = o.out === "auto" ? `${stamp()}-brief.${o.format === "json" ? "json" : o.format === "md" ? "md" : "txt"}` : (o.out ?? "-");
  const written = writeOut(dest, render(res, o.format), o.append);
  log(`${written ? `saved to ${written}` : "written to stdout"}: ${res.chars} chars in ${res.seconds}s`);
  return 0;
}

/* run only when started as the script, not when a test imports it */
if(/project-brief\.js$/.test(scriptArgs[0] ?? "")) {
  main(scriptArgs.slice(1)).then(
    c => exit(c ?? 0),
    e => {
      stderr.puts(`error: ${e?.message ?? e}\n`);
      exit(1);
    },
  );
}
