/* sleeps until the exact epoch ms (a model's cooldown end), honouring abort; true when the time arrived, false when aborted */
export async function waitUntil(untilMs, abortRef) {
  return new Promise(resolve => {
    let timer;
    abortRef.current = () => {
      clearTimeout(timer);
      resolve(false);
    };
    timer = setTimeout(
      () => {
        abortRef.current = null;
        resolve(true);
      },
      Math.max(0, untilMs - Date.now()),
    );
  });
}

// Moved from repl.js
export function backoff(secs, abortRef) {
  return new Promise(resolve => {
    let timer;
    abortRef.current = () => {
      clearTimeout(timer);
      resolve(false);
    };
    timer = setTimeout(() => resolve(true), secs * 1000);
  });
}
