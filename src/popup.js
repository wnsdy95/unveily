import { analyzeObservationDelta, analyzePolicy, analyzerText } from "./analyzer.js";
import { adCookieCompanyCount, adCookieDomains, analyzeBehavior } from "./behavior.js";
import { cookieBlockSite } from "./cookieBlocks.js";
import { buildVerdict, levelScore } from "./verdict.js";
import {
  renderActions,
  renderArea,
  renderLoading,
  renderMessage,
  renderMoreMenu,
  renderVerdict,
  safeDocumentUrl,
  verdictMascotState
} from "./popupView.js";
import { loadCustomVendorRules } from "./customRulesStorage.js";
import {
  buildJsonReport,
  buildMarkdownReport,
  buildReportFileName,
  buildReportPayload,
  downloadTextFile
} from "./report.js";
import {
  deletePolicySnapshot,
  normalizePolicyUrl
} from "./policySnapshots.js";
import {
  applyI18n,
  applyI18nWithoutStorage,
  getLocalePreference,
  localeCode,
  setLocalePreference,
  t
} from "./i18n.js";
import { isSameSiteFamily } from "./siteFamilies.js";
import { documentUrlFingerprint, sanitizeNetworkUrl } from "./backgroundSecurity.js";
import { rankDocumentLinks } from "./documentLinks.js";
import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";
import { recordReducedMotion, reducedMotionQuery } from "./motionPreference.js";
import { applyConsentPlatformChoice, probeConsentPlatforms } from "./consentPlatforms.js";

// The popup answers first (design §7): on open it reads the page and its
// observed activity, fetches the site's own privacy policy and terms, and
// shows one verdict with three areas. It keeps only the raw inputs of the
// current analysis (`lastInputs`) and re-runs the analyzers on every render,
// so a language switch, or a document that lands after one, always renders in
// the chosen language. No result text is cached.
let analysisGeneration = 0;
let lastInputs = null;
let siteMessage = null;
let latestPolicySaveContext = null;
let latestPolicyMonitoringRequiresHttps = false;
let lastPublishedIndicator = "";
let lastMenuHtml = "";
let viewMode = "site";
let pasteAnalysisOk = false;
let pastedAnalysisTimer = null;
let trustedLocalStorageAvailable = false;
let localePreference = "auto";
// The mascot on the verdict card plays once when it changes (popup.css);
// drawn again unchanged, it holds its last frame.
let lastMascotState = "";
const expandedAreas = new Set();
// Areas the user opened or closed: the cookie choices no longer open theirs.
const userToggledAreas = new Set();
// The one pending cookie-choice follow-up (re-check after applying, or a
// fresh read after opening the site's settings).
let consentTimer = null;
// Only the latest read of the site's choices is kept.
let consentReadSeq = 0;

const MAX_PASTED_POLICY_LENGTH = 120_000;
const PASTED_ANALYSIS_DELAY_MS = 150;
const MAX_DOCUMENT_TITLE_LENGTH = 512;
const DOCUMENT_KINDS = Object.freeze(["privacy", "terms"]);
const AREA_FOR_KIND = Object.freeze({ privacy: "policy", terms: "terms" });
const KIND_FOR_AREA = Object.freeze({ policy: "privacy", terms: "terms" });
const LOCALE_PREFERENCES = new Set(["auto", "ko", "en"]);
const CONSENT_OPTION_KINDS = Object.freeze(["reject_all", "necessary_only", "accept_all"]);
const CONSENT_SOURCES = new Set(["banner", "settings_link", "none"]);
const CONSENT_CURRENT = new Set(["none", "rejected", "necessary_only", "accepted", "unknown"]);
const CONSENT_PLATFORMS = new Set(["onetrust", "cookiebot", "didomi"]);
const CONSENT_PLATFORM_STATES = new Set(["none", "rejected", "accepted", "stored", "unknown"]);
const MAX_CONSENT_OPTION_ID_LENGTH = 16;
const MAX_CONSENT_LABEL_LENGTH = 60;
// Spec §2: the page is checked again 4 s after a choice is applied, and the
// options are read again 800 ms after the site's cookie settings open.
const CONSENT_RECHECK_DELAY_MS = 4_000;
const COOKIE_SETTINGS_REREAD_DELAY_MS = 800;
// A page-world call the page never lets finish counts as a failure.
const PAGE_WORLD_TIMEOUT_MS = 2_000;
// Spec §4: Chrome's content settings, an optional permission asked for at
// the click; the worker keeps at most 16 domains a site.
const CONTENT_SETTINGS_PERMISSION = "contentSettings";
const MAX_COOKIE_BLOCK_DOMAINS = 16;
const MAX_COOKIE_BLOCK_DOMAIN_LENGTH = 253;
const COOKIE_BLOCK_NOTICE_FOR_CODE = Object.freeze({
  NO_PERMISSION: "needs_permission",
  NO_AD_COMPANIES: "nothing"
});

const siteHostEl = document.querySelector("#siteHost");
const verdictEl = document.querySelector("#verdict");
const areasEl = document.querySelector("#areas");
const actionsEl = document.querySelector("#actions");
const moreMenuButton = document.querySelector("#moreMenuButton");
const moreMenu = document.querySelector("#moreMenu");
const settingsButton = document.querySelector("#settingsButton");
const pastePanel = document.querySelector("#pastePanel");
const policyText = document.querySelector("#policyText");
const statusEl = document.querySelector("#status");
const storageIsolationWarning = document.querySelector("#storageIsolationWarning");

function viewOptions() {
  return { t, tA: analyzerText };
}

async function loadAnalysisVendorRules() {
  return trustedLocalStorageAvailable ? loadCustomVendorRules() : [];
}

function isCurrentAnalysis(generation) {
  return generation === analysisGeneration;
}

function clearLatestAnalysisState() {
  window.clearTimeout(consentTimer);
  consentTimer = null;
  lastInputs = null;
  siteMessage = null;
  latestPolicySaveContext = null;
  latestPolicyMonitoringRequiresHttps = false;
  lastPublishedIndicator = "";
}

function beginAnalysis() {
  analysisGeneration += 1;
  clearLatestAnalysisState();
  return analysisGeneration;
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function setSiteHost(url) {
  try {
    siteHostEl.textContent = new URL(String(url || "")).hostname;
  } catch {
    siteHostEl.textContent = "";
  }
}

// --- Rendering -------------------------------------------------------------

function mascotSettled(state) {
  const settled = state === lastMascotState;
  lastMascotState = state;
  return settled;
}

function analyzeDocument(entry, areaKind) {
  if (!entry) return { state: "not_found" };
  if (entry.state !== "ready") {
    return {
      state: entry.state,
      url: entry.url,
      code: entry.code,
      ...(entry.discovering ? { discovering: true } : {}),
      ...(entry.searched ? { searched: true } : {})
    };
  }
  // Ruling R14: the document's own title helps tell terms from a privacy policy;
  // a document that names neither kind is read as the area it was placed in.
  // The address goes along so the area can offer to open the document.
  return {
    ...analyzePolicy(entry.text, { title: entry.title, truncated: entry.truncated === true, kindHint: areaKind }),
    url: entry.url,
    ...(entry.via ? { via: entry.via } : {})
  };
}

function computeSiteAnalysis(inputs) {
  const observationOff = inputs.network.observationEnabled === false;
  // No request seen for this page means its load was not watched (a tab open
  // before install, or observation just turned on): cookies alone cannot show
  // who received the visit, so behavior is not judged rather than called low.
  const watched = !observationOff && inputs.network.requests.length > 0;
  const behavior = !watched
    ? { level: "unknown" }
    : analyzeBehavior({
        pageUrl: inputs.pageUrl,
        // Ruling R18: the page's own <html lang>, never the browser language.
        pageLanguage: inputs.page.lang,
        requests: inputs.network.requests,
        cookies: inputs.network.cookies,
        consent: inputs.page.consent,
        customVendorRules: inputs.customVendorRules
      });
  // Ruling R-T5a: the ad-cookie block is offered only when this page shows
  // something it can block. The worker works its list out again on its own.
  const adCookiesBlockable =
    watched &&
    Boolean(cookieBlockSite(inputs.pageUrl)) &&
    adCookieDomains({
      pageUrl: inputs.pageUrl,
      requests: inputs.network.requests,
      customVendorRules: inputs.customVendorRules
    }).length > 0;
  const policy = analyzeDocument(inputs.documents.privacy, "privacy");
  const terms = analyzeDocument(inputs.documents.terms, "terms");
  const verdict = buildVerdict({
    behavior,
    policy,
    terms,
    policyText: inputs.documents.privacy?.state === "ready" ? inputs.documents.privacy.text : "",
    adCookiesBlockable
  });
  const behaviorArea = verdict.areas.find((area) => area.id === "behavior");
  if (observationOff && behaviorArea) behaviorArea.observationOff = true;
  const consentChoices = consentChoicesView(inputs.consentChoices, behavior, adCookiesBlockable, inputs.cookieBlock);
  if (consentChoices && behaviorArea) behaviorArea.consentChoices = consentChoices;
  if (watched && behaviorArea?.state === "ready" && inputs.network.snapshot) {
    const delta = analyzeObservationDelta(inputs.network.snapshot, inputs.network.requests, inputs.network.cookies);
    if (delta.hasSnapshot) {
      behaviorArea.facts.push({
        key: "baselineDelta",
        params: { requests: delta.requestDelta, cookies: delta.cookieDelta }
      });
    }
  }
  return { policy, terms, verdict };
}

function renderMenu() {
  const html = renderMoreMenu({
    t,
    canWatchPolicy: viewMode === "site" && Boolean(latestPolicySaveContext),
    canExport: viewMode === "paste" ? pasteAnalysisOk : Boolean(lastInputs),
    storageAvailable: trustedLocalStorageAvailable,
    locale: localePreference
  });
  // Re-rendering an open menu would close a language list the user is in.
  if (html === lastMenuHtml) return;
  lastMenuHtml = html;
  const focusedAction = moreMenu.contains?.(document.activeElement) ? document.activeElement?.dataset?.action : "";
  moreMenu.innerHTML = html;
  if (focusedAction) moreMenu.querySelector?.(`[data-action="${focusedAction}"]`)?.focus?.();
}

function renderSite() {
  if (!lastInputs) return null;
  const { verdict } = computeSiteAnalysis(lastInputs);
  if (viewMode === "site") {
    const view = viewOptions();
    verdictEl.innerHTML = renderVerdict(verdict, { ...view, mascotSettled: mascotSettled(verdictMascotState(verdict)) });
    areasEl.innerHTML = verdict.areas
      .map((area) => renderArea(area, { ...view, expanded: expandedAreas.has(area.id) }))
      .join("");
    actionsEl.innerHTML = renderActions(verdict, { ...view, cookieBlock: cookieBlockView(lastInputs) });
  }
  renderMenu();
  return verdict;
}

function renderSiteMessage() {
  if (!siteMessage || viewMode !== "site") return;
  verdictEl.innerHTML = renderMessage({
    title: t(siteMessage.titleKey),
    detail: t(siteMessage.detailKey),
    mascotSettled: mascotSettled("unknown")
  });
  areasEl.innerHTML = "";
  actionsEl.innerHTML = "";
}

function showSiteMessage(titleKey, detailKey) {
  siteMessage = { titleKey, detailKey };
  renderSiteMessage();
  renderMenu();
}

function renderLoadingState() {
  const view = viewOptions();
  verdictEl.innerHTML = renderLoading({ ...view, mascotSettled: mascotSettled("analyzing") });
  areasEl.innerHTML = ["behavior", "policy", "terms"]
    .map((id) => renderArea({ id, level: "unknown", state: "loading", facts: [], findings: [], positives: [] }, view))
    .join("");
  actionsEl.innerHTML = "";
}

// Renders the current inputs and tells the toolbar badge the overall level
// whenever it changes, so a popup closed before the documents land still
// leaves the best verdict known so far.
function renderAndPublish(generation) {
  if (!isCurrentAnalysis(generation) || !lastInputs) return;
  const verdict = renderSite();
  const level = verdict?.overall?.level || "unknown";
  if (level === lastPublishedIndicator) return;
  lastPublishedIndicator = level;
  const inputs = lastInputs;
  void updateToolbarRiskIndicator(inputs.tabId, {
    level,
    score: levelScore(level),
    source: "popup-page",
    title: inputs.title,
    url: inputs.documentUrl,
    documentId: inputs.documentId
  });
}

function rerenderInCurrentLanguage() {
  if (viewMode === "paste") renderPaste();
  else if (lastInputs) renderSite();
  else if (siteMessage) renderSiteMessage();
  // Still reading the page: the loading card follows the switch too.
  else renderLoadingState();
  renderMenu();
}

// --- Site documents ----------------------------------------------------------

function firstDocumentLink(urls) {
  for (const url of Array.isArray(urls) ? urls : []) {
    const safe = safeDocumentUrl(url);
    if (safe) return safe;
  }
  return "";
}

async function loadSiteDocument(kind, generation) {
  const inputs = lastInputs;
  const entry = inputs?.documents?.[kind];
  if (!inputs || !isCurrentAnalysis(generation) || entry?.state !== "loading" || !entry.url) return;
  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: "FETCH_SITE_DOCUMENT",
      tabId: inputs.tabId,
      documentId: inputs.documentId,
      url: entry.url
    });
  } catch {
    // Review Focus 5: the service worker went away mid-request. The area says
    // it couldn't read the document; the rest of the verdict still renders.
    response = { ok: false, code: "FETCH_FAILED" };
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  const leftEmpty = storeSiteDocument(
    inputs.documents,
    kind,
    response?.ok === true && typeof response.text === "string"
      ? {
          state: "ready",
          source: "fetched",
          kind: DOCUMENT_KINDS.includes(response.kind) ? response.kind : "",
          url: safeDocumentUrl(response.finalUrl) || safeDocumentUrl(response.url) || entry.url,
          title: String(response.title || "").slice(0, MAX_DOCUMENT_TITLE_LENGTH),
          text: response.text,
          truncated: response.truncated === true,
          ...(entry.via ? { via: entry.via } : {})
        }
      : {
          state: "unreadable",
          url: entry.url,
          code: typeof response?.code === "string" ? response.code.slice(0, 40) : "FETCH_FAILED"
        }
  );
  if (response?.code === "STALE_PAGE") setStatus(t("popupError_pageChanged"), true);
  // The page's own link led to the other kind's document (ruling R28): this
  // area is looked for on the site, as for a page with no link. A document
  // found by that search is never searched for again.
  const searchAgain = leftEmpty && !entry.via && response?.code !== "STALE_PAGE";
  if (searchAgain) inputs.documents[kind] = { state: "loading", discovering: true };
  renderAndPublish(generation);
  if (searchAgain) void discoverSiteDocuments([kind], generation);
}

