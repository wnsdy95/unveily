// The system's "reduce motion" setting, for the worker. A service worker has
// no media queries, so the extension's own pages (popup, settings, welcome)
// record it in trusted local storage when they open and whenever it changes,
// and the worker reads it before animating the toolbar icon. Only true or
// false is stored; nothing about any page.

export const REDUCED_MOTION_KEY = "prefersReducedMotion";
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function normalizeReducedMotion(value) {
  return value === true;
}

export async function loadReducedMotion(storageArea) {
  try {
    const stored = await storageArea.get(REDUCED_MOTION_KEY);
    return normalizeReducedMotion(stored?.[REDUCED_MOTION_KEY]);
  } catch {
    return false;
  }
}

// The page's MediaQueryList, or null where there is none (tests, workers).
export function reducedMotionQuery(win = globalThis) {
  try {
    return typeof win?.matchMedia === "function" ? win.matchMedia(REDUCED_MOTION_QUERY) : null;
  } catch {
    return null;
  }
}

// Call only after the trusted-storage gate has passed. Returns a function
// that stops listening.
export function recordReducedMotion(storageArea, mediaQuery) {
  if (typeof storageArea?.set !== "function" || typeof mediaQuery?.matches !== "boolean") {
    return () => {};
  }
  const write = () => {
    try {
      storageArea.set({ [REDUCED_MOTION_KEY]: mediaQuery.matches === true })?.catch?.(() => {});
    } catch {
      // The next page that opens writes it again.
    }
  };
  write();
  if (typeof mediaQuery.addEventListener === "function") {
    mediaQuery.addEventListener("change", write);
    return () => mediaQuery.removeEventListener?.("change", write);
  }
  mediaQuery.addListener?.(write);
  return () => mediaQuery.removeListener?.(write);
}
