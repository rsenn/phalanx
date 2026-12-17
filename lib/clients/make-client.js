/* the standby: probes the model the gateway would use next, in the background, after turns */

import { OpenAIClient } from './openai-client.js';
import { watchNet } from '../tui/session-ui.js';
import { runtime } from '../session/runtime.js';

export function makeClient(model) {
  const { gatewayHeaders, opts } = runtime;
  const c = new OpenAIClient({ ...opts, model });
  c.extraHeaders = gatewayHeaders(`${opts.sessionId ?? "phalanx"}-standby`);
  return watchNet(c, "standby");
}

export function makeExploreClient(id) {
  const { gatewayHeaders, opts } = runtime;
  const c = new OpenAIClient({ ...opts, model: id });
  c.extraHeaders = gatewayHeaders(`${opts.sessionId ?? "phalanx"}-explore`);
  return watchNet(c, "explore");
}
