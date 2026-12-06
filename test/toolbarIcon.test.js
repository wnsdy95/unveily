// The toolbar icon (design: mascot brand §toolbar): which picture a tab shows,
// where each frame lives, and the one-second frame player, all without Chrome.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_ICON_PATHS,
  LOGO_ICON_PATHS,
  TOOLBAR_FRAME_INTERVAL_MS,
  TOOLBAR_ICON_STATES,
  createToolbarIconController,
  createToolbarIconScheduler,
  framePaths,
  lastFrameIndex,
  toolbarIconMode,
  toolbarIconTitle
} from "../src/toolbarIcon.js";

const repositoryRoot = new URL("../", import.meta.url);

// A clock the tests turn by hand: timers run only when advanced.
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(callback, delay) {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, Number(delay) || 0), callback });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending: () => timers.size,
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = until;
    }
  };
}

function iconLog() {
  const calls = [];
  return {
    calls,
    setIcon: (tabId, path) => calls.push({ tabId, path }),
    framesFor: (tabId) => calls.filter((call) => call.tabId === tabId).map((call) => call.path[32])
  };
}

// --- Mode ---------------------------------------------------------------------

test("the toolbar shows the logo where the page badge shows, the mascot for a judged tab, and the default icon otherwise", () => {
  const rows = [
    // overlayEnabled, overlayApplies, level → mode
    [true, true, "low", "logo"],
    [true, true, null, "logo"],
    [true, true, "analyzing", "logo"],
    [true, false, "high", "mascot"],
    [false, true, "medium", "mascot"],
    [false, false, "unknown", "mascot"],
    [false, true, "analyzing", "mascot"],
    [false, true, null, "default"],
    [true, false, null, "default"],
    [false, false, "not-a-level", "default"],
    [1, true, "low", "mascot"],
    ["yes", true, null, "default"]
  ];
  for (const [overlayEnabled, overlayApplies, level, mode] of rows) {
    assert.equal(toolbarIconMode({ overlayEnabled, overlayApplies, level }), mode, JSON.stringify({ overlayEnabled, overlayApplies, level }));
  }
  assert.equal(toolbarIconMode(), "default");
});

// --- Frames ------------------------------------------------------------------

test("each state has ten 16 and 32 px frames (unknown has one), addressed from the extension root", () => {
  assert.deepEqual(TOOLBAR_ICON_STATES, ["analyzing", "low", "medium", "high", "unknown"]);
  assert.equal(TOOLBAR_FRAME_INTERVAL_MS, 100);
  for (const state of ["analyzing", "low", "medium", "high"]) {
    assert.equal(lastFrameIndex(state), 9, state);
    assert.deepEqual(framePaths(state, 0), {
      16: `/src/brand/toolbar/${state}/00-16.png`,
      32: `/src/brand/toolbar/${state}/00-32.png`
    });
    assert.deepEqual(framePaths(state, 9), {
      16: `/src/brand/toolbar/${state}/09-16.png`,
      32: `/src/brand/toolbar/${state}/09-32.png`
    });
  }
  assert.equal(lastFrameIndex("unknown"), 0);
  // Out-of-range frames are held at the ends; unknown only has frame 00.
  assert.deepEqual(framePaths("unknown", 7), framePaths("unknown", 0));
  assert.deepEqual(framePaths("low", 42), framePaths("low", 9));
  assert.deepEqual(framePaths("low", -3), framePaths("low", 0));
  assert.deepEqual(framePaths("low", Number.NaN), framePaths("low", 0));
  assert.equal(framePaths("critical", 0), null);
  assert.equal(framePaths("../../manifest", 0), null);
  assert.equal(lastFrameIndex("critical"), -1);

  // Chrome resolves a relative icon path against the worker's own folder
  // (src/), so every path starts at the extension root.
  assert.deepEqual(LOGO_ICON_PATHS, { 16: "/src/brand/toolbar/logo-16.png", 32: "/src/brand/toolbar/logo-32.png" });
  assert.deepEqual(DEFAULT_ICON_PATHS, { 16: "/icons/icon-16.png", 32: "/icons/icon-32.png" });

  // Every path names a file that is in the repository.
  const onDisk = (path) => readdirSync(new URL(`.${path.slice(0, path.lastIndexOf("/"))}`, repositoryRoot)).includes(path.slice(path.lastIndexOf("/") + 1));
  for (const state of TOOLBAR_ICON_STATES) {
    for (let index = 0; index <= lastFrameIndex(state); index += 1) {
      for (const path of Object.values(framePaths(state, index))) assert.ok(onDisk(path), path);
    }
  }
  for (const path of [...Object.values(LOGO_ICON_PATHS), ...Object.values(DEFAULT_ICON_PATHS)]) assert.ok(onDisk(path), path);
});

