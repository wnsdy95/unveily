// The toolbar icon (design: mascot brand). One place shows the result at a
// time: while the page badge is on for a tab, the toolbar shows the shield
// logo with today's badge words (OK / ! / !! / ?); otherwise a judged tab
// shows the mascot for its level, with the level's mark drawn into the frames,
// and a tab nobody has judged keeps the default icon.
//
// Nothing here touches chrome.*: the worker passes in the action API, the tab
// lookup and the timers, so the decision table and the frame player run in
// Node (test/toolbarIcon.test.js).

export const TOOLBAR_ICON_STATES = Object.freeze(["analyzing", "low", "medium", "high", "unknown"]);
export const TOOLBAR_FRAME_INTERVAL_MS = 100;
const FRAME_COUNT = 10;
const STATES = new Set(TOOLBAR_ICON_STATES);
// Chrome resolves a relative icon path against the worker's own folder
// (src/), so every path starts at the extension root.
export const LOGO_ICON_PATHS = Object.freeze({
  16: "/src/brand/toolbar/logo-16.png",
  32: "/src/brand/toolbar/logo-32.png"
});
export const DEFAULT_ICON_PATHS = Object.freeze({
  16: "/icons/icon-16.png",
  32: "/icons/icon-32.png"
});
// Enough for one animation per window; more finish at once.
const DEFAULT_MAX_RUNNING = 4;
// The tabs the worker remembers an answer for; the oldest is dropped first.
const MAX_TRACKED_TABS = 512;

function validTabId(tabId) {
  return Number.isInteger(tabId) && tabId >= 0;
}

// logo: the page badge is on and shows on this tab. mascot: the tab has an
// answer (or is being checked). default: neither.
export function toolbarIconMode({ overlayEnabled = false, overlayApplies = false, level = null } = {}) {
  if (overlayEnabled === true && overlayApplies === true) return "logo";
  return STATES.has(level) ? "mascot" : "default";
}

// The last frame is the one held after the animation; "unknown" is still.
export function lastFrameIndex(state) {
  if (!STATES.has(state)) return -1;
  return state === "unknown" ? 0 : FRAME_COUNT - 1;
}

export function framePaths(state, index) {
  const last = lastFrameIndex(state);
  if (last < 0) return null;
  const frame = Number.isFinite(index) ? Math.min(last, Math.max(0, Math.trunc(index))) : 0;
  const name = String(frame).padStart(2, "0");
  return {
    16: `/src/brand/toolbar/${state}/${name}-16.png`,
    32: `/src/brand/toolbar/${state}/${name}-32.png`
  };
}

// The title read on hover and by screen readers, in the language chosen in
// unveily: the page badge's own words for the level.
export function toolbarIconTitle(state, translate) {
  if (state === "analyzing") return translate("overlayStatus_analyzing");
  if (!STATES.has(state)) return translate("actionTitle");
  return translate("overlayAriaReady", [translate(`verdictLevel_${state}`)]);
}

// Plays a state's frames once, 100 ms apart, then holds the last frame. One
// timer per tab at most: a new play cancels the tab's running one first.
export function createToolbarIconScheduler({
  setIcon,
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: unschedule = globalThis.clearTimeout,
  frameIntervalMs = TOOLBAR_FRAME_INTERVAL_MS,
  maxRunning = DEFAULT_MAX_RUNNING
}) {
  const running = new Map();
  const cap = Math.max(1, Math.floor(maxRunning) || 1);

  function paint(tabId, state, frame) {
    try {
      setIcon(tabId, framePaths(state, frame));
      return true;
    } catch {
      return false;
    }
  }

  function cancel(tabId) {
    const entry = running.get(tabId);
    if (!entry) return;
    unschedule(entry.timer);
    running.delete(tabId);
  }

  function finishOldest() {
    const [tabId, entry] = running.entries().next().value;
    cancel(tabId);
    paint(tabId, entry.state, lastFrameIndex(entry.state));
  }

  function play(tabId, state, { animate = false } = {}) {
    const last = lastFrameIndex(state);
    if (last < 0) return;
    cancel(tabId);
    if (!animate || last === 0) {
      paint(tabId, state, last);
      return;
    }
    while (running.size >= cap) finishOldest();
    if (!paint(tabId, state, 0)) return;
    const entry = { state, frame: 0, timer: null };
    const step = () => {
      if (running.get(tabId) !== entry) return;
      entry.frame += 1;
      if (!paint(tabId, state, entry.frame) || entry.frame >= last) {
        running.delete(tabId);
        return;
      }
      entry.timer = schedule(step, frameIntervalMs);
    };
    entry.timer = schedule(step, frameIntervalMs);
    running.set(tabId, entry);
  }

  function clear() {
    for (const tabId of [...running.keys()]) cancel(tabId);
  }

  return Object.freeze({
    play,
    cancel,
    clear,
    isRunning: (tabId) => running.has(tabId),
    runningCount: () => running.size
  });
}

function originOf(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : "";
  } catch {
    return "";
  }
}

function quietly(call) {
  try {
    const result = call();
    result?.catch?.(() => {});
  } catch {
    // The tab may have closed; its toolbar state went with it.
  }
}

