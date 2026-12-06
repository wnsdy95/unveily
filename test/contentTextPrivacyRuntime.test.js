import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { analyzeBehavior } from "../src/behavior.js";
import { rankDocumentLinks } from "../src/documentLinks.js";

const contentSource = await readFile(new URL("../src/content.js", import.meta.url), "utf8");
const popupSource = await readFile(new URL("../src/popup.js", import.meta.url), "utf8");
const DEFAULT_PAGE_URL = "https://content.example/privacy";
let mockBaseUrl = DEFAULT_PAGE_URL;

class MockElement {
  constructor(tagName, attributes = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.childNodes = [];
    this.parentNode = null;
    this.parentElement = null;
    this.hidden = false;
    this.id = String(attributes.id || "");
    this.className = String(attributes.class || "");
    this.labels = [];
    this.type = String(attributes.type || "");
    this.required = false;
    this.checked = false;
    this.isConnected = true;
    this.dataset = {};
    this.isContentEditable = attributes.isContentEditable === true;
    this.attributes = new Map(Object.entries(attributes));
    this._style = {};
  }

  appendChild(node) {
    node.parentNode = this;
    node.parentElement = this;
    this.childNodes.push(node);
    setConnected(node, this.isConnected);
    return node;
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  attachShadow() {
    const button = new MockElement("button");
    return {
      innerHTML: "",
      querySelector(selector) {
        return selector === "button" ? button : null;
      }
    };
  }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.childNodes.indexOf(this);
    if (index >= 0) this.parentNode.childNodes.splice(index, 1);
    this.parentNode = null;
    this.parentElement = null;
    setConnected(this, false);
  }

  getRootNode() {
    let current = this;
    while (current?.parentNode) current = current.parentNode;
    return current;
  }

  contains(node) {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) return true;
    }
    return false;
  }

  getBoundingClientRect() {
    return this._rect || { x: 0, y: 0, width: 0, height: 0 };
  }

  // Like the DOM: an anchor's href property is its resolved absolute URL.
  get href() {
    if (this.tagName !== "A" && this.tagName !== "AREA") return undefined;
    const raw = this.getAttribute("href");
    if (raw === null) return "";
    try {
      return new URL(raw, mockBaseUrl).href;
    } catch {
      return raw;
    }
  }

  scrollIntoView(options) {
    this.scrolledIntoView = options;
  }

  // A site's own click handler runs inside click(), as in a browser.
  click() {
    this.clicks = (this.clicks || 0) + 1;
    this.onClick?.();
  }

  matches(selector) {
    if (selector === "main, article, section, [role='main'], body") {
      return ["BODY", "MAIN", "ARTICLE", "SECTION"].includes(this.tagName);
    }
    if (selector === "button, [role='button'], a") {
      return ["BUTTON", "A"].includes(this.tagName) || this.getAttribute("role") === "button";
    }
    if (selector.includes("[role='dialog']")) {
      if (this.getAttribute("role") === "dialog" || this.tagName === "DIALOG") return true;
      // The consent candidate selector also matches by id, class and label.
      if (!selector.includes("[id*='consent' i]")) return false;
      const names = `${this.getAttribute("id") || ""} ${this.getAttribute("class") || ""}`.toLowerCase();
      const label = String(this.getAttribute("aria-label") || "").toLowerCase();
      return (
        ["cookie", "consent", "cmp", "onetrust", "cookiebot", "didomi", "quantcast", "trustarc", "gdpr"].some((word) => names.includes(word)) ||
        ["cookie", "consent"].some((word) => label.includes(word))
      );
    }
    if (selector === "iframe") return this.tagName === "IFRAME";
    if (selector === "input, textarea, select") {
      return ["INPUT", "TEXTAREA", "SELECT"].includes(this.tagName);
    }
    if (selector.includes("p, li, dt, dd, blockquote")) {
      return ["P", "DIV", "MAIN", "ARTICLE", "SECTION"].includes(this.tagName);
    }
    return false;
  }
}

// Like the DOM: a removed subtree is disconnected, and one added back is not.
function setConnected(node, connected) {
  if (node.nodeType !== 1) return;
  node.isConnected = connected;
  for (const child of node.childNodes) setConnected(child, connected);
}

class MockText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.childNodes = [];
    this.parentNode = null;
    this.parentElement = null;
  }
}

class MockDocument {
  constructor(documentElement, body) {
    this.documentElement = documentElement;
    this.body = body;
    this.title = "Controlled privacy page";
    this.designMode = "off";
    this.visibilityState = "visible";
    this.readyState = "complete";
    this.prerendering = false;
    this.eventListeners = new Map();
  }

  createTreeWalker(root) {
    let current = root;
    return {
      get currentNode() {
        return current;
      },
      nextNode() {
        if (current?.childNodes?.length) {
          current = current.childNodes[0];
          return current;
        }
        while (current && current !== root) {
          const parent = current.parentNode;
          const index = parent.childNodes.indexOf(current);
          if (index + 1 < parent.childNodes.length) {
            current = parent.childNodes[index + 1];
            return current;
          }
          current = parent;
        }
        current = null;
        return null;
      },
      lastChild() {
        if (!current?.childNodes?.length) return null;
        current = current.childNodes.at(-1);
        return current;
      },
      // Reverse document order, like TreeWalker.previousNode().
      previousNode() {
        if (!current || current === root) return null;
        const parent = current.parentNode;
        const index = parent.childNodes.indexOf(current);
        if (index > 0) {
          current = parent.childNodes[index - 1];
          while (current.childNodes.length) current = current.childNodes.at(-1);
          return current;
        }
        current = parent;
        return current;
      }
    };
  }

  getElementById(id) {
    const find = (node) => {
      if (node.nodeType === 1 && (node.id === id || node.getAttribute("id") === id)) return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    return id ? find(this.documentElement) : null;
  }

  createElement(tagName) {
    return new MockElement(tagName);
  }

  addEventListener(type, listener) {
    const listeners = this.eventListeners.get(type) || new Set();
    listeners.add(listener);
    this.eventListeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.eventListeners.get(type)?.delete(listener);
  }

  dispatch(type, event = {}) {
    for (const listener of this.eventListeners.get(type) || []) listener(event);
  }
}

function createContext() {
  const budget = {
    takeNode: () => true,
    takeStyle: () => true,
    check: () => true,
    get exhausted() {
      return false;
    }
  };
  return {
    budget,
    visibilityCache: new WeakMap(),
    closestCache: new WeakMap(),
    textCache: new WeakMap(),
    userInputCache: new WeakMap(),
    userInputStyleCache: new WeakMap(),
    headingHintCount: null
  };
}

function pageLocation(pageUrl) {
  const parsed = new URL(pageUrl);
  return {
    href: parsed.href,
    hostname: parsed.hostname,
    origin: parsed.origin,
    pathname: parsed.pathname
  };
}

function loadContentRuntime(
  document,
  {
    automaticAllowed = false,
    deferObservationSettings = false,
    pageUrl = DEFAULT_PAGE_URL,
    settingsExtra = null
  } = {}
) {
  mockBaseUrl = pageUrl;
  let messageListener = null;
  let currentAutomaticAllowed = automaticAllowed;
  const messages = [];
  const mutationObservers = [];
  const timers = new Map();
  const pendingObservationSettingsCallbacks = [];
  const windowEventListeners = new Map();
  let nextTimerId = 1;
  const emptyStorage = { length: 0, key: () => null };
  const sandbox = {
    Document: MockDocument,
    Element: MockElement,
    Intl,
    Map,
    NodeFilter: { SHOW_ALL: 0xffffffff },
    Set,
    URL,
    WeakMap,
    chrome: {
      runtime: {
        lastError: null,
        onMessage: {
          addListener(listener) {
            messageListener = listener;
          }
        },
        sendMessage(message, callback) {
          messages.push(message);
          if (message?.type === "GET_OBSERVATION_SETTINGS") {
            if (deferObservationSettings) {
              pendingObservationSettingsCallbacks.push(callback);
            } else {
              callback?.({
                ok: true,
                settings: {
                  enabled: currentAutomaticAllowed,
                  allowed: currentAutomaticAllowed,
                  ...(settingsExtra || {})
                }
              });
            }
          } else if (message?.type === "PAGE_RISK_SCAN") {
            callback?.({ ok: true, indicator: { level: "unknown" } });
          } else {
            callback?.(null);
          }
        }
      }
    },
    document,
    globalThis: null,
    location: pageLocation(pageUrl),
    navigator: { language: "en", languages: ["en"] },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.options = null;
        this.active = false;
        mutationObservers.push(this);
      }

      observe(_target, options) {
        this.options = options;
        this.active = true;
      }

      disconnect() {
        this.active = false;
      }
    },
    window: {
      getComputedStyle(element) {
        return {
          display: "block",
          visibility: "visible",
          opacity: "1",
          contentVisibility: "visible",
          ...element?._style
        };
      },
      localStorage: emptyStorage,
      sessionStorage: emptyStorage,
      addEventListener(type, listener) {
        const listeners = windowEventListeners.get(type) || new Set();
        listeners.add(listener);
        windowEventListeners.set(type, listeners);
      },
      removeEventListener(type, listener) {
        windowEventListeners.get(type)?.delete(listener);
      },
      clearTimeout(timerId) {
        timers.delete(timerId);
      },
      setTimeout(callback, delay) {
        const timerId = nextTimerId;
        nextTimerId += 1;
        timers.set(timerId, { callback, delay });
        return timerId;
      }
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.__unveilyDomWorkLimits = {
    createContext,
    collectMutationRoots: () => []
  };
  vm.runInNewContext(contentSource, sandbox, { filename: "content-text-privacy-runtime.js" });
  assert.equal(typeof messageListener, "function");
  return {
    messages,
    mutationObservers,
    timers,
    // `response` is read when asked, so an answer sent later shows too.
    dispatchMessage(message) {
      let response = null;
      const asynchronous = messageListener(message, {}, (value) => {
        response = value;
      });
      return {
        asynchronous,
        get response() {
          return response;
        }
      };
    },
    dispatchWindow(type, event = {}) {
      for (const listener of windowEventListeners.get(type) || []) listener(event);
    },
    resolveObservationSettings(allowed = currentAutomaticAllowed) {
      const callback = pendingObservationSettingsCallbacks.shift();
      assert.equal(typeof callback, "function");
      callback({ ok: true, settings: { enabled: allowed, allowed } });
    },
    setAutomaticAllowed(allowed) {
      currentAutomaticAllowed = allowed === true;
    },
    readPage() {
    let response = null;
    const asynchronous = messageListener({ type: "GET_PAGE_TEXT" }, {}, (value) => {
      response = value;
    });
    assert.equal(asynchronous, false);
    return response;
    },
    runTimerWithDelay(delay) {
      const entry = Array.from(timers.entries()).find(([, timer]) => timer.delay === delay);
      assert.ok(entry, `timer with delay ${delay} should exist`);
      timers.delete(entry[0]);
      entry[1].callback();
    }
  };
}

test("content page reader omits editable and form-control sentinels but keeps value-free metadata", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(
    new MockText(
      `Privacy policy and terms. Personal data retention and third-party sharing are described here. ${"public notice ".repeat(12)}`
    )
  );
  const textarea = body.appendChild(new MockElement("textarea", { name: "draft" }));
  textarea.appendChild(new MockText("CONTENT_TEXTAREA_PRIVATE_SENTINEL"));
  const editor = body.appendChild(new MockElement("div", { contenteditable: "true" }));
  editor.appendChild(new MockElement("span")).appendChild(new MockText("CONTENT_EDITABLE_PRIVATE_SENTINEL"));
  body.appendChild(new MockElement("div", { role: "searchbox" })).appendChild(
    new MockText("CONTENT_ROLE_PRIVATE_SENTINEL")
  );
  const select = body.appendChild(new MockElement("select", { name: "country" }));
  select.appendChild(new MockElement("option")).appendChild(new MockText("CONTENT_OPTION_PRIVATE_SENTINEL"));
  const cssEditor = body.appendChild(new MockElement("div"));
  cssEditor._style.userModify = "read-write-plaintext-only";
  cssEditor.appendChild(new MockText("CONTENT_CSS_EDITOR_PRIVATE_SENTINEL"));

  const runtime = loadContentRuntime(new MockDocument(html, body));
  const result = runtime.readPage();

  assert.match(result.text, /Privacy policy and terms/);
  for (const sentinel of [
    "CONTENT_TEXTAREA_PRIVATE_SENTINEL",
    "CONTENT_EDITABLE_PRIVATE_SENTINEL",
    "CONTENT_ROLE_PRIVATE_SENTINEL",
    "CONTENT_OPTION_PRIVATE_SENTINEL",
    "CONTENT_CSS_EDITOR_PRIVATE_SENTINEL"
  ]) {
    assert.doesNotMatch(result.text, new RegExp(sentinel));
    assert.doesNotMatch(JSON.stringify(result.forms), new RegExp(sentinel));
  }
  assert.deepEqual(
    Array.from(result.forms.fields, (field) => ({ tag: field.tag, name: field.name })),
    [
      { tag: "textarea", name: "draft" },
      { tag: "select", name: "country" }
    ]
  );
});

