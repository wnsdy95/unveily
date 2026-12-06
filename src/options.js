import {
  loadCustomVendorRules,
  normalizeCustomVendorRule,
  saveCustomVendorRules,
  isValidCustomVendorRule
} from "./customRulesStorage.js";
import {
  POLICY_RULES_VERSION,
  deletePolicySnapshot,
  loadPolicyCheckHealth,
  loadPolicySnapshots
} from "./policySnapshots.js";
import {
  COOKIE_BLOCK_AUTO_KEY,
  loadConsentAutoReject,
  loadCookieBlockAuto,
  loadObservationSettings,
  saveConsentAutoReject,
  saveCookieBlockAuto,
  OBSERVATION_SETTINGS_VALIDATION_ERRORS,
  saveObservationSettings,
  validateObservationSettingsInput
} from "./observationSettings.js";
import { COOKIE_BLOCK_RULES_KEY, MAX_COOKIE_BLOCK_SITES } from "./cookieBlocks.js";
import {
  applyI18n,
  applyI18nWithoutStorage,
  formatDateTime,
  getLocalePreference,
  localeCode,
  setLocalePreference,
  t
} from "./i18n.js";
import { vendorCategoryLabelKey, vendorRoleLabelKey } from "./vendorRules.js";
import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";
import { recordReducedMotion, reducedMotionQuery } from "./motionPreference.js";

const ruleForm = document.querySelector("#ruleForm");
const ruleId = document.querySelector("#ruleId");
const vendor = document.querySelector("#vendor");
const patterns = document.querySelector("#patterns");
const category = document.querySelector("#category");
const risk = document.querySelector("#risk");
const ruleList = document.querySelector("#ruleList");
const snapshotList = document.querySelector("#snapshotList");
const statusEl = document.querySelector("#status");
const cancelEditButton = document.querySelector("#cancelEditButton");
const languageSelect = document.querySelector("#uiLanguageSelect");
const observationEnabled = document.querySelector("#observationEnabled");
const excludedOrigins = document.querySelector("#excludedOrigins");
const saveObservationSettingsButton = document.querySelector("#saveObservationSettingsButton");
const overlayToggle = document.querySelector("#companionOverlayEnabled");
const consentAutoRejectToggle = document.querySelector("#consentAutoReject");
const cookieBlockAutoToggle = document.querySelector("#cookieBlockAuto");
const cookieBlockList = document.querySelector("#cookieBlockList");
const cookieBlockClearAllButton = document.querySelector("#cookieBlockClearAll");
const cookieBlockReleaseButton = document.querySelector("#cookieBlockReleasePermission");
const checkPoliciesButton = document.querySelector("#checkPoliciesButton");
const siteAuditLink = document.querySelector("#siteAuditLink");

let rules = [];
let snapshots = {};
let policyCheckHealth = {};
// The watching settings last saved, so flipping the switch never saves an
// unfinished edit of the excluded-site list.
let savedObservationSettings = { enabled: true, excludedOrigins: [] };
let overlayBusy = false;
let consentAutoRejectBusy = false;
let cookieBlockAutoBusy = false;
// The worker's list of blocked sites, newest first; null when it can't be read.
let cookieBlockSites = [];
let cookieBlockListGeneration = 0;

const RISK_LEVELS = new Set(["low", "medium", "high", "unknown"]);
// Policy sections a custom rule can expect, named by this page's own labels.
const SECTION_LABEL_KEYS = {
  processors: "processors",
  purpose: "purpose",
  security: "security",
  cookies_tracking: "cookiesTracking",
  third_party: "thirdParty",
  overseas_transfer: "overseasTransfer"
};

// Who blocked a site's ad-company cookies: the user's press, or automatic mode.
const COOKIE_BLOCK_VIA_LABEL_KEYS = {
  button: "settingsCookieBlockVia_button",
  auto: "settingsCookieBlockVia_auto"
};
// Chrome's optional permission behind the block (design 2026-12-06 §4).
const CONTENT_SETTINGS_PERMISSION = Object.freeze({ permissions: ["contentSettings"] });
const MAX_SITE_CHARS = 253;

