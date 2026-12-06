import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  MAX_RAW_NETWORK_URL_LENGTH,
  cookieIdentity,
  documentUrlFingerprint,
  fetchPolicyDocument,
  getCookieAttributionTabIds,
  isObservationSessionCurrent,
  isRequestEventInSession,
  mapPolicyChecksWithConcurrency,
  minimizeDynamicIdentifier,
  minimizePathname,
  reconcileCookieRecords,
  sanitizeCookieRecord,
  sanitizeFieldKeys,
  sanitizeNetworkUrl,
  sanitizeRequestDetails,
  sameDocumentUrl,
  validatePolicyFetchUrl,
  validateRuntimeMessage
} from "../src/backgroundSecurity.js";
import { normalizePolicyText } from "../src/policySnapshots.js";
import { classifyVendorHost } from "../src/vendorRules.js";

test("network records discard credentials, query values, fragments, and token-like path segments", () => {
  const normalized = sanitizeNetworkUrl(
    "https://alice:secret@example.com/reset/123e4567-e89b-12d3-a456-426614174000/more/ignored?email=user%40example.com&token=secret#private"
  );

  assert.equal(normalized.host, "example.com");
  assert.equal(normalized.origin, "https://example.com");
  assert.equal(normalized.url, "https://example.com/reset/:redacted/:segment");
  assert.deepEqual(normalized.queryKeys, ["email", "token"]);
  assert.doesNotMatch(JSON.stringify(normalized), /alice|secret|user%40example|private|ignored/);
});

test("route shaping redacts ordinary user identifiers while retaining static endpoint semantics", () => {
  const profile = sanitizeNetworkUrl("https://example.com/users/john-smith/profile");
  const tracker = sanitizeNetworkUrl("https://metrics.example.com/v2/events/847293");

  assert.equal(profile.url, "https://example.com/users/:segment/profile");
  assert.equal(tracker.url, "https://metrics.example.com/v2/events/:id");
  assert.doesNotMatch(JSON.stringify(profile), /john|smith/);
});

// Ruling R40: the background reduces an address that is already reduced
// (a request's address becomes the visit's key, a saved key is read back
// after a restart). A second reduction must give the same key, or the same
// page is taken for another one and its visit is dropped.
const REDUCTION_CASES = Object.freeze([
  { url: "https://shop.example.com/products/12345", reduced: "https://shop.example.com/:segment/:id", secret: /12345/ },
  { url: "https://news.example.com/2026/12/05/story?utm_source=feed#comments", reduced: "https://news.example.com/:id/:id/:id", secret: /2026|story|feed|comments/ },
  {
    url: "https://app.example.com/orders/123e4567-e89b-42d3-a456-426614174000/receipt",
    reduced: "https://app.example.com/:segment/:redacted/:segment",
    secret: /123e4567|426614174000|receipt|orders/
  },
  {
    url: "https://blog.example.com/posts/how-we-rebuilt-our-checkout-flow-for-much-faster-mobile-payments",
    reduced: "https://blog.example.com/:segment/:redacted",
    secret: /rebuilt|mobile|posts/
  },
  { url: "https://mail.example.com/u/jane.doe@example.org/inbox", reduced: "https://mail.example.com/:segment/:redacted/:segment", secret: /jane|doe|example\.org/ },
  { url: "https://mail.example.com/u/jane.doe%40example.org/inbox", reduced: "https://mail.example.com/:segment/:redacted/:segment", secret: /jane|doe|example\.org|%40/ },
  { url: "https://example.com/caf%C3%A9/men%C3%BC/42", reduced: "https://example.com/:segment/:segment/:id", secret: /caf|%C3/i },
  { url: "https://example.com/Privacy%20Policy", reduced: "https://example.com/privacy-policy", secret: /%20/ },
  // Route words folded from spaces and capitals can be as long as a token:
  // they are redacted at once, as a second reduction would redact them.
  { url: "https://example.com/Privacy%20Policy%20Terms%20Cookies%20Consent", reduced: "https://example.com/:redacted", secret: /privacy|consent/i },
  { url: "https://example.com/%3Aid/%3Asegment/%3Aredacted", reduced: "https://example.com/:id/:segment/:redacted", secret: /%3A/i },
  { url: "https://example.com/:id/:redacted/:segment", reduced: "https://example.com/:id/:redacted/:segment", secret: /^$/ },
  { url: "https://example.com/:file.js/:file.html/:ID", reduced: "https://example.com/:file.js/:file.html/:segment", secret: /:ID/ },
  { url: "https://cdn.example.com/static/app.min.js?v=99", reduced: "https://cdn.example.com/static/:file.js", secret: /app\.min|99/ },
  { url: "https://cdn.example.com/assets/Logo.PNG", reduced: "https://cdn.example.com/assets/:file.png", secret: /logo/i },
  { url: "https://metrics.example.com/v2/events/847293", reduced: "https://metrics.example.com/v2/events/:id", secret: /847293/ },
  { url: "https://example.com/en-US/privacy", reduced: "https://example.com/en-us/privacy", secret: /^$/ },
  { url: "https://example.com/reset/eyJhbGciOiJIUzI1NiJ9abcdefgh", reduced: "https://example.com/reset/:redacted", secret: /eyJ/ },
  { url: "https://example.com/session/0123456789abcdef0123456789abcdef", reduced: "https://example.com/:segment/:redacted", secret: /0123456789/ },
  { url: "https://example.com/a/b/c/d/e/f", reduced: "https://example.com/:segment/:segment/:segment", secret: /\/[def](?:\/|$)/ },
  { url: "https://example.com/%20/x/12", reduced: "https://example.com/:segment/:id", secret: /%20/ },
  { url: "https://example.com/%E0%A4%A/1.5", reduced: "https://example.com/:segment/:segment", secret: /%E0/ },
  { url: "https://example.com:8443/api/42/", reduced: "https://example.com:8443/api/:id", secret: /^$/ },
  { url: "https://bücher.example/123", reduced: "https://xn--bcher-kva.example/:id", secret: /123/ },
  { url: "https://example.com/", reduced: "https://example.com/", secret: /^$/ }
]);

test("an address reduced twice gives the same key as one reduced once, and keeps nothing it should not", () => {
  for (const { url, reduced, secret } of REDUCTION_CASES) {
    const once = sanitizeNetworkUrl(url);
    assert.equal(once.url, reduced, url);
    const twice = sanitizeNetworkUrl(once.url);
    assert.equal(twice.url, once.url, `reduce(reduce(${url}))`);
    assert.equal(twice.path, once.path, url);
    assert.equal(twice.origin, once.origin, url);
    assert.equal(sanitizeNetworkUrl(twice.url).url, once.url, url);
    assert.equal(minimizePathname(once.path), once.path, url);
    if (secret.source !== "^$") assert.doesNotMatch(once.url, secret, url);
    const request = sanitizeRequestDetails({ tabId: 1, type: "main_frame", method: "GET", url });
    assert.equal(sanitizeRequestDetails({ ...request, tabId: 1 }).url, request.url, url);
  }
});

test("path reduction is idempotent for every segment shape and every caller's limits", () => {
  // A seeded generator: segments mixing route words, numbers, ids, encoded
  // and unicode text, placeholders and file names, under the limits the
  // background, cookies and reports each use.
  let seed = 0x5eed;
  const random = (limit) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed % limit;
  };
  const pick = (items) => items[random(items.length)];
  const words = ["privacy", "policy", "terms", "cookies", "consent", "analytics", "api", "static", "user", "account", "products", "story", "Shoes", "en", "us", "v2", "ad"];
  const pieces = [
    () => pick(words),
    () => String(random(10 ** (1 + random(9)))),
    () => "123e4567-e89b-42d3-a456-426614174000",
    () => "0123456789abcdef".repeat(1 + random(3)),
    () => `${pick(words)}@example.org`,
    () => encodeURIComponent(`${pick(words)} ${pick(words)}`),
    () => `caf\u00e9-${random(99)}`,
    () => pick([":id", ":redacted", ":segment", ":file.js", ":file.png", "%3Aid"]),
    () => `${pick(words)}.${pick(["js", "png", "html", "map", "JSON", "pdf", "12345678", "jsmith", "a1b2c3d4"])}`,
    () => Array.from({ length: 2 + random(8) }, () => pick(words)).join(pick(["-", "_", ".", "%20", " "])),
    () => "x".repeat(40 + random(20)),
    () => pick(["%E0%A4%A", "%20", "~", "-", "..", "%2e"])
  ];
  const limits = [{}, { maxSegments: 4, maxLength: 180 }, { maxSegments: 6, maxLength: 240 }, { maxSegments: 6, maxLength: 40 }];
  for (let sample = 0; sample < 3_000; sample += 1) {
    const path = `/${Array.from({ length: 1 + random(8) }, () => pick(pieces)()).join("/")}`;
    for (const options of limits) {
      const once = minimizePathname(path, options);
      assert.equal(minimizePathname(once, options), once, `${path} ${JSON.stringify(options)}`);
      assert.ok(once.length <= (options.maxLength || 180), path);
      assert.doesNotMatch(once, /@|123e4567|0123456789abcdef|caf/, path);
    }
    const url = sanitizeNetworkUrl(`https://example.com${path}?q=${sample}`);
    if (url) assert.equal(sanitizeNetworkUrl(url.url).url, url.url, path);
  }
});