test("content page reader reports when the page text was cut at the analysis limit", () => {
  const longHtml = new MockElement("html");
  const longBody = longHtml.appendChild(new MockElement("body"));
  longBody.appendChild(new MockText(`Privacy policy. ${"We collect personal data. ".repeat(6_000)}`));
  const shortHtml = new MockElement("html");
  const shortBody = shortHtml.appendChild(new MockElement("body"));
  shortBody.appendChild(new MockText("Privacy policy. We collect personal data."));

  const long = loadContentRuntime(new MockDocument(longHtml, longBody)).readPage();
  const short = loadContentRuntime(new MockDocument(shortHtml, shortBody)).readPage();
  assert.ok(long.text.length <= 120000);
  assert.equal(long.textTruncated, true);
  assert.equal(short.textTruncated, false);
});

test("content page reader returns no page text for a design-mode document", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText("CONTENT_DESIGN_MODE_PRIVATE_SENTINEL privacy policy"));
  const document = new MockDocument(html, body);
  document.designMode = "on";

  const result = loadContentRuntime(document).readPage();
  assert.equal(result.text, "");
});

test("content risk observer ignores mutations confined to editable subtrees", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const publicText = body.appendChild(
    new MockText(`Privacy policy personal data retention. ${"public policy text ".repeat(80)}`)
  );
  const editor = body.appendChild(new MockElement("div", { contenteditable: "true" }));
  const privateText = editor.appendChild(new MockText("MUTATION_PRIVATE_SENTINEL"));
  const runtime = loadContentRuntime(new MockDocument(html, body), { automaticAllowed: true });

  runtime.runTimerWithDelay(900);
  const riskObserver = runtime.mutationObservers.find(
    (observer) => observer.options?.characterData === true
  );
  assert.ok(riskObserver, "risk mutation observer should be active");

  const timerCountBeforeEditableMutation = runtime.timers.size;
  riskObserver.callback([{ type: "characterData", target: privateText }]);
  assert.equal(runtime.timers.size, timerCountBeforeEditableMutation);

  riskObserver.callback([{ type: "characterData", target: publicText }]);
  assert.equal(runtime.timers.size, timerCountBeforeEditableMutation + 1);
});

test("hidden tabs disconnect automatic DOM observers and resume them when visible", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText(`Privacy policy personal data retention. ${"public policy text ".repeat(80)}`));
  const document = new MockDocument(html, body);
  const runtime = loadContentRuntime(document, { automaticAllowed: true });

  assert.ok(runtime.mutationObservers.some((observer) => observer.active));
  assert.ok(runtime.timers.size >= 1);

  document.visibilityState = "hidden";
  document.dispatch("visibilitychange");

  assert.equal(runtime.mutationObservers.some((observer) => observer.active), false);
  assert.equal(runtime.timers.size, 0);

  document.visibilityState = "visible";
  document.dispatch("visibilitychange");

  assert.ok(runtime.mutationObservers.some((observer) => observer.active));
  assert.ok(Array.from(runtime.timers.values()).some((timer) => timer.delay === 300));
});

test("defers automatic observation until a trusted prerender activation", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText(`Privacy policy personal data retention. ${"public policy text ".repeat(80)}`));
  const document = new MockDocument(html, body);
  document.prerendering = true;
  document.visibilityState = "hidden";
  const runtime = loadContentRuntime(document, { automaticAllowed: true });

  assert.equal(runtime.messages.some((message) => message.type === "GET_OBSERVATION_SETTINGS"), false);
  assert.equal(runtime.mutationObservers.some((observer) => observer.active), false);
  assert.equal(runtime.timers.size, 0);

  document.prerendering = false;
  for (let index = 0; index < 100; index += 1) {
    document.dispatch("prerenderingchange", { isTrusted: false });
  }
  assert.equal(runtime.messages.some((message) => message.type === "GET_OBSERVATION_SETTINGS"), false);

  document.visibilityState = "visible";
  document.dispatch("prerenderingchange", { isTrusted: true });
  assert.equal(
    runtime.messages.filter((message) => message.type === "GET_OBSERVATION_SETTINGS").length,
    1
  );
  assert.ok(runtime.mutationObservers.some((observer) => observer.active));
  assert.ok(Array.from(runtime.timers.values()).some((timer) => timer.delay === 900));

  document.dispatch("prerenderingchange", { isTrusted: true });
  assert.equal(
    runtime.messages.filter((message) => message.type === "GET_OBSERVATION_SETTINGS").length,
    1,
    "the activation listener is removed after the first trusted activation"
  );
});

test("fails closed and reloads observation settings across BFCache restores", () => {
  const enabledHtml = new MockElement("html");
  const enabledBody = enabledHtml.appendChild(new MockElement("body"));
  enabledBody.appendChild(new MockText(`Privacy policy. ${"public policy text ".repeat(80)}`));
  const enabledDocument = new MockDocument(enabledHtml, enabledBody);
  const enabledRuntime = loadContentRuntime(enabledDocument, { automaticAllowed: true });
  assert.ok(enabledRuntime.mutationObservers.some((observer) => observer.active));

  const initialRequestCount = enabledRuntime.messages.length;
  for (let index = 0; index < 100; index += 1) {
    enabledRuntime.dispatchWindow("pagehide", { isTrusted: false, persisted: true });
    enabledRuntime.dispatchWindow("pageshow", { isTrusted: false, persisted: true });
  }
  assert.equal(enabledRuntime.messages.length, initialRequestCount);
  assert.ok(enabledRuntime.mutationObservers.some((observer) => observer.active));

  enabledRuntime.setAutomaticAllowed(false);
  enabledRuntime.dispatchWindow("pagehide", { isTrusted: true, persisted: true });
  assert.equal(enabledRuntime.mutationObservers.some((observer) => observer.active), false);
  assert.equal(enabledRuntime.timers.size, 0);
  enabledRuntime.dispatchWindow("pageshow", { isTrusted: true, persisted: true });
  assert.equal(
    enabledRuntime.messages.filter((message) => message.type === "GET_OBSERVATION_SETTINGS").length,
    2
  );
  assert.equal(enabledRuntime.mutationObservers.some((observer) => observer.active), false);
  assert.equal(enabledRuntime.timers.size, 0);
  assert.equal(enabledRuntime.messages.some((message) => message.type === "PAGE_RISK_SCAN"), false);

  const disabledHtml = new MockElement("html");
  const disabledBody = disabledHtml.appendChild(new MockElement("body"));
  disabledBody.appendChild(new MockText(`Privacy policy. ${"public policy text ".repeat(80)}`));
  const disabledDocument = new MockDocument(disabledHtml, disabledBody);
  const disabledRuntime = loadContentRuntime(disabledDocument, { automaticAllowed: false });
  assert.equal(disabledRuntime.mutationObservers.some((observer) => observer.active), false);

  disabledRuntime.setAutomaticAllowed(true);
  disabledRuntime.dispatchWindow("pagehide", { isTrusted: true, persisted: true });
  disabledRuntime.dispatchWindow("pageshow", { isTrusted: true, persisted: true });
  assert.ok(disabledRuntime.mutationObservers.some((observer) => observer.active));
  assert.ok(Array.from(disabledRuntime.timers.values()).some((timer) => timer.delay === 900));
});

test("ignores an old settings response after a newer settings push", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText(`Privacy policy. ${"public policy text ".repeat(80)}`));
  const runtime = loadContentRuntime(new MockDocument(html, body), {
    automaticAllowed: true,
    deferObservationSettings: true
  });

  assert.equal(runtime.messages.filter((message) => message.type === "GET_OBSERVATION_SETTINGS").length, 1);
  const pushed = runtime.dispatchMessage({
    type: "OBSERVATION_SETTINGS_UPDATE",
    settings: { enabled: false, allowed: false }
  });
  assert.equal(pushed.asynchronous, false);
  assert.equal(pushed.response?.active, false);

  runtime.resolveObservationSettings(true);
  assert.equal(runtime.mutationObservers.some((observer) => observer.active), false);
  assert.equal(runtime.timers.size, 0);
});

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function createConsentDialogDocument() {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  dialog.appendChild(new MockText("쿠키 사용에 동의하시겠어요?"));
  const reject = dialog.appendChild(new MockElement("button"));
  reject.appendChild(new MockText("모두 거부"));
  reject._rect = { x: 100, y: 600, width: 120, height: 40 };
  const accept = dialog.appendChild(new MockElement("button"));
  accept.appendChild(new MockText("모두 허용"));
  accept._rect = { x: 240, y: 600, width: 120, height: 40 };
  const document = new MockDocument(html, body);
  document.elementFromPoint = (x, y) =>
    [reject, accept].find(
      (element) =>
        x >= element._rect.x &&
        x <= element._rect.x + element._rect.width &&
        y >= element._rect.y &&
        y <= element._rect.y + element._rect.height
    ) || null;
  return { document, reject, accept };
}

test("consent control locator reports choice controls with viewport boxes for audit runners", () => {
  const { document, reject, accept } = createConsentDialogDocument();
  const runtime = loadContentRuntime(document);

  const { asynchronous, response } = runtime.dispatchMessage({
    type: "LOCATE_CONSENT_CONTROLS",
    focusKind: "reject_all"
  });

  assert.equal(asynchronous, false);
  assert.equal(response.ok, true);
  assert.deepEqual(
    plain(response.controls.map((control) => control.kind)),
    ["reject_all", "accept_all"]
  );
  assert.equal(response.controls[0].text, "모두 거부");
  assert.deepEqual(plain(response.controls[0].rect), { x: 100, y: 600, width: 120, height: 40 });
  assert.equal(response.controls[0].hit, true);
  assert.deepEqual(plain(reject.scrolledIntoView), { block: "center", inline: "center" });
  assert.equal(accept.scrolledIntoView, undefined);
});

test("consent control locator ignores choice-like buttons outside a consent dialog", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const button = body.appendChild(new MockElement("button"));
  button.appendChild(new MockText("모두 거부"));
  button._rect = { x: 10, y: 10, width: 80, height: 30 };
  const runtime = loadContentRuntime(new MockDocument(html, body));

  const { response } = runtime.dispatchMessage({ type: "LOCATE_CONSENT_CONTROLS", focusKind: "reject_all" });

  assert.deepEqual(plain(response), { ok: true, controls: [] });
  assert.equal(button.scrolledIntoView, undefined);
});

