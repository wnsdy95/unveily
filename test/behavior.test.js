import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  adCookieCompanyCount,
  adCookieDomains,
  analyzeBehavior,
  BEHAVIOR_FINDING_IDS,
  CONSENT_FRAMEWORK_HOSTS,
  isConsentFrameworkHost,
  PROTECTED_COOKIE_DOMAINS,
  siteJurisdiction
} from "../src/behavior.js";
import { sanitizeCookieRecord } from "../src/backgroundSecurity.js";
import { setLocalePreference, t } from "../src/i18n.js";
import { siteFamilyOf } from "../src/siteFamilies.js";

// Requests and cookies are shaped like GET_NETWORK_ACTIVITY's (see
// eval-data/cookies/*.json): minimized route URLs, no query or cookie values.
const START = 1_796_474_869_000;
const iso = (offset) => new Date(START + offset).toISOString();

function request(spec) {
  const item = typeof spec === "string" ? { host: spec } : spec;
  const host = item.host ?? "";
  const url = item.url ?? `https://${String(host).toLowerCase().replace(/\.$/, "")}/:segment`;
  return {
    url,
    host,
    path: "/:segment",
    scheme: "https",
    method: item.method ?? "GET",
    type: item.type ?? "script",
    timeStamp: START + (item.at ?? 1000),
    queryKeys: [],
    bodyKeys: []
  };
}

function cookie(spec, pageUrl) {
  const record = {
    name: spec.name,
    domain: spec.domain,
    hostOnly: !String(spec.domain).startsWith("."),
    path: "/",
    pathFingerprint: "af63a24c860189fe789e84398d406cf1",
    identityStable: true,
    secure: spec.secure ?? true,
    httpOnly: false,
    sameSite: spec.sameSite ?? "lax",
    session: false,
    storeId: "0",
    removed: spec.removed ?? false,
    cause: spec.cause ?? "inventory",
    timingConfidence: "unknown"
  };
  if (spec.changedThisSession === true) record.changedThisSession = true;
  if (Number.isFinite(spec.setAt)) {
    record.partitionKey = { topLevelSite: new URL(pageUrl).origin, hasCrossSiteAncestor: false };
    record.timingConfidence = "observed";
    record.firstSetObservedAt = START + spec.setAt;
    record.lastSetObservedAt = START + spec.setAt;
  }
  return record;
}

// content.js getConsentSnapshot() shape, plus Task 6's cmpFrames.
function consent(spec = {}) {
  const banner = Array.isArray(spec.banner) ? spec.banner : null;
  const choice = spec.choice
    ? { kind: spec.choice, at: iso(spec.at ?? 5000), toggles: spec.toggles ?? [] }
    : null;
  return {
    detected: Boolean(banner),
    detectedAt: banner ? iso(500) : null,
    choiceAt: choice?.at ?? null,
    choiceKind: choice?.kind ?? null,
    choice,
    containers: banner ? [{ text: "We use cookies", buttons: banner, toggles: [], ...(spec.hidden ? { hidden: true } : {}) }] : [],
    ...(spec.cmpFrames ? { cmpFrames: spec.cmpFrames } : {})
  };
}

function inputFor(item) {
  return {
    pageUrl: item.pageUrl,
    pageLanguage: item.pageLanguage ?? "",
    requests: (item.requests ?? []).map(request),
    cookies: (item.cookies ?? []).map((spec) => cookie(spec, item.pageUrl)),
    consent: consent(item.consent),
    customVendorRules: item.customVendorRules ?? []
  };
}

const ids = (result) => result.findings.map((finding) => finding.id);
const sorted = (values) => [...values].sort();
const finding = (result, id) => result.findings.find((item) => item.id === id);

test("site families map sister domains to one id and unknown domains to themselves", () => {
  assert.equal(siteFamilyOf("naver.com"), siteFamilyOf("pstatic.net"));
  assert.equal(siteFamilyOf("naver.com"), "naver");
  assert.equal(siteFamilyOf("theguardian.com"), siteFamilyOf("guim.co.uk"));
  assert.equal(siteFamilyOf("bbc.com"), siteFamilyOf("bbci.co.uk"));
  assert.equal(siteFamilyOf("bbc.co.uk"), "bbc");
  assert.equal(siteFamilyOf("wikipedia.org"), siteFamilyOf("wikimedia.org"));
  assert.equal(siteFamilyOf("kakao.com"), siteFamilyOf("daumcdn.net"));
  assert.equal(siteFamilyOf("11st.co.kr"), siteFamilyOf("011st.com"));
  assert.equal(siteFamilyOf("musinsa.com"), siteFamilyOf("msscdn.net"));
  assert.equal(siteFamilyOf("amazon.com"), siteFamilyOf("media-amazon.com"));
  assert.equal(siteFamilyOf("daangn.com"), siteFamilyOf("karrotmarket.com"));
  assert.equal(siteFamilyOf("example.com"), "example.com");
  assert.equal(siteFamilyOf("Example.COM"), "example.com");
  assert.notEqual(siteFamilyOf("naver.com"), siteFamilyOf("kakao.com"));
});

