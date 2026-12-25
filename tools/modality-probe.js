/* modality-probe: caches which gateway models take images and audio in
 * ~/.cache/phalanx/modalities.json (doc/09_MODALITIES.md). By default it
 * reads the dashboard (needs FREELLMAPI_DASHBOARD_TOKEN); --probe also
 * asks multimodal-looking models with a real request (uses quota).
 *
 *   qjsm tools/modality-probe.js [--probe] [--match RE] [--all]
 *                                [--kind image|audio] [--max-tokens N] [--force] [--limit N] [--dry]
 */
import * as std from "std";
import { OpenAIClient } from "../lib/clients/openai-client.js";
import { candidates, probeModels, fromDashboard, loadModalities, saveModalities, KINDS, modalitiesPath } from "../lib/gateway/modalities.js";

const args = scriptArgs.slice(1);
const opt = n => args[args.indexOf(`--${n}`) + 1];
const has = n => args.includes(`--${n}`);
const baseUrl = std.getenv("FREELLMAPI_URL") ?? "http://localhost:3001/v1";

async function main() {
  const client = new OpenAIClient({ baseUrl, apiKeyEnv: "FREELLMAPI_KEY", timeoutSecs: 60 });
  const models = (await client.fetchJSON(`${baseUrl}/models`)).data ?? [];
  let ids = candidates(models, { match: has("match") ? new RegExp(opt("match"), "i") : undefined, all: has("all") });
  if(has("limit")) ids = ids.slice(0, +opt("limit"));
  const kinds = has("kind") ? [opt("kind")] : ["audio"];
  const origin = baseUrl.replace(/\/v1$/, "");
  const token = std.getenv("FREELLMAPI_DASHBOARD_TOKEN");
  const cache = loadModalities();
  if(token) {
    const get = p => client.fetchJSON(`${origin}${p}`, { token });
    const [models, media, embeddings, decisions, engines, fusion] = await Promise.all(
      ["/api/models", "/api/media", "/api/embeddings", "/api/decisions/models", "/api/search/engines", "/api/settings/fusion"].map(p => get(p).catch(() => null)),
    );
    cache.declared = fromDashboard(models, media, { embeddings, decisions, engines, fusion });
    saveModalities(cache);
    const d = cache.declared;
    console.log(
      `dashboard: ${Object.entries(d)
        .filter(([, v]) => Array.isArray(v))
        .map(([k, v]) => `${v.length} ${k}`)
        .join(", ")}`,
    );
  } else console.log("no FREELLMAPI_DASHBOARD_TOKEN: dashboard skipped");
  if(!has("probe")) return;

  console.log(`${ids.length} candidates x ${kinds.join(", ")}`);
  if(has("dry")) {
    console.log(ids.join("\n"));
    return;
  }

  await probeModels({
    client,
    baseUrl,
    ids,
    cache,
    kinds,
    force: has("force"),
    maxTokens: +opt("max-tokens") || undefined,
    onResult: (id, kind, v) => {
      console.log(`${id.padEnd(44)} ${kind.padEnd(6)} ${v === "cached" ? "cached" : v === null ? "unknown (retry later)" : (v.ok ? "YES" : v.dropped ? "dropped" : "no") + `  via ${v.route ?? "?"}, max_tokens ${v.maxTokens ?? "none"}${v.note ? `  ${v.note}` : ""}`}`);
      if(v && v !== "cached") saveModalities(cache);
    },
  });
  saveModalities(cache);
  console.log(`saved ${modalitiesPath()}`);
}

main().then(
  () => std.exit(0),
  e => {
    console.log(`modality-probe: ${e.message}`);
    std.exit(1);
  },
);
