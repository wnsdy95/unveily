import assert from "node:assert/strict";
import test from "node:test";

import {
  COOKIE_BLOCK_AUTO_SKIP_KEY,
  COOKIE_BLOCK_RULES_KEY,
  COOKIE_BLOCK_SITES_AFTER_EVICTION,
  MAX_COOKIE_BLOCK_AUTO_SKIP_SITES,
  MAX_COOKIE_BLOCK_DOMAINS,
  MAX_COOKIE_BLOCK_SITES,
  cookieBlockSite,
  createCookieBlocks,
  isBlockableDomain,
  normalizeCookieBlockRules
} from "../src/cookieBlocks.js";

function eventChannel() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
    emit(...args) {
      for (const listener of listeners) listener(...args);
    }
  };
}

// chrome.contentSettings.cookies, recording every call in order. A test may
// change `failSetFor` and `failClear` between calls.
function fakeCookieSettings({ failSetFor = null } = {}) {
  const calls = [];
  const settings = {
    calls,
    failSetFor,
    failClear: false,
    sets: () => calls.filter((call) => call.method === "set").map((call) => call.details),
    // "clear" and "set:<ad domain>@<site>", in order.
    trace: () =>
      calls.map((call) =>
        call.method === "clear"
          ? "clear"
          : `set:${call.details.primaryPattern.slice(6, -2)}@${call.details.secondaryPattern.slice(6, -2)}`
      ),
    cookies: {
      async set(details) {
        calls.push({ method: "set", details: structuredClone(details) });
        if (settings.failSetFor && details.primaryPattern.includes(settings.failSetFor)) throw new Error("set failed");
      },
      async clear(details) {
        calls.push({ method: "clear", details: structuredClone(details) });
        if (settings.failClear) throw new Error("clear failed");
      }
    }
  };
  return settings;
}

function fakeStorage(initial = {}) {
  const data = structuredClone(initial);
  const storage = {
    data,
    writes: 0,
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(values) {
      storage.writes += 1;
      Object.assign(data, structuredClone(values));
    },
    async remove(key) {
      delete data[key];
    }
  };
  return storage;
}

function fakePermissions(granted = true) {
  const state = { granted };
  return {
    state,
    onRemoved: eventChannel(),
    onAdded: eventChannel(),
    async contains(details) {
      assert.deepEqual(details, { permissions: ["contentSettings"] });
      return state.granted;
    }
  };
}