test("consent framework hosts name their CMP; lookalikes do not", () => {
  assert.equal(isConsentFrameworkHost("cdn.privacy-mgmt.com"), "Sourcepoint");
  assert.equal(isConsentFrameworkHost("sp-prod.net"), "Sourcepoint");
  assert.equal(isConsentFrameworkHost("cdn.cookielaw.org"), "OneTrust");
  assert.equal(isConsentFrameworkHost("geolocation.onetrust.com"), "OneTrust");
  assert.equal(isConsentFrameworkHost("consent.cookiebot.com"), "Cookiebot");
  assert.equal(isConsentFrameworkHost("sdk.privacy-center.org"), "Didomi");
  assert.equal(isConsentFrameworkHost("quantcast.mgr.consensu.org"), "Quantcast");
  assert.equal(isConsentFrameworkHost("consent.trustarc.com"), "TrustArc");
  assert.equal(isConsentFrameworkHost("CDN.PRIVACY-MGMT.COM."), "Sourcepoint");
  assert.equal(isConsentFrameworkHost("notcookielaw.org"), null);
  assert.equal(isConsentFrameworkHost("cookielaw.org.attacker.test"), null);
  assert.equal(isConsentFrameworkHost("sourcepoint.theguardian.com"), null);
  assert.equal(isConsentFrameworkHost(""), null);
  assert.ok(Object.isFrozen(CONSENT_FRAMEWORK_HOSTS));
});

test("jurisdiction: Korean host or language, then opt-in TLDs, then an opt-in consent choice shown on this load", () => {
  assert.equal(siteJurisdiction({ pageUrl: "https://shop.example.co.kr/" }), "kr");
  assert.equal(siteJurisdiction({ pageUrl: "https://www.example.com/", pageLanguage: "ko" }), "kr");
  assert.equal(
    siteJurisdiction({ pageUrl: "https://www.example.com/", pageLanguage: "ko-KR", optInConsentShown: true }),
    "kr"
  );
  for (const host of ["example.de", "example.fr", "example.co.uk", "example.ch", "example.eu", "example.ie", "example.no", "example.se"]) {
    assert.equal(siteJurisdiction({ pageUrl: `https://www.${host}/` }), "optin", host);
  }
  // Ruling R20c: a non-EU/UK site is opt-in when an opt-in consent choice was
  // shown on this load (a banner with a refusal next to accept, or a CMP frame).
  assert.equal(siteJurisdiction({ pageUrl: "https://www.example.com/", optInConsentShown: true }), "optin");
  assert.equal(siteJurisdiction({ pageUrl: "https://www.example.com/" }), "other");
  assert.equal(siteJurisdiction({ pageUrl: "https://www.example.com/", consentFrameworkPresent: true }), "other");
  assert.equal(siteJurisdiction({ pageUrl: "https://www.example.com/", pageLanguage: "en" }), "other");
  assert.equal(siteJurisdiction({ pageUrl: "https://www.example.jp/" }), "other");
  assert.equal(siteJurisdiction({ pageUrl: "not a url" }), "other");
  assert.equal(siteJurisdiction({}), "other");
});

test("brief: naver.com with its own CDN and logger is low with both hosts first party", () => {
  const result = analyzeBehavior(
    inputFor({ pageUrl: "https://www.naver.com/", pageLanguage: "ko", requests: ["ssl.pstatic.net", "cologger.shopping.naver.com"] })
  );
  assert.equal(result.level, "low");
  assert.deepEqual(result.findings, []);
  assert.ok(result.facts.firstPartyHosts.includes("ssl.pstatic.net"));
  assert.ok(result.facts.firstPartyHosts.includes("cologger.shopping.naver.com"));
});

test("brief: a Korean shop with Meta and Kakao pixels and no banner is medium, named", () => {
  const result = analyzeBehavior(
    inputFor({ pageUrl: "https://shop.example.co.kr/", pageLanguage: "ko", requests: ["connect.facebook.net", "bc.ds.kakao.com"] })
  );
  assert.equal(result.level, "medium");
  assert.equal(result.jurisdiction, "kr");
  assert.deepEqual(ids(result), ["ad_vendors"]);
  const adVendors = finding(result, "ad_vendors");
  assert.equal(adVendors.severity, "medium");
  assert.deepEqual(sorted(adVendors.params.vendors), ["Kakao Pixel", "Meta Pixel"]);
  assert.equal(adVendors.params.count, 2);
  assert.deepEqual(sorted(result.facts.adVendors), ["Kakao Pixel", "Meta Pixel"]);
});

test("brief: the same pixels on a .de site with a OneTrust banner and no choice are high", () => {
  const result = analyzeBehavior(
    inputFor({
      pageUrl: "https://shop.example.de/",
      pageLanguage: "de",
      requests: ["cdn.cookielaw.org", "connect.facebook.net", "bc.ds.kakao.com"],
      consent: { banner: ["Alle akzeptieren", "Alle ablehnen", "Einstellungen"] }
    })
  );
  assert.equal(result.level, "high");
  assert.equal(result.jurisdiction, "optin");
  assert.ok(ids(result).includes("ads_before_choice_optin"));
  assert.equal(finding(result, "ads_before_choice_optin").severity, "high");
  assert.deepEqual(result.consent, { present: true, cmp: "OneTrust", rejectAvailable: true, choice: "none", noRefusalOption: false });
});

