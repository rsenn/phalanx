// ==UserScript==
// @name         phalanx overlay: planner and control on web chats
// @namespace    https://github.com/rsenn/phalanx
// @version      8
// @updateURL    https://raw.githubusercontent.com/rsenn/phalanx/refs/heads/main/scripts/phalanx-overlay.user.js
// @downloadURL  https://raw.githubusercontent.com/rsenn/phalanx/refs/heads/main/scripts/phalanx-overlay.user.js
// @description  from a web chat, open a phalanx planner on it, talk to the session's model and control the harness
// @match        https://chat.deepseek.com/*
// @match        https://chat.qwen.ai/*
// @match        https://gemini.google.com/*
// @match        https://kimi.ai/*
// @match        https://www.kimi.ai/*
// @match        https://kimi.com/*
// @match        https://www.kimi.com/*
// @match        https://chat.mistral.ai/*
// @match        https://chatgpt.com/*
// @match        https://openrouter.ai/*
// @match        https://duck.ai/*
// @match        https://deepai.org/*
// @match        https://transistorisiert.ch/phalanx/*
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// ==/UserScript==

/* phalanx-overlay: a phalanx panel on the web chats chat-bridge targets
 * (doc/27_OVERLAY.md).
 *
 * On a console tab it is only a relay, holding a websocket with the
 * console's own login; on a chat tab it is the panel, and reaches the relay
 * through the script's storage. No token is read or stored.
 */
