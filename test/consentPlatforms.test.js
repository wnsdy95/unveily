// The page-world consent-platform functions (spec §2). Chrome sends only a
// function's source to the page, so each test that matters for the page runs
// the function from its source text in a fresh context, with stub globals
// standing in for the page's own platform objects.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { applyConsentPlatformChoice, probeConsentPlatforms } from "../src/consentPlatforms.js";

// Runs `func` the way chrome.scripting.executeScript({ world: "MAIN", func })
// does: its source alone, in a page whose globals are `page`, with the result
// serialized back.
function runInPage(func, page = {}, args = []) {
  const context = vm.createContext({});
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(page))) {
    Object.defineProperty(context, key, descriptor);
  }
  context.__args = args;
  return structuredClone(vm.runInContext(`(${func.toString()})(...__args)`, context));
}

function realOneTrust({ closed = false } = {}) {
  const calls = [];
  return {
    calls,
    RejectAll() {
      calls.push("RejectAll");
    },
    AllowAll() {
      calls.push("AllowAll");
    },
    IsAlertBoxClosed() {
      return closed;
    },
    ToggleInfoDisplay() {}
  };
}

const NO_PLATFORM = { platform: null, canReject: false, canAccept: false, state: "unknown" };

test("a real-shaped OneTrust is named, with both calls and the banner state", () => {
  assert.deepEqual(runInPage(probeConsentPlatforms, { OneTrust: realOneTrust() }), {
    platform: "onetrust",
    canReject: true,
    canAccept: true,
    state: "none"
  });
  // A choice is stored, which one OneTrust does not tell.
  assert.equal(runInPage(probeConsentPlatforms, { OneTrust: realOneTrust({ closed: true }) }).state, "stored");
});

// Review Focus 4: a page's fake platform object gives a platform-free answer.
test("a OneTrust whose calls are not functions is no platform", () => {
  assert.deepEqual(runInPage(probeConsentPlatforms, { OneTrust: { RejectAll: 1 } }), NO_PLATFORM);
  assert.deepEqual(runInPage(probeConsentPlatforms, { OneTrust: "OneTrust" }), NO_PLATFORM);
});

test("a platform getter or state call that throws gives no platform, never an error", () => {
  const throwingGetter = {};
  Object.defineProperty(throwingGetter, "OneTrust", {
    get() {
      throw new Error("blocked");
    },
    enumerable: true
  });
  assert.deepEqual(runInPage(probeConsentPlatforms, throwingGetter), NO_PLATFORM);

  const throwingMethods = {};
  Object.defineProperty(throwingMethods, "RejectAll", {
    get() {
      throw new Error("blocked");
    },
    enumerable: true
  });
  assert.deepEqual(runInPage(probeConsentPlatforms, { OneTrust: throwingMethods }), NO_PLATFORM);

  const brokenState = {
    ...realOneTrust(),
    IsAlertBoxClosed() {
      throw new Error("fake");
    }
  };
  assert.deepEqual(runInPage(probeConsentPlatforms, { OneTrust: brokenState }), NO_PLATFORM);

  // A proxy that throws on every read, at the top and inside.
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error("hostile");
      },
      has() {
        throw new Error("hostile");
      }
    }
  );
  assert.deepEqual(runInPage(probeConsentPlatforms, { Cookiebot: hostile, Didomi: hostile, OneTrust: hostile }), NO_PLATFORM);
});

test("Cookiebot and Didomi are named with the state their API reports", () => {
  const cookiebot = (consent, extra = {}) => ({
    submitCustomConsent() {},
    hasResponse: true,
    consented: false,
    declined: false,
    consent: { necessary: true, preferences: false, statistics: false, marketing: false, ...consent },
    ...extra
  });
  assert.deepEqual(runInPage(probeConsentPlatforms, { Cookiebot: cookiebot({}) }), {
    platform: "cookiebot",
    canReject: true,
    canAccept: true,
    state: "rejected"
  });
  assert.equal(
    runInPage(probeConsentPlatforms, { Cookiebot: cookiebot({ preferences: true, statistics: true, marketing: true }) }).state,
    "accepted"
  );
  assert.equal(runInPage(probeConsentPlatforms, { Cookiebot: cookiebot({ statistics: true }) }).state, "stored");
  assert.equal(runInPage(probeConsentPlatforms, { Cookiebot: cookiebot({}, { hasResponse: undefined }) }).state, "unknown");
  assert.equal(runInPage(probeConsentPlatforms, { Cookiebot: cookiebot({}, { hasResponse: false }) }).state, "none");
  assert.deepEqual(runInPage(probeConsentPlatforms, { Cookiebot: { submitCustomConsent: "no" } }), NO_PLATFORM);

  const didomi = (purposes, collect = false) => ({
    setUserAgreeToAll() {},
    setUserDisagreeToAll() {},
    shouldUserStatusBeCollected: () => collect,
    getCurrentUserStatus: () => ({ purposes })
  });
  const allOn = { cookies: { id: "cookies", enabled: true }, analytics: { id: "analytics", enabled: true } };
  assert.deepEqual(runInPage(probeConsentPlatforms, { Didomi: didomi(allOn) }), {
    platform: "didomi",
    canReject: true,
    canAccept: true,
    state: "accepted"
  });
  assert.equal(runInPage(probeConsentPlatforms, { Didomi: didomi(allOn, true) }).state, "none");
  assert.equal(
    runInPage(probeConsentPlatforms, { Didomi: didomi({ ...allOn, analytics: { id: "analytics", enabled: false } }) }).state,
    "stored"
  );
});