const DISCOVERY_VIA = new Set(["home", "main_site", "known_address"]);

// No link on the page led to these documents: the service worker looks on
// the site (home page, main site, well-known addresses). Whatever it finds is
// loaded like a link from the page, with the place it was found kept on the
// entry; a kind it does not find stays "not found", marked as searched.
async function discoverSiteDocuments(kinds, generation) {
  const inputs = lastInputs;
  if (!inputs || !isCurrentAnalysis(generation) || kinds.length === 0) return;
  const language = typeof inputs.page.lang === "string" ? inputs.page.lang.slice(0, 35) : "";
  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: "DISCOVER_SITE_DOCUMENTS",
      tabId: inputs.tabId,
      documentId: inputs.documentId,
      kinds,
      ...(language ? { language } : {})
    });
  } catch {
    response = { ok: false };
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  // "Also checked" is said only of a search that ran to its end: not of a
  // failed one, a changed page or one cut off by its deadline.
  const searched = response?.ok === true && response.complete === true;
  const loading = [];
  for (const kind of kinds) {
    if (inputs.documents[kind]?.discovering !== true) continue;
    const found = response?.ok === true ? response.found?.[kind] : null;
    const url = safeDocumentUrl(found?.url);
    if (url && isSameSiteFamily(inputs.documentUrl, url)) {
      inputs.documents[kind] = {
        state: "loading",
        url,
        ...(DISCOVERY_VIA.has(found.via) ? { via: found.via } : {})
      };
      loading.push(kind);
    } else {
      inputs.documents[kind] = searched ? { state: "not_found", searched: true } : { state: "not_found" };
    }
  }
  if (response?.code === "STALE_PAGE") setStatus(t("popupError_pageChanged"), true);
  renderAndPublish(generation);
  for (const kind of loading) void loadSiteDocument(kind, generation);
}

// Ruling R28: a link leads to whatever document it leads to. A document goes
// to the area its detected kind names (a "terms" link that opens a privacy
// policy fills the privacy area), the area whose link led elsewhere is left
// without one, and a document already placed is never replaced by a failure
// or by a copy of the other area's document. True when the requested area
// was left without a document that way.
function storeSiteDocument(documents, requestedKind, document) {
  const otherKind = requestedKind === "privacy" ? "terms" : "privacy";
  if (document.state !== "ready") {
    if (documents[requestedKind]?.state !== "ready") documents[requestedKind] = document;
    return false;
  }
  const sameAsOther =
    documents[otherKind]?.state === "ready" && documents[otherKind].url === document.url;
  const kind = document.kind || (sameAsOther ? otherKind : requestedKind);
  if (kind === requestedKind) {
    documents[requestedKind] = document;
    return false;
  }
  if (documents[kind]?.state !== "ready") documents[kind] = document;
  if (documents[requestedKind]?.state === "ready") return false;
  documents[requestedKind] = { state: "not_found" };
  return true;
}

function retrySiteDocument(areaId) {
  const kind = KIND_FOR_AREA[areaId];
  const entry = kind ? lastInputs?.documents?.[kind] : null;
  if (!entry || entry.state !== "unreadable" || !entry.url) return;
  lastInputs.documents[kind] = { state: "loading", url: entry.url };
  const generation = analysisGeneration;
  renderAndPublish(generation);
  void loadSiteDocument(kind, generation);
}

async function openDocumentInTab(url) {
  const safe = safeDocumentUrl(url);
  if (!safe) return;
  try {
    // Ruling R24: a redirected or script-rendered document opens in a tab,
    // where the popup reads it directly.
    await chrome.tabs.create({ url: safe });
  } catch {
    setStatus(t("statusOpenFailed"), true);
  }
}

// --- The site's cookie choices (design 2026-12-06 §2) -----------------------

// The content script's GET_CONSENT_OPTIONS answer, kept only in its known
// shape; labels come from the page and stay cut.
function readConsentOptions(response) {
  if (response?.ok !== true || !CONSENT_SOURCES.has(response.source)) return null;
  const validId = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_CONSENT_OPTION_ID_LENGTH;
  const options = [];
  for (const option of Array.isArray(response.options) ? response.options.slice(0, CONSENT_OPTION_KINDS.length) : []) {
    if (!validId(option?.id) || !CONSENT_OPTION_KINDS.includes(option.kind)) continue;
    if (options.some((item) => item.kind === option.kind)) continue;
    options.push({ id: option.id, kind: option.kind, label: String(option.label ?? "").slice(0, MAX_CONSENT_LABEL_LENGTH) });
  }
  const link = response.settingsLink;
  return {
    source: response.source,
    options,
    settingsLink: validId(link?.id) ? { id: link.id } : null,
    current: CONSENT_CURRENT.has(response.current) ? response.current : "unknown",
    // Only the one value the view knows how to word.
    via: response.via === "auto" ? "auto" : null
  };
}

// The page-world probe's answer. The page controls it, so only known values
// pass; a platform with no usable call is no platform here.
function readPlatformProbe(result) {
  if (!result || !CONSENT_PLATFORMS.has(result.platform)) return null;
  const platform = {
    platform: result.platform,
    canReject: result.canReject === true,
    canAccept: result.canAccept === true,
    state: CONSENT_PLATFORM_STATES.has(result.state) ? result.state : "unknown"
  };
  return platform.canReject || platform.canAccept ? platform : null;
}

// What the block shows. The site's own visible button wins: pressing it
// closes the banner the way the site expects (a platform call may store the
// choice and leave its banner open). A platform call fills only a kind the
// visible banner does not offer, as when its banner is hidden.
function consentChoicesView(state, behavior, adCookiesBlockable = false, cookieBlock = null) {
  if (!state) return null;
  const { platform } = state;
  const byKind = new Map(state.options.map((option) => [option.kind, { kind: option.kind, optionId: option.id, label: option.label }]));
  if (platform?.canReject && !byKind.has("reject_all")) byKind.set("reject_all", { kind: "reject_all", platform: platform.platform });
  if (platform?.canAccept && !byKind.has("accept_all")) byKind.set("accept_all", { kind: "accept_all", platform: platform.platform });
  const options = CONSENT_OPTION_KINDS.filter((kind) => byKind.has(kind)).map((kind) => byKind.get(kind));
  // Neither the page nor a platform answered: nothing to show.
  if (!state.readable && options.length === 0) return null;
  // "Nothing chosen yet" only while the page's banner asks and nothing says
  // otherwise: a consent tool's stored choice, or one behavior saw made on an
  // earlier visit, wins; with no banner the content script already says
  // "unknown".
  let current = state.readable ? state.current : "unknown";
  if (current === "none" || current === "unknown") {
    if (["rejected", "accepted"].includes(platform?.state)) current = platform.state;
    else if (platform?.state === "stored") current = "unknown";
    else if (behavior?.consent?.choice === "earlier") current = "earlier";
  }
  const source = platform ? "platform" : state.source;
  return {
    source,
    current,
    // Behavior saw a consent tool (by its requests or its frame): its choice
    // screen exists even when it cannot be read here.
    consentTool: Boolean(behavior?.consent?.cmp),
    via: state.via === "auto" && (current === "rejected" || current === "necessary_only") ? "auto" : null,
    options,
    settingsLink: state.settingsLink,
    platform: platform?.platform || null,
    busy: state.busy === true || state.reading === true,
    notice: state.notice || null,
    // Ruling R-P1: no choice screen, ad-company cookies this site can block
    // (R-T5a) and none blocked yet: the block points to the ad-cookie action.
    adCookieHint: source === "none" && adCookiesBlockable === true && !(cookieBlock?.domains?.length > 0)
  };
}