// Keeps each tab's toolbar in step with its answer and the page-badge
// setting. It remembers, per tab, only the site's origin and the answer's
// level and source, in memory.
export function createToolbarIconController({
  action,
  getTab,
  overlayEnabled,
  overlayAppliesTo,
  reducedMotion,
  badgeFor,
  judgedLevel,
  titleFor,
  defaultTitle,
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: unschedule = globalThis.clearTimeout,
  frameIntervalMs = TOOLBAR_FRAME_INTERVAL_MS
}) {
  const tabs = new Map();
  const call = (method, details) => quietly(() => action?.[method]?.(details));
  const scheduler = createToolbarIconScheduler({
    setIcon: (tabId, path) => call("setIcon", { tabId, path }),
    setTimeout: schedule,
    clearTimeout: unschedule,
    frameIntervalMs
  });

  function memoryFor(tabId) {
    let memory = tabs.get(tabId);
    if (!memory) {
      memory = { origin: "", indicator: null, level: null, applied: "", sequence: 0, lookupPending: false };
      tabs.set(tabId, memory);
      while (tabs.size > MAX_TRACKED_TABS) {
        const oldest = tabs.keys().next().value;
        scheduler.cancel(oldest);
        tabs.delete(oldest);
      }
    }
    return memory;
  }

  function apply(tabId, memory, { animate = false, onlyIfChanged = false } = {}) {
    const level = memory.indicator ? judgedLevel(memory.indicator) : null;
    const mode = toolbarIconMode({
      overlayEnabled: overlayEnabled() === true,
      overlayApplies: overlayAppliesTo(memory.origin) === true,
      level
    });
    const title = mode === "mascot" ? titleFor(level) : defaultTitle();
    const badge = mode === "logo" && level ? badgeFor(memory.indicator) : { text: "", color: "" };
    const applied = `${mode}|${level}|${title}|${badge.text}`;
    if (onlyIfChanged && applied === memory.applied) return;
    const levelChanged = level !== memory.level;
    memory.level = level;
    memory.applied = applied;

    call("setBadgeText", { tabId, text: badge.text });
    if (badge.text) call("setBadgeBackgroundColor", { tabId, color: badge.color });
    call("setTitle", { tabId, title });
    // Same level in mascot mode: an animation that is running, or about to
    // start once Chrome says whether the tab is in front, is left be.
    if (mode === "mascot" && !levelChanged && (scheduler.isRunning(tabId) || memory.lookupPending)) return;
    // Anything else replaces what this tab was doing.
    memory.sequence += 1;
    memory.lookupPending = false;
    if (mode !== "mascot") {
      scheduler.cancel(tabId);
      call("setIcon", { tabId, path: mode === "logo" ? LOGO_ICON_PATHS : DEFAULT_ICON_PATHS });
      return;
    }
    // The held frame (Chrome may have dropped it with the old page), or a
    // new level that does not move.
    if (!levelChanged || !animate || reducedMotion() === true || lastFrameIndex(level) === 0) {
      scheduler.play(tabId, level, { animate: false });
      return;
    }
    // Only the tab in front of its window moves; Chrome says which it is.
    scheduler.cancel(tabId);
    memory.lookupPending = true;
    const sequence = memory.sequence;
    const settle = (moves) => {
      if (tabs.get(tabId) !== memory || memory.sequence !== sequence) return;
      memory.lookupPending = false;
      scheduler.play(tabId, level, { animate: moves });
    };
    Promise.resolve()
      .then(() => getTab(tabId))
      .then(
        (tab) => settle(tab?.active === true),
        () => settle(false)
      );
  }

  // A new answer for the tab (or none: an unjudged indicator). `animate`
  // false repaints without motion, as after a worker restart.
  function show(tabId, indicator, { animate = true } = {}) {
    if (!validTabId(tabId)) return;
    const memory = memoryFor(tabId);
    // An answer without a web address (none, or a browser page) keeps the
    // origin the tab already had.
    const origin = originOf(indicator?.url);
    if (origin) memory.origin = origin;
    memory.indicator = indicator ? { level: indicator.level, source: indicator.source } : null;
    apply(tabId, memory, { animate });
  }

  function clear(tabId) {
    if (!validTabId(tabId)) return;
    const memory = memoryFor(tabId);
    memory.indicator = null;
    apply(tabId, memory);
  }

  // The page-badge setting, the left-out sites or the language changed:
  // every tab whose picture or words change is updated, none replays.
  // `includeUntracked` false leaves tabs this worker never painted alone:
  // after a worker restart Chrome still shows what the last worker set.
  function refreshTabs(tabList, { includeUntracked = true } = {}) {
    for (const tab of Array.isArray(tabList) ? tabList : []) {
      if (!validTabId(tab?.id)) continue;
      const origin = originOf(tab.url);
      if (
        !tabs.has(tab.id) &&
        !(origin && overlayAppliesTo(origin) === true && (includeUntracked || overlayEnabled() === true))
      ) {
        continue;
      }
      const memory = memoryFor(tab.id);
      if (origin) memory.origin = origin;
      apply(tab.id, memory, { onlyIfChanged: true });
    }
  }

  // A new document in the tab: Chrome has already reset the tab's icon,
  // title and badge, so the old answer and any running animation go too.
  function navigated(tabId, url) {
    if (!validTabId(tabId)) return;
    scheduler.cancel(tabId);
    const memory = memoryFor(tabId);
    memory.origin = originOf(url);
    memory.indicator = null;
    memory.level = null;
    apply(tabId, memory);
  }

  function forget(tabId) {
    if (!validTabId(tabId)) return;
    scheduler.cancel(tabId);
    tabs.delete(tabId);
  }

  return Object.freeze({
    show,
    clear,
    refreshTabs,
    navigated,
    forget,
    trackedTabCount: () => tabs.size
  });
}
