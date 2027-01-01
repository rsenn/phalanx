/* pop: the chat view in a window of its own, without the userscript (web/pop.html).
 *
 * phalanxPop() is sent to a chat page as text (bookmarklet or console), so it
 * uses nothing outside itself. */

/* opens the view and serves its two wants: the page's address, and text for
 * the input box.
 *
 *   string  view  .../console.html?view=chat
 */
function phalanxPop(view) {
  const origin = new URL(view).origin;

  window.phalanxPopOff?.();
  /* t= reloads a window already open, which then asks for a new port */
  const win = window.open(`${view}&t=${Date.now()}#${encodeURIComponent(location.href)}`, 'phalanx-chat', 'popup,width=520,height=720');

  if(!win) return console.warn('phalanx: allow pop-ups for this site');

  let port = null,
    at = location.href;

  /* into the focused or last visible input box; it is never sent from here */
  const insert = text => {
    const editable = el => el?.matches?.('textarea, [contenteditable="true"], [contenteditable=""]');
    const box = editable(document.activeElement) ? document.activeElement : [...document.querySelectorAll('textarea, [contenteditable="true"]')].filter(el => el.offsetParent).pop();

    if(!box) return void navigator.clipboard?.writeText(text);
    box.focus();
    document.execCommand('insertText', false, text);
  };
  const hear = e => {
    if(e.source !== win || e.origin !== origin || e.data?.phalanx !== 'ready') return;

    const channel = new MessageChannel();

    port = channel.port1;
    port.onmessage = m => typeof m.data?.insert === 'string' && insert(m.data.insert);
    win.postMessage({ phalanx: 'port' }, origin, [channel.port2]);
    port.postMessage({ ws: 'page', url: location.href });
  };
  /* chat sites change the address without a reload */
  const timer = setInterval(() => {
    if(location.href !== at) port?.postMessage({ ws: 'page', url: (at = location.href) });
  }, 1000);

  addEventListener('message', hear);
  window.phalanxPopOff = () => {
    removeEventListener('message', hear);
    clearInterval(timer);
  };
}

/* the two things pop.html offers, for the console at `base` */
function popCommands(base) {
  const view = new URL('console.html?view=chat', base).href;

  return {
    short: `open('${view}&t='+Date.now()+'#'+encodeURIComponent(location.href),'phalanx-chat','popup,width=520,height=720')`,
    bookmarklet: `javascript:${encodeURIComponent(`void(${phalanxPop})(${JSON.stringify(view)})`)}`,
  };
}

globalThis.phalanxPopCommands = popCommands;

if(typeof document !== 'undefined') {
  const { short, bookmarklet } = popCommands(location.href);

  document.getElementById('short').textContent = short;
  document.getElementById('mark').href = bookmarklet;
}
