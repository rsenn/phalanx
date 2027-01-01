/**
 * A tiny, dedicated Ollama `/api/chat` client built directly on the
 * `httpClient` protocol adapter (`lib/lws/protocols.js`) - the same
 * adapter `fetch()` (`lib/fetch.js`) is built on, but with its own
 * `LWSContext`. Each request opens its own fresh HTTP/1.1 connection to
 * the local Ollama server rather than a kept-alive `LCCSCF_PIPELINE`
 * connection reused across turns - libwebsockets never promotes a second
 * h1 client request queued onto an already-idle pipelined connection (see
 * BUGS: h1-late-queued-pipeline-never-promoted), and any real, human-
 * paced pause between REPL turns is enough to land in that broken path,
 * so reconnecting per turn is the only reliable option until that's
 * fixed upstream.
 *
 * Mirrors the connect/established/error wiring `fetch()` uses internally
 * (see lib/fetch.js) - a `#pending`/`settled` handoff between
 * `adapter.connect()` and the adapter's `established`/`error` hooks - just
 * narrowed to one fixed JSON endpoint instead of being a general-purpose
 * fetch() replacement.
 *
 * chat() sends `stream: false` and returns the complete reply in one go;
 * chatStream() sends `stream: true` and reads Ollama's newline-delimited
 * JSON response incrementally as it arrives on the wire - no child process
 * or second connection needed, since the response body is a real
 * ReadableStream already (see chatStream()'s own comment below).
 *
 * `messages`/`options`/return value follow this project's shared message
 * and tool-use format (documented in `../../doc/17_ARCHITECTURE.md` section 8) - `#toMessages()`/
 * `#toTools()`/`#toResult()` convert it natively into Ollama's own
 * `messages`/`tools`/`message.tool_calls` wire shape and back.
 */

import createContext from 'lws/context.js';
import { httpClient } from 'lws/protocols.js';
import { toString } from 'lws.so';
import { WireLogger } from '../wire/wire-log.js';
import { debugLogPath } from '../session/session-cache.js';
import { liveAttachments, ollamaImages } from '../attach/attachments.js';
import { METADATA_TIMEOUT_MS } from './timeouts.js';
import { estimateCost } from './pricing.js';
import { exit, getenv, getenviron, loadFile, open as fopen, popen, out as stdout, err as stderr } from 'std';
import { skippedModels } from '../gateway/state.js';
import { userMessage } from '../data/message.js';

/* lws's own default (15s, see wsi-timeout.c/context.c) for how long a
   client connection may sit waiting on e.g. the server's reply before lws
   gives up on it and reports "Timed out waiting server reply" - too short
   for Ollama, which can easily take well over a minute to cold-load a
   multi-GB model into memory before it can answer the first /api/chat
   call, and longer still for a large model, a long prompt, or a slow/
   CPU-only box. Overridable via `timeoutSecs` for tests/tuning. */
const DEFAULT_TIMEOUT_SECS = 15 * 60;

/* Every request payload and raw response, appended here when debug mode
   is on (`-x`/`--debug`, repl.js, or the `DEBUG` env var - either enables
   it). See lib/logger.js's own doc comment. Mirrors GeminiClient's/
   OpenAIClient's own static naming (gemini-repl-debug.log/openai-repl-
   debug.log) - this used to be `scriptArgs[0] + '.log'` (i.e. "repl.js.log"
   in practice), which matched neither its sibling clients nor what
   README.md documents for this exact file. */
/* Ollama's own default is 4096 - far too small for tool-using coding
   sessions; qwen3.5:4b supports 256k, 16k keeps the KV cache modest. */
const DEFAULT_NUM_CTX = 16384;
/* Low: tool calls and exact-text edits want repeatable output, not variety
   (a 4B model at the default 0.8 mangles anchors and copies wrongly). */
const DEFAULT_TEMPERATURE = 0.2;
/* the debug log: lib/session/session-cache.js debugLogPath() */

/** the token counts of Ollama's final (done) object -> this project's usage record, undefined when it carries none */
export function ollamaUsage(data) {
  const prompt = data?.prompt_eval_count;
  const completion = data?.eval_count;
  if(prompt == null && completion == null) return undefined;
  return { prompt, completion, total: (prompt ?? 0) + (completion ?? 0) };
}

