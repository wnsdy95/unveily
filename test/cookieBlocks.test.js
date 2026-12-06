import assert from "node:assert/strict";
import test from "node:test";

import {
  COOKIE_BLOCK_RULES_KEY,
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

// chrome.contentSettings.cookies, recording every call in order.
function fakeCookieSettings({ failSetFor = null } = {}) {
  const calls = [];
  return {
    calls,
    sets: () => calls.filter((call) => call.method === "set").map((call) => call.details),
    cookies: {
      async set(details) {
        calls.push({ method: "set", details: structuredClone(details) });
        if (failSetFor && details.primaryPattern.includes(failSetFor)) throw new Error("set failed");
      },
      async clear(details) {
        calls.push({ method: "clear", details: structuredClone(details) });
      }
    }
  };
}

function fakeStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(values) {
      Object.assign(data, structuredClone(values));
    },
    async remove(key) {
      delete data[key];
    }
  };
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
  const storage = fakeStorage(stored ? { [COOKIE_BLOCK_RULES_KEY]: stored } : {});
  const permissions = fakePermissions(granted);
  let clock = Date.parse("2026-12-06T09:00:00.000Z");
  let api = granted ? { cookies: settings.cookies } : undefined;
  const blocks = createCookieBlocks({
    // Chrome defines chrome.contentSettings only once the permission is granted.
    contentSettings: () => api,
    storage,
    permissions,
    now: () => (clock += 1_000)
  });
  return {
    blocks,
    settings,
    storage,
    permissions,
    grant() {
      permissions.state.granted = true;
      api = { cookies: settings.cookies };
    },
    revoke() {
      permissions.state.granted = false;
      api = undefined;
    },
    stored: () => storage.data[COOKIE_BLOCK_RULES_KEY]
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

test("the 301st site evicts the oldest, whose rules leave Chrome with it", async () => {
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
  assert.equal(kept.length, MAX_COOKIE_BLOCK_SITES);
  assert.equal(kept.includes("site1.example"), false, "the oldest site is evicted");
  assert.ok(kept.includes("site0.example") && kept.includes("new.example"));
  // The API cannot drop one rule: clear, then every kept site's rules again.
  assert.deepEqual(settings.calls[0], { method: "clear", details: {} });
  const sets = settings.sets();
  assert.equal(sets.length, MAX_COOKIE_BLOCK_SITES + 1, "site0 has two domains now");
  assert.equal(sets.some((details) => details.secondaryPattern === "*://*.site1.example/*"), false);
  assert.ok(sets.some((details) => details.secondaryPattern === "*://*.new.example/*"));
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
