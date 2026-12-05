import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const koMessages = JSON.parse(await readFile(new URL("../_locales/ko/messages.json", import.meta.url), "utf8"));
const enMessages = JSON.parse(await readFile(new URL("../_locales/en/messages.json", import.meta.url), "utf8"));

test("provides Chrome i18n manifest messages for Korean and English", () => {
  for (const key of [
    "appName",
    "appDescription",
    "actionTitle",
    "enableCompanionOverlay",
    "disableCompanionOverlay",
    "companionOverlayDisclosure",
    "statusCompanionOverlayEnabled",
    "statusCompanionOverlayDisabled",
    "statusCompanionOverlayUpdateFailed",
    "observationControlsTitle",
    "observationControlsDescription",
    "statusObservationSettingsOpenFailed",
    "companionTitle",
    "companionUnknown",
    "companionUnavailable",
    "companionSourceAutomatic"
  ]) {
    assert.equal(typeof koMessages[key]?.message, "string");
    assert.equal(typeof enMessages[key]?.message, "string");
    assert.notEqual(koMessages[key].message.length, 0);
    assert.notEqual(enMessages[key].message.length, 0);
  }
});

test("manifest descriptions disclose default all-site value-free local observation", () => {
  const koreanDescription = koMessages.appDescription.message;
  const englishDescription = enMessages.appDescription.message;

  assert.match(koreanDescription, /기본적으로/);
  assert.match(koreanDescription, /모든 HTTP\(S\) 사이트/);
  assert.match(koreanDescription, /값 없는 요청·쿠키 메타데이터/);
  assert.match(koreanDescription, /로컬/);
  assert.match(englishDescription, /By default/);
  assert.match(englishDescription, /all HTTP\(S\) sites/);
  assert.match(englishDescription, /value-free request and cookie metadata/);
  assert.match(englishDescription, /locally/);
  assert.ok(koreanDescription.length <= 132);
  assert.ok(englishDescription.length <= 132);
});

