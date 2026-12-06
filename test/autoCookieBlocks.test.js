// Spec 2026-12-06 §4, automatic: one wait per tab, 5 s after the tab's top
// document loaded; a new page or a closed tab cancels it.
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { AUTO_COOKIE_BLOCK_DELAY_MS, createAutoCookieBlockScheduler } from "../src/autoCookieBlocks.js";

const flush = async () => {
  for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve));
};

function setup({ applies = () => true, ready = Promise.resolve(), run } = {}) {
  const runs = [];
  const checked = [];
  const scheduler = createAutoCookieBlockScheduler({
    ready,
    applies(url) {
      checked.push(url);
      return applies(url);
    },
    run:
      run ||
      ((tabId, documentId) => {
        runs.push([tabId, documentId]);
      })
  });
  const load = (extra = {}) =>
    scheduler.loaded({ tabId: 7, frameId: 0, documentId: "doc-a", documentLifecycle: "active", url: "https://shop.example/", ...extra });
  return { scheduler, runs, checked, load };
}

test("a top-level page load is blocked 5 s later, once, for that document", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runs, checked, load } = setup();
  assert.equal(AUTO_COOKIE_BLOCK_DELAY_MS, 5_000);
  load();
  await flush();
  assert.deepEqual(checked, ["https://shop.example/"]);
  t.mock.timers.tick(4_999);
  await flush();
  assert.deepEqual(runs, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(runs, [[7, "doc-a"]]);
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(runs.length, 1, "once");
});

test("only a tab's active top document counts, with a usable document id", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { scheduler, runs, checked, load } = setup();
  load({ frameId: 2 });
  load({ documentLifecycle: "prerender" });
  load({ documentLifecycle: "pending_deletion" });
  load({ tabId: -1 });
  load({ tabId: "7" });
  load({ documentId: "" });
  load({ documentId: 7 });
  load({ documentId: "x".repeat(129) });
  scheduler.loaded(null);
  scheduler.loaded(undefined);
  await flush();
  t.mock.timers.tick(5_000);
  await flush();
  assert.deepEqual(checked, []);
  assert.deepEqual(runs, []);
  // A document without a lifecycle (older Chrome) counts.
  load({ documentLifecycle: undefined });
  await flush();
  t.mock.timers.tick(5_000);
  await flush();
  assert.deepEqual(runs, [[7, "doc-a"]]);
});

test("nothing waits when automatic blocking does not apply to the page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { scheduler, runs, load } = setup({ applies: (url) => !url.includes("left-out") });
  load({ url: "https://left-out.example/" });
  await flush();
  assert.equal(scheduler.pending(), 0);
  t.mock.timers.tick(5_000);
  await flush();
  assert.deepEqual(runs, []);
});

test("a new load, a cancel or cancelling every wait stops the waits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { scheduler, runs, load } = setup();
  load();
  await flush();
  t.mock.timers.tick(3_000);
  // The next page in the same tab replaces the wait.
  load({ documentId: "doc-b" });
  await flush();
  t.mock.timers.tick(3_000);
  await flush();
  assert.deepEqual(runs, []);
  t.mock.timers.tick(2_000);
  await flush();
  assert.deepEqual(runs, [[7, "doc-b"]]);

  // A new page committed, or the tab closed: cancelled.
  runs.length = 0;
  load();
  await flush();
  scheduler.cancel(7);
  scheduler.cancel(8);
  t.mock.timers.tick(5_000);
  await flush();
  assert.deepEqual(runs, []);

  // Turned off: every tab's wait is cancelled.
  load();
  load({ tabId: 8 });
  await flush();
  assert.equal(scheduler.pending(), 2);
  scheduler.cancelAll();
  assert.equal(scheduler.pending(), 0);
  t.mock.timers.tick(5_000);
  await flush();
  assert.deepEqual(runs, []);
});

test("a worker woken by the load waits for its settings first, and a failed block is contained", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  let on = false;
  const failing = mock.fn(async () => {
    throw new Error("block failed");
  });
  const { scheduler, checked, load } = setup({ ready, applies: () => on, run: failing });
  load();
  await flush();
  assert.deepEqual(checked, [], "the setting is not known yet");
  on = true;
  release();
  await flush();
  assert.equal(scheduler.pending(), 1);
  t.mock.timers.tick(5_000);
  await flush();
  assert.equal(failing.mock.callCount(), 1);

  // A load cancels the tab's earlier wait at once, even before the settings
  // are read; a worker whose start failed schedules nothing.
  const broken = setup({ ready: Promise.reject(new Error("start failed")) });
  broken.load();
  await flush();
  assert.equal(broken.scheduler.pending(), 0);
  assert.throws(() => createAutoCookieBlockScheduler({ run() {} }), TypeError);
  assert.throws(() => createAutoCookieBlockScheduler({ applies() {} }), TypeError);
});
