import { MAX_POLICY_ANALYSIS_CHARS, analyzePolicy, policySectionTitle, riskTitle } from "./analyzer.js";
import {
  POLICY_SNAPSHOTS_KEY,
  comparePolicySnapshot,
  createPolicySnapshot,
  hashText,
  loadPolicyCheckHealth,
  loadPolicySnapshots,
  normalizePolicyUrl,
  normalizePolicyText,
  rebaselinePolicySnapshot,
  recordPolicyCheckResults,
  savePolicySnapshot,
  sanitizeNotificationDedupe,
  withPolicyStorageLock
} from "./policySnapshots.js";
import {
  buildPolicyChangeDedupeKey,
  buildPolicyChangeNotification,
  extractPolicyDocumentFromHtml,
  shouldNotifyPolicyChange
} from "./policyMonitor.js";
import {
  OBSERVATION_SNAPSHOT_LABEL_KEYS,
  documentUrlFingerprint,
  cookieIdentity,
  fetchPolicyDocument,
  getCookieAttributionTabIds,
  isObservationSessionCurrent,
  isRequestEventInSession,
  mapPolicyChecksWithConcurrency,
  reconcileCookieRecords,
  sanitizeCookieRecord,
  sanitizeFieldKeys,
  sanitizeNetworkUrl,
  sanitizeRequestDetails,
  sameDocumentUrl,
  validatePolicyFetchUrl,
  validateRuntimeMessage
} from "./backgroundSecurity.js";
import { getLocalePreference, setLocalePreference, t } from "./i18n.js";
import { companionOverlayLabels, createCompanionState } from "./companionRuntime.js";
import {
  COMPANION_OVERLAY_ENABLED_KEY,
  companionStorageUnavailableResponse,
  loadCompanionOverlayEnabled,
  normalizeCompanionOverlayEnabled
} from "./companionSettings.js";
import {
  createCompanionOverlayRuntime,
  reserveCompanionOverlayGeneration
} from "./companionOverlayRuntime.js";
import {
  CONSENT_AUTO_REJECT_KEY,
  COOKIE_BLOCK_AUTO_KEY,
  OBSERVATION_SETTINGS_KEY,
  createObservationMatcher,
  normalizeConsentAutoReject,
  normalizeCookieBlockAuto,
  normalizeObservationSettings
} from "./observationSettings.js";
import { createCookieChangeQueue, createTabRequestTokenBucket } from "./runtimeLimits.js";
import { REDUCED_MOTION_KEY, loadReducedMotion, normalizeReducedMotion } from "./motionPreference.js";
import { createToolbarIconController, toolbarIconTitle } from "./toolbarIcon.js";
import { createMascotImageSource } from "./mascotImages.js";
import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";
import { createSiteDocumentFetcher } from "./siteDocuments.js";
import { createDocumentDiscovery } from "./documentDiscovery.js";
import { adCookieCompanyCount, adCookieDomains } from "./behavior.js";
import { cookieBlockSite, createCookieBlocks } from "./cookieBlocks.js";
import { createAutoCookieBlockScheduler } from "./autoCookieBlocks.js";
import { loadCustomVendorRules } from "./customRulesStorage.js";

const MAX_REQUESTS_PER_TAB = 300;
const MAX_COOKIES_PER_TAB = 120;
const MAX_SNAPSHOTS_PER_TAB = 5;
const MAX_TRACKED_FRAME_DOCUMENTS = 64;
const MAX_LIVE_FRAMES_INSPECTED = 512;
const MAX_OBSERVED_TABS = 50;
const MAX_PERSISTED_TABS = MAX_OBSERVED_TABS;
const MAX_PERSISTED_STATE_BYTES = 4 * 1024 * 1024;
const OBSERVATION_TTL_MS = 60 * 60 * 1000;
const SESSION_PERSIST_DELAY_MS = 2_000;
const SESSION_PERSIST_MAX_RETRIES = 3;
const COOKIE_CHANGE_BATCH_DELAY_MS = 100;
const MAX_PENDING_COOKIE_CHANGES = 500;
const MAX_PENDING_COOKIE_CHANGES_PER_DOMAIN = 50;
const MAX_PENDING_INITIAL_REQUESTS = 500;
const MAX_PENDING_INITIAL_REQUESTS_PER_TAB = 50;
const SUBRESOURCE_REQUEST_BURST_CAPACITY = 300;
const SUBRESOURCE_REQUEST_REFILL_PER_SECOND = 60;
const MAX_REQUEST_RATE_BUCKETS = 256;
const REQUEST_RATE_BUCKET_IDLE_TTL_MS = 10 * 60 * 1000;
const OBSERVATION_SESSION_KEY = "observationSessionStateV1";
const OBSERVATION_SESSION_VERSION = 4;
const OBSERVATION_SESSION_LAYOUT = "per-tab-v1";
const OBSERVATION_SESSION_SHARD_PREFIX = "observationSessionTabV4:";
const MAX_PERSISTED_INDEX_BYTES = 256 * 1024;
const MAX_PERSISTED_TAB_SHARD_BYTES = Math.floor(
  (MAX_PERSISTED_STATE_BYTES - MAX_PERSISTED_INDEX_BYTES) / MAX_PERSISTED_TABS
);
const tabRequests = new Map();
const tabCookies = new Map();
const tabObservationStartedAt = new Map();
const tabSnapshots = new Map();
const tabRiskIndicators = new Map();
const tabTransientCompanionStates = new Map();
const tabSessions = new Map();
const tabGenerations = new Map();
const tabFrameDocuments = new Map();
const tabProvisionalFrameDocuments = new Map();
const pendingMainFrameNavigations = new Map();
const pendingFrameNavigations = new Map();
const tabRecoveryPromises = new Map();
const tabEligibility = new Map();
const tabRateLimitMainRequestIds = new Map();
const initializationNavigationTabs = new Set();
const POLICY_CHECK_ALARM = "policy-snapshot-check";
const OBSERVATION_TTL_ALARM = "observation-session-expiry";
const NOTIFIED_POLICY_CHANGES_KEY = "notifiedPolicyChanges";
const POLICY_CHECK_INTERVAL_MINUTES = 360;
const POLICY_CHECK_INTERVAL_MS = POLICY_CHECK_INTERVAL_MINUTES * 60 * 1000;
const EXPLICIT_INDICATOR_PRIORITY_MS = 5 * 60 * 1000;
// Page and document titles handed to the analyzer, as the site-document fetch bounds them.
const MAX_DOCUMENT_TITLE_CHARS = 512;
const EXPLICIT_INDICATOR_SOURCES = new Set(["popup-page"]);
// The page badge's mascot pictures, read from the package once and handed to
// the badge as data: URLs (nothing is exposed to sites as a file).
const mascotImages = createMascotImageSource({
  fetch: (url) => fetch(url),
  getURL: (path) => chrome.runtime.getURL(path)
});
// The site's own privacy policy and terms, fetched for the popup (design §5).
const siteDocuments = createSiteDocumentFetcher({
  currentTopDocument: (tabId) => getCurrentTabDocument(tabId)
});
// Where a site keeps its privacy policy and terms when the page has no link
// to them (design §1). Home pages are read like documents: https only, no
// redirects, the page's own domain family.
const siteDocumentDiscovery = createDocumentDiscovery({
  fetchHtml: async (url) => (await fetchPolicyDocument(url, { reportRedirects: true })).text,
  // Same cache, same-family check and page check as FETCH_SITE_DOCUMENT.
  fetchDocument: (url, context) => siteDocuments.fetch(context.tabId, context.documentId, url)
});
// The ad companies' cookies blocked on the sites the user chose (design
// 2026-12-06 §4). chrome.contentSettings exists only once the optional
// permission is granted, so it is read at every use; the permission events
// are listened to from here, the worker's top level.
const cookieBlocks = createCookieBlocks({
  contentSettings: () => chrome.contentSettings,
  storage: chrome.storage.local,
  permissions: chrome.permissions
});
const PENDING_AD_COOKIE_BLOCK_KEY = "pendingAdCookieBlock";
const PENDING_AD_COOKIE_BLOCK_TTL_MS = 60_000;
let pendingAdCookieBlock = null;
// Opt-in automatic blocking (spec §4), off by default.
let cookieBlockAuto = false;
const RISK_LEVELS = new Set(["unknown", "analyzing", "low", "medium", "high"]);
let persistTimer = null;
let persistInFlight = null;
let persistFailureCount = 0;
let cookieFlushTimer = null;
let cookieFlushInFlight = null;
const subresourceRequestLimiter = createTabRequestTokenBucket({
  capacity: SUBRESOURCE_REQUEST_BURST_CAPACITY,
  refillPerSecond: SUBRESOURCE_REQUEST_REFILL_PER_SECOND,
  maxEntries: MAX_REQUEST_RATE_BUCKETS,
  idleTtlMs: REQUEST_RATE_BUCKET_IDLE_TTL_MS
});
const pendingCookieChanges = createCookieChangeQueue({
  maxSize: MAX_PENDING_COOKIE_CHANGES,
  maxPerDomain: MAX_PENDING_COOKIE_CHANGES_PER_DOMAIN,
  identityOf: (changeInfo) => cookieIdentity(changeInfo?.cookie),
  domainOf: queuedCookieDomain,
  merge: mergeQueuedCookieChanges
});
const pendingInitializationRequests = [];
const dirtyPersistedTabRevisions = new Map();
const deletedPersistedTabRevisions = new Map();
const knownPersistedTabKeys = new Map();
let stateRevision = 0;
let persistedRevision = 0;
let persistenceLayoutDirtyRevision = 0;
let observationSettings = normalizeObservationSettings();
let observationMatcher = createObservationMatcher(observationSettings);
// The block sites (registrable domains) of the origins left out of watching.
let excludedCookieBlockSites = new Set();
let observationRuntimeState = "initializing";
let localStorageTrustedContextsOnly = false;
let companionOverlayEnabled = false;
// Opt-in automatic cookie refusal. Pages cannot read storage, so each page
// gets this value from the worker with its observation settings.
let consentAutoReject = false;
// Recorded by the extension's pages (a worker has no media queries).
let reducedMotionPreferred = false;
const companionOverlayGenerationReady = reserveCompanionOverlayGeneration(
  chrome.storage.session
).catch(() => null);
let policyCheckInFlight = null;
let policyCheckInFlightForced = false;
let forcedPolicyCheckQueued = null;
let observationSequence = 0;
let observationTtlAlarmScheduledFor = null;
let observationTtlAlarmKnownCleared = false;
let observationTtlEnforcementInFlight = null;

function nextObservationSequence() {
  observationSequence += 1;
  return observationSequence;
}

function applyObservationSettings(value) {
  observationSettings = normalizeObservationSettings(value);
  observationMatcher = createObservationMatcher(observationSettings);
  // A cookie block is site-wide ("*://*.<site>/*"), so automatic blocking
  // keeps away from every address of a site with a left-out origin
  // (Review Focus 5).
  excludedCookieBlockSites = new Set();
  for (const origin of observationSettings.excludedOrigins) {
    const site = cookieBlockSite(origin);
    if (site) excludedCookieBlockSites.add(site);
  }
  return observationSettings;
}

