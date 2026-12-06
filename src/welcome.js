import {
  applyI18n,
  applyI18nWithoutStorage,
  getLocalePreference,
  setLocalePreference,
  t
} from "./i18n.js";
import {
  loadConsentAutoReject,
  loadCookieBlockAuto,
  saveConsentAutoReject,
  saveCookieBlockAuto
} from "./observationSettings.js";
import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";
import { recordReducedMotion, reducedMotionQuery } from "./motionPreference.js";

// The page opened on first install: how to use unveily and what it looks at.
// It reads the language choice and the two cookie switches, and writes the
// reduce-motion setting and that switch, after the same storage gate as the popup and the settings page.
const languageSelect = document.querySelector("#uiLanguageSelect");
const settingsButton = document.querySelector("#openSettingsButton");
const statusEl = document.querySelector("#status");
const consentAutoRejectToggle = document.querySelector("#consentAutoReject");
const cookieBlockAutoToggle = document.querySelector("#cookieBlockAuto");
const CONTENT_SETTINGS_PERMISSION = Object.freeze({ permissions: ["contentSettings"] });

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

// Chrome shows its permission prompt only within the click, so this is
// called before anything in the change handler is awaited.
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

// Turning it on asks Chrome for the permission first; refused, the switch
// goes back off. Turning it off asks nothing.
async function handleCookieBlockAutoChange() {
  const enabled = cookieBlockAutoToggle.checked === true;
  const permitted = enabled ? requestContentSettingsPermission() : Promise.resolve(true);
  cookieBlockAutoToggle.disabled = true;
  try {
    if (await permitted) {
      await saveCookieBlockAuto(enabled);
      statusEl.textContent = "";
    } else {
      cookieBlockAutoToggle.checked = false;
      statusEl.textContent = t("cookieBlockNeedsPermission");
    }
  } catch {
    cookieBlockAutoToggle.checked = !enabled;
    statusEl.textContent = t("statusCookieBlockAutoFailed");
  }
  cookieBlockAutoToggle.disabled = false;
}

// On only when saved on and Chrome still grants the permission.
async function loadCookieBlockAutoControl() {
  try {
    const [saved, permitted] = await Promise.all([loadCookieBlockAuto(), hasContentSettingsPermission()]);
    cookieBlockAutoToggle.checked = saved && permitted;
    cookieBlockAutoToggle.disabled = false;
    cookieBlockAutoToggle.addEventListener("change", handleCookieBlockAutoChange);
  } catch {
    // Left off when the saved choice can't be read safely.
  }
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
  cookieBlockAutoToggle.disabled = true;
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
  await loadCookieBlockAutoControl();
}

startWelcome();
