# Which gateway models take images and audio

The freellmapi `/v1/models` catalog declares image input
(`supports_vision`) and tools, nothing about audio or video. The
dashboard has more; a probe covers what neither says.

## Capability tags and commands (decided 2026-12-30)

Reading and generating are separate tags, for every provider:

| tag | the model | tag | the model |
|---|---|---|---|
| `tools` | calls tools | `imggen` | makes images |
| `img` | reads images | `vidgen` | makes video |
| `aud` | hears audio in chat | `tts` | text to speech |
| `vid` | watches video | `stt` | speech to text |

`emb dec srch fus` stay as they are. `+vid` and `+aud` no longer mean
generation or speech endpoints.

Where a tag comes from (a fresh probe "no" beats every declaration):

- the model list of the endpoint: `supports_vision`, `supports_tools`
  (freellmapi); `architecture.input_modalities` / `output_modalities`
  (OpenRouter shape);
- Ollama `/api/show` capabilities: `vision`, `audio`, `speech` (read as
  tts), `image` (imggen), `embedding`, `tools`;
- the freellmapi dashboard: the media, embedding, decision, search and
  fusion lists;
- the probe cache. Gemini declares nothing, so only probes speak there.

A tag nobody declared counts as no: `+cap` wants a known yes.

Commands:

- `/model caps [FILTER]`: per tag, how many models of this provider have
  it and which; FILTER naming one model lists its tags.
- `/model list +img -tools`: the existing selector, now for Ollama too.
- `/gateway media [image|video|tts|stt] [FILTER] [all]`: the gateway's
  media models (not chat ids, so `/model` cannot list them); usable ones,
  `all` adds those disabled or without a key.
  - Columns: the model id (the whole specifier, never cut), provider, for
    images `edit`, requests today and this month, the quota label wrapped.
  - `edit` mirrors the gateway's `canEditImageRow`, which no endpoint
    reports: aihorde edits and masks, cloudflare FLUX.2 edits.
- Where a picture request goes: `freellm/ID` to the gateway whatever the
  session runs on (`$FREELLMAPI_URL`, `$FREELLMAPI_KEY`), a bare id to the
  session's provider. `/model image` on a gateway session stores
  `freellm/ID`, so the choice survives a change of provider.
- The gateway gets JSON on `/images/generations` always: `image` (a list
  of data URLs) and `mask`; it has no `/images/edits`. It reads every
  picture as a source, so a reference needs a model that edits too.
  Open: which mask pixels aihorde repaints.
- `/model image [ID|off]`: the model `/image` uses in this session. A media
  model is no chat model, so this leaves the chat model alone. `PROVIDER/ID`
  is accepted and cut to `ID`, the only form the gateway takes.

## Sources, in order

1. Dashboard `GET /api/models` (needs `FREELLMAPI_DASHBOARD_TOKEN`):
   `supportsVision` per row. A model id is "image: yes" when any row
   with that `modelId` has it. Ids match `/v1/models` ids when equal
   (110 of 240 do; the rest are provider-prefixed spellings).
2. Dashboard `GET /api/media`: enabled entries per `modality`:
   `transcription` (speech to text, `/v1/audio/transcriptions`) and
   `audio` (text to speech, `/v1/audio/speech`). These are separate
   endpoints, not chat models that accept audio.
3. Probe (`--probe`, uses quota): the only way to learn whether a chat
   model accepts `input_audio`. A model "understands" a modality when it
   answers a question about a known input correctly, not when it merely
   accepts the request.
   - image: 64x64 PNG, left half red, right half blue; reply must name
     both colours.
   - audio: 2 s spoken "seven blue horses" (wav, 16 kHz, ffmpeg flite)
     as `input_audio`; reply must contain "horses".
   - candidates: `execution_status` ready and an id that looks
     multimodal (vision, vl, omni, audio, gpt-4o, gemini, pixtral, ...);
     `--match RE` or `--all` widens it; `auto` is never probed
     (791 models x 2 requests would burn the free quota).
   - verdict: `true` reply matched; `false` HTTP 400/404/415/422 or a
     reply that does not match; not stored (retry later): 401/403/429/
     5xx, timeout, empty reply.

## Cache

`~/.cache/phalanx/modalities.json`:
`{ version: 1, declared: { at, image: [id], transcription: [id], speech: [id] }, models: { ID: { image?: V, audio?: V } } }`
with `V = { ok, at, note? }`. `modalityOf(cache, id, kind)`: a probe
verdict younger than 30 days wins, else `declared.image` for images,
else undefined. Refreshed by running the tool, never automatically.

## Code

`lib/gateway/modalities.js`, `lib/gateway/probe-assets.js` (base64
inputs), `tools/modality-probe.js`, `tests/test-modalities.js`. Not
wired into sessions yet.

## Pasting images and audio into the TUI (decided 2026-12-10)

A terminal paste carries text only, so, like Claude Code:
- **Ctrl-V** reads the clipboard image (`wl-paste --type image/png` on
  Wayland, else `xclip -selection clipboard -t image/png -o`) and puts a
  label `[Image #1]` in the input line at the cursor. No image in the
  clipboard: a one-line note, nothing inserted.
- **A pasted path** (one line, quotes and `file://` stripped, `~`
  expanded) to an existing `.png .jpg .jpeg .webp .gif` or `.wav .mp3`
  file is attached the same way, as `[Image #N]` / `[Audio #N]`.
- Labels count up per session. Only labels still in the prompt text when
  it is sent are attached: deleting the label drops the attachment.
