// Behavior judgment: what the page did (requests, cookies, consent UI), judged
// on its own. It never reads page or policy text: whether a policy names a
// vendor is a policy-area question (verdict.js). Inputs are the extension's
// value-free observations (GET_NETWORK_ACTIVITY and GET_PAGE_TEXT's consent);
// all strings in them come from websites and are treated as untrusted.
import { registrableDomain } from "./publicSuffixRules.js";
import { siteFamilyOf } from "./siteFamilies.js";
import { classifyVendorHost } from "./vendorRules.js";

const MAX_REQUESTS = 5000;
const MAX_COOKIES = 1000;
const MAX_CUSTOM_RULES = 100;
const MAX_CONTAINERS = 8;
const MAX_BUTTONS = 32;
const MAX_LABEL_CHARS = 300;
const MAX_TOGGLES = 40;
const MAX_CMP_FRAMES = 8;
const MAX_HOST_CHARS = 253;
const MAX_URL_CHARS = 2048;
const MAX_SITE_LABELS = 10;
const MAX_FACT_ITEMS = 50;
const MAX_NAMED_VENDORS = 12;
const MAX_EVIDENCE = 8;
const MAX_HYGIENE_EXAMPLES = 8;
// A request this close to the consent click may belong to either side of it.
const CHOICE_AMBIGUITY_MS = 1000;
const MANY_VENDORS = 4;

export const BEHAVIOR_FINDING_IDS = Object.freeze([
  "tracking_after_reject",
  "ads_before_choice_optin",
  "no_reject_option_optin",
  "many_ad_vendors",
  "ad_vendors",
  "session_replay"
]);

const SEVERITY = Object.freeze({
  tracking_after_reject: "high",
  ads_before_choice_optin: "high",
  no_reject_option_optin: "high",
  many_ad_vendors: "high",
  ad_vendors: "medium",
  session_replay: "medium"
});

// Consent-management platforms. Their hosts mean a consent UI is on the page
// even when it renders inside an iframe the content script cannot read.
export const CONSENT_FRAMEWORK_HOSTS = Object.freeze(
  [
    ["privacy-mgmt.com", "Sourcepoint"],
    ["sp-prod.net", "Sourcepoint"],
    ["cookielaw.org", "OneTrust"],
    ["onetrust.com", "OneTrust"],
    ["cookiebot.com", "Cookiebot"],
    ["privacy-center.org", "Didomi"],
    ["quantcast.mgr.consensu.org", "Quantcast"],
    ["trustarc.com", "TrustArc"]
  ].map((entry) => Object.freeze(entry))
);
const CONSENT_FRAMEWORK_NAMES = new Set(CONSENT_FRAMEWORK_HOSTS.map(([, name]) => name));

// EU and EEA country TLDs, the UK, Switzerland and .eu: consent before tracking.
const OPT_IN_TLDS = new Set([
  "at", "be", "bg", "hr", "cy", "cz", "dk", "ee", "fi", "fr", "de", "gr", "hu", "ie", "it",
  "lv", "lt", "lu", "mt", "nl", "pl", "pt", "ro", "sk", "si", "es", "se",
  "is", "li", "no",
  "uk", "gb", "ch", "eu"
]);

// Endpoints an analytics tag calls by itself. They are reported with that tag:
// counting them as a separate ad vendor would make every site that only uses
// Google Analytics (with Google signals) or Naver Analytics (wcslog.js loads
// the NAC ad-identifier synchronizer) look like an ad-tracking site.
const ANALYTICS_COMPANION_HOSTS = new Map([
  ["stats.g.doubleclick.net", "Google Analytics"],
  ["nam.veta.naver.com", "Naver Analytics"]
]);

// First labels of cookie-sync endpoints (cm.<exchange>, sync.<exchange>, ...).
// Only consulted for hosts no vendor rule knows.
const COOKIE_SYNC_LABELS = new Set([
  "cm",
  "cm-exchange",
  "sync",
  "usersync",
  "user-sync",
  "cookiesync",
  "cookie-sync",
  "idsync",
  "id-sync"
]);

const REJECT_CHOICE_KINDS = new Set(["reject_all", "necessary_only", "reject", "rejected"]);
const ACCEPT_CHOICE_KINDS = new Set(["accept_all", "accept", "accepted"]);
const SAVE_CHOICE_KINDS = new Set(["save_preferences", "save_choices"]);

