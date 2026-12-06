import assert from "node:assert/strict";
import test from "node:test";
import { buildVerdict, levelScore, vendorsNamedInPolicy } from "../src/verdict.js";
import { setLocalePreference, t } from "../src/i18n.js";

function behavior(over = {}) {
  return {
    level: "low",
    jurisdiction: "kr",
    facts: { adVendors: [], analyticsVendors: [], replayVendors: [], otherHosts: [], firstPartyHosts: [], cookieCount: 0, trackingCookieCount: 0 },
    findings: [],
    consent: { present: false, cmp: null, rejectAvailable: null, choice: "none" },
    hygiene: [],
    ...over
  };
}
const adFinding = { id: "ad_vendors", severity: "medium", params: {} };
function adBehavior(vendors, over = {}) {
  return behavior({
    level: "medium",
    facts: { ...behavior().facts, adVendors: vendors },
    findings: [adFinding],
    ...over
  });
}
function policyResult(level, risks = [], over = {}) {
  return { ok: true, kind: "privacy", level, truncated: false, risks, positives: [], dataCategories: [], ...over };
}
const risk = (id, severity) => ({ id, severity, title: id, detail: "d", advice: "a", evidence: "e" });

test("Korean policy naming companies in Hangul names every vendor", () => {
  const r = vendorsNamedInPolicy(
    ["Kakao Pixel", "Naver Ads", "Meta Pixel", "Google Ads / DoubleClick"],
    "1. 개인정보 처리위탁\n수탁자: (주)카카오, 네이버(주), 구글 코리아, 메타 플랫폼스"
  );
  assert.deepEqual(r.unnamed, []);
});

test("ordinary words never name a vendor", () => {
  const r = vendorsNamedInPolicy(
    ["Microsoft Clarity", "Channel Talk / Channel.io", "Segment", "Index Exchange", "Amazon Web Services"],
    "we use a channel to contact; microsoft office; segment of users; index page; amazon"
  );
  assert.deepEqual(r.named, []);
});

test("Hangul particles match, look-alike words do not", () => {
  assert.deepEqual(vendorsNamedInPolicy(["Kakao Pixel"], "카카오에 위탁합니다").named, ["Kakao Pixel"]);
  assert.deepEqual(vendorsNamedInPolicy(["Naver Ads"], "네이버(주)는 수탁자입니다").named, ["Naver Ads"]);
  assert.deepEqual(vendorsNamedInPolicy(["Meta Pixel"], "메타데이터를 수집합니다").named, []);
  assert.deepEqual(vendorsNamedInPolicy(["Google Analytics"], "구글링으로 찾았습니다").named, []);
  assert.deepEqual(vendorsNamedInPolicy(["Microsoft Clarity"], "Microsoft Clarity 사용").named, ["Microsoft Clarity"]);
});

const POLICY_TEXT = "1. 처리위탁\n개인정보 처리를 위탁받는 업체는 다음과 같습니다. Meta 에 광고 목적으로 위탁합니다.\n";

test("policy names Meta only: Kakao Pixel unnamed, finding added with a processors section", () => {
  const v = buildVerdict({
    behavior: adBehavior(["Meta Pixel", "Kakao Pixel"]),
    policy: policyResult("low"),
    terms: { state: "not_found" },
    policyText: POLICY_TEXT
  });
  const policy = v.areas.find((a) => a.id === "policy");
  const fact = policy.facts.find((f) => f.key === "policyNamesVendors");
  assert.deepEqual(fact.params.unnamed, ["Kakao Pixel"]);
  assert.deepEqual(fact.params.named, ["Meta Pixel"]);
  const finding = policy.findings.find((f) => f.id === "contacted_ad_vendor_unnamed");
  assert.equal(finding.severity, "medium");
  assert.equal(policy.level, "medium");
});

test("no recipients section: fact but no finding", () => {
  const v = buildVerdict({
    behavior: adBehavior(["Meta Pixel", "Kakao Pixel"]),
    policy: policyResult("low"),
    terms: { state: "not_found" },
    policyText: "We use Meta for advertising."
  });
  const policy = v.areas[1];
  assert.deepEqual(policy.facts.find((f) => f.key === "policyNamesVendors").params.unnamed, ["Kakao Pixel"]);
  assert.equal(policy.findings.some((f) => f.id === "contacted_ad_vendor_unnamed"), false);
  assert.equal(policy.level, "low");
});

test("vendorsNamedInPolicy matches whole words case-insensitively", () => {
  const r = vendorsNamedInPolicy(["Meta Pixel", "Hotjar"], "we share with META and nothing else; metadata is fine");
  assert.deepEqual(r.named, ["Meta Pixel"]);
  assert.deepEqual(r.unnamed, ["Hotjar"]);
  assert.deepEqual(vendorsNamedInPolicy(["Meta Pixel"], "metadata only").named, []);
});

