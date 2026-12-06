// The welcome page opened on first install: what it says, in which order,
// in plain words in both languages, and welcome.js against a fake page.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

import { setLocalePreference, t as realT } from "../src/i18n.js";

const welcomeHtml = await readFile(new URL("../src/welcome.html", import.meta.url), "utf8");
const welcomeCss = await readFile(new URL("../src/welcome.css", import.meta.url), "utf8");
const WELCOME_URL = new URL("../src/welcome.js", import.meta.url);
const welcomeSource = await readFile(WELCOME_URL, "utf8");

function escapeText(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderPage(html, t) {
  let body = html.slice(html.indexOf("<body"), html.indexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
  body = body.replace(
    /(<([a-z0-9]+)\b[^>]*\bdata-i18n="([^"]+)"[^>]*>)([\s\S]*?)(<\/\2>)/g,
    (match, open, tag, key, inner, close) => {
      assert.doesNotMatch(inner, /</, `${key}: a data-i18n element must hold text only`);
      return `${open}${escapeText(t(key))}${close}`;
    }
  );
  // applyI18n replaces a translated placeholder or label; the HTML's own
  // (Korean) text is what shows before it runs.
  return body.replace(/<[a-z]+\b[^>]*data-i18n-(?:placeholder|aria-label)="[^"]+"[^>]*>/g, (tag) =>
    tag
      .replace(/\s(placeholder|aria-label)="[^"]*"(?=[\s\S]*data-i18n-\1=)/g, "")
      .replace(/data-i18n-(placeholder|aria-label)="([^"]+)"/g, (match, kind, key) => `${kind}-text="${escapeText(t(key))}"`)
  );
}