// Consent button vocabulary, checked in this order: reject, then preferences,
// then accept, so "Do not accept" and "Manage consent" are not acceptance.
// Plain substring checks: button text comes from websites.
const REJECT_PHRASES = [
  "reject", "decline", "deny", "refuse", "disagree", "do not accept", "don't accept", "not accept",
  "without accepting", "do not consent", "don't consent", "not consent", "do not agree", "don't agree",
  "do not allow", "don't allow", "necessary only", "only necessary", "necessary cookies only",
  "essential only", "only essential", "essential cookies only", "required only", "only required",
  "opt out", "opt-out",
  "ablehnen", "nicht zustimmen", "nicht akzeptieren", "nur notwendige", "nur erforderliche", "nur essenzielle", "verweigern",
  "refuser", "sans accepter", "je refuse",
  "rechazar", "no aceptar", "rifiuta", "non accett", "weigeren", "afwijzen", "niet accepteren", "alleen noodzakelijke",
  "rejeitar", "recusar", "odrzuć", "odrzuc", "avvisa", "afvis", "avvis", "hylkää",
  "거부", "거절", "동의하지 않", "미동의", "비동의", "허용하지 않", "수락하지 않", "필수만", "필수 쿠키만"
];
const PREFERENCE_PHRASES = [
  "setting", "preference", "manage", "custom", "option", "select", "choose", "details",
  "einstellung", "anpassen", "verwalten", "auswahl",
  "paramètre", "paramétrer", "personnaliser", "préférence", "gérer",
  "configurar", "preferencias", "gestionar", "ajustes", "personalizza", "gestisci", "impostazioni", "preferenze",
  "instellingen", "aanpassen", "voorkeuren", "beheren",
  "설정", "관리", "선택", "맞춤", "변경"
];
const ACCEPT_PHRASES = [
  "accept", "agree", "allow", "consent",
  "akzeptieren", "zustimmen", "einverstanden", "annehmen", "erlauben",
  "accepter", "j'accepte", "autoriser", "aceptar", "accetta", "accetto", "consenti",
  "accepteren", "akkoord", "toestaan", "aceitar", "concordo", "akceptuj", "zgadzam",
  "acceptera", "godkänn", "tillåt", "tillad", "godta",
  "동의", "허용", "수락"
];
// Notice-style banners whose only button acknowledges tracking.
const NOTICE_LABELS = new Set(["ok", "okay", "got it", "i understand", "understood", "verstanden", "d'accord", "확인"]);

// Toggles that cover tracking purposes in a saved-preferences choice.
const TRACKING_TOGGLE_WORDS = [
  "analytic", "advertis", "marketing", "tracking", "targeting", "statistic", "personali", "performance",
  "statistik", "werbung", "publicit", "mesure d'audience", "광고", "분석", "마케팅", "추적", "통계", "맞춤"
];

const TRACKING_KINDS = new Set(["ad", "analytics", "replay"]);

function text(value, maxChars) {
  return typeof value === "string" ? value.slice(0, maxChars) : "";
}

function normalizeHost(value) {
  const raw = text(value, MAX_HOST_CHARS + 8).trim().toLowerCase();
  let start = 0;
  let end = raw.length;
  while (start < end && raw[start] === ".") start += 1;
  while (end > start && raw[end - 1] === ".") end -= 1;
  const host = raw.slice(start, end);
  if (!host || host.length > MAX_HOST_CHARS || !/^[a-z0-9_.:[\]-]+$/.test(host)) return "";
  return host;
}

function hostFromUrl(value) {
  const url = text(value, MAX_URL_CHARS);
  if (!url) return "";
  try {
    return normalizeHost(new URL(url).hostname);
  } catch {
    return "";
  }
}

function pageParts(pageUrl) {
  const url = text(pageUrl, MAX_URL_CHARS);
  try {
    const parsed = new URL(url);
    return { host: normalizeHost(parsed.hostname), insecure: parsed.protocol === "http:" };
  } catch {
    return { host: normalizeHost(url), insecure: false };
  }
}

// Registrable domain of a host. Only the last labels can matter to the public
// suffix list, so an absurdly deep host is cut before the lookup.
function siteOfHost(host) {
  const labels = host.split(".");
  const tail = labels.length > MAX_SITE_LABELS ? labels.slice(-MAX_SITE_LABELS).join(".") : host;
  return registrableDomain(tail) || tail;
}

function familyOfHost(host) {
  return host ? siteFamilyOf(siteOfHost(host)) : "";
}

export function isConsentFrameworkHost(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return null;
  for (const [domain, name] of CONSENT_FRAMEWORK_HOSTS) {
    if (normalized === domain || normalized.endsWith(`.${domain}`)) return name;
  }
  return null;
}

