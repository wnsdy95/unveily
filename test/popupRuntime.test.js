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

const POPUP_URL = new URL("../src/popup.js", import.meta.url);
const popupSource = await readFile(POPUP_URL, "utf8");
const POPUP_BODY_MARKER = "let analysisGeneration = 0;";
assert.ok(popupSource.includes(POPUP_BODY_MARKER), "popup.js state should start with the generation counter");
// The import lines (bound below instead) are blanked to spaces, so the body
// keeps the file's own offsets and runs under the file's own address: what
// these tests execute is measured as src/popup.js in the coverage report.
const popupBodyStart = popupSource.indexOf(POPUP_BODY_MARKER);
const popupBody = popupSource.slice(0, popupBodyStart).replace(/[^\n]/g, " ") + popupSource.slice(popupBodyStart);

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
    this.html = "";
    // Every HTML string the popup wrote, in order.
    this.htmlHistory = [];
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = new FakeClassList();
  }
  get innerHTML() {
    return this.html;
  }
  set innerHTML(value) {
    this.html = String(value);
    this.htmlHistory.push(this.html);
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
  discoverSiteDocuments = () => ({ ok: true, found: {} }),
  clearNetwork = () => ({ ok: true }),
  pageTextGate = null,
  matchMedia,
  // Content-script messages other than GET_PAGE_TEXT (the consent messages).
  contentMessage = () => ({ ok: true }),
  // The page's own globals, for functions the popup runs in the page world.
  pageWorld = {},
  // Delays the popup schedules on window are kept for the test to run.
  manualTimers = false,
  // chrome.permissions.request's answer, and the worker's ad-cookie messages.
  permissionRequest = () => false,
  // chrome.storage.local entries to start with (custom vendor rules).
  storage = {},
  cookieBlockMessage = (message) =>
    message.type === "GET_COOKIE_BLOCK_STATE"
      ? { ok: true, site: "example.com", domains: [], via: null, permission: false }
      : { ok: false, code: "NO_PERMISSION" }
} = {}) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const titleElement = new FakeElement("title");
  titleElement.dataset.i18n = "appName";
  const documentListeners = new Map();
  const state = { messages: [], tabMessages: [], pageWorldCalls: [], timers: [], createdTabs: [], fetches: [], openedOptions: 0, downloads: [], permissionRequests: [] };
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
  const storageData = { uiLocaleOverride: locale, ...structuredClone(storage) };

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
          case "DISCOVER_SITE_DOCUMENTS":
            return discoverSiteDocuments(message);
          case "GET_COMPANION_OVERLAY_PREFERENCE":
            return { ok: true, enabled: false };
          case "CLEAR_NETWORK_ACTIVITY":
            return clearNetwork(message);
          case "BLOCK_AD_COOKIES":
          case "UNBLOCK_AD_COOKIES":
          case "GET_COOKIE_BLOCK_STATE":
          case "QUEUE_AD_COOKIE_BLOCK":
            return structuredClone(await cookieBlockMessage(message));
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
          const answer = () => callback(structuredClone(pageResponse));
          if (pageTextGate) pageTextGate.then(answer);
          else answer();
          return undefined;
        }
        state.tabMessages.push({ message: structuredClone(message), options: structuredClone(options) });
        const answer = Promise.resolve().then(() => contentMessage(message));
        if (typeof callback === "function") answer.then(callback, () => callback(undefined));
        return answer.then((response) => structuredClone(response));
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
    permissions: {
      // Chrome shows its prompt only for a request made in the click itself;
      // each request records how many messages the popup had sent before it.
      request(details) {
        state.permissionRequests.push({ details: structuredClone(details), messagesBefore: state.messages.length });
        return Promise.resolve().then(() => permissionRequest(details));
      }
    },
    scripting: {
      // A page-world call runs the function from its source alone, as Chrome
      // does, against the page's globals.
      async executeScript(details) {
        if (details.world !== "MAIN" || typeof details.func !== "function") return undefined;
        state.pageWorldCalls.push({ name: details.func.name, target: structuredClone(details.target), args: structuredClone(details.args || []) });
        const page = vm.createContext({ ...pageWorld, __args: details.args || [] });
        return [{ result: structuredClone(vm.runInContext(`(${details.func.toString()})(...__args)`, page)) }];
      }
    }
  };
  let nextTimer = 1;
  const popupWindow = manualTimers
    ? {
        setTimeout(callback, delay) {
          const id = nextTimer++;
          state.timers.push({ id, callback, delay });
          return id;
        },
        clearTimeout(id) {
          state.timers = state.timers.filter((timer) => timer.id !== id);
        }
      }
    : { setTimeout, clearTimeout };

  // The real i18n and storage-gate modules read the main realm's globals.
  globalThis.document = fakeDocument;
  globalThis.chrome = fakeChrome;
  await setLocalePreference(locale);
  vm.runInNewContext(
    popupBody,
    {
      ...popupImports,
      downloadTextFile: (content, fileName, mimeType) => state.downloads.push({ content, fileName, mimeType }),
      chrome: fakeChrome,
      document: fakeDocument,
      window: popupWindow,
      URL,
      console,
      setTimeout,
      clearTimeout,
      ...(matchMedia ? { matchMedia } : {})
    },
    { filename: POPUP_URL.href }
  );
  // Runs the timers queued with this delay, as if it had passed.
  const runTimers = (delay) => {
    const due = state.timers.filter((timer) => timer.delay === delay);
    state.timers = state.timers.filter((timer) => timer.delay !== delay);
    for (const timer of due) timer.callback();
    return due.length;
  };
  return { element, state, documentListeners, storageData, pageResponse, networkResponse, runTimers };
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

// The rendered <li> of one area.
function areaHtml(popup, areaId) {
  return popup.element("areas").innerHTML.split("<li ").find((part) => part.includes(`data-area="${areaId}"`)) || "";
}

function documentUrlShown(popup, areaId) {
  return /data-action="open-document" data-url="([^"]+)"/.exec(areaHtml(popup, areaId))?.[1] || "";
}