function framePage(frames) {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText("A news article."));
  for (const { rect = { x: 0, y: 0, width: 400, height: 300 }, style, ...attributes } of frames) {
    const frame = body.appendChild(new MockElement("iframe", attributes));
    frame._rect = rect;
    if (style) frame._style = style;
  }
  return new MockDocument(html, body);
}

test("content script reports a Sourcepoint banner rendered inside an iframe", () => {
  const document = framePage([
    { id: "sp_message_iframe_123", src: "https://cdn.privacy-mgmt.com/index.html" }
  ]);
  const { consent } = loadContentRuntime(document).readPage();
  assert.deepEqual(plain(consent.cmpFrames), ["Sourcepoint"]);
  assert.equal(consent.detected, true);
});

test("content script names CMP iframes by src host or well-known id, and ignores the rest", () => {
  const document = framePage([
    { src: "https://geolocation.onetrust.com/frame" },
    { id: "sp_message_iframe_9" },
    { src: "https://evilprivacy-mgmt.com/x" },
    { src: "https://cdn.privacy-mgmt.com/x", style: { display: "none" } },
    { src: "https://cdn.privacy-mgmt.com/y", rect: { x: 0, y: 0, width: 0, height: 0 } },
    { src: "https://ads.example.net/x" }
  ]);
  const { consent } = loadContentRuntime(document).readPage();
  assert.deepEqual(plain(consent.cmpFrames), ["OneTrust", "Sourcepoint"]);
});

test("content script bounds the CMP iframe scan and output", () => {
  const frames = [
    "cdn.privacy-mgmt.com", "cdn.cookielaw.org", "consent.cookiebot.com", "sdk.privacy-center.org",
    "quantcast.mgr.consensu.org", "consent.trustarc.com"
  ].map((host) => ({ src: `https://${host}/f` }));
  const { consent } = loadContentRuntime(framePage(frames)).readPage();
  assert.equal(consent.cmpFrames.length, 4);
  const many = Array.from({ length: 80 }, () => ({ src: "https://ads.example.net/x" }));
  many.push({ src: "https://cdn.privacy-mgmt.com/x" });
  assert.deepEqual(plain(loadContentRuntime(framePage(many)).readPage().consent.cmpFrames), []);
});

test("a page with no consent iframe reports an empty cmpFrames list", () => {
  const { consent } = loadContentRuntime(framePage([])).readPage();
  assert.deepEqual(plain(consent.cmpFrames), []);
  assert.equal(consent.detected, false);
});

// Ruling R23: the visitor clicks the banner, it leaves the DOM, then the popup opens.
test("the last banner seen survives its removal from the DOM, marked hidden", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  dialog.appendChild(new MockText("We use cookies to improve your experience."));
  const accept = dialog.appendChild(new MockElement("button"));
  accept.appendChild(new MockText("Accept"));
  const reject = dialog.appendChild(new MockElement("button"));
  reject.appendChild(new MockText("Reject"));
  const document = new MockDocument(html, body);
  const runtime = loadContentRuntime(document, { automaticAllowed: true });

  const live = runtime.readPage().consent;
  assert.equal(live.containers.length, 1);
  assert.notEqual(live.containers[0].hidden, true);

  document.dispatch("click", { isTrusted: true, target: accept });
  dialog.remove();

  const { consent } = runtime.readPage();
  assert.equal(consent.detected, true);
  assert.equal(consent.choiceKind, "accept_all");
  assert.equal(consent.containers.length, 1);
  assert.equal(consent.containers[0].hidden, true);
  assert.deepEqual(plain(consent.containers[0].buttons), ["Accept", "Reject"]);
});

test("a banner hidden before any click is still reported from the live scan", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  dialog.appendChild(new MockText("We use cookies."));
  dialog.appendChild(new MockElement("button")).appendChild(new MockText("Got it"));
  const document = new MockDocument(html, body);
  const runtime = loadContentRuntime(document, { automaticAllowed: true });
  runtime.readPage();
  dialog.remove();
  const { consent } = runtime.readPage();
  assert.equal(consent.containers.length, 1);
  assert.equal(consent.containers[0].hidden, true);
  assert.deepEqual(plain(consent.containers[0].buttons), ["Got it"]);
});

// The popup's injected fallback reader (popup.js extractTextFallbackFromPage)
// cannot import, so it duplicates the content script's link collection.
function runPopupFallback(document, pageUrl) {
  mockBaseUrl = pageUrl;
  const start = popupSource.indexOf("function extractTextFallbackFromPage() {");
  const end = popupSource.indexOf("\nfunction collectPageDataByScripting", start);
  assert.ok(start >= 0 && end > start, "fallback extractor source should be available");
  const emptyStorage = { length: 0, key: () => null };
  const sandbox = {
    Date,
    Document: MockDocument,
    Element: MockElement,
    Intl,
    Map,
    NodeFilter: { SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    URL,
    WeakMap,
    document,
    globalThis: null,
    location: pageLocation(pageUrl),
    navigator: { language: "en", languages: ["en"] },
    performance: { now: () => 0 },
    window: {
      getComputedStyle(element) {
        return {
          display: "block",
          visibility: "visible",
          opacity: "1",
          contentVisibility: "visible",
          ...element?._style
        };
      },
      localStorage: emptyStorage,
      sessionStorage: emptyStorage
    }
  };
  sandbox.globalThis = sandbox;
  const extract = vm.runInNewContext(`(${popupSource.slice(start, end)})`, sandbox, {
    filename: "popup-fallback-document-links.js"
  });
  return extract();
}

function anchor(parent, href, text = "", attributes = {}) {
  const element = parent.appendChild(new MockElement("a", { href, ...attributes }));
  if (text) element.appendChild(new MockText(text));
  return element;
}

function storeFrontPage() {
  const html = new MockElement("html");
  html.lang = "ko-KR";
  const body = html.appendChild(new MockElement("body"));
  const main = body.appendChild(new MockElement("main"));
  main.appendChild(new MockText("오늘의 특가 상품을 확인하세요. "));
  for (let index = 0; index < 150; index += 1) anchor(main, `/item/${index}`, `상품 ${index}`);
  const articleFooter = main.appendChild(new MockElement("footer"));
  anchor(articleFooter, "/share", "공유하기");
  const footer = body.appendChild(new MockElement("footer"));
  anchor(footer, "/policy/terms", "이용약관");
  const privacy = footer.appendChild(new MockElement("a", { href: "/policy/privacy" }));
  privacy.appendChild(new MockElement("b")).appendChild(new MockText("개인정보처리방침"));
  anchor(footer, "/policy/location", "위치기반서비스 이용약관");
  anchor(footer, "/policy/youth", "청소년보호정책");
  anchor(footer, "http://www.example.kr/policy/terms-old", "이전 약관");
  const info = body.appendChild(new MockElement("div", { role: "contentinfo" }));
  anchor(info, "https://policy.example.kr/privacy", "", { "aria-label": "개인정보처리방침 (정책 사이트)" });
  anchor(body, "#top", "맨 위로");
  return new MockDocument(html, body);
}

test("content script and popup fallback collect the same document-link candidates", () => {
  const pageUrl = "https://www.example.kr/";
  const fromContent = loadContentRuntime(storeFrontPage(), { pageUrl }).readPage();
  const fromFallback = runPopupFallback(storeFrontPage(), pageUrl);

  assert.ok(fromContent.documentLinkCandidates.length > 0);
  assert.deepEqual(plain(fromFallback.documentLinkCandidates), plain(fromContent.documentLinkCandidates));
  assert.equal(fromContent.lang, "ko-KR");
  assert.equal(fromFallback.lang, "ko-KR");

  const expected = {
    privacy: ["https://www.example.kr/policy/privacy", "https://policy.example.kr/privacy"],
    terms: ["https://www.example.kr/policy/terms"]
  };
  assert.deepEqual(rankDocumentLinks(fromContent.documentLinkCandidates, fromContent.url), expected);
  assert.deepEqual(rankDocumentLinks(fromFallback.documentLinkCandidates, fromFallback.url), expected);

  const byHref = new Map(fromContent.documentLinkCandidates.map((candidate) => [candidate.href, candidate]));
  assert.deepEqual(plain(byHref.get("https://www.example.kr/policy/privacy")), {
    href: "https://www.example.kr/policy/privacy",
    text: "개인정보처리방침",
    inFooter: true
  });
  assert.equal(byHref.get("https://policy.example.kr/privacy").text, "개인정보처리방침 (정책 사이트)");
  assert.equal(byHref.get("https://policy.example.kr/privacy").inFooter, true);
  assert.equal(byHref.get("https://www.example.kr/#top").inFooter, false);
  assert.equal(byHref.has("https://www.example.kr/item/0"), false, "only the last 120 links outside a footer are read");
  assert.equal(byHref.has("https://www.example.kr/item/149"), true);
});

test("document-link collection is bounded on huge footers, long link text and long addresses", () => {
  const build = () => {
    const html = new MockElement("html");
    const body = html.appendChild(new MockElement("body"));
    for (let index = 0; index < 500; index += 1) anchor(body, `/body/${index}`, `link ${index}`);
    const footer = body.appendChild(new MockElement("footer"));
    for (let index = 0; index < 1_000; index += 1) {
      const text = index % 3 === 0 ? `개인정보처리방침 ${"x".repeat(50_000)}` : `footer ${index}`;
      const href = index % 5 === 0 ? `/${"p".repeat(5_000)}` : `/footer/${index}`;
      const link = anchor(footer, href);
      for (let part = 0; part < (index % 7 === 0 ? 2_000 : 1); part += 1) {
        link.appendChild(new MockText(text));
      }
    }
    anchor(footer, "/privacy", "Privacy Policy");
    return new MockDocument(html, body);
  };
  const pageUrl = "https://www.example.com/";
  for (const result of [
    loadContentRuntime(build(), { pageUrl }).readPage(),
    runPopupFallback(build(), pageUrl)
  ]) {
    const candidates = result.documentLinkCandidates;
    assert.ok(candidates.length <= 200, `too many candidates: ${candidates.length}`);
    for (const candidate of candidates) {
      assert.ok(candidate.href.length <= 2_048);
      assert.ok(candidate.text.length <= 200);
      assert.equal(typeof candidate.inFooter, "boolean");
    }
    // The last footer link is still found through the page's last links.
    assert.deepEqual(rankDocumentLinks(candidates, result.url).privacy[0], "https://www.example.com/privacy");
  }
});

test("both page readers report the page's own language, never the browser's", () => {
  const build = (lang) => {
    const html = new MockElement("html");
    if (lang !== undefined) html.lang = lang;
    const body = html.appendChild(new MockElement("body"));
    body.appendChild(new MockText("A page."));
    return new MockDocument(html, body);
  };
  const pageUrl = "https://www.example.com/";
  for (const [lang, expected] of [
    ["en-GB", "en-GB"],
    [" ko ", "ko"],
    [undefined, ""],
    ["x".repeat(500), "x".repeat(35)]
  ]) {
    assert.equal(loadContentRuntime(build(lang), { pageUrl }).readPage().lang, expected);
    assert.equal(runPopupFallback(build(lang), pageUrl).lang, expected);
  }
});

// Content scripts and injected functions cannot import, so the collection is
// duplicated; keep the two copies word for word.
test("the link collection and page language code in content.js and popup.js are identical", () => {
  const fallbackStart = popupSource.indexOf("function extractTextFallbackFromPage() {");
  const fallbackSource = popupSource.slice(fallbackStart, popupSource.indexOf("\nfunction collectPageDataByScripting"));
  const functionSource = (source, name) => {
    const start = source.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `${name} should exist`);
    return source.slice(start, source.indexOf("\n  }\n", start) + 4);
  };
  for (const name of [
    "documentLinkText",
    "isDocumentFooter",
    "insideDocumentFooter",
    "getDocumentLinkCandidates",
    "pageLanguage"
  ]) {
    assert.equal(functionSource(fallbackSource, name), functionSource(contentSource, name), name);
  }
  const limits = (source) =>
    Array.from(source.matchAll(/const (MAX_DOCUMENT_LINK_\w+|MAX_PAGE_LANGUAGE_LENGTH) = (\d+);/g), (match) =>
      `${match[1]}=${match[2]}`
    ).sort();
  assert.deepEqual(limits(fallbackSource), limits(contentSource));
  assert.equal(limits(contentSource).length, 9);
  // documentLinkText skips text under these tags in both readers.
  const blockedTags = (source) => source.match(/\n  const BLOCKED_TAGS = new Set\(\[[^\]]*\]\);/)?.[0];
  assert.ok(blockedTags(contentSource));
  assert.equal(blockedTags(fallbackSource), blockedTags(contentSource));
});