const POLICY_HEALTH_ERROR_MESSAGE_KEYS = {
  network: "policyCheckErrorNetwork",
  timeout: "policyCheckErrorTimeout",
  http_status: "policyCheckErrorHttpStatus",
  redirect: "policyCheckErrorRedirect",
  content_type: "policyCheckErrorContentType",
  response_too_large: "policyCheckErrorResponseTooLarge",
  invalid_url: "policyCheckErrorInvalidUrl",
  not_policy: "policyCheckErrorNotPolicy",
  unknown: "policyCheckErrorUnknown"
};

// The self-serve site audit for site operators, in this page's language.
// Nothing is added to these addresses.
const SITE_AUDIT_URLS = Object.freeze({
  ko: "https://unveily-audit-trial.onrender.com/",
  en: "https://unveily-audit-trial.onrender.com/?hl=en"
});

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function setOptionsControlsEnabled(enabled) {
  document.querySelectorAll("input, textarea, select, button").forEach((control) => {
    control.disabled = !enabled;
  });
}

function updateSiteAuditLink() {
  siteAuditLink.setAttribute("href", SITE_AUDIT_URLS[localeCode()] || SITE_AUDIT_URLS.ko);
}

function getSelectedSections() {
  return Array.from(document.querySelectorAll("input[name='section']:checked")).map((input) => input.value);
}

function setSelectedSections(sections) {
  document.querySelectorAll("input[name='section']").forEach((input) => {
    input.checked = sections.includes(input.value);
  });
}

function resetForm() {
  ruleForm.reset();
  ruleId.value = "";
  setSelectedSections(["processors", "purpose", "security"]);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function sectionNames(sections) {
  return sections.map((section) => (SECTION_LABEL_KEYS[section] ? t(SECTION_LABEL_KEYS[section]) : "")).filter(Boolean).join(", ");
}

// --- Companies you added ------------------------------------------------------

function renderRules() {
  if (rules.length === 0) {
    ruleList.innerHTML = `<p class="empty">${escapeHtml(t("noSavedRules"))}</p>`;
    return;
  }

  ruleList.innerHTML = rules
    .map(
      (rule) => `
        <article class="item">
          <div class="item-text">
            <strong>${escapeHtml(rule.vendor)}</strong>
            <p>${escapeHtml(rule.patterns.join(", "))}</p>
            <span>${escapeHtml(t(vendorCategoryLabelKey(rule.category)))} · ${escapeHtml(t(vendorRoleLabelKey(rule.risk)))}</span>
            <span>${escapeHtml(t("requiredPolicySections"))}: ${escapeHtml(sectionNames(rule.expectedPolicySections))}</span>
          </div>
          <div class="item-actions">
            <button type="button" data-action="edit" data-id="${escapeHtml(rule.id)}" class="button secondary small">${escapeHtml(t("edit"))}</button>
            <button type="button" data-action="delete" data-id="${escapeHtml(rule.id)}" class="button secondary small danger">${escapeHtml(t("delete"))}</button>
          </div>
        </article>
      `
    )
    .join("");
}

async function loadRules() {
  rules = await loadCustomVendorRules();
  renderRules();
}

// --- Watched policies ---------------------------------------------------------

// Words for a saved level: 낮음 / 주의 / 높음 / 판단 보류, never the raw value.
function riskLevelText(level) {
  return RISK_LEVELS.has(level) ? t(`verdictLevel_${level}`) : t("notAvailable");
}

// A level saved under older rules is not today's verdict (0.1.0 called nearly
// every document high): "not enough information" until the next check
// re-reads the document and replaces it.
function snapshotLevelText(snapshot) {
  const version = snapshot?.rulesVersion;
  const current = Number.isSafeInteger(version) && version >= POLICY_RULES_VERSION;
  return current ? riskLevelText(snapshot.riskSummary?.level) : riskLevelText("unknown");
}

function siteName(snapshot) {
  try {
    return new URL(snapshot.url || snapshot.origin).hostname;
  } catch {
    return snapshot.origin || "";
  }
}

function policyCheckStatus(snapshot) {
  const health = policyCheckHealth[snapshot.key];
  if (!health) return { error: false, text: t("policyCheckNeverAttempted") };
  if (health.consecutiveFailures > 0) {
    const errorMessageKey = POLICY_HEALTH_ERROR_MESSAGE_KEYS[health.errorCategory] || "policyCheckErrorUnknown";
    const attemptedAt = formatDateTime(health.lastAttemptAt);
    // "2번 연속" / "2 times in a row" only when there is more than one.
    return {
      error: true,
      text:
        health.consecutiveFailures === 1
          ? t("policyCheckLastFailedOnce", [attemptedAt, t(errorMessageKey)])
          : t("policyCheckLastFailed", [attemptedAt, health.consecutiveFailures, t(errorMessageKey)])
    };
  }
  return {
    error: false,
    text: t("policyCheckLastSucceeded", [formatDateTime(health.lastSuccessAt || health.lastAttemptAt)])
  };
}

function renderSnapshots() {
  const items = Object.values(snapshots);
  checkPoliciesButton.hidden = items.length === 0;
  if (items.length === 0) {
    snapshotList.innerHTML = `<p class="empty">${escapeHtml(t("noSavedSnapshots"))}</p>`;
    return;
  }

  snapshotList.innerHTML = items
    .sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)))
    .map((snapshot) => {
      const checkStatus = policyCheckStatus(snapshot);
      return `
        <article class="item">
          <div class="item-text">
            <strong>${escapeHtml(siteName(snapshot))}</strong>
            <p>${escapeHtml(snapshot.title || snapshot.url)}</p>
            <code class="snapshot-url" title="${escapeHtml(snapshot.url || "")}">${escapeHtml(snapshot.url || "")}</code>
            <span>${escapeHtml(t("settingsWatchedSaved", [formatDateTime(snapshot.capturedAt), snapshotLevelText(snapshot)]))}</span>
            <span class="snapshot-health${checkStatus.error ? " error" : ""}">${escapeHtml(checkStatus.text)}</span>
          </div>
          <div class="item-actions">
            <button type="button" data-action="delete-snapshot" data-key="${escapeHtml(snapshot.key || snapshot.origin)}" class="button secondary small danger">${escapeHtml(t("settingsWatchedStop"))}</button>
          </div>
        </article>
      `;
    })
    .join("");
}