// Ruling R41: a site the user left out in settings gets no page badge at all,
// not even the popup's verdict. Pausing watching everywhere is not leaving a
// site out: the badge may then still show the popup's in-memory verdict.
function companionExcludedUrl(url) {
  try {
    return observationSettings.excludedOrigins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

// Where the page badge would show if it is on: any web page except a site
// the user left out. The toolbar then shows the logo instead of the mascot.
function companionOverlayAppliesTo(url) {
  try {
    const { protocol } = new URL(url);
    return (protocol === "http:" || protocol === "https:") && !companionExcludedUrl(url);
  } catch {
    return false;
  }
}

function observationRuntimeIsStarting() {
  return observationRuntimeState === "initializing" || observationRuntimeState === "flushing";
}

function markInitializationNavigation(tabId, frameId = 0) {
  if (
    observationRuntimeIsStarting() &&
    frameId === 0 &&
    Number.isInteger(tabId) &&
    tabId >= 0
  ) {
    initializationNavigationTabs.add(tabId);
  }
}

function captureTabObservationBackup(tabId) {
  const session = getLiveTabSession(tabId);
  if (!session) return null;
  return {
    session: { ...session },
    generation: tabGenerations.has(tabId) ? tabGenerations.get(tabId) : null,
    requests: [...(tabRequests.get(tabId) || [])],
    cookies: [...(tabCookies.get(tabId) || [])],
    observationStartedAt: tabObservationStartedAt.get(tabId),
    snapshots: [...(tabSnapshots.get(tabId) || [])],
    riskIndicator: tabRiskIndicators.has(tabId) ? { ...tabRiskIndicators.get(tabId) } : null,
    frameDocuments: new Map(tabFrameDocuments.get(tabId) || []),
    eligible: tabEligibility.get(tabId)
  };
}

function restoreTabObservationBackup(tabId, backup) {
  if (
    !backup?.session ||
    sessionExpired(backup.session) ||
    !observationMatcher(backup.session.origin)
  ) {
    return false;
  }
  tabSessions.set(tabId, { ...backup.session });
  if (Number.isFinite(backup.generation)) tabGenerations.set(tabId, backup.generation);
  else tabGenerations.delete(tabId);
  tabRequests.set(tabId, [...backup.requests]);
  tabCookies.set(tabId, [...backup.cookies]);
  if (Number.isFinite(backup.observationStartedAt)) {
    tabObservationStartedAt.set(tabId, backup.observationStartedAt);
  } else {
    tabObservationStartedAt.delete(tabId);
  }
  tabSnapshots.set(tabId, [...backup.snapshots]);
  tabFrameDocuments.set(tabId, new Map(backup.frameDocuments));
  tabProvisionalFrameDocuments.delete(tabId);
  if (backup.riskIndicator) {
    publishRiskIndicator(tabId, backup.riskIndicator);
  } else {
    tabTransientCompanionStates.delete(tabId);
    tabRiskIndicators.delete(tabId);
    clearActionBadge(tabId);
  }
  tabEligibility.set(tabId, typeof backup.eligible === "boolean" ? backup.eligible : true);
  scheduleObservationStatePersist(tabId);
  return true;
}

function normalizedNavigationTarget(url) {
  const normalized = sanitizeNetworkUrl(url);
  const documentFingerprint = documentUrlFingerprint(url);
  return normalized && documentFingerprint
    ? { navigationKey: normalized.url, documentFingerprint }
    : null;
}

function currentPendingMainBackup(tabId) {
  const pending = pendingMainFrameNavigations.get(tabId);
  // Duration is not a commit signal. Slow responses and redirect chains must
  // keep the last authoritative document as their recovery/persistence base.
  if (!pending) return captureTabObservationBackup(tabId);
  if (!pending.backup || !sessionExpired(pending.backup.session)) {
    return pending.backup || null;
  }
  pending.backup = null;
  pendingMainFrameNavigations.set(tabId, pending);
  scheduleObservationStatePersist(tabId);
  return null;
}

function rememberPendingMainNavigation(tabId, url, options = {}) {
  const explicitNavigation = sanitizeNetworkUrl(options.navigationKey);
  const explicitFingerprint =
    typeof options.documentFingerprint === "string" && options.documentFingerprint.length <= 64
      ? options.documentFingerprint
      : "";
  const target =
    explicitNavigation && explicitFingerprint
      ? {
          navigationKey: explicitNavigation.url,
          documentFingerprint: explicitFingerprint
        }
      : normalizedNavigationTarget(url);
  if (!target) return null;
  const previous = pendingMainFrameNavigations.get(tabId);
  const candidateBackup =
    Object.hasOwn(options, "backup")
      ? options.backup
      : previous
        ? currentPendingMainBackup(tabId)
        : captureTabObservationBackup(tabId);
  const backup =
    candidateBackup?.session && !sessionExpired(candidateBackup.session)
      ? candidateBackup
      : null;
  const pending = {
    ...target,
    documentId:
      typeof options.documentId === "string" ? options.documentId.slice(0, 128) : "",
    timeStamp: Number.isFinite(options.timeStamp) ? options.timeStamp : Date.now(),
    sequence: Number.isFinite(options.sequence) ? options.sequence : nextObservationSequence(),
    capturedAt: Date.now(),
    backup
  };
  pendingMainFrameNavigations.set(tabId, pending);
  while (pendingMainFrameNavigations.size > MAX_OBSERVED_TABS) {
    const oldestTabId = Array.from(pendingMainFrameNavigations.entries()).sort(
      ([, left], [, right]) => left.capturedAt - right.capturedAt
    )[0]?.[0];
    if (oldestTabId === undefined) break;
    pendingMainFrameNavigations.delete(oldestTabId);
  }
  // Persistence uses the committed-page backup while this navigation remains
  // provisional. Reclassify the tab after the pending boundary is installed;
  // rotate/drop may have marked the provisional state immediately beforehand.
  scheduleObservationStatePersist(tabId);
  return pending;
}

function navigationTargetMatchesPending(details, pending) {
  if (!pending) return false;
  const target = normalizedNavigationTarget(details?.url || "");
  if (
    !target ||
    target.navigationKey !== pending.navigationKey ||
    target.documentFingerprint !== pending.documentFingerprint
  ) {
    return false;
  }
  return true;
}

function navigationMatchesPending(details, pending) {
  if (!navigationTargetMatchesPending(details, pending)) return false;
  const documentId =
    typeof details?.documentId === "string" ? details.documentId.slice(0, 128) : "";
  return !documentId || !pending.documentId || documentId === pending.documentId;
}

function rememberPendingFrameNavigation(details, sequence) {
  const { tabId, frameId } = details;
  if (!getLiveTabSession(tabId)) return;
  const target = normalizedNavigationTarget(details.url || "");
  if (!target) return;
  const tabPending = pendingFrameNavigations.get(tabId) || new Map();
  tabPending.set(frameId, {
    ...target,
    sequence,
    capturedAt: Date.now()
  });
  while (tabPending.size > MAX_TRACKED_FRAME_DOCUMENTS) {
    tabPending.delete(tabPending.keys().next().value);
  }
  pendingFrameNavigations.set(tabId, tabPending);
}

function forgetPendingFrameNavigation(tabId, frameId) {
  const tabPending = pendingFrameNavigations.get(tabId);
  if (!tabPending) return;
  tabPending.delete(frameId);
  if (tabPending.size === 0) pendingFrameNavigations.delete(tabId);
}

function takeMatchingPendingFrameNavigation(details) {
  const tabPending = pendingFrameNavigations.get(details.tabId);
  const pending = tabPending?.get(details.frameId);
  if (!pending || !navigationMatchesPending(details, pending)) return null;
  forgetPendingFrameNavigation(details.tabId, details.frameId);
  return pending;
}

function captureRequestEvent(details) {
  if (details.documentLifecycle && details.documentLifecycle !== "active") return null;
  const request = sanitizeRequestDetails(details);
  if (!request) return null;
  const observedAt = Date.now();
  request.timeStamp = observedAt;
  const documentId = typeof details.documentId === "string" ? details.documentId.slice(0, 128) : "";
  if (request.type !== "main_frame" && !documentId) return null;
  return {
    tabId: details.tabId,
    type: request.type,
    frameId: Number.isInteger(details.frameId) ? details.frameId : -1,
    documentId,
    parentDocumentId:
      typeof details.parentDocumentId === "string" ? details.parentDocumentId.slice(0, 128) : "",
    documentFingerprint:
      request.type === "main_frame" ? documentUrlFingerprint(details.url) : "",
    timeStamp: observedAt,
    sequence: nextObservationSequence(),
    request
  };
}

function requestCaptureAllowedByRateLimit(details) {
  return details?.type === "main_frame" || subresourceRequestLimiter.allow(details?.tabId);
}

function resetSubresourceRateLimitForMainFrame(details) {
  if (details?.type !== "main_frame" || !Number.isInteger(details.tabId) || details.tabId < 0) {
    return;
  }
  const requestId =
    typeof details.requestId === "string" ? details.requestId.slice(0, 128) : "";
  if (requestId && tabRateLimitMainRequestIds.get(details.tabId) === requestId) return;
  subresourceRequestLimiter.delete(details.tabId);
  if (requestId) tabRateLimitMainRequestIds.set(details.tabId, requestId);
  else tabRateLimitMainRequestIds.delete(details.tabId);
}

function enqueueInitializationRequest(event) {
  const sameTabIndexes = [];
  for (let index = 0; index < pendingInitializationRequests.length; index += 1) {
    if (pendingInitializationRequests[index].tabId === event.tabId) sameTabIndexes.push(index);
  }

  if (sameTabIndexes.length >= MAX_PENDING_INITIAL_REQUESTS_PER_TAB) {
    const nonMainIndex = sameTabIndexes.find(
      (index) => pendingInitializationRequests[index].type !== "main_frame"
    );
    if (nonMainIndex === undefined && event.type !== "main_frame") return;
    pendingInitializationRequests.splice(nonMainIndex ?? sameTabIndexes[0], 1);
  }

  pendingInitializationRequests.push(event);
  if (pendingInitializationRequests.length <= MAX_PENDING_INITIAL_REQUESTS) return;
  const nonMainIndex = pendingInitializationRequests.findIndex(
    (pending) => pending.type !== "main_frame"
  );
  pendingInitializationRequests.splice(nonMainIndex >= 0 ? nonMainIndex : 0, 1);
}

function recoveredSessionStartedSequence(tabId) {
  let earliestSequence = Number.POSITIVE_INFINITY;
  for (const event of pendingInitializationRequests) {
    if (event.tabId !== tabId || !Number.isFinite(event.sequence)) continue;
    earliestSequence = Math.min(earliestSequence, event.sequence);
  }
  return Number.isFinite(earliestSequence) ? earliestSequence : nextObservationSequence();
}

function rememberRequest(event) {
  const session = getLiveTabSession(event.tabId);
  if (!session) return;
  const topLevelUrl = event.type === "main_frame" ? event.request.url : session.navigationKey;
  if (!observationMatcher(topLevelUrl)) return;
  if (!requestBelongsToSession(event, session)) return;
  if (!touchSession(event.tabId)) return;

  const requests = tabRequests.get(event.tabId) || [];
  requests.push(event.request);

  if (requests.length > MAX_REQUESTS_PER_TAB) {
    requests.splice(0, requests.length - MAX_REQUESTS_PER_TAB);
  }

  tabRequests.set(event.tabId, requests);
  scheduleObservationStatePersist(event.tabId);
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (observationRuntimeState === "paused") return;
    resetSubresourceRateLimitForMainFrame(details);
    if (observationRuntimeIsStarting()) {
      if (!requestCaptureAllowedByRateLimit(details)) return;
      const event = captureRequestEvent(details);
      if (!event) return;
      if (event.type === "main_frame") markInitializationNavigation(event.tabId, 0);
      enqueueInitializationRequest(event);
      return;
    }
    if (details.type === "main_frame") {
      const allowed = observationMatcher(details.url);
      tabEligibility.set(details.tabId, allowed);
      if (!allowed) {
        const event = captureRequestEvent(details);
        if (event) void processCapturedRequest(event).catch(() => {});
        else void observationStateReady.then(() => dropTabObservation(details.tabId)).catch(() => {});
        return;
      }
    } else if (tabEligibility.get(details.tabId) === false) {
      return;
    }
    if (!requestCaptureAllowedByRateLimit(details)) return;
    const event = captureRequestEvent(details);
    if (!event) return;
    void processCapturedRequest(event).catch(() => {});
  },
  { urls: ["http://*/*", "https://*/*"] }
);

async function processCapturedRequest(event) {
  await observationStateReady;
  return processCapturedRequestAfterInitialization(event);
}

async function processCapturedRequestAfterInitialization(event) {
  if (event.type === "main_frame") {
    if (!observationMatcher(event.request.url)) {
      const backup = currentPendingMainBackup(event.tabId);
      tabEligibility.set(event.tabId, false);
      dropTabObservation(event.tabId);
      rememberPendingMainNavigation(event.tabId, event.request.url, {
        backup,
        documentId: event.documentId,
        documentFingerprint: event.documentFingerprint,
        navigationKey: event.request.url,
        timeStamp: event.timeStamp,
        sequence: event.sequence
      });
      return;
    }
    tabEligibility.set(event.tabId, true);
    const current = tabSessions.get(event.tabId);
    if (current && event.sequence < current.startedSequence) return;
    const backup = currentPendingMainBackup(event.tabId);
    // event.request.url is already reduced and is reduced again below. The
    // reduction is idempotent, so these keys equal the commit's key reduced
    // once from Chrome's address (ruling R40); the fingerprint is the raw one.
    const session = rotateTabObservation(event.tabId, event.request.url, event.documentId, {
      documentFingerprint: event.documentFingerprint,
      startedAt: event.timeStamp,
      startedSequence: event.sequence
    });
    if (!session) return;
    rememberPendingMainNavigation(event.tabId, event.request.url, {
      backup,
      documentId: event.documentId,
      documentFingerprint: event.documentFingerprint,
      navigationKey: event.request.url,
      timeStamp: event.timeStamp,
      sequence: event.sequence
    });
  } else if (!getLiveTabSession(event.tabId)) {
    const recovered = await recoverTabObservation(event);
    if (!recovered) return;
  }

  const documentIds = knownFrameDocumentIds(event.tabId);
  if (
    event.type === "sub_frame" &&
    event.documentId &&
    event.parentDocumentId &&
    documentIds.has(event.parentDocumentId)
  ) {
    rememberProvisionalDocumentId(event.tabId, event.frameId, event.documentId);
  }
  rememberRequest(event);
}

async function recoverTabObservation(event) {
  if (tabEligibility.get(event.tabId) === false) return null;
  if (tabRecoveryPromises.has(event.tabId)) return tabRecoveryPromises.get(event.tabId);
  const recovery = recoverTabObservationOnce(event.tabId, {
    startedAt: event.timeStamp,
    startedSequence: event.sequence
  }).finally(() => {
    if (tabRecoveryPromises.get(event.tabId) === recovery) tabRecoveryPromises.delete(event.tabId);
  });
  tabRecoveryPromises.set(event.tabId, recovery);
  return recovery;
}

async function recoverTabObservationOnce(tabId, recoveryBoundary = {}) {
  const context = await getCurrentTabFrameContext(tabId);
  if (!context) return null;
  const { tab, documentId, frameDocuments } = context;
  const allowed = observationMatcher(tab?.url || "");
  tabEligibility.set(tabId, allowed);
  if (!allowed) return null;
  const expectedFingerprint = documentUrlFingerprint(tab.url);
  if (!expectedFingerprint) return null;

  const existing = getLiveTabSession(tabId);
  if (
    existing &&
    existing.documentId === documentId &&
    existing.documentFingerprint === expectedFingerprint
  ) {
    tabFrameDocuments.set(tabId, frameDocuments);
    tabProvisionalFrameDocuments.delete(tabId);
    return existing;
  }

  const session = rotateTabObservation(tabId, tab.url, documentId, {
    documentFingerprint: expectedFingerprint,
    startedAt: recoveryBoundary.startedAt,
    startedSequence: recoveryBoundary.startedSequence
  });
  if (!session) return null;
  tabFrameDocuments.set(tabId, frameDocuments);
  tabProvisionalFrameDocuments.delete(tabId);
  return session;
}

async function getCurrentTabFrameContext(tabId) {
  let initialTab;
  let frames;
  try {
    [initialTab, frames] = await Promise.all([
      chrome.tabs.get(tabId),
      chrome.webNavigation.getAllFrames({ tabId })
    ]);
  } catch {
    return null;
  }

  const eligibleFrames = (Array.isArray(frames) ? frames : []).filter(
    (frame) =>
      Number.isInteger(frame?.frameId) &&
      (!frame.documentLifecycle || frame.documentLifecycle === "active") &&
      typeof frame.documentId === "string" &&
      frame.documentId.length > 0 &&
      frame.documentId.length <= 128
  );
  const topFrame = eligibleFrames.find(
    (frame) => frame.frameId === 0 && sameDocumentUrl(frame.url, initialTab?.url)
  );
  if (!topFrame) return null;
  const activeFrames = [
    topFrame,
    ...eligibleFrames
      .filter((frame) => frame.frameId !== 0)
      .slice(0, MAX_LIVE_FRAMES_INSPECTED - 1)
  ];

  let currentTab;
  let currentTopFrame;
  try {
    [currentTab, currentTopFrame] = await Promise.all([
      chrome.tabs.get(tabId),
      chrome.webNavigation.getFrame({ tabId, frameId: 0 })
    ]);
  } catch {
    return null;
  }
  const documentId =
    typeof currentTopFrame?.documentId === "string"
      ? currentTopFrame.documentId.slice(0, 128)
      : "";
  if (
    !documentId ||
    (currentTopFrame.documentLifecycle && currentTopFrame.documentLifecycle !== "active") ||
    topFrame.documentId !== documentId ||
    !sameDocumentUrl(initialTab?.url, currentTab?.url) ||
    !sameDocumentUrl(topFrame.url, currentTab?.url) ||
    !sameDocumentUrl(currentTopFrame.url, currentTab?.url)
  ) {
    return null;
  }

  const connectedFrameIds = new Set([0]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const frame of activeFrames) {
      if (connectedFrameIds.has(frame.frameId)) continue;
      if (connectedFrameIds.has(frame.parentFrameId)) {
        connectedFrameIds.add(frame.frameId);
        changed = true;
      }
    }
  }
  const frameDocuments = new Map(
    activeFrames
      .filter((frame) => frame.frameId !== 0 && connectedFrameIds.has(frame.frameId))
      .slice(0, MAX_TRACKED_FRAME_DOCUMENTS - 1)
      .map((frame) => [frame.frameId, frame.documentId.slice(0, 128)])
  );
  frameDocuments.set(0, documentId);
  return { tab: currentTab, documentId, frameDocuments };
}

function rememberDocumentId(tabId, frameId, documentId) {
  if (!Number.isInteger(frameId) || frameId < 0 || !documentId) return;
  const frameDocuments = tabFrameDocuments.get(tabId) || new Map();
  frameDocuments.set(frameId, documentId.slice(0, 128));
  while (frameDocuments.size > MAX_TRACKED_FRAME_DOCUMENTS) {
    const removable = Array.from(frameDocuments.keys()).find((id) => id !== 0);
    if (removable === undefined) break;
    frameDocuments.delete(removable);
  }
  tabFrameDocuments.set(tabId, frameDocuments);
}

function rememberProvisionalDocumentId(tabId, frameId, documentId) {
  if (!Number.isInteger(frameId) || frameId <= 0 || !documentId) return;
  const frameDocuments = tabProvisionalFrameDocuments.get(tabId) || new Map();
  const documentIds = frameDocuments.get(frameId) || new Set();
  documentIds.add(documentId.slice(0, 128));
  while (documentIds.size > 4) documentIds.delete(documentIds.values().next().value);
  frameDocuments.set(frameId, documentIds);
  while (frameDocuments.size > MAX_TRACKED_FRAME_DOCUMENTS) {
    frameDocuments.delete(frameDocuments.keys().next().value);
  }
  tabProvisionalFrameDocuments.set(tabId, frameDocuments);
}

function forgetProvisionalDocumentId(tabId, frameId, documentId = "") {
  const frameDocuments = tabProvisionalFrameDocuments.get(tabId);
  if (!frameDocuments) return;
  if (!documentId) {
    frameDocuments.delete(frameId);
  } else {
    const documentIds = frameDocuments.get(frameId);
    documentIds?.delete(documentId.slice(0, 128));
    if (documentIds?.size === 0) frameDocuments.delete(frameId);
  }
  if (frameDocuments.size === 0) tabProvisionalFrameDocuments.delete(tabId);
}

function provisionalDocumentIds(tabId) {
  return Array.from(tabProvisionalFrameDocuments.get(tabId)?.values() || []).flatMap(
    (documentIds) => Array.from(documentIds)
  );
}

function knownFrameDocumentIds(tabId) {
  return new Set([
    ...(tabFrameDocuments.get(tabId) || new Map()).values(),
    ...provisionalDocumentIds(tabId)
  ]);
}

// A first install opens the welcome page (how to use unveily and what it
// looks at); an update or a reload opens nothing.
chrome.runtime.onInstalled.addListener((details) => {
  if (details?.reason === "install") {
    const opening = chrome.tabs.create?.({ url: chrome.runtime.getURL("src/welcome.html") });
    opening?.catch?.(() => {});
  }
  void reconcilePolicyCheckSchedule();
});

chrome.runtime.onStartup.addListener(() => {
  void reconcilePolicyCheckSchedule();
});

chrome.runtime.onSuspend?.addListener(() => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (cookieFlushTimer) {
    clearTimeout(cookieFlushTimer);
    cookieFlushTimer = null;
    void flushSanitizedCookieChanges();
  }
  void persistObservationState();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLICY_CHECK_ALARM) {
    void runSavedPolicyChecks().catch(() => {});
    return;
  }
  if (alarm.name === OBSERVATION_TTL_ALARM) {
    observationTtlAlarmScheduledFor = null;
    observationTtlAlarmKnownCleared = true;
    void enforceObservationTtlFromAlarm().catch(() => {});
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (!notificationId.startsWith("policy-change:")) return;
  const token = notificationId.slice("policy-change:".length);
  void observationStateReady
    .then(() => {
      if (!localStorageTrustedContextsOnly) return null;
      return loadPolicySnapshots();
    })
    .then((snapshots) => {
      if (!snapshots) return;
      let snapshotKey = Object.keys(snapshots).find((key) => hashText(key) === token) || "";
      if (!snapshotKey) {
        try {
          const legacyKey = decodeURIComponent(token);
          if (snapshots[legacyKey]) snapshotKey = legacyKey;
        } catch {
          return;
        }
      }
      const candidateUrl = snapshots[snapshotKey]?.url;
      if (!candidateUrl) return;
      try {
        const url = validatePolicyFetchUrl(candidateUrl).href;
        const createdTab = chrome.tabs.create({ url });
        createdTab?.catch?.(() => {});
      } catch {
        // Ignore stale or unsafe notification targets.
      }
    })
    .catch(() => {});
});

function schedulePolicyChecks() {
  const creating = chrome.alarms.create(POLICY_CHECK_ALARM, {
    delayInMinutes: 1,
    periodInMinutes: POLICY_CHECK_INTERVAL_MINUTES
  });
  creating?.catch?.(() => {});
}

async function ensurePolicyChecksScheduled() {
  let existing = null;
  try {
    existing = await chrome.alarms.get(POLICY_CHECK_ALARM);
  } catch {
    // Recreate best-effort when existence cannot be confirmed.
  }
  if (existing?.periodInMinutes !== POLICY_CHECK_INTERVAL_MINUTES) schedulePolicyChecks();
}

async function clearPolicyCheckSchedule() {
  try {
    await chrome.alarms.clear(POLICY_CHECK_ALARM);
  } catch {
    // A failed clear cannot permit a network check while the storage gate is closed.
  }
}

async function reconcilePolicyCheckSchedule() {
  if (await ensureTrustedLocalStorage()) {
    await ensurePolicyChecksScheduled();
    return;
  }
  await clearPolicyCheckSchedule();
}

void reconcilePolicyCheckSchedule();

function earliestObservationTtlDeadline() {
  if (!observationSettings.enabled) return null;
  let earliest = Number.POSITIVE_INFINITY;
  for (const session of tabSessions.values()) {
    if (!Number.isFinite(session?.lastSeenAt)) continue;
    earliest = Math.min(earliest, session.lastSeenAt + OBSERVATION_TTL_MS);
  }
  for (const pending of pendingMainFrameNavigations.values()) {
    const lastSeenAt = pending.backup?.session?.lastSeenAt;
    if (!Number.isFinite(lastSeenAt)) continue;
    earliest = Math.min(earliest, lastSeenAt + OBSERVATION_TTL_MS);
  }
  return Number.isFinite(earliest) ? earliest : null;
}

