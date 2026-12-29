/* keepLoaded: hold a local model in memory while an agent uses it.
 *
 * ```js
 * const release = keepLoaded(client, { note, warn });
 * release(); // the last holder of the model hands it back to Ollama
 * ```
 *
 *   object    client      with load() and release(); any other is left alone
 *   function  note, warn  one line about the load
 *
 *   returns  the function that lets go, once
 */
const holders = new Map(); /* 'host:port/model' -> open agents */

export function keepLoaded(client, { note, warn }) {
  if(typeof client.load !== 'function') return () => {};

  const key = `${client.host}:${client.port}/${client.model}`,
    start = Date.now();

  holders.set(key, (holders.get(key) ?? 0) + 1);

  const loaded = client.load().then(
    () => note(`${client.model} is loaded and stays loaded (${Math.round((Date.now() - start) / 1000)}s)`),
    e => warn(`${client.model} did not load: ${e.message}`),
  );
  let held = true;

  return () => {
    if(!held) return;
    held = false;
    holders.set(key, holders.get(key) - 1);
    if(holders.get(key)) return;
    /* after the load, or its keep_alive would win */
    loaded.then(() => holders.get(key) || client.release()).catch(e => warn(`${client.model} stays loaded: ${e.message}`));
  };
}