function offersConsentChoice(state) {
  const view = consentChoicesView(state, null);
  return Boolean(view && (view.options.length > 0 || view.settingsLink));
}

async function sendConsentMessage(inputs, message) {
  try {
    return await chrome.tabs.sendMessage(inputs.tabId, message, { documentId: inputs.documentId });
  } catch {
    // No content script (the page was read by the injected fallback), or the
    // page went away: the rest of the verdict stays as it is.
    return null;
  }
}

// No remote code (spec non-goals): the page world only ever runs functions
// packaged in the extension, passed as `func`, never a string.
async function runInPageWorld(inputs, func, args = []) {
  let timer = null;
  try {
    const timeout = new Promise((resolve) => {
      timer = window.setTimeout(() => resolve(null), PAGE_WORLD_TIMEOUT_MS);
    });
    const results = await Promise.race([
      chrome.scripting.executeScript({
        target: { tabId: inputs.tabId, documentIds: [inputs.documentId] },
        world: "MAIN",
        func,
        args
      }),
      timeout
    ]);
    return results?.[0]?.result ?? null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function scheduleConsentFollowUp(callback, delay) {
  window.clearTimeout(consentTimer);
  consentTimer = window.setTimeout(() => {
    consentTimer = null;
    callback();
  }, delay);
}

// Reads the site's choices and probes for a consent platform, side by side.
async function loadConsentChoices(generation) {
  const inputs = lastInputs;
  if (!inputs || !isCurrentAnalysis(generation)) return;
  const read = ++consentReadSeq;
  // The content script numbers its options anew on every read, so once this
  // read starts the ids on screen may name other buttons: nothing can be
  // pressed until it lands.
  if (inputs.consentChoices) {
    inputs.consentChoices.reading = true;
    renderAndPublish(generation);
  }
  const [response, probe] = await Promise.all([
    sendConsentMessage(inputs, { type: "GET_CONSENT_OPTIONS" }),
    runInPageWorld(inputs, probeConsentPlatforms)
  ]);
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs || read !== consentReadSeq) return;
  const page = readConsentOptions(response);
  inputs.consentChoices = {
    readable: Boolean(page),
    ...(page || { source: "none", options: [], settingsLink: null, current: "none" }),
    platform: readPlatformProbe(probe),
    // A press still in flight keeps the buttons disabled.
    busy: inputs.consentChoices?.busy === true,
    reading: false,
    notice: inputs.consentChoices?.notice || null
  };
  // The block opens with its area when there is something to press.
  if (offersConsentChoice(inputs.consentChoices) && !userToggledAreas.has("behavior")) expandedAreas.add("behavior");
  renderAndPublish(generation);
}

// Pressing an option is the user's request: no further confirmation.
async function applyConsentChoice(control) {
  const inputs = lastInputs;
  const state = inputs?.consentChoices;
  if (!state || state.busy || state.reading || viewMode !== "site") return;
  const generation = analysisGeneration;
  const platformKind = control.dataset.consentPlatform;
  const pressed = platformKind ? null : state.options.find((item) => item.id === control.dataset.consentOption);
  // The site's own visible button of the chosen kind first, as the block
  // shows it; the platform call only when the banner offers none.
  const option = pressed || (platformKind ? state.options.find((item) => item.kind === platformKind) : null);
  const platform = state.platform;
  const viaPlatform =
    !option &&
    Boolean(platform) &&
    ((platformKind === "reject_all" && platform.canReject) || (platformKind === "accept_all" && platform.canAccept));
  if (!viaPlatform && !option) return;
  const kind = viaPlatform ? platformKind : option.kind;
  state.busy = true;
  state.notice = null;
  renderAndPublish(generation);

  let result;
  if (viaPlatform) {
    result = await runInPageWorld(inputs, applyConsentPlatformChoice, [platform.platform, kind]);
    // The platform's choice counts as made on this page, like a banner press.
    if (result?.ok === true) await sendConsentMessage(inputs, { type: "RECORD_CONSENT_CHOICE", kind, via: "unveily" });
  } else {
    // The kind shown goes along: the content script presses nothing else.
    result = await sendConsentMessage(inputs, { type: "APPLY_CONSENT_CHOICE", optionId: option.id, kind: option.kind });
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  // A fresh read may have replaced the state while the press was in flight.
  const settled = inputs.consentChoices;
  settled.busy = false;
  // A banner press must report the kind that was asked for.
  const applied = result?.ok === true && (viaPlatform || result.kind === kind);
  if (applied) {
    settled.notice = { id: "applied", kind };
    renderAndPublish(generation);
    // The verdict then reflects what the site did after the choice.
    scheduleConsentFollowUp(() => {
      if (isCurrentAnalysis(generation)) void analyzeCurrentPage();
    }, CONSENT_RECHECK_DELAY_MS);
    return;
  }
  settled.notice = { id: "apply_failed" };
  // The banner changed under the popup (or answered for another button):
  // read what the page offers now, the buttons disabled until it lands.
  if (result?.ok === true || result?.code === "STALE" || result?.code === "NOT_FOUND") void loadConsentChoices(generation);
  else renderAndPublish(generation);
}

async function openSiteCookieSettings(linkId) {
  const inputs = lastInputs;
  const state = inputs?.consentChoices;
  if (!state || state.busy || state.reading || viewMode !== "site" || !state.settingsLink || state.settingsLink.id !== linkId) return;
  const generation = analysisGeneration;
  state.busy = true;
  state.notice = null;
  renderAndPublish(generation);
  const result = await sendConsentMessage(inputs, { type: "OPEN_COOKIE_SETTINGS", linkId });
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  const settled = inputs.consentChoices;
  settled.busy = false;
  if (result?.ok === true) {
    settled.notice = { id: "settings_opened" };
    renderAndPublish(generation);
    // If the site's banner or preference center appears, its choices follow.
    scheduleConsentFollowUp(() => void loadConsentChoices(generation), COOKIE_SETTINGS_REREAD_DELAY_MS);
    return;
  }
  settled.notice = { id: result?.code === "NAVIGATES" ? "settings_navigates" : "settings_failed" };
  if (result?.code === "STALE" || result?.code === "NOT_FOUND") void loadConsentChoices(generation);
  else renderAndPublish(generation);
}

// --- Blocking the ad companies' cookies on this site (design 2026-12-06 §4) --

// The worker's GET_COOKIE_BLOCK_STATE answer, kept only in its known shape.
function readCookieBlockState(response) {
  if (response?.ok !== true) return null;
  const validDomain = (value) =>
    typeof value === "string" && value.length > 0 && value.length <= MAX_COOKIE_BLOCK_DOMAIN_LENGTH;
  const domains = Array.isArray(response.domains)
    ? response.domains.slice(0, MAX_COOKIE_BLOCK_DOMAINS).filter(validDomain)
    : [];
  return {
    site: validDomain(response.site) ? response.site : "",
    domains,
    permission: response.permission === true
  };
}

// What the action shows: blocked (with how many companies), busy, or a note.
function cookieBlockView(inputs) {
  const state = inputs?.cookieBlock;
  if (!state) return null;
  const blocked = Boolean(state.site) && state.domains.length > 0;
  return {
    blocked,
    companies: blocked ? adCookieCompanyCount(state.domains, inputs.customVendorRules) : 0,
    busy: state.busy === true,
    notice: state.notice || null
  };
}

function cookieBlockState(inputs) {
  if (!inputs.cookieBlock) inputs.cookieBlock = { site: "", domains: [], permission: false, busy: false, notice: null };
  return inputs.cookieBlock;
}

// Asks the worker what is blocked on this page's site. A failed read keeps
// what is shown; the next press reads again.
async function loadCookieBlockState(generation, inputs = lastInputs) {
  if (!inputs || !isCurrentAnalysis(generation) || !trustedLocalStorageAvailable) return false;
  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: "GET_COOKIE_BLOCK_STATE",
      tabId: inputs.tabId,
      documentId: inputs.documentId
    });
  } catch {
    response = null;
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return false;
  const read = readCookieBlockState(response);
  if (read) Object.assign(cookieBlockState(inputs), read);
  if (response?.code === "STALE_PAGE") setStatus(t("popupError_pageChanged"), true);
  renderAndPublish(generation);
  return Boolean(read);
}

// Called straight from the click: Chrome shows its permission prompt only
// inside the user's gesture, so the request is made with no await before it.
function blockAdCookies() {
  const inputs = lastInputs;
  if (!inputs || viewMode !== "site" || inputs.cookieBlock?.busy === true) return;
  if (!trustedLocalStorageAvailable) {
    // The blocked-site list needs trusted local storage: no prompt for a
    // permission that could not be used.
    cookieBlockState(inputs).notice = "failed";
    renderAndPublish(analysisGeneration);
    return;
  }
  if (inputs.cookieBlock?.permission === true) {
    // Already granted: no prompt, nothing to queue.
    void finishBlockingAdCookies(inputs, analysisGeneration, Promise.resolve(true));
    return;
  }
  // Chrome's prompt often closes this popup before its answer arrives. The
  // worker is told first (not awaited, so the gesture is kept) and blocks by
  // itself once the permission is added.
  try {
    void chrome.runtime
      .sendMessage({ type: "QUEUE_AD_COOKIE_BLOCK", tabId: inputs.tabId, documentId: inputs.documentId })
      ?.catch?.(() => {});
  } catch {
    // The popup's own BLOCK_AD_COOKIES below still runs if it stays open.
  }
  let granted;
  try {
    granted = chrome.permissions.request({ permissions: [CONTENT_SETTINGS_PERMISSION] });
  } catch {
    granted = Promise.resolve(false);
  }
  void finishBlockingAdCookies(inputs, analysisGeneration, granted);
}