export class OllamaClient {
  /** called with the request's metadata (requested, model, ms, usage) once it is answered, like OpenAIClient#onMeta */
  onMeta = null;

  /** called by chat() with the exact request and reply objects: ('request' | 'response', data) */
  onRaw = null;
  #ctx;
  #adapter;
  /** req (the Request from #adapter.connect()) -> the {resolve, reject} of
      the promise #post() is currently awaiting for it - a plain Map, not
      a WeakMap, so a connection-level failure that lws can't attribute to
      any particular req (see #reject() below) can still walk every
      outstanding one instead of silently going nowhere. */
  #settled = new Map();

  /* every request from connect to the end of its body, streaming included: abort() reaches the ones past the first byte too */
  #live = new Set();
  #liveOf = new WeakMap();
  #logger;
  #timeoutSecs;
  #tui = null;

  /**
   * @param {object} opts
   * @param {string} [opts.host]  Ollama server hostname
   * @param {number} [opts.port]  Ollama server port
   * @param {string} opts.model   model name, e.g. "qwen2.5-coder"
   * @param {number} [opts.timeoutSecs] how long a request may wait before
   *   lws gives up on it (see DEFAULT_TIMEOUT_SECS above)
   * @param {boolean} [opts.debug] log every request/response to
   *   DEBUG_LOG_PATH (also turned on by the `DEBUG` env var, regardless
   *   of this flag)
   */
  #timeoutMs;
  #capsCache;

  /** how long a question at start waits for the answer headers (a test sets it short) */
  metadataTimeoutMs = METADATA_TIMEOUT_MS;

  constructor({ host = 'localhost', port = 11434, model, timeoutSecs = DEFAULT_TIMEOUT_SECS, debug = false, numCtx = DEFAULT_NUM_CTX, temperature = DEFAULT_TEMPERATURE, think = 'detect' } = {}) {
    this.host = host;
    this.think = think;
    this.#capsCache = new Map();
    this.temperature = temperature;
    this.numCtx = numCtx;
    this.port = port;
    this.model = model;
    this.#timeoutMs = timeoutSecs * 1000;
    this.#timeoutSecs = timeoutSecs;

    this.#logger = new WireLogger(debugLogPath('ollama', debug), debug);

    this.#adapter = httpClient((req, resp) => this.#take(req)?.resolve(resp), { error: (req, err) => this.#reject(req, err) });

    this.#ctx = this.#newContext();
  }

