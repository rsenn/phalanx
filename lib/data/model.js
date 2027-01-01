/* model: one model as its name says (doc/32_MESSAGE.md).
 *
 * ```js
 * const m = Model.fromRoute('kilo/nvidia/x:free');
 * m.provider; // 'kilo'      m.id;   // 'nvidia/x:free'
 * m.bare;     // 'x'         m.free; // true
 * String(m);  // 'kilo/nvidia/x:free'
 * ```
 *
 * `lib/gateway/model.js` extends it. pure: imports nothing
 */

/* an id without its vendor path and `:free`: one model in all spellings */
export const bareId = id => String(id).split('/').pop().replace(/:free$/, '');

export class Model {
  /* `id` may hold slashes; `provider` is who serves it, null for unsaid */
  constructor(id, provider = null) {
    this.id = String(id);
    this.provider = provider;
  }

  /* `provider/id`; a text without a slash is an id alone */
  static fromRoute(route) {
    const text = String(route),
      slash = text.indexOf('/');

    return slash < 0 ? new this(text) : new this(text.slice(slash + 1), text.slice(0, slash));
  }

  get bare() {
    return bareId(this.id);
  }

  get key() {
    return bareId(this.id.toLowerCase());
  }

  get free() {
    return this.id.endsWith(':free');
  }

  toString() {
    return this.provider ? `${this.provider}/${this.id}` : this.id;
  }
}
