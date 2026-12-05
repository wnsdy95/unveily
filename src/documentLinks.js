// Picks the site's own privacy policy and terms from the links a page carries
// (design §5). Pure. content.js and the popup's injected fallback cannot
// import modules, so they only collect raw { href, text, inFooter }
// candidates; the ranking lives here, once.
//
// Every string here is page-controlled. Inputs are cut to fixed lengths
// before any work, and matching uses word sets and plain substring checks:
// no regular expression with nested or overlapping quantifiers.

import { validatePolicyFetchUrl } from "./backgroundSecurity.js";
import { registrableDomain } from "./publicSuffixRules.js";

export const MAX_DOCUMENT_LINK_CANDIDATES = 200;
export const MAX_DOCUMENT_LINK_TEXT_LENGTH = 200;
export const MAX_DOCUMENT_LINK_HREF_LENGTH = 2_048;
const MAX_LINKS_PER_KIND = 2;
const MAX_HREF_TOKENS = 64;

// A link names a document kind through words (English) or compact
// substrings (Korean, and English names written without spaces).
const PRIVACY_WORDS = new Set(["privacy"]);
// "개인(신용)정보처리방침" (banks, card companies) splits into 개인 + 신용 +
// 정보처리방침, so its compact form is matched as a whole.
const PRIVACY_PARTS = [
  "개인정보",
  "개인신용정보",
  "신용정보처리방침",
  "프라이버시",
  "datapolicy",
  "dataprotection",
  "personalinformation",
  "personaldata"
];
const TERMS_WORDS = new Set(["terms", "tos", "eula"]);
const TERMS_PARTS = ["약관", "이용조건", "conditionsofuse", "useragreement"];

// The document's plain name, compacted (lower case, no spaces or punctuation).
const PRIVACY_NAMES = new Set([
  "개인정보처리방침",
  "개인신용정보처리방침",
  "신용정보처리방침",
  "개인정보취급방침",
  "개인정보보호정책",
  "개인정보보호방침",
  "프라이버시정책",
  "privacy",
  "privacypolicy",
  "privacynotice",
  "privacystatement"
]);
const TERMS_NAMES = new Set([
  "이용약관",
  "서비스이용약관",
  "서비스약관",
  "회원약관",
  "약관",
  "terms",
  "termsofservice",
  "termsofuse",
  "termsandconditions",
  "termsconditions",
  "conditionsofuse",
  "useragreement"
]);

// Links that are not the main document: location-based service terms,
// youth/children policies, marketing consents, earlier versions, and
// settings, choice or request pages. Never offered.
const EXCLUDED_WORDS = new Set([
  "location",
  "locations",
  "geolocation",
  "child",
  "children",
  "childrens",
  "kid",
  "kids",
  "minor",
  "minors",
  "youth",
  "teen",
  "teens",
  "coppa",
  "marketing",
  "advertising",
  "advertisement",
  "ads",
  "adchoices",
  "promotional",
  "promotions",
  "newsletter",
  "previous",
  "prior",
  "past",
  "old",
  "older",
  "archive",
  "archived",
  "archives",
  "history",
  "historical",
  "earlier",
  "former",
  "settings",
  "setting",
  "choices",
  "choice",
  "preferences",
  "preference",
  "manage",
  "center",
  "centre",
  "hub",
  "sell",
  "selling",
  "opt",
  "optout",
  "consent",
  "request",
  "requests",
  "form",
  "faq",
  "summary"
]);
const EXCLUDED_PARTS = [
  "위치",
  "청소년",
  "아동",
  "어린이",
  "미성년",
  "마케팅",
  "광고",
  "홍보",
  "수신",
  "이전",
  "지난",
  "과거",
  "개정전",
  "변경전",
  "종전",
  "구버전",
  "이력",
  "설정",
  "선택",
  "관리",
  "센터",
  "동의",
  "철회",
  "요청",
  "신청",
  "문의",
  "신고",
  "침해",
  "요약"
];
// A cookie policy is not the privacy policy, unless the link names both
// ("Privacy & Cookies", "개인정보 및 쿠키 정책").
const COOKIE_WORDS = new Set(["cookie", "cookies"]);
const COOKIE_PARTS = ["쿠키"];

// Terms for one audience or one product sit below the main document.
const DEMOTED_WORDS = new Set([
  "seller",
  "sellers",
  "partner",
  "partners",
  "advertiser",
  "advertisers",
  "developer",
  "developers",
  "api",
  "business",
  "merchant",
  "merchants",
  "vendor",
  "vendors",
  "affiliate",
  "affiliates",
  "enterprise",
  "paid",
  "payment",
  "payments",
  "subscription",
  "creator",
  "creators",
  "supplier",
  "suppliers"
]);
const DEMOTED_PARTS = ["판매자", "파트너", "광고주", "사업자", "개발자", "유료", "전자금융", "오픈마켓", "입점", "제휴", "기업", "비즈니스", "결제"];