test("a route word with a suffix keeps the suffix only when it is a real file extension", () => {
  const reducedOnly = [
    ["/user.12345678", /12345678/],
    ["/profile.jsmith", /jsmith/],
    ["/privacy.jane", /jane/],
    ["/user.a1b2c3d4", /a1b2c3d4/],
    ["/policy.pdf", /pdf/]
  ];
  for (const [path, secret] of reducedOnly) {
    const once = minimizePathname(path);
    assert.doesNotMatch(once, secret, path);
    assert.match(once, /^\/:(?:segment|id|redacted)$/, path);
    assert.equal(minimizePathname(once), once, `reduce(reduce(${path}))`);
  }
  for (const path of ["/privacy.html", "/privacy.htm", "/terms.txt", "/user.json"]) {
    assert.equal(minimizePathname(path), path);
    assert.equal(minimizePathname(minimizePathname(path)), path);
  }
  for (const [path, kept] of [["/app.js", "/:file.js"], ["/logo.png", "/:file.png"], ["/static/app.min.js", "/static/:file.js"]]) {
    assert.equal(minimizePathname(path), kept, path);
    assert.equal(minimizePathname(kept), kept, kept);
  }
});

test("a reduced path segment keeps its placeholder: ids, redactions and segments are not rewritten again", () => {
  assert.equal(minimizePathname("/:id/:redacted/:segment"), "/:id/:redacted/:segment");
  assert.equal(minimizePathname("/products/:id"), "/:segment/:id");
  assert.equal(minimizePathname("/static/:file.js"), "/static/:file.js");
  // A long route of known words is cut at a whole segment, so a cut segment
  // is never reduced a second time into something else.
  const longRoute = Array.from({ length: 6 }, () => "privacy.policy.terms.cookies.consent.analytics").join("/");
  const report = minimizePathname(`/${longRoute}`, { maxSegments: 6, maxLength: 240 });
  assert.ok(report.length <= 240);
  assert.match(report, /^(?:\/privacy\.policy\.terms\.cookies\.consent\.analytics)+$/);
  assert.equal(minimizePathname(report, { maxSegments: 6, maxLength: 240 }), report);
});

test("document identity separates query navigations without retaining the URL", () => {
  const first = "https://example.com/app?account=first#one";
  const second = "https://example.com/app?account=second#two";

  assert.match(documentUrlFingerprint(first), /^[a-f0-9]{32}$/);
  assert.notEqual(documentUrlFingerprint(first), documentUrlFingerprint(second));
  assert.notEqual(
    documentUrlFingerprint(first),
    documentUrlFingerprint("https://example.com/app?account=first#different")
  );
  assert.equal(sameDocumentUrl(first, "https://example.com/app?account=first#other"), true);
  assert.equal(sameDocumentUrl(first, second), false);
  assert.doesNotMatch(documentUrlFingerprint(first), /account|first/);
});

test("oversized network URLs fail closed before parsing or fingerprinting", () => {
  const oversizedUrl = `https://example.com/collect?payload=${"a".repeat(MAX_RAW_NETWORK_URL_LENGTH)}`;

  assert.equal(sanitizeNetworkUrl(oversizedUrl), null);
  assert.equal(documentUrlFingerprint(oversizedUrl), "");
  assert.equal(sameDocumentUrl(oversizedUrl, oversizedUrl), false);
  assert.equal(
    sanitizeRequestDetails({
      tabId: 1,
      type: "xmlhttprequest",
      method: "GET",
      url: oversizedUrl
    }),
    null
  );
});

test("route shaping preserves the reCAPTCHA endpoint needed by built-in vendor classification", () => {
  const normalized = sanitizeNetworkUrl("https://www.google.com/recaptcha/api2/anchor?k=private");
  const classification = classifyVendorHost(normalized.url);

  assert.equal(normalized.path, "/recaptcha/:segment/:segment");
  assert.equal(classification.vendor, "reCAPTCHA");
});

test("field-key minimization skips overlong keys instead of retaining misleading prefixes", () => {
  assert.deepEqual(
    sanitizeFieldKeys(["a".repeat(49), "email", "profile_name"], { maxLength: 48 }),
    ["email", "profile_name"]
  );
});

test("dynamic cookie names and request field keys retain semantics without retaining identifiers", () => {
  const uuid = "123e4567-e89b-42d3-a456-426614174000";
  const token = "AbCdEfGhIjKlMnOpQrStUvWxYz123456";
  const base64UrlToken = "AbCdEf12_GhIjKl34_MnOpQr56_StUvWx78";
  const letterOnlyBase64 = "AbCdEfGhIjKlMnOpQrStUvWxYzABCDEF";
  const cookie = sanitizeCookieRecord({
    name: `customer_1234567890_${uuid}_${token}`,
    domain: "example.test",
    path: "/"
  });
  const keys = sanitizeFieldKeys([
    "email",
    "customer_1234567890",
    `profile_${uuid}`,
    `event_${token}`,
    `visitor_${base64UrlToken}`,
    `session_${letterOnlyBase64}`,
    "request_deadbeefcafebabe"
  ]);

  assert.equal(minimizeDynamicIdentifier("analytics_cookie"), "analytics_cookie");
  assert.equal(cookie.name, "customer___number_____uuid_____token__");
  assert.deepEqual(keys, [
    "email",
    "customer___number__",
    "profile___uuid__",
    "event___token__",
    "visitor___token__",
    "session___token__",
    "request___hex__"
  ]);
  assert.doesNotMatch(
    JSON.stringify({ cookie, keys }),
    /1234567890|123e4567|AbCdEfGh|AbCdEf12|deadbeef/
  );

  const anotherCustomer = sanitizeCookieRecord({
    name: "customer_9999999999",
    domain: "example.test",
    path: "/"
  });
  const firstCustomer = sanitizeCookieRecord({
    name: "customer_1234567890",
    domain: "example.test",
    path: "/"
  });
  assert.notEqual(cookieIdentity(firstCustomer), cookieIdentity(anotherCustomer));
  let collisionRecords = reconcileCookieRecords(
    [],
    { cookie: firstCustomer, removed: false, cause: "explicit" }
  );
  collisionRecords = reconcileCookieRecords(
    collisionRecords,
    { cookie: anotherCustomer, removed: false, cause: "explicit" }
  );
  assert.equal(collisionRecords.length, 2);
  assert.deepEqual(collisionRecords.map((record) => record.name), [
    "customer___number__",
    "customer___number__"
  ]);
  assert.doesNotMatch(JSON.stringify(collisionRecords), /1234567890|9999999999/);
});

test("known tracking-cookie families retain only a static semantic placeholder", () => {
  const rawNames = [
    "_ga_ABC123",
    "_gac_UA-123456-7",
    "_gcl_aw_987654321",
    "ajs_anonymous_id_customer42",
    "amplitude_id_123e4567-e89b-42d3-a456-426614174000",
    "mixpanel_distinct_AbCdEf123456",
    "mp_0123456789abcdef0123456789abcdef_mixpanel",
    "__utma"
  ];
  const minimized = rawNames.map((name) => minimizeDynamicIdentifier(name));

  assert.deepEqual(minimized, [
    "_ga___identifier__",
    "_gac___identifier__",
    "_gcl___identifier__",
    "ajs___identifier__",
    "amplitude___identifier__",
    "mixpanel___identifier__",
    "mp___identifier___mixpanel",
    "__utma"
  ]);
  assert.doesNotMatch(
    JSON.stringify(minimized),
    /ABC123|UA-123456|987654321|customer42|123e4567|AbCdEf|0123456789abcdef/
  );
});

test("short account-scoped identifiers are minimized while semantic keys remain useful", () => {
  assert.equal(minimizeDynamicIdentifier("user_alice"), "user___identifier__");
  assert.equal(minimizeDynamicIdentifier("uid_alice"), "uid___identifier__");
  assert.equal(minimizeDynamicIdentifier("user.alice"), "user.__identifier__");
  assert.equal(minimizeDynamicIdentifier("customer_12345"), "customer___identifier__");
  assert.equal(minimizeDynamicIdentifier("profile_jane_doe"), "profile___identifier__");
  assert.equal(minimizeDynamicIdentifier("__Host-user_alice"), "__Host-user___identifier__");
  assert.equal(minimizeDynamicIdentifier("alice"), "__identifier__");
  assert.equal(minimizeDynamicIdentifier("user_email"), "user_email");
  assert.equal(minimizeDynamicIdentifier("session_token"), "session_token");

  const request = sanitizeRequestDetails({
    tabId: 3,
    url: "https://example.com/collect?user_alice=1&user_email=hidden",
    method: "POST",
    type: "xmlhttprequest",
    requestBody: { formData: { profile_jane_doe: ["hidden"] } }
  });
  assert.deepEqual(request.queryKeys, ["user___identifier__", "user_email"]);
  assert.deepEqual(request.bodyKeys, []);
});