// Ruling R26: the pages the Task 7 review found links missing on.
function readBothPaths(build, pageUrl = "https://www.example.co.kr/") {
  const fromContent = loadContentRuntime(build(), { pageUrl }).readPage();
  const fromFallback = runPopupFallback(build(), pageUrl);
  assert.deepEqual(plain(fromFallback.documentLinkCandidates), plain(fromContent.documentLinkCandidates));
  assert.ok(fromContent.documentLinkCandidates.length <= 200);
  return rankDocumentLinks(fromContent.documentLinkCandidates, fromContent.url);
}

test("a footer followed by a long drawer of menu links still yields its privacy policy and terms", () => {
  for (const drawerLinks of [199, 200, 400]) {
    const ranked = readBothPaths(() => {
      const html = new MockElement("html");
      const body = html.appendChild(new MockElement("body"));
      body.appendChild(new MockText("쇼핑몰 메인"));
      const footer = body.appendChild(new MockElement("footer"));
      anchor(footer, "/policy/terms", "이용약관");
      anchor(footer, "/policy/privacy", "개인정보처리방침");
      anchor(footer, "/policy/youth", "청소년보호정책");
      const drawer = body.appendChild(new MockElement("nav", { class: "side-drawer" }));
      for (let index = 0; index < drawerLinks; index += 1) anchor(drawer, `/category/${index}`, `카테고리 ${index}`);
      return new MockDocument(html, body);
    });
    assert.deepEqual(ranked, {
      privacy: ["https://www.example.co.kr/policy/privacy"],
      terms: ["https://www.example.co.kr/policy/terms"]
    }, `${drawerLinks} drawer links`);
  }
});

test("a div footer (#footer, .footer-wrap, #ft) with many family-site links keeps its policy links", () => {
  for (const attributes of [{ id: "footer" }, { class: "layout footer-wrap" }, { id: "ft" }, { class: "foot_area" }]) {
    const ranked = readBothPaths(() => {
      const html = new MockElement("html");
      const body = html.appendChild(new MockElement("body"));
      const main = body.appendChild(new MockElement("div", { id: "content" }));
      for (let index = 0; index < 150; index += 1) anchor(main, `/goods/${index}`, `상품 ${index}`);
      const footer = body.appendChild(new MockElement("div", attributes));
      const policies = footer.appendChild(new MockElement("div", { class: "policy" }));
      anchor(policies, "/agreement", "이용약관");
      anchor(policies, "/privacy", "개인정보처리방침");
      anchor(policies, "/youth", "청소년보호정책");
      const family = footer.appendChild(new MockElement("ul", { class: "family-site" }));
      for (let index = 0; index < 38; index += 1) anchor(family, `https://family${index}.example.net/`, `패밀리사이트 ${index}`);
      return new MockDocument(html, body);
    });
    assert.deepEqual(ranked, {
      privacy: ["https://www.example.co.kr/privacy"],
      terms: ["https://www.example.co.kr/agreement"]
    }, JSON.stringify(attributes));
  }
});

test("an unmarked footer is still found among the page's last 120 links", () => {
  const ranked = readBothPaths(() => {
    const html = new MockElement("html");
    const body = html.appendChild(new MockElement("body"));
    const bottom = body.appendChild(new MockElement("div", { class: "bottom" }));
    anchor(bottom, "/agreement", "이용약관");
    anchor(bottom, "/privacy", "개인정보처리방침");
    for (let index = 0; index < 110; index += 1) anchor(bottom, `https://family${index}.example.net/`, `관련 사이트 ${index}`);
    return new MockDocument(html, body);
  });
  assert.deepEqual(ranked, {
    privacy: ["https://www.example.co.kr/privacy"],
    terms: ["https://www.example.co.kr/agreement"]
  });
});

test("an image link's alt text names the document on a card site with opaque addresses", () => {
  const ranked = readBothPaths(() => {
    const html = new MockElement("html");
    const body = html.appendChild(new MockElement("body"));
    const footer = body.appendChild(new MockElement("div", { id: "footer" }));
    const privacy = footer.appendChild(new MockElement("a", { href: "/cms/view.do?seq=8812" }));
    privacy.appendChild(new MockElement("img", { src: "/img/ft_privacy.png", alt: "개인(신용)정보처리방침" }));
    const terms = footer.appendChild(new MockElement("a", { href: "/cms/view.do?seq=8810" }));
    terms.appendChild(new MockElement("img", { src: "/img/ft_terms.png", alt: "이용약관" }));
    anchor(footer, "/cms/view.do?seq=8820", "신용정보활용체제");
    return new MockDocument(html, body);
  }, "https://www.card.example.co.kr/");
  assert.deepEqual(ranked, {
    privacy: ["https://www.card.example.co.kr/cms/view.do?seq=8812"],
    terms: ["https://www.card.example.co.kr/cms/view.do?seq=8810"]
  });
});

test("a menu far larger than the node budget ends the collection without reaching the footer", () => {
  const build = () => {
    const html = new MockElement("html");
    const body = html.appendChild(new MockElement("body"));
    const footer = body.appendChild(new MockElement("footer"));
    anchor(footer, "/privacy", "Privacy Policy");
    const drawer = body.appendChild(new MockElement("nav"));
    for (let index = 0; index < 15_000; index += 1) anchor(drawer, `/c/${index}`, `Category ${index}`);
    return new MockDocument(html, body);
  };
  for (const result of [loadContentRuntime(build()).readPage(), runPopupFallback(build(), DEFAULT_PAGE_URL)]) {
    assert.equal(result.documentLinkCandidates.length, 120);
    assert.ok(result.documentLinkCandidates.every((candidate) => candidate.inFooter === false));
  }
});

// Consent options: the choices a site's own banner offers, read and pressed on
// the popup's request.
function consentButton(parent, text, attributes = {}) {
  const button = parent.appendChild(new MockElement(attributes.tag || "button", attributes));
  button.appendChild(new MockText(text));
  button._rect = { x: 10, y: 10, width: 100, height: 30 };
  return button;
}

// Like a real banner, it closes when one of its buttons is pressed, unless
// `closes` is false (a site that ignores the click).
function consentBanner(buttons, { closes = true } = {}) {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  dialog.appendChild(new MockText("쿠키 사용에 동의하시겠어요?"));
  const elements = buttons.map((entry) =>
    typeof entry === "string" ? consentButton(dialog, entry) : consentButton(dialog, entry.text, entry.attributes)
  );
  if (closes) for (const element of elements) element.onClick = () => dialog.remove();
  return { html, body, dialog, elements, document: new MockDocument(html, body) };
}

test("consent options list reject, necessary-only and accept buttons with the site's own labels", () => {
  const { document, elements } = consentBanner(["모두 동의", "필수만 허용", "모두 거절"]);
  const runtime = loadContentRuntime(document);

  const { asynchronous, response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });

  assert.equal(asynchronous, false);
  assert.equal(response.ok, true);
  assert.equal(response.source, "banner");
  assert.deepEqual(
    plain(response.options.map(({ kind, label }) => ({ kind, label }))),
    [
      { kind: "reject_all", label: "모두 거절" },
      { kind: "necessary_only", label: "필수만 허용" },
      { kind: "accept_all", label: "모두 동의" }
    ]
  );
  assert.equal(new Set(response.options.map((option) => option.id)).size, 3);
  assert.equal(response.current, "none");
  assert.equal(response.settingsLink, null);
  assert.deepEqual(plain(response.knownPlatformIds), []);
  assert.ok(elements.every((element) => !element.clicks), "reading options never presses anything");
});

test("consent options cut long labels to 60 characters", () => {
  const { document } = consentBanner([`모두 거절 ${"가".repeat(200)}`, "Accept all"]);
  const { response } = loadContentRuntime(document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.equal(response.options[0].label.length, 60);
});

test("consent options match a OneTrust banner by its button ids", () => {
  const { document, elements } = consentBanner([
    { text: "Reject All", attributes: { id: "onetrust-reject-all-handler" } },
    { text: "Allow everything", attributes: { id: "onetrust-accept-btn-handler" } },
    { text: "Cookie Settings", attributes: { id: "onetrust-pc-btn-handler" } }
  ]);
  const runtime = loadContentRuntime(document);

  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });

  assert.equal(response.source, "banner");
  assert.deepEqual(
    plain(response.options.map(({ kind, label }) => ({ kind, label }))),
    [
      { kind: "reject_all", label: "Reject All" },
      { kind: "accept_all", label: "Allow everything" }
    ]
  );
  assert.deepEqual(plain(response.knownPlatformIds), [
    "onetrust-reject-all-handler",
    "onetrust-accept-btn-handler"
  ]);
  const applied = runtime.dispatchMessage({
    type: "APPLY_CONSENT_CHOICE",
    optionId: response.options[1].id,
    kind: response.options[1].kind
  }).response;
  assert.deepEqual(plain(applied), { ok: true, kind: "accept_all" });
  assert.equal(elements[1].clicks, 1);
});

test("consent options never include settings, save or manage controls", () => {
  const { document } = consentBanner([
    "설정",
    "쿠키 설정",
    "설정 저장",
    "저장",
    "Save preferences",
    "Manage preferences",
    "Accept all"
  ]);
  const { response } = loadContentRuntime(document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.deepEqual(plain(response.options.map((option) => option.kind)), ["accept_all"]);
  assert.equal(response.options[0].label, "Accept all");
});

test("consent options skip a link that would leave the page", () => {
  const { document } = consentBanner([
    { text: "모두 거절", attributes: { tag: "a", href: "https://elsewhere.example/refuse" } },
    "모두 허용"
  ]);
  const { response } = loadContentRuntime(document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.deepEqual(plain(response.options.map((option) => option.kind)), ["accept_all"]);
});

for (const [label, element] of [
  ["button", { tag: "button" }],
  ["link to #", { tag: "a", href: "#" }]
]) {
  test(`consent options offer a footer cookie settings ${label} when no banner is showing`, () => {
    const html = new MockElement("html");
    const body = html.appendChild(new MockElement("body"));
    body.appendChild(new MockText("A news article."));
    const footer = body.appendChild(new MockElement("footer"));
    const link = consentButton(footer, "쿠키 설정", element);
    const runtime = loadContentRuntime(new MockDocument(html, body));

    const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });

    assert.equal(response.source, "settings_link");
    assert.deepEqual(plain(response.options), []);
    assert.equal(response.settingsLink.label, "쿠키 설정");
    assert.equal(link.clicks, undefined);
    const opened = runtime.dispatchMessage({ type: "OPEN_COOKIE_SETTINGS", linkId: response.settingsLink.id });
    assert.deepEqual(plain(opened.response), { ok: true });
    assert.equal(link.clicks, 1);
  });
}

test("consent options report none for a page without a banner or settings link", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  consentButton(body, "Subscribe");
  const { response } = loadContentRuntime(new MockDocument(html, body)).dispatchMessage({
    type: "GET_CONSENT_OPTIONS"
  });
  assert.equal(response.source, "none");
  assert.deepEqual(plain(response.options), []);
  assert.equal(response.settingsLink, null);
});