async function finishBlockingAdCookies(inputs, generation, granted) {
  const state = cookieBlockState(inputs);
  state.busy = true;
  state.notice = null;
  renderAndPublish(generation);
  let allowed = false;
  try {
    allowed = (await granted) === true;
  } catch {
    allowed = false;
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  if (!allowed) {
    state.busy = false;
    state.notice = "needs_permission";
    renderAndPublish(generation);
    return;
  }
  // The worker blocks what it observed on this page itself: no domain is sent.
  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: "BLOCK_AD_COOKIES",
      tabId: inputs.tabId,
      documentId: inputs.documentId
    });
  } catch {
    response = null;
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  state.busy = false;
  if (response?.ok === true) {
    // Read the state again rather than analysing the page again.
    if (!(await loadCookieBlockState(generation, inputs))) {
      Object.assign(state, readCookieBlockState({ ...response, permission: true }) || {});
      renderAndPublish(generation);
    }
    return;
  }
  // Removed since the popup opened: the next press asks for it again.
  if (response?.code === "NO_PERMISSION") state.permission = false;
  if (response?.code === "STALE_PAGE") setStatus(t("popupError_pageChanged"), true);
  else state.notice = COOKIE_BLOCK_NOTICE_FOR_CODE[response?.code] || "failed";
  renderAndPublish(generation);
}

async function unblockAdCookies() {
  const inputs = lastInputs;
  const state = inputs?.cookieBlock;
  if (!state || state.busy || !state.site || state.domains.length === 0 || viewMode !== "site") return;
  const generation = analysisGeneration;
  state.busy = true;
  state.notice = null;
  renderAndPublish(generation);
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type: "UNBLOCK_AD_COOKIES", site: state.site });
  } catch {
    response = null;
  }
  if (!isCurrentAnalysis(generation) || lastInputs !== inputs) return;
  state.busy = false;
  if (response?.ok !== true) state.notice = "undo_failed";
  if (!(await loadCookieBlockState(generation, inputs)) && response?.ok === true) {
    state.domains = [];
    renderAndPublish(generation);
  }
}

// --- Page access (unchanged safety plumbing) ---------------------------------

function isHttpOrHttpsTab(tab) {
  if (!tab?.url) return false;
  try {
    const protocol = new URL(tab.url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function documentUrlIdentity(value) {
  try {
    const parsed = new URL(String(value || ""));
    if (!['http:', 'https:'].includes(parsed.protocol)) return "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return "";
  }
}

function indicatorUrl(value) {
  try {
    const parsed = new URL(String(value || ""));
    if (!['http:', 'https:'].includes(parsed.protocol)) return "";
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    if (parsed.href.length <= 2048) return parsed.href;
    return sanitizeNetworkUrl(parsed.href)?.url || parsed.origin;
  } catch {
    return "";
  }
}

async function requireCurrentPageContext(tabId, expectedUrl, expectedDocumentId) {
  const [currentTab, currentFrame] = await Promise.all([
    chrome.tabs.get(tabId),
    chrome.webNavigation.getFrame({ tabId, frameId: 0 })
  ]);
  const expected = documentUrlIdentity(expectedUrl);
  const current = documentUrlIdentity(currentTab?.url);
  const frameUrl = documentUrlIdentity(currentFrame?.url);
  const expectedFingerprint = expectedUrl ? documentUrlFingerprint(expectedUrl) : "";
  const currentFingerprint = documentUrlFingerprint(currentTab?.url);
  const documentId = typeof currentFrame?.documentId === "string" ? currentFrame.documentId : "";
  if (
    !current ||
    !documentId ||
    frameUrl !== current ||
    (expected && expected !== current) ||
    (expectedFingerprint && expectedFingerprint !== currentFingerprint) ||
    (expectedDocumentId && expectedDocumentId !== documentId)
  ) {
    throw new Error("page context changed during analysis");
  }
  return { ...currentTab, documentId };
}

function validateNetworkContext(network, pageUrl, documentId) {
  if (!network?.ok) throw new Error(network?.error || "network observation unavailable");
  if (!network.observationEnabled || !network.session) return;
  const page = sanitizeNetworkUrl(pageUrl);
  if (
    !page ||
    page.url !== network.session.navigationKey ||
    documentUrlFingerprint(pageUrl) !== network.session.documentFingerprint ||
    !documentId ||
    network.session.documentId !== documentId
  ) {
    throw new Error("page context changed during analysis");
  }
}

function requestPageText(tabId, documentId) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(
      tabId,
      { type: "GET_PAGE_TEXT" },
      { documentId },
      (response) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(error);
          return;
        }

        if (!response || typeof response !== "object" || !("text" in response)) {
          reject(new Error("no page text response"));
          return;
        }

        try {
          resolve(withDocumentLinks(response));
        } catch (rankError) {
          reject(rankError);
        }
      }
    );
  });
}

// Both page readers (content.js and the injected fallback below) send raw
// link candidates; one pure ranking turns them into the page's
// `documentLinks: { privacy, terms }` for FETCH_SITE_DOCUMENT.
function withDocumentLinks(page) {
  const { documentLinkCandidates, ...rest } = page;
  return { ...rest, documentLinks: rankDocumentLinks(documentLinkCandidates, rest.url) };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isReceivingEndError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return (
    message.includes("receiving end does not exist") ||
    message.includes("could not establish connection") ||
    message.includes("no receiver for message")
  );
}

function isLoadError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return message.includes("cannot access contents of");
}

async function ensureContentScriptInjected(tabId, documentId) {
  await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    files: ["src/domWorkLimits.js", "src/content.js", "src/companionOverlay.js"]
  });
}

async function waitForTabComplete(tabId) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const currentTab = await chrome.tabs.get(tabId);
      if (currentTab.status !== "loading") return true;
    } catch {
      return false;
    }

    await sleep(250);
  }

  return false;
}

async function requestPageTextWithRetry(tabId, documentId) {
  let lastError;

  try {
    return await requestPageText(tabId, documentId);
  } catch (error) {
    lastError = error;

    if (isReceivingEndError(error)) {
      await sleep(300);

      try {
        await ensureContentScriptInjected(tabId, documentId);
        return await requestPageText(tabId, documentId);
      } catch (retryError) {
        lastError = retryError;
      }
    }
  }

  try {
    return await collectPageDataByScripting(tabId, documentId);
  } catch (fallbackError) {
    if (!lastError) throw fallbackError;
    throw lastError;
  }
}