// Usercentrics' UC_UI calls are not confirmed by its documentation: it is
// not probed at all, and nothing is applied through it.
test("Usercentrics is not probed and offers no call", () => {
  const ucUi = { acceptAllConsents() {}, denyAllConsents() {} };
  assert.deepEqual(runInPage(probeConsentPlatforms, { UC_UI: ucUi }), NO_PLATFORM);
  assert.deepEqual(runInPage(probeConsentPlatforms, { __ucCmp: {} }), NO_PLATFORM);
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { UC_UI: ucUi }, ["usercentrics", "reject_all"]), {
    ok: false,
    code: "UNSUPPORTED"
  });
});

test("applying on Didomi refuses through setUserDisagreeToAll, once", () => {
  const calls = [];
  const Didomi = {
    setUserDisagreeToAll() {
      calls.push(["setUserDisagreeToAll", this === Didomi]);
    },
    setUserAgreeToAll() {
      calls.push(["setUserAgreeToAll", this === Didomi]);
    }
  };
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { Didomi }, ["didomi", "reject_all"]), { ok: true });
  assert.deepEqual(calls, [["setUserDisagreeToAll", true]]);
});

test("applying uses each platform's documented call for each kind", () => {
  const oneTrust = realOneTrust();
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { OneTrust: oneTrust }, ["onetrust", "reject_all"]), { ok: true });
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { OneTrust: oneTrust }, ["onetrust", "accept_all"]), { ok: true });
  assert.deepEqual(oneTrust.calls, ["RejectAll", "AllowAll"]);

  const submitted = [];
  const Cookiebot = { submitCustomConsent: (...args) => submitted.push(args) };
  runInPage(applyConsentPlatformChoice, { Cookiebot }, ["cookiebot", "reject_all"]);
  runInPage(applyConsentPlatformChoice, { Cookiebot }, ["cookiebot", "accept_all"]);
  assert.deepEqual(submitted, [
    [false, false, false],
    [true, true, true]
  ]);
});

test("applying never throws: missing, fake and failing calls answer with a code", () => {
  assert.deepEqual(runInPage(applyConsentPlatformChoice, {}, ["onetrust", "reject_all"]), { ok: false, code: "NOT_FOUND" });
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { OneTrust: { RejectAll: 1 } }, ["onetrust", "reject_all"]), {
    ok: false,
    code: "NOT_FOUND"
  });
  const failing = {
    RejectAll() {
      throw new Error("fake");
    }
  };
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { OneTrust: failing }, ["onetrust", "reject_all"]), {
    ok: false,
    code: "FAILED"
  });
  // Only the two platform kinds; necessary-only stays a banner button.
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { OneTrust: realOneTrust() }, ["onetrust", "necessary_only"]), {
    ok: false,
    code: "UNSUPPORTED"
  });
  assert.deepEqual(runInPage(applyConsentPlatformChoice, { OneTrust: realOneTrust() }, ["other", "reject_all"]), {
    ok: false,
    code: "UNSUPPORTED"
  });
});

// The same functions called in place (they read globalThis) answer exactly as
// their serialized copies do, so the module's own lines are what runs here.
test("called in place, the functions give the same answers as in the page", () => {
  const throwing = {};
  Object.defineProperty(throwing, "OneTrust", {
    get() {
      throw new Error("blocked");
    },
    enumerable: true,
    configurable: true
  });
  const pages = [
    {},
    { OneTrust: realOneTrust() },
    { OneTrust: realOneTrust({ closed: true }) },
    { OneTrust: { RejectAll: 1 } },
    { OneTrust: { ...realOneTrust(), IsAlertBoxClosed: () => { throw new Error("fake"); } } },
    throwing,
    { Cookiebot: { submitCustomConsent() {}, hasResponse: true, consent: { preferences: false, statistics: false, marketing: false } } },
    { Cookiebot: { submitCustomConsent() {}, hasResponse: true, consent: { preferences: true, statistics: true, marketing: true } } },
    { Cookiebot: { submitCustomConsent() {}, hasResponse: false, consent: {} } },
    { Didomi: { setUserAgreeToAll() {}, setUserDisagreeToAll() {}, shouldUserStatusBeCollected: () => false, getCurrentUserStatus: () => ({ purposes: { a: { enabled: true } } }) } },
    { Didomi: { setUserAgreeToAll() {}, shouldUserStatusBeCollected: () => true, getCurrentUserStatus: () => ({}) } },
    { Didomi: { setUserDisagreeToAll() {}, shouldUserStatusBeCollected: () => { throw new Error("fake"); } } },
    { __ucCmp: { denyAllConsents() {} } }
  ];
  const calls = [
    ["onetrust", "reject_all"],
    ["onetrust", "accept_all"],
    ["cookiebot", "reject_all"],
    ["didomi", "accept_all"],
    ["didomi", "reject_all"],
    ["usercentrics", "accept_all"],
    ["onetrust", "necessary_only"]
  ];
  for (const page of pages) {
    const descriptors = Object.getOwnPropertyDescriptors(page);
    for (const [key, descriptor] of Object.entries(descriptors)) Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
    try {
      assert.deepEqual(probeConsentPlatforms(), runInPage(probeConsentPlatforms, page), Object.keys(page).join());
      for (const args of calls) {
        assert.deepEqual(applyConsentPlatformChoice(...args), runInPage(applyConsentPlatformChoice, page, args), `${Object.keys(page).join()} ${args}`);
      }
    } finally {
      for (const key of Object.keys(descriptors)) delete globalThis[key];
    }
  }
  assert.deepEqual(probeConsentPlatforms(), NO_PLATFORM);
});
