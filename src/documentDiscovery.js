// DISCOVER_SITE_DOCUMENTS (design §1): the current page carries no link to the
// site's privacy policy or terms (an app-style page without a footer), so the
// service worker looks elsewhere on the same site: the home page of the
// page's origin, the company's main site, the locale's home page where a
// plain home page redirects (often to it), then well-known addresses on the
// main site and the page's origin.
//
// Pure: the network and the clock are injected. Every request keeps the
// document-fetch rules (R24, R37): https only, no cookies, no redirects, and
// only the page's own registrable domain or a sister domain. At most 3
// home-page fetches, 2 locale home-page fetches, 2 confirmations of ranked
// home-page links per missing kind and 6 address probes per missing kind (at
// most 3 + 2 + 2x2 + 6x2 = 21 requests), one at a time, within about 20
// seconds; the result of a finished search, a miss included, is remembered
// per page host for 30 minutes (ruling R-FR2: hosts of one family, or of one
// hosting platform, may have different documents).
//
// Home pages are page-controlled text. They are scanned by index, never with
// a regular expression over the whole document (ruling R17), and bounded.

import { rankDocumentLinks, MAX_DOCUMENT_LINK_HREF_LENGTH, MAX_DOCUMENT_LINK_TEXT_LENGTH } from "./documentLinks.js";
import { registrableDomain } from "./publicSuffixRules.js";
import { isSameSiteFamily } from "./siteFamilies.js";

export const MAX_DISCOVERY_HTML_CHARS = 1024 * 1024;
export const MAX_DISCOVERY_LINK_CANDIDATES = 200;
export const DISCOVERY_CACHE_TTL_MS = 30 * 60 * 1000;
export const MAX_DISCOVERY_HOME_FETCHES = 3;
export const MAX_DISCOVERY_LOCALE_HOME_FETCHES = 2;
export const MAX_DISCOVERY_LINK_CONFIRMATIONS_PER_KIND = 2;
export const MAX_DISCOVERY_PROBES_PER_KIND = 6;
// One search, from its first request to its answer.
export const DISCOVERY_DEADLINE_MS = 20_000;
// Hosting platforms the public suffix list does not split: each shop or blog
// on them is its own site, and the platform's home page is not "the
// company's main site" (ruling R-FR2). wixsite.com and blogspot.com are
// already suffixes there.
export const SHARED_HOSTING_DOMAINS = Object.freeze(["cafe24.com", "imweb.me", "tistory.com", "modoo.at"]);
const MAX_DISCOVERY_CACHE_ENTRIES = 100;
const MAX_FOOTER_DEPTH = 64;

const KINDS = ["privacy", "terms"];

const KNOWN_PATHS = Object.freeze({
  privacy: [
    "/privacy",
    "/privacy-policy",
    "/policies/privacy-policy",
    "/legal/privacy",
    "/member/privacy.html",
    "/service/private.php",
    "/privacy.html",
    "/policy/privacy"
  ],
  terms: [
    "/terms",
    "/terms-of-service",
    "/terms-of-use",
    "/policies/terms-of-service",
    "/legal/terms",
    "/member/agreement.html",
    "/service/agreement.php",
    "/terms.html",
    "/policy/terms"
  ]
});
// Korean shop builders (Cafe24, Makeshop and the like) serve these.
const KOREAN_SHOP_PATHS = Object.freeze({
  privacy: ["/member/privacy.html", "/service/private.php"],
  terms: ["/member/agreement.html", "/service/agreement.php"]
});

// A locale as a page path's first segment: "ko", "en", "zh-cn".
const LOCALE_SEGMENT = /^[a-z]{2}(?:-[a-z]{2})?$/i;
// Enough of the path for "/xx-yy/" and one character more.
const MAX_LOCALE_PATH_CHARS = 8;

const HTML_ENTITIES = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " });

function isHtmlWhitespace(code) {
  return code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}

function isNameCharacter(code) {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45 ||
    code === 58 ||
    code === 95
  );
}

// The index of the ">" closing the tag that starts at `start`, or -1.
function findTagEnd(source, start) {
  let quote = "";
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index;
    }
  }
  return -1;
}