function extractTextFallbackFromPage() {
  const BLOCKED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CANVAS"]);
  const USER_INPUT_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);
  const USER_INPUT_ROLES = new Set(["textbox", "searchbox", "combobox"]);
  const MAX_PAGE_TEXT_LENGTH = 120000;
  const MAX_READABLE_CANDIDATES = 80;
  const MAX_FORM_CANDIDATES = 500;
  const MAX_CONSENT_CANDIDATES = 240;
  const MAX_DOM_NODES_VISITED = 20000;
  // Duplicated from CONSENT_FRAMEWORK_HOSTS in behavior.js (injected functions
  // cannot import); test/popupFallbackRuntime.test.js keeps the lists equal.
  const CMP_FRAME_HOSTS = [
    ["privacy-mgmt.com", "Sourcepoint"],
    ["sp-prod.net", "Sourcepoint"],
    ["cookielaw.org", "OneTrust"],
    ["onetrust.com", "OneTrust"],
    ["cookiebot.com", "Cookiebot"],
    ["privacy-center.org", "Didomi"],
    ["quantcast.mgr.consensu.org", "Quantcast"],
    ["trustarc.com", "TrustArc"]
  ];
  const MAX_CMP_FRAME_SCAN = 50;
  const MAX_CMP_FRAMES = 4;
  // Duplicated from content.js (injected functions cannot import);
  // test/contentTextPrivacyRuntime.test.js keeps both collections equal.
  const MAX_DOCUMENT_LINK_NODES = 20000;
  const MAX_DOCUMENT_LINK_ANCHORS = 200;
  const MAX_DOCUMENT_LINK_TAIL_ANCHORS = 120;
  const MAX_DOCUMENT_LINK_TEXT_NODES = 48;
  const MAX_DOCUMENT_LINK_TEXT_LENGTH = 200;
  const MAX_DOCUMENT_LINK_HREF_LENGTH = 2048;
  const MAX_DOCUMENT_LINK_FOOTER_ANCESTORS = 32;
  const MAX_DOCUMENT_LINK_FOOTER_NAME_LENGTH = 300;
  const MAX_PAGE_LANGUAGE_LENGTH = 35;
  const MAX_CONTAINER_NODES_VISITED = 2000;
  const MAX_TEXT_NODES_VISITED = 50000;
  const MAX_FALLBACK_TOTAL_NODES = 100000;
  const MAX_FALLBACK_STYLE_READS = 30000;
  const MAX_FALLBACK_TIME_MS = 250;
  const CONSENT_HINTS = [
    "cookie",
    "cookies",
    "consent",
    "쿠키",
    "동의"
  ];
  const CONSENT_CHOICE_PATTERN =
    /(?:accept(?:\s+all)?|allow(?:\s+all)?|agree|reject(?:\s+all)?|decline|deny|necessary\s+only|essential\s+only|save\s+(?:my\s+)?(?:choices?|preferences?)|쿠키\s*(?:모두\s*)?(?:허용|수락)|모두\s*(?:허용|동의|거부)|동의|거부|필수\s*(?:쿠키\s*)?만|선택\s*저장)/i;
  const CONSENT_CANDIDATE_SELECTOR = [
    "dialog",
    "[role='dialog']",
    "aside",
    "[aria-label*='cookie' i]",
    "[aria-label*='consent' i]",
    "[id*='cookie' i]",
    "[class*='cookie' i]",
    "[id*='consent' i]",
    "[class*='consent' i]",
    "[id*='cmp' i]",
    "[class*='cmp' i]",
    "[id*='onetrust' i]",
    "[class*='onetrust' i]"
  ].join(", ");
  const fallbackVisibilityCache = new WeakMap();
  const fallbackClosestCache = new WeakMap();
  const fallbackTextCache = new WeakMap();
  const fallbackUserInputCache = new WeakMap();
  const fallbackUserInputStyleCache = new WeakMap();
  const fallbackStartedAt =
    typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();
  let fallbackNodesVisited = 0;
  let fallbackStyleReads = 0;
  let fallbackBudgetExhausted = false;

  function fallbackNow() {
    return typeof globalThis.performance?.now === "function"
      ? globalThis.performance.now()
      : Date.now();
  }

  function fallbackWorkAvailable() {
    if (fallbackBudgetExhausted) return false;
    try {
      if (fallbackNow() - fallbackStartedAt >= MAX_FALLBACK_TIME_MS) {
        fallbackBudgetExhausted = true;
        return false;
      }
    } catch {
      fallbackBudgetExhausted = true;
      return false;
    }
    return true;
  }

  function takeFallbackNode() {
    if (!fallbackWorkAvailable() || fallbackNodesVisited >= MAX_FALLBACK_TOTAL_NODES) {
      fallbackBudgetExhausted = true;
      return false;
    }
    fallbackNodesVisited += 1;
    return true;
  }

  function takeFallbackStyle() {
    if (!fallbackWorkAvailable() || fallbackStyleReads >= MAX_FALLBACK_STYLE_READS) {
      fallbackBudgetExhausted = true;
      return false;
    }
    fallbackStyleReads += 1;
    return true;
  }

  function shadowIncludingParentElement(element) {
    if (!(element instanceof Element)) return null;
    if (element.parentElement instanceof Element) return element.parentElement;
    try {
      const root = element.getRootNode?.();
      return root?.host instanceof Element ? root.host : null;
    } catch {
      return null;
    }
  }

  function documentIsEditable() {
    try {
      return String(document.designMode || "").toLowerCase() === "on";
    } catch {
      return true;
    }
  }

  function styleAllowsUserEditing(style) {
    return [style?.userModify, style?.webkitUserModify].some((value) =>
      String(value || "").toLowerCase().startsWith("read-write")
    );
  }

  function elementMarksUserInput(element) {
    if (!(element instanceof Element)) return false;
    try {
      if (element.isContentEditable === true) return true;
      if (USER_INPUT_TAGS.has(element.tagName)) return true;
      const contentEditable = element.getAttribute("contenteditable");
      if (contentEditable !== null && String(contentEditable).toLowerCase() !== "false") return true;
      const roles = String(element.getAttribute("role") || "")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      if (roles.some((role) => USER_INPUT_ROLES.has(role))) return true;
      return fallbackUserInputStyleCache.get(element) === true;
    } catch {
      return true;
    }
  }

  function isUserInputSubtree(node) {
    if (documentIsEditable()) return true;
    let current = node instanceof Element ? node : node?.parentElement;
    if (!(current instanceof Element)) return false;
    if (fallbackUserInputCache.has(current)) return fallbackUserInputCache.get(current);

    const traversed = [];
    let excluded = false;
    let depth = 0;
    while (current && depth < 40) {
      if (fallbackUserInputCache.has(current)) {
        excluded = fallbackUserInputCache.get(current);
        current = null;
        break;
      }
      traversed.push(current);
      if (elementMarksUserInput(current)) {
        excluded = true;
        current = null;
        break;
      }
      current = shadowIncludingParentElement(current);
      depth += 1;
    }
    if (current) excluded = true;
    for (const element of traversed) fallbackUserInputCache.set(element, excluded);
    return excluded;
  }

  function isVisible(element) {
    if (!(element instanceof Element) || !fallbackWorkAvailable()) return false;
    if (fallbackVisibilityCache.has(element)) return fallbackVisibilityCache.get(element);
    const ancestors = [];
    let current = element;
    let visible = true;
    let reachedKnownAncestor = false;
    for (let depth = 0; current && depth < 40; depth += 1) {
      if (fallbackVisibilityCache.has(current)) {
        visible = fallbackVisibilityCache.get(current);
        reachedKnownAncestor = true;
        break;
      }
      if (!takeFallbackNode() || !takeFallbackStyle()) {
        visible = false;
        break;
      }
      ancestors.push(current);
      try {
        const style = window.getComputedStyle(current);
        fallbackUserInputStyleCache.set(current, styleAllowsUserEditing(style));
        if (
          BLOCKED_TAGS.has(current.tagName) ||
          current.tagName === "TEMPLATE" ||
          current.hidden ||
          current.getAttribute("aria-hidden") === "true" ||
          style.display === "none" ||
          ["hidden", "collapse"].includes(style.visibility) ||
          Number.parseFloat(style.opacity) === 0 ||
          style.contentVisibility === "hidden"
        ) {
          visible = false;
          break;
        }
      } catch {
        visible = false;
        break;
      }
      current = shadowIncludingParentElement(current);
    }
    if (current && !reachedKnownAncestor && ancestors.length >= 40) visible = false;
    for (const ancestor of ancestors) fallbackVisibilityCache.set(ancestor, visible);
    return visible;
  }

  function normalizeText(text) {
    return text
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function boundedClosest(element, selector, maxAncestors = 40) {
    if (!(element instanceof Element) || !fallbackWorkAvailable()) return null;
    let selectorCache = fallbackClosestCache.get(element);
    if (selectorCache?.has(selector)) return selectorCache.get(selector);
    let match = null;
    let current = element;
    for (let depth = 0; current && depth < maxAncestors; depth += 1) {
      if (!takeFallbackNode()) break;
      if (current.matches(selector)) {
        match = current;
        break;
      }
      current = shadowIncludingParentElement(current);
    }
    if (!selectorCache) {
      selectorCache = new Map();
      fallbackClosestCache.set(element, selectorCache);
    }
    selectorCache.set(selector, match);
    return match;
  }

  function boundedElements(root, selector, maxMatches, maxVisited = MAX_DOM_NODES_VISITED) {
    const start = root instanceof Document ? root.documentElement : root;
    if (
      !(start instanceof Element) ||
      maxMatches <= 0 ||
      maxVisited <= 0 ||
      !fallbackWorkAvailable()
    ) {
      return [];
    }

    const matches = [];
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_ALL);
    let node = start;
    let visited = 0;
    while (node && visited < maxVisited && matches.length < maxMatches) {
      if (!takeFallbackNode()) break;
      visited += 1;
      if (node instanceof Element && node.matches(selector)) matches.push(node);
      node = walker.nextNode();
    }
    return matches;
  }

  function cachedFallbackText(root, maxLength, maxVisited) {
    const cache = fallbackTextCache.get(root);
    const exact = cache?.get(`${maxLength}:${maxVisited}`);
    if (exact) return exact;
    if (!cache) return null;
    for (const [, cached] of cache) {
      if (cached.complete && cached.text.length <= maxLength) return cached;
    }
    return null;
  }

  function rememberFallbackText(root, maxLength, maxVisited, result) {
    let cache = fallbackTextCache.get(root);
    if (!cache) {
      cache = new Map();
      fallbackTextCache.set(root, cache);
    }
    cache.set(`${maxLength}:${maxVisited}`, result);
  }

  function boundedTextResult(root, maxLength, maxVisited = MAX_TEXT_NODES_VISITED) {
    if (
      !(root instanceof Element) ||
      maxLength <= 0 ||
      maxVisited <= 0 ||
      !fallbackWorkAvailable()
    ) {
      return { text: "", complete: false };
    }
    const cached = cachedFallbackText(root, maxLength, maxVisited);
    if (cached) return cached;
    const chunks = [];
    let length = 0;
    let visited = 0;
    let lastBlock = null;
    let textTruncated = false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
    let node = walker.nextNode();
    while (node && visited < maxVisited && length < maxLength) {
      if (!takeFallbackNode()) break;
      visited += 1;
      if (node.nodeType !== 3) {
        node = walker.nextNode();
        continue;
      }
      const parent = node.parentElement;
      if (isVisible(parent) && !isUserInputSubtree(parent)) {
        const block = boundedClosest(
          parent,
          "p, li, dt, dd, blockquote, pre, h1, h2, h3, h4, h5, h6, div, main, section, article"
        );
        const separator = chunks.length > 0 ? (block && block !== lastBlock ? "\n\n" : " ") : "";
        const remaining = Math.max(0, maxLength - length - separator.length);
        const nodeValue = typeof node.nodeValue === "string" ? node.nodeValue : "";
        if (nodeValue.length > remaining) textTruncated = true;
        const nodeText = nodeValue.slice(0, remaining);
        const chunk = `${separator}${nodeText}`.slice(0, maxLength - length);
        chunks.push(chunk);
        length += chunk.length;
        lastBlock = block;
      }
      node = walker.nextNode();
    }
    const result = {
      text: normalizeText(chunks.join("")),
      complete: !node && !textTruncated && fallbackWorkAvailable(),
      // The character limit (not the node or time budget) cut the text.
      truncated: textTruncated || Boolean(node && length >= maxLength)
    };
    rememberFallbackText(root, maxLength, maxVisited, result);
    return result;
  }

  function boundedText(root, maxLength, maxVisited = MAX_TEXT_NODES_VISITED) {
    return boundedTextResult(root, maxLength, maxVisited).text;
  }

  function getBestReadableTextResult() {
    const candidates = boundedElements(document, "main, article, section, [role='main'], body", MAX_READABLE_CANDIDATES)
      .filter((element) => !BLOCKED_TAGS.has(element.tagName) && isVisible(element))
      .map((element) => {
        const textResult = boundedTextResult(element, 20000, MAX_CONTAINER_NODES_VISITED);
        return { element, score: textResult.text.length, textResult };
      })
      .sort((a, b) => b.score - a.score);

    const bestCandidate = candidates[0];
    const best = bestCandidate?.element || document.body;
    if (bestCandidate?.textResult.complete) return { text: bestCandidate.textResult.text, truncated: false };
    const result = boundedTextResult(best || document.documentElement, MAX_PAGE_TEXT_LENGTH, MAX_TEXT_NODES_VISITED);
    return { text: result.text, truncated: result.truncated === true };
  }

  function getStorageKeys(storage) {
    try {
      const keys = [];
      const length = Math.min(Number(storage.length) || 0, 80);
      for (let index = 0; index < length; index += 1) {
        const key = storage.key(index);
        if (key) keys.push(String(key).slice(0, 160));
      }
      return keys;
    } catch {
      return [];
    }
  }

  function getStorageSnapshot() {
    function keysFor(property) {
      try {
        return getStorageKeys(window[property]);
      } catch {
        return [];
      }
    }

    return {
      localStorageKeys: keysFor("localStorage"),
      sessionStorageKeys: keysFor("sessionStorage")
    };
  }

  function getLabelText(input) {
    const labels = Array.from(input.labels || [])
      .slice(0, 8)
      .map((label) => boundedText(label, 240, 200));
    if (labels.length > 0) return labels.join(" ").slice(0, 240);

    const ariaLabel = input.getAttribute("aria-label");
    if (ariaLabel) return ariaLabel.slice(0, 240);

    const labelledBy = input.getAttribute("aria-labelledby");
    if (labelledBy) {
      return labelledBy
        .split(/\s+/)
        .slice(0, 8)
        .map((id) => boundedText(document.getElementById(id), 240, 200))
        .filter(Boolean)
        .join(" ")
        .slice(0, 240);
    }

    const wrapper = boundedClosest(
      input,
      "label, .field, .form-group, .form, .input, .control, li, p, div"
    );
    if (!wrapper) return "";

    const wrapperText = boundedText(wrapper, 240, 400);
    return wrapperText.length > 120 ? wrapperText.slice(0, 120) : wrapperText;
  }

  function getFormFields() {
    return boundedElements(document, "input, textarea, select", MAX_FORM_CANDIDATES)
      .filter((input) => {
        if (!isVisible(input)) return false;
        return !["hidden", "submit", "button", "reset", "image"].includes(input.type);
      })
      .map((input) => ({
        tag: input.tagName.toLowerCase(),
        type: String(input.getAttribute("type") || input.tagName.toLowerCase()).slice(0, 40),
        name: String(input.getAttribute("name") || "").slice(0, 160),
        id: String(input.id || "").slice(0, 160),
        autocomplete: String(input.getAttribute("autocomplete") || "").slice(0, 160),
        placeholder: String(input.getAttribute("placeholder") || "").slice(0, 240),
        label: getLabelText(input),
        required: Boolean(input.required || input.getAttribute("aria-required") === "true")
      }))
      .slice(0, 120);
  }

  function looksLikeConsentElement(element) {
    const attrs = `${String(element.id || "").slice(0, 160)} ${String(element.className || "").slice(0, 320)} ${String(
      element.getAttribute("aria-label") || ""
    ).slice(0, 240)}`.toLowerCase();
    const text = boundedText(element, 3001, MAX_CONTAINER_NODES_VISITED).toLowerCase();
    const haystack = `${attrs} ${text}`;
    if (!CONSENT_HINTS.some((hint) => haystack.includes(hint)) || text.length >= 3000) return false;
    const managerMarker = /(?:cookie|consent|cmp|onetrust)/i.test(attrs);
    const choiceControl = boundedElements(
      element,
      "button, [role='button'], a",
      24,
      MAX_CONTAINER_NODES_VISITED
    ).some((control) =>
      CONSENT_CHOICE_PATTERN.test(
        `${boundedText(control, 160, 120)} ${String(control.getAttribute("aria-label") || "").slice(0, 160)}`
      )
    );
    if (!fallbackWorkAvailable()) return false;
    return managerMarker || choiceControl;
  }

  function getConsentButtons(container) {
    return boundedElements(container, "button, [role='button'], a", 100, MAX_CONTAINER_NODES_VISITED)
      .filter(isVisible)
      .map(
        (button) =>
          normalizeText(
            `${boundedText(button, 240, 200)} ${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""}`.slice(0, 240)
          )
      )
      .filter(Boolean)
      .slice(0, 16);
  }

  function getConsentToggles(container) {
    return boundedElements(
      container,
      "input[type='checkbox'], input[type='radio'], [role='switch']",
      100,
      MAX_CONTAINER_NODES_VISITED
    )
      .filter(isVisible)
      .map((input) => ({
        label: getLabelText(input),
        checked: Boolean(input.checked || input.getAttribute("aria-checked") === "true"),
        name: String(input.getAttribute("name") || "").slice(0, 160),
        id: String(input.id || "").slice(0, 160)
      }))
      .slice(0, 20);
  }

  function cmpNameForFrame(frame) {
    const label = `${frame.getAttribute("id") || frame.id || ""} ${frame.getAttribute("name") || ""}`
      .slice(0, 200)
      .toLowerCase();
    if (label.includes("sp_message_iframe")) return "Sourcepoint";
    let host = "";
    try {
      host = new URL(String(frame.getAttribute("src") || "").slice(0, 2048), location.href).hostname
        .toLowerCase()
        .replace(/\.$/, "");
    } catch {
      return "";
    }
    for (const [domain, name] of CMP_FRAME_HOSTS) {
      if (host === domain || host.endsWith(`.${domain}`)) return name;
    }
    return "";
  }

  function getCmpFrames() {
    const names = [];
    for (const frame of boundedElements(document, "iframe", MAX_CMP_FRAME_SCAN, MAX_DOM_NODES_VISITED)) {
      if (names.length >= MAX_CMP_FRAMES) break;
      const name = cmpNameForFrame(frame);
      if (!name || names.includes(name) || !isVisible(frame)) continue;
      const rect = frame.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) names.push(name);
    }
    return names;
  }

  // This fallback runs fresh on a page without the content script, so it can
  // only report what is on screen now: unlike content.js it has no memory of a
  // banner that was hidden earlier (ruling R23), and sets no hidden flag.
  function getConsentSnapshot() {
    const containers = [];
    const candidates = boundedElements(
      document,
      CONSENT_CANDIDATE_SELECTOR,
      MAX_CONSENT_CANDIDATES
    );
    for (const element of candidates) {
      if (!isVisible(element) || !looksLikeConsentElement(element)) continue;
      const text = boundedText(element, 3001, MAX_CONTAINER_NODES_VISITED);
      const item = {
        text: text.slice(0, 600),
        buttons: getConsentButtons(element),
        toggles: getConsentToggles(element)
      };
      if (item.text || item.buttons.length || item.toggles.length) containers.push(item);
      if (containers.length >= 8) break;
    }

    const cmpFrames = getCmpFrames();
    const detected = containers.length > 0 || cmpFrames.length > 0;
    return {
      detected,
      detectedAt: detected ? new Date().toISOString() : null,
      choiceAt: null,
      containers,
      cmpFrames
    };
  }

  function documentLinkText(anchor) {
    let text = "";
    try {
      const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_ALL);
      let node = walker.nextNode();
      for (
        let visited = 0;
        node && visited < MAX_DOCUMENT_LINK_TEXT_NODES && text.length < MAX_DOCUMENT_LINK_TEXT_LENGTH;
        visited += 1
      ) {
        if (node.nodeType === 3 && !BLOCKED_TAGS.has(node.parentElement?.tagName)) {
          text += ` ${String(node.nodeValue || "").slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH)}`;
        } else if (node.nodeType === 1 && node.tagName === "IMG") {
          // Image links name the document in their alt text.
          text += ` ${String(node.getAttribute("alt") || "").slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH)}`;
        }
        node = walker.nextNode();
      }
      if (!text.trim()) {
        text = String(anchor.getAttribute("aria-label") || anchor.getAttribute("title") || "").slice(
          0,
          MAX_DOCUMENT_LINK_TEXT_LENGTH
        );
      }
    } catch {
      return "";
    }
    return text.replace(/\s+/g, " ").trim().slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH);
  }

  // <footer>, [role=contentinfo], or a div footer named like #footer,
  // .footer-wrap, #ft or .foot_area.
  function isDocumentFooter(element) {
    if (element.tagName === "FOOTER" || element.getAttribute("role") === "contentinfo") return true;
    const names = `${element.getAttribute("id") || ""} ${element.getAttribute("class") || ""}`
      .slice(0, MAX_DOCUMENT_LINK_FOOTER_NAME_LENGTH)
      .toLowerCase()
      .split(/\s+/);
    return names.some(
      (name) =>
        name.includes("footer") ||
        name === "foot" ||
        name === "ft" ||
        name.startsWith("foot-") ||
        name.startsWith("foot_") ||
        name.startsWith("ft-") ||
        name.startsWith("ft_")
    );
  }

  // Ancestor answers are remembered per walk, so the check costs about one
  // step per element however many links share a footer.
  function insideDocumentFooter(element, footerCache) {
    const path = [];
    let current = element?.parentElement;
    let inside = null;
    for (let depth = 0; current && depth < MAX_DOCUMENT_LINK_FOOTER_ANCESTORS; depth += 1) {
      if (footerCache.has(current)) {
        inside = footerCache.get(current);
        break;
      }
      path.push(current);
      if (isDocumentFooter(current)) {
        inside = true;
        break;
      }
      current = current.parentElement;
    }
    if (inside === null && !current) inside = false;
    if (inside !== null) for (const ancestor of path) footerCache.set(ancestor, inside);
    return inside === true;
  }

  function getDocumentLinkCandidates() {
    const candidates = [];
    try {
      const root = document.body || document.documentElement;
      if (!root) return candidates;
      // Walk backwards from the end of the page, where footers sit, with a
      // fixed node budget instead of matching the whole document. Only kept
      // links count toward MAX_DOCUMENT_LINK_ANCHORS, so a long menu after the
      // footer cannot use up the budget before the footer is reached.
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      const footerCache = new Map();
      let visited = 0;
      while (visited < MAX_DOCUMENT_LINK_NODES && walker.lastChild()) visited += 1;
      let tailAnchors = 0;
      for (
        let node = walker.currentNode;
        node && node !== root && visited < MAX_DOCUMENT_LINK_NODES && candidates.length < MAX_DOCUMENT_LINK_ANCHORS;
        node = walker.previousNode()
      ) {
        visited += 1;
        if (node.nodeType !== 1 || node.tagName !== "A") continue;
        const href = typeof node.href === "string" ? node.href : "";
        if (!href || href.length > MAX_DOCUMENT_LINK_HREF_LENGTH) continue;
        const inFooter = insideDocumentFooter(node, footerCache);
        if (!inFooter) {
          if (tailAnchors >= MAX_DOCUMENT_LINK_TAIL_ANCHORS) continue;
          tailAnchors += 1;
        }
        candidates.push({ href, text: documentLinkText(node), inFooter });
      }
    } catch {
      // Keep the candidates collected so far.
    }
    return candidates.reverse();
  }

  function pageLanguage() {
    try {
      const lang = document.documentElement?.lang;
      return typeof lang === "string" ? lang.trim().slice(0, MAX_PAGE_LANGUAGE_LENGTH) : "";
    } catch {
      return "";
    }
  }

  let pageUrl = String(location.href || "");
  try {
    const parsed = new URL(pageUrl);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("unsupported URL");
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    pageUrl = parsed.href.length <= 4096 ? parsed.href : parsed.origin;
  } catch {
    pageUrl = "";
  }

  const readable = getBestReadableTextResult();
  return {
    title: String(document.title || "").slice(0, 512),
    url: pageUrl,
    text: readable.text,
    textTruncated: readable.truncated,
    lang: pageLanguage(),
    documentLinkCandidates: getDocumentLinkCandidates(),
    forms: { fields: getFormFields() },
    storage: getStorageSnapshot(),
    consent: getConsentSnapshot(),
    jurisdictionSignals: {
      language: String(navigator.language || "").slice(0, 40),
      languages: Array.from(navigator.languages || []).slice(0, 20).map((language) => String(language).slice(0, 40)),
      timeZone: String(Intl.DateTimeFormat().resolvedOptions().timeZone || "").slice(0, 100),
      host: String(location.hostname || "").slice(0, 255),
      url: pageUrl
    }
  };
}

