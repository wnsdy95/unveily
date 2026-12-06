import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { rankDocumentLinks } from "../src/documentLinks.js";
import { buildVerdict, levelScore } from "../src/verdict.js";
import { applyConsentPlatformChoice, probeConsentPlatforms } from "../src/consentPlatforms.js";
import {
  renderActions,
  renderArea,
  renderLoading,
  renderMessage,
  renderMoreMenu,
  renderVerdict,
  safeDocumentUrl,
  verdictMascotState
} from "../src/popupView.js";

const popupSource = await readFile(new URL("../src/popup.js", import.meta.url), "utf8");
const optionsSource = await readFile(new URL("../src/options.js", import.meta.url), "utf8");

class MockClassList {
  constructor() {
    this.values = new Set();
  }

  toggle(name, force) {
    if (force) this.values.add(name);
    else this.values.delete(name);
  }
}

class MockElement {
  constructor(id = "", options = {}) {
    this.id = id;
    this.dataset = { ...(options.dataset || {}) };
    this.hidden = Boolean(options.hidden);
    this.disabled = false;
    this.checked = options.checked ?? false;
    this.value = options.value || "";
    this.textContent = "";
    this.innerHTML = "";
    this.type = options.type || "";
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = new MockClassList();
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  listenerCount(type) {
    return this.listeners.get(type)?.length || 0;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  focus() {}

  reset() {}

  closest() {
    return null;
  }
}

function createDocument(ids, { modeButtons = [], controls = [], sectionInputs = [] } = {}) {
  const elements = new Map(ids.map((id) => [id, new MockElement(id)]));
  const title = new MockElement("title", { dataset: { i18n: "appName" } });
  const documentElement = new MockElement("documentElement");
  return {
    elements,
    document: {
      documentElement,
      title: "",
      querySelector(selector) {
        if (selector === "title") return title;
        if (selector.startsWith("#")) return elements.get(selector.slice(1)) || null;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === ".mode-button") return modeButtons;
        if (selector === "input, textarea, select, button") return controls;
        if (selector === "input[name='section']" || selector === "input[name='section']:checked") {
          return selector.endsWith(":checked")
            ? sectionInputs.filter((input) => input.checked)
            : sectionInputs;
        }
        return [];
      },
      createElement() {
        return new MockElement();
      }
    }
  };
}

function localStorageFailureHarness() {
  const operations = [];
  const local = {
    async setAccessLevel(details) {
      operations.push(["setAccessLevel", structuredClone(details)]);
      throw new Error("access-level unavailable");
    },
    async get(keys) {
      operations.push(["get", structuredClone(keys)]);
      return {};
    },
    async set(values) {
      operations.push(["set", structuredClone(values)]);
    }
  };
  return { local, operations };
}

function sourceAfterImports(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `entrypoint marker ${marker} should exist`);
  return source.slice(start);
}

function translated(key, substitutions = []) {
  return `${key}${substitutions.length ? `:${substitutions.join(",")}` : ""}`;
}

test("popup and options import the shared storage gate and no-storage i18n path", () => {
  for (const source of [popupSource, optionsSource]) {
    assert.match(
      source,
      /import \{ ensureTrustedLocalStorage \} from "\.\/trustedLocalStorage\.js";/
    );
    assert.match(source, /applyI18nWithoutStorage/);
  }
});