  /** Builds a fresh `LWSContext` bound to `#adapter`. */
  #newContext() {
    return createContext({ protocols: [{ name: 'http', ...this.#adapter }], timeoutSecs: this.#timeoutSecs });
  }

  #take(req) {
    const record = this.#settled.get(req);
    this.#settled.delete(req);
    return record;
  }

  /**
   * Rejects the pending post() promise for `req` with a clear reason - or,
   * if lws couldn't attribute the failure to any particular req (a
   * connection-level error, e.g. the peer resetting the connection, can
   * fire before the request that would have matched it ever finished
   * registering - see #post() below), every still-outstanding one, so a
   * failure is never silently dropped and a turn never hangs forever
   * waiting on a callback that already happened.
   */
  #reject(req, err) {
    const reason = new Error(`Ollama connection failed: ${err.message}`);

    if(req) {
      this.#take(req)?.reject(reason);
      return;
    }

    for(const { reject } of this.#settled.values()) reject(reason);
    this.#settled.clear();
  }

  /** Shared connect+await-response half of chat()/chatStream() below. */
  async #post(payload, path = '/api/chat', timeoutMs) {
    const url = `http://${this.host}:${this.port}${path}`;
    const headers = { 'content-type': 'application/json' };

    this.#logger.request('POST', url, headers);
    this.#logger.body(payload, 'out');

    /* abbreviate the payload for verbose logging */
    const abbreviated = this._abbreviatePayload(payload);
    this.#tui?.writeVerbose(`[POST ${path}] ${abbreviated}`);

    const { req, wsi } = await this.#adapter.connect(this.#ctx, url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    // Registered synchronously, right after connect() resolves - no
    // `await` in between - so no native callback can fire in the gap and
    // find nothing here to reject/resolve yet.
    const live = { wsi, reader: null, aborted: false, kill: null };
    live.dead = new Promise((_, reject) => (live.kill = () => reject(new Error('interrupted'))));
    live.dead.catch(() => {});
    this.#live.add(live);

    let resp;
    try {
      resp = await this.#awaitResponse(req, wsi, timeoutMs);
    } catch(e) {
      this.#live.delete(live);
      throw e;
    }

    this.#liveOf.set(resp, live);

    this.#logger.response(resp.status, resp.statusText, resp.headers);

    /* Not `resp.ok`: Response's `.ok` is computed once at construction
       time (lib/lws/response.js), before HttpClientProtocol patches in
       the real status on establishment (see onEstablishedClientHttp,
       lib/lws/protocols.js) - it's always true regardless of the actual
       response code. Check `.status` directly instead. */
    if(resp.status < 200 || resp.status >= 300) {
      this.#live.delete(live);
      const headers = {};
      resp.headers?.forEach((v, k) => headers[k] = v);
      const body = await resp.text().catch(() => '');
      this.#logger.body(body);
      /* one line: the full header block and body stay on .headers / .body for verbose mode */
      const err = new Error(`Ollama HTTP ${resp.status}: ${body.replace(/\s+/g, ' ').trim().slice(0, 300) || 'no message'}`);
      err.status = resp.status;
      err.headers = headers;
      err.body = body;
      throw err;
    }

    return resp;
  }

  /**
   * Awaits the pending response for `req`, backstopped by `this.#timeoutMs`
   * (mirrors the `timeoutSecs` already given to `this.#ctx`) - not because
   * lws's own per-connection timeout (wsi-timeout.c) shouldn't already
   * catch a dead connection, but because the REPL's "Thinking..." spinner
   * has no way out of its own if that native timer ever fails to fire (a
   * missed re-arm, a callback lws never dispatches, a stalled write on the
   * *request* side never completing so the "waiting for reply" clock never
   * even starts, ...) - relying on a single layer's bookkeeping being
   * correct, with an unbounded UI hang as the failure mode, isn't good
   * enough here. On firing, this closes `wsi` itself (rather than trusting
   * a hung connection to notice and clean up on its own) so a wedged
   * socket isn't left around for the next request to try to reuse.
   */
  #awaitResponse(req, wsi, timeoutMs = this.#timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#take(req);
        wsi?.close();
        reject(Object.assign(new Error(`Ollama: no response after ${(timeoutMs / 1000).toFixed(0)}s - connection appears dead, aborting`), { timedOut: true }));
      }, timeoutMs);

      this.#settled.set(req, {
        wsi,
        resolve: v => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: e => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }

  /**
   * Cancels whatever request is currently awaiting a response (see
   * #awaitResponse above) - closes its connection and rejects its pending
   * promise, same as that method's own timeout path, just triggered by the
   * caller (the REPL's Ctrl-C handler, see lib/tui/chat-repl.js) instead of a
   * timer. A no-op, returning false, when nothing is actually pending (e.g.
   * mid-stream, past the initial #awaitResponse wait - see chatStream()'s
   * own per-chunk #readWithTimeout, which this doesn't reach into).
   * @returns {boolean} whether a pending request was actually aborted
   */
  abort() {
    /* a request past its first byte (a stream being read) is closed too: its reader is cancelled and its read rejects with
       'interrupted', so the server stops generating at once */
    const streaming = this.#live.size > 0;
    const pending = [...this.#settled.values()];

    /* rejected before any close: closing calls lws's drop handler at once, which would reject them as a lost
       connection, and failover retries that */
    this.#settled.clear();
    for(const { reject } of pending) reject(new Error('interrupted'));

    for(const live of this.#live) {
      live.aborted = true;
      live.kill?.();
      live.wsi?.close();
      live.reader?.cancel().catch(() => {});
    }

    this.#live.clear();
    for(const { wsi } of pending) wsi?.close();

    return streaming || pending.length > 0;
  }

  /**
   * Converts this project's shared message format (see doc/17_ARCHITECTURE.md section 8) into
   * Ollama's own `messages` shape: a `tool` message's `content` is
   * stringified if it isn't already a string (Ollama wants a plain string
   * there, unlike Gemini's object-shaped `functionResponse.response`), and
   * an assistant message's `toolCalls` becomes `tool_calls: [{ function:
   * { name, arguments } }]` - Ollama's own field name is `arguments`, not
   * this project's `args`.
   */
  #toMessages(messages) {
    return messages.map(({ role, content, toolCalls, name, attachments }) => {
      if(role === 'tool') return { role, content: typeof content === 'string' ? content : JSON.stringify(content), tool_name: name };
      if(toolCalls?.length) return { role, content: content ?? '', tool_calls: toolCalls.map(tc => ({ function: { name: tc.name, arguments: tc.args } })) };
      const images = role === 'user' ? ollamaImages(liveAttachments({ attachments })) : [];
      return images.length ? { role, content, images } : { role, content };
    });
  }

  /** `tools` (see doc/17_ARCHITECTURE.md section 8) -> Ollama's `{ type: 'function', function: {...} }` wrapping. */
  #toTools(tools) {
    return tools?.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
  }

  /**
   * Pulls `{ content, toolCalls }` (see doc/17_ARCHITECTURE.md section 8) out of one Ollama
   * `message` object - shared between chat()'s single response and
   * chatStream()'s per-chunk `message`. `id` is synthesized here
   * (`name#index`); Ollama's own `tool_calls` entries don't carry one.
   */
  #toResult(message, toolCallOffset = 0) {
    const toolCalls = message?.tool_calls?.map((tc, i) => ({ id: `${tc.function.name}#${toolCallOffset + i}`, name: tc.function.name, args: tc.function.arguments ?? {} }));
    return { content: message?.content ?? '', toolCalls: toolCalls?.length ? toolCalls : undefined, ...(message?.thinking ? { reasoning: message.thinking } : {}) };
  }

  /* what the reply's last object says about how it ended */
  #replyMeta(data, t0) {
    return { requested: this.model, model: data.model ?? this.model, ms: Date.now() - t0, finish: data.done_reason, usage: ollamaUsage(data) };
  }