function collectPageDataByScripting(tabId, documentId) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      {
        target: { tabId, documentIds: [documentId] },
        func: extractTextFallbackFromPage
      },
      (results) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(error);
          return;
        }

        const firstResult = results?.[0]?.result;
        if (!firstResult || typeof firstResult !== "object") {
          reject(new Error("no direct page extraction result"));
          return;
        }

        try {
          resolve(withDocumentLinks(firstResult));
        } catch (rankError) {
          reject(rankError);
        }
      }
    );
  });
}

// The message key that explains why the page could not be read.
function classifyPageReadFailure(error, tab) {
  const message = String(error?.message || error || "").toLowerCase();

  if (!tab?.id) return "popupError_noTab";
  if (!isHttpOrHttpsTab(tab)) return "verdictUnsupported_detail";
  if (isLoadError(error)) return "verdictUnsupported_detail";
  if (message.includes("page context changed")) return "popupError_pageChanged";
  if (message.includes("receiving end does not exist") || message.includes("chrome.runtime.lastError")) {
    return "popupError_scriptUnavailable";
  }
  if (message.includes("no page text response")) {
    return "popupError_noResponse";
  }
  return "popupError_readFailed";
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function openSettings() {
  try {
    await chrome.runtime.openOptionsPage();
  } catch {
    setStatus(t("statusSettingsOpenFailed"), true);
  }
}

async function updateToolbarRiskIndicator(tabId, indicator) {
  if (!tabId) return;
  try {
    const documentId =
      typeof indicator?.documentId === "string" && indicator.documentId
        ? indicator.documentId
        : (await chrome.webNavigation.getFrame({ tabId, frameId: 0 }))?.documentId;
    if (!documentId) return;
    await chrome.runtime.sendMessage({
      type: "SET_RISK_INDICATOR",
      tabId,
      indicator: {
        ...indicator,
        title: "",
        url: indicatorUrl(indicator?.url),
        documentFingerprint: documentUrlFingerprint(indicator?.url),
        documentId
      }
    });
  } catch {
    // Some pages cannot host content scripts, so the popup report remains the source of truth.
  }
}

// --- Analysis on open --------------------------------------------------------

async function analyzeCurrentPage() {
  const generation = beginAnalysis();
  showSiteView();
  renderLoadingState();
  renderMenu();
  let tab = null;

  try {
    tab = await getActiveTab();
    if (!isCurrentAnalysis(generation)) return;
    if (!tab?.id) throw new Error("No active tab");
    setSiteHost(tab.url);
    if (!isHttpOrHttpsTab(tab)) {
      showSiteMessage("verdictUnsupported_title", "verdictUnsupported_detail");
      return;
    }
    if (tab.status === "loading") {
      await waitForTabComplete(tab.id);
      if (!isCurrentAnalysis(generation)) return;
    }
    tab = await requireCurrentPageContext(tab.id);
    if (!isCurrentAnalysis(generation)) return;
    const documentUrl = tab.url || "";
    const documentId = tab.documentId;
    setSiteHost(documentUrl);
    await updateToolbarRiskIndicator(tab.id, {
      level: "analyzing",
      source: "popup-page",
      title: tab.title || "",
      url: documentUrl,
      documentId
    });
    if (!isCurrentAnalysis(generation)) return;

    const response = await requestPageTextWithRetry(tab.id, documentId);
    if (!isCurrentAnalysis(generation)) return;
    tab = await requireCurrentPageContext(tab.id, documentUrl, documentId);
    if (!isCurrentAnalysis(generation)) return;
    const network = await chrome.runtime.sendMessage({ type: "GET_NETWORK_ACTIVITY", tabId: tab.id });
    if (!isCurrentAnalysis(generation)) return;
    validateNetworkContext(network, documentUrl, documentId);
    tab = await requireCurrentPageContext(tab.id, documentUrl, documentId);
    if (!isCurrentAnalysis(generation)) return;
    const customVendorRules = await loadAnalysisVendorRules();
    if (!isCurrentAnalysis(generation)) return;

    // The page itself may be the privacy policy or the terms: then it is that
    // area's document, read with its own title (ruling R14).
    const title = String(response.title || tab.title || "").slice(0, MAX_DOCUMENT_TITLE_LENGTH);
    const pageDocument = {
      state: "ready",
      source: "page",
      kind: "",
      url: documentUrl,
      title,
      text: String(response.text || ""),
      truncated: response.textTruncated === true
    };
    const pageAnalysis = analyzePolicy(pageDocument.text, { title, truncated: pageDocument.truncated });
    const ownKind = pageAnalysis.ok ? (pageAnalysis.kind === "terms" ? "terms" : "privacy") : "";
    pageDocument.kind = ownKind;
    const links = response.documentLinks || {};
    const documents = {};
    const pending = [];
    const discovering = [];
    for (const kind of DOCUMENT_KINDS) {
      if (kind === ownKind) {
        documents[kind] = pageDocument;
        continue;
      }
      const url = firstDocumentLink(links[kind]);
      if (url && !isSameSiteFamily(documentUrl, url)) {
        // Ruling R37: another site's document is never requested for the user.
        documents[kind] = { state: "unreadable", url, code: "OTHER_SITE" };
        continue;
      }
      documents[kind] = url ? { state: "loading", url } : { state: "loading", discovering: true };
      if (url) pending.push(kind);
      else discovering.push(kind);
    }

    const normalizedPolicyUrl = ownKind ? normalizePolicyUrl(documentUrl) : "";
    latestPolicySaveContext = ownKind && normalizedPolicyUrl
      ? {
          tabId: tab.id,
          documentId,
          policyUrl: normalizedPolicyUrl,
          title
        }
      : null;
    latestPolicyMonitoringRequiresHttps = Boolean(ownKind) && !normalizedPolicyUrl;
    lastInputs = {
      generation,
      tabId: tab.id,
      documentId,
      documentUrl,
      pageUrl: indicatorUrl(documentUrl),
      title,
      page: {
        lang: typeof response.lang === "string" ? response.lang : "",
        consent: response.consent || {}
      },
      network: {
        observationEnabled: network?.observationEnabled !== false,
        requests: Array.isArray(network?.requests) ? network.requests : [],
        cookies: Array.isArray(network?.cookies) ? network.cookies : [],
        snapshot: (Array.isArray(network?.snapshots) ? network.snapshots : []).at(-1) || null
      },
      customVendorRules,
      documents
    };
    renderAndPublish(generation);
    for (const kind of pending) void loadSiteDocument(kind, generation);
    void discoverSiteDocuments(discovering, generation);
    void loadConsentChoices(generation);
    void loadCookieBlockState(generation);
  } catch (error) {
    if (!isCurrentAnalysis(generation)) return;
    if (!tab) {
      tab = await getActiveTab();
      if (!isCurrentAnalysis(generation)) return;
    }
    if (!isCurrentAnalysis(generation)) return;
    await updateToolbarRiskIndicator(tab?.id, {
      level: "unknown",
      source: "popup-error",
      title: "",
      url: tab?.url || ""
    });
    if (!isCurrentAnalysis(generation)) return;
    const reason = classifyPageReadFailure(error, tab);
    if (reason === "verdictUnsupported_detail") {
      showSiteMessage("verdictUnsupported_title", reason);
    } else if (reason === "popupError_pageChanged") {
      showSiteMessage("verdictPageChanged_title", reason);
    } else {
      showSiteMessage("verdictReadFailed_title", reason);
    }
  }
}

// --- Policy watch ------------------------------------------------------------

async function saveCurrentPolicySnapshot() {
  if (viewMode === "paste") {
    setStatus(t("statusWatchNeedsUrl"), true);
    return;
  }

  if (latestPolicyMonitoringRequiresHttps) {
    setStatus(t("statusWatchNeedsHttps"), true);
    return;
  }

  if (!latestPolicySaveContext) {
    setStatus(t("menuWatchPolicyUnavailable"), true);
    return;
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      ...latestPolicySaveContext
    });
    if (!response?.ok) {
      if (response?.code === "STALE_PAGE") {
        setStatus(t("popupError_pageChanged"), true);
      } else if (response?.code === "STORAGE_FAILED") {
        setStatus(t("statusSaveFailed"), true);
      } else {
        setStatus(t("statusWatchFailed"), true);
      }
      return;
    }
    setStatus(t("statusWatchStarted"));
  } catch {
    setStatus(t("statusWatchFailed"), true);
  }
}