async function loadSnapshots() {
  [snapshots, policyCheckHealth] = await Promise.all([
    loadPolicySnapshots(),
    loadPolicyCheckHealth()
  ]);
  renderSnapshots();
}

async function checkWatchedPoliciesNow() {
  checkPoliciesButton.disabled = true;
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
  checkPoliciesButton.disabled = false;
  try {
    await loadSnapshots();
  } catch {
    // The list keeps what it showed; the status already says how the check went.
  }
}

async function handleSnapshotListClick(event) {
  const button = event.target.closest("button[data-action='delete-snapshot']");
  if (!button) return;

  if (!globalThis.confirm(t("confirmDeleteSnapshot"))) return;
  try {
    const deleted = await deletePolicySnapshot(button.dataset.key);
    await loadSnapshots();
    setStatus(t(deleted ? "statusWatchStopped" : "statusWatchStopFailed"), !deleted);
  } catch {
    setStatus(t("statusStorageFailed"), true);
  }
}

// --- Language -----------------------------------------------------------------

async function handleLanguageChange(event) {
  await setLocalePreference(event.target.value);
  await applyI18n();
  updateSiteAuditLink();
  renderRules();
  renderSnapshots();
  renderCookieBlockList();
  setStatus(t("statusLanguageUpdated"));
}

// --- Watching site activity ---------------------------------------------------

// A saved site is shown the way the hint asks for it ("bank.example.com"):
// an https site without a port loses its "https://"; http sites and ports
// keep the form that saves back to the same site.
function excludedSiteText(origin) {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && !url.port ? url.host : origin;
  } catch {
    return origin;
  }
}