function fetched(url, kind, text) {
  return { ok: true, url, finalUrl: url, title: kind === "terms" ? "Terms of Service" : "Privacy Policy", text, truncated: false, kind };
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

test("a page without links gets its documents from the site search and names where they were found", async () => {
  const discoverMessages = [];
  const popup = await startPopup({
    locale: "en",
    page: { url: "https://studio.tripo3d.ai/ko", documentLinkCandidates: [], lang: "ko" },
    discoverSiteDocuments: async (message) => {
      discoverMessages.push(message);
      return { ok: true, found: { privacy: { url: "https://www.tripo3d.ai/legal/privacy", via: "main_site" } }, complete: true };
    },
    fetchSiteDocument: async (message) =>
      message.url === "https://www.tripo3d.ai/legal/privacy"
        ? fetched(message.url, "privacy", PRIVACY_TEXT)
        : { ok: false, code: "FETCH_FAILED" }
  });
  await waitUntil(() => areaState(popup, "policy") === "ready", "the discovered policy to render");
  assert.deepEqual(JSON.parse(JSON.stringify(discoverMessages.map(({ kinds, language, tabId, documentId }) => ({ kinds, language, tabId, documentId })))), [
    { kinds: ["privacy", "terms"], language: "ko", tabId: 7, documentId: "document-7" }
  ]);
  assert.match(areaHtml(popup, "policy"), /Found on the company(?:'|&#039;)s main site · tripo3d\.ai/);
  assert.equal(areaState(popup, "terms"), "not_found");
  assert.match(areaHtml(popup, "terms"), /also checked the site(?:'|&#039;)s home page and common addresses/);
  assert.deepEqual(popup.state.fetches, ["https://www.tripo3d.ai/legal/privacy"]);
  await setLocalePreference("auto");
});

test("while the site search runs, the document areas say they are looking", async () => {
  const search = deferred();
  const popup = await startPopup({
    locale: "ko",
    page: { documentLinkCandidates: [] },
    discoverSiteDocuments: () => search.promise
  });
  await waitUntil(() => areaState(popup, "policy") === "loading", "the search to start");
  assert.match(areaHtml(popup, "policy"), /문서를 찾는 중이에요/);
  search.resolve({ ok: false, code: "STALE_PAGE" });
  await waitUntil(() => areaState(popup, "policy") === "not_found", "the search to end");
  // Nothing was checked to the end: no "also checked" note.
  assert.doesNotMatch(areaHtml(popup, "policy"), /흔히 쓰는 주소도 살펴봤어요/);
  await setLocalePreference("auto");
});

// Final review: "also checked" is said only of a search that ran to its end.
test("the 'also checked' note shows only after a search that ran to its end", async () => {
  for (const [answer, noted] of [
    [{ ok: true, found: {}, complete: true }, true],
    [{ ok: true, found: {}, complete: false }, false],
    [{ ok: true, found: {} }, false],
    [{ ok: false, code: "FETCH_FAILED" }, false]
  ]) {
    const popup = await startPopup({
      locale: "en",
      page: { documentLinkCandidates: [] },
      discoverSiteDocuments: async () => answer
    });
    await waitUntil(() => areaState(popup, "policy") === "not_found" && areaState(popup, "terms") === "not_found", "the search to end");
    for (const area of ["policy", "terms"]) {
      assert.equal(/also checked the site(?:'|&#039;)s home page/.test(areaHtml(popup, area)), noted, `${JSON.stringify(answer)} ${area}`);
    }
  }
  await setLocalePreference("auto");
});

// Ruling R28 leaves an area empty when the page's link opened the other
// kind's document: that area is then searched for on the site.
test("a privacy link that opens the terms starts the site search for the privacy policy", async () => {
  const discoverMessages = [];
  const FOUND_URL = "https://www.example.com/legal/privacy";
  const popup = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [{ href: PRIVACY_URL, text: "Privacy Policy", inFooter: true }, { href: TERMS_URL, text: "Terms of Service", inFooter: true }] },
    discoverSiteDocuments: async (message) => {
      discoverMessages.push(message.kinds);
      return { ok: true, found: { privacy: { url: FOUND_URL, via: "known_address" } }, complete: true };
    },
    fetchSiteDocument: async (message) =>
      message.url === FOUND_URL ? fetched(FOUND_URL, "privacy", PRIVACY_TEXT) : fetched(message.url, "terms", TERMS_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready" && documentUrlShown(popup, "policy") === FOUND_URL, "the privacy policy the search found");
  assert.deepEqual(JSON.parse(JSON.stringify(discoverMessages)), [["privacy"]]);
  assert.equal(areaState(popup, "terms"), "ready");
  // A document the search found is never searched for again, whatever it is.
  const loops = [];
  const again = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [{ href: TERMS_URL, text: "Terms of Service", inFooter: true }] },
    discoverSiteDocuments: async (message) => {
      loops.push(message.kinds);
      return { ok: true, found: { privacy: { url: FOUND_URL, via: "known_address" } }, complete: true };
    },
    fetchSiteDocument: async (message) => fetched(message.url, "terms", TERMS_TEXT)
  });
  await waitUntil(() => areaState(again, "policy") === "not_found", "the found page turning out to be terms");
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(loops)), [["privacy"]]);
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

// Ruling R28a: a ready document area offers to open the document it judged.
test("a ready document area carries its document's address", async () => {
  const popup = await startPopup({
    locale: "en",
    fetchSiteDocument: async (message) =>
      message.url === PRIVACY_URL ? fetched(PRIVACY_URL, "privacy", PRIVACY_TEXT) : fetched(TERMS_URL, "terms", TERMS_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready" && areaState(popup, "terms") === "ready", "both documents");
  assert.equal(documentUrlShown(popup, "policy"), PRIVACY_URL);
  assert.equal(documentUrlShown(popup, "terms"), TERMS_URL);
  await setLocalePreference("auto");
});

// Ruling R28b: documents are placed by the kind they turn out to be.
test("a terms link that opens a privacy policy fills the privacy area, not the terms area", async () => {
  const popup = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [{ href: TERMS_URL, text: "Terms of Service", inFooter: true }] },
    fetchSiteDocument: async () => fetched(TERMS_URL, "privacy", PRIVACY_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready", "the privacy area");
  assert.equal(areaState(popup, "terms"), "not_found");
  assert.equal(documentUrlShown(popup, "policy"), TERMS_URL);
  assert.match(areaHtml(popup, "policy"), /Shows you ads based on your activity/);
  await setLocalePreference("auto");
});

test("when both links lead to privacy policies, the terms area shows none and the privacy link's own document wins", async () => {
  const privacy = deferred();
  const terms = deferred();
  const popup = await startPopup({
    locale: "en",
    fetchSiteDocument: (message) => (message.url === PRIVACY_URL ? privacy.promise : terms.promise)
  });
  await waitUntil(() => popup.state.fetches.length === 2, "both fetches");
  // The terms link lands first, with a privacy policy at another address.
  terms.resolve(fetched(TERMS_URL, "privacy", PRIVACY_TEXT));
  await waitUntil(() => areaState(popup, "terms") === "not_found", "the terms area to give up its document");
  assert.equal(areaState(popup, "policy"), "ready");
  assert.equal(documentUrlShown(popup, "policy"), TERMS_URL);
  privacy.resolve(fetched(PRIVACY_URL, "privacy", PRIVACY_TEXT));
  await waitUntil(() => documentUrlShown(popup, "policy") === PRIVACY_URL, "the privacy link's own document");
  assert.equal(areaState(popup, "terms"), "not_found");
  await setLocalePreference("auto");
});

test("swapped links put each document in its own area", async () => {
  const popup = await startPopup({
    locale: "en",
    fetchSiteDocument: async (message) =>
      message.url === PRIVACY_URL ? fetched(PRIVACY_URL, "terms", TERMS_TEXT) : fetched(TERMS_URL, "privacy", PRIVACY_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready" && areaState(popup, "terms") === "ready", "both areas");
  assert.equal(documentUrlShown(popup, "policy"), TERMS_URL);
  assert.equal(documentUrlShown(popup, "terms"), PRIVACY_URL);
  await setLocalePreference("auto");
});

test("one page behind both links goes to one area only", async () => {
  const LEGAL_URL = "https://www.example.com/legal";
  const popup = await startPopup({
    locale: "en",
    page: {
      documentLinkCandidates: [
        { href: LEGAL_URL, text: "Privacy Policy", inFooter: true },
        { href: LEGAL_URL, text: "Terms of Service", inFooter: true }
      ]
    },
    fetchSiteDocument: async () => ({ ...fetched(LEGAL_URL, "unknown", PRIVACY_TEXT), kind: "unknown" })
  });
  await waitUntil(
    () => ["policy", "terms"].every((id) => !["loading", ""].includes(areaState(popup, id))),
    "both areas to settle"
  );
  const states = [areaState(popup, "policy"), areaState(popup, "terms")].sort();
  assert.deepEqual(states, ["not_found", "ready"]);
  await setLocalePreference("auto");
});

test("an open terms page is the terms area; a privacy link that leads back to terms leaves the privacy area empty", async () => {
  const popup = await startPopup({
    locale: "en",
    page: {
      url: TERMS_URL,
      title: "Terms of Service",
      text: TERMS_TEXT,
      documentLinkCandidates: [{ href: PRIVACY_URL, text: "Privacy Policy", inFooter: true }]
    },
    fetchSiteDocument: async () => fetched(PRIVACY_URL, "terms", TERMS_TEXT)
  });
  await waitUntil(() => areaState(popup, "terms") === "ready" && areaState(popup, "policy") === "not_found", "the areas");
  assert.equal(documentUrlShown(popup, "terms"), TERMS_URL, "the open page stays the terms document");
  await setLocalePreference("auto");
});

// Ruling R28e: the language switch also reaches the loading card.
test("switching the language before the page is read re-renders the loading card", async () => {
  const gate = deferred();
  const popup = await startPopup({
    locale: "ko",
    pageTextGate: gate.promise,
    page: { documentLinkCandidates: [] },
    fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
  });
  await waitUntil(() => /data-level="loading"/.test(popup.element("verdict").innerHTML), "the loading card");
  assert.match(popup.element("verdict").innerHTML, /살펴보는 중이에요/);
  await popup.element("moreMenu").dispatch("change", { target: control({ action: "language" }, { value: "en" }) });
  await waitUntil(() => /Checking this site/.test(popup.element("verdict").innerHTML), "the English loading card");
  assert.doesNotMatch(popup.element("verdict").innerHTML + popup.element("areas").innerHTML, /[가-힣]/);
  gate.resolve();
  await waitUntil(() => areaState(popup, "behavior") === "ready", "the verdict");
  assert.doesNotMatch(popup.element("verdict").innerHTML, /[가-힣]/);
  await setLocalePreference("auto");
});

test("a tab whose load was not watched says so instead of judging cookies alone", async () => {
  const popup = await startPopup({
    locale: "ko",
    page: { documentLinkCandidates: [] },
    network: {
      requests: [],
      cookies: [{ name: "NID", domain: ".example.com", secure: true, sameSite: "lax" }]
    },
    fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
  });
  await waitUntil(() => areaState(popup, "behavior") === "not_found", "the behavior area");
  assert.match(areaHtml(popup, "behavior"), /아직 살펴본 활동이 없어요/);
  assert.match(popup.element("verdict").innerHTML, /data-level="unknown"/);
  assert.doesNotMatch(popup.element("verdict").innerHTML + popup.element("areas").innerHTML, /관찰/);
  await setLocalePreference("auto");
});

test("saved results carry the verdict in the language chosen when saving", async () => {
  const popup = await startPopup({
    locale: "ko",
    fetchSiteDocument: (message) =>
      message.url === PRIVACY_URL ? fetched(PRIVACY_URL, "privacy", PRIVACY_TEXT) : fetched(TERMS_URL, "terms", TERMS_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready" && areaState(popup, "terms") === "ready", "both documents");

  await popup.element("moreMenu").dispatch("click", { target: control({ action: "export-markdown" }) });
  const korean = popup.state.downloads.at(-1);
  assert.match(korean.fileName, /\.md$/);
  const headings = korean.content.split("\n").filter((line) => line.startsWith("#"));
  assert.ok(headings.length >= 4, korean.content);
  for (const heading of headings) assert.match(heading, /[가-힣]/, heading);
  assert.match(korean.content, /^## 이 사이트가 하는 일/m);
  assert.match(korean.content, /^## 개인정보 처리방침/m);
  assert.match(korean.content, /^## 이용약관/m);
  assert.match(korean.content, /맞춤형 광고/);

  await popup.element("moreMenu").dispatch("change", { target: control({ action: "language" }, { value: "en" }) });
  await popup.element("moreMenu").dispatch("click", { target: control({ action: "export-json" }) });
  const json = JSON.parse(popup.state.downloads.at(-1).content);
  assert.equal(json.language, "en");
  assert.deepEqual(json.verdict.areas.map((area) => area.id), ["behavior", "policy", "terms"]);
  assert.ok(json.verdict.areas[1].findings.some((finding) => finding.id === "behavioral_ads"));
  assert.doesNotMatch(JSON.stringify(json.verdict), /[가-힣]/);

  await popup.element("moreMenu").dispatch("click", { target: control({ action: "export-markdown" }) });
  assert.doesNotMatch(popup.state.downloads.at(-1).content, /[가-힣]/);
  await setLocalePreference("auto");
});

test("a saved baseline is sent with a label key, not text in today's language", async () => {
  const popup = await startPopup({ locale: "ko", fetchSiteDocument: () => ({ ok: false, code: "FETCH_FAILED" }) });
  await waitUntil(() => areaState(popup, "behavior") === "ready", "the site verdict");
  await popup.element("moreMenu").dispatch("click", { target: control({ action: "save-baseline" }) });
  await waitUntil(() => popup.state.messages.some((message) => message.type === "SAVE_OBSERVATION_SNAPSHOT"), "the save");
  const saved = popup.state.messages.find((message) => message.type === "SAVE_OBSERVATION_SNAPSHOT");
  assert.equal(saved.labelKey, "snapshotLabelUser");
  assert.equal("label" in saved, false);
  await setLocalePreference("auto");
});

test("a document on another site is not requested: its area offers to open it", async () => {
  const OTHER = "https://policy.other-site.org/privacy";
  const popup = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [{ href: OTHER, text: "Privacy Policy", inFooter: true }, { href: TERMS_URL, text: "Terms of Service", inFooter: true }] },
    fetchSiteDocument: async (message) => ({ ok: true, url: message.url, finalUrl: message.url, title: "Terms of Service", text: TERMS_TEXT, truncated: false, kind: "terms" })
  });
  await waitUntil(() => areaState(popup, "terms") === "ready", "the same-site terms to load");
  assert.deepEqual(popup.state.fetches, [TERMS_URL]);
  assert.equal(areaState(popup, "policy"), "unreadable");
  const areas = popup.element("areas").innerHTML;
  assert.match(areas, /This document is on another site/);
  assert.match(areas, /data-action="open-document"/);
  await setLocalePreference("auto");
});

// Important 1 (final review): the page's own document address is the tab's
// address with its query and fragment; a fetched link can carry them too
// (a token parameter is never fetched, other parameters are). Neither reaches
// a saved result.
test("saved results keep document addresses without their query or fragment", async () => {
  const OWN = "https://www.example.com/privacy?email=me%40example.com&token=abc123#frag";
  const LINKED = "https://www.example.com/terms?email=me%40example.com&ref=abc123&sid=xyz789#frag";
  const popup = await startPopup({
    locale: "en",
    page: {
      url: OWN,
      title: "Privacy Policy",
      text: PRIVACY_TEXT,
      documentLinkCandidates: [{ href: LINKED, text: "Terms of Service", inFooter: true }]
    },
    fetchSiteDocument: async (message) => fetched(message.url, "terms", TERMS_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready" && areaState(popup, "terms") === "ready", "both documents");
  assert.deepEqual(popup.state.fetches, [LINKED.replace("#frag", "")], "the link is fetched without its fragment");

  await popup.element("moreMenu").dispatch("click", { target: control({ action: "export-json" }) });
  const json = popup.state.downloads.at(-1).content;
  await popup.element("moreMenu").dispatch("click", { target: control({ action: "export-markdown" }) });
  const markdown = popup.state.downloads.at(-1).content;
  for (const content of [json, markdown]) {
    assert.doesNotMatch(content, /token=|abc123|xyz789|email=|me%40|me@example|frag|ref=|sid=/i, content);
  }
  const parsed = JSON.parse(json);
  assert.equal(parsed.source.url, "https://www.example.com/privacy");
  assert.equal(parsed.verdict.areas.find((area) => area.id === "policy").url, "https://www.example.com/privacy");
  assert.equal(parsed.verdict.areas.find((area) => area.id === "terms").url, "https://www.example.com/terms");
  assert.equal(parsed.analysis.policy.url, "https://www.example.com/privacy");
  await setLocalePreference("auto");
});

// R38a (final review): a sister domain is fetched like the site's own (R37),
// so its link must rank above another site's: the popup reads the first link.
test("a sister-domain document is read even when another site's link comes first on the page", async () => {
  const PAGE = "https://www.youtube.com/watch?v=abc";
  const OTHER = "https://legal.other-site.org/privacy";
  const SISTER = "https://policies.google.com/privacy";
  const popup = await startPopup({
    locale: "en",
    page: {
      url: PAGE,
      documentLinkCandidates: [
        { href: OTHER, text: "Privacy Policy", inFooter: true },
        { href: SISTER, text: "Privacy Policy", inFooter: false }
      ]
    },
    fetchSiteDocument: async (message) => fetched(message.url, "privacy", PRIVACY_TEXT)
  });
  await waitUntil(() => areaState(popup, "policy") === "ready", "the sister-domain policy");
  assert.deepEqual(popup.state.fetches, [SISTER]);
  assert.equal(documentUrlShown(popup, "policy"), SISTER);
  await setLocalePreference("auto");
});

// R38b (final review): a terms link that leads to a page naming neither kind
// stays in the terms area and is judged by the terms rules there.
test("a document of unknown kind behind a terms link is judged as terms", async () => {
  const unnamed = [
    "Welcome to Example Store. Please read these conditions carefully before using our services.",
    "By using Example Store services, you agree to be bound by the following conditions.",
    "Our privacy notice explains how we collect and use your personal information when you use our services.",
    "You are responsible for maintaining the confidentiality of your account and password.",
    "Any dispute or claim relating in any way to your use of our services will be resolved by binding arbitration, rather than in court.",
    "You agree that any dispute resolution proceedings will be conducted only on an individual basis and not in a class, consolidated or representative action."
  ].join(" ");
  const popup = await startPopup({
    locale: "en",
    page: { documentLinkCandidates: [{ href: TERMS_URL, text: "Terms of Service", inFooter: true }] },
    fetchSiteDocument: async () => ({ ok: true, url: TERMS_URL, finalUrl: TERMS_URL, title: "Example Store", text: unnamed, truncated: false, kind: "unknown" })
  });
  await waitUntil(() => areaState(popup, "terms") === "ready", "the terms area");
  assert.equal(areaState(popup, "policy"), "not_found");
  assert.match(areaHtml(popup, "terms"), /Arbitration instead of court|arbitration/i);
  assert.match(areaHtml(popup, "terms"), /data-level="high"|High/);
  await setLocalePreference("auto");
});

// The worker can't read media queries: the popup records the system's
// reduce-motion setting for the toolbar icon, only once storage is trusted.
test("the popup records the reduce-motion setting for the toolbar icon", async () => {
  try {
    const listeners = new Set();
    const query = {
      matches: true,
      addEventListener: (type, listener) => listeners.add(listener),
      removeEventListener: (type, listener) => listeners.delete(listener)
    };
    const popup = await startPopup({ locale: "en", matchMedia: () => query });
    await waitUntil(() => popup.storageData.prefersReducedMotion === true, "the setting to be written");
    query.matches = false;
    for (const listener of listeners) listener({ matches: false });
    assert.equal(popup.storageData.prefersReducedMotion, false);

    const untrusted = await startPopup({ locale: "en", storageTrusted: false, matchMedia: () => query });
    await waitUntil(() => /data-level=/.test(untrusted.element("verdict").innerHTML), "the untrusted popup to render");
    assert.equal(Object.hasOwn(untrusted.storageData, "prefersReducedMotion"), false);
  } finally {
    await setLocalePreference("auto");
  }
});

// The verdict card's mascot plays once per change of answer: a redraw with
// the same answer (a language switch, a document that changes nothing) holds
// the last frame instead of replaying.
test("the verdict mascot plays on a new answer and holds on a redraw of the same one", async () => {
  try {
    const popup = await startPopup({ locale: "en" });
    const mascot = () => /<span class="verdict-mascot[^"]*"/.exec(popup.element("verdict").innerHTML)?.[0] || "";
    await waitUntil(() => /mascot-(?:low|medium|high|unknown)/.test(mascot()) && areaState(popup, "policy") !== "loading" && areaState(popup, "terms") !== "loading", "the final verdict");
    const state = /mascot-([a-z]+)/.exec(mascot())[1];
    await popup.element("moreMenu").dispatch("change", { target: control({ action: "language" }, { value: "ko" }) });
    await waitUntil(() => /[가-힣]/.test(popup.element("verdict").innerHTML), "the Korean redraw");
    assert.equal(mascot(), `<span class="verdict-mascot mascot-${state} is-settled"`);
  } finally {
    await setLocalePreference("auto");
  }
});

test("the loading card's analyzing mascot gives way to the answer's, which plays", async () => {
  try {
    const popup = await startPopup({ locale: "en" });
    await waitUntil(
      () => /data-area="policy"/.test(popup.element("areas").innerHTML) && areaState(popup, "policy") !== "loading" && areaState(popup, "terms") !== "loading",
      "both documents to settle"
    );
    const mascots = popup.element("verdict").htmlHistory
      .map((html) => /<span class="verdict-mascot ([^"]*)"/.exec(html)?.[1])
      .filter(Boolean);
    assert.equal(mascots[0], "mascot-analyzing", "the loading card plays the analyzing mascot");
    const firstAnswer = mascots.findIndex((name) => !name.startsWith("mascot-analyzing"));
    assert.ok(firstAnswer > 0, JSON.stringify(mascots));
    assert.doesNotMatch(mascots[firstAnswer], /is-settled/, "the first answer plays");
    // Afterwards only a change of answer plays again.
    for (let index = firstAnswer + 1; index < mascots.length; index += 1) {
      const changed = mascots[index].split(" ")[0] !== mascots[index - 1].split(" ")[0];
      assert.equal(mascots[index].includes("is-settled"), !changed, JSON.stringify(mascots));
    }
  } finally {
    await setLocalePreference("auto");
  }
});

// --- The site's cookie choices (spec §2, §5) ---------------------------------

function consentOptions(overrides = {}) {
  return {
    ok: true,
    source: "banner",
    options: [
      { id: "opt-3", kind: "accept_all", label: "Accept all cookies" },
      { id: "opt-2", kind: "necessary_only", label: "Necessary cookies only" },
      { id: "opt-1", kind: "reject_all", label: "Reject all" }
    ],
    settingsLink: null,
    current: "none",
    knownPlatformIds: [],
    ...overrides
  };
}

function consentButtons(popup) {
  return [...areaHtml(popup, "behavior").matchAll(/<button[^>]*data-action="(?:consent-choice|open-cookie-settings)"[^>]*>[\s\S]*?<\/button>/g)].map(
    (match) => match[0]
  );
}

function tabMessages(popup, type) {
  return popup.state.tabMessages.filter((entry) => entry.message.type === type);
}

function behaviorText(popup) {
  return areaHtml(popup, "behavior").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

test("the site's own cookie choices show in the behavior area, one button each, refusal first", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      contentMessage: (message) => (message.type === "GET_CONSENT_OPTIONS" ? consentOptions() : { ok: true }),
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    const buttons = consentButtons(popup);
    assert.deepEqual(
      buttons.map((button) => /data-consent-option="([^"]+)"/.exec(button)?.[1]),
      ["opt-1", "opt-2", "opt-3"]
    );
    const text = buttons.map((button) => button.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    assert.match(text[0], /^모두 거절/);
    assert.match(text[1], /^필수만/);
    assert.match(text[2], /^모두 허용/);
    assert.match(text[0], /Reject all/, "with the site's own wording");
    assert.match(behaviorText(popup), /쿠키 선택/);
    // The block opens with its area.
    assert.match(areaHtml(popup, "behavior"), /data-area="behavior" aria-expanded="true"/);

    const [read] = tabMessages(popup, "GET_CONSENT_OPTIONS");
    assert.deepEqual(read.options, { documentId: "document-7" });
    const [probe] = popup.state.pageWorldCalls;
    assert.equal(probe.name, "probeConsentPlatforms");
    assert.deepEqual(probe.target, { tabId: 7, documentIds: ["document-7"] });
  } finally {
    await setLocalePreference("auto");
  }
});

test("a refusal unveily pressed on its own is said so in the popup, and a made-up via is ignored", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ current: "rejected", via: "auto" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    assert.match(behaviorText(popup), /unveily가 자동으로 거절했어요/);
  } finally {
    await setLocalePreference("auto");
  }
  try {
    const popup = await startPopup({
      locale: "ko",
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ current: "rejected", via: "<b>auto</b>" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    assert.doesNotMatch(behaviorText(popup), /자동으로 거절/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("pressing an option presses the site's button, says so, and checks the page again after 4 seconds", async () => {
  try {
    let current = "none";
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") return consentOptions({ current });
        if (message.type === "APPLY_CONSENT_CHOICE") return { ok: true, kind: "reject_all" };
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    assert.doesNotMatch(popup.element("verdict").innerHTML, /거부했는데도/);

    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-1" }) });
    await waitUntil(() => /모두 거절을 적용했어요\. 이후 요청을 확인하고 있어요/.test(behaviorText(popup)), "the applied status");
    const [apply] = tabMessages(popup, "APPLY_CONSENT_CHOICE");
    assert.deepEqual(apply, {
      message: { type: "APPLY_CONSENT_CHOICE", optionId: "opt-1", kind: "reject_all" },
      options: { documentId: "document-7" }
    });
    assert.equal(popup.state.pageWorldCalls.filter((call) => call.name === "applyConsentPlatformChoice").length, 0);

    // The content script recorded the choice (via unveily); afterwards the
    // ad company is still contacted.
    const chosenAt = Date.now();
    current = "rejected";
    popup.pageResponse.consent = {
      detected: true,
      containers: [{ text: "We use cookies", buttons: ["Reject all", "Accept all cookies"], toggles: [] }],
      cmpFrames: [],
      choice: { kind: "reject_all", at: new Date(chosenAt).toISOString(), toggles: [], via: "unveily" }
    };
    popup.networkResponse.requests.push({
      url: "https://connect.facebook.net/signals/config",
      host: "connect.facebook.net",
      type: "script",
      timeStamp: chosenAt + 3_000
    });
    const networkReads = () => popup.state.messages.filter((message) => message.type === "GET_NETWORK_ACTIVITY").length;
    assert.equal(networkReads(), 1, "no new check before the delay");
    assert.equal(popup.runTimers(4_000), 1, "one check is queued, 4 seconds out");
    await waitUntil(() => networkReads() === 2 && /현재: 모두 거절했어요/.test(behaviorText(popup)), "the page checked again");
    await waitUntil(() => /쿠키를 거부했는데도 추적이 계속돼요/.test(popup.element("verdict").innerHTML), "the new verdict");
  } finally {
    await setLocalePreference("auto");
  }
});

test("a consent platform present while its banner is hidden still offers its choices, applied through it", async () => {
  try {
    const calls = [];
    const OneTrust = {
      RejectAll: () => calls.push("RejectAll"),
      AllowAll: () => calls.push("AllowAll"),
      IsAlertBoxClosed: () => true
    };
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      pageWorld: { OneTrust },
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS"
          ? consentOptions({ source: "none", options: [], knownPlatformIds: ["onetrust-reject-all-handler", "onetrust-accept-btn-handler"] })
          : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 2, "the platform's choices");
    const [reject, accept] = consentButtons(popup);
    assert.match(reject, /data-consent-platform="reject_all"/);
    assert.match(reject, /모두 거절\(필수 제외\)/);
    assert.match(accept, /data-consent-platform="accept_all"/);
    assert.match(behaviorText(popup), /OneTrust/);
    assert.doesNotMatch(behaviorText(popup), /쿠키 선택 화면이 없어요/);

    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentPlatform: "reject_all" }) });
    await waitUntil(() => tabMessages(popup, "RECORD_CONSENT_CHOICE").length === 1, "the choice to be recorded");
    assert.deepEqual(calls, ["RejectAll"]);
    const applyCall = popup.state.pageWorldCalls.find((call) => call.name === "applyConsentPlatformChoice");
    assert.deepEqual(applyCall.args, ["onetrust", "reject_all"]);
    assert.deepEqual(applyCall.target, { tabId: 7, documentIds: ["document-7"] });
    assert.deepEqual(tabMessages(popup, "RECORD_CONSENT_CHOICE")[0], {
      message: { type: "RECORD_CONSENT_CHOICE", kind: "reject_all", via: "unveily" },
      options: { documentId: "document-7" }
    });
    assert.equal(tabMessages(popup, "APPLY_CONSENT_CHOICE").length, 0, "no banner button to press");
    await waitUntil(() => /모두 거절을 적용했어요/.test(behaviorText(popup)), "the applied status");
    assert.equal(popup.state.timers.filter((timer) => timer.delay === 4_000).length, 1);
  } finally {
    await setLocalePreference("auto");
  }
});

// Live QA (cookiebot.com): Cookiebot.submitCustomConsent stores the choice
// but leaves the visible banner open, so the user saw nothing happen. The
// site's own button closes it (and ruling R-FR4 confirms the press).
test("with the banner showing, the site's own button is pressed even when a consent platform is present", async () => {
  try {
    const calls = [];
    const Cookiebot = {
      submitCustomConsent: (...args) => calls.push(args),
      hasResponse: false,
      consent: { preferences: false, statistics: false, marketing: false }
    };
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      pageWorld: { Cookiebot },
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") {
          return consentOptions({
            options: [
              { id: "opt-1", kind: "reject_all", label: "Deny" },
              { id: "opt-2", kind: "accept_all", label: "Allow all" }
            ],
            knownPlatformIds: ["CybotCookiebotDialogBodyButtonDecline", "CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll"]
          });
        }
        if (message.type === "APPLY_CONSENT_CHOICE") return { ok: true, kind: "reject_all" };
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(
      () => popup.state.pageWorldCalls.some((call) => call.name === "probeConsentPlatforms") && consentButtons(popup).length === 2,
      "the banner's choices"
    );
    const [reject, accept] = consentButtons(popup);
    assert.match(reject, /data-consent-option="opt-1"/);
    assert.match(reject, /Deny/);
    assert.match(accept, /data-consent-option="opt-2"/);
    assert.doesNotMatch(areaHtml(popup, "behavior"), /data-consent-platform/);

    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-1" }) });
    await waitUntil(() => /모두 거절을 적용했어요/.test(behaviorText(popup)), "the applied status");
    assert.deepEqual(tabMessages(popup, "APPLY_CONSENT_CHOICE"), [
      { message: { type: "APPLY_CONSENT_CHOICE", optionId: "opt-1", kind: "reject_all" }, options: { documentId: "document-7" } }
    ]);
    assert.equal(popup.state.pageWorldCalls.filter((call) => call.name === "applyConsentPlatformChoice").length, 0);
    assert.deepEqual(calls, [], "no page-world apply");
    // The content script records a confirmed press itself.
    assert.equal(tabMessages(popup, "RECORD_CONSENT_CHOICE").length, 0);

    // A platform button left on screen from an earlier read still presses
    // the banner's own button of that kind.
    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentPlatform: "reject_all" }) });
    await waitUntil(() => tabMessages(popup, "APPLY_CONSENT_CHOICE").length === 2, "the second press");
    assert.equal(tabMessages(popup, "APPLY_CONSENT_CHOICE")[1].message.optionId, "opt-1");
    assert.deepEqual(calls, []);
  } finally {
    await setLocalePreference("auto");
  }
});

test("with the banner hidden, a consent platform's choice is applied through the platform", async () => {
  try {
    const calls = [];
    const Cookiebot = {
      submitCustomConsent: (...args) => calls.push(args),
      hasResponse: true,
      consent: { preferences: true, statistics: true, marketing: true }
    };
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      pageWorld: { Cookiebot },
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [], current: "unknown" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 2, "the platform's choices");
    const [reject] = consentButtons(popup);
    assert.match(reject, /data-consent-platform="reject_all"/);

    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentPlatform: "reject_all" }) });
    await waitUntil(() => tabMessages(popup, "RECORD_CONSENT_CHOICE").length === 1, "the choice to be recorded");
    const applyCall = popup.state.pageWorldCalls.find((call) => call.name === "applyConsentPlatformChoice");
    assert.deepEqual(applyCall.args, ["cookiebot", "reject_all"]);
    assert.deepEqual(calls, [[false, false, false]]);
    assert.equal(tabMessages(popup, "APPLY_CONSENT_CHOICE").length, 0);
  } finally {
    await setLocalePreference("auto");
  }
});

// Ruling R-P1: the pointer to the ad-cookie block arrives with that action (Task 5).
test("a site with no choice screen says so, with ad companies seen, and offers no consent buttons", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      contentMessage: (message) => (message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [] }) : { ok: true }),
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /이 사이트에는 쿠키 선택 화면이 없어요/.test(behaviorText(popup)), "the no-choice text");
    assert.match(behaviorText(popup), /광고 회사/, "ad companies were seen");
    assert.equal(consentButtons(popup).length, 0);
    assert.doesNotMatch(areaHtml(popup, "behavior"), /data-consent-(?:option|platform)|data-cookie-settings/);
    // The block points to the ad-cookie action, which is there to press.
    assert.match(visibleText(areaHtml(popup, "behavior")), /대신 아래 '할 수 있는 일'에서 이 사이트의 광고 회사 쿠키를 막을 수 있어요/);
    assert.doesNotMatch(visibleText(areaHtml(popup, "behavior")), /서드파티|브라우저 설정/, "no browser-wide advice next to it");
    assert.match(popup.element("actions").innerHTML, /data-action="block-ad-cookies"/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("a failed press shows a short error, reads the choices again, and leaves the verdict alone", async () => {
  try {
    let reads = 0;
    const popup = await startPopup({
      locale: "en",
      manualTimers: true,
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") {
          reads += 1;
          return consentOptions();
        }
        if (message.type === "APPLY_CONSENT_CHOICE") return { ok: false, code: "STALE" };
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    const level = () => /data-level="([a-z]+)"/.exec(popup.element("verdict").innerHTML)?.[1];
    const levelBefore = level();
    assert.ok(["low", "medium", "high"].includes(levelBefore), levelBefore);
    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-2" }) });
    await waitUntil(() => /couldn(?:'|&#039;)t apply/i.test(areaHtml(popup, "behavior")) && reads === 2, "the error and a fresh read");
    assert.match(areaHtml(popup, "behavior"), /consent-notice is-error/);
    assert.equal(areaState(popup, "behavior"), "ready");
    assert.equal(level(), levelBefore);
    assert.equal(popup.state.timers.filter((timer) => timer.delay === 4_000).length, 0, "nothing applied, nothing to check");
  } finally {
    await setLocalePreference("auto");
  }
});

// Final review: what the "현재" line may claim, and a consent tool's screen.
test("with no banner showing, what is chosen now is unknown, and a consent tool seen on the page is not called absent", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [], current: "unknown" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /지금 무엇을 골랐는지는 알 수 없어요/.test(behaviorText(popup)), "the unknown current line");
    assert.doesNotMatch(behaviorText(popup), /아직 고르지 않았어요/);
  } finally {
    await setLocalePreference("auto");
  }
  try {
    // A Sourcepoint banner drawn in its own frame: behavior saw the tool.
    const popup = await startPopup({
      locale: "ko",
      page: { consent: { detected: true, containers: [], cmpFrames: ["Sourcepoint"] } },
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [], current: "unknown" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /사이트의 쿠키 선택 화면을 여기서 읽을 수 없어요/.test(behaviorText(popup)), "the neutral line");
    assert.doesNotMatch(behaviorText(popup), /쿠키 선택 화면이 없어요/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("a consent tool's stored choice makes the current choice unknown, and one from an earlier visit says so", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      pageWorld: { OneTrust: { RejectAll() {}, AllowAll() {}, IsAlertBoxClosed: () => true } },
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [], current: "unknown" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 2, "the platform's choices");
    assert.match(behaviorText(popup), /지금 무엇을 골랐는지는 알 수 없어요/);
    assert.doesNotMatch(behaviorText(popup), /아직 고르지 않았어요/);
  } finally {
    await setLocalePreference("auto");
  }
  try {
    const popup = await startPopup({
      locale: "ko",
      network: {
        cookies: [{ name: "OptanonAlertBoxClosed", domain: "www.example.com", path: "/", changedThisSession: false }]
      },
      contentMessage: (message) =>
        message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [], current: "unknown" }) : { ok: true },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /현재: 이전 방문에서 이미 골랐어요/.test(behaviorText(popup)), "the earlier-visit line");
  } finally {
    await setLocalePreference("auto");
  }
});

// Ruling R-FR4: the content script answers NOT_CONFIRMED when the banner
// stayed after the press.
test("a press the site ignored is reported as not applied, with no check of the page afterwards", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") return consentOptions();
        if (message.type === "APPLY_CONSENT_CHOICE") return { ok: false, code: "NOT_CONFIRMED" };
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-1" }) });
    await waitUntil(() => /사이트에 적용하지 못했어요/.test(behaviorText(popup)), "the error");
    assert.doesNotMatch(behaviorText(popup), /모두 거절을 적용했어요/);
    assert.equal(popup.state.timers.filter((timer) => timer.delay === 4_000).length, 0);
  } finally {
    await setLocalePreference("auto");
  }
});

