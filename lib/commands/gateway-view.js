/** the /gateway views as functions that return their text (the caller shows it, in the foreground or in the background) */

import { loadAvailability, tightestLimit, limitsText, limitedText } from '../gateway/availability.js';
import { quotaMark } from '../look.js';
import { runtime } from '../session/runtime.js';
import { probeGateway } from '../gateway/gateway-report.js';
import { panelInner } from '../session/state.js';
import { routeMeta, withAvailability } from '../gateway/state.js';
import { apiText } from '../gateway/api-query.js';
import { loadKeyData } from '../gateway/key-models.js';
import { groupId } from '../gateway/availability.js';
import { hasText, whereText } from '../gateway/designator-views.js';
import { MEDIA_KINDS, mediaText } from '../gateway/media-view.js';

export function gatewayView(what, rest) {
  const { exploration, gateway, opts } = runtime;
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
    where: async () => whereText(rest.join(" "), await loadKeyData(gateway), groupId),
    api: async () => apiText(rest, await loadKeyData(gateway), groupId, routeMeta()?.model || opts.model),
    has: async () => hasText(rest.join(" "), await loadKeyData(gateway), groupId),
    media: async () => {
      const kind = MEDIA_KINDS[rest[0]];
      const [list, usage] = await Promise.all([gateway.api('/api/media'), kind ? gateway.api(`/api/media/usage?modality=${kind}`).catch(() => null) : null]);
      return mediaText(list.models ?? [], rest, panelInner(), usage?.models);
    },
    limits: () => withAvailability(av => limitsText(av, rest.join(" "), panelInner(), exploration)),
    limited: () => withAvailability(av => limitedText(av, rest.join(" "), panelInner(), exploration)),
  })[what];
}