test("request sanitization never inspects the request-body view", () => {
  const details = {
    tabId: 7,
    url: "https://api.example.test/collect?campaign=spring&email=a%40b.test",
    method: "post",
    type: "xmlhttprequest",
    timeStamp: 123
  };
  Object.defineProperty(details, "requestBody", {
    get() {
      throw new Error("request-body data must not cross the sanitizer boundary");
    }
  });
  let request;
  assert.doesNotThrow(() => {
    request = sanitizeRequestDetails(details);
  });

  assert.deepEqual(request.queryKeys, ["campaign", "email"]);
  assert.deepEqual(request.bodyKeys, []);
  assert.equal(request.url, "https://api.example.test/collect");
  assert.doesNotMatch(JSON.stringify(request), /spring/);
});

test("the all-site webRequest listener does not request request-body data", async () => {
  const backgroundSource = await readFile(new URL("../src/background.js", import.meta.url), "utf8");
  assert.match(backgroundSource, /chrome\.webRequest\.onBeforeRequest\.addListener/);
  assert.doesNotMatch(backgroundSource, /["']requestBody["']/);
});

test("cookie reconciliation deduplicates identities and physically removes deleted cookies", () => {
  const cookie = {
    name: "_ga",
    domain: ".example.com",
    path: "/",
    storeId: "0",
    secure: true,
    sameSite: "lax"
  };
  const partitioned = {
    ...cookie,
    partitionKey: { topLevelSite: "https://shop.example.com" }
  };

  let records = reconcileCookieRecords([], { cookie, removed: false, cause: "explicit" }, { now: 10 });
  records = reconcileCookieRecords(records, { cookie: { ...cookie, httpOnly: true }, removed: false }, { now: 20 });
  records = reconcileCookieRecords(records, { cookie: partitioned, removed: false }, { now: 30 });

  assert.equal(records.length, 2);
  assert.notEqual(cookieIdentity(cookie), cookieIdentity(partitioned));
  assert.equal(records.find((record) => !record.partitionKey).httpOnly, true);

  records = reconcileCookieRecords(records, { cookie, removed: true, cause: "expired" }, { now: 40 });
  assert.equal(records.length, 1);
  assert.equal(records[0].partitionKey.topLevelSite, "https://shop.example.com");
  assert.equal(records.some((record) => record.removed), false);
  assert.equal("value" in records[0], false);
});

test("partitioned cookie updates and deletion retain bounded first-observation evidence", () => {
  const cookie = {
    name: "_ga",
    domain: ".analytics.test",
    hostOnly: false,
    path: "/",
    storeId: "0",
    partitionKey: { topLevelSite: "https://shop.example.com" }
  };

  let records = reconcileCookieRecords(
    [],
    { cookie, removed: false, cause: "explicit" },
    { firstObservedAt: 1_000, lastObservedAt: 1_000 }
  );
  records = reconcileCookieRecords(
    records,
    { cookie: { ...cookie, secure: true }, removed: false, cause: "overwrite" },
    { firstObservedAt: 5_000, lastObservedAt: 5_000 }
  );
  records = reconcileCookieRecords(
    records,
    { cookie, removed: true, cause: "explicit" },
    { deletedAt: 6_000 }
  );

  assert.equal(records.length, 1);
  assert.equal(records[0].removed, true);
  assert.equal(records[0].timingConfidence, "observed");
  assert.equal(records[0].firstSetObservedAt, 1_000);
  assert.equal(records[0].lastSetObservedAt, 5_000);
  assert.equal(records[0].firstObservedAt, 1_000);
  assert.equal(records[0].lastObservedAt, 5_000);
  assert.equal(records[0].deletedAt, 6_000);
  assert.equal(records[0].timeStamp, 1_000);

  records = reconcileCookieRecords(
    records,
    { cookie, removed: false, cause: "inventory" }
  );
  assert.equal(records[0].removed, false);
  assert.equal(records[0].firstObservedAt, 1_000);
  assert.equal(records[0].lastObservedAt, 5_000);
  assert.equal(records[0].deletedAt, 6_000);
});

test("coalesced cookie transitions keep set/update evidence separate from deletion", () => {
  const cookie = {
    name: "_ga",
    domain: ".analytics.test",
    path: "/",
    partitionKey: { topLevelSite: "https://shop.example.com" }
  };

  const deleteOnly = reconcileCookieRecords(
    [],
    { cookie, removed: true, cause: "explicit" },
    { deletedAt: 1_000 }
  );
  assert.deepEqual(deleteOnly, []);

  const deleteThenSet = reconcileCookieRecords(
    [],
    { cookie, removed: false, cause: "explicit" },
    { firstSetObservedAt: 2_000, lastSetObservedAt: 2_000, deletedAt: 1_000 }
  );
  assert.equal(deleteThenSet[0].removed, false);
  assert.equal(deleteThenSet[0].firstSetObservedAt, 2_000);
  assert.equal(deleteThenSet[0].lastSetObservedAt, 2_000);
  assert.equal(deleteThenSet[0].deletedAt, 1_000);

  const setThenDelete = reconcileCookieRecords(
    [],
    { cookie, removed: true, cause: "explicit" },
    { firstSetObservedAt: 3_000, lastSetObservedAt: 3_000, deletedAt: 4_000 }
  );
  assert.equal(setThenDelete[0].removed, true);
  assert.equal(setThenDelete[0].firstSetObservedAt, 3_000);
  assert.equal(setThenDelete[0].lastSetObservedAt, 3_000);
  assert.equal(setThenDelete[0].deletedAt, 4_000);

  const setThenUpdate = reconcileCookieRecords(
    [],
    { cookie, removed: false, cause: "overwrite" },
    { firstSetObservedAt: 5_000, lastSetObservedAt: 6_000 }
  );
  assert.equal(setThenUpdate[0].removed, false);
  assert.equal(setThenUpdate[0].firstSetObservedAt, 5_000);
  assert.equal(setThenUpdate[0].lastSetObservedAt, 6_000);
  assert.equal("deletedAt" in setThenUpdate[0], false);
});

test("legacy delete-only tombstones cannot migrate deletion time into set evidence", () => {
  const deletedAt = 5_000;
  const legacy = {
    name: "_ga",
    domain: ".analytics.test",
    path: "/",
    identityStable: true,
    removed: true,
    timingConfidence: "observed",
    firstObservedAt: deletedAt,
    lastObservedAt: deletedAt,
    timeStamp: deletedAt,
    deletedAt,
    partitionKey: { topLevelSite: "https://shop.example.com" }
  };

  const migrated = sanitizeCookieRecord(legacy, legacy);
  assert.equal(migrated.removed, true);
  assert.equal(migrated.timingConfidence, "unknown");
  assert.equal("firstSetObservedAt" in migrated, false);
  assert.equal("lastSetObservedAt" in migrated, false);
  assert.equal("firstObservedAt" in migrated, false);
  assert.equal("lastObservedAt" in migrated, false);
  assert.equal("timeStamp" in migrated, false);
  assert.equal(migrated.deletedAt, deletedAt);

  const reconciled = reconcileCookieRecords(
    [legacy],
    {
      cookie: { name: "session", domain: ".shop.example.com", path: "/" },
      removed: false,
      cause: "inventory"
    }
  );
  assert.deepEqual(reconciled.map((cookie) => cookie.name), ["session"]);
});

test("bounded cookie evidence never displaces current inventory", () => {
  const partitionKey = { topLevelSite: "https://shop.example.com" };
  let records = reconcileCookieRecords(
    [],
    {
      cookie: { name: "_ga_first", domain: ".analytics.test", path: "/", partitionKey },
      removed: false,
      cause: "explicit"
    },
    { firstSetObservedAt: 1_000, lastSetObservedAt: 1_000, maxRecords: 2 }
  );
  records = reconcileCookieRecords(
    records,
    {
      cookie: { name: "_ga_first", domain: ".analytics.test", path: "/", partitionKey },
      removed: true,
      cause: "explicit"
    },
    { deletedAt: 1_500, maxRecords: 2 }
  );
  records = reconcileCookieRecords(
    records,
    {
      cookie: { name: "_ga_second", domain: ".analytics.test", path: "/", partitionKey },
      removed: false,
      cause: "explicit"
    },
    { firstSetObservedAt: 2_000, lastSetObservedAt: 2_000, maxRecords: 2 }
  );
  records = reconcileCookieRecords(
    records,
    {
      cookie: { name: "_ga_second", domain: ".analytics.test", path: "/", partitionKey },
      removed: true,
      cause: "explicit"
    },
    { deletedAt: 2_500, maxRecords: 2 }
  );
  records = reconcileCookieRecords(
    records,
    {
      cookie: { name: "session", domain: ".shop.example.com", path: "/" },
      removed: false,
      cause: "inventory"
    },
    { maxRecords: 2 }
  );

  assert.equal(records.length, 2);
  assert.equal(records.some((cookie) => cookie.name === "session" && !cookie.removed), true);
  assert.equal(records.filter((cookie) => cookie.removed).length, 1);
});

test("cookie records mark whether identity can be reconstructed without persisted fingerprints", () => {
  const stable = sanitizeCookieRecord({
    name: "_ga",
    domain: ".example.com",
    path: "/",
    storeId: "0"
  });
  const minimized = sanitizeCookieRecord({
    name: "customer_1234567890",
    domain: ".example.com",
    path: "/users/987654",
    storeId: "0"
  });

  assert.equal(stable.identityStable, true);
  assert.equal(minimized.identityStable, false);
  assert.doesNotMatch(JSON.stringify(minimized), /1234567890|987654/);
});

test("cookie identity redacts raw paths and includes complete partition semantics", () => {
  const first = sanitizeCookieRecord({
    name: "session",
    domain: ".example.com",
    path: "/users/alice/private",
    partitionKey: { topLevelSite: "https://shop.example", hasCrossSiteAncestor: false }
  });
  const second = sanitizeCookieRecord({
    name: "session",
    domain: ".example.com",
    path: "/users/bob/private",
    partitionKey: { topLevelSite: "https://shop.example", hasCrossSiteAncestor: true }
  });

  assert.equal(first.path, "/users/:segment/:segment");
  assert.equal(second.path, "/users/:segment/:segment");
  assert.notEqual(cookieIdentity(first), cookieIdentity(second));
  assert.doesNotMatch(JSON.stringify([first, second]), /alice|bob/);
});

test("cookie sanitization preserves host-only scope and attribution requires an exact host", () => {
  const hostOnlyCookie = sanitizeCookieRecord({
    name: "session",
    domain: "example.com",
    hostOnly: true,
    path: "/"
  });
  const tabs = [
    { id: 1, url: "https://example.com/account" },
    { id: 2, url: "https://www.example.com/account" }
  ];

  assert.equal(hostOnlyCookie.hostOnly, true);
  assert.deepEqual(
    getCookieAttributionTabIds({ cookie: hostOnlyCookie, removed: false }, tabs),
    [1]
  );
  assert.deepEqual(
    getCookieAttributionTabIds(
      { cookie: { ...hostOnlyCookie, hostOnly: false }, removed: true },
      tabs
    ),
    [1, 2]
  );
});

test("unpartitioned cookies never retain causal timing while partition-attributed changes can", () => {
  const cookie = { name: "_ga", domain: ".example.com", path: "/", storeId: "0" };
  const inventoryCookie = sanitizeCookieRecord(cookie, {
    cause: "inventory",
    timingConfidence: "unknown"
  });
  let inventory = reconcileCookieRecords([], {
    cookie: inventoryCookie,
    removed: false,
    cause: "inventory"
  });

  assert.equal(inventory[0].timingConfidence, "unknown");
  assert.equal("timeStamp" in inventory[0], false);

  let observed = reconcileCookieRecords([], { cookie, removed: false, cause: "explicit" }, { now: 1234 });
  assert.equal(observed[0].timingConfidence, "unknown");
  assert.equal("timeStamp" in observed[0], false);

  observed = reconcileCookieRecords(observed, {
    cookie: inventoryCookie,
    removed: false,
    cause: "inventory"
  });
  assert.equal(observed[0].timingConfidence, "unknown");
  assert.equal("timeStamp" in observed[0], false);

  const partitioned = {
    ...cookie,
    partitionKey: { topLevelSite: "https://shop.example.com" }
  };
  const safelyObserved = reconcileCookieRecords(
    [],
    { cookie: partitioned, removed: false, cause: "explicit" },
    { now: 5678 }
  );
  assert.equal(safelyObserved[0].timingConfidence, "observed");
  assert.equal(safelyObserved[0].timeStamp, 5678);
});

test("cookie attribution honors partition top-level sites and does not guess third-party tabs", () => {
  const tabs = [
    { id: 1, url: "https://www.shop.example.com/cart" },
    { id: 2, url: "http://shop.example.com/cart" },
    { id: 3, url: "https://tracker.test/dashboard" },
    { id: 4, url: "https://unrelated.test/" }
  ];

  const partitionedIds = getCookieAttributionTabIds(
    {
      cookie: {
        name: "id",
        domain: ".tracker.test",
        partitionKey: { topLevelSite: "https://shop.example.com" }
      }
    },
    tabs
  );
  assert.deepEqual(partitionedIds, [1]);

  const unpartitionedIds = getCookieAttributionTabIds(
    { cookie: { name: "id", domain: ".tracker.test" } },
    tabs
  );
  assert.deepEqual(unpartitionedIds, [3]);
});

test("non-removed cookie changes are skipped when multiple top-level tabs are plausible", () => {
  const tabs = [
    { id: 1, url: "https://shop.example.com/cart" },
    { id: 2, url: "https://www.shop.example.com/checkout" },
    { id: 3, url: "https://tracker.test/one" },
    { id: 4, url: "https://tracker.test/two" }
  ];
  const partitioned = {
    cookie: {
      name: "id",
      domain: ".tracker.test",
      partitionKey: { topLevelSite: "https://shop.example.com" }
    },
    removed: false
  };
  const firstParty = {
    cookie: { name: "id", domain: ".tracker.test" },
    removed: false
  };

  assert.deepEqual(getCookieAttributionTabIds(partitioned, tabs), []);
  assert.deepEqual(getCookieAttributionTabIds(firstParty, tabs), []);
  assert.deepEqual(getCookieAttributionTabIds({ ...partitioned, removed: true }, tabs), [1, 2]);
  assert.deepEqual(getCookieAttributionTabIds({ ...firstParty, removed: true }, tabs), [3, 4]);
});

test("observation generation and strict event timestamps reject stale async results", () => {
  const session = {
    generation: 3,
    origin: "https://example.com",
    navigationKey: "https://example.com/privacy",
    documentId: "new-document",
    startedAt: 1000
  };

  assert.equal(
    isRequestEventInSession(
      { type: "xmlhttprequest", frameId: 0, documentId: "new-document", timeStamp: 999 },
      session
    ),
    false
  );
  assert.equal(
    isRequestEventInSession(
      { type: "xmlhttprequest", frameId: 0, documentId: "new-document", timeStamp: 1000 },
      session
    ),
    true
  );
  assert.equal(
    isRequestEventInSession(
      { type: "xmlhttprequest", frameId: 0, documentId: "old-document", timeStamp: 1001 },
      session
    ),
    false
  );
  assert.equal(isObservationSessionCurrent(session, { ...session }), true);
  assert.equal(isObservationSessionCurrent(session, { ...session, generation: 4 }), false);
});

test("request sequence remains authoritative while document IDs reject prior-page events", () => {
  const session = {
    documentId: "current-document",
    startedAt: 5_000,
    startedSequence: 40
  };

  assert.equal(
    isRequestEventInSession(
      {
        type: "xmlhttprequest",
        frameId: 0,
        documentId: "current-document",
        sequence: 39,
        timeStamp: 6_000
      },
      session
    ),
    false
  );
  assert.equal(
    isRequestEventInSession(
      {
        type: "xmlhttprequest",
        frameId: 0,
        documentId: "current-document",
        sequence: 40,
        timeStamp: 1
      },
      session
    ),
    true
  );
  assert.equal(
    isRequestEventInSession(
      {
        type: "xmlhttprequest",
        frameId: 0,
        documentId: "prior-document",
        sequence: 41,
        timeStamp: 6_000
      },
      session
    ),
    false
  );
});

test("the settings page, an extension page in a tab, may send only the messages that act on no tab", () => {
  const runtimeId = "extension-id";
  // Chrome reports a tab for an extension page opened in a tab, as it does
  // for a content script; the sender's address tells them apart.
  const settingsSender = {
    id: runtimeId,
    frameId: 0,
    tab: { id: 12 },
    url: `chrome-extension://${runtimeId}/src/options.html`
  };
  const tablessMessages = [
    { type: "CHECK_SAVED_POLICIES_NOW" },
    { type: "GET_COMPANION_OVERLAY_PREFERENCE" },
    { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true }
  ];
  // Only the extension's own pages, in the tab's top frame (ruling R33).
  for (const path of ["/src/options.html", "/src/welcome.html", "/src/popup.html"]) {
    for (const message of tablessMessages) {
      const sender = { ...settingsSender, url: `chrome-extension://${runtimeId}${path}` };
      assert.equal(validateRuntimeMessage(message, sender, runtimeId).ok, true, `${path} ${message.type}`);
    }
  }
  // Messages about a tab stay with the popup.
  assert.equal(validateRuntimeMessage({ type: "GET_NETWORK_ACTIVITY", tabId: 9 }, settingsSender, runtimeId).ok, false);
  assert.equal(
    validateRuntimeMessage({ type: "FETCH_SITE_DOCUMENT", tabId: 9, documentId: "d", url: "https://example.com/privacy" }, settingsSender, runtimeId).ok,
    false
  );
  // A web page's content script, another extension's page, or a page with
  // credentials in its address is not the settings page.
  // Nor is any other file of this extension in a tab, an extension page in
  // a subframe, or a sender without a frame id.
  for (const sender of [
    { ...settingsSender, url: "https://example.com/options.html" },
    { ...settingsSender, url: "chrome-extension://another-extension/src/options.html" },
    { ...settingsSender, url: `chrome-extension://user:pass@${runtimeId}/src/options.html` },
    { ...settingsSender, id: "another-extension" },
    { ...settingsSender, url: `chrome-extension://${runtimeId}/icons/icon.png` },
    { ...settingsSender, url: `chrome-extension://${runtimeId}/src/options.html/extra` },
    { ...settingsSender, url: `chrome-extension://${runtimeId}/src/report.js` },
    { ...settingsSender, frameId: 2 },
    { ...settingsSender, frameId: undefined }
  ]) {
    for (const message of tablessMessages) {
      assert.equal(validateRuntimeMessage(message, sender, runtimeId).ok, false, `${sender.url} frame ${sender.frameId} ${message.type}`);
    }
  }
  // The popup has no tab and is unaffected.
  assert.equal(
    validateRuntimeMessage({ type: "CHECK_SAVED_POLICIES_NOW" }, { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` }, runtimeId).ok,
    true
  );
});

test("runtime message validation separates content and extension-page authority", () => {
  const runtimeId = "extension-id";
  const contentSender = {
    id: runtimeId,
    frameId: 0,
    tab: { id: 9 },
    url: "https://example.com/privacy"
  };

  assert.deepEqual(
    validateRuntimeMessage(
      {
        type: "PAGE_RISK_SCAN",
        tabId: 999,
        policyLike: false,
        policyConfidence: 0.2,
        textLength: 400
      },
      contentSender,
      runtimeId
    ),
    { ok: true, type: "PAGE_RISK_SCAN", source: "content", tabId: 9 }
  );
  assert.equal(
    validateRuntimeMessage({ type: "CHECK_SAVED_POLICIES_NOW" }, contentSender, runtimeId).ok,
    false
  );
  assert.equal(
    validateRuntimeMessage(
      { type: "GET_NETWORK_ACTIVITY", tabId: 9 },
      { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` },
      runtimeId
    ).ok,
    true
  );
  const extensionSender = {
    id: runtimeId,
    url: `chrome-extension://${runtimeId}/src/popup.html`
  };
  const observationPageContext = {
    tabId: 9,
    documentId: "current-document",
    documentFingerprint: documentUrlFingerprint("https://example.com/privacy")
  };
  for (const type of ["SAVE_OBSERVATION_SNAPSHOT", "CLEAR_NETWORK_ACTIVITY"]) {
    assert.equal(
      validateRuntimeMessage(
        { type, ...observationPageContext },
        extensionSender,
        runtimeId
      ).ok,
      true
    );
  }
  for (const invalidContext of [
    {},
    { documentId: "", documentFingerprint: observationPageContext.documentFingerprint },
    { documentId: "x".repeat(129), documentFingerprint: observationPageContext.documentFingerprint },
    { documentId: "current-document", documentFingerprint: "not-a-fingerprint" },
    { documentId: "current-document", documentFingerprint: "A".repeat(32) }
  ]) {
    assert.equal(
      validateRuntimeMessage(
        { type: "CLEAR_NETWORK_ACTIVITY", tabId: 9, ...invalidContext },
        extensionSender,
        runtimeId
      ).ok,
      false
    );
  }
  assert.deepEqual(
    validateRuntimeMessage(
      {
        type: "SAVE_MONITORED_POLICY_SNAPSHOT",
        tabId: 9,
        documentId: "current-document",
        policyUrl: "https://example.com/privacy?lang=ko",
        title: "Privacy policy"
      },
      extensionSender,
      runtimeId
    ),
    {
      ok: true,
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      source: "extension-page",
      tabId: 9
    }
  );
  for (const invalidMessage of [
    {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "current-document",
      policyUrl: "http://example.com/privacy"
    },
    {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "",
      policyUrl: "https://example.com/privacy"
    },
    {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "current-document",
      policyUrl: "https://example.com/privacy#section"
    },
    {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "current-document",
      policyUrl: "https://example.com/privacy"
    },
    {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "current-document",
      policyUrl: "https://example.com/privacy",
      title: "x".repeat(513)
    },
    {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "current-document",
      policyUrl: "https://example.com/privacy",
      title: "Privacy policy",
      text: "popup DOM text must not be accepted as the monitored baseline"
    }
  ]) {
    assert.equal(validateRuntimeMessage(invalidMessage, extensionSender, runtimeId).ok, false);
  }
  assert.equal(
    validateRuntimeMessage(
      { type: "GET_NETWORK_ACTIVITY", tabId: 9 },
      { id: "different-extension" },
      runtimeId
    ).ok,
    false
  );
  assert.equal(
    validateRuntimeMessage(
      {
        type: "SET_RISK_INDICATOR",
        tabId: 9,
        indicator: {
          level: "medium",
          score: 40,
          source: "popup-page",
          url: "https://example.com/privacy",
          documentFingerprint: documentUrlFingerprint("https://example.com/privacy"),
          documentId: "current-document"
        }
      },
      { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` },
      runtimeId
    ).ok,
    true
  );
  assert.equal(
    validateRuntimeMessage(
      { type: "SET_RISK_INDICATOR", tabId: 9, indicator: { level: "high" } },
      { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` },
      runtimeId
    ).ok,
    false
  );
});

test("companion overlay messages derive document authority from the top-level content sender", () => {
  const runtimeId = "extension-id";
  const validSender = {
    id: runtimeId,
    tab: { id: 9, url: "https://example.com/privacy?account=one" },
    frameId: 0,
    documentId: "current-document",
    documentLifecycle: "active",
    url: "https://example.com/privacy?account=one"
  };
  assert.deepEqual(
    validateRuntimeMessage({ type: "GET_COMPANION_OVERLAY_STATE" }, validSender, runtimeId),
    {
    ok: true,
      type: "GET_COMPANION_OVERLAY_STATE",
      source: "content",
      tabId: 9
    }
  );

  for (const [message, sender] of [
    [{ type: "GET_COMPANION_OVERLAY_STATE", tabId: 9 }, validSender],
    [{ type: "GET_COMPANION_OVERLAY_STATE", url: validSender.url }, validSender],
    [{ type: "GET_COMPANION_OVERLAY_STATE" }, { ...validSender, frameId: 1 }],
    [{ type: "GET_COMPANION_OVERLAY_STATE" }, { ...validSender, documentId: "" }],
    [{ type: "GET_COMPANION_OVERLAY_STATE" }, { ...validSender, documentLifecycle: "cached" }],
    [
      { type: "GET_COMPANION_OVERLAY_STATE" },
      { ...validSender, tab: { ...validSender.tab, url: "https://other.example/privacy" } }
    ],
    [{ type: "GET_COMPANION_OVERLAY_STATE" }, { ...validSender, id: "other-extension" }]
  ]) {
    assert.equal(validateRuntimeMessage(message, sender, runtimeId).ok, false);
  }

  const popupSender = { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` };
  assert.equal(
    validateRuntimeMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" }, popupSender, runtimeId).ok,
    true
  );
  assert.equal(
    validateRuntimeMessage(
      { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true },
      popupSender,
      runtimeId
    ).ok,
    true
  );
  for (const message of [
    { type: "GET_COMPANION_OVERLAY_PREFERENCE", extra: true },
    { type: "SET_COMPANION_OVERLAY_PREFERENCE" },
    { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: "yes" },
    { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true, tabId: 9 }
  ]) {
    assert.equal(validateRuntimeMessage(message, popupSender, runtimeId).ok, false);
  }
});

// The page badge asks the worker for its mascot picture instead of reading a
// web-accessible file: only this extension's content script in a web page's
// top frame may ask, and only for one of the five pictures by name.
test("mascot pictures are given only to this extension's content scripts, by one of five names", () => {
  const runtimeId = "extension-id";
  const contentSender = {
    id: runtimeId,
    tab: { id: 9, url: "https://example.com/privacy" },
    frameId: 0,
    documentId: "current-document",
    documentLifecycle: "active",
    url: "https://example.com/privacy"
  };
  for (const state of ["analyzing", "low", "medium", "high", "unknown"]) {
    assert.deepEqual(validateRuntimeMessage({ type: "GET_MASCOT_IMAGE", state }, contentSender, runtimeId), {
      ok: true,
      type: "GET_MASCOT_IMAGE",
      source: "content",
      tabId: 9
    }, state);
  }
  assert.equal(
    validateRuntimeMessage({ type: "GET_MASCOT_IMAGE", state: "low" }, { ...contentSender, url: "http://127.0.0.1:8080/", tab: { id: 3 } }, runtimeId).ok,
    true
  );
  for (const state of ["critical", "LOW", "../popup/low", "low.webp", "", null, 1, undefined, ["low"], { toString: () => "low" }]) {
    assert.equal(validateRuntimeMessage({ type: "GET_MASCOT_IMAGE", state }, contentSender, runtimeId).ok, false, String(state));
  }
  for (const message of [
    { type: "GET_MASCOT_IMAGE" },
    { type: "GET_MASCOT_IMAGE", state: "low", tabId: 9 },
    { type: "GET_MASCOT_IMAGE", state: "low", path: "src/brand/page/low.webp" }
  ]) {
    assert.equal(validateRuntimeMessage(message, contentSender, runtimeId).ok, false, JSON.stringify(message));
  }
  for (const sender of [
    // The popup, the settings page in a tab, another extension, a subframe,
    // a page that is not a web page, or no sender address.
    { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` },
    { id: runtimeId, frameId: 0, tab: { id: 12 }, url: `chrome-extension://${runtimeId}/src/options.html` },
    { ...contentSender, id: "another-extension" },
    { ...contentSender, frameId: 2 },
    { ...contentSender, url: "file:///Users/me/page.html" },
    { ...contentSender, url: "chrome://settings/" },
    { ...contentSender, url: undefined },
    { ...contentSender, url: "not a url" }
  ]) {
    assert.equal(validateRuntimeMessage({ type: "GET_MASCOT_IMAGE", state: "low" }, sender, runtimeId).ok, false, JSON.stringify(sender));
  }
});

