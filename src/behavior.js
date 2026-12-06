// Behavior judgment: what the page did (requests, cookies, consent UI), judged
// on its own. It never reads page or policy text: whether a policy names a
// vendor is a policy-area question (verdict.js). Inputs are the extension's
// value-free observations (GET_NETWORK_ACTIVITY and GET_PAGE_TEXT's consent);
// all strings in them come from websites and are treated as untrusted.
import { MAX_COOKIE_BLOCK_DOMAINS, isBlockableDomain } from "./cookieBlocks.js";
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
const HANGUL_PATTERN = /[\uac00-\ud7a3]/u;

function deepFreeze(value) {
  for (const inner of Object.values(value)) if (inner && typeof inner === "object") deepFreeze(inner);
  return Object.freeze(value);
}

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

// Spec §4: domains whose cookies are never blocked as a whole, ad company or
// not. They carry logins, payments, captchas and CDNs that sites need to
// work; only a dedicated ad host of theirs is blocked (ruling R-T5a). Daum's
// and Kakao's own domains (ruling R-FR1) also carry the address search most
// Korean checkouts use (postcode.map.daum.net).
export const PROTECTED_COOKIE_DOMAINS = Object.freeze([
  "google.com",
  "gstatic.com",
  "recaptcha.net",
  "hcaptcha.com",
  "apple.com",
  "microsoft.com",
  "live.com",
  "kakao.com",
  "daum.net",
  "daumcdn.net",
  "kakaocdn.net",
  "naver.com",
  "kakaopay.com",
  "payco.com",
  "paypal.com",
  "stripe.com",
  "tosspayments.com",
  "inicis.com",
  "nicepay.co.kr",
  "kcp.co.kr",
  "cloudflare.com"
]);
const PROTECTED_COOKIE_DOMAIN_SET = new Set(PROTECTED_COOKIE_DOMAINS);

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

// Consent button wordings, shared with content.js (the popup's options and
// automatic refusal), which cannot import modules and keeps a copy;
// test/consentLabelPhrases.test.js keeps both equal. Latin phrases match whole
// words; Korean ones match inside a word, spaces optional ("허용안함" reads as
// "허용 안 함"). This file uses the refusals and the negations; its own lists
// below read the rest.
export const CONSENT_LABEL_PHRASES = deepFreeze({
  // A refusal in its own words.
  refuse: [
    "reject",
    "decline",
    "deny",
    "refuse",
    "disagree",
    "disallow",
    "do not accept",
    "don't accept",
    "do not agree",
    "don't agree",
    "do not allow",
    "don't allow",
    "do not consent",
    "don't consent",
    "continue without accepting",
    "거부",
    "거절",
    "동의 없이"
  ],
  // Only the necessary cookies: a refusal of the rest.
  necessaryOnly: [
    "necessary only",
    "essential only",
    "only necessary",
    "only essential",
    "accept necessary",
    "accept essential",
    "accept only necessary",
    "accept only essential",
    "allow necessary",
    "allow essential",
    "allow only necessary",
    "allow only essential",
    "use necessary",
    "use essential",
    "use only necessary",
    "use only essential",
    "necessary cookies only",
    "essential cookies only",
    "필수만",
    "필수 쿠키만",
    "필수 항목만"
  ],
  // Words of acceptance.
  accept: ["accept", "agree", "allow", "동의", "허용", "수락"],
  // A word right before an accept or refusal word turns it around ("Don't
  // reject"); a Korean one is a prefix that starts the word (미동의, 비동의).
  negationsBefore: ["not", "don't", "never", "미", "비", "부", "불"],
  // So does a Korean ending right after it (동의 안 함, 허용하지 않음,
  // 거절하지 않음).
  negationsAfter: ["않", "안 함", "안 해", "안 할", "안 하", "하지 않", "되지 않"]
});
const SHARED_REFUSE_PHRASES = CONSENT_LABEL_PHRASES.refuse.map(consentLabelText);
const SHARED_KOREAN_ACCEPT_WORDS = CONSENT_LABEL_PHRASES.accept.filter((word) => HANGUL_PATTERN.test(word));
const NEGATIONS_BEFORE = CONSENT_LABEL_PHRASES.negationsBefore.map(consentLabelText);
const NEGATIONS_AFTER = CONSENT_LABEL_PHRASES.negationsAfter.map(consentLabelText);

