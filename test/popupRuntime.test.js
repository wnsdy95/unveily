// Runs popup.js against a fake DOM and a fake chrome API, with the real
// analyzers, verdict, view and i18n modules bound to the names it imports:
// the page read, the network read, the site-document fetches, the language
// switch and the toolbar badge go through the code the extension runs.
//
// popup.js runs in a fresh vm context per test (its module state must start
// clean) rather than through import(): seven query-string copies of the module
// would each count as a separate file in the coverage totals.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

import { setLocalePreference } from "../src/i18n.js";
import { levelScore } from "../src/verdict.js";

const popupSource = await readFile(new URL("../src/popup.js", import.meta.url), "utf8");
const POPUP_BODY_MARKER = "let analysisGeneration = 0;";
const popupBody = popupSource.slice(popupSource.indexOf(POPUP_BODY_MARKER));
assert.ok(popupSource.includes(POPUP_BODY_MARKER), "popup.js state should start with the generation counter");

// Every name popup.js imports, bound to the real module export, parsed from
// its import statements so a new import cannot be left out of the harness.
const popupImports = {};
for (const [, names, file] of popupSource.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/([^"]+)";/g)) {
  const module = await import(`../src/${file}`);
  for (const name of names.split(",").map((part) => part.trim()).filter(Boolean)) {
    assert.ok(name in module, `${file} should export ${name}`);
    popupImports[name] = module[name];
  }
}
assert.ok(Object.keys(popupImports).length > 20, "popup.js imports should be parsed");

const PAGE_URL = "https://www.example.com/";
const PRIVACY_URL = "https://www.example.com/privacy";
const TERMS_URL = "https://www.example.com/terms";

const PRIVACY_TEXT = [
  "Privacy Policy. We collect your name, email address and device information to run the service.",
  "We use your browsing activity to show you personalized advertising and interest-based ads.",
  "You can access, correct or delete your personal information by contacting privacy@example.com.",
  "We keep account data for 30 days after you close your account, then delete it."
].join(" ");

const TERMS_TEXT = [
  "Terms of Service. By using the service you agree to these terms.",
  "You must be at least 14 years old to create an account. You are responsible for keeping your password safe.",
  "We may suspend your account if you seriously break these terms, after giving you notice and a chance to respond.",
  "Refunds are available within 7 days of purchase as described in the refund section of these terms.",
  "Disputes are handled by the court where you live under applicable consumer protection law."
].join(" ");

class FakeClassList {
  constructor() {
    this.values = new Set();
  }
  add(...names) {
    for (const name of names) this.values.add(name);
  }
  remove(...names) {
    for (const name of names) this.values.delete(name);
  }
  toggle(name, force) {
    const on = force === undefined ? !this.values.has(name) : Boolean(force);
    if (on) this.values.add(name);
    else this.values.delete(name);
    return on;
  }
  contains(name) {
    return this.values.has(name);
  }
}

class FakeElement {
  constructor(id = "") {
    this.id = id;
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.textContent = "";
    this.innerHTML = "";
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = new FakeClassList();
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  async dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) || []) {
      await listener({ target: this, preventDefault() {}, stopPropagation() {}, ...event });
    }
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  focus() {}
  contains(node) {
    return node === this;
  }
  closest() {
    return null;
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
}

// An element that a delegated listener finds through event.target.closest().
function control(dataset, extra = {}) {
  const element = { dataset, getAttribute: (name) => (name === "data-url" ? dataset.url ?? null : null), ...extra };
  return { closest: () => element, ...element };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function startPopup({
  locale = "ko",
  storageTrusted = true,
  page = {},
  network = {},
  fetchSiteDocument,
  clearNetwork = () => ({ ok: true })
} = {}) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const titleElement = new FakeElement("title");
  titleElement.dataset.i18n = "appName";
  const documentListeners = new Map();
  const state = { messages: [], createdTabs: [], fetches: [], openedOptions: 0 };
  const tab = { id: 7, windowId: 1, url: page.url || PAGE_URL, title: page.title || "Example Shop", status: "complete" };
  const pageResponse = {
    title: tab.title,
    url: tab.url,
    text: "Welcome to the example shop. Fresh fruit and vegetables delivered every day.",
    textTruncated: false,
    lang: "en",
    documentLinkCandidates: [
      { href: PRIVACY_URL, text: "Privacy Policy", inFooter: true },
      { href: TERMS_URL, text: "Terms of Service", inFooter: true }
    ],
    forms: { fields: [] },
    storage: { localStorageKeys: [], sessionStorageKeys: [] },
    consent: { detected: false, containers: [], cmpFrames: [] },
    jurisdictionSignals: {},
    ...page
  };
  const networkResponse = {
    ok: true,
    observationEnabled: true,
    requests: [
      { url: "https://www.example.com/app.js", host: "www.example.com", type: "script", timeStamp: Date.now() },
      { url: "https://connect.facebook.net/en_US/fbevents.js", host: "connect.facebook.net", type: "script", timeStamp: Date.now() }
    ],
    cookies: [],
    snapshots: [],
    ...network
  };
  const storageData = { uiLocaleOverride: locale };

  const fakeDocument = {
    documentElement: new FakeElement("html"),
    title: "",
    querySelector(selector) {
      if (selector === "title") return titleElement;
      if (selector.startsWith("#")) return element(selector.slice(1));
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(type, listener) {
      const list = documentListeners.get(type) || [];
      list.push(listener);
      documentListeners.set(type, list);
    },
    createElement: () => new FakeElement()
  };
  const fakeChrome = {
    i18n: { getUILanguage: () => "en-US", getMessage: () => "" },
    storage: {
      local: {
        async setAccessLevel() {
          if (!storageTrusted) throw new Error("no access level");
        },
        async get(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((key) => key in storageData).map((key) => [key, storageData[key]]));
        },
        async set(values) {
          Object.assign(storageData, values);
        }
      }
    },
    runtime: {
      lastError: null,
      async openOptionsPage() {
        state.openedOptions += 1;
      },
      async sendMessage(message) {
        state.messages.push(structuredClone(message));
        switch (message.type) {
          case "GET_NETWORK_ACTIVITY":
            return structuredClone(networkResponse);
          case "FETCH_SITE_DOCUMENT":
            state.fetches.push(message.url);
            return fetchSiteDocument(message);
          case "GET_COMPANION_OVERLAY_PREFERENCE":
            return { ok: true, enabled: false };
          case "CLEAR_NETWORK_ACTIVITY":
            return clearNetwork(message);
          default:
            return { ok: true };
        }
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
        if (message.type === "GET_PAGE_TEXT") {
          callback(structuredClone(pageResponse));
          return undefined;
        }
        if (typeof callback === "function") callback({ ok: true });
        return Promise.resolve({ ok: true });
      },
      async create(details) {
        state.createdTabs.push(structuredClone(details));
        return { id: 99, ...details };
      }
    },
    webNavigation: {
      async getFrame() {
        return { frameId: 0, documentId: "document-7", url: tab.url };
      }
    },
    scripting: { async executeScript() {} }
  };

  // The real i18n and storage-gate modules read the main realm's globals.
  globalThis.document = fakeDocument;
  globalThis.chrome = fakeChrome;
  await setLocalePreference(locale);
  vm.runInNewContext(
    popupBody,
    {
      ...popupImports,
      chrome: fakeChrome,
      document: fakeDocument,
      window: { setTimeout, clearTimeout },
      URL,
      console,
      setTimeout,
      clearTimeout
    },
    { filename: "popup-runtime.js" }
  );
  return { element, state, documentListeners };
}

async function waitUntil(check, label, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function areaState(popup, areaId) {
  const html = popup.element("areas").innerHTML;
  const match = new RegExp(`data-area="${areaId}"[^>]*data-state="([a-z_]+)"`).exec(html);
  return match?.[1] || "";
}

function lastIndicator(popup) {
  return popup.state.messages.filter((message) => message.type === "SET_RISK_INDICATOR").at(-1)?.indicator;
}

test("switching the language while a document fetch is pending renders the result in the new language", async () => {
  const privacy = deferred();
  const popup = await startPopup({
    locale: "ko",
    page: { documentLinkCandidates: [{ href: PRIVACY_URL, text: "Privacy Policy", inFooter: true }] },
    fetchSiteDocument: (message) => (message.url === PRIVACY_URL ? privacy.promise : { ok: false, code: "FETCH_FAILED" })
  });
  await waitUntil(() => areaState(popup, "policy") === "loading", "the policy area to start loading");
  assert.match(popup.element("areas").innerHTML, /문서를 읽는 중이에요/);
  assert.match(popup.element("verdict").innerHTML, /광고 회사/);
  assert.equal(popup.element("siteHost").textContent, "www.example.com");

  await popup.element("moreMenu").dispatch("change", { target: control({ action: "language" }, { value: "en" }) });
  await waitUntil(() => /Reading the document/.test(popup.element("areas").innerHTML), "the loading area in English");
  assert.doesNotMatch(popup.element("areas").innerHTML + popup.element("verdict").innerHTML, /[가-힣]/);

  privacy.resolve({ ok: true, url: PRIVACY_URL, finalUrl: PRIVACY_URL, title: "Privacy Policy", text: PRIVACY_TEXT, truncated: false, kind: "privacy" });
  await waitUntil(() => areaState(popup, "policy") === "ready", "the fetched policy to render");

  const shown = popup.element("verdict").innerHTML + popup.element("areas").innerHTML + popup.element("actions").innerHTML;
  assert.match(shown, /Shows you ads based on your activity/);
  assert.doesNotMatch(shown, /[가-힣]/, "the result that landed after the switch must be English");
  assert.match(popup.element("verdict").innerHTML, /Caution|High/);

  const indicator = lastIndicator(popup);
  assert.equal(indicator.source, "popup-page");
  assert.ok(["medium", "high"].includes(indicator.level));
  assert.equal(indicator.score, levelScore(indicator.level));
  assert.equal(indicator.documentId, "document-7");
  assert.deepEqual(popup.state.fetches, [PRIVACY_URL]);
  await setLocalePreference("auto");
});

test("a document fetch that rejects (worker gone) leaves that area unreadable and the verdict still renders", async () => {
  let privacyAttempts = 0;
  const popup = await startPopup({
    locale: "en",
    fetchSiteDocument: async (message) => {
      if (message.url === PRIVACY_URL) {
        privacyAttempts += 1;
        if (privacyAttempts === 1) throw new Error("The message port closed before a response was received.");
        return { ok: true, url: PRIVACY_URL, finalUrl: PRIVACY_URL, title: "Privacy Policy", text: PRIVACY_TEXT, truncated: false, kind: "privacy" };
      }
      return { ok: true, url: TERMS_URL, finalUrl: TERMS_URL, title: "Terms of Service", text: TERMS_TEXT, truncated: false, kind: "terms" };
    }
  });
  await waitUntil(() => areaState(popup, "policy") === "unreadable" && areaState(popup, "terms") === "ready", "both fetches to settle");

  const areas = popup.element("areas").innerHTML;
  assert.match(areas, /The document couldn&#039;t be read/);
  assert.match(areas, /data-action="open-document" data-url="https:\/\/www\.example\.com\/privacy"/);
  assert.match(areas, /data-action="retry-document" data-area="policy"/);
  const verdict = popup.element("verdict").innerHTML;
  assert.match(verdict, /data-level="(?:low|medium|high)"/, "the verdict renders from the other areas");
  assert.equal(areaState(popup, "behavior"), "ready");
  assert.notEqual(lastIndicator(popup).level, "unknown");

  await popup.element("areas").dispatch("click", { target: control({ action: "retry-document", area: "policy" }) });
  await waitUntil(() => areaState(popup, "policy") === "ready", "the retried policy to render");
  assert.equal(privacyAttempts, 2);
  await setLocalePreference("auto");
});

test("a redirected document offers to open it in a new tab", async () => {
  const popup = await startPopup({
    locale: "en",
    fetchSiteDocument: async (message) => ({ ok: false, code: message.url === PRIVACY_URL ? "REDIRECTED" : "TOO_LITTLE_TEXT" })
  });
  await waitUntil(() => areaState(popup, "policy") === "unreadable" && areaState(popup, "terms") === "unreadable", "both areas to be unreadable");
  const areas = popup.element("areas").innerHTML;
  assert.doesNotMatch(areas, /data-action="retry-document"/);

  await popup.element("areas").dispatch("click", { target: control({ action: "open-document", url: PRIVACY_URL }) });
  assert.deepEqual(popup.state.createdTabs, [{ url: PRIVACY_URL }]);
  await popup.element("areas").dispatch("click", { target: control({ action: "open-document", url: "javascript:alert(1)" }) });
  assert.equal(popup.state.createdTabs.length, 1, "only web addresses are opened");
  await setLocalePreference("auto");
});

test("the page's own language decides the behavior rules, not the browser's", async () => {
  const popup = await startPopup({
    locale: "en",
    page: { lang: "ko", documentLinkCandidates: [] },
    fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
  });
  await waitUntil(() => areaState(popup, "behavior") === "ready", "the behavior area");
  assert.match(popup.element("areas").innerHTML, /Judged by Korean rules/);
  assert.equal(areaState(popup, "policy"), "not_found");
  assert.equal(popup.state.fetches.length, 0, "no links, no fetches");
  await setLocalePreference("auto");
});

test("the current page is used for its own area, with its title, and is not fetched again", async () => {
  const popup = await startPopup({
    locale: "en",
    page: { url: PRIVACY_URL, title: "Privacy Policy", text: PRIVACY_TEXT },
    fetchSiteDocument: async () => ({ ok: true, url: TERMS_URL, finalUrl: TERMS_URL, title: "Terms of Service", text: TERMS_TEXT, truncated: false, kind: "terms" })
  });
  await waitUntil(() => areaState(popup, "policy") === "ready" && areaState(popup, "terms") === "ready", "both document areas");
  assert.deepEqual(popup.state.fetches, [TERMS_URL]);
  await setLocalePreference("auto");
});

test("a result for an analysis that was replaced never renders", async () => {
  const fetches = [];
  const popup = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [{ href: PRIVACY_URL, text: "Privacy Policy", inFooter: true }] },
    fetchSiteDocument: () => {
      const pending = deferred();
      fetches.push(pending);
      return pending.promise;
    }
  });
  await waitUntil(() => fetches.length === 1 && areaState(popup, "policy") === "loading", "the first fetch");
  await popup.element("moreMenu").dispatch("click", { target: control({ action: "reset-observation" }) });
  await waitUntil(() => fetches.length === 2, "the analysis to restart after the reset");

  fetches[0].resolve({ ok: true, url: PRIVACY_URL, finalUrl: PRIVACY_URL, title: "Privacy Policy", text: PRIVACY_TEXT, truncated: false, kind: "privacy" });
  for (let i = 0; i < 50; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(areaState(popup, "policy"), "loading", "the replaced analysis's document must not render");

  fetches[1].resolve({ ok: false, code: "NOT_POLICY" });
  await waitUntil(() => areaState(popup, "policy") === "unreadable", "the current analysis's document");
  await setLocalePreference("auto");
});

test("the paste panel opens without an error and analyses what is pasted", async () => {
  const popup = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [] },
    fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
  });
  await waitUntil(() => areaState(popup, "behavior") === "ready", "the site verdict");
  await popup.element("moreMenu").dispatch("click", { target: control({ action: "paste" }) });
  assert.equal(popup.element("pastePanel").hidden, false);
  assert.equal(popup.element("status").classList.contains("error"), false);
  assert.doesNotMatch(popup.element("verdict").innerHTML + popup.element("status").textContent, /No policy text|error/i);

  popup.element("policyText").value = PRIVACY_TEXT;
  await popup.element("policyText").dispatch("input");
  await waitUntil(() => /data-area="policy"[^>]*data-state="ready"/.test(popup.element("areas").innerHTML), "the pasted policy");
  assert.match(popup.element("areas").innerHTML, /Shows you ads based on your activity/);
  assert.doesNotMatch(popup.element("areas").innerHTML, /data-area="behavior"/);

  await popup.element("pastePanel").dispatch("click", { target: control({ action: "close-paste" }) });
  assert.equal(popup.element("pastePanel").hidden, true);
  assert.match(popup.element("areas").innerHTML, /data-area="behavior"/);
  await setLocalePreference("auto");
});