test("brief: a .co.uk banner with accept and settings only has no reject option", () => {
  const result = analyzeBehavior(
    inputFor({
      pageUrl: "https://news.example.co.uk/",
      pageLanguage: "en",
      requests: ["news.example.co.uk"],
      consent: { banner: ["Accept all cookies", "Cookie settings"] }
    })
  );
  assert.ok(ids(result).includes("no_reject_option_optin"));
  assert.equal(result.level, "high");
  assert.equal(result.consent.rejectAvailable, false);
});

// Spec §5: where a missing refusal is not a violation, a banner without one is
// plain information. It never changes the level; opt-in sites keep the finding.
test("a Korean banner with accept only has no refusal option, as a note that leaves the level alone", () => {
  const site = { pageUrl: "https://shop.example.co.kr/", pageLanguage: "ko", requests: ["shop.example.co.kr", "connect.facebook.net"] };
  const plain = analyzeBehavior(inputFor(site));
  const acceptOnly = analyzeBehavior(inputFor({ ...site, consent: { banner: ["모두 동의", "쿠키 설정"] } }));
  assert.equal(acceptOnly.jurisdiction, "kr");
  assert.equal(acceptOnly.consent.noRefusalOption, true);
  assert.equal(acceptOnly.level, plain.level);
  assert.deepEqual(ids(acceptOnly), ids(plain));
  assert.equal(plain.consent.noRefusalOption, false, "no banner, nothing to note");

  // "모두 거절" and "필수만 허용" both count as a refusal option.
  for (const refusal of ["모두 거절", "필수만 허용"]) {
    const offered = analyzeBehavior(inputFor({ ...site, consent: { banner: ["모두 동의", refusal] } }));
    assert.equal(offered.consent.noRefusalOption, false, refusal);
  }
  // A notice with no choice buttons at all is not "accept without refusal".
  assert.equal(analyzeBehavior(inputFor({ ...site, consent: { banner: ["자세히 보기"] } })).consent.noRefusalOption, false);
});

// Final review: Korean refusals written as a negated accept word, and
// refusals that are themselves negated.
test("a Korean banner's negated accept wording counts as a refusal, and a negated refusal does not", () => {
  const site = { pageUrl: "https://shop.example.co.kr/", pageLanguage: "ko", requests: ["shop.example.co.kr"] };
  for (const refusal of ["동의 안 함", "동의안함", "동의 안함", "허용 안 함", "허용안함", "수락 안 함", "미동의", "비동의", "부동의", "동의하지 않음", "Disagree", "Don't allow"]) {
    const offered = analyzeBehavior(inputFor({ ...site, consent: { banner: ["동의", refusal] } }));
    assert.equal(offered.consent.rejectAvailable, true, refusal);
    assert.equal(offered.consent.noRefusalOption, false, refusal);
  }
  for (const notRefusal of ["거절하지 않음", "Don't reject", "Do not reject"]) {
    const result = analyzeBehavior(inputFor({ ...site, consent: { banner: ["동의", notRefusal] } }));
    assert.equal(result.consent.rejectAvailable, false, notRefusal);
    assert.equal(result.consent.noRefusalOption, true, notRefusal);
  }
  // "전부 동의" (agree to all) is acceptance, and "동의 안내" (about consent) no refusal.
  for (const accept of ["전부 동의", "전부동의", "동의 안내"]) {
    assert.equal(analyzeBehavior(inputFor({ ...site, consent: { banner: [accept] } })).consent.noRefusalOption, true, accept);
  }
});

test("an opt-in site keeps the high no-reject finding instead of the note", () => {
  const result = analyzeBehavior(
    inputFor({
      pageUrl: "https://news.example.co.uk/",
      pageLanguage: "en",
      requests: ["news.example.co.uk"],
      consent: { banner: ["Accept all cookies", "Cookie settings"] }
    })
  );
  assert.equal(result.jurisdiction, "optin");
  assert.ok(ids(result).includes("no_reject_option_optin"));
  assert.equal(result.consent.noRefusalOption, false);
  assert.equal(result.level, "high");

  const other = analyzeBehavior(
    inputFor({ pageUrl: "https://www.example.com/", requests: ["www.example.com"], consent: { banner: ["Accept", "Settings"] } })
  );
  assert.equal(other.jurisdiction, "other");
  assert.equal(other.consent.noRefusalOption, true);
  assert.equal(other.level, "low");
});