function showExcludedSites(origins) {
  excludedOrigins.value = origins.map(excludedSiteText).join("\n");
}

async function loadObservationControls() {
  savedObservationSettings = await loadObservationSettings();
  observationEnabled.checked = savedObservationSettings.enabled;
  showExcludedSites(savedObservationSettings.excludedOrigins);
}

// The switch takes effect at once, with the excluded sites last saved.
async function handleObservationToggle() {
  const enabled = observationEnabled.checked === true;
  try {
    savedObservationSettings = await saveObservationSettings({
      enabled,
      excludedOrigins: savedObservationSettings.excludedOrigins
    });
    setStatus(t(enabled ? "statusWatchOn" : "statusWatchOff"));
  } catch {
    observationEnabled.checked = !enabled;
    setStatus(t("statusStorageFailed"), true);
  }
}

async function persistObservationControls() {
  const validation = validateObservationSettingsInput({
    enabled: observationEnabled.checked,
    excludedOrigins: excludedOrigins.value.split(/[\n,]+/)
  });
  if (!validation.ok) {
    const messageKey =
      validation.error ===
      OBSERVATION_SETTINGS_VALIDATION_ERRORS.TOO_MANY_EXCLUDED_ORIGINS
        ? "statusObservationOriginsTooMany"
        : "statusObservationOriginInvalid";
    setStatus(t(messageKey), true);
    return;
  }
  try {
    savedObservationSettings = await saveObservationSettings(validation.settings);
    showExcludedSites(savedObservationSettings.excludedOrigins);
    setStatus(t("statusObservationSettingsSaved"));
  } catch {
    setStatus(t("statusStorageFailed"), true);
  }
}

// --- Page badge -----------------------------------------------------------------

// Off and unavailable until the worker says what is saved.
async function loadOverlayPreference() {
  overlayToggle.checked = false;
  overlayToggle.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" });
    if (response?.ok !== true || typeof response.enabled !== "boolean") return;
    overlayToggle.checked = response.enabled;
    overlayToggle.disabled = false;
  } catch {
    // Left off when the saved preference can't be read safely.
  }
}

async function handleOverlayChange() {
  if (overlayBusy) return;
  const enabled = overlayToggle.checked === true;
  overlayBusy = true;
  overlayToggle.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "SET_COMPANION_OVERLAY_PREFERENCE",
      enabled
    });
    if (response?.ok !== true || response.enabled !== enabled) {
      throw new Error("invalid page badge preference response");
    }
    setStatus(t(enabled ? "statusPageBadgeOn" : "statusPageBadgeOff"));
  } catch {
    overlayToggle.checked = !enabled;
    setStatus(t("statusPageBadgeFailed"), true);
  }
  overlayBusy = false;
  overlayToggle.disabled = false;
}

// --- Cookie choices ---------------------------------------------------------------

// Off and unavailable until the saved choice is read.
async function loadConsentAutoRejectControl() {
  consentAutoRejectToggle.checked = false;
  consentAutoRejectToggle.disabled = true;
  try {
    consentAutoRejectToggle.checked = await loadConsentAutoReject();
    consentAutoRejectToggle.disabled = false;
  } catch {
    // Left off when the saved choice can't be read safely.
  }
}

async function handleConsentAutoRejectChange() {
  if (consentAutoRejectBusy) return;
  const enabled = consentAutoRejectToggle.checked === true;
  consentAutoRejectBusy = true;
  consentAutoRejectToggle.disabled = true;
  try {
    await saveConsentAutoReject(enabled);
    setStatus(t(enabled ? "statusConsentAutoRejectOn" : "statusConsentAutoRejectOff"));
  } catch {
    consentAutoRejectToggle.checked = !enabled;
    setStatus(t("statusConsentAutoRejectFailed"), true);
  }
  consentAutoRejectBusy = false;
  consentAutoRejectToggle.disabled = false;
}

// --- Ad-cookie blocking (design 2026-12-06 §4) ------------------------------------