const REJECT_CHOICE_KINDS = new Set(["reject_all", "necessary_only", "reject", "rejected"]);
const ACCEPT_CHOICE_KINDS = new Set(["accept_all", "accept", "accepted"]);
const SAVE_CHOICE_KINDS = new Set(["save_preferences", "save_choices"]);

// Consent button vocabulary, checked in this order: reject phrases, US
// "do not sell" opt-outs, "without accepting" wordings, preferences,
// necessary-only wordings, then acceptance. Reject wordings often contain an
// accept word ("Accept necessary cookies", "Continua senza accettare"), so
// they are recognised before acceptance. Plain substring and word checks:
// button text comes from websites.
const REJECT_PHRASES = [
  "reject", "decline", "deny", "refuse", "disagree", "do not accept", "don't accept", "not accept",
  "without accepting", "do not consent", "don't consent", "not consent", "do not agree", "don't agree",
  "do not allow", "don't allow", "necessary only", "only necessary", "necessary cookies only",
  "essential only", "only essential", "essential cookies only", "required only", "only required",
  "ablehnen", "lehne ab", "lehne alle ab", "nicht zustimmen", "stimme nicht zu", "nicht einverstanden",
  "nicht akzeptieren", "nicht erlauben", "nur notwendige", "nur erforderliche", "nur essenzielle", "verweigern",
  "refuser", "sans accepter", "je refuse",
  "rechaz", "no aceptar", "no acepto", "rifiut", "non accett", "weigeren", "afwijzen", "niet accepteren", "alleen noodzakelijke",
  "rejeitar", "recus", "não aceito", "nao aceito", "não concordo", "nao concordo",
  "odrzuć", "odrzuc", "avvisa", "afvis", "avvis", "hylkää",
  "거부", "거절", "동의하지 않", "동의 없이", "미동의", "비동의", "허용하지 않", "수락하지 않", "필수만", "필수 쿠키만", "필수 항목만"
];
// US opt-out links ("Do Not Sell or Share My Personal Information", "Opt
// out"): a way to say no, but the sign of an opt-out notice rather than an
// opt-in banner.
const OPT_OUT_PHRASES = ["do not sell", "don't sell", "do not share", "opt out", "opt-out"];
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
// Words compared whole, after splitting a label into words.
const WITHOUT_WORDS = new Set(["without", "ohne", "sans", "senza", "sin", "sem", "zonder", "bez", "utan", "uden", "uten"]);
const CONSENT_WORD_STEMS = [
  "accept", "agree", "consent", "einwillig", "zustimm", "akzept", "accett", "acept", "aceit", "akkoord",
  "toestemming", "consenti", "consenso", "zgod", "godkänn", "samtyck", "samtykke"
];
const NECESSARY_WORD_STEMS = [
  "necessar", "essential", "required", "functional", "technical", "notwendig", "erforderlich", "essenziell",
  "essentiell", "funktional", "technisch", "nécessaire", "necessaire", "essentiel", "fonctionnel", "indispensable",
  "necesari", "necessári", "essenzial", "esencial", "essencia", "noodzakelijk", "functione", "tecnic", "técnic",
  "nödvändig", "nødvendig", "niezbędn"
];
const NEGATING_WORDS = new Set(["non", "not", "no", "nicht", "niet", "não", "nao", "pas", "keine", "kein"]);
// A necessary word is a refusal only with "only" or a choosing verb ("Use
// necessary cookies only", "Allow essential cookies", "Alleen functionele
// cookies", "Continue with necessary cookies", "Permitir cookies necesarias",
// "Usa i cookie necessari", "Erlaube notwendige Cookies"); a bare category
// name, link or description ("Strictly Necessary Cookies", "Learn more about
// essential cookies", "How we use essential cookies", "Notwendige Cookies zur
// Nutzung") refuses nothing. Choosing verbs are whole words (not "used" or
// "usable"), apart from the consent stems.
const ONLY_WORDS = new Set([
  "only", "just", "nur", "seulement", "uniquement", "solo", "solamente", "sólo", "soltanto", "alleen",
  "apenas", "somente", "só", "tylko", "endast", "bara", "kun", "vain"
]);
const CHOOSING_WORDS = new Set([
  "allow", "use", "continue", "save", "confirm", "proceed", "permit", "enable", "erlauben", "erlaube", "zulassen",
  "verwenden", "nutzen", "weiter", "autoriser", "utiliser", "continuer", "usar", "usare", "usa", "permitir",
  "continuar", "continua", "toestaan", "gebruiken", "doorgaan", "tillåt", "använd", "tillad", "brug", "tillat",
  "salli", "käytä"
]);
// Words of a link or a description ("Learn more about …", "How we use …"):
// never a refusal. Linking words and verbs of a description ("what", "is",
// "are", "used") veto too, unless the label says "only" ("Accept only what
// is necessary", "Only allow cookies that are necessary").
const DESCRIBING_WORDS = new Set(["how", "we", "our", "why", "about", "learn", "more", "help", "helps", "always"]);
const DESCRIBING_UNLESS_ONLY_WORDS = new Set(["what", "used", "are", "is"]);
const ALL_WORDS = new Set(["all", "alle", "alles", "tous", "toutes", "tout", "todo", "todos", "todas", "tutti", "tutte", "tudo", "wszystkie", "모두", "전체", "전부"]);
// Notice-style banners whose only button acknowledges tracking.
const NOTICE_LABELS = new Set(["ok", "okay", "got it", "i understand", "understood", "verstanden", "d'accord", "확인"]);