test("popup fails closed before local reads while keeping value-free analysis available", async () => {
  const popupIds = [
    "siteHost",
    "verdict",
    "areas",
    "actions",
    "moreMenuButton",
    "moreMenu",
    "settingsButton",
    "pastePanel",
    "policyText",
    "status",
    "storageIsolationWarning"
  ];
  const { elements, document } = createDocument(popupIds);
  elements.get("moreMenu").hidden = true;
  elements.get("pastePanel").hidden = true;
  elements.get("storageIsolationWarning").hidden = true;

  const { local, operations } = localStorageFailureHarness();
  const state = {
    noStorageI18nCalls: 0,
    customRuleLoads: 0,
    customRulesPassed: null,
    runtimeMessages: [],
    pageMessageOptions: [],
    pageMessageTypes: []
  };
  let finishAnalysis;
  const analysisFinished = new Promise((resolve) => {
    finishAnalysis = resolve;
  });
  const tab = {
    id: 7,
    windowId: 3,
    url: "https://example.com/privacy",
    title: "Privacy",
    status: "complete"
  };
  const pageResponse = {
    title: "Privacy",
    url: tab.url,
    text: "ordinary page text",
    lang: "en",
    forms: { fields: [] },
    storage: { localStorageKeys: [], sessionStorageKeys: [] },
    consent: { containers: [] },
    jurisdictionSignals: { host: "example.com" }
  };
  const sandbox = {
    AbortController,
    Blob,
    Date,
    Intl,
    Map,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    URL,
    WeakMap,
    console,
    document,
    globalThis: null,
    navigator: { language: "en", languages: ["en"] },
    window: {
      clearTimeout,
      setTimeout,
      URL
    },
    chrome: {
      i18n: { getUILanguage: () => "en", getMessage: () => "" },
      storage: { local },
      runtime: {
        lastError: null,
        async sendMessage(message) {
          state.runtimeMessages.push(structuredClone(message));
          if (message.type === "GET_NETWORK_ACTIVITY") {
            return {
              ok: true,
              observationEnabled: true,
              requests: [{ url: "https://example.com/app.js", host: "example.com", timeStamp: 1 }],
              cookies: [],
              snapshots: []
            };
          }
          return { ok: true };
        }
      },
      tabs: {
        async query() {
          return [{ ...tab }];
        },
        async get() {
          return { ...tab };
        },
        sendMessage(_tabId, message, options, callback) {
          state.pageMessageOptions.push(structuredClone(options));
          state.pageMessageTypes.push(message.type);
          if (message.type === "GET_PAGE_TEXT") callback(pageResponse);
          else callback?.({ ok: true });
        }
      },
      webNavigation: {
        async getFrame() {
          return { frameId: 0, documentId: "document-7", url: tab.url };
        }
      },
      scripting: {
        async executeScript() {}
      }
    },
    async ensureTrustedLocalStorage(storageArea = local) {
      try {
        await storageArea.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
        return true;
      } catch {
        return false;
      }
    },
    async applyI18n() {
      await local.get("locale");
    },
    applyI18nWithoutStorage() {
      state.noStorageI18nCalls += 1;
    },
    async getLocalePreference() {
      await local.get("locale");
      return "auto";
    },
    async setLocalePreference(value) {
      await local.set({ locale: value });
    },
    t: translated,
    analyzerText: translated,
    async loadCustomVendorRules() {
      state.customRuleLoads += 1;
      await local.get("customRules");
      return [{ id: "persisted-rule" }];
    },
    async deletePolicySnapshot() {
      await local.set({ deleted: true });
      return true;
    },
    normalizePolicyUrl: () => "",
    documentUrlFingerprint: () => "0".repeat(32),
    sanitizeNetworkUrl: () => ({ url: "https://example.com/:segment" }),
    rankDocumentLinks,
    analyzePolicy: () => ({ ok: false, status: "not_policy", message: "not policy", level: "unknown", score: null }),
    analyzeObservationDelta: () => ({ hasSnapshot: false, findings: [] }),
    adCookieCompanyCount: () => 0,
    adCookieDomains: () => [],
    cookieBlockSite: () => "",
    analyzeBehavior(input) {
      state.customRulesPassed = structuredClone(input.customVendorRules);
      finishAnalysis();
      return { level: "low", jurisdiction: "other", facts: {}, findings: [], consent: {} };
    },
    buildVerdict,
    levelScore,
    renderActions,
    renderArea,
    renderLoading,
    renderMessage,
    renderMoreMenu,
    renderVerdict,
    safeDocumentUrl,
    verdictMascotState,
    applyConsentPlatformChoice,
    probeConsentPlatforms,
    buildReportPayload: () => ({}),
    buildJsonReport: () => "",
    buildMarkdownReport: () => "",
    buildReportFileName: () => "report.txt",
    downloadTextFile() {}
  };
  sandbox.globalThis = sandbox;

  const startup = vm.runInNewContext(sourceAfterImports(popupSource, "let analysisGeneration"), sandbox, {
    filename: "popup-storage-gate-runtime.js"
  });
  await startup;
  await analysisFinished;

  assert.deepEqual(operations, [
    ["setAccessLevel", { accessLevel: "TRUSTED_CONTEXTS" }]
  ]);
  assert.equal(state.noStorageI18nCalls, 1);
  assert.equal(state.customRuleLoads, 0);
  assert.deepEqual(state.customRulesPassed, []);
  // The page read and the cookie-choices read, both bound to the captured document.
  assert.deepEqual(state.pageMessageTypes, ["GET_PAGE_TEXT", "GET_CONSENT_OPTIONS"]);
  assert.deepEqual(state.pageMessageOptions, [{ documentId: "document-7" }, { documentId: "document-7" }]);
  assert.equal(elements.get("storageIsolationWarning").hidden, false);
  assert.match(elements.get("verdict").innerHTML, /data-level="low"/, "the value-free verdict still renders");

  // Tools that read or write stored data are rendered disabled ...
  const menu = elements.get("moreMenu").innerHTML;
  for (const action of ["watch-policy", "stop-watching", "check-policies", "save-baseline", "reset-observation"]) {
    assert.match(menu, new RegExp(`<button[^>]*data-action="${action}"[^>]*disabled`), `${action} should stay disabled`);
  }
  assert.match(menu, /<select[^>]*data-action="language"[^>]*disabled/);
  assert.doesNotMatch(menu, /<button[^>]*data-action="paste"[^>]*disabled/);

  // ... and do nothing even if a click reaches them.
  const messagesBefore = state.runtimeMessages.length;
  const menuElement = elements.get("moreMenu");
  for (const action of ["watch-policy", "stop-watching", "check-policies", "save-baseline", "reset-observation"]) {
    for (const listener of menuElement.listeners.get("click") || []) {
      await listener({ target: { closest: () => ({ dataset: { action }, disabled: false }) } });
    }
  }
  for (const listener of menuElement.listeners.get("change") || []) {
    await listener({ target: { closest: () => ({ dataset: { action: "language" }, value: "en", disabled: false }) } });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.runtimeMessages.length, messagesBefore);
  assert.deepEqual(operations, [
    ["setAccessLevel", { accessLevel: "TRUSTED_CONTEXTS" }]
  ]);
  assert.equal(
    state.runtimeMessages.some((message) =>
      [
        "GET_COMPANION_OVERLAY_PREFERENCE",
        "SET_COMPANION_OVERLAY_PREFERENCE",
        // The blocked-site list lives in local storage too.
        "GET_COOKIE_BLOCK_STATE",
        "BLOCK_AD_COOKIES",
        "UNBLOCK_AD_COOKIES"
      ].includes(message.type)
    ),
    false
  );
});

