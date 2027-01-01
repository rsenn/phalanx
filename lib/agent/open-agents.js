/* the agents opened with /agent as the main model sees them: spawn_agent
 * takes an open one's id as model=
 */

/* spawn_agent's description plus the agents open now.
 *
 *   Array  tools   tool definitions { name, description, parameters }
 *   Map    agents  id -> { model }, may be unset
 *
 *   returns  tools itself when none is open
 */
export function withOpenAgents(tools, agents) {
  if(!agents?.size) return tools;

  const list = [...agents].map(([id, a]) => `${id} (${a.model})`).join(', ');
  const note = ` Open agents: ${list}. With model set to one of these ids, task goes as it is into that agent's chat, which remembers what was said before, and its reply is the result. The agent has no tools and the other arguments but background do not apply.`;

  const also = { spawn_agent: note, harness_command: ` Open agents: ${list}.` };

  return tools.map(t => (also[t.name] ? { ...t, description: t.description + also[t.name] } : t));
}
