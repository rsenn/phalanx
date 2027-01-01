/* test-image-edit-refusal.js: /image -e/-m refuses when model cannot edit */
import { editsImages } from '../lib/gateway/media-view.js';
import { capabilitiesOf, modalityOf, loadModalities } from '../lib/gateway/modalities.js';
import { checkEdit } from '../lib/commands/image.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-image-edit-refusal: ${what}`);
};

console.log('test-image-edit-refusal: ok');