async function deleteCurrentPolicySnapshot() {
  const snapshotKey = latestPolicySaveContext?.policyUrl;
  if (!snapshotKey) {
    setStatus(t("statusWatchStopFailed"), true);
    return;
  }

  try {
    const deleted = await deletePolicySnapshot(snapshotKey);
    setStatus(t(deleted ? "statusWatchStopped" : "statusWatchStopFailed"), !deleted);
  } catch {
    setStatus(t("statusSaveFailed"), true);
  }
}

async function checkSavedPoliciesNow() {
  setStatus(t("statusCheckingWatched"));
  try {
    const result = await chrome.runtime.sendMessage({ type: "CHECK_SAVED_POLICIES_NOW" });
    if (!result?.ok) throw new Error(result?.error || "Policy check failed");
    const failed = result.failed || 0;
    setStatus(
      t("statusWatchedChecked", [result.checked || 0, result.changed || 0, result.notified || 0, failed]),
      failed > 0
    );
  } catch {
    setStatus(t("statusWatchedCheckFailed"), true);
  }
}

// --- Export ------------------------------------------------------------------

// Built at export time from the current inputs, in the current language:
// the verdict (levels, findings with their sentence, actions) and, for
// machines, the analysed document.
function buildExportPayload() {
  if (viewMode === "paste") {
    const pasteAnalysis = currentPasteAnalysis();
    if (!pasteAnalysis?.ok) return null;
    return buildReportPayload(
      {
        source: { title: t("pastedTextSource"), url: "", type: "pasted-text" },
        policyAnalysis: pasteAnalysis,
        verdict: pasteDocumentVerdict(pasteAnalysis)
      },
      exportOptions()
    );
  }
  if (!lastInputs) return null;
  const { policy, terms, verdict } = computeSiteAnalysis(lastInputs);
  return buildReportPayload(
    {
      source: { title: lastInputs.title, url: lastInputs.pageUrl, type: "page" },
      policyAnalysis: policy?.ok ? policy : terms?.ok ? terms : null,
      verdict
    },
    exportOptions()
  );
}

function exportOptions() {
  return { ...viewOptions(), locale: localeCode() };
}

function exportLatestReport(format) {
  const payload = buildExportPayload();
  if (!payload) {
    setStatus(t("statusNothingToSave"), true);
    return;
  }

  if (format === "json") {
    const content = buildJsonReport(payload);
    const fileName = buildReportFileName(payload.source, "json");
    downloadTextFile(content, fileName, "application/json;charset=utf-8");
    setStatus(t("statusResultSaved"));
    return;
  }

  const content = buildMarkdownReport(payload, exportOptions());
  const fileName = buildReportFileName(payload.source, "md");
  downloadTextFile(content, fileName, "text/markdown;charset=utf-8");
  setStatus(t("statusResultSaved"));
}

// --- Observation baseline ----------------------------------------------------

async function resetContentConsentTiming(tabId, fullReset = false, documentId = "") {
  try {
    await chrome.tabs.sendMessage(
      tabId,
      { type: fullReset ? "RESET_CONSENT_TIMELINE" : "RESET_CONSENT_CHOICE" },
      documentId ? { documentId } : undefined
    );
  } catch {
    // Restricted pages may not have a content script; the network baseline still resets.
  }
}