function scheduleObservationTtlAlarm() {
  if (!chrome.alarms) return;
  const deadline = earliestObservationTtlDeadline();
  if (!Number.isFinite(deadline)) {
    observationTtlAlarmScheduledFor = null;
    if (!observationTtlAlarmKnownCleared) {
      observationTtlAlarmKnownCleared = true;
      const clearing = chrome.alarms.clear?.(OBSERVATION_TTL_ALARM);
      clearing?.catch?.(() => {
        observationTtlAlarmKnownCleared = false;
      });
    }
    return;
  }

  const now = Date.now();
  if (
    Number.isFinite(observationTtlAlarmScheduledFor) &&
    observationTtlAlarmScheduledFor > now &&
    observationTtlAlarmScheduledFor <= deadline
  ) {
    return;
  }
  const when = Math.max(now, deadline);
  observationTtlAlarmScheduledFor = when;
  observationTtlAlarmKnownCleared = false;
  const creating = chrome.alarms.create(OBSERVATION_TTL_ALARM, { when });
  creating?.catch?.(() => {
    if (observationTtlAlarmScheduledFor === when) {
      observationTtlAlarmScheduledFor = null;
      observationTtlAlarmKnownCleared = false;
    }
  });
}

function enforceObservationTtlFromAlarm() {
  if (observationTtlEnforcementInFlight) return observationTtlEnforcementInFlight;
  observationTtlEnforcementInFlight = (async () => {
    // A one-shot alarm can wake a fresh worker before hydration finishes.
    // Base pruning and the next reservation on the hydrated session maps.
    await observationStateReady.catch(() => {});
    if (!observationSettings.enabled) {
      scheduleObservationTtlAlarm();
      return;
    }
    pruneExpiredObservationState(Date.now(), true);
    await persistObservationState();
    scheduleObservationTtlAlarm();
  })().finally(() => {
    observationTtlEnforcementInFlight = null;
  });
  return observationTtlEnforcementInFlight;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  autoCookieBlocks.cancel(tabId);
  subresourceRequestLimiter.delete(tabId);
  tabRateLimitMainRequestIds.delete(tabId);
  companionOverlayRuntime.forget(tabId);
  toolbarIcons.forget(tabId);
  void observationStateReady.then(() => {
    dropTabObservation(tabId);
    tabGenerations.delete(tabId);
    tabEligibility.delete(tabId);
    tabRecoveryPromises.delete(tabId);
  }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url) return;
  markInitializationNavigation(tabId, 0);
  const sequence = nextObservationSequence();
  const rawUrl = changeInfo.url || tab?.url || "";
  const normalizedUpdateUrl = sanitizeNetworkUrl(rawUrl);
  void observationStateReady.then(() => {
    const current = getLiveTabSession(tabId);
    const previousPending = pendingMainFrameNavigations.get(tabId);
    if (
      (current && sequence < current.startedSequence) ||
      (previousPending && sequence < previousPending.sequence)
    ) {
      return;
    }
    const allowed = Boolean(normalizedUpdateUrl && observationMatcher(rawUrl));
    tabEligibility.set(tabId, allowed);
    if (!normalizedUpdateUrl) {
      // URL update notifications can expose an error/interstitial URL before
      // the attempted navigation fails. They are not a commit boundary, so an
      // existing A backup must remain available to onErrorOccurred.
      return;
    }

    const documentFingerprint = documentUrlFingerprint(rawUrl);
    if (
      allowed &&
      current?.navigationKey === normalizedUpdateUrl.url &&
      current.documentFingerprint === documentFingerprint
    ) {
      return;
    }
    const backup = currentPendingMainBackup(tabId);
    rememberPendingMainNavigation(tabId, rawUrl, {
      backup,
      documentId: previousPending?.documentId,
      timeStamp: previousPending?.timeStamp,
      sequence
    });
  }).catch(() => {});
});

function handleCommittedNavigation(details, authoritativeDocumentCommit = false) {
  if (!Number.isInteger(details?.tabId) || details.tabId < 0) return;
  if (details.documentLifecycle && details.documentLifecycle !== "active") return;
  markInitializationNavigation(details.tabId, details.frameId);
  const sequence = nextObservationSequence();
  void observationStateReady.then(() => {
    const documentId = typeof details.documentId === "string" ? details.documentId.slice(0, 128) : "";
    if (details.frameId !== 0) {
      const tabPending = pendingFrameNavigations.get(details.tabId);
      const pendingFrame = tabPending?.get(details.frameId);
      const frameDocuments = tabFrameDocuments.get(details.tabId);
      const parentFrameId = Number.isInteger(details.parentFrameId)
        ? details.parentFrameId
        : -1;
      const parentDocumentId =
        typeof details.parentDocumentId === "string" ? details.parentDocumentId.slice(0, 128) : "";
      if (
        !documentId ||
        !parentDocumentId ||
        frameDocuments?.get(parentFrameId) !== parentDocumentId ||
        (!authoritativeDocumentCommit && frameDocuments?.get(details.frameId) !== documentId)
      ) {
        return;
      }
      // An active commit with a currently connected parent is authoritative,
      // even if a redirect's final webRequest was unavailable or rate-limited.
      rememberDocumentId(details.tabId, details.frameId, documentId);
      // A commit terminates the whole provisional chain for this frame. This
      // also covers redirects whose final URL differs from onBeforeNavigate.
      forgetProvisionalDocumentId(details.tabId, details.frameId);
      if (pendingFrame) forgetPendingFrameNavigation(details.tabId, details.frameId);
      return;
    }

    if (!observationMatcher(details.url || "")) {
      // The provisional navigation is now final. Its backup belongs to the
      // page that was replaced and must never be reused by a later attempt.
      pendingMainFrameNavigations.delete(details.tabId);
      pendingFrameNavigations.delete(details.tabId);
      tabEligibility.set(details.tabId, false);
      dropTabObservation(details.tabId);
      return;
    }
    tabEligibility.set(details.tabId, true);
    const normalized = sanitizeNetworkUrl(details.url);
    const documentFingerprint = documentUrlFingerprint(details.url);
    if (!normalized || !documentFingerprint) {
      pendingMainFrameNavigations.delete(details.tabId);
      pendingFrameNavigations.delete(details.tabId);
      dropTabObservation(details.tabId);
      return;
    }
    const current = getLiveTabSession(details.tabId);
    if (current && sequence < current.startedSequence) return;
    const pending = pendingMainFrameNavigations.get(details.tabId);
    const belongsToPending =
      pending &&
      navigationTargetMatchesPending(details, pending) &&
      pending.sequence <= sequence;
    if (pending && !belongsToPending) return;
    if (
      current &&
      current.navigationKey === normalized.url &&
      current.documentFingerprint === documentFingerprint &&
      (belongsToPending || !current.documentId || current.documentId === documentId)
    ) {
      const documentChanged = Boolean(
        current.documentId && documentId && current.documentId !== documentId
      );
      if (documentId) current.documentId = documentId;
      if (documentChanged) {
        tabFrameDocuments.set(details.tabId, new Map([[0, documentId]]));
        tabProvisionalFrameDocuments.delete(details.tabId);
      } else if (documentId) {
        rememberDocumentId(details.tabId, 0, documentId);
      }
      pendingMainFrameNavigations.delete(details.tabId);
      if (touchSession(details.tabId)) {
        scheduleObservationStatePersist(details.tabId);
        return;
      }
    }

    pendingMainFrameNavigations.delete(details.tabId);
    rotateTabObservation(details.tabId, details.url, documentId, {
      documentFingerprint,
      startedAt: Date.now(),
      startedSequence: sequence
    });
  }).catch(() => {});
}

chrome.webNavigation.onCommitted.addListener((details) => {
  // A new document: Chrome has reset the tab's icon, title and badge, and
  // the previous page's automatic block is no longer due.
  if (
    details?.frameId === 0 &&
    (!details.documentLifecycle || details.documentLifecycle === "active")
  ) {
    autoCookieBlocks.cancel(details.tabId);
    toolbarIcons.navigated(details.tabId, details.url);
  }
  handleCommittedNavigation(details, true);
});
chrome.webNavigation.onHistoryStateUpdated.addListener((details) =>
  handleCommittedNavigation(details, false)
);
chrome.webNavigation.onReferenceFragmentUpdated?.addListener((details) =>
  handleCommittedNavigation(details, false)
);
chrome.webNavigation.onBeforeNavigate?.addListener((details) => {
  if (!Number.isInteger(details?.tabId) || !Number.isInteger(details?.frameId) || details.frameId < 0) {
    return;
  }
  markInitializationNavigation(details.tabId, details.frameId);
  const sequence = nextObservationSequence();
  void observationStateReady.then(() => {
    if (observationRuntimeState !== "active") return;
    if (details.frameId === 0) {
      const current = getLiveTabSession(details.tabId);
      if (current && sequence < current.startedSequence) return;
      rememberPendingMainNavigation(details.tabId, details.url, {
        documentId: details.documentId,
        timeStamp: details.timeStamp,
        sequence
      });
      return;
    }
    rememberPendingFrameNavigation(details, sequence);
  }).catch(() => {});
});
chrome.webNavigation.onErrorOccurred?.addListener((details) => {
  if (!Number.isInteger(details?.tabId) || !Number.isInteger(details?.frameId)) return;
  markInitializationNavigation(details.tabId, details.frameId);
  void observationStateReady.then(() => {
    if (details.frameId === 0) {
      const pending = pendingMainFrameNavigations.get(details.tabId);
      if (!pending) {
        void restoreTabObservationAfterNavigationError(details.tabId).catch(() => {});
        return;
      }
      if (!navigationMatchesPending(details, pending)) return;
      pendingMainFrameNavigations.delete(details.tabId);
      if (restoreTabObservationBackup(details.tabId, pending.backup)) return;
      void restoreTabObservationAfterNavigationError(details.tabId).catch(() => {});
      return;
    }
    if (details.frameId < 0) return;
    takeMatchingPendingFrameNavigation(details);
    forgetProvisionalDocumentId(details.tabId, details.frameId, details.documentId || "");
  }).catch(() => {});
});

async function restoreTabObservationAfterNavigationError(tabId) {
  let firstFrame;
  let currentFrame;
  try {
    firstFrame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
    currentFrame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
  } catch {
    if (pendingMainFrameNavigations.has(tabId)) return;
    dropTabObservation(tabId);
    return;
  }
  if (pendingMainFrameNavigations.has(tabId)) return;
  const documentId =
    typeof currentFrame?.documentId === "string" ? currentFrame.documentId.slice(0, 128) : "";
  const stableFrame =
    documentId &&
    firstFrame?.documentId === documentId &&
    sameDocumentUrl(firstFrame?.url, currentFrame?.url) &&
    (!currentFrame.documentLifecycle || currentFrame.documentLifecycle === "active");
  const allowed = stableFrame && observationMatcher(currentFrame.url || "");
  tabEligibility.set(tabId, Boolean(allowed));
  if (!allowed) {
    dropTabObservation(tabId);
    return;
  }
  const documentFingerprint = documentUrlFingerprint(currentFrame.url);
  const current = getLiveTabSession(tabId);
  if (
    current?.documentId === documentId &&
    current.documentFingerprint === documentFingerprint &&
    current.navigationKey === sanitizeNetworkUrl(currentFrame.url)?.url
  ) {
    rememberDocumentId(tabId, 0, documentId);
    if (touchSession(tabId)) {
      scheduleObservationStatePersist(tabId);
      return;
    }
  }
  rotateTabObservation(tabId, currentFrame.url, documentId, { documentFingerprint });
}

chrome.cookies.onChanged.addListener((changeInfo) => {
  if (observationRuntimeState === "paused") return;
  const observedAt = Date.now();
  const cookie = sanitizeCookieRecord(changeInfo.cookie, {
    cause: changeInfo.cause,
    timingConfidence: "unknown"
  });
  if (!cookie?.domain) return;
  const sanitizedChangeInfo = {
    cookie,
    removed: Boolean(changeInfo.removed),
    cause: typeof changeInfo.cause === "string" ? changeInfo.cause.slice(0, 40) : "",
    observedAt,
    firstEventAt: observedAt,
    lastEventAt: observedAt,
    firstSetObservedAt: changeInfo.removed ? undefined : observedAt,
    lastSetObservedAt: changeInfo.removed ? undefined : observedAt,
    deletedAt: changeInfo.removed ? observedAt : undefined
  };
  enqueueSanitizedCookieChange(sanitizedChangeInfo);
});

function enqueueSanitizedCookieChange(changeInfo) {
  if (pendingCookieChanges.push(changeInfo)) scheduleCookieChangeFlush();
}

function queuedCookieDomain(changeInfo) {
  return String(changeInfo?.cookie?.domain || "").toLowerCase().replace(/^\./, "");
}

function mergeQueuedCookieChanges(previous, incoming) {
  const earliest = (...values) => {
    const candidates = values.filter(Number.isFinite);
    return candidates.length > 0 ? Math.min(...candidates) : undefined;
  };
  const latest = (...values) => {
    const candidates = values.filter(Number.isFinite);
    return candidates.length > 0 ? Math.max(...candidates) : undefined;
  };
  const previousFirstSet = Number.isFinite(previous?.firstSetObservedAt)
    ? previous.firstSetObservedAt
    : !previous?.removed
      ? previous?.firstObservedAt ?? previous?.observedAt
      : undefined;
  const incomingFirstSet = Number.isFinite(incoming?.firstSetObservedAt)
    ? incoming.firstSetObservedAt
    : !incoming?.removed
      ? incoming?.firstObservedAt ?? incoming?.observedAt
      : undefined;
  const previousLastSet = Number.isFinite(previous?.lastSetObservedAt)
    ? previous.lastSetObservedAt
    : !previous?.removed
      ? previous?.lastObservedAt ?? previous?.observedAt
      : undefined;
  const incomingLastSet = Number.isFinite(incoming?.lastSetObservedAt)
    ? incoming.lastSetObservedAt
    : !incoming?.removed
      ? incoming?.lastObservedAt ?? incoming?.observedAt
      : undefined;
  const firstEventAt = earliest(
    previous?.firstEventAt,
    previous?.observedAt,
    incoming?.firstEventAt,
    incoming?.observedAt
  );
  const lastEventAt = latest(
    previous?.lastEventAt,
    previous?.observedAt,
    incoming?.lastEventAt,
    incoming?.observedAt
  );
  return {
    ...incoming,
    observedAt: lastEventAt,
    firstEventAt,
    lastEventAt,
    firstSetObservedAt: earliest(previousFirstSet, incomingFirstSet),
    lastSetObservedAt: latest(previousLastSet, incomingLastSet),
    deletedAt: latest(previous?.deletedAt, incoming?.deletedAt)
  };
}

function scheduleCookieChangeFlush() {
  if (cookieFlushTimer || cookieFlushInFlight || pendingCookieChanges.size === 0) return;
  cookieFlushTimer = setTimeout(() => {
    cookieFlushTimer = null;
    void flushSanitizedCookieChanges();
  }, COOKIE_CHANGE_BATCH_DELAY_MS);
}

async function flushSanitizedCookieChanges() {
  if (cookieFlushInFlight) return cookieFlushInFlight;
  const changes = pendingCookieChanges.drain(MAX_PENDING_COOKIE_CHANGES);
  if (changes.length === 0) return;
  const operation = processSanitizedCookieChanges(changes).finally(() => {
    if (cookieFlushInFlight === operation) cookieFlushInFlight = null;
    scheduleCookieChangeFlush();
  });
  cookieFlushInFlight = operation;
  return operation;
}

async function processSanitizedCookieChanges(changes) {
  await observationStateReady;
  if (observationRuntimeState !== "active" || !observationSettings.enabled) return;
  let tabs;
  try {
    tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  } catch {
    return;
  }
  if (!Array.isArray(tabs)) return;
  const eligibleTabs = tabs
    .map((tab) => ({ id: tab.id, url: sanitizeNetworkUrl(tab.url) ? tab.url : "" }))
    .filter((tab) => tab.url);
  const eligibleTabsById = new Map(eligibleTabs.map((tab) => [tab.id, tab]));
  const allowedTabIds = new Set(
    eligibleTabs.filter((tab) => observationMatcher(tab.url)).map((tab) => tab.id)
  );
  eligibleTabs.forEach((tab) => tabEligibility.set(tab.id, allowedTabIds.has(tab.id)));
  const contextPromises = new Map();

  for (const changeInfo of changes) {
    // Determine ambiguity against every candidate first. Excluding a tab must not make
    // an otherwise ambiguous domain cookie appear uniquely attributable to another tab.
    const attributedTabIds = getCookieAttributionTabIds(changeInfo, eligibleTabs);
    const safelyPartitionAttributed = Boolean(
      changeInfo.cookie?.partitionKey?.topLevelSite && attributedTabIds.length === 1
    );
    for (const tabId of attributedTabIds) {
      if (!allowedTabIds.has(tabId)) continue;
      const tab = eligibleTabsById.get(tabId);
      if (!tab) continue;
      const session = await ensureCookieObservation(tab, changeInfo, contextPromises);
      if (!session) continue;
      rememberCookieChange(tab.id, changeInfo, {
        observedAt: changeInfo.lastEventAt,
        causalFirstSetObservedAt: safelyPartitionAttributed
          ? changeInfo.firstSetObservedAt
          : undefined,
        causalLastSetObservedAt: safelyPartitionAttributed
          ? changeInfo.lastSetObservedAt
          : undefined,
        causalDeletedAt: safelyPartitionAttributed
          ? changeInfo.deletedAt
          : undefined
      });
    }
  }
}

