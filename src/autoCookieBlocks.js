// Automatic ad-cookie blocking (design 2026-12-06 §4), opt-in and off by
// default: 5 s after a tab's top document has loaded, the worker runs the
// same document-checked block as the popup's button for that document. One
// wait per tab; a new page in the tab, or the tab's closing, cancels it.

export const AUTO_COOKIE_BLOCK_DELAY_MS = 5_000;
const MAX_DOCUMENT_ID_CHARS = 128;

function ignore() {}

// `ready`: settled once the worker has read its settings (a worker woken by
// the load knows the setting only then). `applies(url)`: whether automatic
// blocking is on for that page now. `run(tabId, documentId)`: the block,
// which checks the page again when it runs. Timers are read from globalThis
// at each use.
export function createAutoCookieBlockScheduler({ ready = Promise.resolve(), applies, run, delayMs = AUTO_COOKIE_BLOCK_DELAY_MS } = {}) {
  if (typeof applies !== "function" || typeof run !== "function") throw new TypeError("applies and run are required");
  const timers = new Map();

  function cancel(tabId) {
    if (!timers.has(tabId)) return;
    globalThis.clearTimeout(timers.get(tabId));
    timers.delete(tabId);
  }

  function cancelAll() {
    for (const tabId of Array.from(timers.keys())) cancel(tabId);
  }

  function schedule(tabId, documentId, url) {
    cancel(tabId);
    if (!applies(url)) return;
    const timer = globalThis.setTimeout(() => {
      if (timers.get(tabId) !== timer) return;
      timers.delete(tabId);
      Promise.resolve()
        .then(() => run(tabId, documentId))
        .catch(ignore);
    }, delayMs);
    timers.set(tabId, timer);
  }

  // webNavigation.onCompleted: only a tab's active top document counts, not
  // a subframe or a prerendered page.
  function loaded(details) {
    const { tabId, frameId, documentId, documentLifecycle, url } = details || {};
    if (frameId !== 0 || !Number.isInteger(tabId) || tabId < 0) return;
    if (documentLifecycle && documentLifecycle !== "active") return;
    cancel(tabId);
    if (typeof documentId !== "string" || documentId.length === 0 || documentId.length > MAX_DOCUMENT_ID_CHARS) return;
    Promise.resolve(ready)
      .then(() => schedule(tabId, documentId, url))
      .catch(ignore);
  }

  return Object.freeze({ loaded, cancel, cancelAll, pending: () => timers.size });
}
