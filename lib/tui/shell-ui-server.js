/* serves the 3-pane page and its state on 127.0.0.1:PORT (doc/17_ARCHITECTURE.md section 9).
 *
 *   const server = startShellUi(ui, 8787);   // ui is a ShellUi
 *   server.stop();
 */
import { serve, Response } from 'serve';
import { PAGE } from './shell-ui.js';

export function startShellUi(ui, port) {
  return serve({
    port,
    hostname: '127.0.0.1',
    fetch(req) {
      const { pathname } = new URL(req.url);

      if(pathname === '/state') return Response.json(ui.snapshot(), { headers: { 'cache-control': 'no-store' } });
      if(pathname === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      return new Response('not found', { status: 404 });
    },
  });
}