// Fix round 1: option ids are positions in the content script's latest read.
// While a fresh read is in flight the ids on screen may name other buttons,
// so nothing can be pressed until it lands.
test("after a STALE press, the buttons stay disabled until the fresh read lands, and a press meanwhile sends nothing", async () => {
  try {
    const reads = [];
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") {
          if (reads.length === 0) {
            reads.push("first");
            return consentOptions();
          }
          const pending = deferred();
          reads.push(pending);
          return pending.promise;
        }
        if (message.type === "APPLY_CONSENT_CHOICE") return { ok: false, code: "STALE" };
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-2" }) });
    await waitUntil(() => reads.length === 2, "the fresh read to start");
    await waitUntil(() => /사이트에 적용하지 못했어요/.test(behaviorText(popup)), "the error");
    assert.ok(consentButtons(popup).every((button) => / disabled/.test(button)), "disabled while the read is in flight");

    // The banner lost its necessary-only button: opt-2 now names accept.
    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-2" }) });
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(tabMessages(popup, "APPLY_CONSENT_CHOICE").length, 1, "nothing is sent during the read");

    reads[1].resolve(
      consentOptions({
        options: [
          { id: "opt-1", kind: "reject_all", label: "Reject all" },
          { id: "opt-2", kind: "accept_all", label: "Accept all cookies" }
        ]
      })
    );
    await waitUntil(() => consentButtons(popup).length === 2 && consentButtons(popup).every((button) => !/ disabled/.test(button)), "the fresh choices");
    assert.match(consentButtons(popup)[1], /data-consent-option="opt-2"[\s\S]*모두 허용/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("a press the page answers with another kind counts as a failure, and no check is queued", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") return consentOptions();
        if (message.type === "APPLY_CONSENT_CHOICE") return { ok: true, kind: "accept_all" };
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 3, "the cookie choices");
    await popup.element("areas").dispatch("click", { target: control({ action: "consent-choice", consentOption: "opt-2" }) });
    await waitUntil(() => /사이트에 적용하지 못했어요\. 사이트 화면에서 직접 골라 주세요/.test(behaviorText(popup)), "the error");
    assert.doesNotMatch(behaviorText(popup), /적용했어요\./);
    assert.match(areaHtml(popup, "behavior"), /consent-notice is-error/);
    assert.equal(popup.state.timers.filter((timer) => timer.delay === 4_000).length, 0);
  } finally {
    await setLocalePreference("auto");
  }
});

