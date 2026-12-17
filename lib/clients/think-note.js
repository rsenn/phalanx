/** One line telling which `think` value the client will send for its model, and why. */
export async function thinkNote(client) {
  const mode = client.think;
  /* asked once: a lookup that times out is not cached, a second question would wait again */
  const can = mode === "detect" ? await client.canThink() : undefined;
  const value = mode === "detect" ? can : mode;
  const why = mode === "detect" ? (can ? "model has the thinking capability" : "model has no thinking capability") : `--think ${mode}`;
  return `(think: ${mode === "auto" ? "not sent" : value} - ${why})`;
}