test("options fails closed before local reads and leaves every form control inert", async () => {
  const optionIds = [
    "ruleForm",
    "ruleId",
    "vendor",
    "patterns",
    "category",
    "risk",
    "ruleList",
    "snapshotList",
    "status",
    "cancelEditButton",
    "uiLanguageSelect",
    "observationEnabled",
    "excludedOrigins",
    "saveObservationSettingsButton",
    "companionOverlayEnabled",
    "consentAutoReject",
    "cookieBlockAuto",
    "cookieBlockList",
    "cookieBlockClearAll",
    "cookieBlockReleasePermission",
    "checkPoliciesButton",
    "siteAuditLink"
  ];
  const sectionInputs = ["processors", "purpose", "security"].map(
    (value) => new MockElement(`section-${value}`, { value, checked: true, type: "checkbox" })
  );
  const { elements, document } = createDocument(optionIds, { sectionInputs });
  elements.get("observationEnabled").checked = true;
  elements.get("excludedOrigins").value = "https://sensitive.example";
  const submitButton = new MockElement("ruleSubmit", { type: "submit" });
  const controls = [
    elements.get("ruleId"),
    elements.get("vendor"),
    elements.get("patterns"),
    elements.get("category"),
    elements.get("risk"),
    ...sectionInputs,
    submitButton,
    elements.get("cancelEditButton"),
    elements.get("uiLanguageSelect"),
    elements.get("observationEnabled"),
    elements.get("excludedOrigins"),
    elements.get("saveObservationSettingsButton"),
    elements.get("companionOverlayEnabled"),
    elements.get("consentAutoReject"),
    elements.get("cookieBlockAuto"),
    elements.get("cookieBlockClearAll"),
    elements.get("cookieBlockReleasePermission"),
    elements.get("checkPoliciesButton")
  ];
  const originalQuerySelectorAll = document.querySelectorAll;
  document.querySelectorAll = (selector) => {
    if (selector === "input, textarea, select, button") return controls;
    return originalQuerySelectorAll.call(document, selector);
  };

  const { local, operations } = localStorageFailureHarness();
  const state = { noStorageI18nCalls: 0 };
  const sandbox = {
    Date,
    Intl,
    Map,
    Number,
    Object,
    Promise,
    Set,
    String,
    URL,
    console,
    document,
    globalThis: null,
    confirm: () => false,
    chrome: {
      i18n: { getUILanguage: () => "en", getMessage: () => "" },
      storage: { local }
    },
    async ensureTrustedLocalStorage(storageArea = local) {
      try {
        await storageArea.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
        return true;
      } catch {
        return false;
      }
    },
    async applyI18n() {
      await local.get("locale");
    },
    applyI18nWithoutStorage() {
      state.noStorageI18nCalls += 1;
    },
    async getLocalePreference() {
      await local.get("locale");
      return "auto";
    },
    async setLocalePreference(value) {
      await local.set({ locale: value });
    },
    t: translated,
    localeCode: () => "en",
    async loadCustomVendorRules() {
      await local.get("customRules");
      return [];
    },
    async saveCustomVendorRules() {
      await local.set({ customRules: [] });
      return [];
    },
    normalizeCustomVendorRule: () => ({}),
    isValidCustomVendorRule: () => false,
    async loadPolicySnapshots() {
      await local.get("policySnapshots");
      return {};
    },
    async loadPolicyCheckHealth() {
      await local.get("policyCheckHealth");
      return {};
    },
    async deletePolicySnapshot() {
      await local.set({ deleted: true });
      return true;
    },
    async loadObservationSettings() {
      await local.get("observationSettings");
      return { enabled: true, excludedOrigins: [] };
    },
    async saveObservationSettings() {
      await local.set({ observationSettings: {} });
      return { enabled: true, excludedOrigins: [] };
    },
    validateObservationSettingsInput: () => ({ ok: true, settings: {} }),
    OBSERVATION_SETTINGS_VALIDATION_ERRORS: {
      TOO_MANY_EXCLUDED_ORIGINS: "too_many"
    }
  };
  sandbox.globalThis = sandbox;

  const startup = vm.runInNewContext(sourceAfterImports(optionsSource, "const ruleForm"), sandbox, {
    filename: "options-storage-gate-runtime.js"
  });
  await startup;

  assert.deepEqual(operations, [
    ["setAccessLevel", { accessLevel: "TRUSTED_CONTEXTS" }]
  ]);
  assert.equal(state.noStorageI18nCalls, 1);
  assert.equal(elements.get("status").textContent, "statusStorageIsolationUnavailable");
  assert.equal(elements.get("status").classList.values.has("error"), true);
  assert.equal(elements.get("observationEnabled").checked, false);
  assert.equal(elements.get("excludedOrigins").value, "");
  for (const control of controls) assert.equal(control.disabled, true, `${control.id} should be disabled`);
  assert.equal(elements.get("ruleForm").listenerCount("submit"), 0);
  assert.equal(elements.get("ruleList").listenerCount("click"), 0);
  assert.equal(elements.get("snapshotList").listenerCount("click"), 0);
  assert.equal(elements.get("cancelEditButton").listenerCount("click"), 0);
  assert.equal(elements.get("uiLanguageSelect").listenerCount("change"), 0);
  assert.equal(elements.get("saveObservationSettingsButton").listenerCount("click"), 0);
  assert.equal(elements.get("observationEnabled").listenerCount("change"), 0);
  assert.equal(elements.get("companionOverlayEnabled").listenerCount("change"), 0);
  assert.equal(elements.get("companionOverlayEnabled").checked, false);
  assert.equal(elements.get("consentAutoReject").listenerCount("change"), 0);
  assert.equal(elements.get("consentAutoReject").checked, false);
  // The blocked-site list and its switch live in local storage too.
  assert.equal(elements.get("cookieBlockAuto").listenerCount("change"), 0);
  assert.equal(elements.get("cookieBlockAuto").checked, false);
  assert.equal(elements.get("cookieBlockList").listenerCount("click"), 0);
  assert.equal(elements.get("cookieBlockClearAll").listenerCount("click"), 0);
  assert.equal(elements.get("cookieBlockClearAll").hidden, true);
  assert.equal(elements.get("cookieBlockReleasePermission").listenerCount("click"), 0);
  assert.equal(elements.get("cookieBlockReleasePermission").hidden, true);
  assert.equal(elements.get("checkPoliciesButton").listenerCount("click"), 0);
  // The site-operator link needs no stored data and still follows the language.
  assert.equal(elements.get("siteAuditLink").getAttribute("href"), "https://unveily-audit-trial.onrender.com/?hl=en");
});