async function saveObservationSnapshot() {
  const generation = analysisGeneration;
  try {
    const tab = await getActiveTab();
    if (!isCurrentAnalysis(generation)) return;
    if (!tab?.id) throw new Error("No active tab");
    const pageContext = await requireCurrentPageContext(tab.id);
    if (!isCurrentAnalysis(generation)) return;
    const documentFingerprint = documentUrlFingerprint(pageContext.url);

    const response = await chrome.runtime.sendMessage({
      type: "SAVE_OBSERVATION_SNAPSHOT",
      tabId: tab.id,
      documentId: pageContext.documentId,
      documentFingerprint,
      // A key, not text: the stored label must not replay today's language.
      labelKey: "snapshotLabelUser"
    });
    if (!isCurrentAnalysis(generation)) return;
    if (response?.code === "STALE_PAGE") {
      setStatus(t("popupError_pageChanged"), true);
      return;
    }
    if (!response?.ok) throw new Error(response?.error || "Snapshot save failed");
    await requireCurrentPageContext(tab.id, pageContext.url, pageContext.documentId);
    if (!isCurrentAnalysis(generation)) return;
    await resetContentConsentTiming(tab.id, false, pageContext.documentId);
    if (!isCurrentAnalysis(generation)) return;
    setStatus(t("statusBaselineSaved"));
  } catch (error) {
    if (!isCurrentAnalysis(generation)) return;
    const stale = String(error?.message || "").includes("page context changed");
    setStatus(t(stale ? "popupError_pageChanged" : "statusBaselineSaveFailed"), true);
  }
}

// The current analysis stays on screen until the record is actually cleared;
// then the page is analysed again, which drops anything still loading for the
// old record.
async function resetObservation() {
  const generation = analysisGeneration;

  try {
    const tab = await getActiveTab();
    if (!isCurrentAnalysis(generation)) return;
    if (!tab?.id) throw new Error("No active tab");
    const pageContext = await requireCurrentPageContext(tab.id);
    if (!isCurrentAnalysis(generation)) return;
    const documentFingerprint = documentUrlFingerprint(pageContext.url);

    const response = await chrome.runtime.sendMessage({
      type: "CLEAR_NETWORK_ACTIVITY",
      tabId: tab.id,
      documentId: pageContext.documentId,
      documentFingerprint
    });
    if (!isCurrentAnalysis(generation)) return;
    if (response?.code === "STALE_PAGE") {
      setStatus(t("popupError_pageChanged"), true);
      return;
    }
    if (!response?.ok) throw new Error(response?.error || "Observation reset failed");
    await requireCurrentPageContext(tab.id, pageContext.url, pageContext.documentId);
    if (!isCurrentAnalysis(generation)) return;
    beginAnalysis();
    await resetContentConsentTiming(tab.id, true, pageContext.documentId);
    // Look again right away, so the screen never stays empty.
    void analyzeCurrentPage();
    setStatus(t("statusRecordCleared"));
  } catch (error) {
    if (!isCurrentAnalysis(generation)) return;
    const stale = String(error?.message || "").includes("page context changed");
    setStatus(t(stale ? "popupError_pageChanged" : "statusRecordClearFailed"), true);
  }
}

// --- Pasted text -------------------------------------------------------------

function currentPasteAnalysis() {
  const text = String(policyText.value || "").slice(0, MAX_PASTED_POLICY_LENGTH);
  return text.trim() ? analyzePolicy(text) : null;
}

// A pasted document is judged alone: one area, the one its kind belongs to.
function pasteDocumentVerdict(analysis) {
  const kind = analysis.kind === "terms" ? "terms" : "privacy";
  const verdict = buildVerdict({
    policy: kind === "privacy" ? analysis : { state: "not_found" },
    terms: kind === "terms" ? analysis : { state: "not_found" }
  });
  return { ...verdict, areas: [verdict.areas.find((item) => item.id === AREA_FOR_KIND[kind])] };
}

// Pasted text is its own view: it never replaces or invalidates the site
// analysis, whose documents may still be loading behind it.
function renderPaste() {
  if (viewMode !== "paste") return;
  const analysis = currentPasteAnalysis();
  pasteAnalysisOk = analysis?.ok === true;
  if (!analysis) {
    verdictEl.innerHTML = "";
    lastMascotState = "";
    areasEl.innerHTML = "";
    actionsEl.innerHTML = "";
    renderMenu();
    return;
  }
  const documentVerdict = pasteDocumentVerdict(analysis);
  const [area] = documentVerdict.areas;
  const view = viewOptions();
  verdictEl.innerHTML = renderVerdict(documentVerdict, {
    ...view,
    mascotSettled: mascotSettled(verdictMascotState(documentVerdict))
  });
  areasEl.innerHTML = renderArea(area, { ...view, expanded: true });
  actionsEl.innerHTML = renderActions(documentVerdict, view);
  renderMenu();
}

function analyzePastedText() {
  window.clearTimeout(pastedAnalysisTimer);
  pastedAnalysisTimer = null;
  renderPaste();
}

function queuePastedTextAnalysis() {
  window.clearTimeout(pastedAnalysisTimer);
  pastedAnalysisTimer = window.setTimeout(analyzePastedText, PASTED_ANALYSIS_DELAY_MS);
}

function showSiteView() {
  window.clearTimeout(pastedAnalysisTimer);
  pastedAnalysisTimer = null;
  viewMode = "site";
  pastePanel.hidden = true;
}

function openPastePanel() {
  viewMode = "paste";
  pastePanel.hidden = false;
  setStatus("");
  renderPaste();
  policyText.focus();
}

function closePastePanel() {
  showSiteView();
  if (lastInputs) renderSite();
  else if (siteMessage) renderSiteMessage();
  renderMenu();
}

// --- Language ----------------------------------------------------------------

// Review Focus 1: the choice applies at once to everything on screen, and a
// document still loading renders in it when it lands, because rendering
// always re-runs the analyzers on the raw inputs.
async function handleLanguageChange(value) {
  if (!trustedLocalStorageAvailable) return;
  const selected = LOCALE_PREFERENCES.has(value) ? value : "auto";
  localePreference = selected;
  await setLocalePreference(selected);
  await applyI18n();
  refreshStaticLabels();
  setStatus("");
  rerenderInCurrentLanguage();
}

function refreshStaticLabels() {
  for (const [button, key] of [
    [settingsButton, "popupSettings"],
    [moreMenuButton, "popupMore"]
  ]) {
    button.setAttribute("title", t(key));
    button.setAttribute("aria-label", t(key));
  }
}

// --- Menu and events ---------------------------------------------------------

function setMoreMenuOpen(open) {
  moreMenu.hidden = !open;
  moreMenuButton.setAttribute("aria-expanded", String(open));
  if (open) renderMenu();
}

function handleMenuAction(action) {
  if (action === "language") return false;
  setMoreMenuOpen(false);
  // The chosen item is now hidden; keep keyboard focus on the ⋯ button.
  if (action !== "paste") moreMenuButton.focus();
  switch (action) {
    case "paste":
      openPastePanel();
      return true;
    case "export-markdown":
      exportLatestReport("markdown");
      return true;
    case "export-json":
      exportLatestReport("json");
      return true;
    default:
      break;
  }
  if (!trustedLocalStorageAvailable) return true;
  switch (action) {
    case "watch-policy":
      void saveCurrentPolicySnapshot();
      break;
    case "stop-watching":
      void deleteCurrentPolicySnapshot();
      break;
    case "check-policies":
      void checkSavedPoliciesNow();
      break;
    case "save-baseline":
      void saveObservationSnapshot();
      break;
    case "reset-observation":
      void resetObservation();
      break;
    default:
      break;
  }
  return true;
}

function actionTarget(event) {
  const target = event?.target;
  const control = typeof target?.closest === "function" ? target.closest("[data-action]") : null;
  return control && !control.disabled ? control : null;
}

function toggleArea(control) {
  const areaId = control.dataset.area;
  if (!["behavior", "policy", "terms"].includes(areaId)) return;
  const open = !expandedAreas.has(areaId);
  userToggledAreas.add(areaId);
  if (open) expandedAreas.add(areaId);
  else expandedAreas.delete(areaId);
  control.setAttribute("aria-expanded", String(open));
  const details = areasEl.querySelector?.(`#area-${areaId}-details`);
  if (details) details.hidden = !open;
}

function bindPopupEvents() {
  moreMenuButton.addEventListener("click", () => setMoreMenuOpen(moreMenu.hidden));
  settingsButton.addEventListener("click", openSettings);
  moreMenu.addEventListener("click", (event) => {
    const control = actionTarget(event);
    if (!control) return;
    handleMenuAction(control.dataset.action);
  });
  moreMenu.addEventListener("change", (event) => {
    const control = actionTarget(event);
    if (control?.dataset.action === "language") void handleLanguageChange(control.value);
  });
  areasEl.addEventListener("click", (event) => {
    const control = actionTarget(event);
    if (!control) return;
    if (control.dataset.action === "toggle-area") toggleArea(control);
    else if (control.dataset.action === "open-document") void openDocumentInTab(control.dataset.url);
    else if (control.dataset.action === "retry-document") retrySiteDocument(control.dataset.area);
    else if (control.dataset.action === "consent-choice") void applyConsentChoice(control);
    else if (control.dataset.action === "open-cookie-settings") void openSiteCookieSettings(control.dataset.cookieSettings);
  });
  // The ad-cookie action. blockAdCookies runs inside the click, so Chrome
  // can show its permission prompt.
  actionsEl.addEventListener("click", (event) => {
    const control = actionTarget(event);
    if (!control) return;
    if (control.dataset.action === "block-ad-cookies") blockAdCookies();
    else if (control.dataset.action === "unblock-ad-cookies") void unblockAdCookies();
  });
  pastePanel.addEventListener("click", (event) => {
    if (actionTarget(event)?.dataset.action === "close-paste") closePastePanel();
  });
  policyText.addEventListener("input", queuePastedTextAnalysis);
  document.addEventListener?.("keydown", (event) => {
    if (event.key !== "Escape" || moreMenu.hidden) return;
    setMoreMenuOpen(false);
    moreMenuButton.focus();
  });
  document.addEventListener?.("click", (event) => {
    if (moreMenu.hidden) return;
    // The path is fixed when the click starts, so a menu item that re-rendered
    // the menu during this click still counts as inside it.
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    if (path.includes(moreMenu) || path.includes(moreMenuButton)) return;
    setMoreMenuOpen(false);
  });
}

async function startPopup() {
  trustedLocalStorageAvailable = await ensureTrustedLocalStorage();
  if (trustedLocalStorageAvailable) {
    // The worker can't read media queries; it animates the toolbar icon only
    // when this setting allows motion.
    recordReducedMotion(chrome.storage.local, reducedMotionQuery(globalThis));
    await applyI18n();
    const savedLocale = await getLocalePreference();
    localePreference = LOCALE_PREFERENCES.has(savedLocale) ? savedLocale : "auto";
  } else {
    applyI18nWithoutStorage();
    if (storageIsolationWarning) storageIsolationWarning.hidden = false;
  }
  refreshStaticLabels();
  bindPopupEvents();
  renderMenu();
  await analyzeCurrentPage();
}

startPopup();