test("policy fetching omits credentials, rejects redirects, and enforces content limits", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response("<main>Privacy policy</main>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" }
    });
  };

  const result = await fetchPolicyDocument("https://example.com/policy#section", {
    fetchImpl,
    maxBytes: 1000,
    timeoutMs: 1000
  });

  assert.equal(result.text, "<main>Privacy policy</main>");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].url, "https://example.com/policy");

  await assert.rejects(
    () =>
      fetchPolicyDocument("https://example.com/policy", {
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://www.example.com/privacy" }
          })
      }),
    /redirects are not allowed/
  );

  await assert.rejects(
    () =>
      fetchPolicyDocument("https://example.com/policy", {
        maxBytes: 4,
        fetchImpl: async () =>
          new Response("too large", { headers: { "content-type": "text/plain" } })
      }),
    /size limit/
  );
});

test("site-document fetch requests come only from extension pages with an exact shape", () => {
  const runtimeId = "extension-id";
  const popupSender = { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` };
  const request = {
    type: "FETCH_SITE_DOCUMENT",
    tabId: 9,
    documentId: "current-document",
    url: "https://www.example.com/privacy"
  };
  assert.deepEqual(validateRuntimeMessage(request, popupSender, runtimeId), {
    ok: true,
    type: "FETCH_SITE_DOCUMENT",
    source: "extension-page",
    tabId: 9
  });
  // An http or otherwise unfetchable address is a well-formed request; the
  // background answers it with INVALID_URL.
  assert.equal(
    validateRuntimeMessage({ ...request, url: "http://www.example.com/privacy" }, popupSender, runtimeId).ok,
    true
  );

  const contentSender = {
    id: runtimeId,
    frameId: 0,
    tab: { id: 9, url: "https://www.example.com/" },
    documentId: "current-document",
    documentLifecycle: "active",
    url: "https://www.example.com/"
  };
  for (const sender of [
    contentSender,
    { id: runtimeId },
    { id: runtimeId, url: "https://www.example.com/popup.html" },
    { id: runtimeId, url: "chrome-extension://other-extension/src/popup.html" },
    { id: "other-extension", url: "chrome-extension://other-extension/src/popup.html" }
  ]) {
    assert.equal(validateRuntimeMessage(request, sender, runtimeId).ok, false);
  }

  for (const invalid of [
    { ...request, tabId: -1 },
    { ...request, tabId: "9" },
    { ...request, documentId: "" },
    { ...request, documentId: "x".repeat(129) },
    { ...request, url: "" },
    { ...request, url: 42 },
    { ...request, url: `https://www.example.com/${"a".repeat(2_048)}` },
    { ...request, text: "page text must not be accepted" },
    { type: "FETCH_SITE_DOCUMENT", tabId: 9, documentId: "current-document" }
  ]) {
    assert.equal(validateRuntimeMessage(invalid, popupSender, runtimeId).ok, false, JSON.stringify(invalid).slice(0, 80));
  }
});

