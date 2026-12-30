#!/usr/bin/env qjsm
/**
 * apply-reply: apply the WRITE_FILE: / PATCH_FILE: blocks of a chat reply that
 * phalanx missed, to the files below the current directory.
 *
 *   qjsm tools/apply-reply.js [--dry-run] [--partial] [--bridge URL] CHAT_URL|FILE
 *
 * A chat URL takes the newest reply with blocks, read through chat-bridge;
 * FILE holds a reply's markdown ('-' for stdin).  All blocks apply, or none;
 * with --partial the files that apply are written and the rest reported.
 */
import * as std from 'std';
import * as os from 'os';
import { planReply, lastBlockReply } from '../lib/planner/apply-reply.js';

const SITES = { 'chat.qwen.ai': 'qwen', 'chat.deepseek.com': 'deepseek', 'gemini.google.com': 'gemini', 'chatgpt.com': 'chatgpt', 'claude.ai': 'claude' };

async function json(url) {
  const r = await fetch(url),
    body = await r.json();

  if(r.status !== 200) throw new Error(`chat-bridge ${r.status}: ${body?.error?.message ?? url}`);
  return body;
}

async function fromChat(url, bridge) {
  const [, host, path] = /^https?:\/\/([^/]+)(\/[^?#]*)/.exec(url),
    site = SITES[host],
    id = path.split('/').filter(Boolean).pop();

  if(!site) throw new Error(`no chat site: ${host}`);

  const conv = await json(`${bridge}/conversations/${id}?model=${site}`),
    text = lastBlockReply((await json(`${bridge}/conversations/${conv.id}/items`)).data);

  if(!text) throw new Error('no reply of this chat has a block');
  return text;
}

const read = path => (os.stat(path)[1] ? null : std.loadFile(path));

function write(path, text) {
  const parts = path.split('/').slice(0, -1);

  for(let i = 1; i <= parts.length; i++) os.mkdir(parts.slice(0, i).join('/'));

  const f = std.open(path, 'w');

  if(!f) throw new Error(`cannot write ${path}`);
  f.puts(text);
  f.close();
}

async function main(args) {
  let dry = false,
    partial = false,
    bridge = 'http://127.0.0.1:8089/v1',
    source = null;

  for(let i = 0; i < args.length; i++)
    if(args[i] === '--dry-run') dry = true;
    else if(args[i] === '--partial') partial = true;
    else if(args[i] === '--bridge') bridge = args[++i];
    else source = args[i];

  if(!source) throw new Error('usage: apply-reply.js [--dry-run] [--partial] [--bridge URL] CHAT_URL|FILE');

  const reply = /^https?:/.test(source) ? await fromChat(source, bridge) : source === '-' ? std.in.readAsString() : std.loadFile(source);

  if(reply == null) throw new Error(`cannot read ${source}`);

  const { files, errors } = planReply(reply, read);

  if(errors.length && !partial) throw new Error(`nothing was written:\n  ${errors.join('\n  ')}`);

  for(const [path, text] of files) {
    console.log(`${dry ? 'would write' : 'wrote'}  ${path}  (${read(path) == null ? 'new, ' : ''}${text.split('\n').length - 1} lines)`);
    if(!dry) write(path, text);
  }

  if(errors.length) throw new Error(`not applied:\n  ${errors.join('\n  ')}`);
}

main(scriptArgs.slice(1)).catch(e => {
  std.err.puts(`apply-reply: ${e.message}\n`);
  std.exit(1);
});