test("brief: an ad request timestamped after a rejection is tracking after reject", () => {
  const result = analyzeBehavior(
    inputFor({
      pageUrl: "https://www.example.com/",
      requests: [{ host: "connect.facebook.net", at: 8000 }],
      consent: { banner: ["Accept", "Reject all"], choice: "reject_all", at: 5000 }
    })
  );
  assert.equal(result.consent.choice, "rejected");
  assert.ok(ids(result).includes("tracking_after_reject"));
  assert.equal(result.level, "high");
  assert.deepEqual(finding(result, "tracking_after_reject").params.vendors, ["Meta Pixel"]);

  // The output shape ({ choice: "rejected" }) is accepted as input too.
  const plain = analyzeBehavior({
    pageUrl: "https://www.example.com/",
    requests: [request({ host: "connect.facebook.net", at: 8000 })],
    consent: { choice: "rejected", choiceAt: iso(5000) }
  });
  assert.ok(ids(plain).includes("tracking_after_reject"));
});

test("brief: five distinct ad vendors before any choice on a .com site with no banner are high", () => {
  const result = analyzeBehavior(
    inputFor({
      pageUrl: "https://shop.example.com/",
      pageLanguage: "en",
      requests: ["connect.facebook.net", "googleads.g.doubleclick.net", "dynamic.criteo.com", "analytics.tiktok.com", "static.ads-twitter.com"]
    })
  );
  assert.equal(result.jurisdiction, "other");
  assert.deepEqual(ids(result), ["many_ad_vendors"]);
  assert.equal(finding(result, "many_ad_vendors").params.count, 5);
  assert.equal(result.level, "high");
});

test("brief: a Hotjar request is session replay, medium", () => {
  const result = analyzeBehavior(inputFor({ pageUrl: "https://www.example.com/", requests: ["static.hotjar.com"] }));
  assert.deepEqual(ids(result), ["session_replay"]);
  assert.equal(result.level, "medium");
  assert.deepEqual(result.facts.replayVendors, ["Hotjar"]);
});

test("brief: a first-party non-Secure cookie only is low and shows up in hygiene", () => {
  const result = analyzeBehavior(
    inputFor({ pageUrl: "https://www.example.com/", cookies: [{ name: "session_id", domain: "www.example.com", secure: false }] })
  );
  assert.equal(result.level, "low");
  assert.deepEqual(result.findings, []);
  assert.ok(result.hygiene.length > 0);
  assert.equal(result.hygiene[0].id, "cookie_not_secure");
  assert.equal(result.hygiene[0].count, 1);
});

test("brief: Sourcepoint requests without a DOM banner mean consent UI is present", () => {
  const result = analyzeBehavior(inputFor({ pageUrl: "https://www.example.com/", requests: ["cdn.privacy-mgmt.com"] }));
  assert.equal(result.consent.present, true);
  assert.equal(result.consent.cmp, "Sourcepoint");
  assert.equal(result.consent.rejectAvailable, null);
});

test("facts have the documented keys and de-duplicated vendor names", () => {
  const result = analyzeBehavior(
    inputFor({
      pageUrl: "https://shop.example.co.kr/",
      pageLanguage: "ko",
      requests: ["connect.facebook.net", "www.facebook.com", "connect.facebook.net", "www.google-analytics.com", "cdn.example.co.kr", "fonts.gstatic.com"],
      cookies: [{ name: "_fbp", domain: ".example.co.kr" }]
    })
  );
  assert.deepEqual(Object.keys(result).sort(), ["consent", "facts", "findings", "hygiene", "jurisdiction", "level"]);
  assert.deepEqual(Object.keys(result.facts).sort(), [
    "adVendors",
    "analyticsVendors",
    "cookieCount",
    "firstPartyHosts",
    "otherHosts",
    "replayVendors",
    "trackingCookieCount"
  ]);
  assert.deepEqual(result.facts.adVendors, ["Meta Pixel"]);
  assert.deepEqual(result.facts.analyticsVendors, ["Google Analytics"]);
  assert.deepEqual(result.facts.firstPartyHosts, ["cdn.example.co.kr"]);
  assert.deepEqual(result.facts.otherHosts, ["fonts.gstatic.com"]);
  assert.equal(result.facts.cookieCount, 1);
  assert.equal(result.facts.trackingCookieCount, 1);
  for (const item of result.findings) {
    assert.deepEqual(Object.keys(item).sort(), ["evidence", "id", "params", "severity"]);
    assert.ok(BEHAVIOR_FINDING_IDS.includes(item.id));
  }
});

test("hygiene never changes the level", () => {
  const base = { pageUrl: "https://shop.example.co.kr/", pageLanguage: "ko", requests: ["connect.facebook.net"] };
  const clean = analyzeBehavior(inputFor(base));
  const messy = analyzeBehavior(
    inputFor({
      ...base,
      cookies: Array.from({ length: 30 }, (_, index) => ({ name: `c${index}`, domain: ".example.co.kr", secure: false, sameSite: "no_restriction" }))
    })
  );
  assert.equal(messy.level, clean.level);
  assert.deepEqual(ids(messy), ids(clean));
  assert.ok(messy.hygiene.length > 0);
});