test("site-document discovery requests come only from extension pages with an exact shape", () => {
  const runtimeId = "extension-id";
  const popupSender = { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` };
  const request = { type: "DISCOVER_SITE_DOCUMENTS", tabId: 9, documentId: "current-document", kinds: ["privacy", "terms"] };
  assert.deepEqual(validateRuntimeMessage(request, popupSender, runtimeId), {
    ok: true,
    type: "DISCOVER_SITE_DOCUMENTS",
    source: "extension-page",
    tabId: 9
  });
  assert.equal(validateRuntimeMessage({ ...request, kinds: ["terms"], language: "ko-KR" }, popupSender, runtimeId).ok, true);

  const contentSender = {
    id: runtimeId,
    frameId: 0,
    tab: { id: 9, url: "https://www.example.com/" },
    documentId: "current-document",
    documentLifecycle: "active",
    url: "https://www.example.com/"
  };
  for (const sender of [
    contentSender,
    { id: runtimeId },
    { id: runtimeId, url: "https://www.example.com/popup.html" },
    { id: "other-extension", url: "chrome-extension://other-extension/src/popup.html" }
  ]) {
    assert.equal(validateRuntimeMessage(request, sender, runtimeId).ok, false);
  }

  for (const invalid of [
    { ...request, tabId: -1 },
    { ...request, documentId: "" },
    { ...request, documentId: "x".repeat(129) },
    { ...request, kinds: [] },
    { ...request, kinds: "privacy" },
    { ...request, kinds: ["cookies"] },
    { ...request, kinds: ["privacy", "privacy"] },
    { ...request, kinds: ["privacy", "terms", "terms"] },
    { ...request, language: 42 },
    { ...request, language: "x".repeat(36) },
    { ...request, url: "https://www.example.com/" },
    { type: "DISCOVER_SITE_DOCUMENTS", tabId: 9, documentId: "current-document" }
  ]) {
    assert.equal(validateRuntimeMessage(invalid, popupSender, runtimeId).ok, false, JSON.stringify(invalid).slice(0, 80));
  }
});

// Spec §4: the worker reads the tab's own observed requests, so the popup
// sends no domain list; undoing a site is also open to the settings page (R-P3).
test("ad-cookie block requests come only from extension pages with an exact shape", () => {
  const runtimeId = "extension-id";
  const popupSender = { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` };
  const settingsSender = { id: runtimeId, frameId: 0, tab: { id: 12 }, url: `chrome-extension://${runtimeId}/src/options.html` };
  const contentSender = {
    id: runtimeId,
    frameId: 0,
    tab: { id: 9, url: "https://www.example.com/" },
    documentId: "current-document",
    documentLifecycle: "active",
    url: "https://www.example.com/"
  };
  const otherSenders = [
    contentSender,
    { id: runtimeId },
    { id: runtimeId, url: "https://www.example.com/popup.html" },
    { id: "other-extension", url: "chrome-extension://other-extension/src/popup.html" }
  ];

  // QUEUE_AD_COOKIE_BLOCK: sent in the click before Chrome's prompt, which
  // may close the popup, so the worker can block once the permission is added.
  for (const type of ["BLOCK_AD_COOKIES", "GET_COOKIE_BLOCK_STATE", "QUEUE_AD_COOKIE_BLOCK"]) {
    const request = { type, tabId: 9, documentId: "current-document" };
    assert.deepEqual(validateRuntimeMessage(request, popupSender, runtimeId), {
      ok: true,
      type,
      source: "extension-page",
      tabId: 9
    });
    for (const sender of [...otherSenders, settingsSender]) {
      assert.equal(validateRuntimeMessage(request, sender, runtimeId).ok, false, `${type} from ${sender.url}`);
    }
    for (const invalid of [
      { ...request, domains: ["criteo.net"] },
      { ...request, site: "example.com" },
      { ...request, url: "https://www.example.com/" },
      { ...request, tabId: -1 },
      { ...request, tabId: "9" },
      { ...request, documentId: "" },
      { ...request, documentId: 7 },
      { ...request, documentId: "x".repeat(129) },
      { type, tabId: 9 }
    ]) {
      assert.equal(validateRuntimeMessage(invalid, popupSender, runtimeId).ok, false, JSON.stringify(invalid).slice(0, 80));
    }
  }

  const undo = { type: "UNBLOCK_AD_COOKIES", site: "example.com" };
  for (const sender of [popupSender, settingsSender]) {
    assert.equal(validateRuntimeMessage(undo, sender, runtimeId).ok, true, sender.url);
  }
  for (const sender of otherSenders) {
    assert.equal(validateRuntimeMessage(undo, sender, runtimeId).ok, false, `undo from ${sender.url}`);
  }
  for (const invalid of [
    { ...undo, tabId: 9 },
    { ...undo, domains: ["criteo.net"] },
    { ...undo, site: "" },
    { ...undo, site: "*.example.com" },
    { ...undo, site: "localhost" },
    { ...undo, site: 42 },
    { ...undo, site: `${"a".repeat(250)}.com` },
    { type: "UNBLOCK_AD_COOKIES" }
  ]) {
    assert.equal(validateRuntimeMessage(invalid, popupSender, runtimeId).ok, false, JSON.stringify(invalid).slice(0, 80));
  }
});

