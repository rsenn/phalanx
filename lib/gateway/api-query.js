/* the text of `/gateway api [MODEL] [curl|fetch]`: a provider's own API for
 * a model, pure over the gateway's key data.
 *
 *   string[]  words    what followed the verb
 *   object    data     { keys, chain, catalog } (loadKeyData)
 *   Function  idOf     displayName -> catalog id (groupId)
 *   string    current  the model used when none is named
 *
 *   returns  the text, or a line starting with `error:`
 */
import { allowsMask, lookup, parseDesignator } from './designator.js';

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
function requests(platform, base, model) {
  const root = base.replace(/\/+$/, '');
  if(platform === 'google')
    return {
      auth: ['x-goog-api-key', ''],
      chat: { url: `${root}/models/${model}:generateContent`, body: { contents: [{ parts: [{ text: HELLO }] }] } },
      models: `${root}/models`,
    };
  return {
    auth: ['Authorization', 'Bearer '],
    chat: { url: `${root}/chat/completions`, body: { model, messages: [{ role: 'user', content: HELLO }] } },
    models: `${root}/models`,
  };
}

/* headers as [name, value, variable]: the value ends in the variable */
function headersOf(platform, keyless, [name, prefix], post) {
  return [
    ...(keyless ? [] : [[name, prefix, envName(platform)]]),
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
      if(out.some(t => t.provider === row.provider && t.base === (key.apiUrl ?? null))) continue;
      out.push({ provider: row.provider, model: row.modelId, base: key.apiUrl ?? null, keyless: !!key.keyless, usable: row.keyIds.length > 0 });
    }
  }
  return out.sort((a, b) => !a.base - !b.base || b.usable - a.usable);
}

export function apiText(words, data, idOf, current) {
  const format = words.includes('fetch') ? 'fetch' : 'curl';
  const arg = words.find(w => w !== 'curl' && w !== 'fetch') ?? current;
  if(!arg) return 'error: usage: /gateway api [MODEL|PROVIDER/MODEL] [curl|fetch]';

  const providers = new Set([...data.chain.map(r => r.platform), ...data.keys.map(k => k.platform)]);
  const d = parseDesignator(arg, { providers });
  const bad = allowsMask(d, 'lookup');
  if(bad) return `error: ${bad}`;
  if(d.route) return `error: ${d.route} is a route, name the model behind it (/gateway api PROVIDER/MODEL)`;

  const [first, ...others] = targets(lookup(d, data, idOf), data.keys);
  if(!first) return `error: ${arg}: no provider row serves it (/gateway models lists the catalog)`;
  if(!first.base) return `error: ${arg}: the gateway names no API URL for ${first.provider}`;

  const { auth, chat, models } = requests(first.provider, first.base, first.model);
  const write = format === 'fetch' ? fetchCall : curl;
  const post = headersOf(first.provider, first.keyless, auth, true);

  return [
    `${first.provider}/${first.model}`,
    `API URL: ${first.base}`,
    `headers:`,
    ...post.map(([name, value, variable]) => `  ${name}: ${value}${variable ? `$${variable}` : ''}`),
    first.keyless ? `key: none needed` : `key: export ${envName(first.provider)}=... (your ${first.provider} key; the gateway does not give it out)`,
    ``,
    `# completion`,
    write(chat.url, post, chat.body),
    ``,
    `# the provider's model list`,
    write(models, headersOf(first.provider, first.keyless, auth, false), null),
    ...(others.length ? ['', 'also served by (/gateway api PROVIDER/MODEL):', ...others.map(o => `  ${o.provider}/${o.model}  ${o.base ?? '(no URL)'}`)] : []),
  ].join('\n');
}
