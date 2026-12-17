/** the /gateway views as functions that return their text (the caller shows it, in the foreground or in the background) */

import { loadAvailability, tightestLimit, limitsText, limitedText } from '../gateway/availability.js';
import { quotaMark } from '../look.js';
import { runtime } from '../session/runtime.js';
import { probeGateway } from '../gateway/gateway-report.js';
import { panelInner } from '../session/state.js';
import { withAvailability } from '../gateway/state.js';

export function gatewayView(what, rest) {
  const { exploration, gateway } = runtime;
  return ({
    usage: () => gateway.usageText(panelInner()),
    status: () => probeGateway(true),
    providers: () => gateway.providersText(panelInner(), exploration, rest.find(w => /^sort:/.test(w))?.slice(5) || "rating"),
    keys: () => {
      const words = rest.filter(w => !/^sort:/.test(w));
      const s = rest.find(w => /^sort:/.test(w));
      if(s) runtime.keysSort = s.slice(5) || "use";
      return gateway.keysText(words.join(" "), panelInner(), runtime.keysSort);
    },
    forecast: () => gateway.forecastText(panelInner()),
    quota: () => gateway.quotaText(rest.join(" "), panelInner(), exploration),
    models: async () => {
      const av = await loadAvailability(gateway);
      return gateway.modelsText(rest.join(" "), panelInner(), exploration, id => quotaMark(tightestLimit(av, av.byModel.get(id))));
    },
    limits: () => withAvailability(av => limitsText(av, rest.join(" "), panelInner(), exploration)),
    limited: () => withAvailability(av => limitedText(av, rest.join(" "), panelInner(), exploration)),
  })[what];
}