test("the toolbar title says the level in words, and analyzing in a sentence", () => {
  const words = {
    actionTitle: "unveily",
    overlayStatus_analyzing: "Checking this page...",
    verdictLevel_low: "Low",
    verdictLevel_medium: "Caution",
    verdictLevel_high: "High",
    verdictLevel_unknown: "Not enough information"
  };
  const translate = (key, params = []) => (key === "overlayAriaReady" ? `unveily risk level: ${params[0]}` : words[key] || key);
  assert.equal(toolbarIconTitle("low", translate), "unveily risk level: Low");
  assert.equal(toolbarIconTitle("medium", translate), "unveily risk level: Caution");
  assert.equal(toolbarIconTitle("high", translate), "unveily risk level: High");
  assert.equal(toolbarIconTitle("unknown", translate), "unveily risk level: Not enough information");
  assert.equal(toolbarIconTitle("analyzing", translate), "Checking this page...");
  assert.equal(toolbarIconTitle(null, translate), "unveily");
  assert.equal(toolbarIconTitle("critical", translate), "unveily");
});

// --- Scheduler -----------------------------------------------------------------

test("an animation steps through frames 00 to 09 every 100 ms, then holds frame 09 with no timer left", () => {
  const clock = fakeClock();
  const icons = iconLog();
  const scheduler = createToolbarIconScheduler({ setIcon: icons.setIcon, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  scheduler.play(5, "high", { animate: true });
  assert.deepEqual(icons.framesFor(5), ["/src/brand/toolbar/high/00-32.png"]);
  assert.equal(scheduler.isRunning(5), true);
  assert.equal(clock.pending(), 1, "one timer per tab");
  clock.advance(99);
  assert.equal(icons.framesFor(5).length, 1);
  clock.advance(1);
  assert.equal(icons.framesFor(5).length, 2);
  clock.advance(5_000);
  assert.deepEqual(
    icons.framesFor(5),
    Array.from({ length: 10 }, (_, index) => `/src/brand/toolbar/high/0${index}-32.png`)
  );
  assert.deepEqual(icons.calls.at(-1).path, framePaths("high", 9));
  assert.equal(scheduler.isRunning(5), false);
  assert.equal(scheduler.runningCount(), 0);
  assert.equal(clock.pending(), 0, "no timer is left after the last frame");
});

test("without animation (inactive tab, reduced motion, unknown) the last frame is painted at once", () => {
  const clock = fakeClock();
  const icons = iconLog();
  const scheduler = createToolbarIconScheduler({ setIcon: icons.setIcon, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  scheduler.play(1, "low", { animate: false });
  scheduler.play(2, "unknown", { animate: true });
  assert.deepEqual(icons.calls, [
    { tabId: 1, path: framePaths("low", 9) },
    { tabId: 2, path: framePaths("unknown", 0) }
  ]);
  assert.equal(clock.pending(), 0);
  scheduler.play(3, "critical", { animate: true });
  assert.equal(icons.calls.length, 2, "an unknown state paints nothing");
});

test("a new level cancels the running animation and restarts; timers never stack", () => {
  const clock = fakeClock();
  const icons = iconLog();
  const scheduler = createToolbarIconScheduler({ setIcon: icons.setIcon, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  scheduler.play(4, "analyzing", { animate: true });
  clock.advance(350);
  scheduler.play(4, "medium", { animate: true });
  assert.equal(clock.pending(), 1, "the analyzing timer was cleared");
  clock.advance(2_000);
  const frames = icons.framesFor(4);
  assert.deepEqual(frames.slice(0, 4), [0, 1, 2, 3].map((index) => `/src/brand/toolbar/analyzing/0${index}-32.png`));
  assert.deepEqual(frames.slice(4), Array.from({ length: 10 }, (_, index) => `/src/brand/toolbar/medium/0${index}-32.png`));
  assert.equal(clock.pending(), 0);

  // A still state stops a running animation too.
  scheduler.play(4, "high", { animate: true });
  clock.advance(200);
  scheduler.play(4, "low", { animate: false });
  assert.equal(clock.pending(), 0);
  assert.deepEqual(icons.calls.at(-1).path, framePaths("low", 9));
});

test("cancel stops a tab's animation without painting, as on tab close or navigation", () => {
  const clock = fakeClock();
  const icons = iconLog();
  const scheduler = createToolbarIconScheduler({ setIcon: icons.setIcon, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  scheduler.play(9, "high", { animate: true });
  scheduler.play(10, "low", { animate: true });
  clock.advance(300);
  const before = icons.calls.length;
  scheduler.cancel(9);
  assert.equal(scheduler.isRunning(9), false);
  assert.equal(scheduler.isRunning(10), true);
  clock.advance(5_000);
  assert.equal(icons.framesFor(9).length, 4, "no frame after the cancel");
  assert.ok(icons.calls.length > before);
  assert.equal(clock.pending(), 0);
  scheduler.cancel(9);
  scheduler.cancel(1234);

  scheduler.play(11, "medium", { animate: true });
  scheduler.play(12, "medium", { animate: true });
  scheduler.clear();
  assert.equal(scheduler.runningCount(), 0);
  assert.equal(clock.pending(), 0);
});

test("at most a few animations run at once; the oldest jumps to its last frame", () => {
  const clock = fakeClock();
  const icons = iconLog();
  const scheduler = createToolbarIconScheduler({
    setIcon: icons.setIcon,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    maxRunning: 2
  });
  scheduler.play(1, "low", { animate: true });
  scheduler.play(2, "medium", { animate: true });
  scheduler.play(3, "high", { animate: true });
  assert.equal(scheduler.runningCount(), 2);
  assert.equal(scheduler.isRunning(1), false);
  assert.deepEqual(icons.framesFor(1), ["/src/brand/toolbar/low/00-32.png", "/src/brand/toolbar/low/09-32.png"]);
  assert.equal(clock.pending(), 2);
  clock.advance(1_000);
  assert.equal(clock.pending(), 0);
});

test("a setIcon that throws stops that tab's animation", () => {
  const clock = fakeClock();
  let calls = 0;
  const scheduler = createToolbarIconScheduler({
    setIcon() {
      calls += 1;
      if (calls === 3) throw new Error("No tab with id");
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  scheduler.play(6, "low", { animate: true });
  clock.advance(5_000);
  assert.equal(calls, 3);
  assert.equal(scheduler.isRunning(6), false);
  assert.equal(clock.pending(), 0);
});

// --- Controller ------------------------------------------------------------------

const BADGES = { analyzing: ["…", "#667085"], low: ["OK", "#039855"], medium: ["!", "#dc6803"], high: ["!!", "#d92d20"], unknown: ["?", "#667085"] };
const UNJUDGED = new Set(["navigation", "page-scan", "unknown"]);

function judgedLevel(indicator) {
  const level = TOOLBAR_ICON_STATES.includes(indicator?.level) ? indicator.level : "unknown";
  return level === "unknown" && UNJUDGED.has(indicator?.source) ? null : level;
}

function controllerHarness({ overlay = false, excluded = [], reduced = false, tabs = {} } = {}) {
  const clock = fakeClock();
  const calls = [];
  const settings = { overlay, excluded: new Set(excluded), reduced };
  const tabMap = new Map(Object.entries(tabs).map(([id, tab]) => [Number(id), tab]));
  const getTabCalls = [];
  const record = (kind) => (details) => {
    calls.push({ kind, ...details });
    return Promise.resolve();
  };
  const controller = createToolbarIconController({
    action: {
      setIcon: record("icon"),
      setTitle: record("title"),
      setBadgeText: record("text"),
      setBadgeBackgroundColor: record("color")
    },
    async getTab(tabId) {
      getTabCalls.push(tabId);
      if (!tabMap.has(tabId)) throw new Error("No tab");
      return tabMap.get(tabId);
    },
    overlayEnabled: () => settings.overlay,
    overlayAppliesTo: (origin) => /^https?:\/\//.test(origin) && !settings.excluded.has(origin),
    reducedMotion: () => settings.reduced,
    badgeFor: (indicator) => {
      const level = judgedLevel(indicator);
      return level ? { text: BADGES[level][0], color: BADGES[level][1] } : { text: "", color: "#667085" };
    },
    judgedLevel,
    titleFor: (level) => `title:${level}`,
    defaultTitle: () => "unveily",
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
  const of = (tabId, kind) => calls.filter((call) => call.tabId === tabId && call.kind === kind);
  return {
    controller,
    clock,
    calls,
    settings,
    tabMap,
    getTabCalls,
    of,
    lastIcon: (tabId) => of(tabId, "icon").at(-1)?.path,
    lastText: (tabId) => of(tabId, "text").at(-1)?.text,
    lastTitle: (tabId) => of(tabId, "title").at(-1)?.title,
    settle: async () => {
      for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

const indicator = (level, source = "popup-page", url = "https://shop.example/") => ({ level, source, url });

test("mascot mode: no badge text, the level as the title, and frames animated only on the active tab", async () => {
  const harness = controllerHarness({ tabs: { 1: { id: 1, active: true }, 2: { id: 2, active: false } } });
  harness.controller.show(1, indicator("analyzing"));
  harness.controller.show(2, indicator("high"));
  assert.equal(harness.lastText(1), "", "no badge text in mascot mode");
  assert.equal(harness.lastText(2), "");
  assert.equal(harness.of(1, "color").length, 0);
  assert.equal(harness.lastTitle(1), "title:analyzing");
  assert.equal(harness.lastTitle(2), "title:high");
  await harness.settle();
  assert.deepEqual(harness.lastIcon(1), framePaths("analyzing", 0), "the active tab starts at frame 00");
  assert.deepEqual(harness.lastIcon(2), framePaths("high", 9), "a background tab gets the last frame at once");
  harness.clock.advance(1_000);
  assert.deepEqual(harness.lastIcon(1), framePaths("analyzing", 9));
  assert.equal(harness.of(1, "icon").length, 10);
  assert.equal(harness.clock.pending(), 0);

  // The same level again does not replay; a new level does.
  harness.controller.show(1, indicator("analyzing"));
  await harness.settle();
  assert.equal(harness.clock.pending(), 0);
  assert.deepEqual(harness.lastIcon(1), framePaths("analyzing", 9));
  harness.controller.show(1, indicator("low"));
  await harness.settle();
  assert.deepEqual(harness.lastIcon(1), framePaths("low", 0));
  harness.clock.advance(1_000);
  assert.deepEqual(harness.lastIcon(1), framePaths("low", 9));
  assert.equal(harness.clock.pending(), 0);
});

test("the same level arriving mid-animation lets the animation finish", async () => {
  const harness = controllerHarness({ tabs: { 12: { id: 12, active: true } } });
  harness.controller.show(12, indicator("medium"));
  await harness.settle();
  harness.clock.advance(300);
  harness.controller.show(12, indicator("medium", "page-scan"));
  await harness.settle();
  harness.clock.advance(1_000);
  assert.deepEqual(
    harness.of(12, "icon").map((call) => call.path[16]),
    Array.from({ length: 10 }, (_, index) => `/src/brand/toolbar/medium/0${index}-16.png`)
  );
});

test("logo mode keeps today's badge words and colours and the plain title", async () => {
  const harness = controllerHarness({ overlay: true, tabs: { 3: { id: 3, active: true } } });
  for (const level of ["analyzing", "low", "medium", "high", "unknown"]) {
    harness.controller.show(3, indicator(level));
    assert.equal(harness.lastText(3), BADGES[level][0], level);
    assert.equal(harness.of(3, "color").at(-1).color, BADGES[level][1], level);
    assert.deepEqual(harness.lastIcon(3), LOGO_ICON_PATHS);
    assert.equal(harness.lastTitle(3), "unveily");
  }
  await harness.settle();
  assert.equal(harness.clock.pending(), 0, "the logo never animates");
  assert.deepEqual(harness.lastIcon(3), LOGO_ICON_PATHS);
  // A fresh navigation has no answer yet: the logo, and no words.
  harness.controller.show(3, indicator("unknown", "navigation"));
  assert.equal(harness.lastText(3), "");
  assert.deepEqual(harness.lastIcon(3), LOGO_ICON_PATHS);
});

test("a tab with no answer gets the default icon and no badge words", async () => {
  const harness = controllerHarness({ tabs: { 4: { id: 4, active: true } } });
  harness.controller.show(4, indicator("unknown", "page-scan"));
  assert.equal(harness.lastText(4), "");
  assert.deepEqual(harness.lastIcon(4), DEFAULT_ICON_PATHS);
  assert.equal(harness.lastTitle(4), "unveily");
  harness.controller.show(4, indicator("medium"));
  await harness.settle();
  harness.clock.advance(300);
  harness.controller.clear(4);
  assert.deepEqual(harness.lastIcon(4), DEFAULT_ICON_PATHS);
  assert.equal(harness.clock.pending(), 0, "clearing the answer stops the animation");
  harness.clock.advance(2_000);
  assert.deepEqual(harness.lastIcon(4), DEFAULT_ICON_PATHS, "no late frame after the default icon");
});

test("a site left out of the page badge shows the mascot even while the badge is on", async () => {
  const harness = controllerHarness({ overlay: true, excluded: ["https://bank.example"], tabs: { 5: { id: 5, active: false } } });
  harness.controller.show(5, indicator("high", "popup-page", "https://bank.example/account"));
  await harness.settle();
  assert.equal(harness.lastText(5), "");
  assert.deepEqual(harness.lastIcon(5), framePaths("high", 9));
  // Pages that can't host the badge (no web address) never get the logo.
  harness.controller.show(6, indicator("low", "popup-page", "chrome://settings/"));
  await harness.settle();
  assert.deepEqual(harness.lastIcon(6), framePaths("low", 9));
});

test("with reduced motion the worker never animates, even on the active tab", async () => {
  const harness = controllerHarness({ reduced: true, tabs: { 7: { id: 7, active: true } } });
  harness.controller.show(7, indicator("high"));
  await harness.settle();
  assert.deepEqual(harness.of(7, "icon").map((call) => call.path), [framePaths("high", 9)]);
  assert.equal(harness.clock.pending(), 0);
  assert.deepEqual(harness.getTabCalls, [], "no tab lookup is needed without motion");
});

test("turning the page badge on or off switches every affected tab at once, without replaying", async () => {
  const harness = controllerHarness({
    tabs: {
      1: { id: 1, active: true, url: "https://shop.example/cart" },
      2: { id: 2, active: false, url: "https://news.example/" },
      3: { id: 3, active: false, url: "https://bank.example/" },
      4: { id: 4, active: false, url: "chrome://extensions/" }
    },
    excluded: ["https://bank.example"]
  });
  harness.controller.show(1, indicator("low", "popup-page", "https://shop.example/cart"));
  harness.controller.show(3, indicator("high", "popup-page", "https://bank.example/"));
  await harness.settle();
  harness.clock.advance(1_000);
  const tabs = [...harness.tabMap.values()];

  harness.settings.overlay = true;
  harness.calls.length = 0;
  harness.controller.refreshTabs(tabs);
  assert.deepEqual(harness.lastIcon(1), LOGO_ICON_PATHS);
  assert.equal(harness.lastText(1), "OK");
  assert.deepEqual(harness.lastIcon(2), LOGO_ICON_PATHS, "an unjudged page shows the logo while the badge is on");
  assert.equal(harness.lastText(2), "");
  assert.equal(harness.of(3, "icon").length, 0, "a left-out site keeps its mascot untouched");
  assert.equal(harness.of(4, "icon").length, 0, "a page that can't show the badge is untouched");

  harness.settings.overlay = false;
  harness.calls.length = 0;
  harness.controller.refreshTabs(tabs);
  await harness.settle();
  assert.deepEqual(harness.lastIcon(1), framePaths("low", 9), "the held frame, not a replay");
  assert.equal(harness.lastText(1), "");
  assert.equal(harness.lastTitle(1), "title:low");
  assert.deepEqual(harness.lastIcon(2), DEFAULT_ICON_PATHS);
  assert.equal(harness.clock.pending(), 0);

  // Nothing changed: nothing is sent again.
  harness.calls.length = 0;
  harness.controller.refreshTabs(tabs);
  assert.deepEqual(harness.calls, []);
  harness.controller.refreshTabs(null);
  harness.controller.refreshTabs([{ id: "x" }, null]);
  assert.deepEqual(harness.calls, []);
});

test("a refresh can leave tabs this worker never painted alone, as after a worker restart", async () => {
  // Chrome keeps each tab's icon when the worker stops; a new worker knows
  // only the tabs it restores. Unknown tabs are touched only when told to.
  const harness = controllerHarness({ tabs: { 1: { id: 1, url: "https://a.example/" }, 2: { id: 2, url: "https://b.example/" } } });
  harness.controller.show(1, indicator("low", "popup-page", "https://a.example/"), { animate: false });
  harness.calls.length = 0;
  const tabs = [...harness.tabMap.values()];
  harness.controller.refreshTabs(tabs, { includeUntracked: false });
  assert.deepEqual(harness.calls, [], "nothing changed for the known tab; the unknown one is left alone");
  // With the page badge on, the logo is right for every page it shows on,
  // judged or not, so those tabs are painted either way.
  harness.settings.overlay = true;
  harness.controller.refreshTabs(tabs, { includeUntracked: false });
  assert.deepEqual(harness.lastIcon(1), LOGO_ICON_PATHS);
  assert.deepEqual(harness.lastIcon(2), LOGO_ICON_PATHS);
  // Turned off by the user: every tab this worker painted goes back.
  harness.settings.overlay = false;
  harness.controller.refreshTabs(tabs);
  assert.deepEqual(harness.lastIcon(1), framePaths("low", 9));
  assert.deepEqual(harness.lastIcon(2), DEFAULT_ICON_PATHS);
});

test("navigation and tab close stop the animation and drop the tab's answer", async () => {
  const harness = controllerHarness({ overlay: false, tabs: { 8: { id: 8, active: true } } });
  harness.controller.show(8, indicator("high", "popup-page", "https://a.example/"));
  await harness.settle();
  harness.clock.advance(250);
  harness.controller.navigated(8, "https://b.example/next");
  assert.equal(harness.clock.pending(), 0);
  assert.deepEqual(harness.lastIcon(8), DEFAULT_ICON_PATHS);
  harness.clock.advance(2_000);
  assert.deepEqual(harness.lastIcon(8), DEFAULT_ICON_PATHS);
  // The page badge is on and applies to the new page: the logo returns.
  harness.settings.overlay = true;
  harness.controller.navigated(8, "https://c.example/");
  assert.deepEqual(harness.lastIcon(8), LOGO_ICON_PATHS);

  harness.settings.overlay = false;
  harness.controller.show(8, indicator("medium", "popup-page", "https://c.example/"));
  await harness.settle();
  harness.clock.advance(100);
  const before = harness.calls.length;
  harness.controller.forget(8);
  harness.clock.advance(2_000);
  assert.equal(harness.calls.length, before, "nothing is painted for a closed tab");
  assert.equal(harness.clock.pending(), 0);
  assert.equal(harness.controller.trackedTabCount(), 0);
  assert.equal(Object.hasOwn(harness.controller, "refresh"), false, "no unused single-tab refresh");
});

test("a stale active-tab answer cannot start an old animation", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const harness = controllerHarness({ tabs: { 9: { id: 9, active: true } } });
  const controller = harness.controller;
  // Hold the first tab lookup until a newer level has been shown.
  const tabMap = harness.tabMap;
  tabMap.set(9, { id: 9, active: true });
  const originalGet = tabMap.get.bind(tabMap);
  let firstLookup = true;
  tabMap.get = (id) => {
    if (firstLookup) {
      firstLookup = false;
      return gate.then(() => originalGet(id));
    }
    return originalGet(id);
  };
  controller.show(9, indicator("analyzing"));
  controller.show(9, indicator("unknown", "navigation"));
  release();
  await harness.settle();
  harness.clock.advance(2_000);
  assert.deepEqual(harness.lastIcon(9), DEFAULT_ICON_PATHS);
  assert.equal(harness.of(9, "icon").filter((call) => String(call.path[32]).includes("analyzing")).length, 0);
});

test("the same answer arriving while the active-tab lookup is pending does not cancel the animation", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const harness = controllerHarness({ tabs: { 13: { id: 13, active: true } } });
  const originalGet = harness.tabMap.get.bind(harness.tabMap);
  let firstLookup = true;
  harness.tabMap.get = (id) => {
    if (firstLookup) {
      firstLookup = false;
      return gate.then(() => originalGet(id));
    }
    return originalGet(id);
  };
  harness.controller.show(13, indicator("low"));
  // The automatic scan repeats the popup's level before Chrome answers.
  harness.controller.show(13, indicator("low", "page-scan"));
  assert.equal(harness.of(13, "icon").length, 0, "nothing is painted over the pending start");
  release();
  await harness.settle();
  harness.clock.advance(1_000);
  assert.deepEqual(
    harness.of(13, "icon").map((call) => call.path[32]),
    Array.from({ length: 10 }, (_, index) => `/src/brand/toolbar/low/0${index}-32.png`)
  );
});

test("restoring answers after a worker restart paints the held frame without replaying", async () => {
  const harness = controllerHarness({ tabs: { 10: { id: 10, active: true } } });
  harness.controller.show(10, indicator("medium"), { animate: false });
  await harness.settle();
  assert.deepEqual(harness.of(10, "icon").map((call) => call.path), [framePaths("medium", 9)]);
  assert.equal(harness.clock.pending(), 0);
  assert.deepEqual(harness.getTabCalls, []);
});

test("a tab that can't be looked up gets the last frame", async () => {
  const harness = controllerHarness({ tabs: {} });
  harness.controller.show(11, indicator("low"));
  await harness.settle();
  assert.deepEqual(harness.lastIcon(11), framePaths("low", 9));
  assert.equal(harness.clock.pending(), 0);
});

test("the controller remembers a bounded number of tabs and ignores invalid ids", () => {
  const harness = controllerHarness();
  for (let tabId = 0; tabId < 600; tabId += 1) harness.controller.show(tabId, indicator("low"), { animate: false });
  assert.ok(harness.controller.trackedTabCount() <= 512, `${harness.controller.trackedTabCount()} tabs`);
  const before = harness.calls.length;
  for (const tabId of [-1, 1.5, "7", null, undefined]) {
    harness.controller.show(tabId, indicator("low"));
    harness.controller.clear(tabId);
    harness.controller.navigated(tabId, "https://a.example/");
    harness.controller.forget(tabId);
  }
  assert.equal(harness.calls.length, before);
});

test("Chrome API failures are swallowed", async () => {
  const clock = fakeClock();
  const failing = () => Promise.reject(new Error("No tab with id"));
  const throwing = () => {
    throw new Error("No tab with id");
  };
  for (const action of [
    { setIcon: failing, setTitle: failing, setBadgeText: failing, setBadgeBackgroundColor: failing },
    { setIcon: throwing, setTitle: throwing, setBadgeText: throwing, setBadgeBackgroundColor: throwing },
    {}
  ]) {
    const controller = createToolbarIconController({
      action,
      getTab: async () => ({ active: true }),
      overlayEnabled: () => true,
      overlayAppliesTo: () => true,
      reducedMotion: () => false,
      badgeFor: () => ({ text: "OK", color: "#039855" }),
      judgedLevel,
      titleFor: () => "t",
      defaultTitle: () => "unveily",
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout
    });
    controller.show(1, indicator("low"));
    controller.show(2, indicator("low", "popup-page", "chrome://x/"));
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(2_000);
  }
});
