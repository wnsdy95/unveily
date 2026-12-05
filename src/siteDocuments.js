// FETCH_SITE_DOCUMENT (design §5): the popup found a privacy policy or terms
// link on the current page and asks the service worker to read it. The fetch
// carries no cookies or credentials, is https only and never follows a
// redirect (ruling R24): a redirect is answered with REDIRECTED so the popup
// can offer to open the document in a tab. The extracted text is bounded like
// the saved-policy pipeline and checked to be a policy; successes are kept in
// this worker's memory for 30 minutes, so a stopped worker simply fetches
// again. Addresses are never logged.

import { MAX_POLICY_ANALYSIS_CHARS, analyzePolicy } from "./analyzer.js";
import { fetchPolicyDocument, validatePolicyFetchUrl } from "./backgroundSecurity.js";
import { extractPolicyDocumentFromHtml } from "./policyMonitor.js";
import { normalizePolicyText } from "./policySnapshots.js";
import { detectDocumentKind } from "./policyText.js";
import { isSameSiteFamily } from "./siteFamilies.js";

export const SITE_DOCUMENT_CACHE_TTL_MS = 30 * 60 * 1000;
export const MAX_SITE_DOCUMENT_CACHE_ENTRIES = 50;
export const MIN_SITE_DOCUMENT_TEXT_CHARS = 400;
const MAX_SITE_DOCUMENT_TITLE_CHARS = 512;

function extractSiteDocument(fetched) {
  const mimeType = String(fetched.contentType || "").split(";", 1)[0].trim().toLowerCase();
  return mimeType === "text/plain"
    ? { text: normalizePolicyText(fetched.text), title: "" }
    : extractPolicyDocumentFromHtml(fetched.text);
}

function isWebPageUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

// `currentTopDocument(tabId)` resolves to { tab, documentId } for the tab's
// live top-level document, or null; it decides STALE_PAGE.
export function createSiteDocumentFetcher({
  currentTopDocument,
  fetchDocument = (url) => fetchPolicyDocument(url, { reportRedirects: true }),
  now = () => Date.now()
} = {}) {
  if (typeof currentTopDocument !== "function") throw new TypeError("currentTopDocument is required");
  const cache = new Map();
  const loads = new Map();

  function readCache(url) {
    const entry = cache.get(url);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      cache.delete(url);
      return null;
    }
    return entry.document;
  }

  // Keyed by the address normalized by validatePolicyFetchUrl (no fragment).
  // Since redirects are not followed, it is also the final address. Only
  // successes are kept.
  function remember(url, document) {
    const at = now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= at) cache.delete(key);
    }
    cache.delete(url);
    cache.set(url, { document, expiresAt: at + SITE_DOCUMENT_CACHE_TTL_MS });
    while (cache.size > MAX_SITE_DOCUMENT_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  }

  async function fetchOnce(url) {
    let fetched;
    try {
      fetched = await fetchDocument(url);
    } catch (error) {
      return { ok: false, code: error?.code === "REDIRECTED" ? "REDIRECTED" : "FETCH_FAILED" };
    }
    try {
      return judgeFetched(url, fetched);
    } catch {
      // Nothing thrown while reading the document escapes the code contract.
      return { ok: false, code: "FETCH_FAILED" };
    }
  }

  function judgeFetched(url, fetched) {
    const extracted = extractSiteDocument(fetched);
    const fullText = String(extracted.text || "");
    const text = fullText.slice(0, MAX_POLICY_ANALYSIS_CHARS);
    if (text.length < MIN_SITE_DOCUMENT_TEXT_CHARS) return { ok: false, code: "TOO_LITTLE_TEXT" };
    const title = String(extracted.title || "").slice(0, MAX_SITE_DOCUMENT_TITLE_CHARS);
    // Ruling R9: the popup passes `truncated` on to analyzePolicy, as here.
    const truncated = fullText.length > MAX_POLICY_ANALYSIS_CHARS;
    // The same check the popup's own analysis makes, so a document returned
    // here is one the popup can judge.
    if (!analyzePolicy(text, { title, truncated })?.ok) return { ok: false, code: "NOT_POLICY" };
    const document = Object.freeze({
      finalUrl: fetched.url,
      title,
      text,
      truncated,
      kind: detectDocumentKind({ title, text })
    });
    remember(url, document);
    return { ok: true, document };
  }

  // One network request per address at a time; a second request for the same
  // document waits for the first.
  function load(url) {
    const cached = readCache(url);
    if (cached) return Promise.resolve({ ok: true, document: cached });
    const pending = loads.get(url);
    if (pending) return pending;
    const started = fetchOnce(url).finally(() => loads.delete(url));
    loads.set(url, started);
    return started;
  }

  // The tab's page address while its top document is still `documentId`.
  async function currentPageUrl(tabId, documentId) {
    try {
      const context = await currentTopDocument(tabId);
      const pageUrl = context?.tab?.url || "";
      return context && context.documentId === documentId && isWebPageUrl(pageUrl) ? pageUrl : "";
    } catch {
      return "";
    }
  }

  async function contextMatches(tabId, documentId) {
    return Boolean(await currentPageUrl(tabId, documentId));
  }

  // -> { ok: true, url, finalUrl, title, text, truncated, kind }
  //  | { ok: false, code: INVALID_URL | STALE_PAGE | OTHER_SITE | REDIRECTED | FETCH_FAILED | TOO_LITTLE_TEXT | NOT_POLICY }
  async function fetchForPage(tabId, documentId, rawUrl) {
    let url;
    try {
      url = validatePolicyFetchUrl(rawUrl).href;
    } catch {
      return { ok: false, code: "INVALID_URL" };
    }
    const pageUrl = await currentPageUrl(tabId, documentId);
    if (!pageUrl) return { ok: false, code: "STALE_PAGE" };
    // Ruling R37: only the page's own domain or a sister domain is requested.
    if (!isSameSiteFamily(pageUrl, url)) return { ok: false, code: "OTHER_SITE" };
    const loaded = await load(url);
    if (!loaded.ok) return { ok: false, code: loaded.code };
    if (!(await contextMatches(tabId, documentId))) return { ok: false, code: "STALE_PAGE" };
    return { ok: true, url, ...loaded.document };
  }

  return Object.freeze({ fetch: fetchForPage });
}
