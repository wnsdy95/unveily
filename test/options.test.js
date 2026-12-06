// The settings page: its sections, its words, and options.js run against a
// fake DOM and a fake chrome API with the real i18n and storage modules bound
// to the names it imports (as popupRuntime.test.js does for the popup).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

import { setLocalePreference, t as realT } from "../src/i18n.js";
import { renderMoreMenu } from "../src/popupView.js";

const optionsHtml = await readFile(new URL("../src/options.html", import.meta.url), "utf8");
const OPTIONS_URL = new URL("../src/options.js", import.meta.url);
const optionsSource = await readFile(OPTIONS_URL, "utf8");
const popupHtml = await readFile(new URL("../src/popup.html", import.meta.url), "utf8");

const AUDIT_URL_KO = "https://unveily-audit-trial.onrender.com/";
const AUDIT_URL_EN = "https://unveily-audit-trial.onrender.com/?hl=en";

// --- The page as a person sees it -------------------------------------------

function escapeText(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// options.html with every data-i18n text, placeholder and label in `t`'s
// language, as applyI18n leaves it.
function renderPage(html, t) {
  const start = html.indexOf("<body");
  let body = html.slice(start, html.indexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
  body = body.replace(
    /(<([a-z0-9]+)\b[^>]*\bdata-i18n="([^"]+)"[^>]*>)([\s\S]*?)(<\/\2>)/g,
    (match, open, tag, key, inner, close) => {
      assert.doesNotMatch(inner, /</, `${key}: a data-i18n element must hold text only`);
      return `${open}${escapeText(t(key))}${close}`;
    }
  );
  // applyI18n replaces a translated placeholder or label; the HTML's own
  // (Korean) text is what shows before it runs.
  body = body.replace(/<[a-z]+\b[^>]*data-i18n-(?:placeholder|aria-label)="[^"]+"[^>]*>/g, (tag) =>
    tag
      .replace(/\s(placeholder|aria-label)="[^"]*"(?=[\s\S]*data-i18n-\1=)/g, "")
      .replace(/data-i18n-(placeholder|aria-label)="([^"]+)"/g, (match, kind, key) => `${kind}-text="${escapeText(t(key))}"`)
  );
  return body;
}

function visibleText(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// Placeholders, accessible names and titles are read too.
function attributeTexts(html) {
  return [...html.matchAll(/\b(?:placeholder|aria-label|placeholder-text|aria-label-text|title|alt)="([^"]*)"/g)].map((match) => match[1]);
}

function pageWords(t) {
  const rendered = renderPage(optionsHtml, t);
  const titleKey = /<title data-i18n="([^"]+)"/.exec(optionsHtml)?.[1];
  return [t(titleKey), visibleText(rendered), ...attributeTexts(rendered)];
}

// The words the user said nobody would understand, formal 합니다체, and raw
// names from the code (the popup's list plus the settings page's own jargon).
const BANNED_KO = /관찰|정합도|origin|DOM|메타데이터|스냅샷|컴패니언|오버레이|상시|감시|스크립트|리포트|URL|fragment|벤더|룰|카테고리|서비스 워커|세션|발췌|HTTP|도메인 패턴/i;
const FORMAL_KO = /습니다|입니다|합니다|됩니다|십시오/;
const BANNED_EN = /observ|\borigin\b|\bDOM\b|metadata|snapshot|companion|overlay|monitoring|\bscript\b|fragment|\bvendors?\b|service worker|session|excerpt|\banalys(?:e|ed|es|ing)\b|HTTP|domain pattern|\b[a-z]+_[a-z_]+\b/i;

function assertPlain(rawText, locale, where) {
  // Web addresses are data, not words.
  const text = String(rawText).replace(/https?:\/\/\S+/g, "");
  if (locale === "ko") {
    assert.doesNotMatch(text, BANNED_KO, `ko jargon (${where}): ${text}`);
    assert.doesNotMatch(text, FORMAL_KO, `ko formal tone (${where}): ${text}`);
  } else {
    assert.doesNotMatch(text, BANNED_EN, `en jargon (${where}): ${text}`);
    // "한국어" is the name of the Korean choice in the language list.
    assert.doesNotMatch(text.replace(/한국어/g, ""), /[가-힣]/, `en shows Korean (${where}): ${text}`);
  }
}