// { closing, name, href } for the tag body source[start, end). Only the
// "href" attribute is read.
function readTag(source, start, end) {
  let cursor = start;
  while (cursor < end && isHtmlWhitespace(source.charCodeAt(cursor))) cursor += 1;
  let closing = false;
  if (source[cursor] === "/") {
    closing = true;
    cursor += 1;
  }
  const nameStart = cursor;
  while (cursor < end && isNameCharacter(source.charCodeAt(cursor))) cursor += 1;
  if (cursor === nameStart) return null;
  const name = source.slice(nameStart, cursor).toLowerCase();
  if (closing) return { closing, name, href: null };

  let href = null;
  while (cursor < end) {
    while (cursor < end && (isHtmlWhitespace(source.charCodeAt(cursor)) || source[cursor] === "/")) cursor += 1;
    const attributeStart = cursor;
    while (cursor < end && !isHtmlWhitespace(source.charCodeAt(cursor)) && !"=/".includes(source[cursor])) cursor += 1;
    if (cursor === attributeStart) {
      cursor += 1;
      continue;
    }
    const attribute = source.slice(attributeStart, cursor).toLowerCase();
    while (cursor < end && isHtmlWhitespace(source.charCodeAt(cursor))) cursor += 1;
    let value = "";
    if (source[cursor] === "=") {
      cursor += 1;
      while (cursor < end && isHtmlWhitespace(source.charCodeAt(cursor))) cursor += 1;
      const quote = source[cursor] === '"' || source[cursor] === "'" ? source[cursor] : "";
      if (quote) {
        const valueStart = ++cursor;
        while (cursor < end && source[cursor] !== quote) cursor += 1;
        value = source.slice(valueStart, cursor);
        if (cursor < end) cursor += 1;
      } else {
        const valueStart = cursor;
        while (cursor < end && !isHtmlWhitespace(source.charCodeAt(cursor))) cursor += 1;
        value = source.slice(valueStart, cursor);
      }
    }
    if (attribute === "href" && href === null) href = value;
  }
  return { closing, name, href };
}

function decodeEntities(text) {
  let result = "";
  let cursor = 0;
  while (cursor < text.length) {
    const ampersand = text.indexOf("&", cursor);
    if (ampersand < 0) break;
    const semicolon = text.indexOf(";", ampersand + 1);
    result += text.slice(cursor, ampersand);
    cursor = ampersand + 1;
    if (semicolon < 0 || semicolon - ampersand > 10) {
      result += "&";
      continue;
    }
    const name = text.slice(ampersand + 1, semicolon);
    let decoded;
    if (name[0] === "#") {
      const hex = name[1] === "x" || name[1] === "X";
      const codePoint = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) decoded = String.fromCodePoint(codePoint);
    } else {
      decoded = HTML_ENTITIES[name.toLowerCase()];
    }
    if (decoded === undefined) {
      result += "&";
    } else {
      result += decoded;
      cursor = semicolon + 1;
    }
  }
  return result + text.slice(cursor);
}