test("bad inputs do not throw", () => {
  for (const input of [undefined, {}, { requests: null, cookies: "x", consent: 5 }, { pageUrl: 42, requests: [null, 1, "x", {}], cookies: [null, {}] }]) {
    const result = analyzeBehavior(input);
    assert.ok(["low", "medium", "high", "unknown"].includes(result.level));
  }
});

const CASE_KEYS = new Set([
  "name", "pageUrl", "pageLanguage", "requests", "cookies", "consent", "customVendorRules",
  "level", "findings", "jurisdiction", "consent_expect", "facts", "vendors", "hygiene"
]);
const REQUEST_KEYS = new Set(["host", "url", "at", "type", "method"]);
const COOKIE_KEYS = new Set(["name", "domain", "secure", "sameSite", "removed", "cause", "changedThisSession", "setAt"]);
const CONSENT_KEYS = new Set(["banner", "choice", "at", "toggles", "cmpFrames", "hidden"]);
const CONSENT_RESULT_KEYS = new Set(["present", "cmp", "rejectAvailable", "choice"]);
// The fact keys the judgment really returns, so a misspelt expectation cannot
// compare against undefined and pass.
const FACT_KEYS = new Set(Object.keys(analyzeBehavior({}).facts));

// A misplaced expectation (for example under the input key "consent") would
// silently assert nothing, so every key must be one the runner understands.
function unknownKeys(item) {
  const unknown = Object.keys(item).filter((key) => !CASE_KEYS.has(key));
  for (const spec of item.requests ?? []) {
    if (typeof spec === "object") unknown.push(...Object.keys(spec).filter((key) => !REQUEST_KEYS.has(key)).map((key) => `requests.${key}`));
  }
  for (const spec of item.cookies ?? []) unknown.push(...Object.keys(spec).filter((key) => !COOKIE_KEYS.has(key)).map((key) => `cookies.${key}`));
  unknown.push(...Object.keys(item.consent ?? {}).filter((key) => !CONSENT_KEYS.has(key)).map((key) => `consent.${key}`));
  unknown.push(...Object.keys(item.consent_expect ?? {}).filter((key) => !CONSENT_RESULT_KEYS.has(key)).map((key) => `consent_expect.${key}`));
  unknown.push(...Object.keys(item.facts ?? {}).filter((key) => !FACT_KEYS.has(key)).map((key) => `facts.${key}`));
  return unknown;
}

test("the case runner rejects keys it does not understand", () => {
  assert.deepEqual(unknownKeys({ name: "x", level: "low", findings: [], consent: { present: false } }), ["consent.present"]);
  assert.deepEqual(unknownKeys({ name: "x", level: "low", findings: [], expect: {} }), ["expect"]);
  assert.deepEqual(unknownKeys({ name: "x", level: "low", findings: [], cookies: [{ name: "a", domain: "b", value: "c" }] }), ["cookies.value"]);
  assert.deepEqual(unknownKeys({ name: "x", level: "low", findings: [], facts: { adVendor: [] } }), ["facts.adVendor"]);
});

// Permanent case corpus: every case the Task 5 brief and reviews name, with
// near-variants in both directions. All mismatches are reported at once.
test("case corpus: every behavior case gets its expected level and findings", () => {
  const corpus = JSON.parse(readFileSync(new URL("./fixtures/behavior-cases.json", import.meta.url), "utf8"));
  const mismatches = [];
  for (const item of corpus.cases) {
    const unknown = unknownKeys(item);
    if (unknown.length) {
      mismatches.push(`${item.name}: unknown keys ${unknown.join(", ")}`);
      continue;
    }
    const result = analyzeBehavior(inputFor(item));
    const problems = [];
    if (result.level !== item.level) problems.push(`level ${result.level}`);
    if (JSON.stringify(sorted(ids(result))) !== JSON.stringify(sorted(item.findings))) problems.push(`findings ${JSON.stringify(ids(result))}`);
    if (item.jurisdiction && result.jurisdiction !== item.jurisdiction) problems.push(`jurisdiction ${result.jurisdiction}`);
    for (const [key, value] of Object.entries(item.consent_expect ?? {})) {
      if (result.consent[key] !== value) problems.push(`consent.${key} ${JSON.stringify(result.consent[key])}`);
    }
    for (const [key, value] of Object.entries(item.facts ?? {})) {
      const got = result.facts[key];
      const same = Array.isArray(value) ? JSON.stringify(sorted(got ?? [])) === JSON.stringify(sorted(value)) : got === value;
      if (!same) problems.push(`facts.${key} ${JSON.stringify(got)}`);
    }
    for (const [id, names] of Object.entries(item.vendors ?? {})) {
      const got = finding(result, id)?.params?.vendors ?? [];
      if (JSON.stringify(sorted(got)) !== JSON.stringify(sorted(names))) problems.push(`${id}.vendors ${JSON.stringify(got)}`);
    }
    if (typeof item.hygiene === "boolean" && (result.hygiene.length > 0) !== item.hygiene) problems.push(`hygiene ${JSON.stringify(result.hygiene)}`);
    if (problems.length) mismatches.push(`${item.name}: ${problems.join("; ")}`);
  }
  assert.ok(corpus.cases.length >= 110, String(corpus.cases.length));
  assert.deepEqual(mismatches, []);
});

