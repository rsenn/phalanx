/* set by main(): compacts a conversation when it nears the window (or at once with force) */
export let compactHook = null;

export function setCompactHook(v) {
  compactHook = v;
  return v;
}
