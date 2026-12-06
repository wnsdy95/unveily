// Combines the behavior, privacy-policy and terms judgments into one verdict.
// Pure: only ids and params, never user-visible text (text comes from t() at
// render time).
import { extractPolicySections } from "./analyzer.js";

const AREA_IDS = Object.freeze(["behavior", "policy", "terms"]);
const SCORES = Object.freeze({ low: 15, medium: 50, high: 85 });
const RANK = Object.freeze({ low: 1, medium: 2, high: 3 });
const MAX_POLICY_TEXT = 120_000;
const RECIPIENT_SECTION_IDS = new Set(["processors"]);

// Distinctive names a policy would use for a contacted vendor, keyed by the
// display name in vendorRules.js. Latin and Hangul. Never ordinary words
// (channel, index, segment, bare microsoft). Vendors without an entry match on
// their full display name only.
const ORDINARY_WORD_NAMES = new Set(["Segment"]);
const VENDOR_ALIASES = Object.freeze({
  "Google Analytics": ["google", "구글", "google llc", "구글 llc"],
  "Google Ads / DoubleClick": ["google", "구글", "google llc", "doubleclick", "더블클릭"],
  "Meta Pixel": ["meta", "meta platforms", "facebook", "메타", "메타 플랫폼스", "페이스북"],
  Hotjar: ["hotjar ltd", "핫자"],
  "Amplitude": ["amplitude, inc", "앰플리튜드"],
  Mixpanel: ["믹스패널"],
  "Kakao Pixel": ["kakao", "kakao corp", "카카오", "(주)카카오"],
  "Kakao AdFit": ["kakao", "kakao corp", "카카오", "애드핏"],
  "Kakao Tiara": ["kakao", "kakao corp", "카카오"],
  "Kakao Login / Kakao SDK": ["kakao", "kakao corp", "카카오"],
  "Naver Analytics": ["naver", "naver corp", "네이버"],
  "Naver Ads": ["naver", "naver corp", "네이버"],
  Dable: ["데이블"],
  Criteo: ["크리테오"],
  "Mobon / Enliple": ["mobon", "enliple", "모비온", "엔리플"],
  Airbridge: ["ab180", "에어브릿지", "에어브리지", "에이비일팔공"],
  "Microsoft Clarity": ["clarity", "클래리티", "클라리티"],
  "Microsoft Advertising": ["bing ads", "microsoft advertising", "마이크로소프트 광고"],
  "Amazon Ads": ["amazon ads", "아마존 광고", "아마존"],
  "TikTok Pixel": ["tiktok", "틱톡", "bytedance", "바이트댄스"],
  "LinkedIn Insight Tag": ["linkedin", "링크드인"],
  "X Pixel / Twitter Pixel": ["twitter", "트위터", "x corp"],
  "Channel Talk / Channel.io": ["channel talk", "channel.io", "channel corp", "채널톡", "채널코퍼레이션"],
  Segment: ["twilio segment", "segment.io", "segment.com"],
  Sentry: ["functional software", "sentry.io"],
  Braze: ["브레이즈"],
  "Karrot Pixel": ["karrot", "당근", "당근마켓"],
  WiderPlanet: ["와이더플래닛"],
  Taboola: ["타불라"],
  Outbrain: ["아웃브레인"],
  "Pinterest Tag": ["pinterest", "핀터레스트"],
  Moloco: ["몰로코"],
  "RTB House": ["rtbhouse", "rtb하우스", "알티비하우스"]
});


export function levelScore(level) {
  return SCORES[level] ?? null;
}

function normalizeLevel(level) {
  return level in RANK ? level : "unknown";
}