// Chrome shows its permission prompt only within the click, so this is
// called before anything in the click handler is awaited.
function requestContentSettingsPermission() {
  try {
    return Promise.resolve(chrome.permissions.request(CONTENT_SETTINGS_PERMISSION)).then(
      (granted) => granted === true,
      () => false
    );
  } catch {
    return Promise.resolve(false);
  }
}

async function hasContentSettingsPermission() {
  try {
    return (await chrome.permissions.contains(CONTENT_SETTINGS_PERMISSION)) === true;
  } catch {
    return false;
  }
}

// On only when saved on and Chrome still grants the permission; off and
// unavailable until both are read.
async function loadCookieBlockAutoControl() {
  cookieBlockAutoToggle.checked = false;
  cookieBlockAutoToggle.disabled = true;
  try {
    const [saved, permitted] = await Promise.all([loadCookieBlockAuto(), hasContentSettingsPermission()]);
    cookieBlockAutoToggle.checked = saved && permitted;
    cookieBlockAutoToggle.disabled = false;
  } catch {
    // Left off when the saved choice can't be read safely.
  }
}

// Turning it on asks Chrome for the permission first; refused, the switch
// goes back off. Turning it off asks nothing.
async function handleCookieBlockAutoChange() {
  if (cookieBlockAutoBusy) return;
  const enabled = cookieBlockAutoToggle.checked === true;
  const permitted = enabled ? requestContentSettingsPermission() : Promise.resolve(true);
  cookieBlockAutoBusy = true;
  cookieBlockAutoToggle.disabled = true;
  try {
    if (await permitted) {
      await saveCookieBlockAuto(enabled);
      setStatus(t(enabled ? "statusCookieBlockAutoOn" : "statusCookieBlockAutoOff"));
      if (enabled) await loadCookieBlockPermissionControl();
    } else {
      cookieBlockAutoToggle.checked = false;
      setStatus(t("cookieBlockNeedsPermission"), true);
    }
  } catch {
    cookieBlockAutoToggle.checked = !enabled;
    setStatus(t("statusCookieBlockAutoFailed"), true);
  }
  cookieBlockAutoBusy = false;
  cookieBlockAutoToggle.disabled = false;
}

// The worker's LIST_COOKIE_BLOCKS answer, kept only in its known shape.
function readCookieBlockSites(response) {
  if (response?.ok !== true || !Array.isArray(response.sites)) return null;
  return response.sites
    .slice(0, MAX_COOKIE_BLOCK_SITES)
    .filter((entry) => typeof entry?.site === "string" && entry.site.length > 0 && entry.site.length <= MAX_SITE_CHARS);
}

function cookieBlockRow(entry) {
  const count = Number.isInteger(entry.count) && entry.count > 0 ? entry.count : 1;
  const via = t(COOKIE_BLOCK_VIA_LABEL_KEYS[entry.via] || COOKIE_BLOCK_VIA_LABEL_KEYS.button);
  return `
        <article class="item">
          <div class="item-text">
            <strong>${escapeHtml(entry.site)}</strong>
            <span>${escapeHtml(t("settingsCookieBlockSiteDetail", [String(count), via, formatDateTime(entry.at)]))}</span>
          </div>
          <div class="item-actions">
            <button type="button" data-action="unblock-site" data-site="${escapeHtml(entry.site)}" aria-label="${escapeHtml(t("settingsCookieBlockRemoveLabel", [entry.site]))}" class="button secondary small">${escapeHtml(t("settingsCookieBlockRemove"))}</button>
          </div>
        </article>
      `;
}

function renderCookieBlockList() {
  cookieBlockClearAllButton.hidden = !(cookieBlockSites?.length > 0);
  if (!cookieBlockSites || cookieBlockSites.length === 0) {
    const key = cookieBlockSites ? "cookieBlockListEmpty" : "cookieBlockListFailed";
    cookieBlockList.innerHTML = `<p class="empty">${escapeHtml(t(key))}</p>`;
    return;
  }
  cookieBlockList.innerHTML = cookieBlockSites.map(cookieBlockRow).join("");
}