function setup({ granted = true, stored, failSetFor } = {}) {
  const settings = fakeCookieSettings({ failSetFor });
  // chrome.storage.local: it outlives a stopped worker and a browser restart.
  const storage = fakeStorage(stored ? { [COOKIE_BLOCK_RULES_KEY]: stored } : {});
  const permissions = fakePermissions(granted);
  let clock = Date.parse("2026-12-06T09:00:00.000Z");
  let api = granted ? { cookies: settings.cookies } : undefined;
  const options = {
    // Chrome defines chrome.contentSettings only once the permission is granted.
    contentSettings: () => api,
    storage,
    permissions,
    now: () => (clock += 1_000)
  };
  const blocks = createCookieBlocks(options);
  return {
    blocks,
    settings,
    storage,
    permissions,
    // A worker started again, over the same storage and Chrome rules.
    restart: () => createCookieBlocks(options),
    grant() {
      permissions.state.granted = true;
      api = { cookies: settings.cookies };
    },
    revoke() {
      permissions.state.granted = false;
      api = undefined;
    },
    stored: () => storage.data[COOKIE_BLOCK_RULES_KEY],
    skipped: () => storage.data[COOKIE_BLOCK_AUTO_SKIP_KEY]
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("blocking a site sets one block rule per ad domain, the cookie's domain first and the page's site second", async () => {
  const { blocks, settings, stored } = setup();
  assert.deepEqual(await blocks.block("shop.example", ["criteo.net"], "button"), {
    ok: true,
    site: "shop.example",
    domains: ["criteo.net"]
  });
  assert.deepEqual(settings.calls, [
    {
      method: "set",
      details: { primaryPattern: "*://*.criteo.net/*", secondaryPattern: "*://*.shop.example/*", setting: "block" }
    }
  ]);
  assert.deepEqual(stored(), {
    sites: { "shop.example": { domains: ["criteo.net"], at: "2026-12-06T09:00:01.000Z", via: "button" } }
  });
  assert.deepEqual(await blocks.stateFor("shop.example"), {
    site: "shop.example",
    domains: ["criteo.net"],
    via: "button",
    permission: true
  });
  assert.deepEqual(await blocks.stateFor("other.example"), { site: "other.example", domains: [], via: null, permission: true });
});

// Ruling R-T5a: an ad host on a protected domain is an entry of its own.
test("an ad host entry is blocked as that host and its subdomains only, and is read back as stored", async () => {
  const { blocks, settings, stored } = setup();
  assert.deepEqual(await blocks.block("myshop.co.kr", ["bc.ds.kakao.com", "siape.veta.naver.com"], "button"), {
    ok: true,
    site: "myshop.co.kr",
    domains: ["bc.ds.kakao.com", "siape.veta.naver.com"]
  });
  assert.deepEqual(settings.sets(), [
    { primaryPattern: "*://*.bc.ds.kakao.com/*", secondaryPattern: "*://*.myshop.co.kr/*", setting: "block" },
    { primaryPattern: "*://*.siape.veta.naver.com/*", secondaryPattern: "*://*.myshop.co.kr/*", setting: "block" }
  ]);
  assert.deepEqual(normalizeCookieBlockRules(stored()).sites["myshop.co.kr"].domains, ["bc.ds.kakao.com", "siape.veta.naver.com"]);
  assert.deepEqual((await blocks.stateFor("myshop.co.kr")).domains, ["bc.ds.kakao.com", "siape.veta.naver.com"]);
});

test("blocking again merges the site's domains; an automatic block keeps a button block's via", async () => {
  const { blocks, stored } = setup();
  await blocks.block("shop.example", ["criteo.net", "facebook.net"], "button");
  const again = await blocks.block("shop.example", ["facebook.net", "doubleclick.net", "criteo.net"], "auto");
  assert.deepEqual(again.domains, ["criteo.net", "facebook.net", "doubleclick.net"]);
  assert.equal(stored().sites["shop.example"].via, "button");
  await blocks.block("news.example", ["criteo.net"], "auto");
  assert.equal(stored().sites["news.example"].via, "auto");
  await blocks.block("news.example", ["criteo.net"], "button");
  assert.equal(stored().sites["news.example"].via, "button");

  // At most 16 domains a site, each a plain registrable domain, once.
  const many = Array.from({ length: 20 }, (_, index) => `exchange${index}.com`);
  const capped = await blocks.block("big.example", ["EXCHANGE0.COM", "*.bad", "1.2.3.4", "", 42, ...many], "button");
  assert.equal(capped.domains.length, MAX_COOKIE_BLOCK_DOMAINS);
  assert.deepEqual(capped.domains.slice(0, 2), ["exchange0.com", "exchange1.com"]);
});

test("undoing one site clears every rule and re-applies the other sites' rules (Review Focus 2)", async () => {
  const { blocks, settings, stored } = setup();
  await blocks.block("a.example", ["criteo.net", "facebook.net"], "button");
  await blocks.block("b.example", ["doubleclick.net", "facebook.com"], "button");
  settings.calls.length = 0;

  assert.deepEqual(await blocks.unblock("a.example"), { ok: true });
  assert.deepEqual(settings.calls, [
    { method: "clear", details: {} },
    { method: "set", details: { primaryPattern: "*://*.doubleclick.net/*", secondaryPattern: "*://*.b.example/*", setting: "block" } },
    { method: "set", details: { primaryPattern: "*://*.facebook.com/*", secondaryPattern: "*://*.b.example/*", setting: "block" } }
  ]);
  assert.deepEqual(Object.keys(stored().sites), ["b.example"]);
  assert.deepEqual(stored().sites["b.example"].domains, ["doubleclick.net", "facebook.com"]);

  // A site that is not blocked needs nothing.
  settings.calls.length = 0;
  assert.deepEqual(await blocks.unblock("a.example"), { ok: true });
  assert.deepEqual(await blocks.unblock("not a site"), { ok: true });
  assert.deepEqual(settings.calls, []);

  assert.deepEqual(await blocks.unblockAll(), { ok: true });
  assert.deepEqual(settings.calls, [{ method: "clear", details: {} }]);
  assert.deepEqual(stored(), { sites: {} });
});

// Eviction costs a clear plus every kept site's rules: when the 301st site
// comes, the oldest are dropped down to 250 at once, so the cost is paid at
// most once per 50 new sites.
test("the 301st site evicts the oldest down to 250 at once, whose rules leave Chrome with one clear", async () => {
  const sites = {};
  for (let index = 0; index < MAX_COOKIE_BLOCK_SITES; index += 1) {
    sites[`site${index}.example`] = {
      domains: ["criteo.net"],
      at: new Date(Date.parse("2026-11-01T00:00:00.000Z") + index * 60_000).toISOString(),
      via: "button"
    };
  }
  const { blocks, settings, stored } = setup({ stored: { sites } });
  // The oldest site blocked again becomes the newest.
  await blocks.block("site0.example", ["facebook.net"], "button");
  assert.equal(Object.keys(stored().sites).length, MAX_COOKIE_BLOCK_SITES);
  assert.ok(stored().sites["site0.example"], "a site blocked again is not the oldest any more");
  settings.calls.length = 0;

  await blocks.block("new.example", ["criteo.net"], "button");
  const kept = Object.keys(stored().sites);
  assert.equal(COOKIE_BLOCK_SITES_AFTER_EVICTION, 250);
  assert.equal(kept.length, COOKIE_BLOCK_SITES_AFTER_EVICTION + 1, "250 sites plus the new one");
  for (let index = 1; index <= 50; index += 1) assert.equal(kept.includes(`site${index}.example`), false, `site${index} is evicted`);
  assert.ok(kept.includes("site51.example") && kept.includes("site0.example") && kept.includes("new.example"));
  // The API cannot drop one rule: one clear, then every kept site's rules again.
  assert.deepEqual(settings.calls.filter((call) => call.method === "clear"), [{ method: "clear", details: {} }]);
  assert.deepEqual(settings.calls[0], { method: "clear", details: {} });
  const sets = settings.sets();
  assert.equal(sets.length, COOKIE_BLOCK_SITES_AFTER_EVICTION + 2, "site0 has two domains now");
  assert.equal(sets.some((details) => details.secondaryPattern === "*://*.site50.example/*"), false);
  assert.ok(sets.some((details) => details.secondaryPattern === "*://*.new.example/*"));

  // The next 49 new sites fit without another clear.
  settings.calls.length = 0;
  for (let index = 0; index < 49; index += 1) await blocks.block(`later${index}.example`, ["criteo.net"], "button");
  assert.equal(Object.keys(stored().sites).length, MAX_COOKIE_BLOCK_SITES);
  assert.equal(settings.calls.some((call) => call.method === "clear"), false);
});

// A block stamps `at` from the clock, and eviction goes by `at`: a clock set
// back must not make the site just blocked the oldest one.
test("the site being blocked is never the one evicted, even when the clock has gone back", async () => {
  const sites = {};
  for (let index = 0; index < MAX_COOKIE_BLOCK_SITES; index += 1) {
    sites[`site${index}.example`] = {
      domains: ["criteo.net"],
      at: new Date(Date.parse("2027-06-01T00:00:00.000Z") + index * 60_000).toISOString(),
      via: "auto"
    };
  }
  const { blocks, stored } = setup({ stored: { sites } });
  assert.deepEqual(await blocks.block("new.example", ["facebook.net"], "auto"), {
    ok: true,
    site: "new.example",
    domains: ["facebook.net"]
  });
  const kept = Object.keys(stored().sites);
  assert.equal(kept.length, COOKIE_BLOCK_SITES_AFTER_EVICTION + 1);
  assert.ok(kept.includes("new.example"), "the site just blocked stays");
  assert.equal(kept.includes("site0.example"), false, "the oldest other sites go");
  assert.equal(kept.includes("site49.example"), false);
  assert.ok(kept.includes("site50.example"));
});

// Auto mode blocks after every page load: merging must not clear and re-set
// every site's rules each time.
test("a merge sets only the new entries' rules, and an automatic block that adds nothing writes nothing", async () => {
  const { blocks, settings, storage, stored } = setup();
  await blocks.block("a.example", ["criteo.net"], "button");
  await blocks.block("b.example", ["facebook.net"], "auto");
  settings.calls.length = 0;

  assert.deepEqual(await blocks.block("a.example", ["criteo.net", "doubleclick.net"], "auto"), {
    ok: true,
    site: "a.example",
    domains: ["criteo.net", "doubleclick.net"]
  });
  assert.deepEqual(settings.trace(), ["set:doubleclick.net@a.example"]);
  assert.equal(stored().sites["a.example"].via, "button", "the user's block stays theirs");
  await blocks.block("c.example", ["criteo.net", "facebook.net"], "auto");
  assert.deepEqual(settings.trace(), ["set:doubleclick.net@a.example", "set:criteo.net@c.example", "set:facebook.net@c.example"]);

  // A page load that finds nothing new leaves Chrome and storage alone.
  settings.calls.length = 0;
  const before = structuredClone(stored());
  const writes = storage.writes;
  assert.deepEqual(await blocks.block("a.example", ["doubleclick.net"], "auto"), {
    ok: true,
    site: "a.example",
    domains: ["criteo.net", "doubleclick.net"]
  });
  assert.deepEqual(settings.calls, []);
  assert.equal(storage.writes, writes);
  assert.deepEqual(stored(), before);

  // A press by the user is kept even when it adds nothing: the block becomes theirs.
  assert.equal((await blocks.block("b.example", ["facebook.net"], "button")).ok, true);
  assert.deepEqual(settings.calls, []);
  assert.equal(stored().sites["b.example"].via, "button");
});

// Ruling R-T6a: the user's undo sticks. An undone site goes on a skip list
// automatic mode never blocks; the user's own press takes it off again.
test("an undone site is never blocked automatically again, until the user blocks it", async () => {
  const { blocks, settings, storage, stored, skipped } = setup();
  await blocks.block("a.example", ["criteo.net"], "auto");
  await blocks.block("b.example", ["facebook.net"], "button");
  assert.deepEqual(await blocks.unblock("a.example"), { ok: true });
  assert.deepEqual(skipped(), ["a.example"]);
  assert.deepEqual(await blocks.unblock("b.example"), { ok: true });
  assert.deepEqual(skipped(), ["a.example", "b.example"]);

  settings.calls.length = 0;
  const writes = storage.writes;
  assert.deepEqual(await blocks.block("a.example", ["criteo.net", "doubleclick.net"], "auto"), { ok: false, code: "SKIPPED" });
  assert.deepEqual(settings.calls, []);
  assert.equal(storage.writes, writes, "nothing is written");
  assert.deepEqual(Object.keys(stored().sites), []);

  // The user's press blocks it again and lets automatic mode add to it.
  assert.equal((await blocks.block("a.example", ["criteo.net"], "button")).ok, true);
  assert.deepEqual(skipped(), ["b.example"]);
  assert.deepEqual(
    (await blocks.block("a.example", ["doubleclick.net"], "auto")).domains,
    ["criteo.net", "doubleclick.net"]
  );

  // Undoing again moves the site to the newest end; "모두 해제" is a reset of
  // the rules, not a per-site refusal, and adds nothing to the list.
  await blocks.block("c.example", ["criteo.net"], "auto");
  await blocks.unblock("b.example");
  assert.deepEqual(skipped(), ["b.example"]);
  await blocks.unblock("a.example");
  assert.deepEqual(skipped(), ["b.example", "a.example"]);
  assert.deepEqual(await blocks.unblockAll(), { ok: true });
  assert.deepEqual(skipped(), ["b.example", "a.example"]);
  assert.equal((await blocks.block("c.example", ["criteo.net"], "auto")).ok, true, "c.example was not refused by the user");
  // An invalid site is not listed.
  await blocks.unblock("not a site");
  assert.deepEqual(skipped(), ["b.example", "a.example"]);
});

// Review Focus 5: a site left out of watching loses its automatic block, as
// by an undo (one clear, the others re-applied), but it is not put on the
// skip list: the exclusion already keeps automatic mode away. A block the
// user pressed for stays.
test("removing the automatic blocks of left-out sites keeps the user's own blocks and skips nothing", async () => {
  const { blocks, settings, stored, skipped } = setup();
  await blocks.block("a.example", ["criteo.net"], "auto");
  await blocks.block("b.example", ["facebook.net"], "button");
  await blocks.block("c.example", ["doubleclick.net"], "auto");
  settings.calls.length = 0;

  assert.deepEqual(await blocks.unblockAutomatic(["a.example", "b.example", "elsewhere.example"]), { ok: true, removed: ["a.example"] });
  assert.deepEqual(Object.keys(stored().sites), ["b.example", "c.example"]);
  assert.deepEqual(settings.trace(), ["clear", "set:facebook.net@b.example", "set:doubleclick.net@c.example"]);
  assert.equal(skipped(), undefined, "nothing is put on the skip list");

  // Nothing automatic to remove: Chrome is left alone.
  settings.calls.length = 0;
  assert.deepEqual(await blocks.unblockAutomatic(["b.example"]), { ok: true, removed: [] });
  assert.deepEqual(await blocks.unblockAutomatic("c.example"), { ok: true, removed: [] });
  assert.deepEqual(settings.calls, []);

  // A refused clear keeps the block and reports it; it never rejects.
  settings.failClear = true;
  assert.deepEqual(await blocks.unblockAutomatic(["c.example"]), { ok: false, code: "UNBLOCK_FAILED", removed: [] });
  assert.ok(stored().sites["c.example"]);
});

// Final review: an automatic block that passed the worker's gate and waits
// behind a left-out site's cleanup is asked again when its turn comes.
test("an automatic block asks again whether it is still wanted once its turn comes", async () => {
  const { blocks, settings, stored } = setup();
  let wanted = true;
  const stillWanted = () => wanted;
  const queued = [
    blocks.block("a.example", ["criteo.net"], "button"),
    blocks.block("left-out.example", ["facebook.net"], "auto", { stillWanted })
  ];
  // The site is left out while the automatic block waits its turn.
  wanted = false;
  const [, automatic] = await Promise.all(queued);
  assert.deepEqual(automatic, { ok: false, code: "NOT_AUTOMATIC" });
  assert.deepEqual(Object.keys(stored().sites), ["a.example"]);
  assert.deepEqual(settings.trace(), ["set:criteo.net@a.example"]);
  // A press of the user's is never asked: the question is for automatic blocks.
  const pressed = await blocks.block("left-out.example", ["facebook.net"], "button", { stillWanted });
  assert.equal(pressed.ok, true);
  wanted = true;
  assert.equal((await blocks.block("other.example", ["criteo.net"], "auto", { stillWanted })).ok, true);
});

test("the skip list keeps the newest 300 sites and reads back only plain site names", async () => {
  assert.equal(MAX_COOKIE_BLOCK_AUTO_SKIP_SITES, 300);
  const many = Array.from({ length: MAX_COOKIE_BLOCK_AUTO_SKIP_SITES }, (_, index) => `old${index}.example`);
  const { blocks, storage, skipped } = setup();
  storage.data[COOKIE_BLOCK_AUTO_SKIP_KEY] = ["bad site", "*.x.example", 42, null, ...many, "old5.example"];
  await blocks.unblock("new.example");
  const list = skipped();
  assert.equal(list.length, MAX_COOKIE_BLOCK_AUTO_SKIP_SITES);
  assert.equal(list.at(-1), "new.example");
  assert.equal(list.includes("old0.example"), false, "the oldest is dropped");
  assert.ok(list.includes("old1.example") && list.includes("old5.example"));
  assert.equal(new Set(list).size, list.length, "each site once");
  assert.ok(list.every((site) => typeof site === "string" && !site.includes(" ") && !site.startsWith("*")));

  // An odd stored value refuses nothing.
  storage.data[COOKIE_BLOCK_AUTO_SKIP_KEY] = { "x.example": true };
  assert.equal((await blocks.block("x.example", ["criteo.net"], "auto")).ok, true);
});

// Review Focus 2: undo is clear plus re-apply. When a re-apply stops half
// way, the stored sites lose their rules in Chrome; the worker marks it (in
// memory and in local storage, which outlives a browser restart as Chrome's
// rules do) and the next change, or a worker started again, re-applies the
// stored list before anything else.
test("a re-apply that stops half way is repaired by the next change and by a worker started again", async () => {
  const context = setup();
  const { blocks, settings, storage, stored } = context;
  await blocks.block("a.example", ["criteo.net"], "button");
  await blocks.block("b.example", ["doubleclick.net"], "button");
  await blocks.block("c.example", ["facebook.net"], "button");
  settings.calls.length = 0;

  settings.failSetFor = "doubleclick.net";
  assert.deepEqual(await blocks.unblock("a.example"), { ok: false, code: "UNBLOCK_FAILED" });
  assert.deepEqual(settings.trace(), ["clear", "set:doubleclick.net@b.example"], "c.example lost its rule");
  assert.deepEqual(Object.keys(stored().sites), ["b.example", "c.example"]);
  assert.equal(storage.data.cookieBlockNeedsResync, true);

  // Retrying the undo no longer returns early: it re-applies first.
  settings.failSetFor = null;
  settings.calls.length = 0;
  assert.deepEqual(await blocks.unblock("a.example"), { ok: true });
  assert.deepEqual(settings.trace(), ["clear", "set:doubleclick.net@b.example", "set:facebook.net@c.example"]);
  assert.equal("cookieBlockNeedsResync" in storage.data, false);
  settings.calls.length = 0;
  await blocks.stateFor("b.example");
  assert.deepEqual(settings.calls, [], "nothing left to repair");

  // A block whose rollback fails is marked too; so is "unblock all" when
  // Chrome refuses the clear, and a re-apply that fails.
  settings.failSetFor = "bad-ads.com";
  settings.failClear = true;
  assert.deepEqual(await blocks.block("d.example", ["bad-ads.com"], "button"), { ok: false, code: "BLOCK_FAILED" });
  assert.equal(storage.data.cookieBlockNeedsResync, true);
  settings.failSetFor = null;
  assert.deepEqual(await blocks.unblockAll(), { ok: false, code: "UNBLOCK_FAILED" });
  assert.deepEqual(stored(), { sites: {} });
  assert.deepEqual(await blocks.reapplyAll(), { ok: false, code: "REAPPLY_FAILED" });
  assert.equal(storage.data.cookieBlockNeedsResync, true);
  settings.failClear = false;
  settings.calls.length = 0;
  assert.equal((await blocks.block("e.example", ["criteo.net"], "button")).ok, true);
  assert.deepEqual(settings.trace(), ["clear", "set:criteo.net@e.example"], "Chrome's leftover rules are cleared first");
  assert.equal("cookieBlockNeedsResync" in storage.data, false);

  // A worker started again, after a browser restart too, finds the mark in
  // local storage and repairs at start; with no mark it does nothing.
  storage.data.cookieBlockNeedsResync = true;
  const restarted = context.restart();
  settings.calls.length = 0;
  assert.deepEqual(await restarted.resyncIfNeeded(), { ok: true, resynced: true });
  assert.deepEqual(settings.trace(), ["clear", "set:criteo.net@e.example"]);
  assert.equal("cookieBlockNeedsResync" in storage.data, false);
  settings.calls.length = 0;
  assert.deepEqual(await context.restart().resyncIfNeeded(), { ok: true, resynced: false });
  assert.deepEqual(settings.calls, []);

  // Without the permission the mark waits for it.
  storage.data.cookieBlockNeedsResync = true;
  context.revoke();
  assert.deepEqual(await context.restart().resyncIfNeeded(), { ok: false, code: "NO_PERMISSION" });
  assert.equal(storage.data.cookieBlockNeedsResync, true);
});

test("without the permission nothing is set or stored, and removing it clears the stored rules", async () => {
  const context = setup({ granted: false });
  const { blocks, settings, permissions, stored } = context;
  assert.deepEqual(await blocks.block("shop.example", ["criteo.net"], "button"), { ok: false, code: "NO_PERMISSION" });
  assert.equal(stored(), undefined);
  assert.equal(await blocks.hasPermission(), false);
  assert.deepEqual(await blocks.stateFor("shop.example"), { site: "shop.example", domains: [], via: null, permission: false });
  // Nothing to undo without the API: storage alone changes.
  assert.deepEqual(await blocks.unblock("shop.example"), { ok: true });

  context.grant();
  assert.equal((await blocks.block("shop.example", ["criteo.net"], "button")).ok, true);
  assert.equal((await blocks.block("news.example", ["facebook.net"], "button")).ok, true);
  assert.equal(Object.keys(stored().sites).length, 2);

  // Another permission going away leaves the rules alone.
  permissions.onRemoved.emit({ permissions: ["notifications"], origins: [] });
  await flush();
  assert.equal(Object.keys(stored().sites).length, 2);

  context.revoke();
  permissions.onRemoved.emit({ permissions: ["contentSettings"], origins: [] });
  await flush();
  assert.equal(stored(), undefined, "cookieBlockRules is cleared");
  assert.deepEqual(await blocks.list(), []);
  assert.equal(settings.calls.filter((call) => call.method === "clear").length, 0, "the API is gone with the permission");
});

test("a stored list read while the permission is missing is cleared as on removal", async () => {
  const stored = { sites: { "shop.example": { domains: ["criteo.net"], at: "2026-12-01T00:00:00.000Z", via: "button" } } };
  const context = setup({ granted: false, stored });
  assert.deepEqual(await context.blocks.stateFor("shop.example"), {
    site: "shop.example",
    domains: [],
    via: null,
    permission: false
  });
  assert.equal(context.stored(), undefined);
});

test("granting the permission again re-applies exactly the stored rules", async () => {
  const stored = { sites: { "shop.example": { domains: ["criteo.net"], at: "2026-12-01T00:00:00.000Z", via: "button" } } };
  const { blocks, settings, permissions } = setup({ stored });
  permissions.onAdded.emit({ permissions: ["cookies"], origins: [] });
  await flush();
  assert.deepEqual(settings.calls, []);
  permissions.onAdded.emit({ permissions: ["contentSettings"], origins: [] });
  await flush();
  await blocks.list();
  assert.deepEqual(settings.calls, [
    { method: "clear", details: {} },
    { method: "set", details: { primaryPattern: "*://*.criteo.net/*", secondaryPattern: "*://*.shop.example/*", setting: "block" } }
  ]);
  settings.calls.length = 0;
  assert.deepEqual(await blocks.reapplyAll(), { ok: true });
  assert.equal(settings.calls.length, 2);
});

test("a rule Chrome refuses leaves the stored rules and Chrome's rules as they were", async () => {
  const { blocks, settings, stored } = setup({ failSetFor: "bad-ads.com" });
  await blocks.block("shop.example", ["criteo.net"], "button");
  const before = structuredClone(stored());
  settings.calls.length = 0;
  assert.deepEqual(await blocks.block("shop.example", ["bad-ads.com"], "button"), { ok: false, code: "BLOCK_FAILED" });
  assert.deepEqual(stored(), before);
  // Chrome is brought back in line with what is stored.
  assert.deepEqual(settings.calls.slice(-2), [
    { method: "clear", details: {} },
    { method: "set", details: { primaryPattern: "*://*.criteo.net/*", secondaryPattern: "*://*.shop.example/*", setting: "block" } }
  ]);
});

test("block, undo and reads run one at a time, in the order asked", async () => {
  const { blocks, settings, stored } = setup();
  const pending = [
    blocks.block("a.example", ["criteo.net"], "button"),
    blocks.block("b.example", ["facebook.net"], "button"),
    blocks.unblock("a.example"),
    blocks.stateFor("b.example")
  ];
  const [, , , state] = await Promise.all(pending);
  assert.deepEqual(state.domains, ["facebook.net"]);
  assert.deepEqual(Object.keys(stored().sites), ["b.example"]);
  assert.deepEqual(
    settings.calls.map((call) => `${call.method}:${call.details.secondaryPattern || ""}`),
    ["set:*://*.a.example/*", "set:*://*.b.example/*", "clear:", "set:*://*.b.example/*"]
  );
});

test("an empty or invalid request blocks nothing", async () => {
  const { blocks, settings, stored } = setup();
  for (const [site, domains] of [
    ["shop.example", []],
    ["shop.example", ["1.2.3.4", "*.criteo.net", "criteo"]],
    ["shop.example", "criteo.net"],
    ["", ["criteo.net"]],
    ["*.shop.example", ["criteo.net"]],
    ["localhost", ["criteo.net"]]
  ]) {
    assert.deepEqual(await blocks.block(site, domains, "button"), { ok: false, code: "NO_AD_COMPANIES" }, `${site} ${domains}`);
  }
  assert.deepEqual(settings.calls, []);
  assert.equal(stored(), undefined);
  assert.deepEqual(await blocks.stateFor(""), { site: "", domains: [], via: null, permission: true });
});

test("stored rules are read back only in their known shape, newest site first", async () => {
  assert.deepEqual(normalizeCookieBlockRules(null), { sites: {} });
  assert.deepEqual(normalizeCookieBlockRules({ sites: [] }), { sites: {} });
  const rules = normalizeCookieBlockRules({
    sites: {
      "old.example": { domains: ["criteo.net", "criteo.net", "bad domain"], at: "2026-11-01T00:00:00.000Z", via: "auto" },
      "new.example": { domains: ["facebook.net"], at: "2026-12-01T00:00:00.000Z", via: "elsewhere" },
      "empty.example": { domains: [], at: "2026-12-01T00:00:00.000Z", via: "button" },
      "bad site": { domains: ["criteo.net"] },
      "undated.example": { domains: ["criteo.net"], at: "yesterday" },
      ...JSON.parse('{"__proto__": {"domains": ["criteo.net"]}}')
    }
  });
  assert.deepEqual(Object.keys(rules.sites).sort(), ["new.example", "old.example", "undated.example"]);
  assert.deepEqual(rules.sites["old.example"], { domains: ["criteo.net"], at: "2026-11-01T00:00:00.000Z", via: "auto" });
  assert.equal(rules.sites["new.example"].via, "button");
  assert.equal(rules.sites["undated.example"].at, "1970-01-01T00:00:00.000Z");

  const { blocks } = setup({ stored: { sites: rules.sites } });
  assert.deepEqual(
    (await blocks.list()).map((entry) => entry.site),
    ["new.example", "old.example", "undated.example"]
  );
});

test("a site is the page's registrable domain, and only a plain domain name can be one", () => {
  assert.equal(cookieBlockSite("https://www.shop.co.kr/products/1?x=1"), "shop.co.kr");
  assert.equal(cookieBlockSite("http://store.example.com/"), "example.com");
  for (const url of ["https://127.0.0.1/", "http://localhost:8080/", "https://[::1]/", "file:///tmp/a.html", "chrome://settings", "not a url", ""]) {
    assert.equal(cookieBlockSite(url), "", url);
  }
  for (const domain of ["criteo.net", "xn--hq1bm8jm9l.com", "a-b.co.kr"]) assert.equal(isBlockableDomain(domain), true, domain);
  for (const domain of ["criteo", "*.criteo.net", "-criteo.net", "criteo-.net", "criteo..net", "1.2.3.4", "Criteo.net", "crit_eo.net", `${"a".repeat(64)}.com`, `${"a.".repeat(127)}com`, 42, null]) {
    assert.equal(isBlockableDomain(domain), false, String(domain));
  }
});