// Ruling R-P3: the blocked-site list, and "모두 해제", belong to the settings
// page alone: not the popup, the welcome page or any web page.
test("only the settings page lists the blocked sites or unblocks them all, with nothing else in the message", () => {
  const runtimeId = "extension-id";
  const settingsSender = { id: runtimeId, frameId: 0, tab: { id: 12 }, url: `chrome-extension://${runtimeId}/src/options.html` };
  for (const type of ["LIST_COOKIE_BLOCKS", "UNBLOCK_ALL_AD_COOKIES"]) {
    assert.deepEqual(validateRuntimeMessage({ type }, settingsSender, runtimeId), { ok: true, type, source: "extension-page" });
    for (const sender of [
      { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` },
      { ...settingsSender, url: `chrome-extension://${runtimeId}/src/popup.html` },
      { ...settingsSender, url: `chrome-extension://${runtimeId}/src/welcome.html` },
      { ...settingsSender, url: `chrome-extension://${runtimeId}/src/options.html/extra` },
      { ...settingsSender, url: "chrome-extension://another-extension/src/options.html" },
      { ...settingsSender, url: `chrome-extension://user:pass@${runtimeId}/src/options.html` },
      { ...settingsSender, url: "https://www.example.com/src/options.html" },
      { ...settingsSender, id: "another-extension" },
      { ...settingsSender, frameId: 2 },
      { ...settingsSender, frameId: undefined },
      {
        id: runtimeId,
        frameId: 0,
        tab: { id: 9, url: "https://www.example.com/" },
        documentId: "current-document",
        documentLifecycle: "active",
        url: "https://www.example.com/"
      }
    ]) {
      assert.equal(validateRuntimeMessage({ type }, sender, runtimeId).ok, false, `${type} from ${sender.url} frame ${sender.frameId}`);
    }
    for (const invalid of [{ type, tabId: 12 }, { type, site: "example.com" }, { type, all: true }]) {
      assert.equal(validateRuntimeMessage(invalid, settingsSender, runtimeId).ok, false, JSON.stringify(invalid));
    }
  }
});

function redirectedResponse(finalUrl, body = "<main>Privacy policy</main>", headers = {}) {
  const response = new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", ...headers }
  });
  Object.defineProperty(response, "url", { value: finalUrl });
  Object.defineProperty(response, "redirected", { value: true });
  return response;
}

