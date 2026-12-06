// The worker can't read media queries, so extension pages record the
// system's reduced-motion setting in trusted local storage for it.
import assert from "node:assert/strict";
import test from "node:test";

import {
  REDUCED_MOTION_KEY,
  REDUCED_MOTION_QUERY,
  loadReducedMotion,
  normalizeReducedMotion,
  recordReducedMotion,
  reducedMotionQuery
} from "../src/motionPreference.js";

function fakeStorage({ failSet = false, failGet = false, data = {} } = {}) {
  const writes = [];
  return {
    writes,
    data,
    async get(key) {
      if (failGet) throw new Error("storage unavailable");
      return key in data ? { [key]: data[key] } : {};
    },
    async set(values) {
      writes.push(structuredClone(values));
      if (failSet) throw new Error("storage unavailable");
      Object.assign(data, values);
    }
  };
}

function fakeMediaQuery(matches, { legacy = false } = {}) {
  const listeners = new Set();
  const query = {
    media: REDUCED_MOTION_QUERY,
    matches,
    listenerCount: () => listeners.size,
    flip(next) {
      query.matches = next;
      for (const listener of [...listeners]) listener({ matches: next });
    }
  };
  if (legacy) {
    query.addListener = (listener) => listeners.add(listener);
    query.removeListener = (listener) => listeners.delete(listener);
  } else {
    query.addEventListener = (type, listener) => type === "change" && listeners.add(listener);
    query.removeEventListener = (type, listener) => type === "change" && listeners.delete(listener);
  }
  return query;
}

test("the setting is stored under one key as true or false", () => {
  assert.equal(REDUCED_MOTION_KEY, "prefersReducedMotion");
  assert.equal(REDUCED_MOTION_QUERY, "(prefers-reduced-motion: reduce)");
  assert.equal(normalizeReducedMotion(true), true);
  for (const value of [false, "true", 1, null, undefined, {}]) assert.equal(normalizeReducedMotion(value), false);
});

test("a page writes the current setting on load and again whenever it changes", async () => {
  const storage = fakeStorage();
  const query = fakeMediaQuery(false);
  const stop = recordReducedMotion(storage, query);
  assert.deepEqual(storage.writes, [{ prefersReducedMotion: false }]);
  query.flip(true);
  query.flip(false);
  assert.deepEqual(storage.writes, [
    { prefersReducedMotion: false },
    { prefersReducedMotion: true },
    { prefersReducedMotion: false }
  ]);
  stop();
  assert.equal(query.listenerCount(), 0);
  query.flip(true);
  assert.equal(storage.writes.length, 3, "no write after stop");

  // Older MediaQueryList objects only have addListener.
  const legacyStorage = fakeStorage();
  const legacy = fakeMediaQuery(true, { legacy: true });
  const stopLegacy = recordReducedMotion(legacyStorage, legacy);
  legacy.flip(false);
  assert.deepEqual(legacyStorage.writes, [{ prefersReducedMotion: true }, { prefersReducedMotion: false }]);
  stopLegacy();
  assert.equal(legacy.listenerCount(), 0);
});

test("without a media query or storage nothing is written, and failed writes are swallowed", async () => {
  const storage = fakeStorage();
  for (const query of [null, undefined, {}, { matches: "yes" }]) {
    const stop = recordReducedMotion(storage, query);
    assert.equal(typeof stop, "function");
    stop();
  }
  recordReducedMotion(null, fakeMediaQuery(true));
  recordReducedMotion({}, fakeMediaQuery(true));
  assert.deepEqual(storage.writes, []);

  const failing = fakeStorage({ failSet: true });
  recordReducedMotion(failing, fakeMediaQuery(true));
  const throwing = { set() { throw new Error("gone"); } };
  recordReducedMotion(throwing, fakeMediaQuery(true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failing.writes.length, 1);
});

test("the worker reads the stored setting, false by default or on failure", async () => {
  assert.equal(await loadReducedMotion(fakeStorage({ data: { prefersReducedMotion: true } })), true);
  assert.equal(await loadReducedMotion(fakeStorage({ data: { prefersReducedMotion: "true" } })), false);
  assert.equal(await loadReducedMotion(fakeStorage()), false);
  assert.equal(await loadReducedMotion(fakeStorage({ failGet: true })), false);
  assert.equal(await loadReducedMotion(undefined), false);
});

test("pages ask their own window for the query, and a window without matchMedia gives none", () => {
  const asked = [];
  const query = fakeMediaQuery(true);
  assert.equal(reducedMotionQuery({ matchMedia: (media) => (asked.push(media), query) }), query);
  assert.deepEqual(asked, [REDUCED_MOTION_QUERY]);
  assert.equal(reducedMotionQuery({}), null);
  assert.equal(reducedMotionQuery(null), null);
  assert.equal(reducedMotionQuery({ matchMedia() { throw new Error("no"); } }), null);
});
