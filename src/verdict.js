// Combines the behavior, privacy-policy and terms judgments into one verdict.
// Pure: only ids and params, never user-visible text (text comes from t() at
// render time).
import { extractPolicySections } from "./analyzer.js";
import { VENDOR_RULES } from "./vendorRules.js";

const AREA_IDS = Object.freeze(["behavior", "policy", "terms"]);
const SCORES = Object.freeze({ low: 15, medium: 50, high: 85 });
const RANK = Object.freeze({ low: 1, medium: 2, high: 3 });
const MAX_POLICY_TEXT = 120_000;
const RECIPIENT_SECTION_IDS = new Set(["processors"]);
const GENERIC_COMPANY_WORDS = new Set(["ads", "pixel", "login", "sdk", "analytics", "tag", "the"]);

export function levelScore(level) {
  return SCORES[level] ?? null;
}

function normalizeLevel(level) {
  return level in RANK ? level : "unknown";
}

function escapeForWords(text) {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

// Names a policy may use for a contacted vendor: its display name, the parts
// of it split on "/" and the company name (its first word).
function vendorNames(displayName) {
  const names = new Set();
  const add = (value) => {
    const name = escapeForWords(String(value || ""));
    if (name.length >= 2) names.add(name);
  };
  add(displayName);
  const rule = VENDOR_RULES.find((item) => item.vendor === displayName);
  const full = rule?.vendor || displayName;
  for (const part of String(full).split("/")) {
    add(part);
    const company = part.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}]/gu, "");
    if (company && !GENERIC_COMPANY_WORDS.has(company.toLowerCase())) add(company);
  }
  return [...names];
}

function isWordChar(ch) {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
}

// Whole-word search without regexes: both neighbours must not be word chars.
// Hangul particles (Meta를) attach to the name, so a Hangul neighbour is allowed
// when the name itself ends in a non-Hangul character.
function containsWholeWord(haystack, needle) {
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = haystack[at - 1];
    const after = haystack[at + needle.length];
    const hangulAfter = after !== undefined && /[가-힣]/u.test(after);
    if (!isWordChar(before) && (!isWordChar(after) || hangulAfter)) return true;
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

function behaviorArea(behavior) {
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
  if (behavior.consent?.choice === "earlier") facts.push({ key: "behaviorConsent_choice_earlier" });
  return {
    id: "behavior",
    level,
    state: level === "unknown" ? "not_found" : "ready",
    jurisdiction: behavior.jurisdiction,
    facts,
    findings: (behavior.findings || []).map((item) => ({ ...item, params: item.params || {} })),
    positives: []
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

function buildActions(areas, behavior, overallLevel) {
  const actions = [];
  const hasAds = (behavior?.facts?.adVendors || []).length > 0;
  if (hasAds && behavior.consent?.present && behavior.consent.choice === "none") actions.push({ id: "reject_in_banner", params: {} });
  if (hasAds) actions.push({ id: "block_third_party_cookies", params: {} });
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

export function buildVerdict({ behavior, policy, terms, policyText = "" } = {}) {
  const areas = [
    behaviorArea(behavior),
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

  return { overall, areas, actions: buildActions(areas, behavior, overall.level) };
}

export { AREA_IDS };