// Ruling R21: the consent-record cookie names must survive the observation
// layer's name minimizer, or an earlier choice could never be recognised.
test("consent-record cookies recorded by the background are recognised as an earlier choice", () => {
  for (const name of ["euconsent-v2", "OptanonAlertBoxClosed", "CookieConsent", "didomi_token", "notice_gdpr_prefs", "notice_preferences"]) {
    const recorded = sanitizeCookieRecord({ name, domain: ".example.de", path: "/", secure: true, sameSite: "lax" }, { cause: "inventory", timingConfidence: "unknown" });
    const result = analyzeBehavior({
      pageUrl: "https://www.example.de/",
      requests: [request("connect.facebook.net")],
      cookies: [recorded],
      consent: consent()
    });
    assert.equal(result.consent.choice, "earlier", name);
    assert.deepEqual(ids(result), ["ad_vendors"], name);
  }
  // Ruling R21d: the same cookie written during this visit is not an earlier choice.
  for (const name of ["euconsent-v2", "OptanonAlertBoxClosed", "CookieConsent"]) {
    const recorded = sanitizeCookieRecord(
      { name, domain: ".example.de", path: "/", secure: true, sameSite: "lax" },
      { cause: "inventory", timingConfidence: "unknown", changedThisSession: true }
    );
    assert.equal(recorded.changedThisSession, true, name);
    const result = analyzeBehavior({ pageUrl: "https://www.example.de/", requests: [request("connect.facebook.net")], cookies: [recorded], consent: consent() });
    assert.equal(result.consent.choice, "none", name);
  }
  for (const name of ["consentUUID", "OptanonConsent", "_sp_v1_consent", "session_id"]) {
    const recorded = sanitizeCookieRecord({ name, domain: ".example.de", path: "/" }, { cause: "inventory", timingConfidence: "unknown" });
    const result = analyzeBehavior({ pageUrl: "https://www.example.de/", requests: [request("connect.facebook.net")], cookies: [recorded], consent: consent() });
    assert.equal(result.consent.choice, "none", name);
  }
});

test("adversarial inputs stay within a fixed time budget", () => {
  const longLabel = "a".repeat(63);
  const requests = Array.from({ length: 5000 }, (_, index) =>
    request({ host: `${longLabel}.${longLabel}.${longLabel}.h${index}.example${index % 97}.co.uk`, at: index })
  );
  const syncRequests = Array.from({ length: 5000 }, (_, index) => request({ host: `cm.ad${index}.example`, at: index }));
  const buttons = Array.from({ length: 100 }, (_, index) => `${"Accept ".repeat(2000)}${index}`);
  const cookies = Array.from({ length: 5000 }, (_, index) => ({
    ...cookie({ name: `_ga_${"x".repeat(250)}${index}`, domain: `.d${index}.example.com`, secure: false }, "https://www.example.com/"),
    sameSite: "no_restriction"
  }));
  const input = {
    pageUrl: `https://www.example.com/${"p".repeat(10000)}`,
    pageLanguage: "x".repeat(10000),
    requests: [...requests, ...syncRequests],
    cookies,
    consent: {
      detected: true,
      choice: { kind: "save_preferences", at: iso(2500), toggles: Array.from({ length: 1000 }, () => ({ label: "Marketing ".repeat(1000), checked: false })) },
      containers: Array.from({ length: 50 }, () => ({ text: "x".repeat(10000), buttons })),
      cmpFrames: Array.from({ length: 1000 }, () => "y".repeat(1000))
    }
  };
  const started = performance.now();
  const result = analyzeBehavior(input);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `${elapsed.toFixed(0)} ms`);
  assert.ok(result.facts.otherHosts.length <= 50);
  assert.ok(result.facts.adVendors.length <= 50);
  for (const item of result.findings) assert.ok(item.params.vendors.length <= 12 && item.evidence.length <= 8);

  const hostStarted = performance.now();
  for (let index = 0; index < 2000; index += 1) {
    isConsentFrameworkHost(`${"a.".repeat(120)}cookielaw.org${index}`);
    siteFamilyOf(`${"-".repeat(250)}.${index}`);
  }
  assert.ok(performance.now() - hostStarted < 500);
});

