/* test-status-pane.js: the status pane draws in every phase (the "you" phase used to throw ReferenceError: rest) */
import { statusPane } from '../lib/tui/session-ui.js';
import { phase } from '../lib/session/state.js';

for(const name of ['idle', 'you', 'tool', 'sub-agent']) {
  phase.name = name;
  const lines = statusPane(60);
  if(!Array.isArray(lines) || !lines.length) throw new Error(`test-status-pane: no lines in phase ${name}`);
}
console.log('ok test-status-pane');