test("overall: worst ready area, ties prefer behavior", () => {
  const v = buildVerdict({
    behavior: adBehavior(["Meta Pixel"]),
    policy: policyResult("low"),
    terms: { state: "not_found" }
  });
  assert.deepEqual(v.overall, { level: "medium", areaId: "behavior", findingId: "ad_vendors" });
  assert.deepEqual(v.areas.map((a) => a.id), ["behavior", "policy", "terms"]);
  assert.equal(v.areas[2].state, "not_found");
  assert.equal(v.areas[2].level, "unknown");
});

test("overall unknown when nothing is ready", () => {
  const v = buildVerdict({
    behavior: behavior({ level: "unknown" }),
    policy: { state: "not_found" },
    terms: { ok: false, level: "unknown", kind: "terms" }
  });
  assert.equal(v.overall.level, "unknown");
  assert.equal(v.overall.areaId, null);
  assert.equal(v.areas[2].state, "not_policy");
});

test("policy high beats behavior medium; findingId is first high", () => {
  const v = buildVerdict({
    behavior: adBehavior(["Meta Pixel"]),
    policy: policyResult("high", [risk("sells_data", "high"), risk("x", "medium")]),
    terms: { state: "loading" }
  });
  assert.deepEqual(v.overall, { level: "high", areaId: "policy", findingId: "sells_data" });
});

// Spec §4: unveily blocks the ad companies' cookies on the site itself
// instead of sending the user to a browser-wide setting.
test("actions: ad vendors with no banner -> block_ad_cookies only, never the browser-wide setting", () => {
  const v = buildVerdict({ behavior: adBehavior(["Criteo"]), policy: policyResult("low"), terms: { state: "not_found" }, adCookiesBlockable: true });
  const ids = v.actions.map((a) => a.id);
  assert.deepEqual(ids, ["block_ad_cookies"]);
  assert.equal(ids.includes("block_third_party_cookies"), false);
  assert.equal(v.areas[0].adCookiesBlockable, true);
  // Without ad companies there is nothing to block.
  const none = buildVerdict({ behavior: behavior(), policy: policyResult("low"), terms: { state: "not_found" }, adCookiesBlockable: false });
  assert.equal(none.actions.some((a) => a.id === "block_ad_cookies" || a.id === "block_third_party_cookies"), false);
});

// Ruling R-T5a (b): ad companies seen but none the site-level block can take
// (or nobody said): no dead-end button, the browser setting still works.
test("actions: ad vendors with nothing blockable on the site -> the browser setting", () => {
  for (const extra of [{ adCookiesBlockable: false }, {}]) {
    const v = buildVerdict({ behavior: adBehavior(["Kakao Pixel"]), policy: policyResult("low"), terms: { state: "not_found" }, ...extra });
    assert.deepEqual(v.actions.map((a) => a.id), ["block_third_party_cookies"], JSON.stringify(extra));
    assert.equal(v.areas[0].adCookiesBlockable, false);
  }
});

test("actions: banner with no choice adds reject_in_banner first; behavioral_ads and terms high", () => {
  const v = buildVerdict({
    behavior: adBehavior(["Meta Pixel"], { consent: { present: true, cmp: null, rejectAvailable: true, choice: "none" } }),
    policy: policyResult("medium", [risk("behavioral_ads", "medium")]),
    terms: policyResult("high", [risk("arbitration", "high")], { kind: "terms" }),
    adCookiesBlockable: true
  });
  assert.deepEqual(v.actions.map((a) => a.id), [
    "reject_in_banner",
    "block_ad_cookies",
    "turn_off_personalized_ads",
    "read_terms_clause"
  ]);
  assert.equal(v.actions[3].params.findingId, "arbitration");
});

test("overall low -> nothing_needed", () => {
  const v = buildVerdict({ behavior: behavior(), policy: policyResult("low"), terms: { state: "not_found" } });
  assert.equal(v.overall.level, "low");
  assert.deepEqual(v.actions.map((a) => a.id), ["nothing_needed"]);
});

test("levelScore", () => {
  assert.equal(levelScore("low"), 15);
  assert.equal(levelScore("medium"), 50);
  assert.equal(levelScore("high"), 85);
  assert.equal(levelScore("unknown"), null);
});

test("truncated policy/terms adds analysisTruncated fact (R9)", () => {
  const v = buildVerdict({
    behavior: behavior(),
    policy: policyResult("low", [], { truncated: true }),
    terms: policyResult("low", [], { kind: "terms" })
  });
  assert.ok(v.areas[1].facts.some((f) => f.key === "analysisTruncated"));
  assert.equal(v.areas[2].facts.some((f) => f.key === "analysisTruncated"), false);
});

test("earlier consent choice adds behavior fact (R21)", () => {
  const v = buildVerdict({
    behavior: behavior({ consent: { present: false, cmp: null, rejectAvailable: null, choice: "earlier" } }),
    policy: { state: "not_found" },
    terms: { state: "not_found" }
  });
  assert.ok(v.areas[0].facts.some((f) => f.key === "behaviorConsent_choice_earlier"));
});