test("applying a consent choice on a detached element answers STALE and presses nothing", () => {
  const { document, elements } = consentBanner(["모두 거절", "모두 허용"]);
  const runtime = loadContentRuntime(document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  elements[0].remove();

  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: response.options[0].kind });

  assert.deepEqual(plain(applied.response), { ok: false, code: "STALE" });
  assert.equal(elements[0].clicks, undefined);
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "none");
});

test("applying a consent choice on a hidden element answers STALE", () => {
  const { document, elements } = consentBanner(["모두 거절"]);
  const runtime = loadContentRuntime(document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  elements[0]._style.display = "none";
  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: response.options[0].kind });
  assert.deepEqual(plain(applied.response), { ok: false, code: "STALE" });
  assert.equal(elements[0].clicks, undefined);
});

// Option ids are positions in the latest read. After the banner changes, the
// id the popup still shows can name another button: the popup sends the kind
// it showed, and a different kind is never pressed (no accepting by mistake).
test("applying a consent choice whose kind no longer matches the id answers STALE and presses nothing", () => {
  const { document, elements } = consentBanner(["모두 거절", "필수만 허용", "모두 허용"]);
  const runtime = loadContentRuntime(document);
  const first = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  const necessary = first.options[1];
  assert.equal(necessary.kind, "necessary_only");
  elements[1].remove();
  const second = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.equal(second.options[1].id, necessary.id, "the id now names the accept button");
  assert.equal(second.options[1].kind, "accept_all");

  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: necessary.id, kind: "necessary_only" });

  assert.deepEqual(plain(applied.response), { ok: false, code: "STALE" });
  assert.equal(elements[2].clicks, undefined);
  // A press that names no kind is refused the same way.
  const bare = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: second.options[0].id });
  assert.deepEqual(plain(bare.response), { ok: false, code: "STALE" });
  assert.equal(elements[0].clicks, undefined);
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "none");
});

test("applying an unknown consent option id answers NOT_FOUND", () => {
  const { document } = consentBanner(["모두 거절"]);
  const runtime = loadContentRuntime(document);
  for (const optionId of ["opt-99", "", undefined, "__proto__"]) {
    const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId });
    assert.deepEqual(plain(applied.response), { ok: false, code: "NOT_FOUND" });
  }
});

test("applying a consent choice presses once, records it as unveily's own, and reports it as current", () => {
  const { document, body, dialog, elements } = consentBanner(["모두 거절", "필수만 허용", "모두 허용"]);
  const runtime = loadContentRuntime(document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });

  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: "reject_all" });

  // The banner closed on the press: confirmed at once, answered at once.
  assert.equal(applied.asynchronous, false);
  assert.deepEqual(plain(applied.response), { ok: true, kind: "reject_all" });
  assert.equal(elements[0].clicks, 1);
  assert.equal(elements[1].clicks, undefined);
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "rejected");
  const consent = runtime.readPage().consent;
  assert.equal(consent.choiceKind, "reject_all");
  assert.equal(consent.choice.via, "unveily");

  // The site's settings link opens the banner again.
  const reopen = () => body.appendChild(dialog);
  reopen();
  const second = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: second.options[1].id, kind: second.options[1].kind });
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "necessary_only");
  reopen();
  const third = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: third.options[2].id, kind: third.options[2].kind });
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "accepted");
});

test("a real click on a consent button is recorded as the user's own", () => {
  const { document, elements } = consentBanner(["모두 거절", "필수만"]);
  const runtime = loadContentRuntime(document, { automaticAllowed: true });
  document.dispatch("click", { isTrusted: true, target: elements[1] });
  const consent = runtime.readPage().consent;
  assert.equal(consent.choice.kind, "necessary_only");
  assert.equal(consent.choice.via, "user");
});

test("necessary-only wordings classify apart from reject-all", () => {
  const wordings = {
    necessary_only: [
      "필수만",
      "필수 쿠키만",
      "필수만 허용",
      "Necessary only",
      "Essential only",
      "Only necessary",
      "Accept necessary cookies"
    ],
    reject_all: ["모두 거절", "모두 거부", "Reject all", "Decline", "Deny"],
    accept_all: ["모두 허용", "Accept all", "동의"]
  };
  for (const [kind, labels] of Object.entries(wordings)) {
    for (const label of labels) {
      const { document } = consentBanner([label]);
      const { response } = loadContentRuntime(document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
      assert.deepEqual(plain(response.options.map((option) => option.kind)), [kind], label);
    }
  }
});

test("opening cookie settings never follows a link to another page", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const link = consentButton(body, "Cookie settings", { tag: "a", href: "https://other.example/cookies" });
  const runtime = loadContentRuntime(new MockDocument(html, body));
  // Such a link is never offered: the popup could not open it anyway.
  const offered = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.equal(offered.source, "none");
  assert.equal(offered.settingsLink, null);

  // One that leads elsewhere only after it was listed is still not followed.
  link.setAttribute("href", "#cookies");
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.equal(response.source, "settings_link");
  link.setAttribute("href", "https://other.example/cookies");

  const opened = runtime.dispatchMessage({ type: "OPEN_COOKIE_SETTINGS", linkId: response.settingsLink.id });

  assert.deepEqual(plain(opened.response), { ok: false, code: "NAVIGATES" });
  assert.equal(link.clicks, undefined);
});

test("opening cookie settings answers STALE for a detached link and NOT_FOUND for an unknown id", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const link = consentButton(body, "Manage cookies");
  const runtime = loadContentRuntime(new MockDocument(html, body));
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  link.remove();
  assert.deepEqual(
    plain(runtime.dispatchMessage({ type: "OPEN_COOKIE_SETTINGS", linkId: response.settingsLink.id }).response),
    { ok: false, code: "STALE" }
  );
  assert.deepEqual(plain(runtime.dispatchMessage({ type: "OPEN_COOKIE_SETTINGS", linkId: "nope" }).response), {
    ok: false,
    code: "NOT_FOUND"
  });
  assert.equal(link.clicks, undefined);
});

test("recording a consent choice made through a platform stores it as unveily's own", () => {
  const { document } = consentBanner(["모두 거절"]);
  const runtime = loadContentRuntime(document);
  const recorded = runtime.dispatchMessage({ type: "RECORD_CONSENT_CHOICE", kind: "reject_all", via: "unveily" });
  assert.deepEqual(plain(recorded.response), { ok: true });
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "rejected");
  assert.equal(runtime.readPage().consent.choice.via, "unveily");
  const bad = runtime.dispatchMessage({ type: "RECORD_CONSENT_CHOICE", kind: "save_preferences", via: "unveily" });
  assert.equal(bad.response.ok, false);
});

test("consent control locator finds a necessary-only button when a runner asks for the refusal", () => {
  const { document, elements } = consentBanner(["필수만 허용", "모두 동의"]);
  const { response } = loadContentRuntime(document).dispatchMessage({
    type: "LOCATE_CONSENT_CONTROLS",
    focusKind: "reject_all"
  });
  assert.deepEqual(plain(response.controls.map((control) => control.kind)), ["reject_all", "accept_all"]);
  assert.equal(response.controls[0].text, "필수만 허용");
  assert.deepEqual(plain(elements[0].scrolledIntoView), { block: "center", inline: "center" });
});

test("consent control locator prefers a true reject-all over necessary-only", () => {
  const { document, elements } = consentBanner(["필수만 허용", "모두 거절"]);
  const { response } = loadContentRuntime(document).dispatchMessage({
    type: "LOCATE_CONSENT_CONTROLS",
    focusKind: "reject_all"
  });
  assert.deepEqual(plain(response.controls.map((control) => control.kind)), ["necessary_only", "reject_all"]);
  assert.equal(elements[0].scrolledIntoView, undefined);
  assert.ok(elements[1].scrolledIntoView);
});

test("consent options find a footer cookie settings button after more than 400 anchors", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  for (let index = 0; index < 450; index += 1) {
    consentButton(body, `Story ${index}`, { tag: "a", href: `/story-${index}` });
  }
  const footer = body.appendChild(new MockElement("footer"));
  const button = consentButton(footer, "쿠키 설정");
  const runtime = loadContentRuntime(new MockDocument(html, body));

  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });

  assert.equal(response.source, "settings_link");
  assert.equal(response.settingsLink.label, "쿠키 설정");
  runtime.dispatchMessage({ type: "OPEN_COOKIE_SETTINGS", linkId: response.settingsLink.id });
  assert.equal(button.clicks, 1);
});

// Automatic refusal: with the setting on, the page's own refusal is pressed
// once, 600 ms after the banner is first seen, and only when it is clear.
const AUTO = { consentAutoReject: true };

function autoRuntime(document, options = {}) {
  return loadContentRuntime(document, { settingsExtra: AUTO, ...options });
}

function autoPressTimers(runtime) {
  return Array.from(runtime.timers.values()).filter((timer) => timer.delay === 600);
}

function pressAuto(runtime) {
  runtime.runTimerWithDelay(600);
}

test("automatic refusal presses the site's own reject-all once, 600 ms after the banner is seen", () => {
  const { document, elements } = consentBanner(["모두 동의", "모두 거절"]);
  const runtime = autoRuntime(document);
  assert.equal(elements[1].clicks, undefined, "nothing is pressed before the delay");
  assert.equal(autoPressTimers(runtime).length, 1);

  pressAuto(runtime);

  assert.equal(elements[1].clicks, 1);
  assert.equal(elements[0].clicks, undefined, "accept is never pressed");
  const choice = runtime.readPage().consent.choice;
  assert.equal(choice.kind, "reject_all");
  assert.equal(choice.via, "auto");
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.via, "auto");
  assert.equal(autoPressTimers(runtime).length, 0, "no second press is queued");
});

test("automatic refusal presses necessary-only when there is no reject-all", () => {
  const { document, elements } = consentBanner(["동의", "필수만 허용"]);
  const runtime = autoRuntime(document);
  pressAuto(runtime);
  assert.equal(elements[1].clicks, 1);
  assert.equal(elements[0].clicks, undefined);
  assert.equal(runtime.readPage().consent.choice.kind, "necessary_only");
});

test("automatic refusal prefers reject-all over necessary-only", () => {
  const { document, elements } = consentBanner(["Accept all", "Necessary only", "Reject all"]);
  const runtime = autoRuntime(document);
  pressAuto(runtime);
  assert.equal(elements[2].clicks, 1);
  assert.equal(elements[1].clicks, undefined);
});

test("automatic refusal presses a OneTrust banner by its known ids", () => {
  const { document, elements } = consentBanner([
    { text: "Allow everything", attributes: { id: "onetrust-accept-btn-handler" } },
    { text: "Reject All", attributes: { id: "onetrust-reject-all-handler" } }
  ]);
  const runtime = autoRuntime(document);
  pressAuto(runtime);
  assert.equal(elements[1].clicks, 1);
  assert.equal(elements[0].clicks, undefined);
});

test("automatic refusal does nothing when the refusal has no accept button next to it", () => {
  const { document } = consentBanner(["모두 거절"]);
  const runtime = autoRuntime(document);
  assert.equal(autoPressTimers(runtime).length, 0);
});

test("automatic refusal never presses descriptive text that only reads like a refusal", () => {
  const plainText = consentBanner(["Accept all"]);
  plainText.dialog.appendChild(new MockElement("p")).appendChild(new MockText("Only cookies that are strictly necessary are set"));
  const first = autoRuntime(plainText.document);
  assert.equal(autoPressTimers(first).length, 0);

  // Even inside something shaped like a button, a sentence is not a button label.
  const sentence = consentBanner([
    "Accept all",
    { text: "Only necessary cookies are set for this site.", attributes: { role: "button", tag: "div" } }
  ]);
  const second = autoRuntime(sentence.document);
  assert.equal(autoPressTimers(second).length, 0);
  assert.equal(sentence.elements[1].clicks, undefined);
});