function tagWithId(html, id) {
  return new RegExp(`<[a-z][a-z0-9]*\\b[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] || "";
}

// --- options.js in a fake page ----------------------------------------------

const BODY_MARKER = "const ruleForm";
assert.ok(optionsSource.includes(BODY_MARKER), "options.js state should start with the form lookup");
// The import lines (bound below instead) are blanked to spaces, so the body
// keeps the file's own offsets and runs under the file's own address: what
// these tests execute is measured as src/options.js in the coverage report.
const optionsBodyStart = optionsSource.indexOf(BODY_MARKER);
const optionsBody = optionsSource.slice(0, optionsBodyStart).replace(/[^\n]/g, " ") + optionsSource.slice(optionsBodyStart);
const optionsImports = {};
for (const [, names, file] of optionsSource.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/([^"]+)";/g)) {
  const module = await import(`../src/${file}`);
  for (const name of names.split(",").map((part) => part.trim()).filter(Boolean)) {
    assert.ok(name in module, `${file} should export ${name}`);
    optionsImports[name] = module[name];
  }
}

class FakeClassList {
  constructor() {
    this.values = new Set();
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
  constructor(id = "", { value = "", checked = false, name = "" } = {}) {
    this.id = id;
    this.name = name;
    this.hidden = false;
    this.disabled = false;
    this.checked = checked;
    this.value = value;
    this.open = false;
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
      await listener({ target: this, currentTarget: this, preventDefault() {}, ...event });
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
  reset() {}
  focus() {}
  closest() {
    return null;
  }
}

async function settle() {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

// `permission`: whether Chrome has granted contentSettings, and `grant`
// whether its prompt is answered with yes. `cookieBlocks`: the worker's list
// of blocked sites (LIST_COOKIE_BLOCKS), or a function answering the message.
async function openOptions({
  uiLanguage = "ko",
  storage = {},
  overlay = { ok: true, enabled: false },
  setOverlay,
  checkResult,
  matchMedia,
  permission = false,
  grant = true,
  cookieBlocks = [],
  unblock,
  unblockAll,
  removeAnswer = true,
  confirmAnswer = true
} = {}) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const sectionInputs = ["processors", "purpose", "security", "cookies_tracking", "third_party", "overseas_transfer"].map(
    (value) => new FakeElement(`section-${value}`, { value, name: "section" })
  );
  const titleElement = new FakeElement("title");
  titleElement.dataset.i18n = "optionTitle";
  const storageData = structuredClone(storage);
  // `events`: permission prompts and storage writes, in order.
  const state = {
    messages: [],
    openedOptions: 0,
    events: [],
    permission,
    cookieBlocks: typeof cookieBlocks === "function" ? cookieBlocks : structuredClone(cookieBlocks)
  };
  const storageListeners = [];
  const fakeDocument = {
    documentElement: new FakeElement("html"),
    title: "",
    querySelector(selector) {
      if (selector === "title") return titleElement;
      if (selector.startsWith("#")) return element(selector.slice(1));
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "input, textarea, select, button") return [...elements.values(), ...sectionInputs];
      if (selector === "input[name='section']") return sectionInputs;
      if (selector === "input[name='section']:checked") return sectionInputs.filter((input) => input.checked);
      return [];
    }
  };
  const fakeChrome = {
    i18n: { getUILanguage: () => uiLanguage, getMessage: () => "" },
    storage: {
      local: {
        async setAccessLevel() {},
        async get(keys) {
          const list = keys === null || keys === undefined ? Object.keys(storageData) : Array.isArray(keys) ? keys : [keys];
          return structuredClone(Object.fromEntries(list.filter((key) => key in storageData).map((key) => [key, storageData[key]])));
        },
        async set(values) {
          state.events.push(`set:${Object.keys(values).join(",")}`);
          Object.assign(storageData, structuredClone(values));
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete storageData[key];
        }
      },
      onChanged: {
        listeners: storageListeners,
        addListener(listener) {
          storageListeners.push(listener);
        }
      }
    },
    // Objects from options.js come from the page's own realm: compared as JSON.
    permissions: {
      async contains(details) {
        assert.equal(JSON.stringify(details), '{"permissions":["contentSettings"]}');
        return state.permission;
      },
      // Chrome asks only within the click: the call must come before any await.
      request(details) {
        assert.equal(JSON.stringify(details), '{"permissions":["contentSettings"]}');
        state.events.push("permission-prompt");
        if (grant) state.permission = true;
        return Promise.resolve(grant);
      },
      async remove(details) {
        assert.equal(JSON.stringify(details), '{"permissions":["contentSettings"]}');
        state.events.push("permission-remove");
        if (removeAnswer) state.permission = false;
        return removeAnswer;
      }
    },
    runtime: {
      lastError: null,
      async openOptionsPage() {
        state.openedOptions += 1;
      },
      async sendMessage(message) {
        state.messages.push(structuredClone(message));
        if (message.type === "GET_COMPANION_OVERLAY_PREFERENCE") return structuredClone(overlay);
        if (message.type === "SET_COMPANION_OVERLAY_PREFERENCE") {
          return setOverlay ? setOverlay(message) : { ok: true, enabled: message.enabled };
        }
        if (message.type === "CHECK_SAVED_POLICIES_NOW") {
          return checkResult || { ok: true, checked: 1, changed: 0, notified: 0, failed: 0 };
        }
        if (message.type === "LIST_COOKIE_BLOCKS") {
          return typeof state.cookieBlocks === "function"
            ? state.cookieBlocks(message)
            : { ok: true, sites: structuredClone(state.cookieBlocks) };
        }
        if (message.type === "UNBLOCK_AD_COOKIES") {
          if (unblock) return unblock(message);
          state.cookieBlocks = state.cookieBlocks.filter((entry) => entry.site !== message.site);
          return { ok: true };
        }
        if (message.type === "UNBLOCK_ALL_AD_COOKIES") {
          state.events.push("unblock-all");
          if (unblockAll) return unblockAll(message);
          state.cookieBlocks = [];
          return { ok: true };
        }
        return { ok: false };
      }
    }
  };

  // The real i18n and storage modules read the main realm's globals.
  globalThis.document = fakeDocument;
  globalThis.chrome = fakeChrome;
  await setLocalePreference(storageData.uiLocaleOverride || "auto");
  vm.runInNewContext(
    optionsBody,
    {
      ...optionsImports,
      chrome: fakeChrome,
      document: fakeDocument,
      globalThis: { confirm: () => confirmAnswer, ...(matchMedia ? { matchMedia } : {}) },
      URL,
      console,
      setTimeout,
      clearTimeout
    },
    { filename: OPTIONS_URL.href }
  );
  await settle();
  return {
    element,
    sectionInputs,
    state,
    storageData,
    // chrome.storage.onChanged, as Chrome fires it for a write elsewhere.
    async storageChanged(changes) {
      for (const listener of storageListeners) await listener(changes, "local");
      await settle();
    }
  };
}

function closeOptions() {
  delete globalThis.document;
  delete globalThis.chrome;
}

const SAVED_POLICY_URL = "https://shop.example/privacy";
function savedPolicyStorage() {
  return {
    policySnapshots: {
      [SAVED_POLICY_URL]: {
        key: SAVED_POLICY_URL,
        origin: "https://shop.example",
        title: "Privacy Policy",
        url: SAVED_POLICY_URL,
        capturedAt: "2026-12-05T12:39:00.000Z",
        textHash: "a".repeat(64),
        hashAlgorithm: "sha256",
        textLength: 20,
        normalizedText: "Old privacy policy.",
        policySections: [],
        riskSummary: { level: "medium", score: 50, riskIds: [] },
        rulesVersion: 2,
        kind: "privacy"
      }
    },
    policyCheckHealth: {
      [SAVED_POLICY_URL]: {
        lastAttemptAt: "2026-12-06T01:00:00.000Z",
        lastSuccessAt: "",
        consecutiveFailures: 2,
        errorCategory: "redirect"
      }
    },
    customVendorRules: [
      {
        id: "rule-1",
        vendor: "NICE",
        patterns: ["niceid.co.kr"],
        category: "error_monitoring",
        risk: "infrastructure",
        expectedPolicySections: ["processors", "overseas_transfer"]
      }
    ]
  };
}

// --- Sections ---------------------------------------------------------------

test("settings sections come in order: language, watching, page badge, cookie choices, watched policies, then Advanced collapsed", () => {
  const headings = [...optionsHtml.matchAll(/<(?:h2\b[^>]*|summary>\s*<span\b[^>]*)data-i18n="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(headings, [
    "settingsLanguageTitle",
    "settingsWatchTitle",
    "settingsBadgeTitle",
    "settingsCookieTitle",
    "settingsWatchedTitle",
    "settingsAdvancedTitle"
  ]);
  const controls = ["uiLanguageSelect", "observationEnabled", "excludedOrigins", "companionOverlayEnabled", "consentAutoReject", "cookieBlockAuto", "cookieBlockList", "cookieBlockClearAll", "snapshotList", "checkPoliciesButton", "advancedSettings", "ruleForm", "ruleList", "siteAuditLink"];
  const positions = controls.map((id) => optionsHtml.indexOf(`id="${id}"`));
  assert.ok(positions.every((position) => position > 0), JSON.stringify(Object.fromEntries(controls.map((id, index) => [id, positions[index]]))));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "sections are in the order of the design");

  // Custom company rules sit inside a collapsed <details>.
  const details = tagWithId(optionsHtml, "advancedSettings");
  assert.match(details, /^<details\b/);
  assert.doesNotMatch(details, /\bopen\b/);
  const detailsEnd = optionsHtml.indexOf("</details>");
  assert.ok(optionsHtml.indexOf('id="ruleForm"') < detailsEnd && optionsHtml.indexOf('id="ruleList"') < detailsEnd);

  // The Korean text in the HTML (shown before applyI18n runs) is the design's.
  for (const [key, ko] of [
    ["settingsLanguageTitle", "언어"],
    ["settingsWatchTitle", "사이트 활동 살펴보기"],
    ["settingsBadgeTitle", "페이지에 위험도 배지 표시"],
    ["settingsCookieTitle", "쿠키 선택과 차단"],
    ["settingsWatchedTitle", "변경 알림을 받는 문서"],
    ["settingsAdvancedTitle", "고급"]
  ]) {
    assert.match(optionsHtml, new RegExp(`data-i18n="${key}">${ko}<`), `${key} ko fallback in the HTML`);
  }
});

test("section titles read the same in both languages as the design names them", async () => {
  const expected = {
    ko: ["언어", "사이트 활동 살펴보기", "페이지에 위험도 배지 표시", "변경 알림을 받는 문서", "고급"],
    en: ["Language", "Watch site activity", "Show a risk badge on pages", "Watched documents", "Advanced"]
  };
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    assert.deepEqual(
      ["settingsLanguageTitle", "settingsWatchTitle", "settingsBadgeTitle", "settingsWatchedTitle", "settingsAdvancedTitle"].map((key) => realT(key)),
      expected[locale]
    );
  }
  await setLocalePreference("auto");
});

test("the page-badge switch is on the settings page, off by default, and gone from the popup", () => {
  const toggle = tagWithId(optionsHtml, "companionOverlayEnabled");
  assert.match(toggle, /<input\b[^>]*type="checkbox"/);
  assert.doesNotMatch(toggle, /\bchecked\b/, "off by default");
  assert.doesNotMatch(popupHtml, /data-action="overlay"|companionOverlayToggleButton|companionOverlayEnabled/);
  const menu = renderMoreMenu({ t: realT, canWatchPolicy: true, canExport: true, storageAvailable: true, locale: "auto" });
  assert.doesNotMatch(menu, /data-action="overlay"|companionOverlayToggleButton/);
});

test("the page-badge section previews the mascot with its corner marks, and says how the toolbar changes", async () => {
  const section = /<section class="card" aria-labelledby="badgeTitle">([\s\S]*?)<\/section>/.exec(optionsHtml)?.[1] || "";
  const preview = /<div class="badge-preview" aria-hidden="true">([\s\S]*?)<\/div>\s*<p/.exec(section)?.[1] || "";
  assert.doesNotMatch(section, /badge-dot/, "the round badges are gone");
  const tiles = preview.split('<span class="mascot-tile').slice(1);
  assert.equal(tiles.length, 4);
  [["low", "✓"], ["medium", "!"], ["high", "!"], ["unknown", ""]].forEach(([level, mark], index) => {
    assert.match(tiles[index], new RegExp(`<img src="\\./brand/page/${level}\\.webp" alt="" width="40" height="40">`), level);
    if (mark) assert.match(tiles[index], new RegExp(`<span class="tile-mark mark-${level}">${mark.replace("!", "\\!")}</span>`), level);
    else assert.doesNotMatch(tiles[index], /tile-mark/, level);
  });
  const expected = {
    ko: [/캐릭터/, /웃는 얼굴과 초록 ✓는 낮음/, /놀란 얼굴과 노란 !는 주의/, /당황한 얼굴과 빨간 !는 높음/, /표시가 없으면 판단 보류/, /안전하다는 뜻은 아니에요/, /unveily 로고와 OK, !, !!, \?/, /알아채거나 가릴 수/, /처음에는 꺼져/],
    en: [/character/, /a smile with a green ✓ for Low/, /a surprised face with a yellow ! for Caution/, /a flustered face with a red ! for High/, /no mark for Not enough information/, /doesn't mean the page is safe/, /unveily logo with OK, !, !! or \?/, /notice or cover/, /off until you turn it on/]
  };
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const pattern of expected[locale]) assert.match(realT("settingsBadgeDescription"), pattern, `${locale}: ${realT("settingsBadgeDescription")}`);
  }
  await setLocalePreference("auto");
});

test("the footer links site operators to the audit page with no tracking and no opener", () => {
  const link = tagWithId(optionsHtml, "siteAuditLink");
  assert.match(link, /^<a\b/);
  assert.match(link, new RegExp(`href="${AUDIT_URL_KO.replace(/[.?/]/g, "\\$&")}"`));
  assert.match(link, /target="_blank"/);
  assert.match(link, /rel="noopener noreferrer"/);
  // Only in the footer, and nowhere else.
  assert.ok(optionsHtml.indexOf('id="siteAuditLink"') > optionsHtml.indexOf("<footer"));
  assert.doesNotMatch(popupHtml, /onrender\.com/);
  assert.doesNotMatch(optionsSource, /utm_|ref=|source=/);
});

test("the site-operator link follows the language chosen on the page", async () => {
  try {
    const page = await openOptions({ uiLanguage: "ko" });
    const link = page.element("siteAuditLink");
    assert.equal(link.getAttribute("href"), AUDIT_URL_KO, "Korean by default");

    page.element("uiLanguageSelect").value = "en";
    await page.element("uiLanguageSelect").dispatch("change");
    assert.equal(link.getAttribute("href"), AUDIT_URL_EN, "?hl=en after switching to English");
    assert.equal(page.storageData.uiLocaleOverride, "en");

    page.element("uiLanguageSelect").value = "ko";
    await page.element("uiLanguageSelect").dispatch("change");
    assert.equal(link.getAttribute("href"), AUDIT_URL_KO);
    closeOptions();

    // Automatic language in an English Chrome is English.
    const english = await openOptions({ uiLanguage: "en-US" });
    assert.equal(english.element("siteAuditLink").getAttribute("href"), AUDIT_URL_EN);
  } finally {
    closeOptions();
    await setLocalePreference("auto");
  }
});

test("the automatic-refusal switch is off by default, says it only presses the site's own refusal, and reads and writes consentAutoReject", async () => {
  const toggle = tagWithId(optionsHtml, "consentAutoReject");
  assert.match(toggle, /<input\b[^>]*type="checkbox"/);
  assert.doesNotMatch(toggle, /\bchecked\b/, "off by default");
  await setLocalePreference("ko");
  assert.equal(realT("settingsCookieAutoRejectToggle"), "앞으로 쿠키 배너에서 자동으로 거절");
  await setLocalePreference("auto");
  try {
    const off = await openOptions();
    const switchEl = off.element("consentAutoReject");
    assert.equal(switchEl.checked, false);
    assert.equal(switchEl.disabled, false);

    switchEl.checked = true;
    await switchEl.dispatch("change");
    assert.equal(off.storageData.consentAutoReject, true);
    assert.equal(off.element("status").textContent, realT("statusConsentAutoRejectOn"));
    switchEl.checked = false;
    await switchEl.dispatch("change");
    assert.equal(off.storageData.consentAutoReject, false);
    assert.equal(off.element("status").textContent, realT("statusConsentAutoRejectOff"));
    closeOptions();

    const on = await openOptions({ storage: { consentAutoReject: true } });
    assert.equal(on.element("consentAutoReject").checked, true);
    closeOptions();

    // Only an exact true counts.
    const odd = await openOptions({ storage: { consentAutoReject: "yes" } });
    assert.equal(odd.element("consentAutoReject").checked, false);
  } finally {
    closeOptions();
  }
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    assert.match(realT("settingsCookieAutoRejectDescription"), locale === "ko" ? /직접 만든 ‘거절’ 버튼/ : /site's own ‘refuse’ button/);
    assert.match(realT("settingsCookieAutoRejectDescription"), locale === "ko" ? /동의는 절대 누르지 않고/ : /never presses accept/);
  }
  await setLocalePreference("auto");
});

test("a failed save puts the automatic-refusal switch back and says so", async () => {
  try {
    const page = await openOptions({ storage: { consentAutoReject: true } });
    const switchEl = page.element("consentAutoReject");
    const original = globalThis.chrome.storage.local.set;
    globalThis.chrome.storage.local.set = async () => {
      throw new Error("quota");
    };
    switchEl.checked = false;
    await switchEl.dispatch("change");
    globalThis.chrome.storage.local.set = original;
    assert.equal(switchEl.checked, true);
    assert.equal(page.element("status").textContent, realT("statusConsentAutoRejectFailed"));
    assert.equal(page.element("status").classList.contains("error"), true);
    assert.equal(switchEl.disabled, false);
  } finally {
    closeOptions();
  }
});

// Spec §4 automatic: off by default. Turning it on asks Chrome for the
// optional contentSettings permission first, within the click itself.
test("the automatic ad-cookie block switch is off by default, asks Chrome's permission when turned on, and stays off when refused", async () => {
  const toggle = tagWithId(optionsHtml, "cookieBlockAuto");
  assert.match(toggle, /<input\b[^>]*type="checkbox"/);
  assert.doesNotMatch(toggle, /\bchecked\b/, "off by default");
  await setLocalePreference("ko");
  assert.equal(realT("settingsCookieBlockAutoToggle"), "광고 회사 쿠키 자동 차단");
  await setLocalePreference("auto");
  try {
    const page = await openOptions();
    const switchEl = page.element("cookieBlockAuto");
    assert.equal(switchEl.checked, false);
    assert.equal(switchEl.disabled, false);
    page.state.events.length = 0;
    switchEl.checked = true;
    await switchEl.dispatch("change");
    assert.deepEqual(page.state.events, ["permission-prompt", "set:cookieBlockAuto"], "Chrome's prompt comes first, in the click");
    assert.equal(page.storageData.cookieBlockAuto, true);
    assert.equal(switchEl.checked, true);
    assert.equal(page.element("status").textContent, realT("statusCookieBlockAutoOn"));
    // Turning it off asks nothing.
    page.state.events.length = 0;
    switchEl.checked = false;
    await switchEl.dispatch("change");
    assert.deepEqual(page.state.events, ["set:cookieBlockAuto"]);
    assert.equal(page.storageData.cookieBlockAuto, false);
    assert.equal(page.element("status").textContent, realT("statusCookieBlockAutoOff"));
    closeOptions();

    // Refused in Chrome's prompt: the switch goes back off and says why.
    const refused = await openOptions({ grant: false });
    const refusedSwitch = refused.element("cookieBlockAuto");
    refusedSwitch.checked = true;
    await refusedSwitch.dispatch("change");
    assert.equal(refusedSwitch.checked, false);
    assert.equal("cookieBlockAuto" in refused.storageData, false, "nothing is saved");
    assert.equal(refused.element("status").textContent, realT("cookieBlockNeedsPermission"));
    assert.equal(refused.element("status").classList.contains("error"), true);
    assert.equal(refusedSwitch.disabled, false);
    closeOptions();

    // Saved on with the permission: on. Saved on but the permission taken
    // back in Chrome, or an odd saved value: off.
    assert.equal((await openOptions({ storage: { cookieBlockAuto: true }, permission: true })).element("cookieBlockAuto").checked, true);
    closeOptions();
    assert.equal((await openOptions({ storage: { cookieBlockAuto: true }, permission: false })).element("cookieBlockAuto").checked, false);
    closeOptions();
    assert.equal((await openOptions({ storage: { cookieBlockAuto: "yes" }, permission: true })).element("cookieBlockAuto").checked, false);
  } finally {
    closeOptions();
  }
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    const words = [realT("settingsCookieBlockAutoDescription"), realT("settingsCookieBlockNote")].join(" ");
    // The block does not stop the requests, and nothing is said about what
    // Chrome does with the rules when its permission is taken back.
    assert.match(words, locale === "ko" ? /요청 자체는 막지 않아요/ : /requests themselves aren't blocked/);
    assert.match(words, locale === "ko" ? /살펴보지 않을 사이트/ : /sites you left out/);
    assert.match(realT("settingsCookieBlockNote"), locale === "ko" ? /차단을 모두 풀려면 ‘모두 해제’를 누르세요/ : /press ‘Unblock all’/);
    assert.doesNotMatch(words, locale === "ko" ? /권한을 (?:빼|없애|지우)면/ : /if you remove|when you remove|removing the permission/i);
  }
  await setLocalePreference("auto");
});

test("the blocked-site list shows one row per site, undoes one through the worker, and ‘모두 해제’ unblocks every site", async () => {
  const sites = [
    { site: "news.example", count: 3, via: "auto", at: "2026-12-06T03:00:00.000Z" },
    { site: "shop.example", count: 1, via: "button", at: "2026-12-05T03:00:00.000Z" }
  ];
  const removeButton = (site) => ({
    target: { closest: (selector) => (selector === "button[data-action='unblock-site']" ? { dataset: { action: "unblock-site", site } } : null) }
  });
  try {
    const page = await openOptions({ cookieBlocks: sites });
    assert.deepEqual(page.state.messages.filter((message) => message.type === "LIST_COOKIE_BLOCKS"), [{ type: "LIST_COOKIE_BLOCKS" }]);
    const rows = page.element("cookieBlockList").innerHTML.split('<article class="item"').slice(1);
    assert.equal(rows.length, 2);
    assert.match(rows[0], /<strong>news\.example<\/strong>/);
    assert.ok(visibleText(rows[0]).includes("광고 회사 3곳"), visibleText(rows[0]));
    assert.ok(visibleText(rows[0]).includes(realT("settingsCookieBlockVia_auto")));
    assert.ok(visibleText(rows[1]).includes(realT("settingsCookieBlockVia_button")));
    assert.match(rows[1], /data-action="unblock-site" data-site="shop\.example"/);
    assert.equal(page.element("cookieBlockClearAll").hidden, false);

    // A site's remove button undoes that site through the worker.
    await page.element("cookieBlockList").dispatch("click", removeButton("news.example"));
    assert.deepEqual(page.state.messages.at(-2), { type: "UNBLOCK_AD_COOKIES", site: "news.example" });
    assert.deepEqual(page.state.messages.at(-1), { type: "LIST_COOKIE_BLOCKS" });
    assert.equal(page.element("cookieBlockList").innerHTML.split('<article class="item"').length - 1, 1);
    assert.equal(page.element("status").textContent, realT("statusCookieBlockRemoved", ["news.example"]));
    // A click elsewhere in the list does nothing.
    const sent = page.state.messages.length;
    await page.element("cookieBlockList").dispatch("click", { target: { closest: () => null } });
    assert.equal(page.state.messages.length, sent);

    // A block added elsewhere (the popup, or automatically) shows up here.
    page.state.cookieBlocks = [{ site: "blog.example", count: 2, via: "auto", at: "2026-12-06T04:00:00.000Z" }, ...page.state.cookieBlocks];
    await page.storageChanged({ observationSettings: { newValue: {} } });
    assert.equal(page.state.messages.length, sent, "other settings do not reload the list");
    await page.storageChanged({ cookieBlockRules: { newValue: {} } });
    assert.match(page.element("cookieBlockList").innerHTML, /blog\.example/);

    // ‘모두 해제’ asks first, then unblocks every site through the worker.
    page.element("status").textContent = "";
    await page.element("cookieBlockClearAll").dispatch("click");
    assert.deepEqual(page.state.messages.at(-2), { type: "UNBLOCK_ALL_AD_COOKIES" });
    assert.equal(visibleText(page.element("cookieBlockList").innerHTML), realT("cookieBlockListEmpty"));
    assert.equal(page.element("cookieBlockClearAll").hidden, true);
    assert.equal(page.element("status").textContent, realT("statusCookieBlockClearedAll"));
    closeOptions();

    const declined = await openOptions({ cookieBlocks: sites, confirmAnswer: false });
    await declined.element("cookieBlockClearAll").dispatch("click");
    assert.equal(declined.state.messages.some((message) => message.type === "UNBLOCK_ALL_AD_COOKIES"), false);
    closeOptions();

    // A refused undo keeps the row and says so.
    const failing = await openOptions({ cookieBlocks: sites, unblock: () => ({ ok: false, code: "UNBLOCK_FAILED" }) });
    await failing.element("cookieBlockList").dispatch("click", removeButton("shop.example"));
    assert.equal(failing.element("status").textContent, realT("cookieBlockUndoFailed"));
    assert.equal(failing.element("status").classList.contains("error"), true);
    assert.match(failing.element("cookieBlockList").innerHTML, /shop\.example/);
    closeOptions();

    // The worker can't list them: say so, and offer nothing to unblock.
    const unreadable = await openOptions({ cookieBlocks: () => ({ ok: false, code: "STORAGE_ISOLATION_UNAVAILABLE" }) });
    assert.equal(visibleText(unreadable.element("cookieBlockList").innerHTML), realT("cookieBlockListFailed"));
    assert.equal(unreadable.element("cookieBlockClearAll").hidden, true);
  } finally {
    closeOptions();
  }
});

// Ruling R-FR3: settings can give Chrome's permission back, lifting every
// block first, and shows the control only while the permission is granted.
test("‘권한 해제’ shows only while the permission is granted, lifts every block, then gives the permission back", async () => {
  const sites = [{ site: "news.example", count: 3, via: "auto", at: "2026-12-06T03:00:00.000Z" }];
  assert.match(tagWithId(optionsHtml, "cookieBlockReleasePermission"), /\bhidden\b/, "hidden until the permission is known");
  try {
    const without = await openOptions({ permission: false, cookieBlocks: sites });
    assert.equal(without.element("cookieBlockReleasePermission").hidden, true);
    closeOptions();

    const page = await openOptions({ permission: true, cookieBlocks: sites, storage: { cookieBlockAuto: true } });
    assert.equal(page.element("cookieBlockAuto").checked, true);
    const release = page.element("cookieBlockReleasePermission");
    assert.equal(release.hidden, false);
    assert.match(tagWithId(optionsHtml, "cookieBlockReleasePermission"), /data-i18n="settingsCookieBlockReleasePermission"/);
    page.state.events.length = 0;
    await release.dispatch("click");
    // Ruling R-FR7: automatic blocking goes off first, so no automatic block
    // lands between the clear and the removal; the blocks go while the
    // permission still lets them.
    assert.deepEqual(page.state.events, ["set:cookieBlockAuto", "unblock-all", "permission-remove"]);
    assert.equal(page.storageData.cookieBlockAuto, false);
    assert.equal(page.element("cookieBlockAuto").checked, false);
    assert.equal(page.element("status").textContent, realT("statusCookieBlockPermissionReleased"));
    assert.equal(release.hidden, true, "nothing left to release");
    assert.equal(visibleText(page.element("cookieBlockList").innerHTML), realT("cookieBlockListEmpty"));
    closeOptions();

    // Unblocking fails: the permission is kept, so the rules can still go later.
    const failing = await openOptions({ permission: true, cookieBlocks: sites, unblockAll: () => ({ ok: false, code: "UNBLOCK_FAILED" }) });
    failing.state.events.length = 0;
    await failing.element("cookieBlockReleasePermission").dispatch("click");
    assert.deepEqual(failing.state.events, ["set:cookieBlockAuto", "unblock-all"]);
    assert.equal(failing.element("status").textContent, realT("statusCookieBlockPermissionReleaseFailed"));
    assert.equal(failing.element("status").classList.contains("error"), true);
    assert.equal(failing.element("cookieBlockReleasePermission").hidden, false);
    closeOptions();

    // Asked first; a no does nothing.
    const declined = await openOptions({ permission: true, cookieBlocks: sites, confirmAnswer: false });
    declined.state.events.length = 0;
    await declined.element("cookieBlockReleasePermission").dispatch("click");
    assert.deepEqual(declined.state.events, []);
    closeOptions();

    // Turning automatic blocking on grants it: the control appears.
    const granting = await openOptions({ permission: false });
    assert.equal(granting.element("cookieBlockReleasePermission").hidden, true);
    granting.element("cookieBlockAuto").checked = true;
    await granting.element("cookieBlockAuto").dispatch("change");
    assert.equal(granting.element("cookieBlockReleasePermission").hidden, false);
  } finally {
    closeOptions();
  }
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    const note = realT("settingsCookieBlockNote");
    assert.match(note, locale === "ko" ? /‘권한 해제’/ : /‘Release permission’/);
    assert.doesNotMatch(note, locale === "ko" ? /확장 프로그램 관리 화면/ : /extensions page/);
  }
  await setLocalePreference("auto");
});

test("the page-badge switch reads and saves the preference through the worker", async () => {
  try {
    const page = await openOptions({ overlay: { ok: true, enabled: false } });
    const toggle = page.element("companionOverlayEnabled");
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, false);
    assert.deepEqual(page.state.messages.map((message) => message.type), ["GET_COMPANION_OVERLAY_PREFERENCE", "LIST_COOKIE_BLOCKS"]);

    toggle.checked = true;
    await toggle.dispatch("change");
    assert.deepEqual(page.state.messages.at(-1), { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true });
    assert.equal(toggle.checked, true);
    assert.equal(page.element("status").textContent, realT("statusPageBadgeOn"));
    closeOptions();

    // A refused save puts the switch back and says so.
    const refused = await openOptions({
      overlay: { ok: true, enabled: true },
      setOverlay: () => ({ ok: false, enabled: true, error: "Preference could not be saved" })
    });
    const refusedToggle = refused.element("companionOverlayEnabled");
    assert.equal(refusedToggle.checked, true);
    refusedToggle.checked = false;
    await refusedToggle.dispatch("change");
    assert.equal(refusedToggle.checked, true);
    assert.equal(refused.element("status").textContent, realT("statusPageBadgeFailed"));
    assert.equal(refused.element("status").classList.contains("error"), true);
    closeOptions();

    // Unreadable preference: the switch stays off and can't be used.
    const unreadable = await openOptions({ overlay: { ok: false, enabled: false } });
    assert.equal(unreadable.element("companionOverlayEnabled").checked, false);
    assert.equal(unreadable.element("companionOverlayEnabled").disabled, true);
  } finally {
    closeOptions();
  }
});

test("watching turns off as soon as the switch is flipped and keeps the saved exclusions", async () => {
  try {
    const page = await openOptions({
      storage: { observationSettings: { enabled: true, excludedOrigins: ["https://bank.example"] } }
    });
    const toggle = page.element("observationEnabled");
    assert.equal(toggle.checked, true);
    assert.equal(page.element("excludedOrigins").value, "bank.example");
    // An unsaved, unfinished edit is not saved by the switch.
    page.element("excludedOrigins").value = "bank.example\nnot a site/";
    toggle.checked = false;
    await toggle.dispatch("change");
    assert.deepEqual(page.storageData.observationSettings, { enabled: false, excludedOrigins: ["https://bank.example"] });
    assert.equal(page.element("status").textContent, realT("statusWatchOff"));

    page.element("excludedOrigins").value = "bank.example\nmail.example";
    await page.element("saveObservationSettingsButton").dispatch("click");
    assert.deepEqual(page.storageData.observationSettings, {
      enabled: false,
      excludedOrigins: ["https://bank.example", "https://mail.example"]
    });
    assert.equal(page.element("status").textContent, realT("statusObservationSettingsSaved"));
    assert.equal(page.element("excludedOrigins").value, "bank.example\nmail.example");
  } finally {
    closeOptions();
  }
});

test("saved sites to leave out are listed the way the hint asks for them, and save back unchanged (R33)", async () => {
  // https without a port is shown as the bare site, like the placeholder;
  // http and ports keep the form that saves back to the same site.
  const saved = ["https://bank.example.com", "http://intranet.example", "https://mail.example.com:8443"];
  try {
    const page = await openOptions({ storage: { observationSettings: { enabled: true, excludedOrigins: saved } } });
    const shown = page.element("excludedOrigins").value;
    assert.equal(shown, "bank.example.com\nhttp://intranet.example\nhttps://mail.example.com:8443");
    assert.match(realT("excludedOriginsPlaceholder"), /bank\.example\.com$/);
    await page.element("saveObservationSettingsButton").dispatch("click");
    assert.deepEqual(page.storageData.observationSettings.excludedOrigins, saved);
    assert.equal(page.element("excludedOrigins").value, shown);
  } finally {
    closeOptions();
  }
});

test("a single failed check is not counted as '1 times in a row' (R33)", async () => {
  const storage = savedPolicyStorage();
  storage.policyCheckHealth["https://shop.example/privacy"].consecutiveFailures = 1;
  try {
    for (const locale of ["ko", "en"]) {
      const page = await openOptions({ storage: { ...storage, uiLocaleOverride: locale } });
      const text = visibleText(page.element("snapshotList").innerHTML);
      assert.ok(text.includes(realT("policyCheckErrorRedirect")), text);
      assert.doesNotMatch(text, /1번 연속|1 times|in a row/, `${locale}: ${text}`);
      closeOptions();
    }
    const twice = await openOptions({ storage: { ...savedPolicyStorage(), uiLocaleOverride: "en" } });
    assert.match(visibleText(twice.element("snapshotList").innerHTML), /2 times in a row/);
  } finally {
    closeOptions();
    await setLocalePreference("auto");
  }
});

test("check now asks the worker and shows the result", async () => {
  try {
    const page = await openOptions({ storage: savedPolicyStorage(), checkResult: { ok: true, checked: 1, changed: 1, notified: 1, failed: 0 } });
    await page.element("checkPoliciesButton").dispatch("click");
    assert.equal(page.state.messages.at(-1).type, "CHECK_SAVED_POLICIES_NOW");
    assert.equal(page.element("status").textContent, realT("statusWatchedChecked", [1, 1, 1, 0]));
    assert.match(page.element("snapshotList").innerHTML, /shop\.example/);
  } finally {
    closeOptions();
  }
});

// --- Words ------------------------------------------------------------------

test("every company kind and role is offered in words, never as its stored value (R31)", async () => {
  const selectOptions = (id) => {
    const select = new RegExp(`<select\\b[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(optionsHtml)?.[1] || "";
    return [...select.matchAll(/<option value="([^"]+)"([^>]*)>([^<]*)<\/option>/g)].map((match) => ({
      value: match[1],
      key: /data-i18n="([^"]+)"/.exec(match[2])?.[1] || "",
      fallback: match[3]
    }));
  };
  const categories = selectOptions("category");
  const roles = selectOptions("risk");
  // The stored values do not change.
  assert.deepEqual(categories.map((option) => option.value), ["authentication", "payment", "analytics", "advertising", "support", "error_monitoring", "cdn_security", "hosting", "security", "unknown"]);
  assert.deepEqual(roles.map((option) => option.value), ["processor", "tracking", "infrastructure", "unknown"]);
  const sections = [...optionsHtml.matchAll(/<input type="checkbox" name="section" value="([^"]+)"[^>]*>\s*<span data-i18n="([^"]+)">([^<]*)<\/span>/g)].map((match) => ({
    value: match[1],
    key: match[2],
    fallback: match[3]
  }));
  assert.deepEqual(sections.map((section) => section.value), ["processors", "purpose", "security", "cookies_tracking", "third_party", "overseas_transfer"]);

  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    const rendered = renderPage(optionsHtml, realT);
    for (const option of [...categories, ...roles, ...sections]) {
      assert.ok(option.key, `${option.value} has a label key`);
      const text = realT(option.key);
      assert.notEqual(text, option.key, `${locale}: ${option.key} is missing`);
      assert.ok(rendered.includes(`>${escapeText(text)}<`), `${locale}: ${option.value} label rendered`);
      for (const raw of [option.value, option.value.replace(/_/g, " ")]) {
        assert.notEqual(text.toLowerCase(), raw.toLowerCase(), `${locale}: ${option.value} is shown as its stored value`);
      }
      assert.doesNotMatch(text, /^[a-z_]+$/, `${locale}: ${option.value} reads like code: ${text}`);
      assertPlain(text, locale, option.value);
    }
    // The Korean text in the HTML is a real label too, never the enum.
    if (locale === "ko") {
      for (const option of [...categories, ...roles, ...sections]) assert.equal(option.fallback, realT(option.key));
    }
  }
  await setLocalePreference("auto");
});

