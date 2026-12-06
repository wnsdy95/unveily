import {
  applyI18n,
  applyI18nWithoutStorage,
  getLocalePreference,
  setLocalePreference,
  t
} from "./i18n.js";
import { loadConsentAutoReject, saveConsentAutoReject } from "./observationSettings.js";
import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";
import { recordReducedMotion, reducedMotionQuery } from "./motionPreference.js";

// The page opened on first install: how to use unveily and what it looks at.
// It reads the language choice and the cookie-refusal switch, and writes the
// reduce-motion setting and that switch, after the same storage gate as the popup and the settings page.
const languageSelect = document.querySelector("#uiLanguageSelect");
const settingsButton = document.querySelector("#openSettingsButton");
const statusEl = document.querySelector("#status");
const consentAutoRejectToggle = document.querySelector("#consentAutoReject");

const LOCALE_PREFERENCES = new Set(["auto", "ko", "en"]);

async function openSettings() {
  try {
    await chrome.runtime.openOptionsPage();
    statusEl.textContent = "";
  } catch {
    statusEl.textContent = t("statusSettingsOpenFailed");
  }
}

async function handleLanguageChange(event) {
  const selected = LOCALE_PREFERENCES.has(event.target.value) ? event.target.value : "auto";
  await setLocalePreference(selected);
  await applyI18n();
  statusEl.textContent = "";
}

async function handleConsentAutoRejectChange() {
  const enabled = consentAutoRejectToggle.checked === true;
  consentAutoRejectToggle.disabled = true;
  try {
    await saveConsentAutoReject(enabled);
    statusEl.textContent = "";
  } catch {
    consentAutoRejectToggle.checked = !enabled;
    statusEl.textContent = t("statusConsentAutoRejectFailed");
  }
  consentAutoRejectToggle.disabled = false;
}

// Off and unavailable until the saved choice is read.
async function loadConsentAutoRejectControl() {
  try {
    consentAutoRejectToggle.checked = await loadConsentAutoReject();
    consentAutoRejectToggle.disabled = false;
    consentAutoRejectToggle.addEventListener("change", handleConsentAutoRejectChange);
  } catch {
    // Left off when the saved choice can't be read safely.
  }
}

async function startWelcome() {
  languageSelect.disabled = true;
  consentAutoRejectToggle.disabled = true;
  settingsButton.addEventListener("click", openSettings);
  if (!(await ensureTrustedLocalStorage())) {
    applyI18nWithoutStorage();
    return;
  }
  // The worker can't read media queries; it animates the toolbar icon only
  // when this setting allows motion.
  recordReducedMotion(chrome.storage.local, reducedMotionQuery(globalThis));
  await applyI18n();
  const saved = await getLocalePreference();
  languageSelect.value = LOCALE_PREFERENCES.has(saved) ? saved : "auto";
  languageSelect.disabled = false;
  languageSelect.addEventListener("change", handleLanguageChange);
  await loadConsentAutoRejectControl();
}

startWelcome();
