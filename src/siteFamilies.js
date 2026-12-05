import { registrableDomain } from "./publicSuffixRules.js";

// Sister domains a site serves its own pages, images and logging from. A
// request to a domain in the page's family is first party: naver.com loading
// from pstatic.net is Naver talking to itself, not a third party.
const SITE_FAMILIES = Object.freeze({
  naver: ["naver.com", "naver.net", "pstatic.net", "navercorp.com"],
  kakao: ["kakao.com", "kakaocdn.net", "daum.net", "daumcdn.net", "kakaopay.com"],
  google: ["google.com", "gstatic.com", "googleusercontent.com", "youtube.com", "ytimg.com"],
  guardian: ["theguardian.com", "guim.co.uk"],
  bbc: ["bbc.com", "bbc.co.uk", "bbci.co.uk"],
  wikimedia: ["wikipedia.org", "wikimedia.org", "wikidata.org"],
  coupang: ["coupang.com", "coupangcdn.com"],
  "11st": ["11st.co.kr", "011st.com"],
  daangn: ["daangn.com", "karrotmarket.com", "kr.karrotmarket.com"],
  musinsa: ["musinsa.com", "msscdn.net"],
  nytimes: ["nytimes.com", "nyt.com"],
  amazon: ["amazon.com", "amazon.co.uk", "media-amazon.com", "ssl-images-amazon.com"]
});

const FAMILY_BY_DOMAIN = new Map(
  Object.entries(SITE_FAMILIES).flatMap(([family, domains]) => domains.map((domain) => [domain, family]))
);

const MAX_DOMAIN_CHARS = 253;

function normalizedDomain(value) {
  const text = String(value ?? "").slice(0, MAX_DOMAIN_CHARS + 8).trim().toLowerCase();
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === ".") start += 1;
  while (end > start && text[end - 1] === ".") end -= 1;
  return text.slice(start, end);
}

// Takes a registrable domain (publicSuffixRules.registrableDomain) and returns
// its family id; a domain outside every family is its own family.
export function siteFamilyOf(registrableDomain) {
  const domain = normalizedDomain(registrableDomain);
  return FAMILY_BY_DOMAIN.get(domain) || domain;
}

// Whether `targetUrl` is on the page's own registrable domain or on a sister
// domain of its family. The service worker fetches a site's policy documents
// only from such hosts: a link to any other host is opened by the user, never
// requested automatically (ruling R37).
export function isSameSiteFamily(pageUrl, targetUrl) {
  try {
    const page = registrableDomain(new URL(String(pageUrl)).hostname);
    const target = registrableDomain(new URL(String(targetUrl)).hostname);
    return Boolean(page) && Boolean(target) && siteFamilyOf(page) === siteFamilyOf(target);
  } catch {
    return false;
  }
}