// Only the newest read is shown when reads overlap.
async function loadCookieBlockList() {
  const generation = ++cookieBlockListGeneration;
  let sites;
  try {
    sites = readCookieBlockSites(await chrome.runtime.sendMessage({ type: "LIST_COOKIE_BLOCKS" }));
  } catch {
    sites = null;
  }
  if (generation !== cookieBlockListGeneration) return;
  cookieBlockSites = sites;
  renderCookieBlockList();
}

async function handleCookieBlockListClick(event) {
  const button = event.target.closest("button[data-action='unblock-site']");
  if (!button) return;
  const site = button.dataset.site;
  button.disabled = true;
  let response = null;
  try {
    response = await chrome.runtime.sendMessage({ type: "UNBLOCK_AD_COOKIES", site });
  } catch {
    // Reported below.
  }
  if (response?.ok === true) setStatus(t("statusCookieBlockRemoved", [site]));
  else setStatus(t("cookieBlockUndoFailed"), true);
  await loadCookieBlockList();
}

async function handleCookieBlockClearAll() {
  if (!globalThis.confirm(t("confirmCookieBlockClearAll"))) return;
  cookieBlockClearAllButton.disabled = true;
  let response = null;
  try {
    response = await chrome.runtime.sendMessage({ type: "UNBLOCK_ALL_AD_COOKIES" });
  } catch {
    // Reported below.
  }
  if (response?.ok === true) setStatus(t("statusCookieBlockClearedAll"));
  else setStatus(t("cookieBlockUndoFailed"), true);
  cookieBlockClearAllButton.disabled = false;
  await loadCookieBlockList();
}

// Ruling R-FR3: Chrome's own pages may offer no way to take back an optional
// permission, so settings does, while it is granted. Automatic blocking is
// turned off first, so no automatic block lands in between (ruling R-FR7);
// then every block is lifted (Chrome's rules can only be cleared while the
// permission is held), and the permission is given back; the worker then
// forgets the list.
async function loadCookieBlockPermissionControl() {
  cookieBlockReleaseButton.hidden = !(await hasContentSettingsPermission());
}

async function handleCookieBlockReleasePermission() {
  if (!globalThis.confirm(t("confirmCookieBlockReleasePermission"))) return;
  cookieBlockReleaseButton.disabled = true;
  let released = false;
  try {
    await saveCookieBlockAuto(false);
    cookieBlockAutoToggle.checked = false;
    const cleared = await chrome.runtime.sendMessage({ type: "UNBLOCK_ALL_AD_COOKIES" });
    if (cleared?.ok === true) released = (await chrome.permissions.remove(CONTENT_SETTINGS_PERMISSION)) === true;
  } catch {
    released = false;
  }
  setStatus(t(released ? "statusCookieBlockPermissionReleased" : "statusCookieBlockPermissionReleaseFailed"), !released);
  cookieBlockReleaseButton.disabled = false;
  await loadCookieBlockPermissionControl();
  await loadCookieBlockList();
}

// A site blocked from the popup or automatically, or the switch turned off
// when Chrome's permission is taken back, shows here at once.
function handleStorageChanged(changes, areaName) {
  if (areaName !== "local" || !changes) return;
  if (changes[COOKIE_BLOCK_RULES_KEY]) void loadCookieBlockList();
  if (changes[COOKIE_BLOCK_AUTO_KEY] && !cookieBlockAutoBusy) void loadCookieBlockAutoControl();
}

// --- Company rules ----------------------------------------------------------------

async function persistRules(nextRules) {
  rules = await saveCustomVendorRules(nextRules);
  renderRules();
}

async function handleRuleSubmit(event) {
  event.preventDefault();

  const normalized = normalizeCustomVendorRule({
    id: ruleId.value,
    vendor: vendor.value,
    patterns: patterns.value,
    category: category.value,
    risk: risk.value,
    expectedPolicySections: getSelectedSections()
  });

  if (!isValidCustomVendorRule(normalized)) {
    setStatus(t("statusRuleInvalid"), true);
    return;
  }

  const nextRules = [...rules];
  const index = nextRules.findIndex((rule) => rule.id === normalized.id);
  if (index >= 0) {
    nextRules[index] = normalized;
  } else {
    nextRules.push(normalized);
  }

  try {
    await persistRules(nextRules);
    resetForm();
    setStatus(t("statusRuleSaved"));
  } catch {
    setStatus(t("statusStorageFailed"), true);
  }
}

