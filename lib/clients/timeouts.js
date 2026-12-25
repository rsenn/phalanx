/* how long a question at start waits for the answer headers (Ollama /api/show, a gateway's /usage, /models and every GET): a chat
   request may wait 15 minutes, these must not. See doc/17_ARCHITECTURE.md, "Metadata calls have a short timeout". */
export const METADATA_TIMEOUT_MS = 10000;