function visibleText(html) {
  return html
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function attributeTexts(html) {
  return [...html.matchAll(/\b(?:placeholder|aria-label|placeholder-text|aria-label-text|title|alt)="([^"]*)"/g)].map((match) => match[1]);
}

const BANNED_KO = /관찰|정합도|origin|DOM|메타데이터|스냅샷|컴패니언|오버레이|상시|감시|스크립트|리포트|URL|fragment|벤더|룰|서비스 워커|세션|발췌|HTTP/i;
const FORMAL_KO = /습니다|입니다|합니다|됩니다|십시오/;
const BANNED_EN = /observ|\borigin\b|\bDOM\b|metadata|snapshot|companion|overlay|monitoring|\bscript\b|fragment|\bvendors?\b|service worker|session|excerpt|\banalys(?:e|ed|es|ing)\b|HTTP|\b[a-z]+_[a-z_]+\b/i;

function assertPlain(text, locale, where) {
  if (locale === "ko") {
    assert.doesNotMatch(text, BANNED_KO, `ko jargon (${where}): ${text}`);
    assert.doesNotMatch(text, FORMAL_KO, `ko formal tone (${where}): ${text}`);
  } else {
    assert.doesNotMatch(text, BANNED_EN, `en jargon (${where}): ${text}`);
    assert.doesNotMatch(text.replace(/한국어/g, ""), /[가-힣]/, `en shows Korean (${where}): ${text}`);
  }
}

function tagWithIdIn(html, id) {
  return new RegExp(`<[a-z][a-z0-9]*\\b[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] || "";
}

function idPosition(id) {
  const position = welcomeHtml.indexOf(`id="${id}"`);
  assert.ok(position > 0, `${id} is on the page`);
  return position;
}

test("the welcome page says what unveily does, then how to use it, the badge, the promise and a way to settings", () => {
  const order = ["welcomePurpose", "steps", "badgeLegend", "privacyPromise", "openSettingsButton"].map(idPosition);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // The language choice is at the top, where someone who can't read the
  // page's language looks first.
  assert.ok(idPosition("uiLanguageSelect") < idPosition("welcomePurpose"));
  for (const value of ["auto", "ko", "en"]) assert.match(welcomeHtml, new RegExp(`<option value="${value}" data-i18n="`));
  assert.match(welcomeHtml, /<title data-i18n="welcomeTitle">/);
  assert.match(welcomeHtml, /<html lang="ko">/);
  assert.match(welcomeHtml, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(welcomeHtml, /<script type="module" src="\.\/welcome\.js"><\/script>/);
  assert.match(welcomeHtml, /<link rel="stylesheet" href="\.\/welcome\.css">/);
});

test("four steps: pin the icon from the puzzle-piece menu, click it on any site, read the verdict, then the cookie choice", async () => {
  const steps = /<ol id="steps"[^>]*>([\s\S]*?)<\/ol>/.exec(welcomeHtml)?.[1] || "";
  const items = steps.split(/<li class="step"/).slice(1);
  assert.equal(items.length, 4, "four steps");
  // Each step has a small picture.
  for (const item of items) assert.match(item, /<svg\b[^>]*aria-hidden="true"|<img\b[^>]*alt=""/);
  assert.match(items[0], /data-i18n="welcomeStep1Title"/);
  assert.match(items[0], /class="[^"]*puzzle[^"]*"/, "the puzzle-piece menu is drawn");
  assert.match(items[0], /class="[^"]*pin[^"]*"/, "the pin is drawn");
  assert.match(items[1], /data-i18n="welcomeStep2Title"/);
  assert.match(items[2], /data-i18n="welcomeStep3Title"/);
  assert.match(items[3], /data-i18n="welcomeStep4Title"/);
  assert.match(tagWithIdIn(items[3], "consentAutoReject"), /type="checkbox"/);
  assert.doesNotMatch(tagWithIdIn(items[3], "consentAutoReject"), /\bchecked\b/, "off by default");
  assert.match(tagWithIdIn(items[3], "cookieBlockAuto"), /type="checkbox"/);
  assert.doesNotMatch(tagWithIdIn(items[3], "cookieBlockAuto"), /\bchecked\b/, "off by default");
  // The four verdict words in their colours.
  for (const level of ["low", "medium", "high", "unknown"]) {
    assert.match(items[2], new RegExp(`class="level-pill level-${level}"[^>]*data-i18n="verdictLevel_${level}"`), level);
  }

  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    const pin = realT("welcomeStep1Detail");
    assert.match(pin, locale === "ko" ? /퍼즐 조각/ : /puzzle-piece/);
    assert.match(pin, locale === "ko" ? /핀/ : /pin/);
    assert.match(realT("welcomeStep2Title"), locale === "ko" ? /아무 사이트/ : /any site/);
    // R33: "answers", not "words"; "No concerns found".
    assert.match(realT("welcomeStep3Detail"), locale === "ko" ? /네 가지 중 하나/ : /one of four answers/);
    assert.equal(realT("welcomeLevelMeaning_low"), locale === "ko" ? "걱정할 점을 찾지 못했어요" : "No concerns found");
    const words = ["low", "medium", "high", "unknown"].map((level) => realT(`verdictLevel_${level}`));
    assert.deepEqual(words, locale === "ko" ? ["낮음", "주의", "높음", "판단 보류"] : ["Low", "Caution", "High", "Not enough information"]);
  }
  await setLocalePreference("auto");
});

test("the toolbar legend shows the mascot with its corner marks, then the logo with OK, !, !! and ? for when the page badge is on", async () => {
  const legend = /<ul id="badgeLegend"[^>]*>([\s\S]*?)<\/ul>/.exec(welcomeHtml)?.[1] || "";
  const rows = legend.split("<li").slice(1);
  assert.equal(rows.length, 5);
  // The four answers, then the mascot without a mark while a page is read.
  assert.match(rows[4], /<img class="toolbar-mascot" src="\.\/brand\/legend\/analyzing\.png" alt="" width="32" height="32">/);
  assert.match(rows[4], /data-i18n="welcomeMark_analyzing"[\s\S]*data-i18n="welcomeLevel_analyzing"/);
  ["low", "medium", "high", "unknown"].forEach((level, index) => {
    // The toolbar's picture for the level (its face and mark), from the
    // 64 px legend set so it stays sharp at 32 CSS px on 2x screens.
    assert.match(rows[index], new RegExp(`<img class="toolbar-mascot" src="\\./brand/legend/${level}\\.png" alt="" width="32" height="32">`), level);
    assert.match(rows[index], new RegExp(`data-i18n="welcomeMark_${level}"`), level);
    assert.match(rows[index], new RegExp(`data-i18n="verdictLevel_${level}"`), level);
  });

  const logoLegend = /<ul id="logoLegend"[^>]*>([\s\S]*?)<\/ul>/.exec(welcomeHtml)?.[1] || "";
  assert.ok(welcomeHtml.indexOf('id="logoLegend"') > welcomeHtml.indexOf('id="badgeLegend"'));
  assert.ok(welcomeHtml.indexOf('data-i18n="welcomeBadgeLogoNote"') > welcomeHtml.indexOf('id="badgeLegend"'));
  const badges = [...logoLegend.matchAll(/<span class="toolbar-badge badge-([a-z]+)"[^>]*>([^<]+)<\/span>/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(badges, [["low", "OK"], ["medium", "!"], ["high", "!!"], ["unknown", "?"]]);
  assert.equal([...logoLegend.matchAll(/<img src="\.\/brand\/toolbar\/logo-32\.png" alt="" width="24" height="24">/g)].length, 4);
  for (const level of ["low", "medium", "high", "unknown"]) {
    assert.match(logoLegend, new RegExp(`data-i18n="verdictLevel_${level}"`), `the ${level} badge is named in words`);
  }
  for (const [level, color] of [["low", "#039855"], ["medium", "#dc6803"], ["high", "#d92d20"], ["unknown", "#667085"]]) {
    assert.match(welcomeCss, new RegExp(`\\.badge-${level}\\s*\\{[^}]*background:\\s*${color}`, "i"), level);
  }

  const expected = {
    ko: { low: "웃는 얼굴 + 초록 ✓", medium: "놀란 얼굴 + 노란 !", high: "당황한 얼굴 + 빨간 !", unknown: "회색 ?" },
    en: { low: "Smile + green ✓", medium: "Surprised + yellow !", high: "Flustered + red !", unknown: "Grey ?" }
  };
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const level of ["low", "medium", "high", "unknown"]) assert.equal(realT(`welcomeMark_${level}`), expected[locale][level]);
    assert.equal(realT("welcomeMark_analyzing"), locale === "ko" ? "표시 없음" : "No mark");
    assert.equal(realT("welcomeLevel_analyzing"), locale === "ko" ? "살펴보는 중" : "Checking the page");
    assert.match(realT("welcomeBadgeIntro"), locale === "ko" ? /캐릭터가 표정과/ : /character.*face/);
    const note = realT("welcomeBadgeLogoNote");
    assert.match(note, locale === "ko" ? /페이지 배지/ : /page badge/);
    assert.match(note, locale === "ko" ? /로고/ : /logo/);
    assert.match(note, /OK, !, !!/);
    assert.match(note, locale === "ko" ? /설정/ : /[Ss]ettings/);
  }
  await setLocalePreference("auto");
});

test("the welcome and settings headers show the unveily logo with its name", async () => {
  const optionsHtml = await readFile(new URL("../src/options.html", import.meta.url), "utf8");
  for (const [name, html] of [["welcome", welcomeHtml], ["settings", optionsHtml]]) {
    const header = /<header class="page-header">([\s\S]*?)<\/header>/.exec(html)?.[1] || "";
    assert.match(header, /<img class="brand-logo" src="\.\/brand\/logo-wordmark\.svg" alt="unveily" width="\d+" height="(?:2[2-8])">/, name);
    assert.doesNotMatch(header, /brand-icon|<span>unveily<\/span>/, name);
  }
});

test("the privacy promise says what is looked at, what is fetched and how to stop it, plainly", async () => {
  const promise = /<ul id="privacyPromise"[^>]*>([\s\S]*?)<\/ul>/.exec(welcomeHtml)?.[1] || "";
  const keys = [...promise.matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(keys, ["welcomePrivacyLocal", "welcomePrivacyWhat", "welcomePrivacyFetch", "welcomePrivacyControl"]);
  const expected = {
    ko: [
      [/이 브라우저 안에서/, /보내지 않아요/],
      [/어떤 회사와 연결하는지/, /쿠키 이름/, /입력한 내용이나 쿠키 안에 든 값은 보지 않고/, /페이지 글은 개인정보처리방침이나 이용약관인지 알아보는 데만 읽어요/],
      [/팝업을 열면/, /처리방침과 이용약관 페이지/, /한 번씩/, /쿠키 없이/],
      [/설정에서/, /끄거나/, /사이트를 뺄 수 있어요/]
    ],
    en: [
      [/in this browser/, /isn't sent/],
      [/which companies/, /cookie names/, /never what you type or what's inside cookies/, /reads page text only to spot a privacy policy or terms\./],
      [/open the popup/, /privacy policy and terms pages/, /once/, /without cookies/],
      [/[Ss]ettings/, /turn (?:this|watching) off/, /leave sites out/]
    ]
  };
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    keys.forEach((key, index) => {
      for (const pattern of expected[locale][index]) assert.match(realT(key), pattern, `${locale}:${key} → ${realT(key)}`);
    });
  }
  await setLocalePreference("auto");
});

test("every word on the welcome page reads plainly in both languages", async () => {
  const keys = [...welcomeHtml.matchAll(/data-i18n(?:-aria-label|-placeholder)?="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(keys.length >= 25, `welcome keys should be found (${keys.length})`);
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const key of keys) assert.notEqual(realT(key), key, `${locale}:${key} is missing`);
    const rendered = renderPage(welcomeHtml, realT);
    for (const text of [realT("welcomeTitle"), visibleText(rendered), ...attributeTexts(rendered)]) assertPlain(text, locale, "welcome.html");
    for (const key of [...welcomeSource.matchAll(/\bt\("([^"]+)"/g)].map((match) => match[1])) assertPlain(realT(key), locale, key);
  }
  await setLocalePreference("auto");
});

test("the welcome page fits phones and wide screens and follows the popup's look", () => {
  // One column on a phone, the three steps side by side when there is room.
  assert.match(welcomeCss, /@media \(min-width: (?:[6-9]\d\d)px\)[\s\S]*?\.steps\s*\{[^}]*grid-template-columns:\s*repeat\(3,/);
  assert.doesNotMatch(welcomeCss, /(?<![-\w])width:\s*(?:[4-9]\d\d|\d{4,})px/, "no fixed width wider than a phone");
  assert.match(welcomeCss, /max-width:\s*\d+px/);
  // The popup's colours and type.
  for (const token of ["--low-text: #276843", "--medium-text: #8a5100", "--high-text: #ad2f26", "--accent: #155eef"]) {
    assert.ok(welcomeCss.includes(token), token);
  }
  assert.match(welcomeCss, /font-family: Inter, ui-sans-serif, system-ui/);
});

// --- welcome.js in a fake page ----------------------------------------------

const BODY_MARKER = "const languageSelect";
assert.ok(welcomeSource.includes(BODY_MARKER), "welcome.js state should start with the language select");
// The import lines (bound below instead) are blanked to spaces, so the body
// keeps the file's own offsets and runs under the file's own address: what
// these tests execute is measured as src/welcome.js in the coverage report.
const welcomeBodyStart = welcomeSource.indexOf(BODY_MARKER);
const welcomeBody = welcomeSource.slice(0, welcomeBodyStart).replace(/[^\n]/g, " ") + welcomeSource.slice(welcomeBodyStart);
const welcomeImports = {};
for (const [, names, file] of welcomeSource.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/([^"]+)";/g)) {
  const module = await import(`../src/${file}`);
  for (const name of names.split(",").map((part) => part.trim()).filter(Boolean)) {
    assert.ok(name in module, `${file} should export ${name}`);
    welcomeImports[name] = module[name];
  }
}

class FakeElement {
  constructor(id = "") {
    this.id = id;
    this.disabled = false;
    this.checked = false;
    this.hidden = false;
    this.value = "";
    this.textContent = "";
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = { values: new Set(), toggle(name, force) { if (force) this.values.add(name); else this.values.delete(name); } };
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  async dispatch(type) {
    for (const listener of this.listeners.get(type) || []) await listener({ target: this, preventDefault() {} });
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
}

async function openWelcome({ uiLanguage = "ko", trusted = true, openOptionsPage, matchMedia, saved = {}, permission = false, grant = true } = {}) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  const title = new FakeElement("title");
  title.dataset.i18n = "welcomeTitle";
  const translated = new FakeElement("purpose");
  translated.dataset.i18n = "welcomePurpose";
  const storageData = { ...saved };
  const state = { operations: [], openedOptions: 0, permissionRequests: [] };
  const fakeDocument = {
    documentElement: new FakeElement("html"),
    title: "",
    querySelector(selector) {
      if (selector === "title") return title;
      if (selector.startsWith("#")) return element(selector.slice(1));
      return null;
    },
    querySelectorAll(selector) {
      return selector === "[data-i18n]" ? [translated] : [];
    }
  };
  const fakeChrome = {
    i18n: { getUILanguage: () => uiLanguage, getMessage: () => "" },
    storage: {
      local: {
        async setAccessLevel() {
          state.operations.push("setAccessLevel");
          if (!trusted) throw new Error("denied");
        },
        async get(keys) {
          state.operations.push("get");
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((key) => key in storageData).map((key) => [key, storageData[key]]));
        },
        async set(values) {
          state.operations.push("set");
          Object.assign(storageData, values);
        }
      }
    },
    permissions: {
      async contains() {
        return permission;
      },
      request(request) {
        state.permissionRequests.push(request);
        return Promise.resolve(grant);
      }
    },
    runtime: {
      async openOptionsPage() {
        state.openedOptions += 1;
        if (openOptionsPage) await openOptionsPage();
      }
    }
  };
  globalThis.document = fakeDocument;
  globalThis.chrome = fakeChrome;
  await setLocalePreference("auto");
  // Only what welcome.js itself does with storage counts.
  state.operations.length = 0;
  vm.runInNewContext(welcomeBody, { ...welcomeImports, chrome: fakeChrome, document: fakeDocument, console, ...(matchMedia ? { matchMedia } : {}) }, { filename: WELCOME_URL.href });
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
  return { element, fakeDocument, state, storageData, translated };
}

test("the welcome page opens settings and switches its language", async () => {
  try {
    const page = await openWelcome({ uiLanguage: "ko" });
    assert.equal(page.fakeDocument.documentElement.getAttribute("lang"), "ko");
    assert.equal(page.translated.textContent, realT("welcomePurpose"));
    assert.equal(page.element("uiLanguageSelect").value, "auto");
    assert.equal(page.element("uiLanguageSelect").disabled, false);

    await page.element("openSettingsButton").dispatch("click");
    assert.equal(page.state.openedOptions, 1);

    page.element("uiLanguageSelect").value = "en";
    await page.element("uiLanguageSelect").dispatch("change");
    assert.equal(page.storageData.uiLocaleOverride, "en");
    assert.equal(page.fakeDocument.documentElement.getAttribute("lang"), "en");
    assert.doesNotMatch(page.translated.textContent, /[가-힣]/);
    assert.equal(page.fakeDocument.title, realT("welcomeTitle"));
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});

test("the welcome page's cookie step reads and writes consentAutoReject, off until read", async () => {
  try {
    const page = await openWelcome();
    const toggle = page.element("consentAutoReject");
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, false);
    toggle.checked = true;
    await toggle.dispatch("change");
    assert.equal(page.storageData.consentAutoReject, true);
    toggle.checked = false;
    await toggle.dispatch("change");
    assert.equal(page.storageData.consentAutoReject, false);
    assert.equal(realT("welcomeStep4Title"), "쿠키 선택");
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
  try {
    const page = await openWelcome({ saved: { consentAutoReject: true } });
    assert.equal(page.element("consentAutoReject").checked, true);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});

test("the welcome page's automatic block switch asks Chrome for the permission first and goes back off when refused", async () => {
  try {
    const page = await openWelcome({ grant: true });
    const toggle = page.element("cookieBlockAuto");
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, false);
    toggle.checked = true;
    await toggle.dispatch("change");
    assert.equal(JSON.stringify(page.state.permissionRequests), JSON.stringify([{ permissions: ["contentSettings"] }]));
    assert.equal(page.storageData.cookieBlockAuto, true);
    toggle.checked = false;
    await toggle.dispatch("change");
    assert.equal(page.state.permissionRequests.length, 1, "turning it off asks nothing");
    assert.equal(page.storageData.cookieBlockAuto, false);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
  try {
    const page = await openWelcome({ grant: false });
    const toggle = page.element("cookieBlockAuto");
    toggle.checked = true;
    await toggle.dispatch("change");
    assert.equal(toggle.checked, false);
    assert.equal(page.storageData.cookieBlockAuto, undefined);
    assert.equal(page.element("status").textContent, realT("cookieBlockNeedsPermission"));
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
  try {
    assert.equal((await openWelcome({ saved: { cookieBlockAuto: true }, permission: true })).element("cookieBlockAuto").checked, true);
    assert.equal((await openWelcome({ saved: { cookieBlockAuto: true }, permission: false })).element("cookieBlockAuto").checked, false);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});

test("without trusted storage the welcome page's cookie switch stays off and unusable", async () => {
  try {
    const page = await openWelcome({ trusted: false });
    assert.equal(page.element("consentAutoReject").checked, false);
    assert.equal(page.element("consentAutoReject").disabled, true);
    assert.equal(page.element("consentAutoReject").listeners.size, 0);
    assert.equal(page.element("cookieBlockAuto").checked, false);
    assert.equal(page.element("cookieBlockAuto").disabled, true);
    assert.equal(page.element("cookieBlockAuto").listeners.size, 0);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});

test("the welcome page says so when settings can't open", async () => {
  try {
    const page = await openWelcome({ openOptionsPage: async () => { throw new Error("no options page"); } });
    await page.element("openSettingsButton").dispatch("click");
    assert.equal(page.element("status").textContent, realT("statusSettingsOpenFailed"));
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});

test("without trusted storage the welcome page reads nothing and keeps the language list off", async () => {
  try {
    const page = await openWelcome({ trusted: false, uiLanguage: "en-US" });
    assert.deepEqual(page.state.operations, ["setAccessLevel"]);
    assert.equal(page.element("uiLanguageSelect").disabled, true);
    assert.equal(page.element("uiLanguageSelect").listeners.size, 0);
    assert.equal(page.fakeDocument.documentElement.getAttribute("lang"), "en");
    // Opening settings needs no stored data.
    await page.element("openSettingsButton").dispatch("click");
    assert.equal(page.state.openedOptions, 1);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});

// The worker can't read media queries: the page records the system's
// reduce-motion setting for the toolbar icon, after the storage check.
function reducedMotionQuery(matches) {
  const listeners = new Set();
  return {
    media: "(prefers-reduced-motion: reduce)",
    matches,
    addEventListener: (type, listener) => listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
    flip(next) {
      this.matches = next;
      for (const listener of listeners) listener({ matches: next });
    }
  };
}

test("the welcome page records the reduce-motion setting for the toolbar icon, only with trusted storage", async () => {
  try {
    const query = reducedMotionQuery(true);
    const asked = [];
    const page = await openWelcome({ matchMedia: (media) => (asked.push(media), query) });
    assert.deepEqual(asked, ["(prefers-reduced-motion: reduce)"]);
    assert.equal(page.storageData.prefersReducedMotion, true);
    query.flip(false);
    assert.equal(page.storageData.prefersReducedMotion, false);

    const untrusted = await openWelcome({ trusted: false, matchMedia: () => reducedMotionQuery(true) });
    assert.deepEqual(untrusted.state.operations, ["setAccessLevel"]);
    assert.equal(Object.hasOwn(untrusted.storageData, "prefersReducedMotion"), false);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    await setLocalePreference("auto");
  }
});