async function handleRuleListClick(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const selectedRule = rules.find((rule) => rule.id === button.dataset.id);
  if (!selectedRule) return;

  if (button.dataset.action === "delete") {
    if (!globalThis.confirm(t("confirmDeleteRule"))) return;
    try {
      await persistRules(rules.filter((rule) => rule.id !== selectedRule.id));
      setStatus(t("statusRuleDeleted"));
    } catch {
      setStatus(t("statusStorageFailed"), true);
    }
    return;
  }

  ruleId.value = selectedRule.id;
  vendor.value = selectedRule.vendor;
  patterns.value = selectedRule.patterns.join(", ");
  category.value = selectedRule.category;
  risk.value = selectedRule.risk;
  setSelectedSections(selectedRule.expectedPolicySections);
  vendor.focus();
  setStatus(t("statusRuleLoaded"));
}

function handleCancelEdit() {
  resetForm();
  setStatus("");
}

// --- Start --------------------------------------------------------------------------

function bindOptionsEvents() {
  ruleForm.addEventListener("submit", handleRuleSubmit);
  ruleList.addEventListener("click", handleRuleListClick);
  snapshotList.addEventListener("click", handleSnapshotListClick);
  cancelEditButton.addEventListener("click", handleCancelEdit);
  languageSelect.addEventListener("change", handleLanguageChange);
  observationEnabled.addEventListener("change", handleObservationToggle);
  saveObservationSettingsButton.addEventListener("click", persistObservationControls);
  overlayToggle.addEventListener("change", handleOverlayChange);
  consentAutoRejectToggle.addEventListener("change", handleConsentAutoRejectChange);
  cookieBlockAutoToggle.addEventListener("change", handleCookieBlockAutoChange);
  cookieBlockList.addEventListener("click", handleCookieBlockListClick);
  cookieBlockClearAllButton.addEventListener("click", handleCookieBlockClearAll);
  cookieBlockReleaseButton.addEventListener("click", handleCookieBlockReleasePermission);
  // The permission granted from the popup, or taken back, shows here too.
  chrome.permissions?.onAdded?.addListener?.(() => void loadCookieBlockPermissionControl());
  chrome.permissions?.onRemoved?.addListener?.(() => void loadCookieBlockPermissionControl());
  checkPoliciesButton.addEventListener("click", checkWatchedPoliciesNow);
  chrome.storage.onChanged?.addListener?.(handleStorageChanged);
}

async function startOptions() {
  setOptionsControlsEnabled(false);
  const trustedLocalStorageAvailable = await ensureTrustedLocalStorage();
  if (!trustedLocalStorageAvailable) {
    applyI18nWithoutStorage();
    updateSiteAuditLink();
    observationEnabled.checked = false;
    excludedOrigins.value = "";
    overlayToggle.checked = false;
    consentAutoRejectToggle.checked = false;
    cookieBlockAutoToggle.checked = false;
    cookieBlockClearAllButton.hidden = true;
    cookieBlockReleaseButton.hidden = true;
    setStatus(t("statusStorageIsolationUnavailable"), true);
    return;
  }

  // The worker can't read media queries; it animates the toolbar icon only
  // when this setting allows motion.
  recordReducedMotion(chrome.storage.local, reducedMotionQuery(globalThis));
  try {
    await applyI18n();
    updateSiteAuditLink();
    languageSelect.value = await getLocalePreference();
    await loadObservationControls();
    await loadRules();
    await loadSnapshots();
    setOptionsControlsEnabled(true);
    bindOptionsEvents();
    await loadOverlayPreference();
    await loadConsentAutoRejectControl();
    await loadCookieBlockAutoControl();
    await loadCookieBlockPermissionControl();
    await loadCookieBlockList();
  } catch {
    setStatus(t("statusStorageFailed"), true);
  }
}

startOptions();