async function ensureCookieObservation(tab, changeInfo, contextPromises) {
  const expectedUrl = sanitizeNetworkUrl(tab.url);
  const expectedFingerprint = documentUrlFingerprint(tab.url);
  if (!expectedUrl || !expectedFingerprint || !observationMatcher(tab.url)) return null;

  const existing = getLiveTabSession(tab.id);
  if (existing) {
    return existing.navigationKey === expectedUrl.url &&
      existing.documentFingerprint === expectedFingerprint
      ? existing
      : null;
  }

  const expectedGeneration = existing?.generation || tabGenerations.get(tab.id) || 0;
  const contextCacheKey = [
    tab.id,
    expectedGeneration,
    expectedFingerprint,
    expectedUrl.url
  ].join("\u0000");
  if (!contextPromises.has(contextCacheKey)) {
    contextPromises.set(contextCacheKey, getCurrentTabFrameContext(tab.id));
  }
  const context = await contextPromises.get(contextCacheKey);
  const currentUrl = sanitizeNetworkUrl(context?.tab?.url);
  const currentFingerprint = documentUrlFingerprint(context?.tab?.url);
  if (
    !context?.documentId ||
    !currentUrl ||
    currentUrl.url !== expectedUrl.url ||
    currentFingerprint !== expectedFingerprint ||
    !observationMatcher(context.tab.url)
  ) {
    return null;
  }

  const afterLookup = tabSessions.get(tab.id);
  if ((afterLookup?.generation || tabGenerations.get(tab.id) || 0) !== expectedGeneration) {
    return null;
  }
  if (afterLookup && !sessionExpired(afterLookup)) {
    return afterLookup.navigationKey === currentUrl.url &&
      afterLookup.documentFingerprint === currentFingerprint &&
      afterLookup.documentId === context.documentId
      ? afterLookup
      : null;
  }

  return rotateTabObservation(tab.id, context.tab.url, context.documentId, {
    documentFingerprint: currentFingerprint,
    startedAt: Number.isFinite(changeInfo.firstEventAt)
      ? changeInfo.firstEventAt
      : Date.now()
  });
}

function rememberCookieChange(tabId, changeInfo, options = {}) {
  const session = getLiveTabSession(tabId);
  if (!session) return;
  if (
    Number.isFinite(options.observedAt) &&
    Number.isFinite(session.startedAt) &&
    options.observedAt < session.startedAt
  ) {
    return;
  }
  if (!touchSession(tabId)) return;
  const causalFirstSetObservedAt =
    Number.isFinite(options.causalFirstSetObservedAt) &&
    (!Number.isFinite(session.startedAt) || options.causalFirstSetObservedAt >= session.startedAt)
      ? options.causalFirstSetObservedAt
      : Number.isFinite(options.causalLastSetObservedAt) &&
          (!Number.isFinite(session.startedAt) || options.causalLastSetObservedAt >= session.startedAt)
        ? options.causalLastSetObservedAt
        : undefined;
  const causalLastSetObservedAt =
    Number.isFinite(options.causalLastSetObservedAt) &&
    (!Number.isFinite(session.startedAt) || options.causalLastSetObservedAt >= session.startedAt)
      ? options.causalLastSetObservedAt
      : causalFirstSetObservedAt;
  const causalDeletedAt =
    Number.isFinite(options.causalDeletedAt) &&
    (!Number.isFinite(session.startedAt) || options.causalDeletedAt >= session.startedAt)
      ? options.causalDeletedAt
      : undefined;
  tabCookies.set(
    tabId,
    reconcileCookieRecords(tabCookies.get(tabId), changeInfo, {
      maxRecords: MAX_COOKIES_PER_TAB,
      firstSetObservedAt: causalFirstSetObservedAt,
      lastSetObservedAt: causalLastSetObservedAt,
      deletedAt: causalDeletedAt,
      // A cookies.onChanged event in this session: the site set or changed it
      // now. rotateTabObservation clears tabCookies, so the flag never
      // outlives the session.
      changedThisSession: true
    })
  );
  scheduleObservationStatePersist(tabId);
}

function requestBelongsToSession(event, session) {
  if (!isRequestEventInSession(event, session)) return false;
  if (event.type === "main_frame" || !event.documentId) return true;
  const documentIds = knownFrameDocumentIds(event.tabId);
  if (documentIds.has(event.documentId)) return true;
  if (event.frameId === 0 && !session.documentId) {
    session.documentId = event.documentId;
    rememberDocumentId(event.tabId, 0, event.documentId);
    return true;
  }
  return false;
}

function createTabSession(tabId, url, documentId, previousGeneration = 0, options = {}) {
  const normalized = sanitizeNetworkUrl(url);
  if (!normalized || !Number.isInteger(tabId) || tabId < 0) return null;
  const now = Date.now();
  const startedAt = Number.isFinite(options.startedAt) ? options.startedAt : now;
  return {
    generation: Math.max(0, Number(previousGeneration) || 0) + 1,
    documentId: typeof documentId === "string" ? documentId.slice(0, 128) : "",
    documentFingerprint:
      typeof options.documentFingerprint === "string" && options.documentFingerprint.length <= 64
        ? options.documentFingerprint
        : documentUrlFingerprint(url),
    origin: normalized.origin,
    navigationKey: normalized.url,
    startedAt,
    startedSequence: Number.isFinite(options.startedSequence)
      ? options.startedSequence
      : nextObservationSequence(),
    lastSeenAt: now
  };
}

function rotateTabObservation(tabId, url, documentId, options = {}) {
  if (!Number.isInteger(tabId) || tabId < 0 || !observationMatcher(url)) {
    dropTabObservation(tabId);
    return null;
  }
  const previousGeneration = Math.max(
    tabSessions.get(tabId)?.generation || 0,
    tabGenerations.get(tabId) || 0
  );
  const session = createTabSession(tabId, url, documentId, previousGeneration, options);
  if (!session) return null;

  tabRequests.set(tabId, []);
  tabCookies.set(tabId, []);
  tabSnapshots.set(tabId, []);
  tabTransientCompanionStates.delete(tabId);
  tabRiskIndicators.delete(tabId);
  clearActionBadge(tabId);
  tabObservationStartedAt.set(tabId, session.startedAt);
  tabSessions.set(tabId, session);
  tabFrameDocuments.set(tabId, new Map(session.documentId ? [[0, session.documentId]] : []));
  tabProvisionalFrameDocuments.delete(tabId);
  pendingMainFrameNavigations.delete(tabId);
  pendingFrameNavigations.delete(tabId);
  tabGenerations.set(tabId, session.generation);
  publishRiskIndicator(tabId, {
    level: "unknown",
    source: "navigation",
    url
  });
  enforceObservedTabLimit();
  scheduleObservationStatePersist(tabId);
  return session;
}

function sessionExpired(session, now = Date.now()) {
  return !Number.isFinite(session?.lastSeenAt) || now - session.lastSeenAt >= OBSERVATION_TTL_MS;
}

function pruneExpiredTabObservationState(tabId, now = Date.now(), markPersistenceChanges = false) {
  let changed = false;
  let pending = pendingMainFrameNavigations.get(tabId);
  if (pending?.backup?.session && sessionExpired(pending.backup.session, now)) {
    pending.backup = null;
    pendingMainFrameNavigations.set(tabId, pending);
    changed = true;
  }

  const session = tabSessions.get(tabId);
  if (session && sessionExpired(session, now)) {
    pending = pendingMainFrameNavigations.get(tabId);
    deleteTabState(tabId);
    if (pending) pendingMainFrameNavigations.set(tabId, pending);
    changed = true;
  }

  if (changed && markPersistenceChanges) markObservationStateChanged(tabId);
  return changed;
}

function discardExpiredTabObservationState(tabId, now = Date.now()) {
  if (!pruneExpiredTabObservationState(tabId, now, true)) return false;
  scheduleObservationStatePersist(tabId, false);
  return true;
}

function getLiveTabSession(tabId, now = Date.now()) {
  discardExpiredTabObservationState(tabId, now);
  return tabSessions.get(tabId) || null;
}

function ensureObservation(tabId, url = "", documentId = "", options = {}) {
  if (!Number.isInteger(tabId) || tabId < 0) return null;
  const current = getLiveTabSession(tabId);
  const normalized = sanitizeNetworkUrl(url);
  const documentFingerprint = options.documentFingerprint || documentUrlFingerprint(url);
  if (!current) {
    return normalized
      ? rotateTabObservation(tabId, url, documentId, { ...options, documentFingerprint })
      : null;
  }
  if (
    normalized &&
    (current.navigationKey !== normalized.url ||
      (documentFingerprint && current.documentFingerprint !== documentFingerprint) ||
      (documentId && current.documentId && current.documentId !== documentId))
  ) {
    return rotateTabObservation(tabId, url, documentId, { ...options, documentFingerprint });
  }
  if (documentId && !current.documentId) {
    current.documentId = documentId.slice(0, 128);
    rememberDocumentId(tabId, 0, current.documentId);
  }
  if (!tabObservationStartedAt.has(tabId)) tabObservationStartedAt.set(tabId, current.startedAt || Date.now());
  return current;
}

function touchSession(tabId) {
  const now = Date.now();
  const session = getLiveTabSession(tabId, now);
  if (!session) return false;
  session.lastSeenAt = now;
  tabSessions.set(tabId, session);
  enforceObservedTabLimit();
  return true;
}

function deleteTabState(tabId) {
  tabRequests.delete(tabId);
  tabCookies.delete(tabId);
  tabObservationStartedAt.delete(tabId);
  tabSnapshots.delete(tabId);
  tabTransientCompanionStates.delete(tabId);
  tabRiskIndicators.delete(tabId);
  tabSessions.delete(tabId);
  tabFrameDocuments.delete(tabId);
  tabProvisionalFrameDocuments.delete(tabId);
  pendingMainFrameNavigations.delete(tabId);
  pendingFrameNavigations.delete(tabId);
  clearActionBadge(tabId);
}

function deleteLiveTabStatePreservingPendingMain(tabId) {
  const pending = pendingMainFrameNavigations.get(tabId);
  if (!pending) {
    dropTabObservation(tabId);
    return;
  }
  deleteTabState(tabId);
  pendingMainFrameNavigations.set(tabId, pending);
  scheduleObservationStatePersist(tabId);
}

function dropTabObservation(tabId) {
  deleteTabState(tabId);
  scheduleObservationStatePersist(tabId);
}

function enforceObservedTabLimit() {
  if (tabSessions.size <= MAX_OBSERVED_TABS) return;
  const oldest = Array.from(tabSessions.entries())
    .sort(([, left], [, right]) => (left.lastSeenAt || 0) - (right.lastSeenAt || 0))
    .slice(0, tabSessions.size - MAX_OBSERVED_TABS);
  oldest.forEach(([tabId]) => {
    deleteTabState(tabId);
    scheduleObservationStatePersist(tabId);
  });
}

function sanitizeStoredRequest(record, tabId) {
  if (!record || typeof record !== "object") return null;
  const sanitized = sanitizeRequestDetails({
    tabId,
    url: record.url,
    method: record.method,
    type: record.type,
    timeStamp: record.timeStamp
  });
  if (!sanitized) return null;
  sanitized.queryKeys = sanitizeFieldKeys(record.queryKeys);
  sanitized.bodyKeys = [];
  return sanitized;
}

function sanitizeStoredSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  const createdAt = Number(snapshot.createdAt);
  if (!Number.isFinite(createdAt)) return null;
  return {
    id: typeof snapshot.id === "string" ? snapshot.id.slice(0, 120) : `${createdAt}`,
    // Saved before label keys: their text was always the popup's "user" label.
    labelKey: OBSERVATION_SNAPSHOT_LABEL_KEYS.has(snapshot.labelKey) ? snapshot.labelKey : "snapshotLabelUser",
    createdAt,
    requestCount: Math.max(0, Math.min(MAX_REQUESTS_PER_TAB, Number(snapshot.requestCount) || 0)),
    cookieCount: Math.max(0, Math.min(MAX_COOKIES_PER_TAB, Number(snapshot.cookieCount) || 0))
  };
}

function pruneExpiredObservationState(now = Date.now(), markPersistenceChanges = false) {
  const tabIds = new Set([
    ...pendingMainFrameNavigations.keys(),
    ...tabSessions.keys()
  ]);
  for (const tabId of tabIds) {
    pruneExpiredTabObservationState(tabId, now, markPersistenceChanges);
  }
}

function persistedSessionState(session) {
  return {
    generation: Math.max(1, Number(session.generation) || 1),
    documentId: typeof session.documentId === "string" ? session.documentId.slice(0, 128) : "",
    origin: session.origin,
    navigationKey: session.navigationKey,
    startedAt: Number(session.startedAt) || Date.now(),
    lastSeenAt: Number(session.lastSeenAt) || Date.now()
  };
}

function persistedTabState(tabId, session) {
  return {
    session: persistedSessionState(session),
    requests: (tabRequests.get(tabId) || []).slice(-MAX_REQUESTS_PER_TAB),
    cookies: (tabCookies.get(tabId) || []).slice(-MAX_COOKIES_PER_TAB).map((cookie) => {
      const { pathFingerprint: _transientPathFingerprint, ...persistedCookie } = cookie;
      return persistedCookie;
    }),
    snapshots: (tabSnapshots.get(tabId) || []).slice(-MAX_SNAPSHOTS_PER_TAB),
    frameDocuments: Array.from(tabFrameDocuments.get(tabId) || []).slice(
      0,
      MAX_TRACKED_FRAME_DOCUMENTS
    ),
    riskIndicator: tabRiskIndicators.get(tabId) || null
  };
}

function persistedBackupTabState(backup) {
  return {
    session: persistedSessionState(backup.session),
    requests: (Array.isArray(backup.requests) ? backup.requests : []).slice(
      -MAX_REQUESTS_PER_TAB
    ),
    cookies: (Array.isArray(backup.cookies) ? backup.cookies : [])
      .slice(-MAX_COOKIES_PER_TAB)
      .map((cookie) => {
        const { pathFingerprint: _transientPathFingerprint, ...persistedCookie } = cookie;
        return persistedCookie;
      }),
    snapshots: (Array.isArray(backup.snapshots) ? backup.snapshots : []).slice(
      -MAX_SNAPSHOTS_PER_TAB
    ),
    frameDocuments: Array.from(backup.frameDocuments || []).slice(
      0,
      MAX_TRACKED_FRAME_DOCUMENTS
    ),
    riskIndicator: backup.riskIndicator || null
  };
}

function persistedObservationSession(tabId) {
  const pending = pendingMainFrameNavigations.get(tabId);
  if (pending) {
    const backup = pending.backup;
    if (
      !backup?.session ||
      sessionExpired(backup.session) ||
      !observationMatcher(backup.session.origin)
    ) {
      return null;
    }
    return backup.session;
  }
  const session = tabSessions.get(tabId);
  if (!session || !observationMatcher(session.origin)) return null;
  return session;
}

function persistedObservationSource(tabId) {
  const session = persistedObservationSession(tabId);
  if (!session) return null;
  const pending = pendingMainFrameNavigations.get(tabId);
  return {
    session,
    fullState: pending
      ? persistedBackupTabState(pending.backup)
      : persistedTabState(tabId, session)
  };
}

function hasPersistedObservationSource(tabId) {
  return Boolean(persistedObservationSession(tabId));
}

function persistedObservationCandidates() {
  const tabIds = new Set([
    ...tabSessions.keys(),
    ...pendingMainFrameNavigations.keys()
  ]);
  return Array.from(tabIds)
    .map((tabId) => {
      const session = persistedObservationSession(tabId);
      return session ? { tabId, session } : null;
    })
    .filter(Boolean)
    .sort((left, right) =>
      (right.session.lastSeenAt || 0) - (left.session.lastSeenAt || 0)
    )
    .slice(0, MAX_PERSISTED_TABS);
}

function jsonByteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function persistedTabEntryByteLength(tabKey, tabState) {
  return jsonByteLength({ [tabKey]: tabState }) - 2;
}

function metadataOnlyPersistedTab(fullState) {
  const topFrame = (Array.isArray(fullState.frameDocuments) ? fullState.frameDocuments : []).find(
    ([frameId]) => frameId === 0
  );
  return {
    session: fullState.session,
    requests: [],
    cookies: [],
    snapshots: [],
    frameDocuments: topFrame ? [topFrame] : [],
    riskIndicator: null
  };
}

export function buildPersistedObservationState() {
  pruneExpiredObservationState();
  const state = {
    version: OBSERVATION_SESSION_VERSION,
    savedAt: Date.now(),
    tabs: {}
  };
  const candidates = Array.from(tabSessions.entries())
    .filter(([, session]) => observationMatcher(session.origin))
    .sort(([, left], [, right]) => (right.lastSeenAt || 0) - (left.lastSeenAt || 0))
    .slice(0, MAX_PERSISTED_TABS)
    .map(([tabId, session]) => {
      const tabKey = String(tabId);
      const fullState = persistedTabState(tabId, session);
      return { tabKey, fullState, metadataState: metadataOnlyPersistedTab(fullState) };
    });

  // Reserve a small document-identity record for every observed tab first.
  for (const { tabKey, metadataState } of candidates) {
    state.tabs[tabKey] = metadataState;
  }
  let stateBytes = jsonByteLength(state);

  // Spend the remaining budget on the most recent tabs without repeatedly serializing the whole state.
  for (const { tabKey, fullState, metadataState } of candidates) {
    const compactState = {
      ...fullState,
      requests: fullState.requests.slice(-50),
      cookies: fullState.cookies.slice(-30)
    };
    const currentEntryBytes = persistedTabEntryByteLength(tabKey, metadataState);
    for (const candidateState of [fullState, compactState]) {
      const candidateEntryBytes = persistedTabEntryByteLength(tabKey, candidateState);
      const candidateTotal = stateBytes - currentEntryBytes + candidateEntryBytes;
      if (candidateTotal <= MAX_PERSISTED_STATE_BYTES) {
        state.tabs[tabKey] = candidateState;
        stateBytes = candidateTotal;
        break;
      }
    }
  }

  return state;
}

