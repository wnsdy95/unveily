// Ad-cookie blocking (design 2026-12-06 §4). Chrome's content settings block
// the cookies of the ad companies seen on a site, on that site only:
//
//   chrome.contentSettings.cookies.set({
//     primaryPattern: "*://*.<ad domain>/*",  // the cookie's own (request) URL
//     secondaryPattern: "*://*.<site>/*",     // the top-level page
//     setting: "block"
//   })
//
// The primary URL is the cookie's origin and the secondary URL the top-level
// frame (https://developer.chrome.com/docs/extensions/reference/api/contentSettings,
// "Content setting patterns" and ContentSetting.set). `*.` covers the domain
// and all its subdomains. Requests themselves are never blocked. An entry is
// usually a registrable domain; on a protected domain it is the ad host
// itself (bc.ds.kakao.com, ruling R-T5a), so the rule covers that host only.
//
// `contentSettings` is an optional permission asked for at the click, and
// Chrome defines chrome.contentSettings only once it is granted: the API is
// read through a getter at every use. The API cannot remove one rule, only
// clear all of this extension's rules, so the stored list (`cookieBlockRules`
// in chrome.storage.local) is the source of truth: undoing a site clears
// every rule and re-applies the other sites (Review Focus 2). A re-apply
// that stops half way is marked (in memory and chrome.storage.session) and
// repeated before the next change, or when the worker starts again.

import { registrableDomain } from "./publicSuffixRules.js";

export const COOKIE_BLOCK_RULES_KEY = "cookieBlockRules";
export const CONTENT_SETTINGS_PERMISSION = "contentSettings";
export const MAX_COOKIE_BLOCK_SITES = 300;
export const MAX_COOKIE_BLOCK_DOMAINS = 16;
// chrome.storage.session: Chrome's rules may differ from the stored list.
export const COOKIE_BLOCK_RESYNC_KEY = "cookieBlockNeedsResync";
const COOKIE_BLOCK_VIAS = new Set(["button", "auto"]);
const MAX_DOMAIN_CHARS = 253;
const MAX_LABEL_CHARS = 63;
// Raw entries read before the newest MAX_COOKIE_BLOCK_SITES are kept.
const MAX_STORED_SITES_READ = MAX_COOKIE_BLOCK_SITES * 2;
const MAX_DOMAINS_READ = MAX_COOKIE_BLOCK_DOMAINS * 4;
const EPOCH = new Date(0).toISOString();
const LABEL_CHARS = /^[a-z0-9-]+$/;
const DIGITS = /^[0-9]+$/;

// A lower-case domain name of two or more labels that can stand in a content
// setting pattern after "*.": no wildcard, IP address, port or single label.
export function isBlockableDomain(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_DOMAIN_CHARS) return false;
  const labels = value.split(".");
  if (labels.length < 2 || DIGITS.test(labels[labels.length - 1])) return false;
  return labels.every(
    (label) =>
      label.length > 0 &&
      label.length <= MAX_LABEL_CHARS &&
      LABEL_CHARS.test(label) &&
      !label.startsWith("-") &&
      !label.endsWith("-")
  );
}