export function siteJurisdiction({ pageUrl, pageLanguage, consentFrameworkPresent } = {}) {
  const { host } = pageParts(pageUrl);
  const tld = host.slice(host.lastIndexOf(".") + 1);
  const language = text(pageLanguage, 35).trim().toLowerCase();
  if (tld === "kr" || language === "ko" || language.startsWith("ko-") || language.startsWith("ko_")) return "kr";
  if (host.includes(".") && OPT_IN_TLDS.has(tld)) return "optin";
  if (consentFrameworkPresent) return "optin";
  return "other";
}

// Moved from analyzer.js (which imports it from here): cookie names of common
// analytics and advertising scripts.
export function isTrackingCookieName(value) {
  const name = String(value || "").toLowerCase();
  return /^(?:_?ga(?:_[a-z0-9_-]{1,128})?|_?gid|_?gat(?:_[a-z0-9_-]{1,128})?|_?gac(?:_[a-z0-9_-]{1,128})?|_?fbp|_?fbc|_?gcl(?:_[a-z0-9_-]{1,128})?|__utm[a-z]+|amp_token|ajs(?:_[a-z0-9_-]{1,128})?|amplitude(?:_[a-z0-9_-]{1,128})?|mixpanel(?:_[a-z0-9_-]{1,128})?|mp_[a-z0-9_-]{1,128}_mixpanel|visitor(?:_[a-z0-9_-]{1,128})?|track(?:er|ing)?(?:_[a-z0-9_-]{1,128})?)$/.test(
    name.slice(0, 256)
  );
}

function toTimestamp(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.slice(0, 64));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizeLabel(value) {
  return text(value, MAX_LABEL_CHARS).toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ").trim();
}

function consentButtonKind(label) {
  const normalized = normalizeLabel(label);
  if (!normalized) return "other";
  if (REJECT_PHRASES.some((phrase) => normalized.includes(phrase))) return "reject";
  if (PREFERENCE_PHRASES.some((phrase) => normalized.includes(phrase))) return "preferences";
  if (NOTICE_LABELS.has(normalized) || ACCEPT_PHRASES.some((phrase) => normalized.includes(phrase))) return "accept";
  return "other";
}

function readBanner(consent) {
  const containers = Array.isArray(consent.containers) ? consent.containers.slice(0, MAX_CONTAINERS) : [];
  let buttons = 0;
  let accept = false;
  let reject = false;
  for (const container of containers) {
    if (!container || typeof container !== "object") continue;
    const labels = Array.isArray(container.buttons) ? container.buttons.slice(0, MAX_BUTTONS) : [];
    for (const label of labels) {
      const kind = consentButtonKind(label);
      if (kind === "other") continue;
      buttons += 1;
      if (kind === "accept") accept = true;
      if (kind === "reject") reject = true;
    }
  }
  return {
    detected: consent.detected === true || containers.length > 0 || Boolean(toTimestamp(consent.detectedAt)),
    choiceButtonsVisible: buttons > 0,
    acceptAvailable: accept,
    rejectAvailable: reject
  };
}

function togglesRejectTracking(toggles) {
  const list = Array.isArray(toggles) ? toggles.slice(0, MAX_TOGGLES) : [];
  const tracking = list.filter((toggle) => {
    if (!toggle || typeof toggle !== "object") return false;
    const descriptor = `${text(toggle.label, 200)} ${text(toggle.name, 100)} ${text(toggle.id, 100)}`.toLowerCase();
    return TRACKING_TOGGLE_WORDS.some((word) => descriptor.includes(word));
  });
  return tracking.length > 0 && tracking.every((toggle) => toggle.checked !== true);
}

function readChoice(consent) {
  const raw = consent.choice;
  const record = raw && typeof raw === "object" ? raw : null;
  const kind = text(record ? record.kind : raw, 40).trim().toLowerCase() || text(consent.choiceKind, 40).trim().toLowerCase();
  const at = toTimestamp(record?.at) ?? toTimestamp(record?.timeStamp) ?? toTimestamp(consent.choiceAt);
  if (REJECT_CHOICE_KINDS.has(kind)) return { choice: "rejected", at };
  if (ACCEPT_CHOICE_KINDS.has(kind)) return { choice: "accepted", at };
  if (SAVE_CHOICE_KINDS.has(kind)) {
    return { choice: togglesRejectTracking(record?.toggles) ? "rejected" : "accepted", at };
  }
  return { choice: "none", at: null };
}

function cmpFromFrames(consent) {
  const frames = Array.isArray(consent.cmpFrames) ? consent.cmpFrames.slice(0, MAX_CMP_FRAMES) : [];
  return frames.find((name) => typeof name === "string" && CONSENT_FRAMEWORK_NAMES.has(name)) || null;
}