function observationSessionShardKey(tabId) {
  return `${OBSERVATION_SESSION_SHARD_PREFIX}${tabId}`;
}

function isOwnedObservationShardKey(key) {
  return /^observationSessionTabV\d+:\d+$/.test(String(key || ""));
}

function boundedPersistedTabState(tabId, fullState) {
  const variants = [
    fullState,
    { ...fullState, requests: fullState.requests.slice(-100), cookies: fullState.cookies.slice(-60) },
    { ...fullState, requests: fullState.requests.slice(-50), cookies: fullState.cookies.slice(-30) },
    { ...fullState, requests: fullState.requests.slice(-20), cookies: fullState.cookies.slice(-15) },
    { ...fullState, requests: fullState.requests.slice(-5), cookies: fullState.cookies.slice(-5) },
    metadataOnlyPersistedTab(fullState)
  ];
  const key = observationSessionShardKey(tabId);
  return (
    variants.find((candidate) => jsonByteLength({ [key]: candidate }) <= MAX_PERSISTED_TAB_SHARD_BYTES) ||
    metadataOnlyPersistedTab(fullState)
  );
}

function buildObservationSessionIndex() {
  const tabs = {};
  for (const { tabId, session } of persistedObservationCandidates()) {
    tabs[String(tabId)] = {
      key: observationSessionShardKey(tabId),
      session: persistedSessionState(session)
    };
  }
  return {
    version: OBSERVATION_SESSION_VERSION,
    layout: OBSERVATION_SESSION_LAYOUT,
    savedAt: Date.now(),
    tabs
  };
}

function markObservationStateChanged(tabId) {
  stateRevision += 1;
  if (Number.isInteger(tabId) && tabId >= 0) {
    if (hasPersistedObservationSource(tabId)) {
      dirtyPersistedTabRevisions.set(tabId, stateRevision);
      deletedPersistedTabRevisions.delete(tabId);
    } else {
      deletedPersistedTabRevisions.set(tabId, stateRevision);
      dirtyPersistedTabRevisions.delete(tabId);
    }
  } else {
    persistenceLayoutDirtyRevision = stateRevision;
  }
}

function hasPendingObservationPersistence() {
  return (
    dirtyPersistedTabRevisions.size > 0 ||
    deletedPersistedTabRevisions.size > 0 ||
    persistenceLayoutDirtyRevision > persistedRevision
  );
}

function scheduleObservationStatePersist(tabId, markChanged = true) {
  if (markChanged) markObservationStateChanged(tabId);
  scheduleObservationTtlAlarm();
  if (persistTimer || !chrome.storage?.session) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistObservationState();
  }, SESSION_PERSIST_DELAY_MS);
}

function persistObservationState() {
  if (persistInFlight) return persistInFlight;
  const operation = persistObservationStateOnce().finally(() => {
    if (persistInFlight === operation) persistInFlight = null;
    scheduleObservationTtlAlarm();
  });
  persistInFlight = operation;
  return operation;
}

async function persistObservationStateOnce() {
  if (!chrome.storage?.session || !hasPendingObservationPersistence()) return;
  pruneExpiredObservationState(Date.now(), true);
  const revision = stateRevision;
  const dirtyEntries = Array.from(dirtyPersistedTabRevisions.entries()).filter(
    ([, changedAt]) => changedAt <= revision
  );
  const deletedEntries = Array.from(deletedPersistedTabRevisions.entries()).filter(
    ([, changedAt]) => changedAt <= revision
  );
  const index = buildObservationSessionIndex();
  const values = {};
  for (const [tabId] of dirtyEntries) {
    const source = persistedObservationSource(tabId);
    if (!source) continue;
    values[observationSessionShardKey(tabId)] = boundedPersistedTabState(
      tabId,
      source.fullState
    );
  }
  if (Object.keys(index.tabs).length > 0) values[OBSERVATION_SESSION_KEY] = index;
  const activeTabIds = new Set(Object.keys(index.tabs).map(Number));
  const keysToRemove = new Set();
  for (const [tabId] of deletedEntries) {
    keysToRemove.add(knownPersistedTabKeys.get(tabId) || observationSessionShardKey(tabId));
  }
  for (const [tabId, key] of knownPersistedTabKeys) {
    if (!activeTabIds.has(tabId)) keysToRemove.add(key);
  }
  if (Object.keys(index.tabs).length === 0) keysToRemove.add(OBSERVATION_SESSION_KEY);

  try {
    if (Object.keys(values).length > 0) await chrome.storage.session.set(values);
    if (keysToRemove.size > 0) await chrome.storage.session.remove(Array.from(keysToRemove));
    for (const [tabId] of dirtyEntries) {
      if (persistedObservationSource(tabId)) {
        knownPersistedTabKeys.set(tabId, observationSessionShardKey(tabId));
      }
    }
    for (const [tabId] of deletedEntries) knownPersistedTabKeys.delete(tabId);
    for (const [tabId, changedAt] of dirtyEntries) {
      if (dirtyPersistedTabRevisions.get(tabId) === changedAt) dirtyPersistedTabRevisions.delete(tabId);
    }
    for (const [tabId, changedAt] of deletedEntries) {
      if (deletedPersistedTabRevisions.get(tabId) === changedAt) deletedPersistedTabRevisions.delete(tabId);
    }
    if (persistenceLayoutDirtyRevision <= revision) persistenceLayoutDirtyRevision = 0;
    persistedRevision = revision;
    persistFailureCount = 0;
  } catch {
    // Keep the in-memory revision dirty and retry a few times without a tight failure loop.
    persistFailureCount += 1;
    if (persistFailureCount <= SESSION_PERSIST_MAX_RETRIES && !persistTimer) {
      persistTimer = setTimeout(() => {
        persistTimer = null;
        void persistObservationState();
      }, SESSION_PERSIST_DELAY_MS * persistFailureCount);
    }
    return;
  }
  if (hasPendingObservationPersistence()) scheduleObservationStatePersist(undefined, false);
}

function observationStorageKeys(stored) {
  return Object.keys(stored || {}).filter(
    (key) => key === OBSERVATION_SESSION_KEY || isOwnedObservationShardKey(key)
  );
}

async function removeObservationStorageKeys(keys) {
  if (keys.length === 0) return;
  try {
    await chrome.storage.session.remove(keys);
  } catch {
    // Stale recovery data is ignored in memory when best-effort cleanup fails.
  }
}

function metadataStateFromIndex(indexEntry) {
  return {
    session: indexEntry?.session,
    requests: [],
    cookies: [],
    snapshots: [],
    frameDocuments: [],
    riskIndicator: null
  };
}

async function hydrateObservationState() {
  if (!chrome.storage?.session) return;
  if (!observationSettings.enabled) {
    try {
      const stored = await chrome.storage.session.get(null);
      await chrome.storage.session.remove(observationStorageKeys(stored));
    } catch {
      // Fail closed in memory even when stale session cleanup is unavailable.
    }
    return;
  }
  let stored;
  let openTabs;
  try {
    [stored, openTabs] = await Promise.all([
      chrome.storage.session.get(null),
      chrome.tabs.query({ url: ["http://*/*", "https://*/*"] })
    ]);
  } catch {
    return;
  }
  openTabs.forEach((tab) =>
    tabEligibility.set(tab.id, observationMatcher(tab?.url || ""))
  );

  const state = stored?.[OBSERVATION_SESSION_KEY];
  const now = Date.now();
  if (
    !state ||
    state.version !== OBSERVATION_SESSION_VERSION ||
    !state.tabs ||
    typeof state.tabs !== "object" ||
    !Number.isFinite(state.savedAt) ||
    now - state.savedAt >= OBSERVATION_TTL_MS ||
    state.savedAt > now + 60_000
  ) {
    await removeObservationStorageKeys(observationStorageKeys(stored));
    return;
  }

  const shardedLayout = state.layout === OBSERVATION_SESSION_LAYOUT;
  const inlineLayout = !state.layout;
  if (!shardedLayout && !inlineLayout) {
    await removeObservationStorageKeys(observationStorageKeys(stored));
    return;
  }

  const rawEntries = Object.entries(state.tabs).slice(0, MAX_PERSISTED_TABS);
  let indexNeedsRewrite = Object.keys(state.tabs).length > MAX_PERSISTED_TABS;
  const referencedShardKeys = new Set();
  if (shardedLayout) {
    for (const [rawTabId, indexEntry] of rawEntries) {
      const tabId = Number(rawTabId);
      if (!Number.isInteger(tabId) || tabId < 0) {
        indexNeedsRewrite = true;
        continue;
      }
      const key = observationSessionShardKey(tabId);
      if (
        indexEntry?.key !== key ||
        !indexEntry.session ||
        typeof indexEntry.session !== "object" ||
        Boolean(indexEntry.session.documentFingerprint)
      ) {
        indexNeedsRewrite = true;
      }
      referencedShardKeys.add(key);
      knownPersistedTabKeys.set(tabId, key);
    }
  }
  const obsoleteShardKeys = Object.keys(stored).filter(
    (key) => isOwnedObservationShardKey(key) && !referencedShardKeys.has(key)
  );
  await removeObservationStorageKeys(obsoleteShardKeys);

  const openTabIds = new Set(openTabs.map((tab) => tab.id));
  const entries = rawEntries.map(([rawTabId, indexEntry]) => {
    const tabId = Number(rawTabId);
    if (!shardedLayout || !Number.isInteger(tabId) || tabId < 0) {
      return [rawTabId, indexEntry, { missingShard: false, needsRewrite: inlineLayout }];
    }
    const key = observationSessionShardKey(tabId);
    const shard = stored[key];
    const missingShard = !shard || typeof shard !== "object";
    const storedTab = missingShard ? metadataStateFromIndex(indexEntry) : shard;
    const needsRewrite =
      missingShard ||
      jsonByteLength({ [key]: storedTab }) > MAX_PERSISTED_TAB_SHARD_BYTES ||
      Boolean(storedTab?.session?.documentFingerprint) ||
      (Array.isArray(storedTab?.cookies) &&
        storedTab.cookies.some(
          (cookie) =>
            cookie &&
            ("pathFingerprint" in cookie ||
              cookie.identityStable !== true ||
              (cookie.timingConfidence === "observed" &&
                !Number.isFinite(cookie.firstSetObservedAt)))
        ));
    return [rawTabId, storedTab, { missingShard, needsRewrite }];
  });
  const liveEntries = await mapPolicyChecksWithConcurrency(
    entries,
    async ([rawTabId, storedTab, persistence]) => {
      const tabId = Number(rawTabId);
      if (!Number.isInteger(tabId) || !openTabIds.has(tabId)) {
        return { tabId, storedTab, persistence, context: null };
      }
      return { tabId, storedTab, persistence, context: await getCurrentTabFrameContext(tabId) };
    },
    4
  );
  for (const { tabId, storedTab, persistence, context } of liveEntries) {
    const tab = context?.tab;
    const currentUrl = sanitizeNetworkUrl(tab?.url);
    const currentDocumentFingerprint = documentUrlFingerprint(tab?.url);
    const storedNavigation = sanitizeNetworkUrl(storedTab?.session?.navigationKey);
    const storedDocumentId =
      typeof storedTab?.session?.documentId === "string"
        ? storedTab.session.documentId.slice(0, 128)
        : "";
    const lastSeenAt = Number(storedTab?.session?.lastSeenAt);
    if (
      !Number.isInteger(tabId) ||
      initializationNavigationTabs.has(tabId) ||
      !context ||
      !currentUrl ||
      !storedNavigation ||
      currentUrl.url !== storedNavigation.url ||
      !currentDocumentFingerprint ||
      !storedDocumentId ||
      storedDocumentId !== context.documentId ||
      !observationMatcher(tab.url) ||
      !Number.isFinite(lastSeenAt) ||
      now - lastSeenAt >= OBSERVATION_TTL_MS ||
      lastSeenAt > now + 60_000
    ) {
      if (Number.isInteger(tabId) && tabId >= 0) scheduleObservationStatePersist(tabId);
      continue;
    }

    const startedAt = Number(storedTab?.session?.startedAt);
    const session = {
      generation: Math.max(1, Number(storedTab?.session?.generation) || 1),
      documentId: context.documentId,
      documentFingerprint: currentDocumentFingerprint,
      origin: currentUrl.origin,
      navigationKey: currentUrl.url,
      startedAt: Number.isFinite(startedAt) && startedAt <= now + 60_000 ? startedAt : now,
      startedSequence: recoveredSessionStartedSequence(tabId),
      lastSeenAt
    };
    const requests = (Array.isArray(storedTab.requests) ? storedTab.requests : [])
      .slice(-MAX_REQUESTS_PER_TAB)
      .map((request) => sanitizeStoredRequest(request, tabId))
      .filter(Boolean);
    const cookies = (Array.isArray(storedTab.cookies) ? storedTab.cookies : [])
      .slice(-MAX_COOKIES_PER_TAB)
      // Raw name/path fingerprints are deliberately not persisted. Only
      // records whose minimized display identity was unchanged can therefore
      // be recovered without risking a stale duplicate or failed deletion.
      .filter((cookie) => cookie?.identityStable === true)
      .map((cookie) => sanitizeCookieRecord(cookie, cookie))
      .filter(
        (cookie) =>
          cookie.domain &&
          (!cookie.removed ||
            (cookie.timingConfidence === "observed" &&
              Number.isFinite(cookie.firstSetObservedAt))) &&
          getCookieAttributionTabIds(
            { cookie, removed: Boolean(cookie.removed) },
            [tab]
          ).includes(tabId)
      );
    const snapshots = (Array.isArray(storedTab.snapshots) ? storedTab.snapshots : [])
      .slice(-MAX_SNAPSHOTS_PER_TAB)
      .map(sanitizeStoredSnapshot)
      .filter(Boolean);

    tabSessions.set(tabId, session);
    tabGenerations.set(tabId, session.generation);
    tabObservationStartedAt.set(tabId, session.startedAt);
    tabRequests.set(tabId, requests);
    tabCookies.set(tabId, cookies);
    tabSnapshots.set(tabId, snapshots);
    tabFrameDocuments.set(tabId, context.frameDocuments);
    if (storedTab.riskIndicator) {
      const indicator = createRiskIndicator(storedTab.riskIndicator);
      if (indicator.url === session.navigationKey) {
        tabRiskIndicators.set(tabId, indicator);
        // Restored after a worker restart: the held frame, no replay.
        updateActionBadge(tabId, indicator, { animate: false });
      }
    }
    if (persistence?.needsRewrite) scheduleObservationStatePersist(tabId);
  }
  enforceObservedTabLimit();
  if (inlineLayout) {
    scheduleObservationStatePersist(undefined);
    for (const tabId of tabSessions.keys()) scheduleObservationStatePersist(tabId);
  } else if (indexNeedsRewrite) {
    scheduleObservationStatePersist(undefined);
  }
  if (!hasPendingObservationPersistence()) persistedRevision = stateRevision;
}

async function loadObservationSettingsCache() {
  try {
    const stored = await chrome.storage.local.get([OBSERVATION_SETTINGS_KEY, CONSENT_AUTO_REJECT_KEY, COOKIE_BLOCK_AUTO_KEY]);
    applyObservationSettings(stored?.[OBSERVATION_SETTINGS_KEY]);
    consentAutoReject = normalizeConsentAutoReject(stored?.[CONSENT_AUTO_REJECT_KEY]);
    cookieBlockAuto = normalizeCookieBlockAuto(stored?.[COOKIE_BLOCK_AUTO_KEY]);
  } catch {
    applyObservationSettings({ enabled: false });
    consentAutoReject = false;
    cookieBlockAuto = false;
  }
}

function sessionMatchesObservationBackup(session, backup) {
  const backupSession = backup?.session;
  return Boolean(
    session &&
      backupSession &&
      session.generation === backupSession.generation &&
      session.documentId === backupSession.documentId &&
      session.navigationKey === backupSession.navigationKey &&
      session.documentFingerprint === backupSession.documentFingerprint
  );
}

function observationSessionAllowed(session) {
  return Boolean(session && observationMatcher(session.navigationKey || session.origin || ""));
}

function reconcileTabObservationWithSettings(tabId, fallbackUrl = "") {
  const pending = pendingMainFrameNavigations.get(tabId);
  const current = getLiveTabSession(tabId);
  const hasState = Boolean(
    pending ||
      current ||
      knownPersistedTabKeys.has(tabId) ||
      dirtyPersistedTabRevisions.has(tabId)
  );
  if (!observationSettings.enabled) {
    tabEligibility.set(tabId, false);
    if (hasState) {
      deleteTabState(tabId);
      scheduleObservationStatePersist(tabId);
    }
    subresourceRequestLimiter.delete(tabId);
    tabRateLimitMainRequestIds.delete(tabId);
    return false;
  }

  if (pending) {
    const targetAllowed = observationMatcher(pending.navigationKey || "");
    const backupAllowed = observationSessionAllowed(pending.backup?.session);
    let changed = false;

    if (pending.backup && !backupAllowed) {
      pending.backup = null;
      pendingMainFrameNavigations.set(tabId, pending);
      changed = true;
    }

    if (!targetAllowed && !backupAllowed) {
      tabEligibility.set(tabId, false);
      deleteTabState(tabId);
      scheduleObservationStatePersist(tabId);
      subresourceRequestLimiter.delete(tabId);
      tabRateLimitMainRequestIds.delete(tabId);
      return false;
    }

    if (!targetAllowed) {
      if (current && !sessionMatchesObservationBackup(current, pending.backup)) {
        deleteLiveTabStatePreservingPendingMain(tabId);
        changed = false;
      }
      subresourceRequestLimiter.delete(tabId);
      tabRateLimitMainRequestIds.delete(tabId);
    } else if (!backupAllowed && current && !observationSessionAllowed(current)) {
      deleteLiveTabStatePreservingPendingMain(tabId);
      changed = false;
    }

    tabEligibility.set(tabId, targetAllowed || backupAllowed);
    if (changed) scheduleObservationStatePersist(tabId);
    return targetAllowed || backupAllowed;
  }

  const allowed = current
    ? observationSessionAllowed(current)
    : observationMatcher(fallbackUrl || "");
  tabEligibility.set(tabId, allowed);
  if (!allowed && (current || knownPersistedTabKeys.has(tabId))) {
    deleteTabState(tabId);
    scheduleObservationStatePersist(tabId);
  }
  if (!allowed) {
    subresourceRequestLimiter.delete(tabId);
    tabRateLimitMainRequestIds.delete(tabId);
  }
  return allowed;
}