// The site a page's rules are scoped to: its registrable domain, or "" for a
// page no rule can name (an IP address, localhost, a non-web page).
export function cookieBlockSite(pageUrl) {
  let url;
  try {
    url = new URL(String(pageUrl || ""));
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const site = registrableDomain(url.hostname);
  return isBlockableDomain(site) ? site : "";
}

export function cookieBlockRule(domain, site) {
  return { primaryPattern: `*://*.${domain}/*`, secondaryPattern: `*://*.${site}/*`, setting: "block" };
}

function blockableDomains(value, limit = MAX_COOKIE_BLOCK_DOMAINS) {
  const domains = [];
  for (const domain of Array.isArray(value) ? value.slice(0, MAX_DOMAINS_READ) : []) {
    if (domains.length >= limit) break;
    if (isBlockableDomain(domain) && !domains.includes(domain)) domains.push(domain);
  }
  return domains;
}

function timeOf(entry) {
  const at = Date.parse(entry.at);
  return Number.isFinite(at) ? at : 0;
}

// Oldest first; equal times keep their stored order.
function sitesByAge(sites) {
  return Object.keys(sites)
    .map((site, index) => ({ site, index, at: timeOf(sites[site]) }))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map((item) => item.site);
}

// Drops the oldest sites beyond the cap; true when one was dropped. `keep`,
// the site being blocked, is never dropped: its time comes from a clock that
// may have been set back.
function evictOldest(rules, keep = "") {
  const candidates = sitesByAge(rules.sites).filter((site) => site !== keep);
  let count = Object.keys(rules.sites).length;
  let evicted = false;
  while (count > MAX_COOKIE_BLOCK_SITES && candidates.length > 0) {
    delete rules.sites[candidates.shift()];
    count -= 1;
    evicted = true;
  }
  return evicted;
}

// Only the known shape is read back: `{ sites: { [site]: { domains, at, via } } }`.
export function normalizeCookieBlockRules(value) {
  const rules = { sites: {} };
  const raw = value && typeof value === "object" ? value.sites : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return rules;
  for (const [site, entry] of Object.entries(raw).slice(0, MAX_STORED_SITES_READ)) {
    if (!isBlockableDomain(site) || !entry || typeof entry !== "object") continue;
    const domains = blockableDomains(entry.domains);
    if (domains.length === 0) continue;
    const at = typeof entry.at === "string" && Number.isFinite(Date.parse(entry.at)) ? entry.at : EPOCH;
    rules.sites[site] = { domains, at, via: COOKIE_BLOCK_VIAS.has(entry.via) ? entry.via : "button" };
  }
  evictOldest(rules);
  return rules;
}

function copyRules(rules) {
  return { sites: Object.fromEntries(Object.entries(rules.sites).map(([site, entry]) => [site, { ...entry, domains: [...entry.domains] }])) };
}

function hasSites(rules) {
  return Object.keys(rules.sites).length > 0;
}

function namesContentSettings(change) {
  return Array.isArray(change?.permissions) && change.permissions.includes(CONTENT_SETTINGS_PERMISSION);
}

// `contentSettings`: a function returning chrome.contentSettings (undefined
// until the permission is granted). `storage`: chrome.storage.local (trusted
// contexts only). `session`: chrome.storage.session, which keeps the resync
// mark for a worker started again. `permissions`: chrome.permissions, whose
// onRemoved and onAdded events are listened to from creation (the worker's
// top level).
export function createCookieBlocks({ contentSettings, storage, session = null, permissions, now = () => Date.now() } = {}) {
  if (typeof contentSettings !== "function") throw new TypeError("contentSettings must be a getter");
  if (!storage || typeof storage.get !== "function") throw new TypeError("storage is required");
  let queue = Promise.resolve();
  // Chrome's rules may differ from the stored list: a re-apply (clear, then
  // every site's rules) stopped half way. Read from session storage once.
  let needsResync = false;
  let resyncRead = false;

  // One change at a time, in the order asked: a clear must never fall
  // between another call's sets. Each first repairs a re-apply that stopped
  // half way, unless it re-applies everything itself.
  function serialized(task, { resync = true } = {}) {
    const step = async () => {
      if (resync) await resyncIfMarked();
      return task();
    };
    const run = queue.then(step, step);
    queue = run.catch(() => {});
    return run;
  }

  function cookieSettings() {
    try {
      const cookies = contentSettings()?.cookies;
      return cookies && typeof cookies.set === "function" && typeof cookies.clear === "function" ? cookies : null;
    } catch {
      return null;
    }
  }

  // `denied`: Chrome says the permission is not granted (not merely unknown).
  async function permissionState() {
    const api = Boolean(cookieSettings());
    if (typeof permissions?.contains !== "function") return { permission: api, denied: false };
    try {
      const granted = (await permissions.contains({ permissions: [CONTENT_SETTINGS_PERMISSION] })) === true;
      return { permission: api && granted, denied: !granted };
    } catch {
      return { permission: false, denied: false };
    }
  }

  async function hasPermission() {
    return (await permissionState()).permission;
  }

  async function load() {
    const stored = await storage.get(COOKIE_BLOCK_RULES_KEY);
    return normalizeCookieBlockRules(stored?.[COOKIE_BLOCK_RULES_KEY]);
  }

  async function save(rules) {
    await storage.set({ [COOKIE_BLOCK_RULES_KEY]: rules });
  }

  async function forget() {
    if (typeof storage.remove === "function") await storage.remove(COOKIE_BLOCK_RULES_KEY);
    else await save({ sites: {} });
  }

  async function applySite(cookies, site, domains) {
    for (const domain of domains) await cookies.set(cookieBlockRule(domain, site));
  }

  async function mark(value) {
    resyncRead = true;
    if (needsResync === value) return;
    needsResync = value;
    try {
      if (value) await session?.set?.({ [COOKIE_BLOCK_RESYNC_KEY]: true });
      else await session?.remove?.(COOKIE_BLOCK_RESYNC_KEY);
    } catch {
      // The mark in memory still holds while this worker lives.
    }
  }

  async function marked() {
    if (!resyncRead) {
      resyncRead = true;
      try {
        needsResync = needsResync || (await session?.get?.(COOKIE_BLOCK_RESYNC_KEY))?.[COOKIE_BLOCK_RESYNC_KEY] === true;
      } catch {
        // Unreadable: nothing is known to need repair.
      }
    }
    return needsResync;
  }

  // Chrome's rules made equal to the stored list. Marked while it runs: a
  // failure, or a worker stopped part way, leaves the mark for the next
  // change (or the next worker) to repeat it.
  async function applyAll(cookies, rules) {
    await mark(true);
    await cookies.clear({});
    for (const site of sitesByAge(rules.sites)) await applySite(cookies, site, rules.sites[site].domains);
    await mark(false);
  }

  async function resyncIfMarked() {
    if (!(await marked())) return { ok: true, resynced: false };
    const cookies = cookieSettings();
    if (!cookies) return { ok: false, code: "NO_PERMISSION" };
    try {
      await applyAll(cookies, await load());
    } catch {
      return { ok: false, code: "RESYNC_FAILED" };
    }
    return { ok: true, resynced: true };
  }

  // A list stored while Chrome says the permission is gone outlived its
  // removal (the event was missed): it is cleared as on removal.
  async function loadForReading() {
    const [rules, { permission, denied }] = await Promise.all([load(), permissionState()]);
    if (denied && hasSites(rules)) {
      await forget();
      return { rules: { sites: {} }, permission };
    }
    return { rules, permission };
  }

  function block(site, domains, via = "button") {
    return serialized(async () => {
      const wanted = blockableDomains(domains);
      if (!isBlockableDomain(site) || wanted.length === 0) return { ok: false, code: "NO_AD_COMPANIES" };
      const cookies = cookieSettings();
      if (!cookies) return { ok: false, code: "NO_PERMISSION" };
      const rules = await load();
      const before = copyRules(rules);
      const previous = rules.sites[site] || null;
      const merged = blockableDomains([...(previous?.domains || []), ...wanted]);
      const added = merged.filter((domain) => !previous?.domains.includes(domain));
      const requestedVia = COOKIE_BLOCK_VIAS.has(via) ? via : "button";
      // A block the user asked for stays theirs when the automatic one adds to it.
      const entryVia = requestedVia === "auto" && previous?.via === "button" ? "button" : requestedVia;
      // After every page load in automatic mode: nothing new, nothing to write.
      if (previous && added.length === 0 && requestedVia === "auto") return { ok: true, site, domains: [...merged] };
      delete rules.sites[site];
      rules.sites[site] = { domains: merged, at: new Date(now()).toISOString(), via: entryVia };
      const evicted = evictOldest(rules, site);
      await save(rules);
      try {
        // An evicted site's rules must leave Chrome too: only a clear can do
        // that. Otherwise the rules already set stay, and only new ones are added.
        if (evicted) await applyAll(cookies, rules);
        else await applySite(cookies, site, added);
      } catch {
        await save(before);
        const current = cookieSettings();
        if (current) await applyAll(current, before).catch(() => {});
        return { ok: false, code: current ? "BLOCK_FAILED" : "NO_PERMISSION" };
      }
      return { ok: true, site, domains: [...merged] };
    });
  }

  function unblock(site) {
    return serialized(async () => {
      const rules = await load();
      if (!isBlockableDomain(site) || !Object.hasOwn(rules.sites, site)) return { ok: true };
      const before = copyRules(rules);
      delete rules.sites[site];
      await save(rules);
      const cookies = cookieSettings();
      // Without the permission there is no rule in force to take away.
      if (!cookies) return { ok: true };
      // Marked until every other site's rules are back (see applyAll).
      await mark(true);
      try {
        await cookies.clear({});
      } catch {
        // Kept blocked; Chrome's rules are made equal to the list before the next change.
        await save(before);
        return { ok: false, code: "UNBLOCK_FAILED" };
      }
      try {
        for (const other of sitesByAge(rules.sites)) await applySite(cookies, other, rules.sites[other].domains);
      } catch {
        // The site is unblocked; the others are applied again before the next change.
        return { ok: false, code: "UNBLOCK_FAILED" };
      }
      await mark(false);
      return { ok: true };
    });
  }

  // A clear leaves nothing to repair first.
  function unblockAll() {
    return serialized(
      async () => {
        await save({ sites: {} });
        const cookies = cookieSettings();
        if (!cookies) return { ok: true };
        try {
          await applyAll(cookies, { sites: {} });
        } catch {
          return { ok: false, code: "UNBLOCK_FAILED" };
        }
        return { ok: true };
      },
      { resync: false }
    );
  }

  function reapplyAll() {
    return serialized(
      async () => {
        const cookies = cookieSettings();
        if (!cookies) return { ok: false, code: "NO_PERMISSION" };
        try {
          await applyAll(cookies, await load());
        } catch {
          return { ok: false, code: "REAPPLY_FAILED" };
        }
        return { ok: true };
      },
      { resync: false }
    );
  }

  // For a worker that starts: repairs a re-apply an earlier worker left half
  // done (chrome.storage.session outlives a stopped worker).
  function resyncIfNeeded() {
    return serialized(resyncIfMarked, { resync: false });
  }

  // Newest first.
  function list() {
    return serialized(async () => {
      const { rules } = await loadForReading();
      return sitesByAge(rules.sites)
        .reverse()
        .map((site) => ({ site, ...rules.sites[site], domains: [...rules.sites[site].domains] }));
    });
  }

  function stateFor(site) {
    return serialized(async () => {
      const { rules, permission } = await loadForReading();
      const known = isBlockableDomain(site) ? site : "";
      const entry = known && Object.hasOwn(rules.sites, known) ? rules.sites[known] : null;
      return { site: known, domains: entry ? [...entry.domains] : [], via: entry ? entry.via : null, permission };
    });
  }

  // Spec §4: removing the permission forgets every blocked site. Granting it
  // again re-applies exactly the stored list, clearing any rule Chrome kept
  // from before.
  permissions?.onRemoved?.addListener?.((change) => {
    if (namesContentSettings(change)) void serialized(forget).catch(() => {});
  });
  permissions?.onAdded?.addListener?.((change) => {
    if (namesContentSettings(change)) void reapplyAll().catch(() => {});
  });

  return Object.freeze({ block, unblock, unblockAll, list, stateFor, reapplyAll, resyncIfNeeded, hasPermission });
}