// "before" the choice, "after" it, or "unclear" (no timestamp, or within the
// ambiguity window). With no choice made, everything is before the choice.
function timingAgainstChoice(at, choice) {
  if (choice.choice === "none") return "before";
  if (!choice.at || !at) return "unclear";
  if (at < choice.at - CHOICE_AMBIGUITY_MS) return "before";
  if (at > choice.at + CHOICE_AMBIGUITY_MS) return "after";
  return "unclear";
}

function createClassifier(pageFamily, customRules) {
  const cache = new Map();
  return function classify(host, url = "") {
    const cached = cache.get(host);
    if (cached) return cached;
    let bucket;
    const cmp = isConsentFrameworkHost(host);
    if (pageFamily && familyOfHost(host) === pageFamily) {
      bucket = { kind: "first_party" };
    } else if (cmp) {
      bucket = { kind: "other", cmp };
    } else if (ANALYTICS_COMPANION_HOSTS.has(host)) {
      bucket = { kind: "analytics", vendor: ANALYTICS_COMPANION_HOSTS.get(host) };
    } else {
      let vendor = classifyVendorHost(host, customRules);
      if (vendor.vendor === "Unknown" && url) vendor = classifyVendorHost(url, customRules);
      if (vendor.vendor !== "Unknown") {
        const name = text(vendor.vendor, 120) || siteOfHost(host);
        if (vendor.sessionReplay === true) bucket = { kind: "replay", vendor: name };
        else if (vendor.category === "advertising") bucket = { kind: "ad", vendor: name };
        else if (vendor.category === "analytics") bucket = { kind: "analytics", vendor: name };
        else bucket = { kind: "other" };
      } else if (COOKIE_SYNC_LABELS.has(host.slice(0, host.indexOf(".")))) {
        bucket = { kind: "ad", vendor: siteOfHost(host) };
      } else {
        bucket = { kind: "other" };
      }
    }
    cache.set(host, bucket);
    return bucket;
  };
}

function pushLimited(list, value, limit = MAX_FACT_ITEMS) {
  if (list.length < limit && !list.includes(value)) list.push(value);
}

function makeFinding(id, vendors = [], extra = {}) {
  const names = vendors.map((vendor) => vendor.name);
  const evidence = [];
  for (const vendor of vendors) {
    for (const host of vendor.hosts) {
      if (evidence.length >= MAX_EVIDENCE) break;
      if (!evidence.includes(host)) evidence.push(host);
    }
  }
  return {
    id,
    severity: SEVERITY[id],
    params: { count: names.length, vendors: names.slice(0, MAX_NAMED_VENDORS), ...extra },
    evidence
  };
}

function cookieSetTimes(cookie) {
  if (cookie.timingConfidence !== "observed") return [];
  return [toTimestamp(cookie.firstSetObservedAt), toTimestamp(cookie.lastSetObservedAt)].filter(Boolean);
}