function escapeForWords(text) {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function vendorNames(displayName) {
  const names = new Set();
  const add = (value) => {
    const name = escapeForWords(String(value || ""));
    if (name.length >= 2) names.add(name);
  };
  const aliases = VENDOR_ALIASES[displayName];
  if (!aliases) add(displayName);
  else {
    // The display name still counts unless it is an ordinary word.
    if (displayName.includes(" ") || !ORDINARY_WORD_NAMES.has(displayName)) add(displayName);
    for (const alias of aliases) add(alias);
  }
  return [...names];
}

function isWordChar(ch) {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
}

// Particles and endings a name can carry glued on (카카오에, 메타등, 데이블입니다).
const PARTICLES = [
  "에서", "으로", "에게", "에는", "에도", "은", "는", "이", "가", "을", "를", "와", "과", "의", "로", "도", "에", "및",
  "등", "만", "이며", "이다", "입니다", "으로부터", "로부터", "에서는", "과의", "와의"
];

function isHangul(ch) {
  return ch !== undefined && /[가-힣]/u.test(ch);
}

// A Hangul run right after the name is allowed only when it is a particle
// (카카오에, 메타를) so 메타데이터 and 구글링 do not match.
function particleEndsWord(haystack, index) {
  if (!isHangul(haystack[index])) return true;
  return PARTICLES.some((p) => haystack.startsWith(p, index) && !isHangul(haystack[index + p.length]));
}

// Whole-word search without regexes.
function containsWholeWord(haystack, needle) {
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = haystack[at - 1];
    const end = at + needle.length;
    const after = haystack[end];
    if (!isWordChar(before) && (!isWordChar(after) || particleEndsWord(haystack, end) && (isHangul(after) || !isWordChar(after)))) return true;
    from = at + 1;
  }
  return false;
}

export function vendorsNamedInPolicy(adVendors, policyText = "") {
  const text = String(policyText || "").slice(0, MAX_POLICY_TEXT).toLowerCase();
  const named = [];
  const unnamed = [];
  for (const vendor of adVendors || []) {
    const hit = vendorNames(vendor).some((name) => containsWholeWord(text, name));
    (hit ? named : unnamed).push(vendor);
  }
  return { named, unnamed };
}

// `adCookiesBlockable`: the popup found ad-cookie entries the site-level
// block can take (behavior.js adCookieDomains). Without them the ad findings
// keep the browser-setting advice (ruling R-T5a).
function behaviorArea(behavior, adCookiesBlockable = false) {
  if (!behavior || typeof behavior !== "object" || !behavior.level) {
    return { id: "behavior", level: "unknown", state: "loading", facts: [], findings: [], positives: [] };
  }
  const level = normalizeLevel(behavior.level);
  const facts = [];
  const f = behavior.facts || {};
  facts.push({ key: "behaviorFact_cookies", params: { total: f.cookieCount || 0, tracking: f.trackingCookieCount || 0 } });
  for (const key of ["adVendors", "analyticsVendors", "replayVendors"]) {
    if (f[key]?.length) facts.push({ key, params: { vendors: f[key] } });
  }
  // Design §2: first party only is a low fact of its own.
  const thirdParty = ["adVendors", "analyticsVendors", "replayVendors", "otherHosts"].some((key) => f[key]?.length);
  if (f.firstPartyHosts?.length && !thirdParty) facts.push({ key: "behaviorFact_firstPartyOnly" });
  if (behavior.consent?.choice === "earlier") facts.push({ key: "behaviorConsent_choice_earlier" });
  if (behavior.consent?.noRefusalOption === true) facts.push({ key: "behaviorFact_noRefusalOption" });
  return {
    id: "behavior",
    level,
    state: level === "unknown" ? "not_found" : "ready",
    jurisdiction: behavior.jurisdiction,
    facts,
    findings: (behavior.findings || []).map((item) => ({ ...item, params: item.params || {} })),
    positives: [],
    adCookiesBlockable: adCookiesBlockable === true
  };
}

