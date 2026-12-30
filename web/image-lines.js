/* image-lines: the /image lines the page writes into the input.
 *
 * ```js
 * imageLine({ edit: '/p/a b.png', prompt: 'redder' });  // '/image -e "/p/a b.png" redder'
 * ```
 */

const quote = v => (/[\s"']/.test(v) ? (v.includes('"') ? `'${v}'` : `"${v}"`) : v);

/* the line of a request; options before the prompt, which ends the line.
 *
 *   object  { prompt, model, size, n, refs, edit, mask }, all optional
 *
 *   returns  '/image ... PROMPT', with a trailing blank when prompt is empty
 */
export function imageLine({ prompt = "", model = "", size = "", n = 1, refs = [], edit = "", mask = "" }) {
  const words = ["/image"];

  if(model) words.push("--model", quote(model));
  if(size) words.push("-s", size);
  if(+n > 1) words.push("-n", String(+n));
  if(edit) words.push("-e", quote(edit));
  if(mask) words.push("-m", quote(mask));
  for(const r of refs) words.push("-r", quote(r));

  const text = prompt.replace(/\s+/g, " ").trim();

  if(text.startsWith("-")) words.push("--");
  return `${words.join(" ")} ${text}`;
}

/* the same request again, from a history entry or an image event; a pasted
 * picture is gone by then and is left out, inputs hold the mask last */
export function retryLine({ prompt, model, size, n, inputs = [], edit = false, mask = false }) {
  const files = inputs.filter(f => f !== "attached");
  const m = mask ? files.pop() : "";
  const e = edit ? files.shift() : "";

  return imageLine({ prompt, model, size, n, refs: files, edit: e, mask: m });
}