test("automatic refusal never follows a refusal link to another page", () => {
  const { document, elements } = consentBanner([
    "Accept all",
    { text: "Reject all", attributes: { tag: "a", href: "https://other.example/reject" } }
  ]);
  const runtime = autoRuntime(document);
  assert.equal(autoPressTimers(runtime).length, 0);
  assert.equal(elements[1].clicks, undefined);
});

test("automatic refusal presses a refusal link that stays on the page", () => {
  for (const href of ["#reject", "javascript:void(0)", ""]) {
    const { document, elements } = consentBanner(["Accept all", { text: "Reject all", attributes: { tag: "a", href } }]);
    const runtime = autoRuntime(document);
    pressAuto(runtime);
    assert.equal(elements[1].clicks, 1, JSON.stringify(href));
  }
});

test("automatic refusal leaves a cookie wall alone", () => {
  const walls = [
    "구독하면 광고 없이 볼 수 있어요",
    "쿠키에 동의하거나 유료 구독을 선택하세요",
    "결제하고 쿠키 없이 보기",
    "Accept cookies or subscribe",
    "Accept or take a subscription",
    "Zustimmen oder Abo abschließen",
    "Accept or pay to continue",
    "Pay or accept",
    "Enjoy an ad-free experience for $4.99 a month",
    "광고 없이 보려면 월 3,900원"
  ];
  for (const wall of walls) {
    const { document, dialog } = consentBanner(["Accept all", "Reject all"]);
    dialog.appendChild(new MockText(wall));
    const runtime = autoRuntime(document);
    assert.equal(autoPressTimers(runtime).length, 0, wall);
  }
});

test("automatic refusal matches cookie-wall words as words, not inside other words", () => {
  const banners = [
    "We never store your payment info or any account details.",
    "Read about our cookies, the company's policy, and how to opt out.",
    "Abort at any time; about, above and abolish are ordinary words, and so is a payload.",
    "We use cookies to keep ads free of spam and to show an ad-free page to bots."
  ];
  for (const text of banners) {
    const { document, dialog, elements } = consentBanner(["Accept all", "Reject all"]);
    dialog.appendChild(new MockText(text));
    const runtime = autoRuntime(document);
    pressAuto(runtime);
    assert.equal(elements[1].clicks, 1, text);
  }
});

test("automatic refusal does nothing on an excluded site, even with the setting on", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  const runtime = loadContentRuntime(document, {
    automaticAllowed: true,
    settingsExtra: { ...AUTO, allowed: false }
  });
  assert.equal(autoPressTimers(runtime).length, 0);
  assert.equal(elements[1].clicks, undefined);
});

test("automatic refusal still works when watching is off everywhere", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  const runtime = autoRuntime(document, { automaticAllowed: false });
  pressAuto(runtime);
  assert.equal(elements[1].clicks, 1);
});

test("automatic refusal does nothing while the setting is off", () => {
  const { document } = consentBanner(["Accept all", "Reject all"]);
  const runtime = loadContentRuntime(document, { settingsExtra: { consentAutoReject: false } });
  assert.equal(autoPressTimers(runtime).length, 0);
  const missing = loadContentRuntime(consentBanner(["Accept all", "Reject all"]).document);
  assert.equal(autoPressTimers(missing).length, 0);
  assert.equal(missing.mutationObservers.length, 0);
});

test("automatic refusal stops when the setting is turned off before the delay", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  const runtime = autoRuntime(document);
  runtime.dispatchMessage({ type: "OBSERVATION_SETTINGS_UPDATE", settings: { enabled: true, allowed: true, consentAutoReject: false } });
  assert.equal(autoPressTimers(runtime).length, 0);
  assert.equal(elements[1].clicks, undefined);
});

test("automatic refusal starts when the setting is turned on later", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  const runtime = loadContentRuntime(document);
  assert.equal(autoPressTimers(runtime).length, 0);
  runtime.dispatchMessage({ type: "OBSERVATION_SETTINGS_UPDATE", settings: { enabled: true, allowed: true, consentAutoReject: true } });
  pressAuto(runtime);
  assert.equal(elements[1].clicks, 1);
});

test("automatic refusal does not press after the user's own accept", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  const runtime = autoRuntime(document, { automaticAllowed: true });
  document.dispatch("click", { isTrusted: true, target: elements[0] });
  assert.equal(runtime.readPage().consent.choice.via, "user");
  for (const timer of Array.from(runtime.timers.values())) if (timer.delay === 600) timer.callback();
  assert.equal(elements[1].clicks, undefined);
});

test("automatic refusal does not press after the user's own click while watching is off", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  const runtime = autoRuntime(document, { automaticAllowed: false });
  document.dispatch("click", { isTrusted: true, target: elements[0] });
  for (const timer of Array.from(runtime.timers.values())) if (timer.delay === 600) timer.callback();
  assert.equal(elements[1].clicks, undefined);
});

test("automatic refusal does not press again after it pressed once, even for a new banner", () => {
  const first = consentBanner(["Accept all", "Reject all"]);
  const runtime = autoRuntime(first.document);
  pressAuto(runtime);
  assert.equal(first.elements[1].clicks, 1);
  runtime.dispatchMessage({ type: "OBSERVATION_SETTINGS_UPDATE", settings: { enabled: true, allowed: true, consentAutoReject: true } });
  assert.equal(autoPressTimers(runtime).length, 0);
  assert.equal(first.elements[1].clicks, 1);
});

test("automatic refusal waits for a banner that appears later", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const document = new MockDocument(html, body);
  const runtime = autoRuntime(document);
  assert.equal(autoPressTimers(runtime).length, 0);
  const observer = runtime.mutationObservers.find((item) => item.active);
  assert.ok(observer, "the page is watched for a banner");

  const dialog = body.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  dialog.appendChild(new MockText("쿠키 사용에 동의하시겠어요?"));
  const accept = consentButton(dialog, "Accept all");
  const reject = consentButton(dialog, "Reject all");
  observer.callback([{ type: "childList", addedNodes: [dialog], target: body }]);
  // A burst of page changes is read at most once a second.
  observer.callback([{ type: "childList", addedNodes: [accept], target: dialog }]);
  assert.equal(Array.from(runtime.timers.values()).filter((timer) => timer.delay === 1000).length, 1);
  runtime.runTimerWithDelay(1000);
  pressAuto(runtime);

  assert.equal(reject.clicks, 1);
  assert.equal(accept.clicks, undefined);
  assert.equal(observer.active, false, "watching ends after the press");
});

test("automatic refusal presses nothing that is hidden, disabled or detached", () => {
  const hidden = consentBanner(["Accept all", "Reject all"]);
  hidden.elements[1]._style = { display: "none" };
  assert.equal(autoPressTimers(autoRuntime(hidden.document)).length, 0);

  const gone = consentBanner(["Accept all", "Reject all"]);
  const runtime = autoRuntime(gone.document);
  gone.elements[1].remove();
  pressAuto(runtime);
  assert.equal(gone.elements[1].clicks, undefined);
});

// Fix round 1: the wall check sees the whole banner, labels are read strictly,
// and a tab opened in the background is refused once it is shown.
function nestedBanner(bodyText, rowAttributes, buttons = ["Accept all", "Reject all"]) {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  dialog.appendChild(new MockText(bodyText));
  const row = dialog.appendChild(new MockElement("div", rowAttributes));
  const elements = buttons.map((entry) =>
    typeof entry === "string" ? consentButton(row, entry) : consentButton(row, entry.text, entry.attributes)
  );
  return { document: new MockDocument(html, body), elements, dialog, row };
}

test("automatic refusal checks the banner's body for cookie-wall words when the buttons sit in a nested row", () => {
  for (const rowAttributes of [{ class: "cookie-actions" }, { id: "onetrust-button-group" }, { class: "didomi-popup-buttons" }]) {
    const wall = nestedBanner("Accept cookies, or subscribe for an ad-free site at $2.99 per month.", rowAttributes);
    assert.equal(autoPressTimers(autoRuntime(wall.document)).length, 0, JSON.stringify(rowAttributes));
    assert.equal(wall.elements[1].clicks, undefined);

    const plainBanner = nestedBanner("We use cookies to improve this site.", rowAttributes);
    const runtime = autoRuntime(plainBanner.document);
    pressAuto(runtime);
    assert.equal(plainBanner.elements[1].clicks, 1, JSON.stringify(rowAttributes));
  }
  const platform = nestedBanner(
    "구독하면 쿠키 없이 볼 수 있어요",
    { id: "onetrust-button-group" },
    [
      { text: "Allow everything", attributes: { id: "onetrust-accept-btn-handler" } },
      { text: "Reject All", attributes: { id: "onetrust-reject-all-handler" } }
    ]
  );
  assert.equal(autoPressTimers(autoRuntime(platform.document)).length, 0);
});

test("automatic refusal and the options never read an accept button as a refusal", () => {
  const cases = [
    [{ text: "Accept all", attributes: { title: "You can reject later in settings" } }, "accept_all"],
    [{ text: "동의 (거부 시 일부 기능 제한)", attributes: {} }, null],
    [{ text: "Accept essential and analytics", attributes: {} }, null],
    [{ text: "Accept all", attributes: { class: "reject-optional", "aria-label": "Decline nothing" } }, "accept_all"]
  ];
  for (const [button, expectedKind] of cases) {
    const banner = consentBanner(["Accept everything", button]);
    const runtime = autoRuntime(banner.document);
    assert.equal(autoPressTimers(runtime).length, 0, button.text);
    assert.equal(banner.elements[1].clicks, undefined, button.text);
    const options = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options;
    assert.ok(!options.some((option) => option.kind === "reject_all" || option.kind === "necessary_only"), button.text);
    if (expectedKind === null) assert.ok(!options.some((option) => option.label === button.text), button.text);
  }
  // The strict reading still offers the real ones.
  const real = consentBanner(["모두 동의", "필수만 허용", "모두 거절"]);
  const kinds = loadContentRuntime(real.document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options.map((option) => option.kind);
  assert.deepEqual(plain(kinds), ["reject_all", "necessary_only", "accept_all"]);
});

test("automatic refusal waits for a hidden tab to be shown, then presses once with no page change", () => {
  const { document, elements } = consentBanner(["Accept all", "Reject all"]);
  document.visibilityState = "hidden";
  const runtime = autoRuntime(document);
  assert.equal(autoPressTimers(runtime).length, 0);
  assert.ok(!Array.from(runtime.timers.values()).some((timer) => timer.delay === 30000), "the window has not opened");

  document.visibilityState = "visible";
  document.dispatch("visibilitychange");
  assert.equal(autoPressTimers(runtime).length, 1);
  pressAuto(runtime);
  assert.equal(elements[1].clicks, 1);
  document.dispatch("visibilitychange");
  assert.equal(elements[1].clicks, 1);
});

test("the watch for a banner ends after 30 seconds, and a later update does not open a new window", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const runtime = autoRuntime(new MockDocument(html, body));
  const observer = runtime.mutationObservers.find((item) => item.active);
  assert.ok(observer);
  runtime.runTimerWithDelay(30000);
  assert.equal(observer.active, false);
  const before = runtime.mutationObservers.length;
  const noNewWindow = () => {
    assert.equal(
      runtime.mutationObservers.slice(before).filter((item) => item.options?.attributeFilter?.join() === "class,style,hidden,aria-hidden" && item.active && item.callback.name === "queueAutoRejectCheck").length,
      0
    );
  };
  runtime.dispatchMessage({ type: "OBSERVATION_SETTINGS_UPDATE", settings: { enabled: true, allowed: true, consentAutoReject: true } });
  noNewWindow();
  runtime.dispatchWindow("pagehide", { isTrusted: true, persisted: true });
  runtime.dispatchWindow("pageshow", { isTrusted: true, persisted: true });
  noNewWindow();
});