// Ruling R24: a followed redirect would make the browser request every hop,
// private-network addresses included, before the final address could be
// checked. Redirects are never followed. The site-document fetch asks for
// `redirect: "manual"` only so a redirect is reported (code REDIRECTED)
// instead of surfacing as an anonymous network error; the next hop is never
// requested. Policy monitoring keeps `redirect: "error"`.
function opaqueRedirectResponse() {
  return { type: "opaqueredirect", status: 0, ok: false, url: "", body: null, headers: new Headers() };
}

test("site-document fetches report redirects and never follow them", async () => {
  const calls = [];
  const plain = await fetchPolicyDocument("https://example.com/privacy#top", {
    reportRedirects: true,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response("<main>Privacy policy</main>", { headers: { "content-type": "text/html" } });
    }
  });
  assert.equal(plain.url, "https://example.com/privacy");
  assert.equal(calls[0].url, "https://example.com/privacy");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.cache, "no-store");

  const cancelled = [];
  const withCancel = (response, label) => {
    if (response.body) {
      const original = response.body.cancel.bind(response.body);
      response.body.cancel = (...args) => {
        cancelled.push(label);
        return original(...args);
      };
    }
    return response;
  };
  const redirects = [
    ["opaque redirect (what Chrome returns)", () => opaqueRedirectResponse(), /redirects are not allowed/],
    [
      "3xx response",
      () => new Response(null, { status: 302, headers: { location: "https://www.example.com/privacy" } }),
      /redirects are not allowed/
    ],
    ["same-site final address", () => redirectedResponse("https://www.example.com/privacy"), /Unexpected policy redirect/],
    ["cross-site final address", () => redirectedResponse("https://other.example.net/privacy"), /Unexpected policy redirect/],
    ["http final address", () => redirectedResponse("http://example.com/privacy"), /HTTPS/],
    ["private final address", () => redirectedResponse("https://127.0.0.1/privacy"), /Private/]
  ];
  for (const [label, respond, message] of redirects) {
    await assert.rejects(
      () =>
        fetchPolicyDocument("https://example.com/privacy", {
          reportRedirects: true,
          fetchImpl: async () => withCancel(respond(), label)
        }),
      (error) => {
        assert.match(error.message, message, label);
        assert.equal(error.code, "REDIRECTED", label);
        return true;
      }
    );
  }
  assert.deepEqual(cancelled, [
    "same-site final address",
    "cross-site final address",
    "http final address",
    "private final address"
  ]);

  // Other failures are not redirects.
  for (const respond of [
    () => new Response("down", { status: 503 }),
    () => new Response("%PDF", { headers: { "content-type": "application/pdf" } })
  ]) {
    await assert.rejects(
      () => fetchPolicyDocument("https://example.com/privacy", { reportRedirects: true, fetchImpl: async () => respond() }),
      (error) => {
        assert.notEqual(error.code, "REDIRECTED");
        return true;
      }
    );
  }
});

test("a host that gives no answer at all is reported as a network error only where redirects are answers", async () => {
  const offline = async () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(
    () => fetchPolicyDocument("https://example.com/", { reportRedirects: true, fetchImpl: offline }),
    (error) => {
      assert.equal(error.code, "NETWORK_ERROR");
      return true;
    }
  );
  // With redirect: "error" a refused redirect rejects the same way, so the
  // rejection says nothing about the host.
  await assert.rejects(
    () => fetchPolicyDocument("https://example.com/", { fetchImpl: offline }),
    (error) => {
      assert.equal(error.code, undefined);
      return true;
    }
  );
  // A timeout stays a timeout.
  await assert.rejects(
    () =>
      fetchPolicyDocument("https://example.com/", {
        reportRedirects: true,
        timeoutMs: 1,
        fetchImpl: (url, options) =>
          new Promise((resolve, reject) => {
            options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          })
      }),
    /timed out/
  );
});

test("policy monitoring keeps rejecting every redirect with redirect: error", async () => {
  const modes = [];
  for (const options of [{}, { followSameSiteRedirects: true }, { reportRedirects: "yes" }]) {
    await assert.rejects(
      () =>
        fetchPolicyDocument("https://example.com/privacy", {
          ...options,
          fetchImpl: async (url, fetchOptions) => {
            modes.push(fetchOptions.redirect);
            return redirectedResponse("https://www.example.com/privacy");
          }
        }),
      /Unexpected policy redirect/
    );
  }
  assert.deepEqual(modes, ["error", "error", "error"]);
  await assert.rejects(
    () =>
      fetchPolicyDocument("https://example.com/privacy", {
        fetchImpl: async () => redirectedResponse("http://example.com/privacy")
      }),
    /HTTPS policy URLs are required/
  );
});

