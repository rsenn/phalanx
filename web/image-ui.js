/* image-ui: pictures in the web app (doc/28_IMAGES.md): result cards, running
 * jobs, the mask painter and the picture panel with form and gallery.
 *
 * ```js
 * const ui = await import('./image-ui.js');
 * const pictures = ui.pictures({ put, cancel, upload, attach });
 * transcript.append(pictures.result(event));
 * ```
 *
 * put(line) writes the composer, cancel(id) stops a job, upload(blob, name)
 * resolves to the saved path, attach() opens the file chooser. Nothing is sent
 * from here: a picture costs quota.
 */
import { imageLine, retryLine } from "./image-lines.js";

const SIZES = ["", "1024x1024", "1024x768", "768x1024", "1280x720", "720x1280", "512x512"];

const make = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);

  e.append(...children);
  return e;
};

const button = (textContent, onclick, title = "") => make("button", { type: "button", textContent, onclick, title });

/* under the page's own path, which a reverse proxy may prefix */
const here = () => `${location.protocol}//${location.host}${location.pathname.endsWith("/") ? location.pathname : `${location.pathname}/`}`;
const src = (path, more = "") => new URL(`picture?path=${encodeURIComponent(path)}${more}`, here()).href;

/* an overlay over the page, closed by its button or a press beside it */
function overlay(cls, ...children) {
  const box = make("div", { className: `picbox ${cls}` }, ...children);
  const veil = make("div", { className: "picveil" }, box);
  const close = () => veil.remove();

  box.prepend(button("\u00d7", close, "close"));
  box.firstChild.className = "picclose";
  veil.onpointerdown = e => e.target === veil && close();
  document.body.append(veil);
  return { box, close };
}