// Spec §5: a banner without a refusal, where that is no violation, is a fact
// line only: the behavior level stays what behavior.js said.
test("a banner without a refusal option adds a behavior fact and keeps the level", () => {
  const consent = { present: true, cmp: null, rejectAvailable: false, choice: "none", noRefusalOption: true };
  const v = buildVerdict({
    behavior: adBehavior(["Meta Pixel"], { consent }),
    policy: { state: "not_found" },
    terms: { state: "not_found" }
  });
  assert.ok(v.areas[0].facts.some((f) => f.key === "behaviorFact_noRefusalOption"));
  assert.equal(v.areas[0].level, "medium");
  assert.equal(v.overall.level, "medium");
  const without = buildVerdict({ behavior: adBehavior(["Meta Pixel"]), policy: { state: "not_found" }, terms: { state: "not_found" } });
  assert.equal(without.areas[0].facts.some((f) => f.key === "behaviorFact_noRefusalOption"), false);
});

test("unreadable area keeps url and code", () => {
  const v = buildVerdict({
    behavior: behavior(),
    policy: { state: "unreadable", url: "https://example.com/privacy", code: "REDIRECTED" },
    terms: { state: "not_found" }
  });
  assert.equal(v.areas[1].state, "unreadable");
  assert.equal(v.areas[1].url, "https://example.com/privacy");
  assert.equal(v.areas[1].code, "REDIRECTED");
  assert.equal(v.areas[1].level, "unknown");
});

test("new strings exist in both locales", () => {
  const keys = [
    "verdictArea_behavior", "verdictArea_policy", "verdictArea_terms",
    "verdictState_not_found", "verdictState_unreadable", "verdictState_loading", "verdictState_not_policy",
    "verdictAction_reject_in_banner", "verdictAction_block_ad_cookies", "verdictAction_block_third_party_cookies",
    "verdictAction_turn_off_personalized_ads", "verdictAction_read_terms_clause", "verdictAction_nothing_needed",
    "verdictFinding_contacted_ad_vendor_unnamed_title", "verdictFinding_contacted_ad_vendor_unnamed_detail", "verdictFinding_contacted_ad_vendor_unnamed_action",
    "verdictFact_policyNamesVendors"
  ];
  for (const locale of ["ko", "en"]) {
    setLocalePreference(locale);
    for (const key of keys) assert.notEqual(t(key), key, `${locale}:${key}`);
  }
  setLocalePreference("ko");
  assert.equal(t("verdictAction_nothing_needed"), "따로 하실 일은 없어요");
});

test("a judged document area keeps the address of the document it judged (R28)", () => {
  const v = buildVerdict({
    behavior: behavior(),
    policy: policyResult("low", [], { url: "https://example.com/privacy" }),
    terms: policyResult("low", [], { kind: "terms" })
  });
  assert.equal(v.areas[1].url, "https://example.com/privacy");
  assert.equal(Object.hasOwn(v.areas[2], "url"), false);
});

test("Korean policies name vendors glued to 등, 만, 이며, 이다, 입니다 and 로부터", () => {
  for (const text of ["수탁자: 메타등", "카카오만 이용합니다", "구글이며 광고를 위탁합니다", "수탁자는 크리테오이다", "수탁자는 데이블입니다", "카카오로부터 받은 정보"]) {
    assert.equal(vendorsNamedInPolicy(["Meta Pixel", "Kakao Pixel", "Google Ads / DoubleClick", "Criteo", "Dable"], text).named.length, 1, text);
  }
  assert.deepEqual(vendorsNamedInPolicy(["Meta Pixel"], "메타등급").named, []);
});

test("ad vendors a policy names by their common or Korean name are named", () => {
  assert.deepEqual(vendorsNamedInPolicy(["Pinterest Tag"], "We share data with Pinterest for ads.").named, ["Pinterest Tag"]);
  assert.deepEqual(vendorsNamedInPolicy(["Pinterest Tag"], "수탁자: 핀터레스트").named, ["Pinterest Tag"]);
  assert.deepEqual(vendorsNamedInPolicy(["Moloco"], "수탁자: 몰로코").named, ["Moloco"]);
  assert.deepEqual(vendorsNamedInPolicy(["RTB House"], "수탁자: RTB하우스, RTBHouse").named, ["RTB House"]);
});

test("a visit that reached only the site's own servers reads low and says so", () => {
  const v = buildVerdict({
    behavior: behavior({ facts: { ...behavior().facts, firstPartyHosts: ["ssl.pstatic.net", "lcs.naver.com"] } }),
    policy: { state: "not_found" },
    terms: { state: "not_found" }
  });
  assert.equal(v.areas[0].level, "low");
  assert.ok(v.areas[0].facts.some((f) => f.key === "behaviorFact_firstPartyOnly"), JSON.stringify(v.areas[0].facts));
  const mixed = buildVerdict({
    behavior: behavior({ facts: { ...behavior().facts, firstPartyHosts: ["a.example.com"], otherHosts: ["fonts.gstatic.com"] } }),
    policy: { state: "not_found" },
    terms: { state: "not_found" }
  });
  assert.equal(mixed.areas[0].facts.some((f) => f.key === "behaviorFact_firstPartyOnly"), false);
});
