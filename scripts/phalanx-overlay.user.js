// ==UserScript==
// @name         phalanx overlay: planner and control on web chats
// @namespace    https://github.com/rsenn/phalanx
// @version      10.2.0
// @description  the phalanx console's chat view in a box on web chats, to prompt them, run a planner or a monitor
// @updateURL    https://raw.githubusercontent.com/rsenn/phalanx/refs/heads/main/scripts/phalanx-overlay.user.js
// @downloadURL  https://raw.githubusercontent.com/rsenn/phalanx/refs/heads/main/scripts/phalanx-overlay.user.js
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
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// ==/UserScript==

/* phalanx-overlay: the console's chat view on the web chats chat-bridge
 * targets (doc/27_OVERLAY.md).
 *
 * what is shown and done in the box is the console's (web/chat-view.js); this
 * script frames it and carries its websocket frames to a console tab, which
 * holds the login. No token is read or stored.
 */
(() => {
  'use strict';

  const CONSOLE = 'https://transistorisiert.ch/phalanx/';
  const VIEW = `${CONSOLE}console.html?view=chat&embed`;
  const ORIGIN = 'https://transistorisiert.ch';
  const PASS = ['list', 'attach', 'input', 'ask_reply', 'get_models', 'ping', 'bridge_focus']; /* chat tab -> server */
  const SILENT = 10000; /* ms without an answer until the relay counts as gone */
  const IDLE = 300000; /* ms without a frame until a chat tab's socket is closed */

  /* the console tab's half: one websocket per chat tab's view.
   *
   *   object    gm      { set(key, value), listen(key, fn) }, shared storage
   *   function  Socket  WebSocket
   *   string    url     wss://.../ws
   *   function  now     () -> ms
   *   function  every   (fn, ms), setInterval
   */
  function makeRelay({ gm, Socket, url, now = () => Date.now(), every = (f, ms) => setInterval(f, ms) }) {
    const views = new Map(); /* cid -> { ws, seen } */
    let n = 0;
    /* a counter makes every write a change */
    const down = (cid, msg) => gm.set(`down.${cid}`, { n: `${now()}.${n++}`, ...msg });
    const drop = cid => {
      const v = views.get(cid);
      views.delete(cid);
      v?.ws.close();
    };

    gm.listen('up', m => {
      let v = views.get(m.cid);

      if(m.op === 'open') {
        drop(m.cid);
        v = { ws: new Socket(url), seen: now() };
        views.set(m.cid, v);
        const mine = () => views.get(m.cid) === v;
        v.ws.onopen = () => mine() && down(m.cid, { op: 'opened' });
        v.ws.onmessage = e => mine() && down(m.cid, { op: 'data', data: e.data });
        v.ws.onclose = () => mine() && (views.delete(m.cid), down(m.cid, { op: 'closed' }));
        return;
      }
      if(m.op !== 'send') return;
      if(v?.ws.readyState !== 1) return down(m.cid, { op: 'closed' });
      v.seen = now();

      let type;
      try {
        type = JSON.parse(m.data).type;
      } catch(e) {}
      if(PASS.includes(type)) v.ws.send(m.data);
    });
    every(() => {
      for(const [cid, v] of views) if(now() - v.seen > IDLE) drop(cid);
    }, 60000);
  }

  /* the chat tab's half: what the view's port says goes to the relay, and back.
   *
   *   object    gm      shared storage, as for makeRelay
   *   string    cid     this tab's id
   *   object    port    { postMessage }, the view's end
   *   function  insert  text -> void, into the page's input box
   *   function  lost    (bool) -> void, no console tab answers
   *   function  later   (fn, ms) -> timer
   *
   *   returns   (message) -> void, for the port's messages
   */
  function makeBridge({ gm, cid, port, insert, lost = () => {}, later = (f, ms) => setTimeout(f, ms), cancel = t => clearTimeout(t) }) {
    let waiting = null,
      n = 0;
    const up = m => gm.set('up', { n: `${Date.now()}.${n++}.${Math.random()}`, cid, ...m });
    const answered = () => {
      cancel(waiting);
      waiting = null;
      lost(false);
    };

    gm.listen(`down.${cid}`, m => {
      answered();
      if(m.op === 'data') port.postMessage({ ws: 'data', data: m.data });
      else port.postMessage({ ws: m.op });
    });

    return m => {
      if(typeof m?.insert === 'string') return insert(m.insert);
      if(m?.ws === 'open') {
        cancel(waiting);
        waiting = later(() => {
          lost(true);
          port.postMessage({ ws: 'closed' });
        }, SILENT);
        up({ op: 'open' });
      } else if(m?.ws === 'send') up({ op: 'send', data: String(m.data) });
    };
  }

  /* true for the violation of a chat page that forbids our frame; a
   * report-only policy blocks nothing */
  const framingRefused = e => e.disposition === 'enforce' && /^(frame|child|default)-src/.test(e.effectiveDirective) && e.blockedURI.startsWith(ORIGIN);

  const CSS = `
    .box { position: fixed; z-index: 2147483647; display: flex; flex-direction: column; overflow: hidden; resize: both; min-width: 280px; min-height: 220px; max-width: 98vw; max-height: 96vh; font: 12px monospace; color: #e6e6e6; background: #0a0a0a; border: 1px solid #444; border-radius: 6px }
    .bar { padding: 3px 6px; gap: 6px; display: flex; cursor: move; touch-action: none; user-select: none; white-space: nowrap }
    .bar span { flex: 1; overflow: hidden }
    button { font: inherit; color: inherit; background: #161b22; border: 1px solid #444; border-radius: 3px; cursor: pointer }
    iframe { flex: 1; width: 100%; border: 0; min-height: 0 }
    .box.min { width: auto !important; height: auto !important; min-width: 0; min-height: 0; resize: none }
    .note { margin: auto; padding: 12px; text-align: center }
    .note button { display: block; margin: 8px auto 0; padding: 4px 10px }
    .box.min iframe, .box.min .note { display: none }`;

  const h = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  /* puts text into the page's input box; it is never sent from here */
  function insertText(text) {
    const editable = el => el?.matches?.('textarea, [contenteditable="true"], [contenteditable=""]');
    const box = editable(document.activeElement) ? document.activeElement : [...document.querySelectorAll('textarea, [contenteditable="true"]')].filter(el => el.offsetParent).pop();

    if(!box) return void navigator.clipboard?.writeText(text);
    box.focus();
    document.execCommand('insertText', false, text);
  }

  /* the box, in a closed shadow root: the page neither styles nor reaches it */
  function panel(gm) {
    const KEY = 'phalanx-overlay',
      saved = gm.get(KEY, {}),
      cid = Math.random().toString(36).slice(2),
      host = document.createElement('div'),
      root = host.attachShadow({ mode: 'closed' });

    const title = h('span', {}, 'phalanx'),
      pop = h('button', { title: 'open in its own window' }, '⧉'),
      min = h('button', { title: 'collapse' }),
      bar = h('div', { className: 'bar' }, title, pop, min),
      box = h('div', { className: 'box' }, bar);

    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch(e) {
      root.append(h('style', {}, CSS));
    }
    root.append(box);
    document.body.append(host);

    let frame = null,
      win = null,
      port = null,
      note = null; /* stands for the frame on a site that forbids it */
    const save = () => {
      const open = !box.classList.contains('min');
      gm.set(KEY, { ...gm.get(KEY, {}), x: box.offsetLeft, y: box.offsetTop, min: !open, ...(open ? { w: box.offsetWidth, h: box.offsetHeight } : {}) });
    };
    const place = (x, y) => {
      box.style.left = `${Math.max(0, Math.min(x, innerWidth - box.offsetWidth - 4))}px`; /* all of it on screen */
      box.style.top = `${Math.max(0, Math.min(y, innerHeight - box.offsetHeight - 4))}px`;
    };
    const tell = () => port?.postMessage({ ws: 'page', url: location.href });
    /* a fresh channel for each load of the view; the frame's replaces the window's */
    const connect = target => {
      const channel = new MessageChannel();

      port?.close();
      port = channel.port1;
      const hear = makeBridge({ gm, cid, port, insert: insertText, lost: gone => (title.textContent = gone ? 'phalanx · no console tab' : 'phalanx') });
      port.onmessage = e => {
        hear(e.data);
        if(e.data?.ws === 'open') tell();
      };
      target.postMessage({ phalanx: 'port' }, ORIGIN, [channel.port2]);
    };
    const fold = folded => {
      box.classList.toggle('min', folded);
      min.textContent = folded ? '□' : '_';
      if(!folded && !frame && !note && (!win || win.closed)) {
        frame = h('iframe', { src: VIEW, allow: 'clipboard-write' });
        frame.onload = () => connect(frame.contentWindow);
        box.append(frame);
      }
      place(box.offsetLeft, box.offsetTop);
    };
    const popOut = e => {
      if(!e.isTrusted) return;
      win = window.open(VIEW, 'phalanx-chat', 'popup,width=520,height=720');
      frame?.remove();
      frame = null;
      fold(true);
    };

    /* before the first fold, which may make the frame */
    document.addEventListener('securitypolicyviolation', e => {
      if(!frame || !framingRefused(e)) return;
      frame.remove();
      frame = null;
      note = h('div', { className: 'note' }, 'this site forbids the frame', h('button', { onclick: popOut }, '⧉ open in a window'));
      box.append(note);
    });

    box.style.width = `${saved.w ?? 420}px`;
    box.style.height = `${saved.h ?? 520}px`;
    box.style.left = box.style.top = '0px';
    fold(saved.min ?? true);
    place(saved.x ?? innerWidth, saved.y ?? 60);

    /* clicks count only when the user made them */
    min.onclick = e => {
      if(!e.isTrusted) return;
      fold(!box.classList.contains('min'));
      save();
    };
    pop.onclick = popOut;
    addEventListener('message', e => e.origin === ORIGIN && win && e.source === win && e.data?.phalanx === 'ready' && connect(win));

    bar.onpointerdown = down => {
      if(!down.isTrusted || down.target.localName === 'button') return;
      const dx = down.clientX - box.offsetLeft,
        dy = down.clientY - box.offsetTop;

      bar.setPointerCapture(down.pointerId);
      bar.onpointermove = e => place(e.clientX - dx, e.clientY - dy);
      bar.onpointerup = () => {
        bar.onpointermove = null;
        save();
      };
    };
    box.onpointerup = save; /* after a resize */

    /* chat sites change the address without a reload */
    let page = location.href;
    setInterval(() => {
      if(location.href === page) return;
      page = location.href;
      tell();
    }, 1000);
    addEventListener('pagehide', () => gm.delete?.(`down.${cid}`));
  }

  /* Tampermonkey's storage as the relay's channel: only other tabs' writes */
  const storage = () => ({
    get: GM_getValue,
    set: GM_setValue,
    delete: GM_deleteValue,
    listen: (key, fn) => GM_addValueChangeListener(key, (k, old, value, remote) => remote && value && fn(value)),
  });

  if(typeof document === 'undefined') globalThis.phalanxOverlay = { makeRelay, makeBridge, framingRefused };
  else if(!location.href.startsWith(CONSOLE)) panel(storage());
  else
    /* one console tab relays; another takes over when it closes */
    navigator.locks.request('phalanx-relay', () => {
      makeRelay({ gm: storage(), Socket: WebSocket, url: `${ORIGIN.replace(/^http/, 'ws')}/phalanx/ws` });
      return new Promise(() => {});
    });
})();