test("policy URLs reject credentials, sensitive parameters, private hosts, and every redirect", async () => {
  assert.throws(() => validatePolicyFetchUrl("https://user:pass@example.com/policy"), /credentials/);
  assert.throws(() => validatePolicyFetchUrl("https://example.com/policy?access_token=secret"), /Sensitive/);
  assert.throws(() => validatePolicyFetchUrl("https://example.com/policy?authToken=secret"), /Sensitive/);
  assert.throws(() => validatePolicyFetchUrl("http://example.com/policy"), /HTTPS/);
  assert.throws(() => validatePolicyFetchUrl("http://127.0.0.1/policy"), /Private/);
  assert.throws(() => validatePolicyFetchUrl("http://router/policy"), /Private/);
  assert.throws(() => validatePolicyFetchUrl("http://intranet/policy"), /Private/);
  assert.throws(() => validatePolicyFetchUrl("http://100.64.0.1/policy"), /Private/);
  assert.throws(() => validatePolicyFetchUrl("http://[fe80::1]/policy"), /Private/);
  assert.throws(() => validatePolicyFetchUrl("http://[fd00::1]/policy"), /Private/);

  await assert.rejects(
    () =>
      fetchPolicyDocument("https://example.com/policy", {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: "http://example.com/policy" } })
      }),
    /redirects are not allowed/
  );
});

test("policy URLs reject local-domain aliases and non-global or private-embedded IPv6", () => {
  const blockedUrls = [
    "http://localhost.localdomain/policy",
    "http://service.localdomain/policy",
    "http://[::]/policy",
    "http://[::1]/policy",
    "http://[fe80::1]/policy",
    "http://[fc00::1]/policy",
    "http://[ff02::1]/policy",
    "http://[2001:db8::1]/policy",
    "http://[3fff::1]/policy",
    "http://[::127.0.0.1]/policy",
    "http://[::10.0.0.1]/policy",
    "http://[::169.254.1.2]/policy",
    "http://[::ffff:10.0.0.1]/policy",
    "http://[::ffff:192.168.1.2]/policy",
    "http://[::ffff:0:10.0.0.1]/policy",
    "http://[64:ff9b::10.0.0.1]/policy",
    "http://[2002:0a00:0001::]/policy",
    "http://[2001:4860::5efe:10.0.0.1]/policy"
  ];

  for (const url of blockedUrls) {
    assert.throws(() => validatePolicyFetchUrl(url), /Private/, url);
  }

  assert.equal(
    validatePolicyFetchUrl("https://[2001:4860:4860::8888]/policy").hostname,
    "[2001:4860:4860::8888]"
  );
  assert.equal(
    validatePolicyFetchUrl("https://[2606:4700:4700::1111]/policy").hostname,
    "[2606:4700:4700::1111]"
  );
});

test("invalid policy URLs fail before a fetch timeout is scheduled", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  let scheduledTimeouts = 0;
  globalThis.setTimeout = () => {
    scheduledTimeouts += 1;
    return 1;
  };

  try {
    await assert.rejects(
      () => fetchPolicyDocument("not a valid URL", { fetchImpl: async () => assert.fail("must not fetch") }),
      /Invalid policy URL/
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.equal(scheduledTimeouts, 0);
});

test("saved-policy worker pool preserves result order and never exceeds four active checks", async () => {
  let active = 0;
  let maximumActive = 0;
  const entries = Array.from({ length: 11 }, (_value, index) => index);

  const results = await mapPolicyChecksWithConcurrency(entries, async (value) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return value * 2;
  }, 99);

  assert.equal(maximumActive, 4);
  assert.deepEqual(results, entries.map((value) => value * 2));
});

test("background policy checks preserve plain-text angle brackets and enforce safety gates", async () => {
  const backgroundSource = await readFile(new URL("../src/background.js", import.meta.url), "utf8");
  const plainText = normalizePolicyText(
    "Contact the controller at <privacy@example.com>.\nWe do not sell personal data."
  );

  assert.match(plainText, /<privacy@example\.com>/);
  assert.match(backgroundSource, /mimeType === "text\/plain"[\s\S]*normalizePolicyText\(document\.text\)/);
  // One definition and two callers (saving and the periodic check).
  assert.equal((backgroundSource.match(/extractFetchedPolicyDocument\(document\)/g) || []).length, 3);
  assert.match(
    backgroundSource,
    /function boundedFetchedPolicyAnalysisText\(text\)[\s\S]*slice\(0, MAX_POLICY_ANALYSIS_CHARS\)/
  );
  assert.match(
    backgroundSource,
    /function analyzeFetchedPolicyText\(text, title = "", kind = ""\) \{\s*return analyzePolicy\(boundedFetchedPolicyAnalysisText\(text\), \{\s*title: boundedDocumentTitle\(title\),\s*truncated: String\(text \|\| ""\)\.length > MAX_POLICY_ANALYSIS_CHARS,\s*kind\s*\}\);\s*\}/
  );
  // Saving and the periodic check both pass the document's name (ruling R14);
  // the check also passes the kind the document was saved as (ruling R39).
  assert.equal((backgroundSource.match(/analyzeFetchedPolicyText\(\s*text,\s*boundedDocumentTitle\(extracted\.title, /g) || []).length, 2);
  assert.match(backgroundSource, /boundedDocumentTitle\(extracted\.title, previousSnapshot\.title\),\s*previousSnapshot\.kind\s*\)/);
  assert.equal((backgroundSource.match(/analyzePolicy\(boundedFetchedPolicyAnalysisText/g) || []).length, 1);
  assert.match(backgroundSource, /if \(!policyAnalysis\?\.ok\)/);
  assert.match(
    backgroundSource,
    /if \(policyCheckInFlight\) \{[\s\S]*?policyCheckInFlightForced[\s\S]*?return policyCheckInFlight/
  );
  assert.match(backgroundSource, /automaticPolicyCheckDue\(snapshot, health\[snapshotKey\]/);
  assert.match(backgroundSource, /CHECK_SAVED_POLICIES_NOW[\s\S]*?force: true/);
  assert.match(backgroundSource, /runSavedPolicyChecks\(\)\.catch\(\(\) => \{\}\)/);
  assert.match(backgroundSource, /const liveBaseline = stored\?\.\[POLICY_SNAPSHOTS_KEY\]\?\.\[snapshotKey\]/);
  assert.match(backgroundSource, /liveBaseline\.capturedAt/);
  assert.match(backgroundSource, /recordPolicyCheckResults\(\[result\], new Date\(\)\.toISOString\(\)\)/);
  assert.match(backgroundSource, /baselineCapturedAt: previousSnapshot\.capturedAt/);
  assert.match(backgroundSource, /applyObservationSettings\(\{ enabled: false \}\)/);
  assert.match(backgroundSource, /title: ""/);
  assert.doesNotMatch(backgroundSource, /event\.timeStamp \+ 1_000/);
});

test("consent-record cookie names are fixed vendor names and are kept as they are", () => {
  for (const name of ["euconsent-v2", "OptanonAlertBoxClosed", "CookieConsent", "didomi_token", "notice_gdpr_prefs", "notice_preferences"]) {
    assert.equal(minimizeDynamicIdentifier(name), name);
  }
  assert.equal(minimizeDynamicIdentifier("euconsent-v2_alice"), "consent__identifier__");
});

// Letter case could carry bits of an identifier, so a fixed name is stored in
// its one canonical spelling.
test("a fixed cookie name in another letter case is stored in its canonical spelling", () => {
  assert.equal(minimizeDynamicIdentifier("COOKIECONSENT"), "CookieConsent");
  assert.equal(minimizeDynamicIdentifier("optanonAlertBoxClosed"), "OptanonAlertBoxClosed");
  assert.equal(minimizeDynamicIdentifier("_GA"), "_ga");
  assert.equal(minimizeDynamicIdentifier("jsessionid"), "JSESSIONID");
  assert.equal(minimizeDynamicIdentifier("__Host-PhpSessId"), "__Host-PHPSESSID");
});

test("a saved observation state names its label by key, never by stored text", () => {
  const runtimeId = "extension-id";
  const sender = { id: runtimeId, url: `chrome-extension://${runtimeId}/src/popup.html` };
  const context = {
    type: "SAVE_OBSERVATION_SNAPSHOT",
    tabId: 9,
    documentId: "current-document",
    documentFingerprint: documentUrlFingerprint("https://example.com/privacy")
  };
  assert.equal(validateRuntimeMessage({ ...context, labelKey: "snapshotLabelUser" }, sender, runtimeId).ok, true);
  assert.equal(validateRuntimeMessage({ ...context, labelKey: "snapshotLabelBaseline" }, sender, runtimeId).ok, true);
  for (const labelKey of ["사용자 기준", "statusBaselineSaved", "", 7, null]) {
    assert.equal(validateRuntimeMessage({ ...context, labelKey }, sender, runtimeId).ok, false, String(labelKey));
  }
});