/** abbreviate a payload for verbose protocol logging - hides large fields */
  _abbreviatePayload(payload) {
    const { tools, toolChoice, ...rest } = payload;
    const parts = [];

    /* model, stream, options, num_ctx, temperature */
    if(rest.model) parts.push(`model=${rest.model}`);
    if(rest.stream !== undefined) parts.push(`stream=${rest.stream}`);
    if(rest.options) parts.push(`options=${JSON.stringify(rest.options).slice(0, 200)}`);
    if(rest.num_ctx) parts.push(`num_ctx=${rest.num_ctx}`);
    if(rest.temperature) parts.push(`temperature=${rest.temperature}`);
    if(rest.think) parts.push(`think=${rest.think}`);

    /* tools - show only names */
    if(tools && tools.length) {
      const toolNames = tools.map(t => t.name || 'unnamed').join(',');
      parts.push(`tools=[${toolNames}]`);
    }

    return parts.join(' ');
  }

  /* done_reason "length" means the prompt filled the context window (the
  /* done_reason "length" means the prompt filled the context window (the
     reply is cut off or empty) - Ollama's default num_ctx is only 4096
     tokens, which a project scan plus a few attached files already
     exceeds, and it truncates silently. Fail loudly instead. */
  #checkTruncated(data, capped = false, thought = data.message?.thinking) {
    /* a reply that hit the caller's own numPredict cap is a result, not a full context */
    if(data.done_reason === 'length' && !capped)
    {
      /* what did come back goes with the error: thinking, finish, tokens */
      const got = `${data.eval_count ?? '?'} tokens came back${thought ? `, ${thought.length} chars of thinking` : ''}`;
      const e = new Error(`reply cut off: context window full (num_ctx=${this.numCtx}, prompt was ${data.prompt_eval_count ?? '?'} tokens, ${got}) - raise --num-ctx, or /reset`);
      throw Object.assign(e, { reasoning: thought, finish: data.done_reason, usage: ollamaUsage(data) });
    }
  }

  /**
   * What `model` lists under `capabilities` in `/api/show` (what `ollama show`
   * prints), cached per model. null: not known, the server gave no answer.
   * A failed lookup is remembered as null too, so an old server or a
   * missing model never blocks a chat.
   */
  async capabilities(model = this.model) {
    if(!this.#capsCache.has(model)) {
      let caps = null;
      try {
        const data = await (await this.#post({ model }, '/api/show', this.metadataTimeoutMs)).json();
        caps = data?.capabilities ?? null;
      } catch(e) {
        if(e.timedOut) return null; /* not remembered, the next chat asks again */
      }
      this.#capsCache.set(model, caps);
    }
    return this.#capsCache.get(model);
  }

  async canThink(model = this.model) {
    return !!(await this.capabilities(model))?.includes('thinking');
  }

  /** Turns the `think` mode into the value for the payload: `detect` becomes true/false by capability, `auto` stays (omitted later). */
  async resolveThink(think = this.think) {
    return think === 'detect' ? await this.canThink() : think;
  }

  /* the server continues a last assistant message (empty-reply.js) */
  prefills = true;

  /* load the model and keep it loaded; later requests keep it too. The one
     short chat also pays the slow first answer after a load */
  async load() {
    this.keepAlive = -1;
    await this.chat([userMessage('reply ok')], { think: false, numPredict: 8 });
  }

  /* hand the model back to Ollama's default of 5 minutes; same num_ctx, or
     Ollama loads it again */
  async release() {
    this.keepAlive = undefined;

    const resp = await this.#post({ model: this.model, keep_alive: '5m', options: { num_ctx: this.numCtx } }, '/api/generate');
    const live = this.#liveOf.get(resp);

    try {
      await Promise.race([resp.json(), live.dead]);
    } finally {
      this.#live.delete(live);
    }
  }

  /**
   * POSTs one non-streaming `/api/chat` request over the kept-alive
   * connection. `messages`/`options` follow this project's shared
   * message/tool-use format - see doc/17_ARCHITECTURE.md section 8. `toolChoice` is accepted but
   * silently ignored: Ollama's `/api/chat` has no forced-call knob, it
   * always behaves like Gemini's `AUTO` mode.
   *
   * @returns {Promise<{content: string, toolCalls?: object[]}>}
   */
  async chat(messages, { think = this.think, tools, toolChoice, numPredict, presencePenalty, ...options } = {}) {
    think = await this.resolveThink(think);
    const payload = { ...options, options: { num_ctx: this.numCtx, temperature: this.temperature, ...(presencePenalty != null || /qwen3\.5/i.test(this.model) ? { presence_penalty: presencePenalty ?? 0 } : {}), ...(numPredict ? { num_predict: numPredict, repeat_penalty: 1.15 } : {}) }, model: this.model, ...(this.keepAlive === undefined ? {} : { keep_alive: this.keepAlive }), messages: this.#toMessages(messages), stream: false, ...(think === 'auto' ? {} : { think }), ...(tools ? { tools: this.#toTools(tools) } : {}) };

    const t0 = Date.now();
    let resp;
    this.onRaw?.('request', payload);
    try {
      resp = await this.#post(payload);
    } catch(e) {
      this.onMeta?.({ requested: this.model, model: this.model, ms: Date.now() - t0, error: String(e?.message ?? e), finish: 'error', usage: undefined }); /* C7: a failed request still reports onMeta */
      throw e;
    }
    const live = this.#liveOf.get(resp);
    let data;
    try {
      data = await Promise.race([resp.json(), live.dead]);
    } catch(e) {
      this.#live.delete(live);
      this.onMeta?.({ requested: this.model, model: this.model, ms: Date.now() - t0, error: String(e?.message ?? e), finish: 'error', usage: undefined }); /* C7 */
      throw e;
    } finally {
      this.#live.delete(live);
    }

    this.#logger.body(data);
    this.onRaw?.('response', data);

    if(!data?.message) {
      const e = new Error(`unexpected Ollama response: ${JSON.stringify(data)}`);
      this.onMeta?.({ requested: this.model, model: this.model, ms: Date.now() - t0, error: String(e.message), finish: 'error', usage: undefined }); /* C7 */
      throw e;
    }

    this.#checkTruncated(data, !!numPredict);

    /* a reply with no text is a reply: the callers read its finish reason,
       thinking and tokens (lib/clients/empty-reply.js) */
    const result = this.#toResult(data.message);
    result.meta = this.#replyMeta(data, t0);

    /* estimateCost(provider, model, usage): the provider is the platform, the model is the served id - Ollama has no published prices, so this is undefined in practice, but recorded for the ledger */
    const price = estimateCost('ollama', data.model ?? this.model, ollamaUsage(data));
    this.onMeta?.({ requested: this.model, model: data.model ?? this.model, ms: Date.now() - t0, usage: ollamaUsage(data), finish: data.done_reason, price });
    return result;
  }

  /**
   * Same as chat(), but with `stream: true` - Ollama sends the response as
   * newline-delimited JSON objects as each token is generated, over the
   * *same* kept-alive HTTP/1.1 connection (verified against a real Ollama
   * server: chunks arrive well before the full reply is done). Reads
   * `resp.body` (a real WHATWG ReadableStream - lib/lws/streams.js, fed
   * chunk-by-chunk by HttpClientProtocol's onReceiveClientHttpRead,
   * lib/lws/protocols.js - not buffered up front) incrementally via
   * `getReader()`, so no child process or second connection is needed for
   * token-by-token output.
   *
   * @param {(token: string) => void} onToken called once per token, in
   *   order, as they arrive - not once per network chunk, since a chunk
   *   can (and often does) contain a partial line or several complete
   *   ones. Never fires for a `tool_calls` chunk - see doc/17_ARCHITECTURE.md section 8, those
   *   arrive whole rather than token-by-token, and only show up in the
   *   returned object.
   * @returns {Promise<{content: string, toolCalls?: object[]}>}
   */
  async chatStream(messages, { think = this.think, tools, toolChoice, numPredict, presencePenalty, onReasoning, ...options } = {}, onToken) {
    think = await this.resolveThink(think);
    const payload = { ...options, options: { num_ctx: this.numCtx, temperature: this.temperature, ...(presencePenalty != null || /qwen3\.5/i.test(this.model) ? { presence_penalty: presencePenalty ?? 0 } : {}), ...(numPredict ? { num_predict: numPredict, repeat_penalty: 1.15 } : {}) }, model: this.model, ...(this.keepAlive === undefined ? {} : { keep_alive: this.keepAlive }), messages: this.#toMessages(messages), stream: true, ...(think === 'auto' ? {} : { think }), ...(tools ? { tools: this.#toTools(tools) } : {}) };

    /* abbreviate the payload for verbose logging */
    const abbreviated = this._abbreviatePayload(payload);
    this.#tui?.writeVerbose(`[POST /api/chat] ${abbreviated}`);

    const t0 = Date.now();
    let resp;
    try {
      resp = await this.#post(payload);
    } catch(e) {
      this.onMeta?.({ requested: this.model, model: this.model, ms: Date.now() - t0, error: String(e?.message ?? e), finish: 'error', usage: undefined }); /* C7: a failed request still reports onMeta */
      throw e;
    }
    const live = this.#liveOf.get(resp);
    const reader = resp.body.getReader();
    live.reader = reader;

    const dec = new TextDecoder();
    let buf = '';
    let full = '';
    let thought = '';
    const toolCalls = [];

    try {
    for(;;) {
      let done, value;
      try {
        ({ done, value } = await Promise.race([this.#readWithTimeout(reader), live.dead]));
      } catch(e) {
        this.#live.delete(live);
        throw e;
      }

      if(live.aborted) throw new Error('interrupted');

      /* toString() (lws.so) only accepts a real ArrayBuffer - passed a
         Uint8Array *view* (what getReader().read() yields here, per
         WHATWG - see readableStreamCallback()'s enqueue calls,
         lib/lws/protocols.js) it silently returns undefined instead of
         throwing (see BUGS: tostring-silently-undefined-on-typed-array-view).
         Slice out the view's own backing ArrayBuffer region first. */
      buf += done ? dec.decode() : dec.decode(value, { stream: true });

      let idx;
      while((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if(!line.trim()) continue;

        const chunk = JSON.parse(line);
        this.#logger.body(chunk);

        const { content: token, toolCalls: chunkCalls, reasoning } = this.#toResult(chunk.message, toolCalls.length);
        for(const tc of chunkCalls ?? []) toolCalls.push(tc);

        if(reasoning) {
          thought += reasoning;
          onReasoning?.(reasoning);
        }

        if(token) {
          full += token;
          onToken(token);
        }

        if(chunk.done) {
          this.#checkTruncated(chunk, !!numPredict, thought);

          // Ollama's own payload-level "done" can arrive before the HTTP
          // response stream itself is fully drained (e.g. a trailing
          // chunked-encoding terminator still in flight) - returning
          // without cancelling left the reader's lock on the underlying
          // stream (lib/lws/protocols.js's per-connection `session.stream`)
          // unreleased, since only draining to the stream's own `done` or
          // cancelling releases it (see ReadableStreamAsyncIteratorImpl in
          // lib/lws/streams.js). Same cleanup #readWithTimeout's timeout
          // path already does below.
          this.#live.delete(live);
          await reader.cancel().catch(() => {});
          this.onMeta?.({ requested: this.model, model: chunk.model ?? this.model, ms: Date.now() - t0, usage: ollamaUsage(chunk), finish: chunk.done_reason, price: estimateCost('ollama', chunk.model ?? this.model, ollamaUsage(chunk)) }); /* C7: stream price parity with chat() */
          return { content: full, toolCalls: toolCalls.length ? toolCalls : undefined, ...(thought ? { reasoning: thought } : {}), meta: this.#replyMeta(chunk, t0) };
        }
      }

      /* Reaching here means the underlying HTTP stream itself ended
         (CLOSED_CLIENT_HTTP/COMPLETED_CLIENT_HTTP, lib/lws/protocols.js)
         without ever seeing Ollama's own payload-level "done" line above -
         a well-behaved response always sends that line before closing, so
         this is a genuine premature close (dropped connection, server
         crash, ...), not a valid empty/short reply. Surface it as an error
         rather than silently returning whatever partial content arrived -
         see chatRound()/repl.js's error-flow for how the "Thinking..."
         spinner stops and this gets shown to the user. */
      if(done) {
        this.#live.delete(live);
        /* tools active: a parser EOF of the server is likelier than a dead socket */
        throw Object.assign(new Error('Ollama: connection closed before the response finished'), tools ? { toolsActive: true, note: 'tools were active: possibly a server-side tool-call parse EOF, not a dead socket' } : {});
      }
    }
    } catch(e) {
      this.#live.delete(live);
      this.onMeta?.({ requested: this.model, model: this.model, ms: Date.now() - t0, error: String(e?.message ?? e), finish: 'error', usage: undefined }); /* C7 */
      throw e;
    }
  }

  /**
   * Same backstop as #awaitResponse() above, but per network chunk once
   * streaming has actually started: `this.#ctx`'s `timeoutSecs` (and
   * #awaitResponse()'s own timer) only guard the initial wait for a
   * reply to *begin* - once headers/the first bytes arrive, lws considers
   * the request "established" and nothing native times out a stream that
   * then goes silent mid-response. Cancelling `reader` on timeout runs
   * the stream's cancel algorithm (see the `httpClient()` response body's
   * `cancel()`, lib/lws/protocols.js), which closes the underlying `wsi`.
   */
  #readWithTimeout(reader) {
    let timer;

    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reader.cancel().catch(() => {});
        reject(new Error(`Ollama: stream stalled - no data for ${(this.#timeoutMs / 1000).toFixed(0)}s, aborting`));
      }, this.#timeoutMs);
    });

    return Promise.race([reader.read(), timeout]).finally(() => clearTimeout(timer));
  }

  /* Idempotent - see BUGS: repl-controlc-double-invokes-cleanup-handlers.
     A double Ctrl-C in the REPL (lib/tui/chat-repl.js's base class) runs every
     registered cleanup handler, including this one via destroy(), twice;
     #logger.close() has its own matching guard, see lib/logger.js. */
  #destroyed = false;

  destroy() {
    if(this.#destroyed) return;
    this.#destroyed = true;

    this.#ctx.destroy();
    this.#logger.close();
  }
}

/** @returns {string[]|null} names `ollama list` shows, null if it cannot be run */
export function ollamaModels() {
  const pipe = popen("ollama list", "r");
  if(!pipe) return null;

  const out = pipe.readAsString();
  pipe.close();
  return out
    .split("\n")
    .slice(1)
    .map(l => l.split(/\s+/)[0])
    .filter(Boolean);
}

/** every model name known to this session: the installed/remote list plus the
    ones already skipped (so a pattern can hit them even after they left the
    filtered list) */
export function allModelNames(known = null) {
  const names = new Set(skippedModels.keys());
  for(const name of known ?? ollamaModels() ?? []) names.add(name); /* the names only: the filtered, rated list of the whole catalog is not needed for them */
  return names;
}