function purgeDisallowedObservationState() {
  const tabIds = new Set([
    ...tabSessions.keys(),
    ...pendingMainFrameNavigations.keys(),
    ...knownPersistedTabKeys.keys()
  ]);
  for (const tabId of tabIds) reconcileTabObservationWithSettings(tabId);
}

function contentObservationSettingsForUrl(url) {
  const enabled = observationSettings.enabled === true;
  return {
    enabled,
    allowed: enabled && observationMatcher(url || ""),
    // Watching being off everywhere does not stop it; leaving the site out does.
    consentAutoReject: consentAutoReject && !companionExcludedUrl(url)
  };
}

async function broadcastObservationSettings() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  } catch {
    return;
  }
  // A site left out (or let back in) loses (or gets) the page badge, so its
  // toolbar switches between the mascot and the logo.
  toolbarIcons.refreshTabs(tabs, { includeUntracked: false });
  tabs.forEach((tab) => {
    if (!Number.isInteger(tab.id)) return;
    reconcileTabObservationWithSettings(tab.id, tab.url || "");
    chrome.tabs.sendMessage(
      tab.id,
      {
        type: "OBSERVATION_SETTINGS_UPDATE",
        settings: contentObservationSettingsForUrl(tab.url)
      },
      () => void chrome.runtime.lastError
    );
    void companionOverlayRuntime.refresh(tab.id);
  });
}

async function initializeObservationRuntime() {
  localStorageTrustedContextsOnly = await ensureTrustedLocalStorage();
  if (!localStorageTrustedContextsOnly) {
    // Do not load persisted settings or observation state when local storage
    // cannot be hidden from content scripts. Explicit page analysis remains available.
    applyObservationSettings({ enabled: false });
    consentAutoReject = false;
    cookieBlockAuto = false;
    companionOverlayEnabled = false;
    observationRuntimeState = "paused";
    pendingInitializationRequests.length = 0;
    initializationNavigationTabs.clear();
    pendingCookieChanges.clear();
    subresourceRequestLimiter.clear();
    tabRateLimitMainRequestIds.clear();
    if (cookieFlushTimer) clearTimeout(cookieFlushTimer);
    cookieFlushTimer = null;
    try {
      const storedSession = await chrome.storage.session.get(null);
      await removeObservationStorageKeys(observationStorageKeys(storedSession));
    } catch {
      // In-memory state remains paused even if best-effort session cleanup fails.
    }
    return;
  }
  try {
    await Promise.all([
      loadObservationSettingsCache(),
      loadCompanionOverlayEnabled(chrome.storage.local).then((enabled) => {
        companionOverlayEnabled = enabled;
      }),
      loadReducedMotion(chrome.storage.local).then((reduced) => {
        reducedMotionPreferred = reduced;
      }),
      getLocalePreference()
    ]);
    await hydrateObservationState();
    observationRuntimeState = observationSettings.enabled ? "flushing" : "paused";
  } catch {
    applyObservationSettings({ enabled: false });
    observationRuntimeState = "paused";
  }
}

async function flushInitializationRequests() {
  if (observationRuntimeState !== "flushing" || !observationSettings.enabled) {
    pendingInitializationRequests.length = 0;
    initializationNavigationTabs.clear();
    observationRuntimeState = "paused";
    return;
  }
  while (pendingInitializationRequests.length > 0) {
    const events = pendingInitializationRequests.splice(0, MAX_PENDING_INITIAL_REQUESTS);
    for (const event of events) {
      if (!observationSettings.enabled || observationRuntimeState === "paused") {
        pendingInitializationRequests.length = 0;
        initializationNavigationTabs.clear();
        observationRuntimeState = "paused";
        return;
      }
      try {
        await processCapturedRequestAfterInitialization(event);
      } catch {
        // A closed or replaced tab should not stop later startup events from being checked.
      }
    }
  }
  initializationNavigationTabs.clear();
  observationRuntimeState = observationSettings.enabled ? "active" : "paused";
}

const observationStateReady = initializeObservationRuntime().then(flushInitializationRequests);
const companionOverlayRuntime = createCompanionOverlayRuntime({
  chrome,
  getState: getCompanionState,
  createUnknownState: () => createCompanionState({}, "unknown"),
  // The badge's words come from this worker's t(), which follows the language
  // chosen in unveily; the content script would only know Chrome's.
  getLabels: (state) => companionOverlayLabels(state, t),
  isEnabled: () => companionOverlayEnabled,
  isShownOnTab: (tab) => !companionExcludedUrl(tab?.url),
  generationReady: companionOverlayGenerationReady
});

void observationStateReady.then(() => companionOverlayRuntime.broadcast()).catch(() => {});
void observationStateReady.then(() => refreshToolbarIcons({ includeUntracked: false })).catch(() => {});

void observationStateReady.then(scheduleObservationTtlAlarm).catch(() => {
  scheduleObservationTtlAlarm();
});

void observationStateReady.catch(() => {
  pendingInitializationRequests.length = 0;
  initializationNavigationTabs.clear();
  observationRuntimeState = "paused";
});

// A press queued before Chrome's permission prompt runs once the permission
// is added, even when the prompt closed the popup.
chrome.permissions?.onAdded?.addListener?.((change) => {
  if (!Array.isArray(change?.permissions) || !change.permissions.includes("contentSettings")) return;
  void observationStateReady.then(runPendingAdCookieBlock).catch(() => {});
});

// Spec §4 automatic: 5 s after a tab's top document loaded, the button's
// block for that document, when the user turned it on.
const autoCookieBlocks = createAutoCookieBlockScheduler({
  ready: observationStateReady,
  applies: cookieBlockAutoAppliesTo,
  run: blockAdCookiesAutomatically
});
chrome.webNavigation.onCompleted?.addListener(autoCookieBlocks.loaded);

// Taking the permission back in Chrome also turns automatic blocking off, so
// a later grant for one site's button does not start it again unasked.
chrome.permissions?.onRemoved?.addListener?.(turnOffAutoCookieBlockWithoutPermission);

async function turnOffAutoCookieBlockWithoutPermission(change) {
  if (!Array.isArray(change?.permissions) || !change.permissions.includes("contentSettings")) return;
  try {
    await observationStateReady;
    autoCookieBlocks.cancelAll();
    if (!cookieBlockAuto || !localStorageTrustedContextsOnly) return;
    cookieBlockAuto = false;
    await chrome.storage.local.set({ [COOKIE_BLOCK_AUTO_KEY]: false });
  } catch {
    // Without the permission no rule can be set; the setting waits.
  }
}

// Chrome's rules re-applied where an earlier worker stopped half way through,
// and the automatic blocks of sites left out of watching removed: a change
// saved while this worker was stopped may never have reached a running one.
async function resyncCookieBlocksAtStart() {
  try {
    await observationStateReady;
    if (!localStorageTrustedContextsOnly) return;
    await cookieBlocks.resyncIfNeeded();
    await unblockExcludedAutomaticBlocks();
  } catch {
    // The next change repairs them.
  }
}
void resyncCookieBlocksAtStart();

// Review Focus 5: a site left out loses its automatic block; the user's own
// stays, and nothing goes on the skip list. Runs once trusted storage and the
// saved settings are ready.
async function unblockExcludedAutomaticBlocks() {
  await observationStateReady;
  if (!localStorageTrustedContextsOnly || excludedCookieBlockSites.size === 0) return null;
  return cookieBlocks.unblockAutomatic([...excludedCookieBlockSites]);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (!localStorageTrustedContextsOnly) {
    // A save that woke a stopped worker arrives before trusted storage is
    // ready. The worker reads the saved settings as it starts; the one-time
    // cleanup for a newly left-out site runs once that is done.
    if (changes[OBSERVATION_SETTINGS_KEY]) void unblockExcludedAutomaticBlocks().catch(() => {});
    return;
  }
  if (changes[OBSERVATION_SETTINGS_KEY]) {
    applyObservationSettings(
      localStorageTrustedContextsOnly
        ? changes[OBSERVATION_SETTINGS_KEY].newValue
        : { enabled: false }
    );
    if (!observationSettings.enabled) observationRuntimeState = "paused";
    else if (!observationRuntimeIsStarting()) observationRuntimeState = "active";
    if (!observationSettings.enabled) {
      pendingInitializationRequests.length = 0;
      pendingCookieChanges.clear();
      subresourceRequestLimiter.clear();
      tabRateLimitMainRequestIds.clear();
      if (cookieFlushTimer) clearTimeout(cookieFlushTimer);
      cookieFlushTimer = null;
    }
    void observationStateReady.then(() => {
      purgeDisallowedObservationState();
      void broadcastObservationSettings();
    }).catch(() => {});
    void unblockExcludedAutomaticBlocks().catch(() => {});
  }
  if (changes[CONSENT_AUTO_REJECT_KEY]) {
    const next = normalizeConsentAutoReject(changes[CONSENT_AUTO_REJECT_KEY].newValue);
    if (next !== consentAutoReject) {
      consentAutoReject = next;
      void observationStateReady.then(() => broadcastObservationSettings()).catch(() => {});
    }
  }
  if (changes[COOKIE_BLOCK_AUTO_KEY]) {
    cookieBlockAuto = normalizeCookieBlockAuto(changes[COOKIE_BLOCK_AUTO_KEY].newValue);
    if (!cookieBlockAuto) autoCookieBlocks.cancelAll();
  }
  if (changes[COMPANION_OVERLAY_ENABLED_KEY]) {
    const nextEnabled = normalizeCompanionOverlayEnabled(
      changes[COMPANION_OVERLAY_ENABLED_KEY].newValue
    );
    if (nextEnabled !== companionOverlayEnabled) {
      companionOverlayEnabled = nextEnabled;
      void refreshToolbarIcons();
      void companionOverlayRuntime.broadcast();
    }
  }
  if (changes[REDUCED_MOTION_KEY]) {
    reducedMotionPreferred = normalizeReducedMotion(changes[REDUCED_MOTION_KEY].newValue);
  }
  if (changes.uiLocaleOverride) {
    // Open pages get the badge's words again, in the new language, and the
    // toolbar its title.
    void setLocalePreference(changes.uiLocaleOverride.newValue).then(() => {
      void refreshToolbarIcons({ includeUntracked: false });
      if (companionOverlayEnabled) return companionOverlayRuntime.broadcast();
      return undefined;
    });
  }
});

// A saved state is named by an i18n key (rendered with t() when shown), so it
// never replays the language it was saved in.
function createSnapshot(tabId, labelKey = "snapshotLabelBaseline") {
  if (!ensureObservation(tabId)) return null;
  if (!touchSession(tabId)) return null;
  const requests = tabRequests.get(tabId) || [];
  const cookies = tabCookies.get(tabId) || [];
  const snapshot = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    labelKey: OBSERVATION_SNAPSHOT_LABEL_KEYS.has(labelKey) ? labelKey : "snapshotLabelBaseline",
    createdAt: Date.now(),
    requestCount: requests.length,
    cookieCount: cookies.filter((cookie) => !cookie.removed).length
  };
  const snapshots = tabSnapshots.get(tabId) || [];
  snapshots.push(snapshot);

  if (snapshots.length > MAX_SNAPSHOTS_PER_TAB) {
    snapshots.splice(0, snapshots.length - MAX_SNAPSHOTS_PER_TAB);
  }

  tabSnapshots.set(tabId, snapshots);
  scheduleObservationStatePersist(tabId);
  return snapshot;
}

function normalizeRiskLevel(level) {
  return RISK_LEVELS.has(level) ? level : "unknown";
}

function createRiskIndicator(indicator = {}) {
  const normalizedUrl = sanitizeNetworkUrl(indicator.url);
  const now = Date.now();
  const suppliedUpdatedAt = Number(indicator.updatedAt);
  return {
    level: normalizeRiskLevel(indicator.level),
    score: Number.isFinite(indicator.score) ? Math.max(0, Math.min(100, Math.round(indicator.score))) : null,
    source: typeof indicator.source === "string" ? indicator.source.slice(0, 40) : "unknown",
    title: "",
    url: normalizedUrl?.url || "",
    updatedAt:
      Number.isFinite(suppliedUpdatedAt) && suppliedUpdatedAt >= 0 && suppliedUpdatedAt <= now + 60_000
        ? suppliedUpdatedAt
        : now
  };
}

async function getCompanionState(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return createCompanionState({}, "unsupported");
  }
  const normalized = sanitizeNetworkUrl(tab?.url);
  if (!normalized) return createCompanionState({}, "unsupported");

  if (companionExcludedUrl(tab.url)) {
    tabTransientCompanionStates.delete(tabId);
    return createCompanionState({}, "excluded");
  }
  const fingerprint = documentUrlFingerprint(tab.url);
  const transient = tabTransientCompanionStates.get(tabId);
  if (transient?.documentFingerprint === fingerprint) return transient.state;
  if (transient) tabTransientCompanionStates.delete(tabId);

  if (!localStorageTrustedContextsOnly || !observationSettings.enabled) {
    return createCompanionState({}, "paused");
  }
  if (!observationMatcher(tab.url)) return createCompanionState({}, "excluded");

  const indicator = tabRiskIndicators.get(tabId);
  if (indicator?.url === normalized.url) return createCompanionState(indicator);
  return createCompanionState({}, "unknown");
}

function createRiskIndicatorFromPolicy(policyAnalysis, metadata = {}) {
  if (!policyAnalysis?.ok) {
    return createRiskIndicator({
      ...metadata,
      level: "unknown",
      score: null
    });
  }

  return createRiskIndicator({
    ...metadata,
    level: policyAnalysis.level,
    score: policyAnalysis.score
  });
}

function rememberRiskIndicator(tabId, indicator) {
  if (!Number.isInteger(tabId) || tabId < 0) return null;
  const normalized = createRiskIndicator(indicator);
  tabTransientCompanionStates.delete(tabId);
  tabRiskIndicators.set(tabId, normalized);
  scheduleObservationStatePersist(tabId);
  return normalized;
}

// Toolbar badge (design §7): one fixed word and colour per verdict level.
// "?" means a verdict found too little to judge; a page nobody has judged
// yet (a fresh navigation, an automatic scan of an ordinary page) shows none.
const BADGE_BY_LEVEL = Object.freeze({
  analyzing: Object.freeze({ text: "…", color: "#667085" }),
  low: Object.freeze({ text: "OK", color: "#039855" }),
  medium: Object.freeze({ text: "!", color: "#dc6803" }),
  high: Object.freeze({ text: "!!", color: "#d92d20" }),
  unknown: Object.freeze({ text: "?", color: "#667085" })
});
const UNJUDGED_INDICATOR_SOURCES = new Set(["navigation", "page-scan", "unknown"]);

function badgePresentation(indicator = {}) {
  const level = normalizeRiskLevel(indicator.level);
  if (level === "unknown" && UNJUDGED_INDICATOR_SOURCES.has(indicator.source)) {
    return { text: "", color: BADGE_BY_LEVEL.unknown.color };
  }
  return BADGE_BY_LEVEL[level] || { text: "", color: BADGE_BY_LEVEL.unknown.color };
}

// The level the toolbar shows for an indicator, or null before any answer.
function toolbarLevel(indicator = {}) {
  const level = normalizeRiskLevel(indicator?.level);
  return level === "unknown" && UNJUDGED_INDICATOR_SOURCES.has(indicator?.source) ? null : level;
}

// One place at a time (design: mascot brand): while the page badge is on for
// a tab, the toolbar shows the logo with the badge words on it; otherwise a
// judged tab shows the mascot, animated once on a level change when it is the
// tab in front and motion is allowed.
const toolbarIcons = createToolbarIconController({
  action: {
    setIcon: (details) => chrome.action.setIcon(details),
    setTitle: (details) => chrome.action.setTitle(details),
    setBadgeText: (details) => chrome.action.setBadgeText(details),
    setBadgeBackgroundColor: (details) => chrome.action.setBadgeBackgroundColor(details)
  },
  getTab: (tabId) => chrome.tabs.get(tabId),
  overlayEnabled: () => localStorageTrustedContextsOnly && companionOverlayEnabled,
  overlayAppliesTo: companionOverlayAppliesTo,
  reducedMotion: () => reducedMotionPreferred,
  badgeFor: badgePresentation,
  judgedLevel: toolbarLevel,
  titleFor: (level) => toolbarIconTitle(level, t),
  defaultTitle: () => t("actionTitle")
});

// `includeUntracked` false: only tabs this worker painted, plus the logo
// where the page badge is on. A fresh worker leaves the rest as Chrome kept
// them (a popup verdict held only in the last worker's memory stays shown).
async function refreshToolbarIcons({ includeUntracked = true } = {}) {
  let tabs;
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  toolbarIcons.refreshTabs(tabs, { includeUntracked });
}

function updateActionBadge(tabId, indicator, options = {}) {
  if (!Number.isInteger(tabId) || tabId < 0 || !chrome.action) return;
  // The tab may close between analysis and publication; the controller
  // swallows Chrome's errors.
  toolbarIcons.show(tabId, indicator, options);
}