test("localizes the page-badge switch and its trust boundary in plain words", () => {
  assert.match(koMessages.enableCompanionOverlay.message, /배지 켜기/);
  assert.match(koMessages.disableCompanionOverlay.message, /배지 끄기/);
  // Shown on every web page, drawn into the page itself, visible to the site,
  // and "?" is not a safety verdict.
  assert.match(koMessages.companionOverlayDisclosure.message, /웹페이지/);
  assert.match(koMessages.companionOverlayDisclosure.message, /웹페이지 위에 그려져/);
  assert.match(koMessages.companionOverlayDisclosure.message, /알아채거나 가릴 수/);
  assert.match(koMessages.companionOverlayDisclosure.message, /안전하다는 뜻이 아니에요/);

  assert.match(enMessages.enableCompanionOverlay.message, /Turn on/);
  assert.match(enMessages.disableCompanionOverlay.message, /Turn off/);
  assert.match(enMessages.companionOverlayDisclosure.message, /web pages/);
  assert.match(enMessages.companionOverlayDisclosure.message, /drawn on top of the page/);
  assert.match(enMessages.companionOverlayDisclosure.message, /notice or cover/);
  assert.match(enMessages.companionOverlayDisclosure.message, /doesn't mean the page is safe/);
});

test("localizes the popup entry point for global pause and exact-origin exclusions", () => {
  assert.match(koMessages.appDescription.message, /기본적으로/);
  assert.match(koMessages.appDescription.message, /모든 HTTP\(S\) 사이트/);
  assert.equal(koMessages.observationControlsTitle.message, "사이트 활동 살펴보기");
  assert.match(koMessages.observationControlsDescription.message, /끄거나/);
  assert.match(koMessages.observationControlsDescription.message, /사이트를 빼면/);

  assert.match(enMessages.appDescription.message, /By default/);
  assert.match(enMessages.appDescription.message, /all HTTP\(S\) sites/);
  assert.equal(enMessages.observationControlsTitle.message, "Watch site activity");
  assert.match(enMessages.observationControlsDescription.message, /Turning this off/);
  assert.match(enMessages.observationControlsDescription.message, /leaving a site out/);
  assert.match(koMessages.statusObservationSettingsOpenFailed.message, /설정을 열지 못했어요/);
  assert.match(enMessages.statusObservationSettingsOpenFailed.message, /Couldn't open settings/);
});

test("falls back to local UI messages outside Chrome", async () => {
  globalThis.chrome = { i18n: { getUILanguage: () => "ko" } };
  const { t } = await import("../src/i18n.js");

  assert.equal(t("analyzeCookies"), "쿠키 분석");
  assert.equal(t("enableCompanionOverlay"), "페이지 위험도 배지 켜기");
  assert.match(t("appDescription"), /모든 HTTP\(S\) 사이트/);
  assert.equal(
    t("statusPoliciesChecked", [2, 1, 1, 0]),
    "정책 확인 완료: 2개 확인, 1개 변경, 1개 알림, 0개 실패"
  );
  delete globalThis.chrome;
});

test("applies fallback UI text without touching local storage", async () => {
  let accessCalls = 0;
  let getCalls = 0;
  let setCalls = 0;
  globalThis.chrome = {
    i18n: {
      getUILanguage: () => "en-US",
      getMessage: () => ""
    },
    storage: {
      local: {
        async setAccessLevel() {
          accessCalls += 1;
        },
        async get() {
          getCalls += 1;
          return { uiLocaleOverride: "ko" };
        },
        async set() {
          setCalls += 1;
        }
      }
    }
  };

  const title = { dataset: { i18n: "appName" } };
  const translatedElement = { dataset: { i18n: "analyzeCookies" }, textContent: "" };
  const root = {
    documentElement: {
      lang: "",
      setAttribute(name, value) {
        if (name === "lang") this.lang = value;
      }
    },
    title: "",
    querySelector(selector) {
      return selector === "title" ? title : null;
    },
    querySelectorAll(selector) {
      return selector === "[data-i18n]" ? [translatedElement] : [];
    }
  };

  try {
    const moduleUrl = new URL("../src/i18n.js", import.meta.url);
    moduleUrl.searchParams.set("no-storage-test", `${Date.now()}-${Math.random()}`);
    const { applyI18nWithoutStorage } = await import(moduleUrl.href);

    applyI18nWithoutStorage(root);

    assert.equal(accessCalls, 0);
    assert.equal(getCalls, 0);
    assert.equal(setCalls, 0);
    assert.equal(root.documentElement.lang, "en");
    assert.equal(translatedElement.textContent, "Cookie analysis");
  } finally {
    delete globalThis.chrome;
  }
});

test("respects manual locale override", async () => {
  globalThis.chrome = {
    i18n: { getUILanguage: () => "ko" },
    storage: {
      local: {
        async setAccessLevel() {},
        get: async () => ({ uiLocaleOverride: "en" }),
        set: async () => {}
      }
    }
  };

  const { t, setLocalePreference } = await import("../src/i18n.js");

  await setLocalePreference("en");
  assert.equal(t("analyzeCookies"), "Cookie analysis");
  assert.match(t("appDescription"), /all HTTP\(S\) sites/);
  assert.equal(t("statusPageReadFailed"), "Could not read the current page. Refresh and retry, or use paste analysis.");
  assert.match(t("statusPageChangedDuringAnalysis"), /stale result was discarded/);
  assert.equal(t("observationControlsTitle"), "Watch site activity");
  assert.match(t("statusObservationOriginsTooMany"), /up to 100 sites/);
  assert.match(t("statusObservationOriginInvalid"), /one site per line/);
  assert.match(t("statusStorageIsolationUnavailable"), /couldn't keep its saved data safe/);
  // Settings: watching is on by default, value-free, reads page text only to
  // spot a policy (never form fields), stays in this browser.
  assert.match(t("settingsWatchDescription"), /on by default/);
  assert.match(t("settingsWatchDescription"), /which companies .* cookie names/);
  assert.match(t("settingsWatchDescription"), /never sees what you type or what's inside cookies/);
  assert.match(t("settingsWatchPageText"), /only to tell whether a page is a privacy policy or terms/);
  assert.match(t("settingsWatchPageText"), /never reads what you type in forms/);
  assert.match(t("settingsWatchDescription"), /stays in this browser — it isn't sent anywhere/);
  assert.match(t("statusPolicyRequiresUrl"), /Pasted text has no URL/);
  assert.match(t("statusPolicyRequiresHttps"), /safe HTTPS policy URL/);
  assert.match(t("statusPolicyRefetchFailed"), /could not be fetched safely/);
  assert.equal(t("savePolicy"), "Start policy monitoring");
  assert.equal(t("enableCompanionOverlay"), "Turn on the page risk badge");
  assert.equal(t("disableCompanionOverlay"), "Turn off the page risk badge");
  assert.match(t("companionOverlayDisclosure"), /drawn on top of the page/);
  assert.match(t("statusCompanionOverlayEnabled"), /Web pages now show a risk badge/);
  assert.match(t("statusCompanionOverlayUpdateFailed"), /Reload the settings page/);
  assert.match(t("statusObservationSettingsOpenFailed"), /Couldn't open settings/);
  assert.match(t("policyMonitoringDisclosure"), /refetches this policy host now/);
  assert.match(t("policyMonitoringDisclosure"), /at most once every six hours/);
  assert.match(t("policyMonitoringDisclosure"), /within six hours/);
  assert.match(t("policyMonitoringDisclosure"), /IP address/);
  assert.match(t("policyMonitoringDisclosure"), /User-Agent/);
  assert.match(t("policyMonitoringDisclosure"), /request time/);
  assert.match(t("policyMonitoringDisclosure"), /stops monitoring that URL/);
  assert.match(t("statusPolicySaved"), /monitoring started/);
  assert.match(t("statusPolicyDeleted"), /stopped monitoring this URL/);
  assert.match(t("statusWatchStopped"), /Stopped watching this document/);
  assert.match(t("statusStorageIsolationUnavailable"), /paste text/);
  assert.match(t("statusStorageIsolationUnavailable"), /save results/);
  assert.match(t("statusStorageIsolationUnavailable"), /comparisons with a saved state stay empty/);
  assert.equal(t("settingsWatchedTitle"), "Watched documents");
  assert.match(t("noSavedSnapshots"), /No watched documents yet/);
  assert.equal(
    t("policyCheckLastFailed", ["Jul 19", 2, t("policyCheckErrorTimeout")]),
    "Couldn't check it on Jul 19 (2 times in a row): the site took too long to answer"
  );

  await setLocalePreference("ko");
  assert.equal(t("analyzeCookies"), "쿠키 분석");
  assert.match(t("appDescription"), /모든 HTTP\(S\) 사이트/);
  assert.match(t("settingsWatchPageText"), /처리방침이나 약관인지 알아보는 데만/);
  assert.match(t("settingsWatchPageText"), /입력하는 칸은 읽지 않아요/);
  assert.match(t("settingsWatchDescription"), /이 브라우저 안에만 남고 다른 곳으로 보내지 않아요/);
  assert.equal(
    t("statusPoliciesChecked", [2, 1, 1, 0]),
    "정책 확인 완료: 2개 확인, 1개 변경, 1개 알림, 0개 실패"
  );
  assert.equal(t("observationControlsTitle"), "사이트 활동 살펴보기");
  assert.match(t("statusObservationOriginsTooMany"), /100개까지/);
  assert.match(t("statusObservationOriginInvalid"), /한 줄에 사이트 하나씩/);
  assert.match(t("statusStorageIsolationUnavailable"), /안전하게 지키지 못해/);
  assert.match(t("settingsWatchDescription"), /기본으로 켜져/);
  assert.match(t("settingsWatchDescription"), /입력한 내용이나 쿠키 안에 든 값은 보지 않아요/);
  assert.match(t("statusPolicyRequiresHttps"), /안전한 HTTPS 정책 URL/);
  assert.match(t("statusPolicyRefetchFailed"), /안전하게 다시 불러오지 못해/);
  assert.equal(t("savePolicy"), "정책 변경 감시 시작");
  assert.equal(t("enableCompanionOverlay"), "페이지 위험도 배지 켜기");
  assert.equal(t("disableCompanionOverlay"), "페이지 위험도 배지 끄기");
  assert.match(t("companionOverlayDisclosure"), /웹페이지 위에 그려져/);
  assert.match(t("statusCompanionOverlayEnabled"), /웹페이지에 위험도 배지를 보여 줘요/);
  assert.match(t("statusCompanionOverlayUpdateFailed"), /설정 페이지를 새로 고친 뒤/);
  assert.match(t("statusObservationSettingsOpenFailed"), /설정을 열지 못했어요/);
  assert.match(t("policyMonitoringDisclosure"), /지금 정책 호스트에 다시 접속/);
  assert.match(t("policyMonitoringDisclosure"), /최대 6시간에 한 번/);
  assert.match(t("policyMonitoringDisclosure"), /6시간 안에도 다시 접속/);
  assert.match(t("policyMonitoringDisclosure"), /IP 주소/);
  assert.match(t("policyMonitoringDisclosure"), /User-Agent/);
  assert.match(t("policyMonitoringDisclosure"), /요청 시각/);
  assert.match(t("policyMonitoringDisclosure"), /감시가 중지/);
  assert.match(t("statusPolicySaved"), /변경 감시를 시작/);
  assert.match(t("statusPolicyDeleted"), /변경 감시를 중지/);
  assert.match(t("statusWatchStopped"), /알림을 끄고/);
  assert.match(t("statusStorageIsolationUnavailable"), /붙여 넣은 글/);
  assert.match(t("statusStorageIsolationUnavailable"), /결과 저장/);
  assert.match(t("statusStorageIsolationUnavailable"), /저장해 둔 상태와 비교하는 기능은 비어/);
  assert.equal(t("settingsWatchedTitle"), "변경 알림을 받는 문서");
  assert.match(t("noSavedSnapshots"), /아직 알림을 받는 문서가 없어요/);
  assert.equal(
    t("policyCheckLastSucceeded", ["7월 19일"]),
    "마지막으로 확인한 때: 7월 19일"
  );

  delete globalThis.chrome;
});

test("loads legacy locale preference keys and normalizes legacy locale values", async () => {
  globalThis.chrome = {
    i18n: { getUILanguage: () => "en-US" },
    storage: {
      local: {
        async setAccessLevel() {},
        get: async () => ({ language: "en-US", locale: "ko-KR", languagePreference: "en-US" }),
        set: async () => {}
      }
    }
  };

  const moduleUrl = new URL("../src/i18n.js", import.meta.url);
  moduleUrl.searchParams.set("legacy-locale-test", `${Date.now()}-${Math.random()}`);
  const { getLocalePreference, t, setLocalePreference } = await import(moduleUrl.href);

  // When legacy ko-KR is present, it should be normalized and applied as Korean.
  assert.equal(await getLocalePreference(), "ko");
  assert.equal(t("analyzeCookies"), "쿠키 분석");

  // After changing preference, standard normalization should still work.
  await setLocalePreference("en-US");
  assert.equal(t("analyzeCookies"), "Cookie analysis");

  delete globalThis.chrome;
});

test("falls back to auto locale without reading or writing when the storage gate fails", async () => {
  const calls = { access: 0, get: 0, set: 0 };
  globalThis.chrome = {
    i18n: {
      getUILanguage: () => "en-US",
      getMessage: () => ""
    },
    storage: {
      local: {
        async setAccessLevel() {
          calls.access += 1;
          throw new Error("denied");
        },
        async get() {
          calls.get += 1;
          return { uiLocaleOverride: "ko" };
        },
        async set() {
          calls.set += 1;
        }
      }
    }
  };

  try {
    const moduleUrl = new URL("../src/i18n.js", import.meta.url);
    moduleUrl.searchParams.set("storage-gate-failure", `${Date.now()}-${Math.random()}`);
    const { getLocalePreference, setLocalePreference, t } = await import(moduleUrl.href);

    assert.equal(await getLocalePreference(), "auto");
    assert.equal(t("analyzeCookies"), "Cookie analysis");
    await setLocalePreference("ko");
    assert.equal(await getLocalePreference(), "auto");
    assert.equal(t("analyzeCookies"), "Cookie analysis");
    assert.deepEqual(calls, { access: 2, get: 0, set: 0 });
  } finally {
    delete globalThis.chrome;
  }
});

test("every message the popup can show exists in both languages and reads plainly", async () => {
  const [popupSource, viewSource, popupHtml] = await Promise.all(
    ["../src/popup.js", "../src/popupView.js", "../src/popup.html"].map((file) =>
      readFile(new URL(file, import.meta.url), "utf8")
    )
  );
  const moduleUrl = new URL("../src/i18n.js", import.meta.url);
  moduleUrl.searchParams.set("popup-messages", `${Date.now()}-${Math.random()}`);
  const { setLocalePreference, t } = await import(moduleUrl.href);

  // The injected page reader runs in the website, not in the popup's UI.
  const uiSource =
    popupSource.slice(0, popupSource.indexOf("function extractTextFallbackFromPage")) +
    popupSource.slice(popupSource.indexOf("function collectPageDataByScripting"));
  const literals = new Set(
    [...`${uiSource}\n${viewSource}`.matchAll(/["'`]([a-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*)["'`]/g)].map(
      (match) => match[1]
    )
  );
  for (const [, key] of popupHtml.matchAll(/data-i18n(?:-aria-label|-placeholder)?="([^"]+)"/g)) literals.add(key);

  const banned = {
    ko: /관찰|정합도|origin|DOM|메타데이터|스냅샷|컴패니언|오버레이|상시|감시|스크립트|리포트|URL|fragment|다시 실행|현재 페이지 분석|쿠키 분석|붙여넣기 분석|메뉴 (?:접기|열기)|기준 저장|습니다|입니다|합니다|됩니다|십시오/i,
    en: /observ|\borigin\b|\bDOM\b|metadata|snapshot|companion|overlay|monitoring|\bscript\b|fragment|query parameter|run (?:it|the analysis) again|\banalys(?:e|ed|es|ing)\b|cookie analysis|paste analysis|[가-힣]/i
  };
  await setLocalePreference("ko");
  const keys = [...literals].filter((key) => t(key) !== key);
  assert.ok(keys.length >= 40, `popup message keys should be found (${keys.length})`);
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const key of keys) {
      const message = t(key, ["1", "2", "3", "4"]);
      assert.notEqual(message, key, `${locale}:${key} is missing`);
      assert.doesNotMatch(message, banned[locale], `${locale}:${key} → ${message}`);
    }
  }
  await setLocalePreference("auto");
});

test("dates follow the language chosen in unveily, not Chrome's", async () => {
  globalThis.chrome = { i18n: { getUILanguage: () => "ko", getMessage: () => "" } };
  try {
    const moduleUrl = new URL("../src/i18n.js", import.meta.url);
    moduleUrl.searchParams.set("dates", `${Date.now()}-${Math.random()}`);
    const { formatDateTime, setLocalePreference, t } = await import(moduleUrl.href);
    const capturedAt = "2026-12-05T12:39:00.000Z";

    await setLocalePreference("en");
    const english = formatDateTime(capturedAt);
    assert.doesNotMatch(english, /[가-힣]/, english);
    assert.match(english, /Dec/);
    assert.doesNotMatch(english, /T12:39/, "not the stored ISO text");

    await setLocalePreference("ko");
    // Korean order (2026. 12. 5.); Chrome adds 오전/오후, Node's ICU may say AM/PM.
    assert.match(formatDateTime(capturedAt), /^2026\. 12\. [56]\./);
    assert.match(formatDateTime(capturedAt, "en"), /Dec/, "an explicit language wins");

    await setLocalePreference("en");
    assert.equal(formatDateTime("not a date"), t("notAvailable"));
    assert.equal(formatDateTime(""), t("notAvailable"));
  } finally {
    delete globalThis.chrome;
  }
});

test("every message the badge, notifications, settings and saved results can show reads plainly in both languages", async () => {
  const sources = await Promise.all(
    ["../src/companionRuntime.js", "../src/policyMonitor.js", "../src/policySnapshots.js", "../src/report.js", "../src/options.js", "../src/vendorRules.js"].map((file) =>
      readFile(new URL(file, import.meta.url), "utf8")
    )
  );
  const moduleUrl = new URL("../src/i18n.js", import.meta.url);
  moduleUrl.searchParams.set("surface-messages", `${Date.now()}-${Math.random()}`);
  const { setLocalePreference, t } = await import(moduleUrl.href);
  const prefixes = /^(?:overlay[A-Z_]|policyChange[A-Z]|policyNotification[A-Z]|policyTextChanged|policySectionChanged|policyNewRisk|previousSavedAt|report[A-Z]|vendorCategory_|vendorRole_|snapshotLabel[A-Z])/;
  const literals = new Set(
    sources.flatMap((source) =>
      [...source.matchAll(/["'`]([a-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*)["'`]/g)].map((match) => match[1])
    )
  );
  // Keys built from a prefix and an enum value.
  for (const status of ["unknown", "analyzing", "paused", "excluded", "unsupported", "unavailable"]) literals.add(`overlayStatus_${status}`);
  for (const category of ["authentication", "payment", "analytics", "advertising", "support", "error_monitoring", "cdn_security", "hosting", "security", "unknown"]) literals.add(`vendorCategory_${category}`);
  for (const role of ["processor", "tracking", "infrastructure", "unknown"]) literals.add(`vendorRole_${role}`);
  const keys = [...literals].filter((key) => prefixes.test(key));
  assert.ok(keys.length >= 30, `surface message keys should be found (${keys.length})`);

  const banned = {
    ko: /관찰|정합도|origin|DOM|메타데이터|스냅샷|컴패니언|오버레이|상시|감시|스크립트|리포트|URL|습니다|입니다|합니다|됩니다|십시오/i,
    en: /observ|\borigin\b|\bDOM\b|metadata|snapshot|companion|overlay|monitoring|\bscript\b|[가-힣]/i
  };
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const key of keys) {
      const message = t(key, ["1", "2"]);
      assert.notEqual(message, key, `${locale}:${key} is missing`);
      assert.doesNotMatch(message, banned[locale], `${locale}:${key} → ${message}`);
    }
  }
  await setLocalePreference("auto");
});

// Chrome's own message files: the page badge falls back to them when an older
// worker sends no words, and the automatic language reads them first.
test("Chrome's message files have the same keys in both languages and read plainly", () => {
  assert.deepEqual(Object.keys(koMessages).sort(), Object.keys(enMessages).sort());
  const banned = {
    ko: /관찰|정합도|origin|DOM|메타데이터|스냅샷|컴패니언|오버레이|상시|감시|스크립트|리포트|URL|습니다|입니다|합니다|됩니다|십시오/i,
    en: /observ|\borigin\b|\bDOM\b|metadata|snapshot|companion|overlay|monitoring|\bscript\b|\banalys(?:e|ed|es|ing)\b|\bscore|[가-힣]/i
  };
  for (const [locale, messages] of [["ko", koMessages], ["en", enMessages]]) {
    for (const [key, { message }] of Object.entries(messages)) {
      // The store description is rewritten with the store listing (release).
      if (key === "appDescription") continue;
      assert.doesNotMatch(message, banned[locale], `${locale}:${key} → ${message}`);
      assert.doesNotMatch(message, /\d+\/100|점수/, `${locale}:${key} names a score`);
    }
  }
});

test("the built-in Korean and English messages have the same keys", async () => {
  const source = await readFile(new URL("../src/i18n.js", import.meta.url), "utf8");
  const block = (locale) => {
    const start = source.indexOf(`  ${locale}: {`);
    const end = source.indexOf("\n  }", start);
    return new Set([...source.slice(start, end).matchAll(/^    ([A-Za-z0-9_]+):/gm)].map((match) => match[1]));
  };
  const ko = block("ko");
  const en = block("en");
  assert.ok(ko.size > 300, `parsed ${ko.size} keys`);
  assert.deepEqual([...ko].filter((key) => !en.has(key)), [], "missing in English");
  assert.deepEqual([...en].filter((key) => !ko.has(key)), [], "missing in Korean");
});

// Task 12 wording: an opt-in rule belongs to the site, not the reader's
// location, and the many-vendors title covers recording tools like its detail.
test("behavior wording names the site's rules and the recording tools it counts", async () => {
  const { t, setLocalePreference } = await import("../src/i18n.js");
  try {
    for (const locale of ["ko", "en"]) {
      await setLocalePreference(locale);
      for (const key of ["behaviorFinding_ads_before_choice_optin_detail", "behaviorFinding_no_reject_option_optin_detail"]) {
        assert.doesNotMatch(t(key, ["1", "x"]), /이 지역|\bHere\b/u, `${locale}:${key}`);
      }
      assert.match(t("behaviorFinding_many_ad_vendors_title"), /기록|recording/u, locale);
    }
  } finally {
    await setLocalePreference("auto");
  }
});

// Counts in English read correctly for one as well as many.
test("the data-categories fact reads correctly with a count of one", async () => {
  const { t, setLocalePreference } = await import("../src/i18n.js");
  try {
    await setLocalePreference("en");
    assert.doesNotMatch(t("verdictFact_dataCategories", [1, 0]), /\b1 kinds\b/u);
  } finally {
    await setLocalePreference("auto");
  }
});
