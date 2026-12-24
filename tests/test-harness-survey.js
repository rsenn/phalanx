/* test-harness-survey.js: what a long delegated job needs: the /tmp guard reads the paths, local models
 * go to Ollama without a gateway, and a compaction summary is the finished block, with the written files.
 */
import { createBoundedInterceptor } from '../lib/agent/loop-control.js';
import { onlyLocal } from '../lib/agent/delegate-candidates.js';
import { cleanSummary, writtenFiles } from '../lib/failover/handoff.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-harness-survey: ${what}`);
};

const guard = createBoundedInterceptor({ scratchDir: '/tmp/phalanx-x/scratchpad' });
const run = command => guard({ name: 'run_command', args: { command } }, 1).allow;
for(const c of ['ls > /tmp/phalanx-x/scratchpad/p.txt', 'SP=/tmp/phalanx-x/scratchpad; wc -l "$SP/p"', 'cat ./tmp/a $HOME/tmp/b']) check(`allowed: ${c}`, run(c));
for(const c of ['ls > /tmp/p.txt', 'cat /tmp/phalanx-x/scratchpad/a /tmp/b', 'rm /tmp/phalanx-x/scratchpad/../../y', 'ls /tmp']) check(`refused: ${c}`, !run(c));

check('local only, gateway unreachable', onlyLocal('qwen3:4b', { local: ['qwen3:4b'], gateway: [] }));
check('the gateway has it', !onlyLocal('a', { local: ['a'], gateway: ['a'] }));
check(':latest', onlyLocal('lfm3', { local: ['lfm3:latest'] }));
check('unknown everywhere', !onlyLocal('z', { local: ['a'] }));

const block = 'FACTS: path x\nGOAL: rank\nDONE: wrote a.md\nREAD ONLY: b\nNOT DONE YET: tags';
check('drafting around the block goes', cleanSummary(`We need to output these.\nFACTS: draft\n\nLet's craft.\n\n${block}\n\nCount words: fine.`) === block);
check('a list in the last section stays', cleanSummary(`${block}\n\n- one more`).endsWith('- one more'));
check('drafting without a block is dropped', cleanSummary('We need to write FACTS first. Let us count.') === null);
check('a plain summary stays', cleanSummary('The user ranks projects.') === 'The user ranks projects.');

const msgs = [
  { role: 'assistant', toolCalls: [{ id: '1', name: 'write_file', args: { path: 'a.md' } }, { id: '2', name: 'edit_file', args: { path: 'b.md' } }] },
  { role: 'tool', toolCallId: '1', content: 'Wrote a.md' },
  { role: 'tool', toolCallId: '2', content: 'error: not found' },
];
check('only successful writes are recorded, a gone one marked', writtenFiles(msgs, '.').join() === 'a.md (no longer on disk)');
msgs[0].toolCalls[0].args.path = 'ChangeLog';
check('one that is there', writtenFiles(msgs, '.').join() === 'ChangeLog');
check('a heading, a blank line, then text', cleanSummary(block.replace('NOT DONE YET: tags', '**NOT DONE YET:**\n\nVerify the 100 rows.\n\nCount: ok')).endsWith('Verify the 100 rows.'));

console.log('test-harness-survey: ok');
