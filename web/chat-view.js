/* chat-view: the console's middle pane alone, console.html?view=chat, with
 * actions for a web chat (doc/27_OVERLAY.md).
 *
 * ```js
 * ?view=chat          opened by itself, logged in as the console is
 * ?view=chat&embed    in the userscript's frame or window: no login cookie,
 *                     the websocket goes over a MessagePort it hands in
 * ```
 *
 * a classic script, loaded before app.js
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
  /* a chat model may read and plan, its tasks may not write */
  const FLAGS = 'tools=emulated role=planner feed=index allow=prompt,status may=none mode=auto style=readable max-chars=20000 turns=100';

  /* what "system prompt it" puts into the chat's input box */
  const PROMPTS = {
    emulated: `You can read my project through tool calls written as text. To call, reply with
exactly one \`\`\`json block and then stop:

\`\`\`json
{"calls": [{"read": "list_directory", "path": "."}, {"read": "grep", "pattern": "main", "path": "lib"}, {"read": "read_file", "path": "README.md"}]}
\`\`\`

The calls are read_file, list_directory, grep and outline. The results come back in
my next message. When you need no more, answer in plain text.`,
    clipboard: `You cannot see my files. Ask for what you need with shell commands: one \`\`\`sh
block per reply that prints everything and copies it to my clipboard, like this:

\`\`\`sh
{ echo '=== README.md ==='; cat README.md; echo '=== grep main ==='; grep -rn main lib; } 2>&1 | xclip -selection clipboard
\`\`\`

Only read, never change anything. I run the block and paste its output as my next
message.`,
  };

  /* 'https://gemini.google.com/app/ab' -> 'gemini', null for an unknown site */
  function siteOf(url) {
    try {
      return HOSTS[new URL(url).hostname.replace(/^www\./, '')] ?? null;
    } catch(e) {
      return null;
    }
  }

  /* 'https://www.kimi.com/chat/ab/?x' -> 'kimi.com/chat/ab', '' for a start
     page or no address */
  function chatKey(url) {
    try {
      const u = new URL(url),
        path = u.pathname.replace(/\/+$/, '');

      return /^(\/app|\/chat)?$/.test(path) ? '' : u.hostname.replace(/^www\./, '') + path;
    } catch(e) {
      return '';
    }
  }

  /* the id of the one session with an agent on the chat at `page`, else null */
  function linkedSession(sessions, page) {
    const key = chatKey(page),
      found = key ? sessions.filter(s => s.chats?.some(c => chatKey(c.url) == key)) : [];

    return found.length == 1 ? found[0].id : null;
  }

  /* the text of the checked prompts, '' for none */
  const promptText = names => names.map(n => PROMPTS[n]).filter(Boolean).join('\n\n');

  /* the command for a chat URL: { line } | { error }.
   *
   *   string  action  'planner', 'monitor', 'review', 'agent' or 'delegate'
   *   string  chat    a chat's URL; a site's start page means a new chat
   *   string  goal    the planner's goal
   */
  function actionLine(action, chat, goal = '') {
    const url = String(chat).trim(),
      site = siteOf(url),
      task = String(goal).replace(/\s+/g, ' ').trim();

    if(!site || /\s/.test(url)) return { error: 'not the URL of a known chat site' };
    if(action == 'planner' && !task) return { error: 'enter a goal' };
    /* a delegate is the site: no chat address */
    if(action == 'delegate') return { line: `/delegate add bridge:${site}` };

    const at = `chat=${/^\/(app|chat)?\/?$/.test(new URL(url).pathname) ? 'new' : url}`;

    if(action == 'planner') return { line: `/planner bridge:${site} ${FLAGS} ${at} ${task}` };
    if(action == 'agent') return { line: `/agent bridge:${site} ${at}` };
    if(action == 'review') return { line: `/review bridge:${site} ${at}` };
    return { line: `/agent bridge:${site} role=monitor monitor=on mode=auto ${at}` };
  }

  /* the command as the agent's form edits it: { line } | { error }.
   * a planner is edited as /agent, its goal is typed apart */
  function draftLine(action, chat) {
    const r = actionLine(action, chat, '-');

    return r.error || action != 'planner' ? r : { line: r.line.replace(/^\/planner /, '/agent ').replace(/ -$/, '') };
  }

  /* a draft for another chat: its site and address change, the options stay */
  function retarget(draft, fresh) {
    const word = re => [re, fresh.match(re)?.[0]];

    return [word(/\bbridge:\S+/), word(/\bchat=\S+/)].reduce((line, [re, w]) => (w ? line.replace(re, () => w) : line), draft);
  }

  /* the edited draft as it is sent: { line } | { error }.
   * kinds are the jobs a delegate is ticked for */
  function sendLine(action, draft, goal = '', kinds = []) {
    const task = String(goal).replace(/\s+/g, ' ').trim();

    if(action == 'delegate') return { line: [draft, ...kinds].join(' ') };
    if(action != 'planner') return { line: draft };
    return task ? { line: `${draft.replace(/^\/agent /, '/planner ')} ${task}` } : { error: 'enter a goal' };
  }

  /* the session the form is about: the one tapped, else the shown one, else
     the only one; null when none of these is listed */
  function formSession(sessions, tapped, shown) {
    const has = id => id != null && sessions.some(s => String(s.id) == String(id));

    return has(tapped) ? tapped : has(shown) ? shown : sessions.length == 1 ? sessions[0].id : null;
  }

  /* the chat page's address from the fragment the bookmarklet sets, '' if it
   * is none of a known chat */
  function hashPage(hash) {
    try {
      const u = decodeURIComponent(String(hash).slice(1));

      return siteOf(u) ? u : '';
    } catch(e) {
      return '';
    }
  }

  /* a keydown handler: Enter calls fn.
   * returns nothing, since a false from onkeydown cancels the keystroke */
  const onEnter = fn => e => {
    if(e.key != 'Enter') return;
    e.preventDefault();
    fn();
  };

  /* what the form offers, the first is preset */
  const LINKS = [
    ['open', 'Just open the session'],
    ['agent', 'The session uses this chat as an agent (/agent)'],
    ['delegate', 'The session uses this site as a delegate (/delegate)'],
    ['planner', 'This chat plans, the session works'],
    ['monitor', 'This chat monitors the session'],
    ['review', 'This chat reviews the session'],
  ];

  /* the jobs a delegate can be ticked for, KINDS of lib/agent/delegates.js */
  const KINDS = ['docs', 'build', 'summary', 'repetitive', 'other'];

  /* the form under the session list.
   *
   *   Element  box   where it goes
   *   function open  id -> void, shows that session
   *   function put   line -> void, sends it to the session shown
   *
   *   returns  { follow(sessions, shown) -> the picked id, tap(id), page(url) }
   */
  function setupForm(box, { open, put }) {
    const h = (tag, props, ...children) => {
      const node = Object.assign(document.createElement(tag), props);

      node.append(...children);
      return node;
    };
    const radio = ([value, text]) => h('label', {}, h('input', { type: 'radio', name: 'link', value, checked: value == 'open' }), ` ${text}`);
    const title = h('div', { className: 'muted' }),
      links = h('fieldset', {}, ...LINKS.map(radio)),
      url = h('input', { type: 'url', placeholder: 'chat URL' }),
      goal = h('input', { type: 'text', placeholder: 'goal' }),
      agent = h('div', { id: 'setupform', className: 'cform', hidden: true }),
      kinds = h('fieldset', {}, ...KINDS.map(k => h('label', {}, h('input', { type: 'checkbox', value: k }), ` ${k}`))),
      about = h('div', { className: 'muted', textContent: 'The main model asks it with spawn_agent. It is the site, not this chat, for every session. Ticked jobs go to it first; with none it is one candidate.' }),
      delegate = h('div', { hidden: true }, about, kinds),
      go = h('button', { type: 'button', textContent: 'Open' }),
      note = h('span', { className: 'muted' });
    let list = [],
      tapped = null,
      picked = null,
      shown = null,
      forms = null, // lib/form/web.js, once loaded
      draft = '',
      madeFor = '';

    /* the form of the agent the choice opens, on the line it will send */
    const paintAgent = () => {
      const r = ['open', 'delegate'].includes(chosen()) ? {} : draftLine(chosen(), url.value);

      if(!r.line) return void ((agent.hidden = true), (draft = madeFor = ''));
      if(madeFor != chosen()) draft = r.line;
      else draft = retarget(draft, r.line);
      madeFor = chosen();
      if(!forms?.paintForm(agent, draft, line => ((draft = line), paintAgent()))) return;
      agent.querySelector('.ftitle').textContent = chosen() == 'planner' ? '/planner' : draft.split(' ')[0];
      /* the address has its own box above */
      for(const { f, row } of agent.rows) if(f.name == 'chat') row.hidden = true;
    };

    const chosen = () => links.querySelector('input:checked').value;
    const paint = () => {
      const name = list.find(s => String(s.id) == String(picked))?.name;

      title.textContent = name ? `with session ${name}` : 'tap a session';
      url.hidden = chosen() == 'open';
      goal.hidden = chosen() != 'planner';
      delegate.hidden = chosen() != 'delegate';
      go.textContent = chosen() == 'open' ? 'Open' : 'Open and link';
      go.disabled = name == null;
      paintAgent();
    };

    links.onchange = () => ((note.textContent = ''), paint());
    go.onclick = () => {
      const checked = chosen() == 'open' ? {} : draftLine(chosen(), url.value),
        ticked = [...kinds.querySelectorAll('input:checked')].map(c => c.value),
        r = checked.line ? sendLine(chosen(), draft || checked.line, goal.value, ticked) : checked;

      note.textContent = r.error ?? '';
      if(r.error || picked == null) return;
      open(picked);
      if(r.line) put(r.line);
      links.querySelector('input').checked = true;
      paint();
    };
    url.onkeydown = goal.onkeydown = onEnter(() => go.onclick());
    url.oninput = paintAgent;
    import('./lib/form/web.js').then(
      m => ((forms = m), paintAgent()),
      e => console.warn('command forms:', e),
    );

    box.append(title, links, url, goal, agent, delegate, go, note);
    paint();
    return {
      follow(sessions, current) {
        /* the shown session changed: the form goes with it */
        if(current !== shown) tapped = null;
        shown = current;
        list = sessions;
        picked = formSession(sessions, tapped, current);
        paint();
        return picked;
      },
      tap: id => (tapped = id),
      page: u => ((url.value = u), paintAgent()),
    };
  }

  /* a WebSocket look-alike whose frames go over a port that arrives later.
   *
   *   Promise  port  resolves to a MessagePort
   */
  function portSocket(port) {
    let current = null;

    port.then(p => {
      p.onmessage = e => current?.hear(e.data);
    });

    return class {
      constructor() {
        this.readyState = 0;
        current = this;
        port.then(p => p.postMessage({ ws: 'open' }));
        this.port = port;
      }
      send(data) {
        port.then(p => p.postMessage({ ws: 'send', data }));
      }
      close() {
        this.hear({ ws: 'closed' });
      }
      hear(m) {
        if(m?.ws == 'opened') {
          this.readyState = 1;
          this.onopen?.();
        } else if(m?.ws == 'data') this.onmessage?.({ data: m.data });
        else if(m?.ws == 'page') this.onpage?.(m.url);
        else if(m?.ws == 'closed' && this.readyState != 3) {
          this.readyState = 3;
          this.onclose?.();
        }
      }
    };
  }

  /* the action row above the input; put(line) sends a line as if typed,
   * insert(text) puts text into the chat page's input box */
  function actions(bar, { put, insert }) {
    const h = (tag, props, ...children) => {
      const node = Object.assign(document.createElement(tag), props);

      node.append(...children);
      return node;
    };
    const check = (value, label) => h('label', {}, h('input', { type: 'checkbox', value, checked: value == 'emulated' }), ` ${label}`);
    const pick = h('select', { title: 'action' }, ...[['prompt', 'System prompt'], ['planner', 'Planner'], ['monitor', 'Monitor']].map(([value, text]) => h('option', { value }, text))),
      url = h('input', { type: 'url', placeholder: 'chat URL' }),
      goal = h('input', { type: 'text', placeholder: 'goal' }),
      checks = h('span', {}, check('emulated', 'emulated tool calls'), check('clipboard', 'clipboard recon')),
      go = h('button', { type: 'button' }),
      note = h('span', { className: 'muted' });
    const paint = () => {
      checks.hidden = pick.value != 'prompt';
      url.hidden = pick.value == 'prompt';
      goal.hidden = pick.value != 'planner';
      go.textContent = { prompt: 'Put in chat box', planner: 'Start', monitor: 'Start' }[pick.value];
      note.textContent = '';
    };

    pick.onchange = paint;
    go.onclick = () => {
      note.textContent = '';
      if(pick.value == 'prompt') {
        const text = promptText([...checks.querySelectorAll('input:checked')].map(c => c.value));

        if(text) insert(text);
        note.textContent = text ? 'done: send it in the chat' : 'check one';
        return;
      }
      const r = actionLine(pick.value, url.value, goal.value);

      if(r.line) put(r.line);
      note.textContent = r.error ?? '';
    };
    goal.onkeydown = onEnter(() => go.onclick());

    bar.append(pick, checks, url, goal, go, note);
    paint();
    return { page: u => (url.value = u) };
  }

  /* true for a view belonging to one chat page: the userscript's (&embed) or
     the one web/pop.js opens (&t=) */
  function isPopped(search) {
    const p = new URLSearchParams(search);

    return p.get('view') == 'chat' && (p.has('embed') || p.has('t'));
  }

  const api = { isPopped, siteOf, actionLine, formSession, linkedSession, promptText, portSocket, onEnter, draftLine, retarget, sendLine, hashPage };

  if(typeof document === 'undefined') return void (globalThis.phalanxChatView = api);

  const params = new URLSearchParams(location.search);

  if(params.get('view') != 'chat') return;

  const embed = params.has('embed'),
    root = document.documentElement;

  root.dataset.view = 'chat';
  window.phalanxPopped = isPopped(location.search);
  if(embed) root.dataset.embed = '';

  let insert = text => navigator.clipboard?.writeText(text),
    view = null,
    page = '';

  /* the chat page's address changed */
  const arrive = u => {
    page = u;
    view?.page(u);
    window.phalanxSetup?.page(u);
  };

  if(embed) {
    /* the first port from the frame's parent or the window's opener */
    let port = null;
    const arrived = new Promise(resolve => {
      addEventListener('message', e => {
        if(port || e.data?.phalanx != 'port' || !e.ports[0] || (e.source != parent && e.source != opener)) return;
        port = e.ports[0];
        resolve(port);
      });
    });
    const Socket = portSocket(arrived);

    insert = text => port?.postMessage({ insert: text });
    window.phalanxLinked = sessions => linkedSession(sessions, page);
    window.phalanxSocket = () => {
      const s = new Socket();

      s.onpage = arrive;
      return s;
    };
    opener?.postMessage({ phalanx: 'ready' }, '*');
  } else {
    /* opened by web/pop.js: a logged-in page of its own, so it keeps the real
     * websocket; only the address and inserts go over the opener's port */
    page = hashPage(location.hash);
    window.phalanxLinked = sessions => linkedSession(sessions, page);
    addEventListener('message', e => {
      if(!opener || e.source != opener || e.data?.phalanx != 'port' || !e.ports[0]) return;

      const port = e.ports[0];

      insert = text => port.postMessage({ insert: text });
      port.onmessage = m => m.data?.ws == 'page' && arrive(m.data.url);
    });
    opener?.postMessage({ phalanx: 'ready' }, '*');
  }

  addEventListener('DOMContentLoaded', () => {
    const bar = document.getElementById('actions'),
      input = document.getElementById('input');

    /* a line sent as if typed, what was being typed stays */
    const put = line => {
      const typed = input.value;

      input.value = line;
      document.getElementById('inputbar').requestSubmit();
      input.value = typed;
      input.dispatchEvent(new Event('input'));
    };
    const box = Object.assign(document.createElement('div'), { id: 'setup' });

    bar.hidden = false;
    view = actions(bar, { insert: t => insert(t), put });
    document.getElementById('sppop').append(box);
    window.phalanxSetup = setupForm(box, { open: id => window.phalanxOpen(id), put });
    if(page) view.page(page), window.phalanxSetup.page(page);
  });
})();