// --- Final review fixes ---------------------------------------------------------

function koreanModal(text, buttons) {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog" }));
  dialog.appendChild(new MockText(text));
  const elements = buttons.map((label) => consentButton(dialog, label));
  for (const element of elements) element.onClick = () => dialog.remove();
  return { elements, document: new MockDocument(html, body) };
}

// Runs the press checks (every 250 ms, about 2 s) until none is left.
function runPressChecks(runtime) {
  let runs = 0;
  while (Array.from(runtime.timers.values()).some((timer) => timer.delay === 250)) {
    runtime.runTimerWithDelay(250);
    runs += 1;
    assert.ok(runs <= 8, "the checks end after about 2 seconds");
  }
  return runs;
}

// Ruling R-FR5: agreeing to marketing messages, a third party's use of an
// order or location access is not a cookie choice.
test("dialogs about other agreements are never refused automatically nor offered as cookie choices", () => {
  for (const [text, buttons] of [
    ["광고성 정보(SMS·이메일) 수신에 동의하시겠어요?", ["동의", "거부"]],
    ["주문을 위해 개인정보 제3자 제공에 동의해 주세요.", ["동의", "거부"]],
    ["위치 정보 이용에 동의하시겠어요?", ["거절", "허용"]],
    ["Do you consent to receive our newsletter?", ["Agree", "Decline"]]
  ]) {
    const modal = koreanModal(text, buttons);
    const runtime = autoRuntime(modal.document);
    assert.equal(autoPressTimers(runtime).length, 0, text);
    for (const timer of Array.from(runtime.timers.values())) if (timer.delay === 600) timer.callback();
    assert.deepEqual(modal.elements.map((element) => element.clicks), [undefined, undefined], text);
    const options = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
    assert.equal(options.source, "none", text);
    assert.deepEqual(plain(options.options), [], text);
  }
});

test("a cookie banner still counts by its cookie word, a consent tool's marker or a platform's button", () => {
  const byWord = koreanModal("이 사이트는 쿠키를 사용해요. 동의하시겠어요?", ["동의", "거부"]);
  const wordRuntime = autoRuntime(byWord.document);
  pressAuto(wordRuntime);
  assert.equal(byWord.elements[1].clicks, 1);
  assert.equal(wordRuntime.readPage().consent.choice.kind, "reject_all");

  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const marked = body.appendChild(new MockElement("div", { role: "dialog", class: "didomi-popup" }));
  marked.appendChild(new MockText("We and our partners ask for your consent."));
  const markedButtons = ["Agree", "Disagree"].map((label) => consentButton(marked, label));
  const markedOptions = loadContentRuntime(new MockDocument(html, body)).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.deepEqual(plain(markedOptions.options.map((option) => option.kind)), ["reject_all", "accept_all"]);
  assert.equal(markedButtons[1].clicks, undefined);

  const platform = koreanModal("서비스 이용에 동의하시겠어요?", []);
  const dialog = platform.document.body.childNodes[0];
  consentButton(dialog, "Reject", { id: "onetrust-reject-all-handler" });
  consentButton(dialog, "동의", {});
  const platformOptions = loadContentRuntime(platform.document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.deepEqual(plain(platformOptions.options.map((option) => option.kind)), ["reject_all", "accept_all"]);
});

test("Korean and English refusals, negations and necessary-only wordings are read strictly", () => {
  const expected = {
    reject_all: [
      "미동의",
      "비동의",
      "부동의",
      "동의 안 함",
      "동의안함",
      "동의 안함",
      "허용 안 함",
      "허용안함",
      "쿠키 허용 안 함",
      "동의하지 않음",
      "허용하지 않음",
      "수락 안 함",
      "Disagree",
      "I disagree",
      "Do not agree",
      "Continue without accepting",
      "Do not accept",
      "Deny"
    ],
    necessary_only: [
      "Allow necessary cookies",
      "Allow essential cookies only",
      "Accept only necessary",
      "Use necessary cookies only",
      "Necessary cookies only",
      "필수 쿠키만 허용하기",
      "필수만 허용"
    ],
    accept_all: ["모두 동의", "전부 동의", "전부동의", "Accept all", "Allow all cookies", "동의"],
    none: ["거절하지 않음", "Don't reject", "Do not reject", "동의 (거부 시 일부 기능 제한)", "Only necessary cookies are set for this site."]
  };
  for (const [kind, labels] of Object.entries(expected)) {
    for (const label of labels) {
      const { document } = consentBanner([label]);
      const { response } = loadContentRuntime(document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
      assert.deepEqual(plain(response.options.map((option) => option.kind)), kind === "none" ? [] : [kind], label);
    }
  }
});

test("a negated accept button is never pressed or offered as allow-all, and a negated refusal is no refusal", () => {
  // "쿠키 허용 안 함" first: once read as accept, it hid the real refusal.
  const { document, elements } = consentBanner(["쿠키 허용 안 함", "쿠키 모두 허용"]);
  const runtime = loadContentRuntime(document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.deepEqual(plain(response.options.map(({ kind, label }) => ({ kind, label }))), [
    { kind: "reject_all", label: "쿠키 허용 안 함" },
    { kind: "accept_all", label: "쿠키 모두 허용" }
  ]);
  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: "reject_all" });
  assert.deepEqual(plain(applied.response), { ok: true, kind: "reject_all" });
  assert.deepEqual(elements.map((element) => element.clicks), [1, undefined]);
  assert.equal(runtime.readPage().consent.choice.kind, "reject_all");

  // Automatic refusal never presses "거절하지 않음" (do not refuse).
  const negated = consentBanner(["거절하지 않음", "모두 허용"]);
  const auto = autoRuntime(negated.document);
  assert.equal(autoPressTimers(auto).length, 0);

  // The audit runner's locator reads the negations the same way.
  const located = loadContentRuntime(consentBanner(["허용 안 함", "거절하지 않음", "모두 허용"]).document).dispatchMessage({
    type: "LOCATE_CONSENT_CONTROLS",
    focusKind: "reject_all"
  }).response;
  assert.deepEqual(plain(located.controls.map((control) => [control.text, control.kind])), [
    ["허용 안 함", "reject_all"],
    ["모두 허용", "accept_all"]
  ]);
  // A user's own click on "허용 안 함" is recorded as a refusal.
  const clicked = consentBanner(["허용 안 함", "모두 허용"]);
  const watched = loadContentRuntime(clicked.document, { automaticAllowed: true });
  clicked.document.dispatch("click", { isTrusted: true, target: clicked.elements[0] });
  assert.equal(watched.readPage().consent.choice.kind, "reject_all");
});

// Ruling R-FR4: unveily's press is its choice only once the banner goes.
test("a press the site ignores is not recorded: automatic refusal says nothing and the popup hears it failed", () => {
  const ignored = consentBanner(["모두 동의", "모두 거절"], { closes: false });
  const auto = autoRuntime(ignored.document);
  pressAuto(auto);
  assert.equal(ignored.elements[1].clicks, 1);
  assert.equal(runPressChecks(auto), 8);
  assert.equal(auto.readPage().consent.choice, null);
  const shown = auto.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.equal(shown.via, null, "the popup does not say it refused automatically");
  assert.equal(shown.current, "none");
  assert.equal(autoPressTimers(auto).length, 0, "and it does not press again");

  const popup = consentBanner(["모두 거절", "모두 허용"], { closes: false });
  const runtime = loadContentRuntime(popup.document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: "reject_all" });
  assert.equal(applied.asynchronous, true, "the answer waits for the check");
  assert.equal(applied.response, null);
  assert.equal(popup.elements[0].clicks, 1);
  runPressChecks(runtime);
  assert.deepEqual(plain(applied.response), { ok: false, code: "NOT_CONFIRMED" });
  assert.equal(runtime.readPage().consent.choice, null);
});

test("a banner that closes a moment after the press is confirmed then, with the press time kept", () => {
  const slow = consentBanner(["모두 거절", "모두 허용"], { closes: false });
  const runtime = loadContentRuntime(slow.document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  const before = Date.now();
  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: "reject_all" });
  runtime.runTimerWithDelay(250);
  assert.equal(applied.response, null);
  slow.dialog._style = { display: "none" };
  runtime.runTimerWithDelay(250);
  assert.deepEqual(plain(applied.response), { ok: true, kind: "reject_all" });
  const choice = runtime.readPage().consent.choice;
  assert.equal(choice.kind, "reject_all");
  assert.ok(Date.parse(choice.at) >= before - 1000 && Date.parse(choice.at) <= Date.now());

  const slowAuto = consentBanner(["Accept all", "Reject all"], { closes: false });
  const auto = autoRuntime(slowAuto.document);
  pressAuto(auto);
  assert.equal(auto.readPage().consent.choice, null);
  slowAuto.dialog.remove();
  auto.runTimerWithDelay(250);
  assert.equal(auto.readPage().consent.choice.via, "auto");
  assert.equal(auto.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.via, "auto");
});

test("a listed option that now leads to another page is not pressed", () => {
  const { document, elements } = consentBanner([{ text: "모두 거절", attributes: { tag: "a", href: "#" } }, "모두 허용"]);
  const runtime = loadContentRuntime(document);
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.equal(response.options[0].kind, "reject_all");
  elements[0].setAttribute("href", "https://elsewhere.example/refuse");
  const applied = runtime.dispatchMessage({ type: "APPLY_CONSENT_CHOICE", optionId: response.options[0].id, kind: "reject_all" });
  assert.deepEqual(plain(applied.response), { ok: false, code: "STALE" });
  assert.equal(elements[0].clicks, undefined);
});

test("the cookie settings opener skips links to other pages and controls that save or accept", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText("A news article."));
  const footer = body.appendChild(new MockElement("footer"));
  const button = consentButton(footer, "Cookie Settings", { tag: "button" });
  const link = consentButton(footer, "Your Privacy Choices", { tag: "a", href: "https://content.example/privacy-choices" });
  const runtime = loadContentRuntime(new MockDocument(html, body));
  const { response } = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" });
  assert.equal(response.source, "settings_link");
  assert.equal(response.settingsLink.label, "Cookie Settings");
  const opened = runtime.dispatchMessage({ type: "OPEN_COOKIE_SETTINGS", linkId: response.settingsLink.id }).response;
  assert.deepEqual(plain(opened), { ok: true });
  assert.equal(button.clicks, 1);
  assert.equal(link.clicks, undefined);

  // Only a link elsewhere, or a control that saves: nothing is offered.
  const onlyLink = new MockElement("html");
  const onlyLinkBody = onlyLink.appendChild(new MockElement("body"));
  consentButton(onlyLinkBody, "Your Privacy Choices", { tag: "a", href: "https://content.example/privacy-choices" });
  consentButton(onlyLinkBody, "쿠키 설정 저장");
  consentButton(onlyLinkBody, "Cookie settings: accept all");
  const none = loadContentRuntime(new MockDocument(onlyLink, onlyLinkBody)).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.equal(none.source, "none");
  assert.equal(none.settingsLink, null);
});

test("what is chosen now is unknown without a banner, after saved preferences, and only none while a banner asks", () => {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText("A news article."));
  const noBanner = loadContentRuntime(new MockDocument(html, body)).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
  assert.equal(noBanner.current, "unknown");

  const asking = consentBanner(["모두 거절", "모두 허용"]);
  assert.equal(loadContentRuntime(asking.document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "none");

  const saved = consentBanner(["설정 저장", "모두 허용"], { closes: false });
  const runtime = loadContentRuntime(saved.document, { automaticAllowed: true });
  saved.document.dispatch("click", { isTrusted: true, target: saved.elements[0] });
  assert.equal(runtime.readPage().consent.choice.kind, "save_preferences");
  assert.equal(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.current, "unknown");
});

