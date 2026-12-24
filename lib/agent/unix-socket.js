/**
 * unix-socket: what a `Bun.listen`/`Bun.connect` UNIX socket leaves to the
 * caller: the path limit, queued writes and splitting the input into lines.
 *
 * ```js
 * const out = outbox(socket);           // in open()
 * out.send('hello\n');                  // false: the peer is gone
 * void out.flush();                     // in drain(), which returns nothing
 * const feed = lineReader(line => {});  // feed(chunk) in data()
 * ```
 */

/** throws when `path` does not fit into a sockaddr_un, which holds 107 bytes */
export function checkUnixPath(path) {
  const n = new TextEncoder().encode(path).length;

  if(n > 107) throw new Error(`bad Unix socket path (${n} bytes, at most 107): ${path}`);
}

/* a socket takes what fits; the rest waits here for drain */
export function outbox(socket) {
  const queue = [];

  const flush = () => {
    while(queue.length) {
      const n = socket.write(queue[0]);

      if(n < 0) return false;

      if(n < queue[0].length) {
        queue[0] = queue[0].subarray(n);
        break;
      }

      queue.shift();
    }

    return true;
  };

  return {
    flush,
    send(text) {
      queue.push(new TextEncoder().encode(text));
      return flush();
    },
  };
}

/* chunks in, `onLine(line)` for every complete line, without the newline */
export function lineReader(onLine) {
  const dec = new TextDecoder();
  let buf = '';

  return chunk => {
    buf += dec.decode(chunk, { stream: true });

    let nl;
    while((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);

      buf = buf.slice(nl + 1);
      onLine(line);
    }
  };
}
