// Runs i18n.js and trustedLocalStorage.js as the extension pages use them:
// through one plain import, against a fake local storage area and DOM root.
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  applyI18n,
  applyI18nWithoutStorage,
  formatDateTime,
  getLocalePreference,
  localeCode,
  setLocalePreference,
  t
} from "../src/i18n.js";
import { ensureTrustedLocalStorage, withTrustedLocalStorage } from "../src/trustedLocalStorage.js";

const originalChrome = globalThis.chrome;
afterEach(() => {
  if (originalChrome === undefined) delete globalThis.chrome;
  else globalThis.chrome = originalChrome;
});

function storageArea(initial = {}, { failAccess = false } = {}) {
  const data = { ...initial };
  return {
    data,
    accessCalls: 0,
    async setAccessLevel() {
      this.accessCalls += 1;
      if (failAccess) throw new Error("no access level");
    },
    async get(keys) {
      return Object.fromEntries([].concat(keys).filter((key) => key in data).map((key) => [key, data[key]]));
    },
    async set(values) {
      Object.assign(data, values);
    }
  };
}

function fakeRoot() {
  const attributes = new Map();
  const make = (dataset) => ({
    dataset,
    textContent: "",
    attrs: new Map(),
    setAttribute(name, value) {
      this.attrs.set(name, value);
    }
  });
  const text = make({ i18n: "appName" });
  const labelled = make({ i18nAriaLabel: "actionTitle" });
  const placeholder = make({ i18nPlaceholder: "appName" });
  const lists = {
    "[data-i18n]": [text],
    "[data-i18n-aria-label]": [labelled],
    "[data-i18n-placeholder]": [placeholder]
  };
  return {
    text,
    labelled,
    placeholder,
    attributes,
    title: "",
    documentElement: { setAttribute: (name, value) => attributes.set(name, value) },
    querySelector: () => ({ dataset: { i18n: "appName" } }),
    querySelectorAll: (selector) => lists[selector] || []
  };
}

test("a saved language is read, applied to a page and kept after a change", async () => {
  const area = storageArea({ uiLocaleOverride: "en" });
  globalThis.chrome = { i18n: { getUILanguage: () => "ko", getMessage: () => "" }, storage: { local: area } };

  assert.equal(await getLocalePreference(), "en");
  assert.equal(localeCode(), "en");
  assert.equal(area.accessCalls, 1);

  const root = fakeRoot();
  await applyI18n(root);
  assert.equal(root.text.textContent, "unveily");
  assert.equal(root.attributes.get("lang"), "en");
  assert.equal(root.labelled.attrs.get("aria-label"), "unveily");
  assert.equal(root.placeholder.attrs.get("placeholder"), "unveily");

  await setLocalePreference("ko");
  assert.equal(area.data.uiLocaleOverride, "ko");
  assert.equal(localeCode(), "ko");
  assert.match(t("settingsWatchedCheckNow"), /지금/);

  await setLocalePreference("klingon");
  assert.equal(area.data.uiLocaleOverride, "auto");
  assert.equal(localeCode(), "ko", "auto follows Chrome's language");
});

test("without trusted storage the language falls back to automatic and nothing is written", async () => {
  const area = storageArea({}, { failAccess: true });
  globalThis.chrome = { i18n: { getUILanguage: () => "en-US", getMessage: () => "" }, storage: { local: area } };

  await setLocalePreference("ko");
  assert.deepEqual(area.data, {});
  assert.equal(localeCode(), "en");

  const root = fakeRoot();
  applyI18nWithoutStorage(root);
  assert.equal(root.attributes.get("lang"), "en");
});

test("dates read in the chosen language and unreadable ones say so", () => {
  const when = new Date(Date.UTC(2026, 0, 2, 3, 4));
  assert.match(formatDateTime(when, "en"), /2026/);
  assert.match(formatDateTime(when.getTime(), "ko"), /2026/);
  for (const bad of [null, undefined, "", "not a date"]) {
    assert.equal(formatDateTime(bad), t("notAvailable"));
  }
});

test("trusted storage is decided once per area and gates a task", async () => {
  const area = storageArea();
  assert.equal(await ensureTrustedLocalStorage(area), true);
  assert.equal(await ensureTrustedLocalStorage(area), true);
  assert.equal(area.accessCalls, 1);
  assert.equal(await ensureTrustedLocalStorage(null), false);
  assert.equal(await ensureTrustedLocalStorage({}), false);

  assert.equal(await withTrustedLocalStorage((storage) => storage === area, { storageArea: area }), true);
  const failing = storageArea({}, { failAccess: true });
  let reads = 0;
  const outcome = await withTrustedLocalStorage(
    () => {
      reads += 1;
      return "read";
    },
    { storageArea: failing, onUnavailable: () => "closed" }
  );
  assert.equal(outcome, "closed");
  assert.equal(reads, 0);
  assert.equal(await withTrustedLocalStorage(() => "read", { storageArea: failing }), undefined);
  await assert.rejects(() => withTrustedLocalStorage("not a function"), TypeError);
});

test("a stalled access-level request fails closed after its time limit", async () => {
  const stalled = { setAccessLevel: () => new Promise(() => {}) };
  assert.equal(await ensureTrustedLocalStorage(stalled, { timeoutMs: 5 }), false);
});
