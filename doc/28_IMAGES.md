# Images

What phalanx does with pictures: making and editing them with `/image`, sending
them to a chat model, and both in the web app. `09_MODALITIES.md` holds the
measurements of what each gateway route and model takes.

## `/image` (TUI, web, phalanx-ctl)

```
/image [-r REF]... [-p FILE] [-e FILE|last [-m MASK.png]] [-o FILE]
       [--model NAME] [-s WxH] [-n 1..4] [--open] PROMPT
```

| option | meaning |
|---|---|
| `-r REF` | a reference picture, may repeat |
| `-p FILE` | the prompt is read from a file (text after it is appended) |
| `-e FILE`, `-e last` | edit that picture; `-e [image #1]` edits an attached or pasted one |
| `-m MASK.png` | with `-e`: only the see-through pixels of the mask are repainted |
| `-o FILE` | output name; an existing file is never replaced (`dash-2.png`) |
| `--model NAME` | `gemini-image` (chat-bridge), `freellm/ID` (gateway), else the provider's |
| `-s WxH`, `-n N` | size and count; not for `gemini-image`, which makes one of its own size |

- `/model image` sets the model of the session; bare, the TUI offers the
  gateway's image models with what each takes (`edit: mask | yes | -`).
- A source picture or mask for a gateway model that takes none is refused
  before anything is sent, so no quota is spent on it.
- A request is sent once, never retried. With the TUI on it runs as a job:
  `/image jobs`, `/image cancel N`.
- Each picture is reported with the model that drew it and the day's count, and
  kept in `~/.cache/phalanx/images.jsonl` (`/image history [N]`). A failed or
  cancelled request is kept too, with its error and how long it ran, so that it
  can still be read once the screen is gone; it counts no picture.
- Pictures stored by chat-bridge have versions: `/image list`, `info`, `ops`,
  `link`, `get`, `refine`.

### Cap for control clients

A session makes at most 10 pictures a day (UTC) on lines of `phalanx-ctl` or
the web app; `PHALANX_IMAGE_LIMIT` sets another number. Lines typed at the
terminal are not counted. A picture is counted when it is asked for, failed
or not: the request can cost quota either way.

## Pictures and the chat model

`/attach FILE`, Ctrl-V and a drop put `[Image #N]` into the line. A model that
reads pictures gets them with the prompt; with `/image` they are references.
Pictures a chat reply links to are saved as files.

## Web app

The picture button opens one panel: a form (prompt, model, references, size,
count), the running jobs with their time and Cancel, and the gallery.

- **Results in the transcript**: a finished picture is shown with Download,
  Edit, Reference, Mask and Retry. All but Download and Mask put a `/image`
  line into the input, to be read and sent by hand: a picture costs quota.
- **Mask**: paint with a finger or the mouse over the picture; the painted
  part is made see-through, the mask is uploaded and the `/image -e -m` line
  is put into the input.
- **Gallery**: the local history, newest first, the versions of a stored image
  together.
- **Attach, paste, drop** work whatever the chat model reads. A picture goes
  with the next `/image` line, or with a prompt when the model reads pictures;
  otherwise it stays in the tray.
- **Serving**: `GET /picture?path=` serves only files named by the history and
  uploads, behind the login; `GET /pictures` lists the history.

The session tells the page with two control events:

```
{ type: "image",     files, prompt, model, served, inputs, size, n, id?, version? }
{ type: "image_job", id, label, since, done?, error? }
```

## Not there

- No inline kitty or sixel preview in the TUI: the transcript rewraps and
  redraws its lines, which breaks those sequences. `timg` draws block
  characters instead.
- The chat model has no tool to make a picture and judge it (TODO Y29, after
  a quota guard of its own).