test("every finding id has plain ko and en title, detail and action text", async () => {
  const keys = BEHAVIOR_FINDING_IDS.flatMap((id) => ["title", "detail", "action"].map((part) => `behaviorFinding_${id}_${part}`));
  keys.push(
    "behaviorFinding_tracking_after_reject_detail_cookies",
    "behaviorFact_adVendors",
    "behaviorFact_analyticsVendors",
    "behaviorFact_replayVendors",
    "behaviorFact_otherHosts",
    "behaviorFact_firstPartyHosts",
    "behaviorFact_firstPartyOnly",
    "behaviorFact_cookies",
    "behaviorFact_noObservation",
    "behaviorFact_noRefusalOption",
    "behaviorJurisdiction_optin",
    "behaviorJurisdiction_kr",
    "behaviorJurisdiction_other",
    "behaviorConsent_none",
    "behaviorConsent_banner",
    "behaviorConsent_frame",
    "behaviorConsent_choice_none",
    "behaviorConsent_choice_accepted",
    "behaviorConsent_choice_rejected",
    "behaviorConsent_choice_earlier",
    "behaviorHygiene_title",
    "behaviorHygiene_note",
    "behaviorHygiene_cookie_not_secure",
    "behaviorHygiene_cookie_samesite_none"
  );
  const hangul = /[가-힣]/;
  try {
    await setLocalePreference("ko");
    for (const key of keys) {
      const text = t(key);
      assert.notEqual(text, key, `ko ${key}`);
      assert.match(text, hangul, `ko ${key}`);
      assert.doesNotMatch(text, /확인하세요|검토하세요|점검하세요/, `ko ${key}`);
    }
    assert.equal(t("behaviorFinding_ad_vendors_detail", [2, "Meta Pixel, Kakao Pixel"]), "광고 회사 2곳(Meta Pixel, Kakao Pixel)에 방문 기록을 보내요");
    await setLocalePreference("en");
    for (const key of keys) {
      const text = t(key);
      assert.notEqual(text, key, `en ${key}`);
      assert.doesNotMatch(text, hangul, `en ${key}`);
    }
    assert.match(t("behaviorFinding_ad_vendors_detail", [2, "Meta Pixel, Kakao Pixel"]), /Meta Pixel, Kakao Pixel/);
  } finally {
    await setLocalePreference("auto");
  }
});

// --- Ad-cookie blocking (design 2026-12-06 §4) ------------------------------

test("adCookieDomains names the ad companies' registrable domains in first-seen order, never a protected one or the site's own", () => {
  const requests = [
    request("connect.facebook.net"),
    request({ host: "www.facebook.com", url: "https://www.facebook.com/tr" }),
    request("static.criteo.net"),
    request({ host: "www.google.com", url: "https://www.google.com/pagead/:segment" }),
    // Google Analytics' Google-signals endpoint: an analytics companion for the
    // verdict, but its cookies are DoubleClick's ad cookies.
    request("stats.g.doubleclick.net"),
    request({ host: "shop.example", url: "https://shop.example/static/app.js" }),
    request("connect.facebook.net")
  ];
  assert.deepEqual(adCookieDomains({ pageUrl: "https://shop.example/", requests }), [
    "facebook.net",
    "facebook.com",
    "criteo.net",
    "doubleclick.net"
  ]);

  // Logins, payments, captchas and CDNs are never blocked as a whole domain,
  // even when a rule of the user's own calls them advertising.
  assert.deepEqual(PROTECTED_COOKIE_DOMAINS, [
    "google.com", "gstatic.com", "recaptcha.net", "hcaptcha.com", "apple.com", "microsoft.com", "live.com",
    "kakao.com", "daum.net", "daumcdn.net", "kakaocdn.net", "naver.com", "kakaopay.com", "payco.com", "paypal.com",
    "stripe.com", "tosspayments.com",
    "inicis.com", "nicepay.co.kr", "kcp.co.kr", "cloudflare.com"
  ]);
  const everyAd = [{ vendor: "Everything", patterns: PROTECTED_COOKIE_DOMAINS, category: "advertising" }];
  assert.deepEqual(
    adCookieDomains({
      pageUrl: "https://shop.example/",
      requests: PROTECTED_COOKIE_DOMAINS.flatMap((domain) => [request(domain), request(`www.${domain}`)]),
      customVendorRules: everyAd
    }),
    []
  );
  // Ruling R-T5a: a dedicated ad host on a protected domain is blocked as
  // that host only ("*://*.<host>/*"), leaving the domain's logins alone.
  const hosts = adCookieDomains({
    pageUrl: "https://shop.example/",
    requests: PROTECTED_COOKIE_DOMAINS.map((domain) => request(`ads.${domain}`)),
    customVendorRules: everyAd
  });
  assert.equal(hosts.length, 16);
  assert.deepEqual(hosts.slice(0, 2), ["ads.google.com", "ads.gstatic.com"]);
  assert.equal(hosts.some((entry) => PROTECTED_COOKIE_DOMAINS.includes(entry)), false);

  // The page's own site family is the site talking to itself.
  const ownAds = [{ vendor: "Coupang Ads", patterns: ["coupangcdn.com", "coupang.com"], category: "advertising" }];
  assert.deepEqual(
    adCookieDomains({
      pageUrl: "https://www.coupang.com/vp/products/1",
      requests: [request("ads.coupangcdn.com"), request("www.coupang.com"), request("ad.daum.net")],
      customVendorRules: ownAds
    }),
    ["ad.daum.net"]
  );
  // The user's own rules add ad companies.
  assert.deepEqual(
    adCookieDomains({
      pageUrl: "https://shop.example/",
      requests: [request("pixel.adnetwork.example.com")],
      customVendorRules: [{ vendor: "Ad Network", patterns: ["adnetwork.example.com"], category: "advertising" }]
    }),
    ["example.com"]
  );
  // Analytics, replay and unknown hosts are not ad companies.
  assert.deepEqual(
    adCookieDomains({
      pageUrl: "https://shop.example/",
      requests: [request("www.google-analytics.com"), request("static.hotjar.com"), request("cdn.unknown-host.example.org")]
    }),
    []
  );
});