(() => {
  'use strict';

  const HOSTS = {
    'chat.deepseek.com': 'deepseek',
    'chat.qwen.ai': 'qwen',
    'gemini.google.com': 'gemini',
    'kimi.ai': 'kimi',
    'kimi.com': 'kimi',
    'chat.mistral.ai': 'mistral',
    'chatgpt.com': 'chatgpt',
    'openrouter.ai': 'openrouter',
    'duck.ai': 'duck',
    'deepai.org': 'deepai',
  };
  const FLAGS = 'tools=emulated role=planner feed=index allow=prompt,status may=none monitor-replies=on monitor-tools=on drives=main on=turn mode=auto style=readable max-chars=20000 turns=100';
  const KEEP = 200; /* view entries */
  const ECHO = 4000; /* ms a command's terminal output is shown */

  /* terminal text without its escape sequences and AST lines */
  const plain = text =>
    String(text)
      .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b.|\x1e[^\n]*\n?/g, '')
      .replace(/\r/g, '');

  /* appends to the view's entries; answer and output pieces join the last one,
   * an entry with the id of an earlier one replaces it (a redrawn panel) */
  function addEntry(entries, kind, text, id) {
    const last = entries[entries.length - 1],
      same = id && entries.find(e => e.id === id);

    if(same) same.text = text;
    else if(last?.kind === kind && (kind === 'answer' || kind === 'output')) last.text += text;
    else entries.push(id ? { kind, text, id } : { kind, text });

    entries.splice(0, entries.length - KEEP);
    return entries;
  }

  /* 'https://gemini.google.com/app/ab' -> 'gemini', null for an unknown site */
  function siteOf(url) {
    try {
      return HOSTS[new URL(url).hostname.replace(/^www\./, '')] ?? null;
    } catch(e) {
      return null;
    }
  }

  /* the line for a chat URL, or why there is none: { line } | { error }.
   *
   *   string  chat   a chat's URL; a site's start page means a new chat
   *   string  flags  /agent options
   *   string  goal   with one, /planner opens the agent and runs it
   */
  function agentLine(chat, flags = FLAGS, goal = '') {
    const url = String(chat).trim(),
      site = siteOf(url);

    if(!site || /\s/.test(url)) return { error: 'not the URL of a known chat site' };

    const rest = String(flags).split(/\s+/).filter(f => f && !f.startsWith('chat='));
    const start = /^\/(app|chat)?\/?$/.test(new URL(url).pathname),
      task = String(goal).replace(/\s+/g, ' ').trim(),
      words = [task ? '/planner' : '/agent', `bridge:${site}`, ...rest, `chat=${start ? 'new' : url}`];

    return { line: [...words, task].join(' ').trim() };
  }

  const CONSOLE = 'https://transistorisiert.ch/phalanx/';
  const PASS = ['list', 'attach', 'input', 'ask_reply']; /* chat tab -> server */
  const BACK = ['sessions_list', 'session_moved', 'event', 'output']; /* server -> chat tabs */
  const SILENT = 10000; /* ms without an answer until the relay counts as gone */

  /* the console tab's half: passes messages between its websocket and the
   * chat tabs.
   *
   *   object    gm      { set(key, value), listen(key, fn) }, shared storage
   *   function  Socket  WebSocket
   *   string    url     wss://.../ws
   *   function  later   (fn, ms) -> void, setTimeout
   */
  function makeRelay({ gm, Socket, url, later = (f, ms) => setTimeout(f, ms) }) {
    let ws = null,
      n = 0;
    /* open questions by id: the server does not send them again to a relay
     * that is attached already, so a reloaded chat tab gets them from here */
    const asks = new Map();
    /* a counter makes every write a change */
    const down = msg => gm.set('down', { n: `${Date.now()}.${n++}`, ...msg });
    const connect = () => {
      const sock = new Socket(url);
      ws = sock;
      sock.onopen = () => down({ open: true });
      sock.onmessage = e => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch(err) {
          return;
        }
        if(m.type === 'event' && m.data?.type === 'ask_open') asks.set(m.data.promptId, e.data);
        else if(m.type === 'event' && m.data?.type === 'ask_resolved') asks.delete(m.data.promptId);
        if(BACK.includes(m.type) && (m.type !== 'output' || plain(m.data).trim())) down({ data: e.data });
      };
      sock.onclose = () => {
        ws = null;
        down({ open: false });
        later(connect, 2000);
      };
    };

    gm.listen('up', v => {
      if(ws?.readyState !== 1) return down({ open: false });
      if(v.ping) down({ open: true });
      else if(PASS.includes(v.msg?.type)) {
        ws.send(JSON.stringify(v.msg));
        if(v.msg.type === 'attach') for(const data of asks.values()) if(String(JSON.parse(data).session_id) === v.msg.session_id) down({ data });
      }
    });
    connect();
  }

  /* the chat tab's half: a WebSocket look-alike over the shared storage, for
   * makeLink. it opens when a relay answers and closes when none does */
  function relaySocket({ gm, now = () => Date.now(), every = (f, ms) => setInterval(f, ms), stop = t => clearInterval(t) }) {
    let current = null,
      n = 0;
    gm.listen('down', v => current?.hear(v));

    return class {
      constructor() {
        this.readyState = 0;
        this.asked = now(); /* unanswered since, null when answered */
        current = this;
        this.up({ ping: true });
        this.timer = every(() => this.asked !== null && now() - this.asked > SILENT && this.close(), 1000);
      }
      up(v) {
        gm.set('up', { n: `${now()}.${n++}.${Math.random()}`, ...v });
      }
      send(text) {
        this.asked ??= now();
        this.up({ msg: JSON.parse(text) });
      }
      hear(v) {
        if(v.open === false) return this.close();
        this.asked = null;
        if(this.readyState === 0) {
          this.readyState = 1;
          this.onopen?.();
        }
        if(v.data) this.onmessage?.({ data: v.data });
      }
      close() {
        if(this.readyState === 3) return;
        this.readyState = 3;
        stop(this.timer);
        if(current === this) current = null;
        this.onclose?.();
      }
    };
  }

  /* the console's websocket, reopened after a close.
   *
   *   function  Socket  WebSocket
   *   string    url     wss://.../ws
   *   function  log     text -> void
   *   function  change  called when sessions, attached or the state moved
   *   function  later   (fn, ms) -> void, setTimeout
   *   function  show    (kind, text) -> void, what the session says
   *   function  now     () -> ms
   *
   *   an attach outlives a reconnect and a session restart (new id);
   *   link.want = NAME attaches that session once it is listed
   */
  function makeLink({ Socket, url, log, change = () => {}, later = (f, ms) => setTimeout(f, ms), show = () => {}, now = () => Date.now() }) {
    let ws = null,
      echo = 0; /* command output is shown until this time */
    const link = { state: 'closed', sessions: [], attached: null, want: null, busy: false, asks: new Map() };

    const send = msg => {
      if(ws?.readyState !== 1) return log(`not connected, ${msg.type} not sent`), false;
      ws.send(JSON.stringify(msg));
      return true;
    };
    const state = s => {
      link.state = s;
      change();
    };
    const reattach = id => send({ type: 'attach', session_id: id });

    function event(ev) {
      if(ev.vonly) return; /* the console shows these with Verbose on only */
      if(ev.type === 'accepted' || ev.type === 'closed') show('note', ev.type);

      if(ev.type === 'hello') link.busy = !!ev.busy;
      else if(ev.type === 'ready' || ev.type === 'closed') link.busy = false;
      else if(ev.type === 'ask_open') link.asks.set(ev.promptId, ev);
      else if(ev.type === 'ask_resolved') {
        link.asks.delete(ev.promptId);
        show('note', `answered by ${ev.by}`);
      } else if(ev.type === 'ask_error') show('note', `ask: ${ev.error}`);
      else if(ev.type === 'waiting') show('note', `waiting at the terminal (${ev.kind}): ${ev.text}`);
      else if(ev.type === 'bg') show('note', `${ev.kind} ${ev.text}`);
      else if(ev.type === 'activity' && ev.phase === 'note') show('note', plain(ev.text ?? ''));
      else if(ev.type === 'activity' && ev.phase === 'panel') show('panel', plain(`▤ ${ev.title ?? ''}\n${String(ev.text ?? '').split('\n').slice(0, 30).join('\n')}`), ev.id);
      else if(ev.type === 'activity' && ev.phase !== 'suggest') {
        link.busy = ev.phase !== 'idle';
        if(ev.phase === 'answer' && ev.text) show('answer', ev.text);
        else if(ev.phase === 'toolcall') show('tool', `${ev.name} ${JSON.stringify(ev.args ?? {}).slice(0, 160)}`);
        else if(ev.phase === 'toolresult' && /^(error|\(declined)/.test(ev.text ?? '')) show('note', ev.text.split('\n')[0]);
        else if(ev.phase === 'idle') show('note', 'idle');
      }
      change();
    }

    function receive(m) {
      const mine = link.attached && String(m.session_id) === link.attached.id;

      if(m.type === 'sessions_list') {
        link.sessions = m.data;
        const a = link.attached;

        /* restarted while we were away: the same name under another id */
        if(a && !m.data.some(s => s.id === a.id)) {
          const next = m.data.find(s => s.name === a.name);
          if(next) {
            a.id = next.id;
            reattach(next.id);
          }
        }
        const wanted = !link.attached && m.data.find(s => s.name === link.want);
        if(wanted) link.attach(wanted.id);
        change();
      } else if(m.type === 'session_moved' && mine) {
        link.sessions = m.list ?? link.sessions;
        link.attached.id = String(m.to);
        reattach(link.attached.id);
        change();
      } else if(m.type === 'event' && mine) event(m.data ?? {});
      else if(m.type === 'output' && mine) {
        const text = plain(m.data);

        if(/^\n?\[(attached|session|socket|cannot|not attached)/.test(text)) log(text.trim());
        else if(now() < echo && text.trim()) show('output', text);
      }
    }

    link.connect = () => {
      const sock = new Socket(url);
      ws = sock;
      state('connecting');

      sock.onopen = () => {
        state('open');
        send({ type: 'list' });
        if(link.attached) reattach(link.attached.id);
      };
      sock.onmessage = e => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch(err) {
          return log('unreadable frame');
        }
        receive(m);
      };
      sock.onerror = () => log('websocket error');
      sock.onclose = () => {
        ws = null;
        state('closed');
        log(`no relay: keep ${CONSOLE} open and logged in`);
        later(link.connect, 2000);
      };
    };
    link.list = () => send({ type: 'list' });
    link.attach = id => {
      const s = link.sessions.find(x => x.id === id);
      if(!s || !reattach(id)) return false;
      link.attached = { id, name: s.name };
      link.want = s.name;
      link.asks.clear();
      link.busy = false;
      log(`attach ${s.name} (${id})`);
      change();
      return true;
    };
    link.input = line => {
      if(!link.attached) return log('attach a session first'), false;
      if(!send({ type: 'input', session_id: link.attached.id, data: `${line.replace(/\n+$/, '')}\n` })) return false;
      echo = line.startsWith('/') ? now() + ECHO : 0;
      show('you', line);
      return true;
    };
    link.answer = (promptId, body) => !!link.attached && send({ type: 'ask_reply', session_id: link.attached.id, promptId, ...body });

    return link;
  }

  const CSS = `
    .box { position: fixed; z-index: 2147483647; width: 420px; max-height: 92vh; display: flex; flex-direction: column; overflow: auto; font: 12px monospace; color: #e6e6e6; background: #161b22; border: 1px solid #444; border-radius: 6px; text-align: left }
    .bar { padding: 4px 8px; gap: 8px; white-space: nowrap; cursor: move; touch-action: none; user-select: none; display: flex; justify-content: space-between }
    .body { padding: 6px 8px; display: flex; flex-direction: column; gap: 4px }
    .box > .body { min-height: 0; overflow: auto }
    .body > * { flex-shrink: 0 }
    .box.min { width: auto }
    .box.min > .body { display: none }
    .row { display: flex; gap: 4px; align-items: center; flex-wrap: wrap }
    select, input, textarea, button { font: inherit; color: inherit; background: #0d1117; border: 1px solid #444; border-radius: 3px; min-width: 0 }
    select, input:not([type]) { flex: 1 }
    pre { margin: 0; white-space: pre-wrap; word-break: break-word; max-height: 90px; overflow: auto; background: #0d1117; padding: 4px }
    #log { height: 220px; max-height: none; flex: 0 1 auto; min-height: 60px; resize: vertical }
    .you { color: #7ee787 } .tool { color: #2dd4bf } .note { color: #8b949e }
    .ask { border: 1px solid #fbbf24; border-radius: 3px; padding: 4px }
    summary { cursor: pointer }`;

  /* h('button', { id: 'x' }, 'text', child) -> element */
  function h(tag, props, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  /* the panel's elements; no innerHTML, some chat sites refuse it */
  function markup() {
    const button = (id, text) => h('button', { id }, text),
      row = (...c) => h('div', { className: 'row' }, ...c),
      input = (id, placeholder) => h('input', { id, placeholder }),
      command = (label, cmd) => Object.assign(h('button', {}, label), { phalanx: cmd });

    return h('div', { className: 'box' },
      h('div', { className: 'bar' }, h('span', { id: 'title' }, 'phalanx'), button('min', '_')),
      h('div', { className: 'body' },
        row(h('select', { id: 'session' }), button('attach', 'Attach')),
        h('details', { id: 'planner', open: true },
          h('summary', {}, 'planner on this chat'),
          h('div', { className: 'body' },
            input('chat', 'chat URL'),
            h('textarea', { id: 'flags', rows: 3 }),
            input('goal', 'goal, or what to say to the agent'),
            h('pre', { id: 'preview' }),
            row(h('label', {}, h('input', { type: 'checkbox', id: 'dry', checked: true }), ' dry run'), button('agent', 'Send')),
            row(h('input', { id: 'aid', value: 'agent-1' }), button('say', 'Say'), button('close', 'Close')))),
        h('pre', { id: 'log' }),
        h('div', { id: 'asks' }),
        row(h('textarea', { id: 'raw', rows: 2, placeholder: 'message to the main model, or /command', style: 'flex:1' }), button('send', 'Send')),
        row(button('stop', 'Stop'),
          h('select', { id: 'mode' }, ...['', 'plan', 'manual', 'edits', 'auto'].map(m => h('option', { value: m }, m || 'mode…'))),
          command('Diff', '/diff'), command('Queue', '/queue list'), command('Agents', '/agent list'), command('Compact', '/compact'),
          button('undo', 'Undo')),
        row(input('model', 'model name'), button('setmodel', '/model'))));
  }

  /* the panel, in a closed shadow root: the page neither styles nor reaches it */
  function panel(gm) {
    const KEY = 'phalanx-overlay',
      saved = gm.get(KEY, {}),
      host = document.createElement('div'),
      root = host.attachShadow({ mode: 'closed' });

    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch(e) {
      root.append(h('style', {}, CSS));
    }
    root.append(markup());
    document.body.append(host);

    /* clicks and keys count only when the user made them */
    const real = f => e => e.isTrusted && f(e);

    const $ = id => root.getElementById(id),
      box = root.querySelector('.box'),
      entries = [];
    const el = (tag, text, className = '') => h(tag, { textContent: text, className });
    const show = (kind, text, id) => {
      const view = $('log'),
        bottom = view.scrollHeight - view.scrollTop - view.clientHeight < 8;

      addEntry(entries, kind, text, id);
      view.replaceChildren(...entries.map(e => el('div', `${{ you: '> ', tool: '● ' }[e.kind] ?? ''}${e.text}`, e.kind)));
      if(bottom) view.scrollTop = view.scrollHeight;
    };
    const log = text => show('note', `${new Date().toLocaleTimeString()} ${text}`);
    const save = () => gm.set(KEY, { x: parseInt(box.style.left), y: parseInt(box.style.top), min: box.classList.contains('min'), chat: $('chat').value, goal: $('goal').value, planner: $('planner').open, flags: $('flags').value, session: $('session').value, attached: link.attached?.name ?? link.want });
    const place = (x, y) => {
      box.style.left = `${Math.max(0, Math.min(x, innerWidth - (box.offsetWidth || 420) - 4))}px`; /* all of it on screen */
      box.style.top = `${Math.max(0, Math.min(y, innerHeight - (box.offsetHeight || 30) - 4))}px`;
    };

    box.classList.toggle('min', saved.min ?? true);
    place(saved.x ?? innerWidth, saved.y ?? 60);
    /* the field follows the page's address until another one is typed */
    let page = location.href;
    $('chat').value = page;
    $('flags').value = saved.flags ?? FLAGS;
    $('goal').value = saved.goal ?? '';
    $('planner').open = saved.planner ?? true;

    const preview = () => {
      const r = agentLine($('chat').value, $('flags').value, $('goal').value);
      $('preview').textContent = r.line ?? r.error;
      $('agent').disabled = !r.line;
      return r.line;
    };
    let shown = '',
      asked = '';
    /* one box per open ask, rebuilt only when the set changes so that a
     * half typed answer stays */
    const paintAsks = () => {
      const ids = [...link.asks.keys()].join();
      if(ids === asked) return;
      asked = ids;
      $('asks').replaceChildren(
        ...[...link.asks.values()].map(ask => {
          const card = el('div', '', 'ask'),
            row = el('div', '', 'row'),
            reply = body => {
              for(const b of card.querySelectorAll('button, input')) b.disabled = true;
              link.answer(ask.promptId, body);
            };

          card.append(el('div', `? ${ask.title}`));
          if(ask.detail) card.append(el('pre', ask.detail));
          if(ask.kind === 'ask') {
            const input = h('input', { type: 'text' }),
              ok = el('button', 'Answer');

            ok.onclick = real(() => reply({ text: input.value }));
            if(ask.secret) row.append(el('span', 'secret: answer it at the terminal or the console'));
            else row.append(input, ok);
          } else
            row.append(
              ...(ask.options ?? []).map((o, i) => {
                const b = el('button', o);
                b.onclick = real(() => reply({ choice: i }));
                return b;
              }),
            );
          card.append(row);
          return card;
        }),
      );
    };
    const link = makeLink({
      Socket: relaySocket({ gm }),
      url: '',
      log,
      show,
      change() {
        if(link.attached && link.attached.name !== gm.get(KEY, {}).attached) save();
        const list = JSON.stringify(link.sessions),
          pick = $('session').value || saved.session;

        if(list !== shown) {
          shown = list;
          $('session').replaceChildren(...link.sessions.map(s => new Option(`${s.name} · ${s.model ?? ''}`, s.id)));
          if(link.sessions.some(s => s.id === pick)) $('session').value = pick;
        }
        $('title').textContent = `phalanx · ${link.state}${link.attached ? ` · ${link.attached.name} · ${link.busy ? 'busy' : 'idle'}` : ''}`;
        paintAsks();
        place(box.offsetLeft, box.offsetTop); /* a longer title stays on screen */
      },
    });

    link.want = saved.attached ?? null; /* the bridge reloads its tab */

    $('chat').oninput = $('flags').oninput = $('goal').oninput = () => {
      preview();
      save();
    };
    $('session').onchange = save;
    $('min').onclick = real(() => {
      box.classList.toggle('min');
      $('min').textContent = box.classList.contains('min') ? '□' : '_';
      place(box.offsetLeft, box.offsetTop);
      save();
    });
    $('min').textContent = box.classList.contains('min') ? '□' : '_';
    $('attach').onclick = real(() => link.attach($('session').value));
    $('agent').onclick = real(() => {
      const line = preview();
      if($('dry').checked) log(`dry run: ${line}`);
      else link.input(line);
    });
    /* a session takes one line per message */
    const oneLine = id => $(id).value.replace(/\s+/g, ' ').trim();
    const say = () => {
      const text = oneLine('raw');
      if(text && link.input(text)) $('raw').value = '';
    };
    $('send').onclick = real(say);
    /* the chat site has keys of its own */
    for(const type of ['keydown', 'keyup', 'keypress']) root.addEventListener(type, e => e.stopPropagation());
    $('raw').addEventListener(
      'keydown',
      real(e => {
        if(e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          say();
        }
      }),
    );
    $('stop').onclick = real(() => link.input('/stop'));
    $('mode').onchange = real(() => {
      if($('mode').value) link.input(`/mode ${$('mode').value}`);
      $('mode').value = '';
    });
    $('setmodel').onclick = real(() => oneLine('model') && link.input(`/model ${oneLine('model')}`));
    for(const b of root.querySelectorAll('button')) if(b.phalanx) b.onclick = real(() => link.input(b.phalanx));
    $('undo').onclick = real(() => {
      const b = $('undo');
      if(b.textContent === 'Undo') {
        b.textContent = 'Undo? click again';
        setTimeout(() => (b.textContent = 'Undo'), 3000);
      } else {
        b.textContent = 'Undo';
        link.input('/undo');
      }
    });
    $('say').onclick = real(() => oneLine('goal') && link.input(`/agent say ${oneLine('aid')} ${oneLine('goal')}`));
    $('close').onclick = real(() => link.input(`/agent close ${oneLine('aid')}`));

    const bar = root.querySelector('.bar');
    bar.onpointerdown = down => {
      if(!down.isTrusted || down.target.id === 'min') return;
      const dx = down.clientX - box.offsetLeft,
        dy = down.clientY - box.offsetTop;

      bar.setPointerCapture(down.pointerId);
      bar.onpointermove = e => place(e.clientX - dx, e.clientY - dy);
      bar.onpointerup = () => {
        bar.onpointermove = null;
        save();
      };
    };

    preview();
    link.connect();
    setInterval(() => link.state === 'open' && link.list(), 5000);
    /* chat sites change the address without a reload */
    setInterval(() => {
      if(location.href === page) return;
      if($('chat').value === page) $('chat').value = location.href;
      page = location.href;
      preview();
    }, 1000);
  }

  /* Tampermonkey's storage as the relay's channel: only other tabs' writes */
  const storage = () => ({
    get: GM_getValue,
    set: GM_setValue,
    listen: (key, fn) => GM_addValueChangeListener(key, (k, old, value, remote) => remote && fn(value)),
  });

  if(typeof document === 'undefined') globalThis.phalanxOverlay = { siteOf, agentLine, addEntry, plain, makeLink, makeRelay, relaySocket, FLAGS };
  else if(siteOf(location.href)) panel(storage());
  else if(location.href.startsWith(CONSOLE))
    /* one console tab relays; another takes over when it closes */
    navigator.locks.request('phalanx-relay', () => {
      makeRelay({ gm: storage(), Socket: WebSocket, url: `${location.origin.replace(/^http/, 'ws')}/phalanx/ws` });
      return new Promise(() => {});
    });
})();