// Cookies a consent tool writes once the visitor has chosen (OneTrust closes
// the banner, TCF consent string, Cookiebot, Didomi, TrustArc). Sourcepoint's
// consentUUID and OneTrust's OptanonConsent are left out: they are written on
// a first visit before any choice (the recorded Guardian homepage has
// consentUUID with no choice made).
const CONSENT_RECORD_COOKIES = new Set([
  "optanonalertboxclosed",
  "euconsent-v2",
  "cookieconsent",
  "didomi_token",
  "notice_gdpr_prefs",
  "notice_preferences"
]);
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

// Ruling R20c: outside KR and EU/EEA/UK/CH hosts, a site is opt-in when an
// opt-in consent choice was shown on this load: a banner offering an explicit
// refusal next to accept (any banner, framework or self-built), or a consent
// framework's iframe. A framework's network host alone (loaded everywhere,
// shown only where required) is not enough. Ruling R23: a banner hidden after
// the visitor's choice stays reported (hidden: true containers), and a recorded
// reject-all choice proves a refusal was offered, so both count as shown.
export function siteJurisdiction({ pageUrl, pageLanguage, optInConsentShown = false } = {}) {
  const { host } = pageParts(pageUrl);
  const tld = host.slice(host.lastIndexOf(".") + 1);
  const language = text(pageLanguage, 35).trim().toLowerCase();
  if (tld === "kr" || language === "ko" || language.startsWith("ko-") || language.startsWith("ko_")) return "kr";
  if (host.includes(".") && OPT_IN_TLDS.has(tld)) return "optin";
  if (optInConsentShown === true) return "optin";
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

// "Continue without accepting" in any of the supported languages.
function continuesWithoutConsent(words) {
  const without = words.findIndex((word) => WITHOUT_WORDS.has(word));
  return without >= 0 && words.slice(without + 1).some((word) => CONSENT_WORD_STEMS.some((stem) => word.startsWith(stem)));
}

// "Accept necessary cookies", "Alleen functionele cookies": a necessary-only
// choice, unless the word is negated ("non-essential") or the label covers
// everything ("Accept all, including …").
function choosesNecessaryOnly(words) {
  if (words.some((word) => ALL_WORDS.has(word))) return false;
  const necessary = words.some(
    (word, index) =>
      NECESSARY_WORD_STEMS.some((stem) => word.startsWith(stem)) && !NEGATING_WORDS.has(words[index - 1])
  );
  if (!necessary || words.some((word) => DESCRIBING_WORDS.has(word))) return false;
  // "Only" with a necessary word is a refusal even next to an accept word or
  // a describing verb ("Accept only what is necessary").
  if (words.some((word) => ONLY_WORDS.has(word))) return true;
  if (words.some((word) => DESCRIBING_UNLESS_ONLY_WORDS.has(word))) return false;
  return words.some((word) => CHOOSING_WORDS.has(word) || CONSENT_WORD_STEMS.some((stem) => word.startsWith(stem)));
}

// A label (or any page text) as lower-case words joined by single spaces,
// apostrophes dropped ("Don’t" reads "dont"), as content.js reads it.
function consentLabelText(label) {
  return text(label, MAX_LABEL_CHARS)
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");
}

// [start, end) of the first `phrase` in `labelText` at or after `from`, or
// null: a Latin phrase as whole words, a Korean one inside a word with or
// without spaces between its letters. Index scans, as in content.js.
function consentPhraseAt(labelText, phrase, from = 0) {
  if (!HANGUL_PATTERN.test(phrase)) {
    const index = ` ${labelText} `.indexOf(` ${phrase} `, from);
    return index < 0 ? null : [index, index + phrase.length];
  }
  const letters = phrase.replaceAll(" ", "");
  for (let start = labelText.indexOf(letters[0], from); start >= 0; start = labelText.indexOf(letters[0], start + 1)) {
    let index = start;
    let matched = 0;
    while (index < labelText.length && matched < letters.length) {
      if (labelText[index] === " " && matched > 0) {
        index += 1;
        continue;
      }
      if (labelText[index] !== letters[matched]) break;
      index += 1;
      matched += 1;
    }
    if (matched === letters.length) return [start, index];
  }
  return null;
}

// A negation right before [start, end) ("not", "dont", or a Korean prefix
// starting the word: 미동의) or a Korean ending right after it (동의 안 함,
// 거절하지 않음).
function consentPhraseNegated(labelText, start, end) {
  const before = labelText.slice(0, start).trimEnd();
  for (const negation of NEGATIONS_BEFORE) {
    if (HANGUL_PATTERN.test(negation)) {
      const at = start - negation.length;
      if (at >= 0 && labelText.slice(at, start) === negation && (at === 0 || labelText[at - 1] === " ")) return true;
    } else if (before === negation || before.endsWith(` ${negation}`)) {
      return true;
    }
  }
  let after = end;
  while (labelText[after] === " ") after += 1;
  return NEGATIONS_AFTER.some((negation) => consentPhraseAt(labelText, negation, after)?.[0] === after);
}

// The shared reading of refusals: one in the label's own words, a negated
// one ("거절하지 않음", "Don't reject": no refusal) and a negated Korean
// accept word ("허용 안 함", "미동의": a refusal).
function readConsentNegations(label) {
  const labelText = consentLabelText(label);
  const reading = { refused: false, negatedRefusal: false, negatedKoreanAccept: false };
  const each = (phrases, found) => {
    for (const phrase of phrases) {
      for (let span = consentPhraseAt(labelText, phrase); span; span = consentPhraseAt(labelText, phrase, span[1])) {
        found(consentPhraseNegated(labelText, span[0], span[1]));
      }
    }
  };
  each(SHARED_REFUSE_PHRASES, (negated) => {
    if (negated) reading.negatedRefusal = true;
    else reading.refused = true;
  });
  each(SHARED_KOREAN_ACCEPT_WORDS, (negated) => {
    if (negated) reading.negatedKoreanAccept = true;
  });
  return reading;
}

function consentButtonKind(label) {
  const normalized = normalizeLabel(label);
  if (!normalized) return "other";
  const reading = readConsentNegations(normalized);
  // "거절하지 않음" and "Don't reject" refuse nothing; "동의 안 함",
  // "허용 안 함" and "수락 안 함" do.
  if (reading.negatedKoreanAccept) return "reject";
  if (!reading.negatedRefusal && (reading.refused || REJECT_PHRASES.some((phrase) => normalized.includes(phrase)))) {
    return "reject";
  }
  if (OPT_OUT_PHRASES.some((phrase) => normalized.includes(phrase))) return "optout";
  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (continuesWithoutConsent(words)) return "reject";
  if (PREFERENCE_PHRASES.some((phrase) => normalized.includes(phrase))) return "preferences";
  if (choosesNecessaryOnly(words)) return "reject";
  if (NOTICE_LABELS.has(normalized) || ACCEPT_PHRASES.some((phrase) => normalized.includes(phrase))) return "accept";
  return "other";
}

function readBanner(consent) {
  const containers = Array.isArray(consent.containers) ? consent.containers.slice(0, MAX_CONTAINERS) : [];
  let buttons = 0;
  let accept = false;
  let reject = false;
  let optOut = false;
  for (const container of containers) {
    if (!container || typeof container !== "object") continue;
    const labels = Array.isArray(container.buttons) ? container.buttons.slice(0, MAX_BUTTONS) : [];
    for (const label of labels) {
      const kind = consentButtonKind(label);
      if (kind === "other") continue;
      buttons += 1;
      if (kind === "accept") accept = true;
      if (kind === "reject") reject = true;
      if (kind === "optout") optOut = true;
    }
  }
  return {
    detected: consent.detected === true || containers.length > 0 || Boolean(toTimestamp(consent.detectedAt)),
    choiceButtonsVisible: buttons > 0,
    acceptAvailable: accept,
    rejectAvailable: reject || optOut,
    // Ruling R20c: an explicit refusal (reject all, necessary only, continue
    // without accepting) next to accept is an opt-in consent choice. Accept +
    // settings, "Do not sell" links and notice-only banners ("OK", "Got it")
    // are not.
    optInBannerShown: accept && reject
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
  // A reject-all / necessary-only click proves a refusal was offered (R23),
  // even when the banner has since left the page.
  if (REJECT_CHOICE_KINDS.has(kind)) return { choice: "rejected", at, refusalOffered: true };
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
// ambiguity window). With no choice made, everything is before the choice; a
// choice made on an earlier visit leaves the order unknown.
function timingAgainstChoice(at, choice) {
  if (choice.choice === "none") return "before";
  if (choice.choice === "earlier") return "unclear";
  if (!choice.at || !at) return "unclear";
  if (at < choice.at - CHOICE_AMBIGUITY_MS) return "before";
  if (at > choice.at + CHOICE_AMBIGUITY_MS) return "after";
  return "unclear";
}

// `analyticsCompanions: false` judges an analytics tag's own endpoint by its
// domain, as the ad vendor rule names it (for cookies, see adCookieDomains).
function createClassifier(pageFamily, customRules, { analyticsCompanions = true } = {}) {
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
    } else if (analyticsCompanions && ANALYTICS_COMPANION_HOSTS.has(host)) {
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

// Rulings R21/R21d: the site's own consent-record cookie, not set or changed
// during this observation session (the background's changedThisSession flag,
// or observed set times), means the visitor chose on an earlier visit.
function isEarlierConsentRecord(cookie, bucket) {
  return (
    bucket.kind === "first_party" &&
    CONSENT_RECORD_COOKIES.has(text(cookie.name, 64).toLowerCase()) &&
    cookie.changedThisSession !== true &&
    cookieSetTimes(cookie).length === 0
  );
}

// Spec §4: the registrable domains of the ad companies a page contacted, in
// the order first seen, whose cookies the user may block on this site. The
// same classification as analyzeBehavior's ad vendors, apart from analytics
// companions: a cookie belongs to its domain, and Google Analytics' Google
// signals endpoint (stats.g.doubleclick.net) is on DoubleClick's ad domain.
// Never the page's own site family nor a protected domain; at most 16.
// Ruling R-T5a: an ad host on a protected domain (Kakao's bc.ds.kakao.com,
// Naver's siape.veta.naver.com) is listed as that host, so its rule
// "*://*.<host>/*" leaves the domain's logins alone. The domain itself and
// its www host are never listed (www.google.com/pagead stays out).
export function adCookieDomains({ pageUrl, requests = [], customVendorRules = [] } = {}) {
  const pageFamily = familyOfHost(pageParts(pageUrl).host);
  if (!pageFamily) return [];
  const customRules = Array.isArray(customVendorRules) ? customVendorRules.slice(0, MAX_CUSTOM_RULES) : [];
  const classify = createClassifier(pageFamily, customRules, { analyticsCompanions: false });
  const domains = [];
  for (const request of Array.isArray(requests) ? requests.slice(0, MAX_REQUESTS) : []) {
    if (domains.length >= MAX_COOKIE_BLOCK_DOMAINS) break;
    if (!request || typeof request !== "object") continue;
    const host = normalizeHost(request.host) || hostFromUrl(request.url);
    if (!host || classify(host, text(request.url, MAX_URL_CHARS)).kind !== "ad") continue;
    const domain = siteOfHost(host);
    const entry = !PROTECTED_COOKIE_DOMAIN_SET.has(domain)
      ? domain
      : host !== domain && host !== `www.${domain}`
        ? host
        : "";
    if (isBlockableDomain(entry) && !domains.includes(entry)) domains.push(entry);
  }
  return domains;
}

// How many ad companies blocked entries belong to: one vendor's domains or
// hosts (facebook.com and facebook.net) count once, an entry no rule knows
// alone.
export function adCookieCompanyCount(domains, customVendorRules = []) {
  const customRules = Array.isArray(customVendorRules) ? customVendorRules.slice(0, MAX_CUSTOM_RULES) : [];
  const companies = new Set();
  for (const domain of Array.isArray(domains) ? domains.slice(0, MAX_COOKIE_BLOCK_DOMAINS) : []) {
    if (!isBlockableDomain(domain)) continue;
    const { vendor } = classifyVendorHost(domain, customRules);
    companies.add(vendor === "Unknown" ? `domain:${domain}` : `vendor:${vendor}`);
  }
  return companies.size;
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
  const banner = readBanner(consentInput);
  const frameCmp = cmpFromFrames(consentInput);
  const cookieList = (Array.isArray(cookies) ? cookies.slice(0, MAX_COOKIES) : []).filter(
    (cookie) => cookie && typeof cookie === "object" && cookie.removed !== true
  );
  const cookieDomainBucket = (cookie) => {
    const domain = normalizeHost(cookie.domain);
    return domain ? classify(domain) : { kind: "other" };
  };
  let choice = readChoice(consentInput);
  if (
    choice.choice === "none" &&
    !banner.detected &&
    !frameCmp &&
    cookieList.some((cookie) => isEarlierConsentRecord(cookie, cookieDomainBucket(cookie)))
  ) {
    choice = { choice: "earlier", at: null };
  }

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

  cmp = cmp || frameCmp;
  const jurisdiction = siteJurisdiction({
    pageUrl,
    pageLanguage,
    optInConsentShown: Boolean(frameCmp) || banner.optInBannerShown || choice.refusalOffered === true
  });

  let trackingCookieCount = 0;
  const trackingCookiesAfterReject = [];
  const notSecure = [];
  const sameSiteNone = [];
  for (const cookie of cookieList) {
    const name = text(cookie.name, 256);
    const domain = normalizeHost(cookie.domain);
    const bucket = cookieDomainBucket(cookie);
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
      choice: choice.choice,
      // Spec §5: outside opt-in sites a banner offering accept and no refusal
      // breaks no rule there. It is told as a plain note and never changes
      // the level; opt-in sites get no_reject_option_optin above instead.
      noRefusalOption:
        jurisdiction !== "optin" && banner.choiceButtonsVisible && banner.acceptAvailable && !banner.rejectAvailable
    },
    hygiene
  };
}