function clearActionBadge(tabId) {
  if (Number.isInteger(tabId) && tabId >= 0 && chrome.action) toolbarIcons.clear(tabId);
  void companionOverlayRuntime.refresh(tabId);
}

function publishRiskIndicator(tabId, indicator) {
  const normalized = rememberRiskIndicator(tabId, indicator);
  if (!normalized) return null;

  updateActionBadge(tabId, normalized);
  void companionOverlayRuntime.refresh(tabId);

  if (normalized.source === "navigation") {
    chrome.tabs.sendMessage(tabId, { type: "PAGE_CONTEXT_CHANGED" }, () => {
      // The content script may not be available on restricted or not-yet-ready pages.
      void chrome.runtime.lastError;
    });
  }
  return normalized;
}

function publishTransientRiskIndicator(tabId, indicator) {
  if (!Number.isInteger(tabId) || tabId < 0) return null;
  const normalized = createRiskIndicator(indicator);
  // The tab's own address names its document: getCompanionState compares this
  // with the fingerprint of tab.url, never of the reduced address.
  const documentFingerprint = documentUrlFingerprint(indicator?.url);
  if (documentFingerprint && !companionExcludedUrl(indicator?.url)) {
    tabTransientCompanionStates.set(tabId, {
      documentFingerprint,
      state: createCompanionState(normalized)
    });
  }
  updateActionBadge(tabId, normalized);
  void companionOverlayRuntime.refresh(tabId);
  return normalized;
}

async function getCurrentTabDocument(tabId) {
  return companionOverlayRuntime.currentTopDocument(tabId);
}

// A fetched document's text and its own name (the <title>, or a leading
// heading that names the document); plain text has no name.
function extractFetchedPolicyDocument(document) {
  const mimeType = String(document.contentType || "").split(";", 1)[0].trim().toLowerCase();
  return mimeType === "text/plain"
    ? { text: normalizePolicyText(document.text), title: "" }
    : extractPolicyDocumentFromHtml(document.text);
}

function boundedFetchedPolicyAnalysisText(text) {
  return String(text || "").slice(0, MAX_POLICY_ANALYSIS_CHARS);
}

// A page or document title as the analyzer sees it: a bounded string.
function boundedDocumentTitle(...titles) {
  const title = titles.find((candidate) => typeof candidate === "string" && candidate.trim());
  return title ? title.slice(0, MAX_DOCUMENT_TITLE_CHARS) : "";
}

// Ruling R14: the title tells terms from a privacy policy, so a document
// named only by its title is judged by the right rules. A watched document
// passes the kind it was saved as, which decides over the title (ruling R39).
function analyzeFetchedPolicyText(text, title = "", kind = "") {
  return analyzePolicy(boundedFetchedPolicyAnalysisText(text), {
    title: boundedDocumentTitle(title),
    truncated: String(text || "").length > MAX_POLICY_ANALYSIS_CHARS,
    kind
  });
}

async function getMatchingPolicySaveContext(tabId, documentId, policyUrl) {
  const context = await getCurrentTabDocument(tabId);
  if (!context || context.documentId !== documentId) return null;
  const currentPolicyUrl = normalizePolicyUrl(context.tab?.url);
  if (!currentPolicyUrl || currentPolicyUrl !== policyUrl) return null;
  return context;
}

function observationActionContextMatches(context, documentId, documentFingerprint) {
  return Boolean(
    context &&
      context.documentId === documentId &&
      documentUrlFingerprint(context.tab?.url) === documentFingerprint
  );
}

function syncTabObservationFromContext(tabId, context) {
  if (!context) return null;
  const { tab, documentId, frameDocuments } = context;
  if (!observationMatcher(tab?.url || "")) {
    dropTabObservation(tabId);
    return null;
  }

  const normalized = sanitizeNetworkUrl(tab.url);
  if (!normalized) return null;
  const documentFingerprint = documentUrlFingerprint(tab.url);
  const current = getLiveTabSession(tabId);
  if (
    !current ||
    current.navigationKey !== normalized.url ||
    current.documentFingerprint !== documentFingerprint ||
    (current.documentId && current.documentId !== documentId)
  ) {
    rotateTabObservation(tabId, tab.url, documentId, { documentFingerprint });
  } else {
    current.documentId = documentId;
    tabFrameDocuments.set(tabId, frameDocuments);
    if (touchSession(tabId)) {
      scheduleObservationStatePersist(tabId);
    } else {
      rotateTabObservation(tabId, tab.url, documentId, { documentFingerprint });
    }
  }
  return { ...tab, documentId };
}

async function syncTabObservation(tabId) {
  const context = await getCurrentTabFrameContext(tabId);
  return syncTabObservationFromContext(tabId, context);
}

// Spec §4: the requests this worker observed for the tab's current top
// document, the same ones GET_NETWORK_ACTIVITY hands the popup; null when
// the tab has moved on from `documentId`. Nothing the popup sends is used.
async function observedRequestsForDocument(tabId, documentId) {
  const context = await getCurrentTabFrameContext(tabId);
  const pageUrl = context?.tab?.url || "";
  if (!context || context.documentId !== documentId || !/^https?:\/\//i.test(pageUrl)) return null;
  const tab = syncTabObservationFromContext(tabId, context);
  const session = tab ? getLiveTabSession(tabId) : null;
  return { pageUrl, requests: session ? tabRequests.get(tabId) || [] : [] };
}

function cookieBlockStorageUnavailable() {
  return { ok: false, code: "STORAGE_ISOLATION_UNAVAILABLE", error: "Trusted local storage is unavailable" };
}

// BLOCK_AD_COOKIES for the tab's current page, from the popup or from a
// queued press once the permission is added (`via` "button"), or 5 s after
// the page loaded (`via` "auto"). Blocking twice is harmless: the site's
// domains merge and only new ones get a rule.
async function blockAdCookiesForDocument(tabId, documentId, via = "button") {
  const page = await observedRequestsForDocument(tabId, documentId);
  if (!page) return { ok: false, code: "STALE_PAGE" };
  if (!localStorageTrustedContextsOnly) return cookieBlockStorageUnavailable();
  // Turned off, or the site left out, during the wait (Review Focus 5).
  if (via === "auto" && !cookieBlockAutoAppliesTo(page.pageUrl)) return { ok: false, code: "NOT_AUTOMATIC" };
  if (!(await cookieBlocks.hasPermission())) return { ok: false, code: "NO_PERMISSION" };
  const site = cookieBlockSite(page.pageUrl);
  const domains = site
    ? adCookieDomains({
        pageUrl: page.pageUrl,
        requests: page.requests,
        customVendorRules: await loadCustomVendorRules().catch(() => [])
      })
    : [];
  if (domains.length === 0) return { ok: false, code: "NO_AD_COMPANIES" };
  // An automatic block waits its turn behind other changes; a site left out
  // (or the setting turned off) meanwhile is not blocked when the turn comes.
  const result = await cookieBlocks.block(
    site,
    domains,
    via,
    via === "auto" ? { stillWanted: () => cookieBlockAutoAppliesTo(page.pageUrl) } : {}
  );
  // The user's press is done: a grant arriving later must not run it again.
  if (result.ok && via === "button") await forgetPendingAdCookieBlock(tabId, documentId);
  return result;
}

// Spec §4 automatic: on when the user turned it on, for a watched web page
// of a site none of whose addresses is left out (Review Focus 5: the rule
// covers the whole site). The permission is checked when the block runs.
function cookieBlockAutoAppliesTo(url) {
  return (
    cookieBlockAuto &&
    localStorageTrustedContextsOnly &&
    observationSettings.enabled === true &&
    /^https?:\/\//i.test(String(url || "")) &&
    !companionExcludedUrl(url) &&
    !excludedCookieBlockSites.has(cookieBlockSite(url))
  );
}

// The page's top document is checked again, as for the button.
function blockAdCookiesAutomatically(tabId, documentId) {
  return blockAdCookiesForDocument(tabId, documentId, "auto");
}

// Chrome's permission prompt often closes the popup, whose own
// BLOCK_AD_COOKIES then never comes. The click queues its press first; when
// contentSettings is added within 60 s, this worker blocks for that tab if it
// still shows the same page. One press is kept, in memory and in session
// storage, which outlives a worker stopped while the prompt was open.
async function queueAdCookieBlock(tabId, documentId) {
  pendingAdCookieBlock = { tabId, documentId, expiresAt: Date.now() + PENDING_AD_COOKIE_BLOCK_TTL_MS };
  try {
    await chrome.storage.session.set({ [PENDING_AD_COOKIE_BLOCK_KEY]: pendingAdCookieBlock });
  } catch {
    // The press in memory still runs while this worker lives.
  }
}

async function takePendingAdCookieBlock() {
  let pending = pendingAdCookieBlock;
  pendingAdCookieBlock = null;
  try {
    if (!pending) pending = (await chrome.storage.session.get(PENDING_AD_COOKIE_BLOCK_KEY))?.[PENDING_AD_COOKIE_BLOCK_KEY] || null;
    await chrome.storage.session.remove(PENDING_AD_COOKIE_BLOCK_KEY);
  } catch {
    // A stale record expires on its own.
  }
  const now = Date.now();
  const valid =
    Number.isInteger(pending?.tabId) &&
    pending.tabId >= 0 &&
    typeof pending.documentId === "string" &&
    pending.documentId.length > 0 &&
    pending.documentId.length <= 128 &&
    Number.isFinite(pending.expiresAt) &&
    pending.expiresAt > now &&
    pending.expiresAt <= now + PENDING_AD_COOKIE_BLOCK_TTL_MS;
  return valid ? pending : null;
}

async function runPendingAdCookieBlock() {
  const pending = await takePendingAdCookieBlock();
  return pending ? blockAdCookiesForDocument(pending.tabId, pending.documentId) : null;
}

// The queued press for this tab's page, if any, in memory and in session
// storage. A press queued for another page stays.
async function forgetPendingAdCookieBlock(tabId, documentId) {
  if (pendingAdCookieBlock?.tabId === tabId && pendingAdCookieBlock.documentId === documentId) {
    pendingAdCookieBlock = null;
  }
  try {
    const stored = (await chrome.storage.session.get(PENDING_AD_COOKIE_BLOCK_KEY))?.[PENDING_AD_COOKIE_BLOCK_KEY];
    if (stored?.tabId === tabId && stored.documentId === documentId) {
      await chrome.storage.session.remove(PENDING_AD_COOKIE_BLOCK_KEY);
    }
  } catch {
    // A stale record expires on its own, and blocking twice is harmless.
  }
}

async function refreshCurrentCookies(tabId, tab) {
  const expectedSession = getLiveTabSession(tabId);
  if (!expectedSession) return;
  const expectedGeneration = {
    generation: expectedSession.generation,
    navigationKey: expectedSession.navigationKey,
    origin: expectedSession.origin,
    documentFingerprint: expectedSession.documentFingerprint
  };
  let currentCookies;
  try {
    const topLevelSite = new URL(tab.url).origin;
    const [unpartitioned, partitioned] = await Promise.all([
      chrome.cookies.getAll({ url: tab.url }),
      chrome.cookies.getAll({ partitionKey: { topLevelSite } })
    ]);
    currentCookies = [...unpartitioned, ...partitioned];
  } catch {
    return;
  }

  const afterFetchSession = getLiveTabSession(tabId);
  if (!isObservationSessionCurrent(expectedGeneration, afterFetchSession)) return;

  const inventory = [];
  for (const cookie of currentCookies) {
    const inventoryCookie = sanitizeCookieRecord(cookie, {
      cause: "inventory",
      timingConfidence: "unknown"
    });
    if (!getCookieAttributionTabIds({ cookie: inventoryCookie, removed: false }, [tab]).includes(tabId)) {
      continue;
    }
    inventory.push(inventoryCookie);
  }
  const inventoryIds = new Set(inventory.map(cookieIdentity));
  let reconciled = (tabCookies.get(tabId) || []).filter(
    (cookie) =>
      (cookie.removed &&
        cookie.timingConfidence === "observed" &&
        Number.isFinite(cookie.firstSetObservedAt)) ||
      inventoryIds.has(cookieIdentity(cookie))
  );
  for (const cookie of inventory) {
    reconciled = reconcileCookieRecords(
      reconciled,
      { cookie, removed: false, cause: "inventory" },
      { maxRecords: MAX_COOKIES_PER_TAB }
    );
  }
  const beforeMutationSession = getLiveTabSession(tabId);
  if (!isObservationSessionCurrent(expectedGeneration, beforeMutationSession)) return;
  if (!touchSession(tabId)) return;
  tabCookies.set(tabId, reconciled);
  scheduleObservationStatePersist(tabId);
}

function ensureContentSenderSession(sender) {
  const tabId = sender.tab?.id;
  const senderUrl = sender.url || sender.tab?.url || "";
  const normalizedSenderUrl = sanitizeNetworkUrl(senderUrl);
  const normalizedTabUrl = sanitizeNetworkUrl(sender.tab?.url || senderUrl);
  const documentFingerprint = documentUrlFingerprint(senderUrl);
  const senderDocumentId =
    typeof sender.documentId === "string" ? sender.documentId.slice(0, 128) : "";
  if (
    (sender.documentLifecycle && sender.documentLifecycle !== "active") ||
    !senderDocumentId ||
    !normalizedSenderUrl ||
    !normalizedTabUrl ||
    !documentFingerprint ||
    normalizedSenderUrl.url !== normalizedTabUrl.url ||
    !sameDocumentUrl(senderUrl, sender.tab?.url || senderUrl) ||
    !observationMatcher(senderUrl)
  ) {
    return null;
  }

  const current = getLiveTabSession(tabId);
  if (!current) {
    return rotateTabObservation(tabId, senderUrl, senderDocumentId, { documentFingerprint });
  }
  if (current.documentId && current.documentId !== senderDocumentId) return null;
  // Navigation events are authoritative for an existing live session. A
  // content message created just before an SPA transition can arrive after
  // the new route was committed; never let that stale sender roll state back.
  if (
    current.navigationKey !== normalizedSenderUrl.url ||
    current.documentFingerprint !== documentFingerprint
  ) {
    return null;
  }
  if (!current.documentId) {
    current.documentId = senderDocumentId;
    rememberDocumentId(tabId, 0, senderDocumentId);
  }
  return touchSession(tabId) ? current : null;
}

async function handleRuntimeMessage(message, sender, validation) {
  await observationStateReady;

  if (message?.type === "GET_COMPANION_OVERLAY_STATE") {
    const context = await companionOverlayRuntime.currentTopDocument(validation.tabId);
    if (
      !context ||
      context.documentId !== sender.documentId ||
      !sameDocumentUrl(context.tab?.url || "", sender.url || "")
    ) {
      return { ok: false, error: "Stale companion overlay document" };
    }
    const snapshot = await companionOverlayRuntime.snapshot(validation.tabId);
    return {
      ok: true,
      enabled:
        localStorageTrustedContextsOnly &&
        companionOverlayEnabled &&
        !companionExcludedUrl(context.tab?.url),
      generation: snapshot.generation,
      revision: snapshot.revision,
      state: snapshot.state,
      labels: snapshot.labels
    };
  }

  if (message?.type === "GET_MASCOT_IMAGE") {
    // Only a page that shows the badge needs its picture.
    if (
      !localStorageTrustedContextsOnly ||
      !companionOverlayEnabled ||
      !companionOverlayAppliesTo(sender.url || "")
    ) {
      return { ok: false, error: "Page badge is off" };
    }
    const dataUrl = await mascotImages.get(message.state);
    return dataUrl
      ? { ok: true, state: message.state, dataUrl }
      : { ok: false, error: "Mascot image unavailable" };
  }

  if (message?.type === "GET_COMPANION_OVERLAY_PREFERENCE") {
    if (!localStorageTrustedContextsOnly) return companionStorageUnavailableResponse();
    return {
      ok: true,
      enabled: companionOverlayEnabled
    };
  }

  if (message?.type === "SET_COMPANION_OVERLAY_PREFERENCE") {
    if (!localStorageTrustedContextsOnly) {
      companionOverlayEnabled = false;
      return companionStorageUnavailableResponse();
    }
    const nextEnabled = normalizeCompanionOverlayEnabled(message.enabled);
    try {
      await chrome.storage.local.set({ [COMPANION_OVERLAY_ENABLED_KEY]: nextEnabled });
    } catch {
      return { ok: false, enabled: companionOverlayEnabled, error: "Preference could not be saved" };
    }
    const changed = nextEnabled !== companionOverlayEnabled;
    companionOverlayEnabled = nextEnabled;
    if (changed) {
      void refreshToolbarIcons();
      await companionOverlayRuntime.broadcast();
    }
    return { ok: true, enabled: companionOverlayEnabled };
  }

  if (message?.type === "GET_OBSERVATION_SETTINGS") {
    return {
      ok: true,
      settings: contentObservationSettingsForUrl(sender.tab?.url || sender.url)
    };
  }

  if (message?.type === "GET_NETWORK_ACTIVITY") {
    const tab = await syncTabObservation(validation.tabId);
    if (tab) await refreshCurrentCookies(validation.tabId, tab);
    const session = tab ? getLiveTabSession(validation.tabId) : null;
    return {
      ok: true,
      observationEnabled: Boolean(tab && session),
      requests: session ? tabRequests.get(validation.tabId) || [] : [],
      cookies: session ? tabCookies.get(validation.tabId) || [] : [],
      observationStartedAt: session ? tabObservationStartedAt.get(validation.tabId) : undefined,
      snapshots: session ? tabSnapshots.get(validation.tabId) || [] : [],
      session: session
        ? {
            generation: session.generation,
            origin: session.origin,
            navigationKey: session.navigationKey,
            documentFingerprint: session.documentFingerprint,
            documentId: session.documentId,
            startedAt: session.startedAt
          }
        : null
    };
  }

  if (message?.type === "CLEAR_NETWORK_ACTIVITY") {
    const context = await getCurrentTabFrameContext(validation.tabId);
    if (
      !observationActionContextMatches(
        context,
        message.documentId,
        message.documentFingerprint
      )
    ) {
      return { ok: false, code: "STALE_PAGE", error: "Page context changed" };
    }
    const { tab, documentId } = context;
    if (!observationMatcher(tab?.url || "")) {
      dropTabObservation(validation.tabId);
      return { ok: true, observationEnabled: false };
    }
    const session = rotateTabObservation(validation.tabId, tab.url, documentId, {
      documentFingerprint: message.documentFingerprint
    });
    return {
      ok: Boolean(session),
      observationEnabled: Boolean(session),
      observationStartedAt: session?.startedAt
    };
  }

  if (message?.type === "SAVE_OBSERVATION_SNAPSHOT") {
    const context = await getCurrentTabFrameContext(validation.tabId);
    if (
      !observationActionContextMatches(
        context,
        message.documentId,
        message.documentFingerprint
      )
    ) {
      return { ok: false, code: "STALE_PAGE", error: "Page context changed" };
    }
    const tab = syncTabObservationFromContext(validation.tabId, context);
    if (!tab) return { ok: false, error: "Observation is disabled for this tab" };
    const snapshot = createSnapshot(validation.tabId, message.labelKey);
    return { ok: Boolean(snapshot), snapshot, snapshots: tabSnapshots.get(validation.tabId) || [] };
  }

  if (message?.type === "SAVE_MONITORED_POLICY_SNAPSHOT") {
    if (!localStorageTrustedContextsOnly) {
      return {
        ok: false,
        code: "STORAGE_ISOLATION_UNAVAILABLE",
        error: "Trusted local storage is unavailable"
      };
    }
    const requestedPolicyUrl = normalizePolicyUrl(message.policyUrl);
    if (!requestedPolicyUrl || requestedPolicyUrl !== message.policyUrl) {
      return { ok: false, code: "INVALID_URL", error: "Policy URL is not canonical" };
    }
    const initialContext = await getMatchingPolicySaveContext(
      validation.tabId,
      message.documentId,
      requestedPolicyUrl
    );
    if (!initialContext) {
      return { ok: false, code: "STALE_PAGE", error: "Page context changed" };
    }

    let document;
    try {
      document = await fetchPolicyDocument(requestedPolicyUrl);
    } catch {
      return { ok: false, code: "FETCH_FAILED", error: "Policy could not be fetched safely" };
    }

    const extracted = extractFetchedPolicyDocument(document);
    const text = extracted.text;
    const savedTitle = boundedDocumentTitle(message.title, initialContext.tab?.title);
    // The fetched page's own name first, then the name the popup sent: the
    // periodic check reads the same name (or this saved one) again.
    const policyAnalysis = analyzeFetchedPolicyText(text, boundedDocumentTitle(extracted.title, savedTitle));
    if (!policyAnalysis?.ok) {
      return { ok: false, code: "NOT_POLICY", error: "Fetched document was not recognized as a policy" };
    }

    const snapshot = await createPolicySnapshot({
      title: savedTitle,
      url: requestedPolicyUrl,
      text,
      policyAnalysis
    });
    const finalContext = await getMatchingPolicySaveContext(
      validation.tabId,
      message.documentId,
      requestedPolicyUrl
    );
    if (!finalContext) {
      return { ok: false, code: "STALE_PAGE", error: "Page context changed" };
    }

    try {
      await savePolicySnapshot(snapshot);
    } catch {
      return { ok: false, code: "STORAGE_FAILED", error: "Policy snapshot could not be stored" };
    }
    return { ok: true, snapshot };
  }

  if (message?.type === "FETCH_SITE_DOCUMENT") {
    return siteDocuments.fetch(validation.tabId, message.documentId, message.url);
  }

  if (message?.type === "DISCOVER_SITE_DOCUMENTS") {
    const tabId = validation.tabId;
    const current = await getCurrentTabDocument(tabId).catch(() => null);
    const pageUrl = current?.tab?.url || "";
    if (!current || current.documentId !== message.documentId || !/^https?:\/\//i.test(pageUrl)) {
      return { ok: false, code: "STALE_PAGE" };
    }
    const { found, complete } = await siteDocumentDiscovery.discover(pageUrl, message.kinds, {
      language: message.language,
      context: { tabId, documentId: message.documentId }
    });
    const after = await getCurrentTabDocument(tabId).catch(() => null);
    if (!after || after.documentId !== message.documentId) return { ok: false, code: "STALE_PAGE" };
    // `complete`: every kind asked for was searched to the end, so a kind not
    // found was looked for everywhere the search looks.
    return { ok: true, found, complete };
  }

  if (message?.type === "BLOCK_AD_COOKIES") {
    return blockAdCookiesForDocument(validation.tabId, message.documentId);
  }

  if (message?.type === "QUEUE_AD_COOKIE_BLOCK") {
    if (!localStorageTrustedContextsOnly) return cookieBlockStorageUnavailable();
    await queueAdCookieBlock(validation.tabId, message.documentId);
    return { ok: true };
  }

  if (message?.type === "GET_COOKIE_BLOCK_STATE") {
    const current = await getCurrentTabDocument(validation.tabId).catch(() => null);
    const pageUrl = current?.tab?.url || "";
    if (!current || current.documentId !== message.documentId || !/^https?:\/\//i.test(pageUrl)) {
      return { ok: false, code: "STALE_PAGE" };
    }
    if (!localStorageTrustedContextsOnly) return cookieBlockStorageUnavailable();
    // Spec §4: automatic mode also merges on the popup's request, so ad
    // companies that loaded after the 5 s (ads shown on scroll), or on a
    // page that loaded as a prerender, are blocked and counted. A site the
    // user undid stays unblocked (ruling R-T6a).
    if (cookieBlockAutoAppliesTo(pageUrl)) {
      try {
        await blockAdCookiesForDocument(validation.tabId, message.documentId, "auto");
      } catch {
        // The state is still shown.
      }
    }
    return { ok: true, ...(await cookieBlocks.stateFor(cookieBlockSite(pageUrl))) };
  }

  if (message?.type === "UNBLOCK_AD_COOKIES") {
    if (!localStorageTrustedContextsOnly) return cookieBlockStorageUnavailable();
    return cookieBlocks.unblock(message.site);
  }

  // The settings page's list (ruling R-P3), newest first. `count` is the
  // number of companies, as the popup's "N곳" counts them.
  if (message?.type === "LIST_COOKIE_BLOCKS") {
    if (!localStorageTrustedContextsOnly) return cookieBlockStorageUnavailable();
    let customVendorRules = [];
    try {
      customVendorRules = await loadCustomVendorRules();
    } catch {
      // Counted without the user's own companies.
    }
    const sites = [];
    for (const { site, domains, via, at } of await cookieBlocks.list()) {
      sites.push({ site, count: adCookieCompanyCount(domains, customVendorRules), via, at });
    }
    return { ok: true, sites };
  }

  if (message?.type === "UNBLOCK_ALL_AD_COOKIES") {
    if (!localStorageTrustedContextsOnly) return cookieBlockStorageUnavailable();
    return cookieBlocks.unblockAll();
  }

  if (message?.type === "PAGE_RISK_SCAN") {
    const tabId = validation.tabId;
    const session = ensureContentSenderSession(sender);
    if (!session) {
      return { ok: true, skipped: true, indicator: createRiskIndicator({ level: "unknown" }) };
    }
    const existingIndicator = tabRiskIndicators.get(tabId);
    if (
      EXPLICIT_INDICATOR_SOURCES.has(existingIndicator?.source) &&
      Date.now() - existingIndicator.updatedAt < EXPLICIT_INDICATOR_PRIORITY_MS
    ) {
      return { ok: true, skipped: true, indicator: existingIndicator };
    }
    if (!message.policyLike) {
      const indicator = publishRiskIndicator(tabId, {
        level: "unknown",
        source: "page-scan",
        url: sender.url || sender.tab?.url
      });
      return { ok: true, skipped: true, indicator };
    }
    const policyAnalysis = analyzePolicy(message.text || "", {
      title: boundedDocumentTitle(sender.tab?.title)
    });
    const indicator = publishRiskIndicator(
      tabId,
      createRiskIndicatorFromPolicy(policyAnalysis, {
        source: "page-scan",
        url: sender.url || sender.tab?.url
      })
    );
    return { ok: true, indicator };
  }

  if (message?.type === "SET_RISK_INDICATOR") {
    const tabId = validation.tabId;
    const context = await getCurrentTabDocument(tabId);
    if (!context) {
      return { ok: false, error: "Tab is unavailable" };
    }
    const { tab, documentId } = context;
    const normalizedTabUrl = sanitizeNetworkUrl(tab?.url);
    if (!normalizedTabUrl) return { ok: false, error: "Unsupported tab URL" };
    const normalizedIndicatorUrl = sanitizeNetworkUrl(message.indicator?.url);
    const tabDocumentFingerprint = documentUrlFingerprint(tab.url);
    if (
      !normalizedIndicatorUrl ||
      normalizedIndicatorUrl.url !== normalizedTabUrl.url ||
      message.indicator?.documentFingerprint !== tabDocumentFingerprint ||
      message.indicator?.documentId !== documentId
    ) {
      return { ok: false, error: "Stale page context" };
    }
    const payload = {
      ...(message.indicator || {}),
      title: "",
      url: tab.url
    };
    const observationAllowed = observationMatcher(tab.url);
    const session = observationAllowed
      ? ensureObservation(tabId, tab.url, documentId, { documentFingerprint: tabDocumentFingerprint })
      : null;
    const canPersist =
      observationAllowed &&
      session?.navigationKey === normalizedTabUrl.url &&
      session.documentFingerprint === tabDocumentFingerprint &&
      session.documentId === documentId;
    const indicator = canPersist
      ? publishRiskIndicator(tabId, payload)
      : publishTransientRiskIndicator(tabId, payload);
    return { ok: Boolean(indicator), indicator };
  }

  if (message?.type === "CHECK_SAVED_POLICIES_NOW") {
    return runSavedPolicyChecks({ force: true });
  }

  return { ok: false, error: "Unsupported message type" };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const validation = validateRuntimeMessage(message, sender, chrome.runtime.id);
  if (!validation.ok) {
    sendResponse({ ok: false, error: validation.error });
    return false;
  }

  void handleRuntimeMessage(message, sender, validation)
    .then(sendResponse)
    .catch(() => sendResponse({ ok: false, error: "Background request failed" }));
  return true;
});