function wordsOf(text) {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function readLabel(words) {
  const set = new Set(words);
  const compact = words.join("");
  const hasWord = (wordSet) => words.some((word) => wordSet.has(word));
  const hasPart = (parts) => parts.some((part) => compact.includes(part));
  return {
    compact,
    privacy: hasWord(PRIVACY_WORDS) || hasPart(PRIVACY_PARTS),
    terms: hasWord(TERMS_WORDS) || hasPart(TERMS_PARTS),
    excluded: hasWord(EXCLUDED_WORDS) || hasPart(EXCLUDED_PARTS),
    cookie: hasWord(COOKIE_WORDS) || hasPart(COOKIE_PARTS),
    demoted: hasWord(DEMOTED_WORDS) || hasPart(DEMOTED_PARTS),
    words: set
  };
}

function hrefWords(url) {
  let path = `${url.pathname} ${url.search}`;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the encoded form; it still splits into ASCII words.
  }
  return wordsOf(path).slice(0, MAX_HREF_TOKENS);
}

// Address words such as "privacy-policy.html" or "termsofuse" carry the kind
// inside a longer token.
function hrefKinds(words) {
  return {
    privacy: words.some((word) => word.includes("privacy") || word.includes("개인정보")),
    terms: words.some(
      (word) =>
        word.startsWith("terms") ||
        word === "tos" ||
        word === "eula" ||
        word === "agreement" ||
        word.includes("약관")
    )
  };
}

function siteOf(url) {
  try {
    return registrableDomain(new URL(url).hostname);
  } catch {
    return "";
  }
}

// Ruling R25: an http link is read over https (same host, path and query)
// rather than dropped; the https fetch rules then apply unchanged.
function safeDocumentUrl(href) {
  try {
    const url = new URL(href);
    if (url.protocol === "http:") url.protocol = "https:";
    return validatePolicyFetchUrl(url.href);
  } catch {
    return null;
  }
}

// Ranks one candidate for each kind it names. Lower tuples rank first.
function judgeCandidate(link, index, pageSite) {
  if (!link || typeof link !== "object") return [];
  const { href, text } = link;
  if (typeof href !== "string" || typeof text !== "string") return [];
  if (!href || href.length > MAX_DOCUMENT_LINK_HREF_LENGTH) return [];
  const url = safeDocumentUrl(href);
  if (!url) return [];

  const label = readLabel(wordsOf(text.slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH)));
  const addressWords = hrefWords(url);
  const address = hrefKinds(addressWords);
  let kinds;
  let byAddress = false;
  let cues = label;
  if (label.privacy || label.terms) {
    kinds = { privacy: label.privacy, terms: label.terms };
    // A label naming both documents ("Privacy & Terms") is settled by the
    // address when it names exactly one.
    if (kinds.privacy && kinds.terms && address.privacy !== address.terms) kinds = address;
  } else {
    kinds = address;
    byAddress = true;
    // Without a document name in the label, the address words count as cues.
    cues = readLabel([...label.words, ...addressWords]);
  }
  if (!kinds.privacy && !kinds.terms) return [];
  if (cues.excluded) return [];
  if (cues.cookie && !label.privacy) return [];

  const both = kinds.privacy && kinds.terms;
  const sameSite = Boolean(pageSite) && registrableDomain(url.hostname) === pageSite;
  const judged = [];
  for (const kind of ["privacy", "terms"]) {
    if (!kinds[kind]) continue;
    const names = kind === "privacy" ? PRIVACY_NAMES : TERMS_NAMES;
    judged.push({
      kind,
      url: url.href,
      rank: [
        cues.demoted || both ? 1 : 0,
        sameSite ? 0 : 1,
        link.inFooter === true ? 0 : 1,
        byAddress ? 1 : 0,
        names.has(label.compact) ? 0 : 1,
        address[kind] ? 0 : 1,
        index
      ]
    });
  }
  return judged;
}

function compareRanks(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function rankDocumentLinks(links, pageUrl = "") {
  const candidates = Array.isArray(links) ? links.slice(0, MAX_DOCUMENT_LINK_CANDIDATES) : [];
  const pageSite = typeof pageUrl === "string" && pageUrl.length <= MAX_DOCUMENT_LINK_HREF_LENGTH ? siteOf(pageUrl) : "";
  const best = { privacy: new Map(), terms: new Map() };
  candidates.forEach((link, index) => {
    for (const judged of judgeCandidate(link, index, pageSite)) {
      const current = best[judged.kind].get(judged.url);
      if (!current || compareRanks(judged.rank, current) < 0) best[judged.kind].set(judged.url, judged.rank);
    }
  });
  const ordered = (kind) =>
    Array.from(best[kind].entries())
      .sort(([, left], [, right]) => compareRanks(left, right))
      .slice(0, MAX_LINKS_PER_KIND)
      .map(([url]) => url);
  return { privacy: ordered("privacy"), terms: ordered("terms") };
}