// Ruling R-T5a: Korean sites' usual ad tags live on protected domains
// (kakao.com, naver.com); their own ad hosts are blocked, never the domain.
test("adCookieDomains blocks Kakao's and Naver's ad hosts, not kakao.com or naver.com", () => {
  const requests = [
    request("bc.ds.kakao.com"),
    request("siape.veta.naver.com"),
    request("wcs.naver.net"),
    request("serv.ds.kakao.com"),
    request("bc.ds.kakao.com"),
    request("accounts.kakao.com"),
    request("nid.naver.com")
  ];
  const entries = adCookieDomains({ pageUrl: "https://www.myshop.co.kr/", requests });
  assert.deepEqual(entries, ["bc.ds.kakao.com", "siape.veta.naver.com", "serv.ds.kakao.com"]);
  for (const domain of ["kakao.com", "naver.com", "accounts.kakao.com", "nid.naver.com", "naver.net"]) {
    assert.equal(entries.includes(domain), false, domain);
  }
  // Kakao Pixel and Kakao AdFit, then Naver Ads: three companies.
  assert.equal(adCookieCompanyCount(entries), 3);
  // A page of Kakao's own family is Kakao talking to itself.
  assert.deepEqual(adCookieDomains({ pageUrl: "https://www.daum.net/", requests }), ["siape.veta.naver.com"]);
});

// Ruling R-FR1: Kakao's ad host on daum.net is blocked as that host, never
// all of daum.net, whose address search (postcode.map.daum.net) most Korean
// checkouts use; Daum's and Kakao's CDNs are protected the same way.
test("adCookieDomains blocks Daum's ad host, never daum.net, daumcdn.net or kakaocdn.net", () => {
  const custom = [{ vendor: "Kakao CDN ads", patterns: ["daumcdn.net", "kakaocdn.net"], category: "advertising" }];
  const entries = adCookieDomains({
    pageUrl: "https://www.myshop.co.kr/checkout",
    requests: [
      request("display.ad.daum.net"),
      request("postcode.map.daum.net"),
      request("t1.daumcdn.net"),
      request("k.kakaocdn.net"),
      request("daumcdn.net")
    ],
    customVendorRules: custom
  });
  assert.deepEqual(entries, ["display.ad.daum.net", "t1.daumcdn.net", "k.kakaocdn.net"]);
  for (const domain of ["daum.net", "daumcdn.net", "kakaocdn.net", "postcode.map.daum.net"]) {
    assert.equal(entries.includes(domain), false, domain);
  }
});

test("adCookieDomains keeps at most 16 domains and ignores hosts that cannot be a cookie rule", () => {
  // Cookie-sync endpoints (cm.<exchange>) no vendor rule knows count as ad companies.
  const requests = Array.from({ length: 24 }, (_, index) => request(`cm.exchange${index}.com`));
  const domains = adCookieDomains({ pageUrl: "https://shop.example/", requests });
  assert.equal(domains.length, 16);
  assert.deepEqual(domains.slice(0, 2), ["exchange0.com", "exchange1.com"]);

  const custom = [{ vendor: "Odd", patterns: ["203.0.113.9"], category: "advertising" }];
  assert.deepEqual(
    adCookieDomains({
      pageUrl: "https://shop.example/",
      requests: [request("203.0.113.9"), request({ host: "", url: "not a url" }), null, "connect.facebook.net", { host: 42 }],
      customVendorRules: custom
    }),
    []
  );
  for (const pageUrl of ["", "not a url", undefined]) {
    assert.deepEqual(adCookieDomains({ pageUrl, requests: [request("connect.facebook.net")] }), [], String(pageUrl));
  }
  assert.deepEqual(adCookieDomains({ pageUrl: "https://shop.example/", requests: "connect.facebook.net" }), []);
  assert.deepEqual(adCookieDomains(), []);
});

test("adCookieCompanyCount counts one company for each vendor, whatever its domains", () => {
  assert.equal(adCookieCompanyCount(["facebook.net", "facebook.com", "criteo.net", "doubleclick.net", "googlesyndication.com"]), 3);
  // Domains no rule knows count one each.
  assert.equal(adCookieCompanyCount(["exchange0.com", "exchange1.com", "criteo.com"]), 3);
  assert.equal(
    adCookieCompanyCount(["adnetwork.example.com", "adnetwork-cdn.example.net"], [
      { vendor: "Ad Network", patterns: ["adnetwork.example.com", "adnetwork-cdn.example.net"], category: "advertising" }
    ]),
    1
  );
  assert.equal(adCookieCompanyCount([]), 0);
  assert.equal(adCookieCompanyCount("facebook.net"), 0);
});
