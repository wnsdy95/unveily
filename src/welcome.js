import {
  applyI18n,
  applyI18nWithoutStorage,
  getLocalePreference,
  setLocalePreference,
  t
} from "./i18n.js";
import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";
import { recordReducedMotion, reducedMotionQuery } from "./motionPreference.js";

// The page opened on first install: how to use unveily and what it looks at.
// It reads only the language choice and writes only the reduce-motion
// setting, after the same storage gate as the popup and the settings page.
const languageSelect = document.querySelector("#uiLanguageSelect");
const settingsButton = document.querySelector("#openSettingsButton");
const statusEl = document.querySelector("#status");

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

async function startWelcome() {
  languageSelect.disabled = true;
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
}

startWelcome();