function resolveHref(rawHref, baseUrl) {
  const decoded = decodeEntities(rawHref).trim();
  if (!decoded || decoded.length > MAX_DOCUMENT_LINK_HREF_LENGTH) return "";
  try {
    const url = new URL(decoded, baseUrl);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

// -> { href, text, inFooter }[] (at most 200), the same candidates content.js
// collects, so rankDocumentLinks ranks fetched and in-page links alike.
export function extractLinkCandidatesFromHtml(html, baseUrl) {
  const source = String(html ?? "").slice(0, MAX_DISCOVERY_HTML_CHARS);
  const lower = source.toLowerCase();
  const candidates = [];
  let footerDepth = 0;
  let open = null;
  let cursor = 0;

  function finish() {
    if (!open) return;
    const text = decodeEntities(open.text).replace(/\s+/g, " ").trim().slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH);
    candidates.push({ href: open.href, text, inFooter: open.inFooter });
    open = null;
  }

  while (cursor < source.length && candidates.length < MAX_DISCOVERY_LINK_CANDIDATES) {
    const tagStart = source.indexOf("<", cursor);
    if (tagStart < 0) {
      if (open) open.text += source.slice(cursor, cursor + MAX_DOCUMENT_LINK_TEXT_LENGTH);
      break;
    }
    if (open && tagStart > cursor && open.text.length < MAX_DOCUMENT_LINK_TEXT_LENGTH * 2) {
      open.text += source.slice(cursor, Math.min(tagStart, cursor + MAX_DOCUMENT_LINK_TEXT_LENGTH));
    }
    if (source.startsWith("<!--", tagStart)) {
      const commentEnd = source.indexOf("-->", tagStart + 4);
      cursor = commentEnd < 0 ? source.length : commentEnd + 3;
      continue;
    }
    const tagEnd = findTagEnd(source, tagStart + 1);
    // An unterminated tag ends the scan: nothing after it can be trusted.
    if (tagEnd < 0) break;
    const tag = readTag(source, tagStart + 1, tagEnd);
    cursor = tagEnd + 1;
    if (!tag) continue;

    if (tag.name === "script" || tag.name === "style") {
      if (!tag.closing) {
        const closeAt = lower.indexOf(`</${tag.name}`, cursor);
        cursor = closeAt < 0 ? source.length : closeAt;
      }
    } else if (tag.name === "footer") {
      if (!tag.closing) footerDepth = Math.min(footerDepth + 1, MAX_FOOTER_DEPTH);
      else footerDepth = Math.max(footerDepth - 1, 0);
    } else if (tag.name === "a") {
      finish();
      if (!tag.closing && tag.href !== null) {
        const href = resolveHref(tag.href, baseUrl);
        if (href) open = { href, text: "", inFooter: footerDepth > 0 };
      }
    }
  }
  finish();
  return candidates.slice(0, MAX_DISCOVERY_LINK_CANDIDATES);
}

function parsePageUrl(pageUrl) {
  try {
    const url = new URL(String(pageUrl));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function koreanLanguage(language) {
  return typeof language === "string" && language.trim().toLowerCase().startsWith("ko");
}

// The page path's first segment when it names a locale ("/ko", "/en/",
// "/zh-cn/app"), or "". Read from a bounded slice of the path (ruling R17).
export function pageLocale(pathname) {
  const head = String(pathname ?? "").slice(0, MAX_LOCALE_PATH_CHARS);
  if (head[0] !== "/") return "";
  const end = head.indexOf("/", 1);
  const segment = end < 0 ? head.slice(1) : head.slice(1, end);
  return LOCALE_SEGMENT.test(segment) ? segment : "";
}

// The places to look:
// - `homes`: the page's own home page, then the company's main site (the
//   registrable domain and www; both, since redirects are not followed);
// - `localeHomes`: the locale's home page (`/ko/`) on the page's origin and
//   on the main site, to be read only where the plain home page redirected,
//   and never the page itself;
// - `addresses`: well-known addresses per kind, most likely first. The main
//   site is www, or the apex when www could not be reached at all
//   (`wwwUnreachable`); on a shared hosting platform there is none.
// `wwwHome` is the www home page whose failure decides that.
export function discoveryCandidates(pageUrl, { language = "", wwwUnreachable = false } = {}) {
  const page = parsePageUrl(pageUrl);
  if (!page) return { homes: [], localeHomes: [], wwwHome: "", addresses: { privacy: [], terms: [] } };
  const ownHome = `https://${page.host}/`;
  const pageIsHome = page.pathname === "/" && !page.search;
  const homes = [];
  const seen = new Set([ownHome]);
  if (!pageIsHome) homes.push(ownHome);
  const domain = registrableDomain(page.hostname);
  const hasMainSite = Boolean(domain) && !SHARED_HOSTING_DOMAINS.includes(domain);
  if (hasMainSite) {
    for (const host of [domain, `www.${domain}`]) {
      const home = `https://${host}/`;
      if (seen.has(home)) continue;
      seen.add(home);
      homes.push(home);
    }
  }
  const mainHost = hasMainSite ? (wwwUnreachable ? domain : `www.${domain}`) : "";

  const locale = pageLocale(page.pathname);
  const localeHomes = [];
  if (locale) {
    const pageIsLocaleHome = !page.search && (page.pathname === `/${locale}` || page.pathname === `/${locale}/`);
    for (const host of [page.host, mainHost]) {
      if (!host || (host === page.host && pageIsLocaleHome)) continue;
      const home = `https://${host}/${locale}/`;
      if (!localeHomes.includes(home)) localeHomes.push(home);
    }
  }

  // Per kind: Korean shop-builder paths on the page's origin first when the
  // page is Korean; then the main site's `/<locale>/privacy`, the main site's
  // `/privacy`, the origin's `/privacy`; then the other paths, the origin's
  // before the main site's.
  const korean = koreanLanguage(language);
  const addresses = {};
  for (const kind of KINDS) {
    const urls = [];
    const add = (host, path) => {
      if (!host) return;
      const url = `https://${host}${path}`;
      if (!urls.includes(url)) urls.push(url);
    };
    if (korean) for (const path of KOREAN_SHOP_PATHS[kind]) add(page.host, path);
    const [first, ...rest] = KNOWN_PATHS[kind];
    if (locale) add(mainHost, `/${locale}${first}`);
    add(mainHost, first);
    add(page.host, first);
    for (const path of rest) {
      add(page.host, path);
      add(mainHost, path);
    }
    addresses[kind] = urls;
  }
  return { homes, localeHomes, wwwHome: hasMainSite ? `https://www.${domain}/` : "", addresses };
}

// The page's own host: the search and its result belong to it.
function hostKey(pageUrl) {
  const page = parsePageUrl(pageUrl);
  return page ? page.host.toLowerCase() : "";
}

// `fetchHtml(url)` resolves to a home page's HTML text and rejects on a
// redirect (code REDIRECTED) or failure (code NETWORK_ERROR when the host gave
// no answer at all). `fetchDocument(url, context)` (the `context` given to
// `discover`, for example the tab) resolves to the site-document
// answer ({ ok, kind, code }). `now()` is the clock in ms; `setTimer` and
// `clearTimer` end a search that runs past its deadline.
export function createDocumentDiscovery({
  fetchHtml,
  fetchDocument,
  now = () => Date.now(),
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = (timer) => clearTimeout(timer)
} = {}) {
  if (typeof fetchHtml !== "function") throw new TypeError("fetchHtml is required");
  if (typeof fetchDocument !== "function") throw new TypeError("fetchDocument is required");
  const cache = new Map();
  const running = new Map();

  function readCache(key) {
    const entry = cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      cache.delete(key);
      return undefined;
    }
    return entry.found;
  }

  function remember(key, found) {
    const at = now();
    for (const [name, entry] of cache) if (entry.expiresAt <= at) cache.delete(name);
    cache.delete(key);
    cache.set(key, { found, expiresAt: at + DISCOVERY_CACHE_TTL_MS });
    while (cache.size > MAX_DISCOVERY_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  }

  // `run.found` fills as documents are found; `run.expired` stops the search
  // before its next request once the deadline has passed.
  async function search(pageUrl, kinds, language, context, run) {
    const found = run.found;
    const spent = { privacy: 0, terms: 0 };
    const probed = { privacy: 0, terms: 0 };
    const tried = { privacy: new Set(), terms: new Set() };
    const deadline = now() + DISCOVERY_DEADLINE_MS;
    let stale = false;
    const missing = () => kinds.filter((kind) => !found[kind]);
    const stopped = () => {
      if (now() >= deadline) run.expired = true;
      return stale || run.expired;
    };

    // Fetches one candidate for `kind`, a link read on a home page or a
    // well-known address (`probe`); true when it is that kind's document.
    async function confirm(kind, url, via, probe) {
      if (stopped() || tried[kind].has(url)) return false;
      if (probe ? probed[kind] >= MAX_DISCOVERY_PROBES_PER_KIND : spent[kind] >= MAX_DISCOVERY_LINK_CONFIRMATIONS_PER_KIND) return false;
      tried[kind].add(url);
      if (probe) probed[kind] += 1;
      else spent[kind] += 1;
      let answer;
      try {
        answer = await fetchDocument(url, context);
      } catch {
        return false;
      }
      if (answer?.code === "STALE_PAGE") stale = true;
      // A privacy policy found while looking for terms is not terms.
      if (answer?.ok === true && (answer.kind === kind || (!probe && !answer.kind))) {
        found[kind] = { url, via };
        return true;
      }
      return false;
    }

    const page = parsePageUrl(pageUrl);
    // Home page -> "read" | "redirected" | "unreachable" | "failed".
    const outcomes = new Map();

    async function readHome(home) {
      let html;
      try {
        html = await fetchHtml(home);
      } catch (error) {
        const code = error?.code;
        outcomes.set(home, code === "REDIRECTED" ? "redirected" : code === "NETWORK_ERROR" ? "unreachable" : "failed");
        return;
      }
      outcomes.set(home, "read");
      const ranked = rankDocumentLinks(extractLinkCandidatesFromHtml(html, home), home);
      const via = new URL(home).host === page.host ? "home" : "main_site";
      for (const kind of missing()) {
        for (const url of ranked[kind]) {
          if (stopped()) break;
          if (!isSameSiteFamily(pageUrl, url)) continue;
          if (await confirm(kind, url, via, false)) break;
        }
      }
    }

    const { homes, wwwHome } = discoveryCandidates(pageUrl, { language });
    let homeFetches = 0;
    for (const home of homes) {
      if (missing().length === 0 || stopped() || homeFetches >= MAX_DISCOVERY_HOME_FETCHES) break;
      homeFetches += 1;
      await readHome(home);
    }

    // Now that the home pages answered, the main site is known: www, or the
    // apex when www gave no answer at all.
    const { localeHomes, addresses } = discoveryCandidates(pageUrl, {
      language,
      wwwUnreachable: Boolean(wwwHome) && outcomes.get(wwwHome) === "unreachable"
    });
    // A plain home page that redirects often leads to the locale's own home
    // page; it is read directly, since redirects are not followed.
    let localeFetches = 0;
    for (const home of localeHomes) {
      if (missing().length === 0 || stopped() || localeFetches >= MAX_DISCOVERY_LOCALE_HOME_FETCHES) break;
      if (outcomes.get(`${new URL(home).origin}/`) !== "redirected") continue;
      localeFetches += 1;
      await readHome(home);
    }

    for (const kind of missing()) {
      for (const url of addresses[kind]) {
        if (stopped() || probed[kind] >= MAX_DISCOVERY_PROBES_PER_KIND) break;
        const via = new URL(url).host === page.host ? "known_address" : "main_site";
        if (await confirm(kind, url, via, true)) break;
      }
    }
    return { found, complete: !stale && !run.expired };
  }

  // The search, answered by its deadline at the latest: a request still out
  // then is left to finish, unread, and nothing after it is asked.
  function searchWithDeadline(pageUrl, kinds, language, context) {
    const run = { found: {}, expired: false };
    let timer = null;
    const deadline = new Promise((resolve) => {
      timer = setTimer(() => {
        run.expired = true;
        resolve({ found: { ...run.found }, complete: false });
      }, DISCOVERY_DEADLINE_MS);
    });
    return Promise.race([search(pageUrl, kinds, language, context, run), deadline]).finally(() => clearTimer(timer));
  }

  // -> { found: { privacy?: { url, via }, terms?: { url, via } }, complete }.
  // `complete` is false when the search for a kind was cut short (the page
  // changed, or the deadline passed): its "not found" is no verdict.
  async function discover(pageUrl, kinds, { language = "", context } = {}) {
    const wanted = KINDS.filter((kind) => Array.isArray(kinds) && kinds.includes(kind));
    const host = hostKey(pageUrl);
    if (!host || wanted.length === 0) return { found: {}, complete: false };
    const result = {};
    const toSearch = [];
    for (const kind of wanted) {
      const cached = readCache(`${host}|${kind}`);
      if (cached === undefined) toSearch.push(kind);
      else if (cached) result[kind] = cached;
    }
    if (toSearch.length === 0) return { found: result, complete: true };

    const runKey = `${host}|${toSearch.join(",")}`;
    let run = running.get(runKey);
    if (!run) {
      run = searchWithDeadline(pageUrl, toSearch, language, context).finally(() => running.delete(runKey));
      running.set(runKey, run);
    }
    const { found, complete } = await run;
    // A cut-short search is not a verdict about the site: nothing is remembered.
    if (complete) for (const kind of toSearch) remember(`${host}|${kind}`, found[kind] || null);
    for (const kind of toSearch) if (found[kind]) result[kind] = found[kind];
    return { found: result, complete };
  }

  return Object.freeze({ discover });
}