test("every word on the settings page reads plainly in both languages", async () => {
  // Message keys options.js can show: t("…") calls and the keys in its maps.
  const sourceKeys = new Set(
    [...optionsSource.matchAll(/["'`]([a-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*)["'`]/g)].map((match) => match[1])
  );
  for (const level of ["low", "medium", "high", "unknown"]) sourceKeys.add(`verdictLevel_${level}`);
  for (const id of ["authentication", "payment", "analytics", "advertising", "support", "error_monitoring", "cdn_security", "hosting", "security", "unknown"]) sourceKeys.add(`vendorCategory_${id}`);
  for (const id of ["processor", "tracking", "infrastructure", "unknown"]) sourceKeys.add(`vendorRole_${id}`);
  await setLocalePreference("ko");
  const keys = [...sourceKeys].filter((key) => realT(key) !== key);
  assert.ok(keys.length >= 40, `settings message keys should be found (${keys.length})`);

  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const text of pageWords(realT)) assertPlain(text, locale, "options.html");
    for (const key of keys) {
      const message = realT(key, ["1", "2", "3", "4"]);
      assert.notEqual(message, key, `${locale}:${key} is missing`);
      assertPlain(message, locale, key);
    }
  }
  await setLocalePreference("auto");
});

test("saved companies and watched policies are listed in plain words in both languages", async () => {
  try {
    for (const locale of ["ko", "en"]) {
      const page = await openOptions({ storage: { ...savedPolicyStorage(), uiLocaleOverride: locale } });
      const rules = visibleText(page.element("ruleList").innerHTML);
      const watched = visibleText(page.element("snapshotList").innerHTML);
      assert.match(rules, /NICE/);
      assert.match(watched, /shop\.example/);
      for (const raw of ["error_monitoring", "infrastructure", "overseas_transfer", "processors", "redirect", "medium", "2026-12-05T"]) {
        assert.ok(!rules.includes(raw) && !watched.includes(raw), `${locale}: raw ${raw} is shown`);
      }
      assert.ok(rules.includes(realT("vendorCategory_error_monitoring")));
      assert.ok(rules.includes(realT("vendorRole_infrastructure")));
      assert.ok(watched.includes(realT("verdictLevel_medium")));
      assert.ok(watched.includes(realT("policyCheckErrorRedirect")));
      assertPlain(rules, locale, "rule list");
      assertPlain(watched.replace(SAVED_POLICY_URL, ""), locale, "watched list");
      closeOptions();
    }
    const empty = await openOptions({ uiLanguage: "en" });
    assert.equal(visibleText(empty.element("ruleList").innerHTML), realT("noSavedRules"));
    assert.equal(visibleText(empty.element("snapshotList").innerHTML), realT("noSavedSnapshots"));
  } finally {
    closeOptions();
    await setLocalePreference("auto");
  }
});

// R38d (final review): a document saved under the 0.1.0 rules (no rules
// version) carries a level those rules gave, which today's rules would not
// (nearly everything was "high"). Until its next check re-reads it, its level
// is not shown as a verdict.
test("a document saved under older rules shows no level until it is checked again", async () => {
  try {
    for (const [locale, unknownWord] of [["ko", "판단 보류"], ["en", "Not enough information"]]) {
      const storage = savedPolicyStorage();
      const legacy = storage.policySnapshots[SAVED_POLICY_URL];
      delete legacy.rulesVersion;
      delete legacy.kind;
      legacy.riskSummary = { level: "high", score: 85, riskIds: ["broad_data_sharing", "children"] };
      const current = { ...structuredClone(legacy), key: `${SAVED_POLICY_URL}-2`, url: `${SAVED_POLICY_URL}-2`, rulesVersion: 2, kind: "privacy", riskSummary: { level: "high", score: 85, riskIds: ["sells_data"] } };
      storage.policySnapshots[current.key] = current;
      const page = await openOptions({ storage: { ...storage, uiLocaleOverride: locale } });
      const items = page.element("snapshotList").innerHTML.split("<article").slice(1);
      const legacyItem = visibleText(items.find((item) => item.includes(`${SAVED_POLICY_URL}"`)) || "");
      const currentItem = visibleText(items.find((item) => item.includes(`${SAVED_POLICY_URL}-2"`)) || "");
      assert.ok(legacyItem.includes(unknownWord), `${locale}: ${legacyItem}`);
      assert.ok(!legacyItem.includes(realT("verdictLevel_high")), `${locale}: ${legacyItem}`);
      assert.ok(currentItem.includes(realT("verdictLevel_high")), `${locale}: ${currentItem}`);
      closeOptions();
    }
  } finally {
    closeOptions();
    await setLocalePreference("auto");
  }
});

// --- Privacy disclosures ----------------------------------------------------

test("watching is explained plainly: on by default, no values, stays in this browser, can be turned off or narrowed", async () => {
  const expectations = {
    ko: [/기본으로 켜져/, /어떤 회사와 연결하는지/, /쿠키 이름/, /입력한 내용이나 쿠키 안에 든 값은 보지 않아요/, /입력하는 칸은 읽지 않아요/, /이 브라우저 안에만/, /다른 곳으로 보내지 않아요/],
    en: [/on by default/, /which companies/, /cookie names/, /never sees what you type or what's inside cookies/, /never reads what you type in forms/i, /stays in this browser/, /isn't sent anywhere/]
  };
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    const disclosure = ["settingsWatchDescription", "settingsWatchPageText"].map((key) => realT(key)).join(" ");
    for (const pattern of expectations[locale]) assert.match(disclosure, pattern, `${locale}: ${disclosure}`);
    // Turning it off and leaving sites out are both on the page, and stop the page-text check too.
    assert.match(realT("settingsWatchToggle"), locale === "ko" ? /살펴보기/ : /Watch/);
    assert.match(realT("settingsExcludedLabel"), locale === "ko" ? /살펴보지 않을 사이트/ : /Sites to leave out/);
    assert.match(realT("settingsExcludedHint"), locale === "ko" ? /바로 지워요/ : /deleted right away/);
    assert.match(realT("settingsWatchOffNote"), locale === "ko" ? /끄면.*페이지 글도 읽지 않고.*기록도 지워요/ : /off.*page text isn't read either.*deleted/);
  }
  await setLocalePreference("auto");
});

test("keeps the global switch and exact-site exclusion controls and their validation", () => {
  assert.match(optionsHtml, /id="observationEnabled"/);
  assert.match(optionsHtml, /id="excludedOrigins"/);
  assert.match(optionsHtml, /id="saveObservationSettingsButton"/);
  assert.match(optionsSource, /loadObservationSettings/);
  assert.match(optionsSource, /saveObservationSettings/);
  assert.match(optionsSource, /validateObservationSettingsInput/);
  assert.match(optionsSource, /excludedOrigins\.value\.split/);
  assert.doesNotMatch(optionsSource, /excludedOrigins\.value\.slice/);
  assert.match(optionsSource, /statusObservationOriginsTooMany/);
  assert.match(optionsSource, /statusObservationOriginInvalid/);
  assert.match(optionsHtml, /id="excludedOrigins"[^>]*maxlength="50000"/);
});

test("uses URL-specific snapshot keys in the watched list", () => {
  assert.match(optionsHtml, /data-i18n="settingsWatchedTitle">변경 알림을 받는 문서<\/h2>/);
  assert.match(optionsSource, /snapshot\.key \|\| snapshot\.origin/);
  assert.match(optionsSource, /deletePolicySnapshot\(button\.dataset\.key\)/);
  assert.match(optionsSource, /class="snapshot-url"/);
  assert.match(optionsSource, /escapeHtml\(snapshot\.url \|\| ""\)/);
});

test("shows privacy-minimized automatic policy check health for each saved URL", () => {
  assert.match(optionsSource, /loadPolicyCheckHealth/);
  assert.match(optionsSource, /policyCheckHealth\[snapshot\.key\]/);
  assert.match(optionsSource, /health\.consecutiveFailures > 0/);
  assert.match(optionsSource, /POLICY_HEALTH_ERROR_MESSAGE_KEYS/);
  assert.match(optionsSource, /class="snapshot-health/);
  assert.doesNotMatch(optionsSource, /health\.error\b/);
});

test("settings dates, levels and rule kinds follow the chosen language instead of raw values", () => {
  // Dates use the language chosen in unveily (i18n formatDateTime), never
  // Chrome's default locale or the stored ISO text.
  assert.match(optionsSource, /formatDateTime/);
  assert.doesNotMatch(optionsSource, /Intl\.DateTimeFormat\(undefined/);
  assert.doesNotMatch(optionsSource, /escapeHtml\(snapshot\.capturedAt/);
  assert.match(optionsSource, /formatDateTime\(snapshot\.capturedAt\)/);
  // Levels go through the level words (낮음/주의/높음/판단 보류).
  assert.doesNotMatch(optionsSource, /snapshot\.riskSummary\?\.level \|\|/);
  assert.match(optionsSource, /verdictLevel_/);
  // Saved rules show their kind and role in words, not enum values.
  assert.doesNotMatch(optionsSource, /escapeHtml\(rule\.category\)/);
  assert.doesNotMatch(optionsSource, /escapeHtml\(rule\.risk\)/);
  assert.match(optionsSource, /vendorCategoryLabelKey\(rule\.category\)/);
  assert.match(optionsSource, /vendorRoleLabelKey\(rule\.risk\)/);
});

test("the language list is named by its section title, with the hint as its description (R33)", () => {
  const select = tagWithId(optionsHtml, "uiLanguageSelect");
  assert.match(select, /aria-labelledby="languageTitle"/);
  assert.match(select, /aria-describedby="languageHint"/);
  assert.match(tagWithId(optionsHtml, "languageTitle"), /^<h2\b[^>]*data-i18n="settingsLanguageTitle"/);
  assert.match(tagWithId(optionsHtml, "languageHint"), /data-i18n="settingsLanguageHint"/);
  assert.doesNotMatch(optionsHtml, /<label\b[^>]*for="uiLanguageSelect"/);
});

test("hints and descriptions on the settings cards end with a full stop in both languages (R33)", async () => {
  const cardKeys = [...optionsHtml.matchAll(/<(?:p|span)\b[^>]*class="(?:hint|card-text)"[^>]*data-i18n="([^"]+)"/g)].map((match) => match[1]);
  cardKeys.push("settingsIntro", "noSavedRules", "noSavedSnapshots", "cookieBlockListEmpty");
  assert.ok(cardKeys.length >= 10, `card texts found (${cardKeys.length})`);
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const key of cardKeys) assert.match(realT(key), /\.$/, `${locale}:${key} → ${realT(key)}`);
  }
  await setLocalePreference("auto");
});

test("the language list is wide enough for its longest choice", async () => {
  const css = await readFile(new URL("../src/options.css", import.meta.url), "utf8");
  // "Englis" was cut off when the select shrank inside the header.
  assert.match(css, /#uiLanguageSelect\s*\{[^}]*min-width:\s*(?:1[6-9]\d|[2-9]\d\d)px/);
  assert.doesNotMatch(optionsHtml, /href="\.\/popup\.css"/, "the settings page does not inherit the popup's fixed size");
});

// The worker can't read media queries: settings records the system's
// reduce-motion setting for the toolbar icon once storage is trusted.
test("settings records the reduce-motion setting for the toolbar icon", async () => {
  try {
    const listeners = new Set();
    const query = {
      matches: false,
      addEventListener: (type, listener) => listeners.add(listener),
      removeEventListener: (type, listener) => listeners.delete(listener)
    };
    const page = await openOptions({ matchMedia: () => query });
    assert.equal(page.storageData.prefersReducedMotion, false);
    query.matches = true;
    for (const listener of listeners) listener({ matches: true });
    assert.equal(page.storageData.prefersReducedMotion, true);
  } finally {
    closeOptions();
  }
});
