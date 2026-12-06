// DISCOVER_SITE_DOCUMENTS (design §1): the current page carries no link to the
// site's privacy policy or terms (an app-style page without a footer), so the
// service worker looks elsewhere on the same site: the home page of the
// page's origin, the company's main site, then well-known addresses.
//
// Pure: the network and the clock are injected. Every request keeps the
// document-fetch rules (R24, R37): https only, no cookies, no redirects, and
// only the page's own registrable domain or a sister domain. At most 3
// home-page fetches, 2 confirmations of ranked home-page links and 4 address
// probes per missing kind per site (at most 3 + 2x2 + 4x2 requests); the
// result, a miss included, is remembered per site family for 30 minutes.
//
// Home pages are page-controlled text. They are scanned by index, never with
// a regular expression over the whole document (ruling R17), and bounded.

import { rankDocumentLinks, MAX_DOCUMENT_LINK_HREF_LENGTH, MAX_DOCUMENT_LINK_TEXT_LENGTH } from "./documentLinks.js";
import { registrableDomain } from "./publicSuffixRules.js";
import { isSameSiteFamily, siteFamilyOf } from "./siteFamilies.js";

export const MAX_DISCOVERY_HTML_CHARS = 1024 * 1024;
export const MAX_DISCOVERY_LINK_CANDIDATES = 200;
export const DISCOVERY_CACHE_TTL_MS = 30 * 60 * 1000;
export const MAX_DISCOVERY_HOME_FETCHES = 3;
export const MAX_DISCOVERY_LINK_CONFIRMATIONS_PER_KIND = 2;
export const MAX_DISCOVERY_PROBES_PER_KIND = 4;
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

// The places to look: `homes` (the page's own home page, then the company's
// main site) and well-known `addresses` on the page's origin.
export function discoveryCandidates(pageUrl, { language = "" } = {}) {
  const page = parsePageUrl(pageUrl);
  if (!page) return { homes: [], addresses: { privacy: [], terms: [] } };
  const ownHome = `https://${page.host}/`;
  const pageIsHome = page.pathname === "/" && !page.search;
  const homes = [];
  const seen = new Set([ownHome]);
  if (!pageIsHome) homes.push(ownHome);
  const domain = registrableDomain(page.hostname);
  if (domain) {
    for (const host of [domain, `www.${domain}`]) {
      const home = `https://${host}/`;
      if (seen.has(home)) continue;
      seen.add(home);
      homes.push(home);
    }
  }

  const korean = koreanLanguage(language);
  const addresses = {};
  for (const kind of KINDS) {
    const paths = KNOWN_PATHS[kind];
    const ordered = korean
      ? [...KOREAN_SHOP_PATHS[kind], ...paths.filter((path) => !KOREAN_SHOP_PATHS[kind].includes(path))]
      : paths;
    addresses[kind] = ordered.map((path) => `https://${page.host}${path}`);
  }
  return { homes, addresses };
}

function familyKey(pageUrl) {
  const page = parsePageUrl(pageUrl);
  if (!page) return "";
  const domain = registrableDomain(page.hostname);
  return siteFamilyOf(domain || page.hostname);
}

// `fetchHtml(url)` resolves to a home page's HTML text and rejects on a
// redirect or failure. `fetchDocument(url, context)` (the `context` given to
// `discover`, for example the tab) resolves to the site-document
// answer ({ ok, kind, code }). `now()` is the clock in ms.
export function createDocumentDiscovery({ fetchHtml, fetchDocument, now = () => Date.now() } = {}) {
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

  async function search(pageUrl, kinds, language, context) {
    const found = {};
    const spent = { privacy: 0, terms: 0 };
    const probed = { privacy: 0, terms: 0 };
    const tried = { privacy: new Set(), terms: new Set() };
    let stale = false;
    const missing = () => kinds.filter((kind) => !found[kind]);

    // Fetches one candidate for `kind`; true when it is that kind's document.
    async function confirm(kind, url, via) {
      const probe = via === "known_address";
      if (tried[kind].has(url)) return false;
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

    const { homes, addresses } = discoveryCandidates(pageUrl, { language });
    const page = parsePageUrl(pageUrl);
    let homeFetches = 0;
    for (const home of homes) {
      if (missing().length === 0 || stale || homeFetches >= MAX_DISCOVERY_HOME_FETCHES) break;
      homeFetches += 1;
      let html;
      try {
        html = await fetchHtml(home);
      } catch {
        continue;
      }
      const ranked = rankDocumentLinks(extractLinkCandidatesFromHtml(html, home), home);
      const via = new URL(home).host === page.host ? "home" : "main_site";
      for (const kind of missing()) {
        for (const url of ranked[kind]) {
          if (stale) break;
          if (!isSameSiteFamily(pageUrl, url)) continue;
          if (await confirm(kind, url, via)) break;
        }
      }
    }

    for (const kind of missing()) {
      for (const url of addresses[kind]) {
        if (stale) break;
        if (await confirm(kind, url, "known_address")) break;
      }
    }
    return { found, stale };
  }

  // -> { privacy?: { url, via }, terms?: { url, via } }
  async function discover(pageUrl, kinds, { language = "", context } = {}) {
    const wanted = KINDS.filter((kind) => Array.isArray(kinds) && kinds.includes(kind));
    const family = familyKey(pageUrl);
    if (!family || wanted.length === 0) return {};
    const result = {};
    const toSearch = [];
    for (const kind of wanted) {
      const cached = readCache(`${family}|${kind}`);
      if (cached === undefined) toSearch.push(kind);
      else if (cached) result[kind] = cached;
    }
    if (toSearch.length === 0) return result;

    const runKey = `${family}|${toSearch.join(",")}`;
    let run = running.get(runKey);
    if (!run) {
      run = search(pageUrl, toSearch, language, context).finally(() => running.delete(runKey));
      running.set(runKey, run);
    }
    const { found, stale } = await run;
    // A changed page is not a verdict about the site: nothing is remembered.
    if (!stale) for (const kind of toSearch) remember(`${family}|${kind}`, found[kind] || null);
    for (const kind of toSearch) if (found[kind]) result[kind] = found[kind];
    return result;
  }

  return Object.freeze({ discover });
}