function documentArea(id, input, extra) {
  const base = { id, level: "unknown", facts: [], findings: [], positives: [] };
  if (!input) return { ...base, state: "not_found" };
  if (input.state) {
    const state = ["not_found", "unreadable", "loading"].includes(input.state) ? input.state : "not_found";
    const area = { ...base, state };
    if (input.url !== undefined) area.url = input.url;
    if (input.code !== undefined) area.code = input.code;
    if (input.discovering === true) area.discovering = true;
    if (input.searched === true) area.searched = true;
    return area;
  }
  const level = normalizeLevel(input.level);
  if (input.ok === false || level === "unknown") return { ...base, state: "not_policy" };

  const area = {
    ...base,
    level,
    state: "ready",
    findings: (input.risks || []).map((risk) => ({
      id: risk.id,
      severity: risk.severity,
      params: risk.params || {},
      title: risk.title,
      detail: risk.detail,
      advice: risk.advice,
      evidence: risk.evidence
    })),
    positives: (input.positives || []).map((item) => ({ id: item.id, title: item.title })),
    facts: []
  };
  if (typeof input.url === "string" && input.url) area.url = input.url;
  if (typeof input.via === "string" && input.via) area.via = input.via;
  const items = (input.dataCategories || []).filter((item) => item.matched !== false);
  if (items.length) {
    area.facts.push({
      key: "dataCategories",
      params: { count: items.length, sensitive: items.filter((item) => item.sensitive).length }
    });
  }
  if (input.truncated === true) area.facts.push({ key: "analysisTruncated" });
  extra?.(area);
  return area;
}

function addVendorNaming(area, behavior, policyText) {
  const adVendors = behavior?.facts?.adVendors || [];
  if (adVendors.length === 0) return;
  const text = String(policyText || "").slice(0, MAX_POLICY_TEXT);
  const { named, unnamed } = vendorsNamedInPolicy(adVendors, text);
  area.facts.push({ key: "policyNamesVendors", params: { named, unnamed } });
  if (unnamed.length === 0) return;
  const hasRecipients = extractPolicySections(text).some((s) => RECIPIENT_SECTION_IDS.has(s.id) && s.found);
  if (!hasRecipients) return;
  area.findings.push({ id: "contacted_ad_vendor_unnamed", severity: "medium", params: { unnamed }, evidence: "" });
  if (RANK[area.level] < RANK.medium) area.level = "medium";
}

function firstFinding(area) {
  return area.findings.find((f) => f.severity === "high") || area.findings.find((f) => f.severity === "medium") || null;
}

function buildActions(areas, behavior, overallLevel, adCookiesBlockable = false) {
  const actions = [];
  const hasAds = (behavior?.facts?.adVendors || []).length > 0;
  if (hasAds && behavior.consent?.present && behavior.consent.choice === "none") actions.push({ id: "reject_in_banner", params: {} });
  // Spec §4: the ad companies' cookies are blocked on this site itself rather
  // than through a browser-wide setting that breaks logins everywhere. Ruling
  // R-T5a: when nothing seen can be blocked on the site (or the caller does
  // not say), the browser setting is the advice that still works.
  if (hasAds) actions.push({ id: adCookiesBlockable === true ? "block_ad_cookies" : "block_third_party_cookies", params: {} });
  const policy = areas[1];
  if (policy.state === "ready" && policy.findings.some((f) => f.id === "behavioral_ads")) {
    actions.push({ id: "turn_off_personalized_ads", params: {} });
  }
  const terms = areas[2];
  const clause = terms.state === "ready" ? terms.findings.find((f) => f.severity === "high") : null;
  if (clause) actions.push({ id: "read_terms_clause", params: { findingId: clause.id } });
  if (overallLevel === "low") actions.push({ id: "nothing_needed", params: {} });
  return actions;
}

export function buildVerdict({ behavior, policy, terms, policyText = "", adCookiesBlockable = false } = {}) {
  const areas = [
    behaviorArea(behavior, adCookiesBlockable),
    documentArea("policy", policy, (area) => addVendorNaming(area, behavior, policyText)),
    documentArea("terms", terms)
  ];

  let top = null;
  for (const area of areas) {
    if (area.state !== "ready") continue;
    if (!top || RANK[area.level] > RANK[top.level]) top = area;
  }
  const overall = top
    ? { level: top.level, areaId: top.id, findingId: firstFinding(top)?.id ?? null }
    : { level: "unknown", areaId: null, findingId: null };

  return { overall, areas, actions: buildActions(areas, behavior, overall.level, adCookiesBlockable) };
}

export { AREA_IDS };