export function pictures({ put, cancel, upload, attach, line }) {
  const jobs = new Map(); // id -> element
  let panel = null,
    models = new Set(["gemini-image"]),
    ticking = 0;

  const use = text => {
    panel?.close();
    put(text);
  };

  /* -r joins a /image line already being written */
  const reference = file => {
    const old = line();

    use(/^\/image\s/.test(old) ? old.replace(/^\/image/, imageLine({ refs: [file] }).trimEnd()) : imageLine({ refs: [file] }));
  };

  /* one picture with what can be done with it */
  const figure = (file, entry) =>
    make(
      "figure",
      {},
      make("img", { src: src(file), loading: "lazy", alt: entry.prompt ?? "", onclick: () => window.open(src(file), "_blank", "noopener") }),
      make(
        "figcaption",
        {},
        make("a", { href: src(file, "&dl=1"), textContent: "Download", download: file.split("/").pop() }),
        button("Edit", () => use(imageLine({ model: entry.model, edit: file })), "change this picture"),
        button("Reference", () => reference(file), "use it as a reference"),
        button("Mask", () => paint(file, entry.model), "paint the region to change"),
        button("Retry", () => use(retryLine(entry)), "the same request again"),
      ),
    );

  const card = entry =>
    make(
      "div",
      { className: "piccard" },
      make("div", { className: "picnote", textContent: `${entry.served ?? entry.model}: ${entry.prompt}` }),
      make("div", { className: "picrow" }, ...entry.files.map(f => figure(f, entry))),
    );

  /* paint with a finger over the picture; painted pixels are see-through in
   * the mask, which is what -m repaints */
  function paint(file, model) {
    panel?.close();

    const img = make("img", { src: src(file), draggable: false });
    const canvas = make("canvas");
    const stack = make("div", { className: "picpaint" }, img, canvas);
    const note = make("div", { className: "picnote", textContent: "paint what is to change" });
    const brush = make("input", { type: "range", min: 2, max: 20, value: 7, title: "brush size" });
    const clear = () => canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    let last = null,
      painted = false;

    const done = async () => {
      if(!painted) return void (note.textContent = "nothing painted yet");

      const mask = make("canvas", { width: canvas.width, height: canvas.height });
      const g = mask.getContext("2d");

      g.fillRect(0, 0, mask.width, mask.height);
      g.globalCompositeOperation = "destination-out";
      g.drawImage(canvas, 0, 0);
      note.textContent = "uploading the mask ...";

      const blob = await new Promise(r => mask.toBlob(r, "image/png"));

      try {
        const path = await upload(blob, "mask.png");

        view.close();
        put(imageLine({ model, edit: file, mask: path }));
      } catch(e) {
        note.textContent = String(e.message ?? e);
      }
    };

    const view = overlay(
      "painter",
      note,
      stack,
      make(
        "div",
        { className: "picbar" },
        brush,
        button("Clear", () => (clear(), (painted = false))),
        button("Use mask", done),
      ),
    );

    img.onload = () => {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
    };

    const at = e => {
      const r = canvas.getBoundingClientRect();

      return [((e.clientX - r.left) * canvas.width) / r.width, ((e.clientY - r.top) * canvas.height) / r.height];
    };
    const stroke = e => {
      const g = canvas.getContext("2d");
      const to = at(e);

      g.strokeStyle = "#f0f";
      g.lineCap = g.lineJoin = "round";
      g.lineWidth = (brush.value / 100) * canvas.width;
      g.beginPath();
      g.moveTo(...last);
      g.lineTo(...to);
      g.stroke();
      last = to;
      painted = true;
    };

    canvas.onpointerdown = e => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      last = at(e);
      stroke(e);
    };
    canvas.onpointermove = e => last && stroke(e);
    canvas.onpointerup = canvas.onpointercancel = () => (last = null);
  }

  /* a line per running job: what it makes, since when, Cancel */
  const jobLine = job => {
    const time = make("span", { className: "pictime" });

    time.dataset.since = job.since;
    return make("div", { className: "picjob" }, make("span", { textContent: `picture ${job.id}: ${job.label}` }), time, button("Cancel", () => cancel(job.id)));
  };

  const tick = () => {
    for(const t of document.querySelectorAll(".pictime")) t.textContent = `${Math.max(0, Math.round((Date.now() - t.dataset.since) / 1000))}s`;
    if(!jobs.size) clearInterval(ticking), (ticking = 0);
  };

  /* returns the element of a new job to put into the transcript, else null */
  function job(ev) {
    let el = jobs.get(ev.id);

    if(ev.done) {
      jobs.delete(ev.id);
      for(const e of [el?.inline, el?.listed]) {
        if(!e) continue;
        if(ev.error) e.replaceChildren(`picture ${ev.id}: ${ev.error}`);
        else e.remove();
      }
      return null;
    }

    if(el) return null;
    el = { inline: jobLine(ev), job: ev };
    jobs.set(ev.id, el);
    ticking ||= setInterval(tick, 1000);
    tick();
    return el.inline;
  }

  /* the gallery: newest first, the versions of a stored image together */
  function gallery(entries) {
    const groups = new Map();

    entries.forEach((e, i) => {
      const key = e.id ? `id:${e.id}` : i;

      groups.set(key, [...(groups.get(key) ?? []), e]);
    });

    return [...groups.values()].map(list =>
      make(
        "div",
        { className: "picgroup" },
        ...(list.length > 1 ? [make("div", { className: "picnote", textContent: `${list.length} versions of ${list[0].id}` })] : []),
        ...list.map(card),
      ),
    );
  }

  /* the panel: form, running jobs, gallery */
  async function open() {
    const prompt = make("textarea", { rows: 3, placeholder: "what to draw" });
    const model = make("input", { type: "text", placeholder: "session's model", spellcheck: false, autocapitalize: "off" });
    const list = make("datalist", { id: "picmodels" });
    const size = make("select", {}, ...SIZES.map(s => make("option", { value: s, textContent: s || "usual size" })));
    const count = make("select", {}, ...[1, 2, 3, 4].map(n => make("option", { value: n, textContent: `${n}\u00d7` })));
    const running = make("div", {}, ...[...jobs.values()].map(j => (j.listed = jobLine(j.job))));
    const shelf = make("div", { className: "picshelf", textContent: "loading ..." });
    const write = () => use(imageLine({ prompt: prompt.value, model: model.value.trim(), size: size.value, n: count.value }));

    model.setAttribute("list", "picmodels");
    panel?.close();
    panel = overlay(
      "panel",
      make("div", { className: "picform" }, prompt, make("div", { className: "picbar" }, model, list, size, count, button("Attach references", attach), button("Write line", write))),
      running,
      shelf,
    );
    tick();

    try {
      const entries = await (await fetch(new URL("pictures", here()))).json();

      for(const e of entries) models.add(e.model);
      list.replaceChildren(...[...models].map(value => make("option", { value })));
      shelf.replaceChildren(...gallery(entries));
      if(!entries.length) shelf.textContent = "no pictures made yet";
    } catch(e) {
      shelf.textContent = `cannot load the gallery: ${e.message ?? e}`;
    }
  }

  return { result: card, job, open };
}