- Message shape: `{ role: 'user', content, attachments: [{ kind, mime,
  data (base64), label }] }`. Limits: image 5 MB, audio 10 MB.
- Wire: OpenAI `image_url` (data URL) and `input_audio {data, format}`;
  Gemini `inlineData`; Ollama `images: [base64]` (audio dropped).
- Old turns: `elideOldTurns` drops the `data` of attachments of turns
  before the last (the label and the model's own reply stay), so a
  picture is not resent every round. session.json never stores `data`.
- Warning (not a block): if `modalityOf(cache, model, kind) === false`
  for the current model, the prompt says so before it is sent.
- Code: `lib/attach/attachments.js` (pure: labels, path kinds, store,
  message parts), `lib/attach/clipboard.js` (clipboard, file reading).

## Attachments from phalanx-ctl (decided 2026-12-17)

`phalanx-ctl send --attach FILE... LINE` (also `--image`, `--audio`: same,
the kind comes from the extension) sends
`{"type":"submit","line":LINE,"files":[ABSOLUTE PATH]}` on the control
socket. The session (same machine) reads each file with
`readAttachmentFile`, puts it in the `AttachStore` and appends the labels
to the line (`LINE [Image #1] [Audio #1]`); from there it is a typed
prompt. A refused file (unknown type, too large) is printed as a note and
the rest still goes. Paths, not base64, on the wire: a 10 MB clip would
be a 13 MB line.

## Images from the web page (decided 2026-12-18)

The web console attaches images the way `phalanx-ctl send --attach` does:
- The clip button, paste and drop show only when the model in use has
  `img` in its `/model` row (`caps`). Nothing else is offered.
- Each file is POSTed (raw body) to `/upload?name=pic.png`: png jpg webp
  gif, 5 MB. `web/server.js` saves it as
  `$XDG_RUNTIME_DIR/phalanx/uploads/<id>-<name>`, answers `{path}` or
  `{error}`, and removes files older than an hour on the next upload.
- The input message then has `files: [path]`; the server keeps only paths
  that are direct children of the uploads dir and writes
  `{"type":"submit","line","files"}` to the session socket. From there it
  is the ctl route (labels `[Image #N]`, the same limits and wire format).
- Only on a line that is not a slash command; an image with no text is
  allowed. Same machine as the session (phalanxd runs as the user).

## Capabilities column of /model health (decided 2026-12-10)

- A `Capabilities` column after `Quota / Reset`: tags `img vid aud emb
  dec srch fus` (the dashboard's model tabs), `-` when none.
  - The tags are those of "Capability tags and commands" above.
  - Sources, all in the `declared` part of the cache (refreshed by
    `tools/modality-probe.js`): `/api/models`, `/api/media`,
    `/api/embeddings`, `/api/decisions/models`, `/api/search/engines`,
    `/api/settings/fusion`.
  - Ids match when equal after dropping a provider path and `:free`
    (`meta/llama-3.2-11b-vision-instruct:free` = `llama-3.2-11b-vision-instruct`).
    Most media, embedding and search entries are not chat ids, so their
    tags rarely show in a chat-model table; they are there for ids that do match.
- Narrower: `Context` is headed `Ctx`; `Quota / Reset` shows the time
  back (`14h 34m · 19:46`) and no longer repeats the status word.

## Audio and the route (found 2026-12-17, corrected 2026-12-18)

Which provider serves a model decides whether `input_audio` arrives. For
`nemotron-3-nano-omni-30b-a3b-reasoning` (4 s clip) the reply says
`model: nvidia/...:free` when it was heard (transcribed correctly) and
`model: nvidia/...` (no `:free`) when it was not: "No audio content
provided." or "(No spoken words)". The gateway rotates the route between
requests, so the same request flips (8 probes: 1 heard, 7 dropped).
`max_tokens` does NOT decide it: an earlier run looked like it (300 heard,
400 dropped, 6 of 6) and was the route rotation. A real turn sends no
`max_tokens`; the probe sends none either (`--max-tokens N` to test one).

So the probe records `route` and `maxTokens` with each verdict, and a
reply that says it got nothing ("no audio", "not provided", "cannot
hear") is `dropped: true`: not a "no" about the model, `modalityOf` gives
`undefined` for it. The clip is 4.1 s (a 1.5 s clip was dropped by some
routes too). A "yes" is a fact about that route; probing again can land
on another one.

## Image check (2026-12-18)

`phalanx-ctl send --image rb.png` (64x64, red left, blue right) and the
probe (`tools/modality-probe.js --probe --kind image`), no `max_tokens`:

| model              | route answered                       | saw it |
|--------------------|--------------------------------------|--------|
| agnes-2.5-flash    | agnes-2.5-flash                      | yes    |
| qwen3.8-27b        | Qwen3.8-27B                          | yes    |
| llama-4-scout      | @cf/meta/llama-4-scout-17b-16e-instruct | yes |
| gemini-3.5-flash   | google (ctl send: yes; probe: timeout) | yes  |

No route that dropped an image turned up. One failure of another kind:
`agnes-2.5-flash` answers 400 ("data did not match any variant of
untagged enum MessageContent", `messages[5]`) once the history holds a
content-array message after an image turn, so a session that keeps going
on agnes after an image fails; the attachment is only sent once, the
later request still carries the array form of that turn.

## Open

- Gateway ids vs dashboard `modelId` spellings: only exact matches count.
- `/model` filter by modality; an `/attach PATH` command.