test("any click of the user's inside a banner stops automatic refusal, inside a shadow root too", () => {
  // Opening the banner's own settings is the user taking over.
  const settings = consentBanner(["Accept all", "Reject all", "Cookie settings"]);
  const runtime = autoRuntime(settings.document);
  assert.equal(autoPressTimers(runtime).length, 1);
  settings.document.dispatch("click", { isTrusted: true, target: settings.elements[2] });
  for (const timer of Array.from(runtime.timers.values())) if (timer.delay === 600) timer.callback();
  assert.equal(settings.elements[1].clicks, undefined);

  // A banner inside an open shadow root: the event's target is the host.
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const host = body.appendChild(new MockElement("div", { id: "consent-host" }));
  const shadow = new MockElement("div");
  shadow.host = host;
  const banner = shadow.appendChild(new MockElement("div", { role: "dialog", "aria-label": "Cookie consent" }));
  banner.appendChild(new MockText("We use cookies."));
  const reject = consentButton(banner, "Reject all");
  const document = new MockDocument(html, body);
  const watched = loadContentRuntime(document, { automaticAllowed: true, settingsExtra: AUTO });
  document.dispatch("click", { isTrusted: true, target: host, composedPath: () => [reject, banner, shadow, host, body, html] });
  assert.equal(watched.readPage().consent.choice?.kind, "reject_all");
  assert.equal(watched.readPage().consent.choice?.via, "user");
});

test("the popup's options and the behavior verdict agree on which labels refuse", () => {
  const labels = {
    refusal: ["미동의", "동의 안 함", "허용안함", "동의하지 않음", "모두 거절", "거부", "Disagree", "Do not agree", "Reject all", "Continue without accepting"],
    notRefusal: ["거절하지 않음", "Don't reject", "모두 동의", "전부동의", "Accept all"]
  };
  for (const [group, list] of Object.entries(labels)) {
    for (const label of list) {
      const { document } = consentBanner(["모두 허용", label]);
      const kinds = loadContentRuntime(document).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options.map((option) => option.kind);
      const behavior = analyzeBehavior({
        pageUrl: "https://shop.example.co.kr/",
        pageLanguage: "ko",
        consent: { detected: true, containers: [{ text: "쿠키", buttons: ["모두 허용", label], toggles: [] }] }
      });
      assert.equal(kinds.includes("reject_all"), group === "refusal", `content: ${label}`);
      assert.equal(behavior.consent.rejectAvailable, group === "refusal", `behavior: ${label}`);
    }
  }
});

// Ruling R-FR7: on a short page <body> itself can look like a consent
// banner. Cookie evidence is read only below it, so a footer's cookie link
// does not make a newsletter or marketing dialog a cookie banner.
function shortPageWithModal(text, buttons, footer) {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockText("주문서 작성"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog" }));
  dialog.appendChild(new MockText(text));
  const elements = buttons.map((label) => consentButton(dialog, label));
  for (const element of elements) element.onClick = () => dialog.remove();
  const foot = body.appendChild(new MockElement("footer"));
  if (footer) consentButton(foot, footer.text, footer.attributes);
  return { html, body, dialog, elements, document: new MockDocument(html, body) };
}

test("a footer cookie link or button on a short page is no cookie evidence for another dialog", () => {
  for (const [text, buttons, footer] of [
    ["Do you consent to receive our newsletter?", ["Agree", "Decline"], { text: "Cookie policy", attributes: { tag: "a", href: "/cookie-policy" } }],
    ["Do you consent to receive our newsletter?", ["Agree", "Decline"], { text: "Cookie settings", attributes: { tag: "button" } }],
    ["광고성 정보(SMS·이메일) 수신에 동의하시겠어요?", ["동의", "거부"], { text: "쿠키 정책", attributes: { tag: "a", href: "/cookie-policy" } }],
    ["주문을 위해 개인정보 제3자 제공에 동의해 주세요.", ["동의", "거부"], { text: "쿠키 정책", attributes: { tag: "a", href: "/cookie-policy" } }]
  ]) {
    for (const filler of [0, 2000]) {
      const page = shortPageWithModal(text, buttons, footer);
      if (filler) page.body.appendChild(new MockElement("main")).appendChild(new MockText("x".repeat(filler)));
      const runtime = autoRuntime(page.document);
      const label = `${text} / ${footer.text} / ${filler}`;
      assert.equal(autoPressTimers(runtime).length, 0, label);
      for (const timer of Array.from(runtime.timers.values())) if (timer.delay === 600) timer.callback();
      assert.deepEqual(page.elements.map((element) => element.clicks), [undefined, undefined], label);
      const options = runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response;
      assert.deepEqual(plain(options.options), [], label);
      assert.equal(runtime.readPage().consent.choice, null, label);
    }
  }
  // Nor does a known platform button elsewhere on the page, hidden or not.
  const elsewhere = shortPageWithModal("Do you consent to receive our newsletter?", ["Agree", "Decline"], {
    text: "Reject all",
    attributes: { tag: "button", id: "onetrust-reject-all-handler" }
  });
  elsewhere.body.childNodes.at(-1).childNodes[0]._style = { display: "none" };
  const runtime = autoRuntime(elsewhere.document);
  assert.equal(autoPressTimers(runtime).length, 0);
  assert.deepEqual(plain(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options), []);
});

test("on the same short page a real cookie banner, or a OneTrust one, is still offered and refused", () => {
  const banner = shortPageWithModal("이 사이트는 쿠키를 사용해요.", ["모두 허용", "모두 거절"], {
    text: "쿠키 정책",
    attributes: { tag: "a", href: "/cookie-policy" }
  });
  const runtime = autoRuntime(banner.document);
  assert.deepEqual(plain(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options.map((option) => option.kind)), [
    "reject_all",
    "accept_all"
  ]);
  pressAuto(runtime);
  assert.deepEqual(banner.elements.map((element) => element.clicks), [undefined, 1]);
  assert.equal(runtime.readPage().consent.choice.kind, "reject_all");

  // OneTrust's own buttons, in a banner whose text names no cookie: its
  // visible platform button is the evidence for the banner's other choices.
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  body.appendChild(new MockElement("footer")).appendChild(new MockText("Cookie policy"));
  const dialog = body.appendChild(new MockElement("div", { role: "dialog" }));
  dialog.appendChild(new MockText("We and our partners ask for your consent."));
  const accept = consentButton(dialog, "Accept", { id: "onetrust-accept-btn-handler" });
  const reject = consentButton(dialog, "Reject", { id: "onetrust-reject-all-handler" });
  const necessary = consentButton(dialog, "Necessary only");
  for (const element of [accept, reject, necessary]) element.onClick = () => dialog.remove();
  const oneTrust = autoRuntime(new MockDocument(html, body));
  assert.deepEqual(plain(oneTrust.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options.map((option) => option.kind)), [
    "reject_all",
    "necessary_only",
    "accept_all"
  ]);
  pressAuto(oneTrust);
  assert.equal(reject.clicks, 1);
  assert.equal(accept.clicks, undefined);
  // Hidden, that button is no evidence: only the platform's own buttons stay.
  dialog.isConnected = true;
  body.appendChild(dialog);
  reject._style = { display: "none" };
  accept._style = { display: "none" };
  const hidden = loadContentRuntime(new MockDocument(html, body));
  assert.deepEqual(plain(hidden.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options), []);
});

// Ruling R-FR8: evidence comes from the container and its banner chain only
// (ancestors that are dialog-like or carry a consent tool's marker). A page
// wrapper that holds the dialog and a footer's cookie link is no banner.
function wrappedPageWithModal(text, buttons) {
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const root = body.appendChild(new MockElement("div", { id: "root" }));
  root.appendChild(new MockText("주문서 작성"));
  const dialog = root.appendChild(new MockElement("div", { role: "dialog" }));
  dialog.appendChild(new MockText(text));
  const elements = buttons.map((label) => consentButton(dialog, label));
  for (const element of elements) element.onClick = () => dialog.remove();
  const footer = root.appendChild(new MockElement("footer"));
  consentButton(footer, "Cookie policy", { tag: "a", href: "/cookie-policy" });
  return { root, elements, document: new MockDocument(html, body) };
}

test("a page wrapper holding another dialog and a footer cookie link is no cookie banner", () => {
  for (const [text, buttons] of [
    ["Do you consent to receive our newsletter?", ["Agree", "Decline"]],
    ["광고성 정보(SMS·이메일) 수신에 동의하시겠어요?", ["동의", "거부"]]
  ]) {
    const page = wrappedPageWithModal(text, buttons);
    const runtime = autoRuntime(page.document);
    assert.equal(autoPressTimers(runtime).length, 0, text);
    for (const timer of Array.from(runtime.timers.values())) if (timer.delay === 600) timer.callback();
    assert.deepEqual(page.elements.map((element) => element.clicks), [undefined, undefined], text);
    assert.deepEqual(plain(runtime.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options), [], text);
  }
});

test("a fixed banner's heading, a consent tool's banner and an in-flow banner's own words still count", () => {
  // Fixed-position banner: 쿠키 is in its heading, outside the button row.
  const html = new MockElement("html");
  const body = html.appendChild(new MockElement("body"));
  const root = body.appendChild(new MockElement("div", { id: "root" }));
  root.appendChild(new MockText("A news article."));
  const banner = root.appendChild(new MockElement("div", { class: "notice" }));
  banner._style = { position: "fixed" };
  banner.appendChild(new MockElement("h2")).appendChild(new MockText("쿠키 사용 안내"));
  const row = banner.appendChild(new MockElement("div", { class: "consent-actions" }));
  row.appendChild(new MockText("동의 여부를 골라 주세요"));
  const fixedButtons = ["모두 허용", "모두 거절"].map((label) => consentButton(row, label));
  for (const element of fixedButtons) element.onClick = () => banner.remove();
  const fixed = autoRuntime(new MockDocument(html, body));
  assert.deepEqual(plain(fixed.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options.map((option) => option.kind)), [
    "reject_all",
    "accept_all"
  ]);
  // The same heading on a plain in-flow wrapper is not part of the banner.
  banner._style = {};
  assert.deepEqual(plain(loadContentRuntime(new MockDocument(html, body)).dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options), []);
  banner._style = { position: "fixed" };
  pressAuto(fixed);
  assert.deepEqual(fixedButtons.map((element) => element.clicks), [undefined, 1]);
  assert.equal(fixed.readPage().consent.choice.kind, "reject_all");

  // OneTrust's banner, by its own buttons.
  const oneTrust = consentBanner([
    { text: "Allow everything", attributes: { id: "onetrust-accept-btn-handler" } },
    { text: "Reject All", attributes: { id: "onetrust-reject-all-handler" } }
  ]);
  const oneTrustRuntime = autoRuntime(oneTrust.document);
  pressAuto(oneTrustRuntime);
  assert.deepEqual(oneTrust.elements.map((element) => element.clicks), [undefined, 1]);

  // An in-flow banner (no dialog role, not fixed) whose own text names cookies.
  const flowHtml = new MockElement("html");
  const flowBody = flowHtml.appendChild(new MockElement("body"));
  const flowRoot = flowBody.appendChild(new MockElement("div", { id: "root" }));
  const flow = flowRoot.appendChild(new MockElement("section", { id: "consent-box" }));
  flow.appendChild(new MockText("이 사이트는 쿠키를 사용해요."));
  const flowButtons = ["동의", "거부"].map((label) => consentButton(flow, label));
  for (const element of flowButtons) element.onClick = () => flow.remove();
  const inFlow = autoRuntime(new MockDocument(flowHtml, flowBody));
  assert.deepEqual(plain(inFlow.dispatchMessage({ type: "GET_CONSENT_OPTIONS" }).response.options.map((option) => option.kind)), [
    "reject_all",
    "accept_all"
  ]);
  pressAuto(inFlow);
  assert.deepEqual(flowButtons.map((element) => element.clicks), [undefined, 1]);
});
