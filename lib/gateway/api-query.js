/* a provider's own API for a model, pure: the text of `/gateway api` and
 * `/model api`, and the provider row behind a gateway model.
 *
 *   string[]  words    what followed the verb
 *   object    data     { keys, chain, catalog } (loadKeyData)
 *   Function  idOf     displayName -> catalog id (groupId)
 *   string    current  the model used when none is named
 *
 *   returns  the text, or a line starting with `error:`
 */
import { allowsMask, lookup, parseDesignator } from './designator.js';
import { userMessage } from '../data/message.js';

/* headers a provider wants beyond the key; the gateway's API does not list
   them */
const EXTRA_HEADERS = {
  opencode: { 'x-opencode-session': '00000000-0000-4000-8000-000000000000' },
  routeway: { 'User-Agent': 'Mozilla/5.0' },
  navy: { 'User-Agent': 'Mozilla/5.0' },
};

const HELLO = 'Say hello.';

export const envName = platform => `${platform.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;

/* the two requests of a provider: { auth, chat: { url, body }, models } */
function requests(dialect, base, model) {
  const root = base.replace(/\/+$/, '');
  if(dialect === 'ollama')
    return {
      auth: null,
      chat: { url: `${root}/api/chat`, body: { model, stream: false, messages: [userMessage(HELLO)] } },
      models: `${root}/api/tags`,
    };
  if(dialect === 'google')
    return {
      auth: ['x-goog-api-key', ''],
      chat: { url: `${root}/models/${model}:generateContent`, body: { contents: [{ parts: [{ text: HELLO }] }] } },
      models: `${root}/models`,
    };
  return {
    auth: ['Authorization', 'Bearer '],
    chat: { url: `${root}/chat/completions`, body: { model, messages: [userMessage(HELLO)] } },
    models: `${root}/models`,
  };
}

/* headers as [name, value, variable]: the value ends in the variable */
function headersOf({ platform, variable = envName(platform), keyless }, auth, post) {
  return [
    ...(keyless || !auth ? [] : [[auth[0], auth[1], variable]]),
    ...(post ? [['Content-Type', 'application/json']] : []),
    ...Object.entries(EXTRA_HEADERS[platform] ?? {}),
  ];
}

const sh = s => `'${s.replace(/'/g, `'\\''`)}'`;

function curl(url, headers, body) {
  const lines = [`curl -sS ${sh(url)}`];
  for(const [name, value, variable] of headers) lines.push(variable ? `-H "${name}: ${value}$${variable}"` : `-H ${sh(`${name}: ${value}`)}`);
  if(body) lines.push(`-d ${sh(JSON.stringify(body))}`);
  return lines.join(' \\\n  ');
}

function fetchCall(url, headers, body) {
  const fields = headers.map(([name, value, variable]) => `    ${JSON.stringify(name)}: ${variable ? `\`${value}\${process.env.${variable}}\`` : JSON.stringify(value)},`);
  return [
    `const res = await fetch(${JSON.stringify(url)}, {`,
    ...(body ? [`  method: "POST",`] : []),
    `  headers: {`,
    ...fields,
    `  },`,
    ...(body ? [`  body: JSON.stringify(${JSON.stringify(body)}),`] : []),
    `});`,
    `console.log(res.status, await res.json());`,
  ].join('\n');
}

/* one entry per provider and URL, those with an enabled key first */
function targets(rows, keys) {
  const out = [];
  for(const row of rows) {
    const own = keys.filter(k => k.platform === row.provider && (!row.keyIds.length || row.keyIds.includes(k.id)));
    for(const key of own.length ? own : [{}]) {
      if(out.some(t => t.platform === row.provider && t.base === (key.apiUrl ?? null))) continue;
      out.push({ platform: row.provider, model: row.modelId, base: key.apiUrl ?? null, keyId: key.id, keyless: !!key.keyless, usable: row.keyIds.length > 0 });
    }
  }
  return out.sort((a, b) => !a.base - !b.base || b.usable - a.usable);
}

/* the text for one provider.
 *
 *   object  t       platform, model, base, keyless, variable, dialect
 *   string  format  "curl" or "fetch"
 */
export function providerApi(t, format = 'curl') {
  const { auth, chat, models } = requests(t.dialect ?? (t.platform === 'google' ? 'google' : 'openai'), t.base, t.model);
  const write = format === 'fetch' ? fetchCall : curl;
  const post = headersOf(t, auth, true);
  const variable = t.variable ?? envName(t.platform);

  return [
    `${t.platform}/${t.model}`,
    `API URL: ${t.base}`,
    `headers:`,
    ...post.map(([name, value, v]) => `  ${name}: ${value}${v ? `$${v}` : ''}`),
    t.keyless || !auth ? `key: none needed` : `key: export ${variable}=... (your ${t.platform} key; it is not printed)`,
    ``,
    `# completion`,
    write(chat.url, post, chat.body),
    ``,
    `# the provider's model list`,
    write(models, headersOf(t, auth, false), null),
  ].join('\n');
}

/* the provider rows behind a gateway model: { first, others } or { error } */
export function findTarget(arg, data, idOf) {
  const providers = new Set([...data.chain.map(r => r.platform), ...data.keys.map(k => k.platform)]);
  /* the session's own name of a gateway model carries the gateway */
  const d = parseDesignator(arg.replace(/^freellm\//, ''), { providers });
  const bad = allowsMask(d, 'lookup');
  if(bad) return { error: bad };
  if(d.route) return { error: `${d.route} is a route, name the model behind it (PROVIDER/MODEL)` };

  const [first, ...others] = targets(lookup(d, data, idOf), data.keys);
  if(!first) return { error: `${arg}: no provider row serves it (/gateway models lists the catalog)` };
  if(!first.base) return { error: `${arg}: the gateway names no API URL for ${first.platform}` };
  return { first, others };
}

/* the words after `api`: { arg, format } */
export function apiWords(words) {
  return { format: words.includes('fetch') ? 'fetch' : 'curl', arg: words.find(w => w !== 'curl' && w !== 'fetch') };
}

export function apiText(words, data, idOf, current) {
  const { format, arg = current } = apiWords(words);
  if(!arg) return 'error: usage: /gateway api [MODEL|PROVIDER/MODEL] [curl|fetch]';

  const { first, others, error } = findTarget(arg, data, idOf);
  if(error) return `error: ${error}`;

  return [providerApi(first, format), ...(others.length ? ['', 'also served by (/gateway api PROVIDER/MODEL):', ...others.map(o => `  ${o.platform}/${o.model}  ${o.base ?? '(no URL)'}`)] : [])].join('\n');
}
