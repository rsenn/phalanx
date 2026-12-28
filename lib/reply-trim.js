/**
 * replyTrimmer: cuts blank runs at both ends of a streamed reply.
 *
 * ```js
 * const cut = replyTrimmer();
 * cut('\n\nHello ') + cut('world.\n') + cut('\n');   // 'Hello world.'
 * ```
 *
 *   boolean  keepStart  a continuation: the start goes on from shown text, so its leading blanks stay
 *   string   token      the next piece of the reply
 *
 *   returns  the part to show now; trailing whitespace is held back until more text follows, and dropped at the end
 */
export function replyTrimmer(keepStart = false) {
  let opening = !keepStart;
  let held = '';
  return token => {
    let shown = held + (opening ? token.replace(/^\s+/, '') : token);
    if(shown) opening = false;
    held = /\s+$/.exec(shown)?.[0] ?? '';
    return shown.slice(0, shown.length - held.length);
  };
}

/* where a call written as text begins (lib/clients/text-tool-calls.js);
   a DSML wrapper tag counts even with nothing after it */
export const CALL_MARK = /<\uff5c+DSML\uff5c+\s*(?:tool_calls|function_calls|calls)>|<(?:\uff5c+DSML\uff5c+\s*)?(?:tool_calls?>|function_calls>|calls>(?=\s*<)|(?:tool_call|invoke)\s+name=)|<function=[\w.-]+>/;

/**
 * callHider: keeps a tool call the model wrote as XML text off the screen.
 *
 * ```js
 * const hide = callHider();
 * hide.push('Launching: <tool_') + hide.push('call>\n<function=x>...');   // 'Launching: '
 * hide.flush();                                                         // '' (the held rest is the call)
 * ```
 *
 *   string  token  the next piece of the reply
 *
 *   returns  the part to show; a trailing "<..." that may still become a marker is held until the next piece
 */
export function callHider() {
  let buf = '';
  let hidden = false;
  return {
    push(token) {
      if(hidden) return '';
      buf += token;
      const m = CALL_MARK.exec(buf);
      if(m) {
        hidden = true;
        const out = buf.slice(0, m.index);
        buf = '';
        return out;
      }
      const i = buf.lastIndexOf('<');
      if(i >= 0 && buf.length - i < 24 && !buf.slice(i).includes('>')) {
        const out = buf.slice(0, i);
        buf = buf.slice(i);
        return out;
      }
      const out = buf;
      buf = '';
      return out;
    },
    /** what was held back at the end of the reply (nothing once a call began) */
    flush() {
      const out = hidden ? '' : buf;
      buf = '';
      return out;
    }
  };
}