test("a page whose consent read and platform probe both fail keeps its verdict and shows no block", async () => {
  try {
    const hostile = new Proxy({}, { get() { throw new Error("hostile"); } });
    const popup = await startPopup({
      locale: "en",
      pageWorld: { OneTrust: hostile, Cookiebot: hostile },
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") throw new Error("Could not establish connection. Receiving end does not exist.");
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => areaState(popup, "behavior") === "ready" && popup.state.pageWorldCalls.length === 1, "the verdict and the probe");
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.doesNotMatch(areaHtml(popup, "behavior"), /consent-choices/);
    assert.match(popup.element("verdict").innerHTML, /data-level="(?:low|medium|high)"/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("opening the site's cookie settings reads the choices again 800 ms later", async () => {
  try {
    let opened = false;
    const popup = await startPopup({
      locale: "ko",
      manualTimers: true,
      contentMessage: (message) => {
        if (message.type === "GET_CONSENT_OPTIONS") {
          return opened
            ? consentOptions()
            : consentOptions({ source: "settings_link", options: [], settingsLink: { id: "link-1", label: "쿠키 설정" } });
        }
        if (message.type === "OPEN_COOKIE_SETTINGS") {
          opened = true;
          return { ok: true };
        }
        return { ok: true };
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => consentButtons(popup).length === 1, "the settings button");
    assert.match(consentButtons(popup)[0], /data-cookie-settings="link-1"/);
    assert.match(consentButtons(popup)[0], /사이트의 쿠키 설정 열기/);
    await popup.element("areas").dispatch("click", { target: control({ action: "open-cookie-settings", cookieSettings: "link-1" }) });
    await waitUntil(() => popup.state.timers.some((timer) => timer.delay === 800), "the re-read to be queued");
    assert.deepEqual(tabMessages(popup, "OPEN_COOKIE_SETTINGS")[0].message, { type: "OPEN_COOKIE_SETTINGS", linkId: "link-1" });
    popup.runTimers(800);
    await waitUntil(() => consentButtons(popup).length === 3, "the banner's choices");
  } finally {
    await setLocalePreference("auto");
  }
});

// Spec §5: in Korea a banner without a refusal is information, not a finding.
test("a Korean banner without a refusal option shows the plain note and keeps the level", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      page: {
        lang: "ko",
        consent: { detected: true, containers: [{ text: "쿠키를 사용해요", buttons: ["모두 동의"], toggles: [] }], cmpFrames: [] }
      },
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => areaState(popup, "behavior") === "ready", "the behavior area");
    assert.match(behaviorText(popup), /쿠키 배너에 거절 버튼이 없어요\. 이 사이트의 지역 기준으로는 위반은 아니에요/);
    assert.match(areaHtml(popup, "behavior"), /class="level-pill level-medium"/, "ad companies alone set the level");
  } finally {
    await setLocalePreference("auto");
  }
});

// --- Blocking the ad companies' cookies on this site (spec §4) --------------

// Visible text: tags dropped, the entities escapeHtml writes decoded.
function visibleText(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

function actionsText(popup) {
  return visibleText(popup.element("actions").innerHTML);
}

function messagesOf(popup, type) {
  return popup.state.messages.filter((message) => message.type === type);
}

// The worker's side: blocked domains per site, as GET_COOKIE_BLOCK_STATE tells them.
function cookieBlockWorker({ blockResponse } = {}) {
  const worker = { domains: [], permission: false };
  worker.handle = (message) => {
    if (message.type === "GET_COOKIE_BLOCK_STATE") {
      return { ok: true, site: "example.com", domains: worker.domains, via: worker.domains.length ? "button" : null, permission: worker.permission };
    }
    if (message.type === "BLOCK_AD_COOKIES") {
      if (blockResponse) return blockResponse;
      worker.permission = true;
      worker.domains = ["facebook.net", "facebook.com", "criteo.net"];
      return { ok: true, site: "example.com", domains: worker.domains };
    }
    if (message.type === "UNBLOCK_AD_COOKIES") {
      worker.domains = [];
      return { ok: true };
    }
    if (message.type === "QUEUE_AD_COOKIE_BLOCK") return { ok: true };
    return { ok: false };
  };
  return worker;
}

test("pressing the ad-cookie action asks for the permission in the click, blocks, and shows the block with an undo", async () => {
  try {
    const worker = cookieBlockWorker();
    const popup = await startPopup({
      locale: "ko",
      permissionRequest: () => true,
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the ad-cookie action");
    assert.match(actionsText(popup), /이 사이트의 광고 회사 쿠키 막기/);
    assert.doesNotMatch(actionsText(popup), /서드파티|브라우저 설정/);
    // The popup asks the worker for this page's state on open.
    assert.deepEqual(messagesOf(popup, "GET_COOKIE_BLOCK_STATE"), [
      { type: "GET_COOKIE_BLOCK_STATE", tabId: 7, documentId: "document-7" }
    ]);

    const click = popup.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    // Chrome asks only inside the user's click: the request is made before
    // anything is awaited, and before the worker is told to block.
    assert.deepEqual(
      popup.state.permissionRequests.map((entry) => entry.details),
      [{ permissions: ["contentSettings"] }]
    );
    assert.equal(messagesOf(popup, "BLOCK_AD_COOKIES").length, 0);
    // Chrome's prompt may close the popup: the worker is told first, so it
    // can block once the permission is added even if this popup is gone.
    const [{ messagesBefore }] = popup.state.permissionRequests;
    assert.deepEqual(popup.state.messages[messagesBefore - 1], { type: "QUEUE_AD_COOKIE_BLOCK", tabId: 7, documentId: "document-7" });
    assert.equal(messagesOf(popup, "QUEUE_AD_COOKIE_BLOCK").length, 1);
    await click;

    await waitUntil(() => /data-action="unblock-ad-cookies"/.test(popup.element("actions").innerHTML), "the blocked state");
    // facebook.net and facebook.com are one company (Meta), criteo.net another.
    assert.match(actionsText(popup), /광고 회사 2곳의 쿠키를 이 사이트에서 막고 있어요 \(요청 자체는 막지 않아요\)/);
    assert.match(actionsText(popup), /되돌리기/);
    assert.doesNotMatch(popup.element("actions").innerHTML, /data-action="block-ad-cookies"/);
    // The popup sends no domain list: the worker uses its own observations.
    assert.deepEqual(messagesOf(popup, "BLOCK_AD_COOKIES"), [{ type: "BLOCK_AD_COOKIES", tabId: 7, documentId: "document-7" }]);
    const types = popup.state.messages.map((message) => message.type);
    assert.ok(types.lastIndexOf("GET_COOKIE_BLOCK_STATE") > types.indexOf("BLOCK_AD_COOKIES"), "the state is read again after blocking");
    assert.equal(messagesOf(popup, "GET_NETWORK_ACTIVITY").length, 1, "the page is not analysed again");

    await popup.element("actions").dispatch("click", { target: control({ action: "unblock-ad-cookies" }) });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the action back after undo");
    assert.deepEqual(messagesOf(popup, "UNBLOCK_AD_COOKIES"), [{ type: "UNBLOCK_AD_COOKIES", site: "example.com" }]);
    assert.equal(messagesOf(popup, "GET_COOKIE_BLOCK_STATE").length, 3);
    assert.equal(popup.state.permissionRequests.length, 1, "undoing asks for nothing");
  } finally {
    await setLocalePreference("auto");
  }
});

test("with the permission already granted, a press blocks at once: no prompt and no queued block", async () => {
  try {
    const worker = cookieBlockWorker();
    worker.permission = true;
    const popup = await startPopup({
      locale: "ko",
      permissionRequest: () => assert.fail("no prompt when the permission is already granted"),
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the ad-cookie action");
    await waitUntil(() => messagesOf(popup, "GET_COOKIE_BLOCK_STATE").length === 1, "the state read");
    await popup.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    await waitUntil(() => /data-action="unblock-ad-cookies"/.test(popup.element("actions").innerHTML), "the blocked state");
    assert.equal(popup.state.permissionRequests.length, 0);
    assert.equal(messagesOf(popup, "QUEUE_AD_COOKIE_BLOCK").length, 0);
    assert.deepEqual(messagesOf(popup, "BLOCK_AD_COOKIES"), [{ type: "BLOCK_AD_COOKIES", tabId: 7, documentId: "document-7" }]);

    // Removed since the popup opened: the worker says so, and the next press asks again.
    const revoked = cookieBlockWorker({ blockResponse: { ok: false, code: "NO_PERMISSION" } });
    revoked.permission = true;
    const again = await startPopup({
      locale: "ko",
      permissionRequest: () => false,
      cookieBlockMessage: revoked.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => messagesOf(again, "GET_COOKIE_BLOCK_STATE").length === 1 && /data-action="block-ad-cookies"/.test(again.element("actions").innerHTML), "the ad-cookie action");
    await again.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    await waitUntil(() => /Chrome 권한을 허용해야 막을 수 있어요/.test(actionsText(again)), "the permission note");
    assert.equal(again.state.permissionRequests.length, 0);
    await again.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    assert.equal(again.state.permissionRequests.length, 1, "the second press asks for the permission");
    assert.equal(messagesOf(again, "QUEUE_AD_COOKIE_BLOCK").length, 1);
  } finally {
    await setLocalePreference("auto");
  }
});

// Ruling R-T5a (b): Kakao's and Naver's ad tags are on protected domains.
// Without a dedicated ad host to block, the popup offers no dead-end button.
test("a site whose ad companies have nothing blockable keeps the browser-setting advice and offers no block", async () => {
  try {
    const popup = await startPopup({
      locale: "ko",
      permissionRequest: () => assert.fail("no prompt for a site with nothing to block"),
      network: {
        requests: [
          { url: "https://www.example.com/app.js", host: "www.example.com", type: "script", timeStamp: Date.now() },
          { url: "https://kakao.com/:segment", host: "kakao.com", type: "script", timeStamp: Date.now() },
          { url: "https://www.kakao.com/:segment", host: "www.kakao.com", type: "script", timeStamp: Date.now() }
        ]
      },
      // The user's own rule calls kakao.com itself advertising: a protected
      // domain, and no dedicated ad host to block instead.
      storage: {
        customVendorRules: [
          { id: "rule-1", vendor: "Kakao Ads", patterns: ["kakao.com"], category: "advertising", risk: "tracking", expectedPolicySections: ["third_party"] }
        ]
      },
      contentMessage: (message) => (message.type === "GET_CONSENT_OPTIONS" ? consentOptions({ source: "none", options: [] }) : { ok: true }),
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /이 사이트에는 쿠키 선택 화면이 없어요/.test(behaviorText(popup)), "the no-choice text");
    assert.match(behaviorText(popup), /광고 회사/, "ad companies were seen");
    assert.match(actionsText(popup), /브라우저 설정에서 서드파티 쿠키를 차단하세요/);
    assert.doesNotMatch(popup.element("actions").innerHTML, /data-action="block-ad-cookies"/);
    const behavior = visibleText(areaHtml(popup, "behavior"));
    assert.doesNotMatch(behavior, /광고 회사 쿠키를 막을 수 있어요/, "no pointer to a block that cannot work");
    assert.match(behavior, /브라우저 설정에서 서드파티 쿠키를 차단하면 줄일 수 있어요/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("Kakao's and Naver's ad hosts can be blocked on the site", async () => {
  try {
    const worker = cookieBlockWorker();
    const popup = await startPopup({
      locale: "ko",
      network: {
        requests: [
          { url: "https://www.example.com/app.js", host: "www.example.com", type: "script", timeStamp: Date.now() },
          { url: "https://bc.ds.kakao.com/:segment", host: "bc.ds.kakao.com", type: "script", timeStamp: Date.now() },
          { url: "https://siape.veta.naver.com/:segment", host: "siape.veta.naver.com", type: "script", timeStamp: Date.now() }
        ]
      },
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the ad-cookie action");
    assert.doesNotMatch(actionsText(popup), /서드파티|브라우저 설정/);
    assert.match(visibleText(areaHtml(popup, "behavior")), /이 사이트의 광고 회사 쿠키를 막으면 줄일 수 있어요/);
  } finally {
    await setLocalePreference("auto");
  }
});

test("a refused permission blocks nothing and says the permission is needed", async () => {
  try {
    const worker = cookieBlockWorker();
    const popup = await startPopup({
      locale: "ko",
      permissionRequest: () => false,
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the ad-cookie action");
    await popup.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    await waitUntil(() => /Chrome 권한을 허용해야 막을 수 있어요/.test(actionsText(popup)), "the permission note");
    assert.match(popup.element("actions").innerHTML, /class="action-note is-error" role="status"/);
    assert.equal(messagesOf(popup, "BLOCK_AD_COOKIES").length, 0);
    assert.match(popup.element("actions").innerHTML, /data-action="block-ad-cookies"(?! disabled)/, "it can be pressed again");

    // A permission prompt that fails counts as refused.
    const failing = await startPopup({
      locale: "ko",
      permissionRequest: () => {
        throw new Error("prompt failed");
      },
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(failing.element("actions").innerHTML), "the ad-cookie action");
    await failing.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    await waitUntil(() => /Chrome 권한을 허용해야 막을 수 있어요/.test(actionsText(failing)), "the permission note");
    assert.equal(messagesOf(failing, "BLOCK_AD_COOKIES").length, 0);
  } finally {
    await setLocalePreference("auto");
  }
});

test("without trusted local storage the action asks for no permission and blocks nothing", async () => {
  try {
    const worker = cookieBlockWorker();
    const popup = await startPopup({
      locale: "ko",
      storageTrusted: false,
      permissionRequest: () => true,
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the ad-cookie action");
    await popup.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    // Without storage the saved language cannot be read: Chrome's (English) is used.
    await waitUntil(() => /Couldn't block the cookies/.test(actionsText(popup)), "the failure note");
    assert.equal(popup.state.permissionRequests.length, 0);
    assert.equal(messagesOf(popup, "GET_COOKIE_BLOCK_STATE").length + messagesOf(popup, "BLOCK_AD_COOKIES").length, 0);
  } finally {
    await setLocalePreference("auto");
  }
});

test("when the worker finds no ad company to block, or fails, the action says so", async () => {
  try {
    for (const [blockResponse, pattern] of [
      [{ ok: false, code: "NO_AD_COMPANIES" }, /이 사이트에서 막을 광고 회사 쿠키가 없어요/],
      [{ ok: false, code: "NO_PERMISSION" }, /Chrome 권한을 허용해야 막을 수 있어요/],
      [{ ok: false, error: "Background request failed" }, /쿠키를 막지 못했어요/]
    ]) {
      const worker = cookieBlockWorker({ blockResponse });
      const popup = await startPopup({
        locale: "ko",
        permissionRequest: () => true,
        cookieBlockMessage: worker.handle,
        fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
      });
      await waitUntil(() => /data-action="block-ad-cookies"/.test(popup.element("actions").innerHTML), "the ad-cookie action");
      await popup.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
      await waitUntil(() => pattern.test(actionsText(popup)), String(pattern));
      assert.doesNotMatch(popup.element("actions").innerHTML, /unblock-ad-cookies/);
    }
  } finally {
    await setLocalePreference("auto");
  }
});

test("a site blocked earlier opens with its block and undo, and a stale page is told to reopen", async () => {
  try {
    const worker = cookieBlockWorker();
    worker.domains = ["criteo.net"];
    worker.permission = true;
    const popup = await startPopup({
      locale: "en",
      cookieBlockMessage: worker.handle,
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="unblock-ad-cookies"/.test(popup.element("actions").innerHTML), "the blocked state");
    assert.match(actionsText(popup), /Ad-company cookies blocked on this site: 1 \(the requests themselves still go out\)\./);
    assert.doesNotMatch(actionsText(popup), /[가-힣]/);

    worker.handle = (message) => (message.type === "UNBLOCK_AD_COOKIES" ? { ok: false, code: "UNBLOCK_FAILED" } : { ok: true, site: "example.com", domains: ["criteo.net"], via: "button", permission: true });
    const failing = await startPopup({
      locale: "en",
      cookieBlockMessage: (message) => worker.handle(message),
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="unblock-ad-cookies"/.test(failing.element("actions").innerHTML), "the blocked state");
    await failing.element("actions").dispatch("click", { target: control({ action: "unblock-ad-cookies" }) });
    await waitUntil(() => /Couldn't undo it/.test(actionsText(failing)), "the undo failure");
    assert.match(failing.element("actions").innerHTML, /data-action="unblock-ad-cookies"/, "still blocked, still undoable");

    const stale = await startPopup({
      locale: "en",
      permissionRequest: () => true,
      cookieBlockMessage: (message) => (message.type === "BLOCK_AD_COOKIES" ? { ok: false, code: "STALE_PAGE" } : { ok: false, code: "STALE_PAGE" }),
      fetchSiteDocument: async () => ({ ok: false, code: "FETCH_FAILED" })
    });
    await waitUntil(() => /data-action="block-ad-cookies"/.test(stale.element("actions").innerHTML), "the ad-cookie action");
    await stale.element("actions").dispatch("click", { target: control({ action: "block-ad-cookies" }) });
    await waitUntil(() => /The page changed while unveily was checking it/.test(stale.element("status").textContent), "the page-changed status");
  } finally {
    await setLocalePreference("auto");
  }
});