export function analyzeBehavior({
  pageUrl,
  pageLanguage = "",
  requests = [],
  cookies = [],
  consent = {},
  customVendorRules = []
} = {}) {
  const page = pageParts(pageUrl);
  const pageFamily = familyOfHost(page.host);
  const consentInput = consent && typeof consent === "object" ? consent : {};
  const customRules = Array.isArray(customVendorRules) ? customVendorRules.slice(0, MAX_CUSTOM_RULES) : [];
  const classify = createClassifier(pageFamily, customRules);
  const choice = readChoice(consentInput);
  const banner = readBanner(consentInput);

  const requestList = Array.isArray(requests) ? requests.slice(0, MAX_REQUESTS) : [];
  const vendors = new Map();
  const firstPartyHosts = [];
  const otherHosts = [];
  let cmp = null;
  let observedRequests = 0;

  for (const request of requestList) {
    if (!request || typeof request !== "object") continue;
    const host = normalizeHost(request.host) || hostFromUrl(request.url);
    if (!host) continue;
    observedRequests += 1;
    const bucket = classify(host, text(request.url, MAX_URL_CHARS));
    if (bucket.kind === "first_party") {
      pushLimited(firstPartyHosts, host);
      continue;
    }
    if (bucket.kind === "other") {
      pushLimited(otherHosts, host);
      if (bucket.cmp && !cmp) cmp = bucket.cmp;
      continue;
    }
    let vendor = vendors.get(bucket.vendor);
    if (!vendor) {
      vendor = { name: bucket.vendor, kind: bucket.kind, hosts: [], before: false, after: false };
      vendors.set(bucket.vendor, vendor);
    }
    pushLimited(vendor.hosts, host, MAX_EVIDENCE);
    const timing = timingAgainstChoice(toTimestamp(request.timeStamp), choice);
    if (timing === "before") vendor.before = true;
    else if (timing === "after") vendor.after = true;
  }

  cmp = cmp || cmpFromFrames(consentInput);
  const jurisdiction = siteJurisdiction({ pageUrl, pageLanguage, consentFrameworkPresent: Boolean(cmp) });

  const cookieList = (Array.isArray(cookies) ? cookies.slice(0, MAX_COOKIES) : []).filter(
    (cookie) => cookie && typeof cookie === "object" && cookie.removed !== true
  );
  let trackingCookieCount = 0;
  const trackingCookiesAfterReject = [];
  const notSecure = [];
  const sameSiteNone = [];
  for (const cookie of cookieList) {
    const name = text(cookie.name, 256);
    const domain = normalizeHost(cookie.domain);
    const bucket = domain ? classify(domain) : { kind: "other" };
    const tracking = isTrackingCookieName(name) || TRACKING_KINDS.has(bucket.kind);
    if (tracking) {
      trackingCookieCount += 1;
      if (
        choice.choice === "rejected" &&
        cookieSetTimes(cookie).some((at) => timingAgainstChoice(at, choice) === "after")
      ) {
        trackingCookiesAfterReject.push(name);
      }
    }
    if (bucket.kind === "first_party") {
      if (!page.insecure && cookie.secure !== true) notSecure.push({ name, domain });
      if (cookie.sameSite === "no_restriction") sameSiteNone.push({ name, domain });
    }
  }

  const allVendors = Array.from(vendors.values());
  const ofKind = (kind) => allVendors.filter((vendor) => vendor.kind === kind);
  const adVendors = ofKind("ad");
  const replayVendors = ofKind("replay");
  const findings = [];

  if (choice.choice === "rejected") {
    const afterReject = allVendors.filter((vendor) => vendor.after && TRACKING_KINDS.has(vendor.kind));
    if (afterReject.length > 0 || trackingCookiesAfterReject.length > 0) {
      findings.push(makeFinding("tracking_after_reject", afterReject, { cookieCount: trackingCookiesAfterReject.length }));
    }
  }
  if (jurisdiction === "optin") {
    const adsBeforeChoice = adVendors.filter((vendor) => vendor.before);
    if (adsBeforeChoice.length > 0) findings.push(makeFinding("ads_before_choice_optin", adsBeforeChoice));
    if (banner.choiceButtonsVisible && banner.acceptAvailable && !banner.rejectAvailable) {
      findings.push(makeFinding("no_reject_option_optin"));
    }
  }
  const recordersBeforeChoice = [...adVendors, ...replayVendors].filter((vendor) => vendor.before);
  const many = recordersBeforeChoice.length >= MANY_VENDORS;
  if (many) findings.push(makeFinding("many_ad_vendors", recordersBeforeChoice));
  if (!many && adVendors.length > 0) findings.push(makeFinding("ad_vendors", adVendors));
  if (replayVendors.length > 0) findings.push(makeFinding("session_replay", replayVendors));

  const hygiene = [];
  for (const [id, items] of [["cookie_not_secure", notSecure], ["cookie_samesite_none", sameSiteNone]]) {
    if (items.length > 0) hygiene.push({ id, count: items.length, cookies: items.slice(0, MAX_HYGIENE_EXAMPLES) });
  }

  const observed = observedRequests > 0 || cookieList.length > 0 || banner.detected || Boolean(cmp);
  const level = findings.some((item) => item.severity === "high")
    ? "high"
    : findings.some((item) => item.severity === "medium")
      ? "medium"
      : observed
        ? "low"
        : "unknown";

  return {
    level,
    jurisdiction,
    facts: {
      adVendors: adVendors.slice(0, MAX_FACT_ITEMS).map((vendor) => vendor.name),
      analyticsVendors: ofKind("analytics").slice(0, MAX_FACT_ITEMS).map((vendor) => vendor.name),
      replayVendors: replayVendors.slice(0, MAX_FACT_ITEMS).map((vendor) => vendor.name),
      otherHosts,
      firstPartyHosts,
      cookieCount: cookieList.length,
      trackingCookieCount
    },
    findings,
    consent: {
      present: banner.detected || Boolean(cmp),
      cmp,
      rejectAvailable: banner.choiceButtonsVisible ? banner.rejectAvailable : null,
      choice: choice.choice
    },
    hygiene
  };
}