function automaticPolicyCheckDue(snapshot, health, now = Date.now()) {
  const lastAttemptAt = Date.parse(health?.lastAttemptAt || snapshot?.capturedAt || "");
  return !Number.isFinite(lastAttemptAt) || now - lastAttemptAt >= POLICY_CHECK_INTERVAL_MS;
}

async function checkSavedPoliciesForChanges({ force = false } = {}) {
  await getLocalePreference();
  const snapshots = await loadPolicySnapshots();
  const health = force ? {} : await loadPolicyCheckHealth();
  const entries = Object.entries(snapshots).filter(
    ([snapshotKey, snapshot]) =>
      snapshot?.url && (force || automaticPolicyCheckDue(snapshot, health[snapshotKey]))
  );
  const results = await mapPolicyChecksWithConcurrency(entries, async ([snapshotKey, previousSnapshot]) => {
    let result;
    try {
      // A re-baselined check reports the new baseline it was recorded against.
      result = {
        baselineCapturedAt: previousSnapshot.capturedAt,
        ...(await checkSinglePolicy(snapshotKey, previousSnapshot))
      };
    } catch (error) {
      result = {
        snapshotKey,
        origin: previousSnapshot.origin || "",
        baselineCapturedAt: previousSnapshot.capturedAt,
        ok: false,
        errorCategory: policyCheckErrorCategory(error)
      };
    }

    try {
      await recordPolicyCheckResults([result], new Date().toISOString());
    } catch {
      // Keep this policy's check result usable if its health metadata could not be stored.
    }
    return result;
  }, 4);

  return {
    ok: true,
    checked: results.length,
    changed: results.filter((result) => result.changed).length,
    notified: results.filter((result) => result.notified).length,
    failed: results.filter((result) => !result.ok).length,
    results
  };
}

function policyCheckErrorCategory(error) {
  const message = String(error?.message || error || "").toLowerCase();
  if (message.includes("timed out") || error?.name === "AbortError") return "timeout";
  if (message.includes("redirect")) return "redirect";
  if (message.includes("content type")) return "content_type";
  if (message.includes("size limit") || message.includes("too large")) return "response_too_large";
  if (
    message.includes("invalid policy url") ||
    message.includes("policy url scheme") ||
    message.includes("https policy") ||
    message.includes("private policy host") ||
    message.includes("policy url credentials") ||
    message.includes("sensitive policy url")
  ) {
    return "invalid_url";
  }
  if (/policy fetch failed:\s*\d{3}/.test(message)) return "http_status";
  if (message.includes("fetch") || message.includes("network")) return "network";
  return "unknown";
}

function runSavedPolicyChecks({ force = false } = {}) {
  if (policyCheckInFlight) {
    if (!force || policyCheckInFlightForced) return policyCheckInFlight;
    if (!forcedPolicyCheckQueued) {
      forcedPolicyCheckQueued = policyCheckInFlight
        .catch(() => {})
        .then(() => runSavedPolicyChecks({ force: true }))
        .finally(() => {
          forcedPolicyCheckQueued = null;
        });
    }
    return forcedPolicyCheckQueued;
  }
  policyCheckInFlightForced = force;
  let currentRun;
  currentRun = (async () => {
    await observationStateReady;
    if (!localStorageTrustedContextsOnly) {
      return {
        ok: false,
        code: "STORAGE_ISOLATION_UNAVAILABLE",
        error: "Trusted local storage is unavailable",
        checked: 0,
        changed: 0,
        notified: 0,
        failed: 0,
        results: []
      };
    }
    return checkSavedPoliciesForChanges({ force });
  })().finally(() => {
    if (policyCheckInFlight === currentRun) {
      policyCheckInFlight = null;
      policyCheckInFlightForced = false;
    }
  });
  policyCheckInFlight = currentRun;
  return currentRun;
}

async function checkSinglePolicy(snapshotKey, previousSnapshot) {
  const document = await fetchPolicyDocument(previousSnapshot.url);
  const extracted = extractFetchedPolicyDocument(document);
  const text = extracted.text;
  // The kind the user saved the document as stays its kind: a site cannot
  // switch the rules, or hide a change, by renaming the page (ruling R39).
  const policyAnalysis = analyzeFetchedPolicyText(
    text,
    boundedDocumentTitle(extracted.title, previousSnapshot.title),
    previousSnapshot.kind
  );
  if (!policyAnalysis?.ok) {
    return {
      snapshotKey,
      origin: previousSnapshot.origin || "",
      ok: false,
      skipped: true,
      changed: false,
      notified: false,
      errorCategory: "not_policy"
    };
  }
  const currentSnapshot = await createPolicySnapshot({
    title: previousSnapshot.title,
    url: previousSnapshot.url,
    text,
    policyAnalysis
  });
  const changeAnalysis = comparePolicySnapshot(previousSnapshot, currentSnapshot);

  if (changeAnalysis.rulesChanged) {
    // Ruling R8: saved under older rules, as the other document kind, or the
    // same text now read differently by today's rules: its risk ids cannot be
    // compared with today's. Today's reading becomes the baseline, without a
    // notification; the check counts as a normal success.
    const rebaselined = await rebaselinePolicySnapshot(previousSnapshot, currentSnapshot);
    return {
      snapshotKey,
      origin: previousSnapshot.origin || currentSnapshot.origin,
      ok: true,
      changed: false,
      notified: false,
      rebaselined,
      ...(rebaselined ? { baselineCapturedAt: currentSnapshot.capturedAt } : {})
    };
  }

  if (!changeAnalysis.changed) {
    return {
      snapshotKey,
      origin: previousSnapshot.origin || currentSnapshot.origin,
      ok: true,
      changed: false,
      notified: false
    };
  }

  const notified = await maybeNotifyPolicyChange(
    snapshotKey,
    previousSnapshot,
    currentSnapshot,
    changeAnalysis
  );
  return {
    snapshotKey,
    origin: previousSnapshot.origin || currentSnapshot.origin,
    ok: true,
    changed: true,
    notified
  };
}

async function maybeNotifyPolicyChange(snapshotKey, previousSnapshot, currentSnapshot, changeAnalysis) {
  if (!shouldNotifyPolicyChange(changeAnalysis)) return false;

  return withPolicyStorageLock(async () => {
    const stored = await chrome.storage.local.get([
      POLICY_SNAPSHOTS_KEY,
      NOTIFIED_POLICY_CHANGES_KEY
    ]);
    const liveBaseline = stored?.[POLICY_SNAPSHOTS_KEY]?.[snapshotKey];
    if (
      !liveBaseline ||
      String(liveBaseline.textHash || "").toLowerCase() !==
        String(previousSnapshot.textHash || "").toLowerCase() ||
      String(liveBaseline.capturedAt || "") !== String(previousSnapshot.capturedAt || "")
    ) {
      return false;
    }

    const dedupeKey = buildPolicyChangeDedupeKey(snapshotKey, changeAnalysis, currentSnapshot);
    const notifiedChanges = sanitizeNotificationDedupe(
      stored[NOTIFIED_POLICY_CHANGES_KEY]
    );
    if (notifiedChanges[snapshotKey] === dedupeKey) return false;

    const notification = buildPolicyChangeNotification(currentSnapshot, changeAnalysis, {
      t,
      riskTitle,
      sectionLabel: policySectionTitle
    });
    await chrome.notifications.create(`policy-change:${hashText(snapshotKey)}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon.png"),
      title: notification.title,
      message: notification.message,
      priority: 2
    });

    notifiedChanges[snapshotKey] = dedupeKey;
    await chrome.storage.local.set({ [NOTIFIED_POLICY_CHANGES_KEY]: notifiedChanges });
    return true;
  });
}
