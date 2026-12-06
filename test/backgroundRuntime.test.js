import assert from "node:assert/strict";
import test, { mock as testMock } from "node:test";
import { readFile } from "node:fs/promises";
import { analyzePolicy } from "../src/analyzer.js";
import {
  documentUrlFingerprint,
  sanitizeNetworkUrl,
  sanitizeRequestDetails
} from "../src/backgroundSecurity.js";
import {
  POLICY_CHECK_HEALTH_KEY,
  POLICY_RULES_VERSION,
  POLICY_SNAPSHOTS_KEY,
  createPolicySnapshot,
  hashText,
  normalizePolicyUrl
} from "../src/policySnapshots.js";
import { DEFAULT_ICON_PATHS, LOGO_ICON_PATHS, framePaths } from "../src/toolbarIcon.js";

function eventChannel() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    }
  };
}

function selectStorage(data, keys) {
  if (typeof keys === "string") return keys in data ? { [keys]: data[keys] } : {};
  if (Array.isArray(keys)) {
    return Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, data[key]]));
  }
  return { ...data };
}

function createChromeMock(options = {}) {
  const tabs = new Map([
    [
      7,
      {
        id: 7,
        status: "complete",
        url: "https://example.com/app?account=one"
      }
    ]
  ]);
  const frames = new Map([
    [
      7,
      [{ frameId: 0, parentFrameId: -1, documentId: "document-one", url: tabs.get(7).url }]
    ]
  ]);
  const localData = {};
  const localDataWaiters = new Set();
  const sessionData = {};
  const sessionSetCalls = [];
  const sessionRemoveCalls = [];
  const tabMessages = [];
  const badges = [];
  const icons = [];
  const titles = [];
  let tabsGetHook = null;
  let tabsGetCallCount = 0;
  let localSetHook = null;
  let releaseInitialization = () => {};
  const initializationGate = options.blockInitialization
    ? new Promise((resolve) => {
        releaseInitialization = resolve;
      })
    : null;
  const channels = {
    beforeRequest: eventChannel(),
    committed: eventChannel(),
    history: eventChannel(),
    referenceFragment: eventChannel(),
    beforeNavigate: eventChannel(),
    navigationError: eventChannel(),
    completed: eventChannel(),
    message: eventChannel(),
    connect: eventChannel(),
    tabUpdated: eventChannel(),
    suspended: eventChannel()
  };
  const localStorage = {
    async setAccessLevel() {},
    async get(keys) {
      if (initializationGate) await initializationGate;
      return selectStorage(localData, keys);
    },
    async set(values) {
      await localSetHook?.(structuredClone(values));
      Object.assign(localData, values);
      for (const waiter of Array.from(localDataWaiters)) waiter();
    },
    async remove(keys) {
      for (const key of [].concat(keys)) delete localData[key];
      for (const waiter of Array.from(localDataWaiters)) waiter();
    }
  };
  const sessionStorage = {
    async get(keys) {
      return structuredClone(selectStorage(sessionData, keys));
    },
    async set(values) {
      const copy = structuredClone(values);
      sessionSetCalls.push(copy);
      Object.assign(sessionData, copy);
    },
    async remove(keys) {
      const normalizedKeys = Array.isArray(keys) ? [...keys] : [keys];
      sessionRemoveCalls.push(normalizedKeys);
      normalizedKeys.forEach((key) => delete sessionData[key]);
    }
  };

  const chrome = {
    runtime: {
      id: "runtime-test-extension",
      lastError: null,
      getURL: (path) => `chrome-extension://runtime-test-extension/${path}`,
      onInstalled: eventChannel(),
      onStartup: eventChannel(),
      onSuspend: channels.suspended,
      onMessage: channels.message,
      onConnect: channels.connect
    },
    webRequest: { onBeforeRequest: channels.beforeRequest },
    webNavigation: {
      onCommitted: channels.committed,
      onHistoryStateUpdated: channels.history,
      onReferenceFragmentUpdated: channels.referenceFragment,
      onBeforeNavigate: channels.beforeNavigate,
      onErrorOccurred: channels.navigationError,
      onCompleted: channels.completed,
      async getAllFrames({ tabId }) {
        return frames.get(tabId) || [];
      },
      async getFrame({ tabId, frameId }) {
        return (frames.get(tabId) || []).find((frame) => frame.frameId === frameId) || null;
      }
    },
    cookies: {
      onChanged: eventChannel(),
      async getAll() {
        return [];
      }
    },
    tabs: {
      onRemoved: eventChannel(),
      onUpdated: channels.tabUpdated,
      async get(tabId) {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error("missing tab");
        const result = { ...tab };
        tabsGetCallCount += 1;
        tabsGetHook?.({ tabId, callCount: tabsGetCallCount });
        return result;
      },
      query(_query, callback) {
        const result = Array.from(tabs.values(), (tab) => ({ ...tab }));
        if (callback) {
          callback(result);
          return undefined;
        }
        return Promise.resolve(result);
      },
      sendMessage(tabId, message, optionsOrCallback, callback) {
        const options =
          optionsOrCallback && typeof optionsOrCallback === "object" ? optionsOrCallback : undefined;
        tabMessages.push({
          tabId,
          message: structuredClone(message),
          ...(options ? { options: structuredClone(options) } : {})
        });
        const done = typeof optionsOrCallback === "function" ? optionsOrCallback : callback;
        done?.();
      },
      async create() {
        return {};
      }
    },
    storage: {
      local: localStorage,
      session: sessionStorage,
      onChanged: eventChannel()
    },
    // Optional permissions (spec §4): chrome.contentSettings stays undefined
    // until a test grants it.
    permissions: {
      onAdded: eventChannel(),
      onRemoved: eventChannel(),
      async contains(details) {
        return Boolean(chrome.contentSettings) && details?.permissions?.every((name) => name === "contentSettings");
      }
    },
    alarms: {
      create() {},
      async get() {
        return null;
      },
      async clear() {
        return true;
      },
      onAlarm: eventChannel()
    },
    notifications: {
      onClicked: eventChannel(),
      async create() {}
    },
    action: {
      async setBadgeText(details) {
        badges.push({ tabId: details.tabId, text: details.text });
      },
      async setBadgeBackgroundColor(details) {
        badges.push({ tabId: details.tabId, color: details.color });
      },
      async setIcon(details) {
        icons.push({ tabId: details.tabId, path: structuredClone(details.path) });
      },
      async setTitle(details) {
        titles.push({ tabId: details.tabId, title: details.title });
      }
    },
    i18n: {
      getUILanguage: () => "en",
      getMessage: () => ""
    }
  };

  return {
    chrome,
    channels,
    tabs,
    frames,
    localData,
    sessionData,
    sessionSetCalls,
    sessionRemoveCalls,
    tabMessages,
    badges,
    icons,
    titles,
    lastIcon: (tabId) => icons.filter((entry) => entry.tabId === tabId).at(-1)?.path,
    lastTitle: (tabId) => titles.filter((entry) => entry.tabId === tabId).at(-1)?.title,
    lastBadgeText: (tabId) => badges.filter((entry) => entry.tabId === tabId && "text" in entry).at(-1)?.text,
    waitForLocalData(predicate, timeoutMs = 10_000) {
      if (typeof predicate !== "function") throw new TypeError("A local-data predicate is required");

      let timeoutId;
      return new Promise((resolve, reject) => {
        const inspect = () => {
          let value;
          try {
            value = predicate(localData);
          } catch (error) {
            localDataWaiters.delete(inspect);
            clearTimeout(timeoutId);
            reject(error);
            return true;
          }
          if (!value) return false;
          localDataWaiters.delete(inspect);
          clearTimeout(timeoutId);
          resolve(value);
          return true;
        };

        if (inspect()) return;
        localDataWaiters.add(inspect);
        timeoutId = setTimeout(() => {
          localDataWaiters.delete(inspect);
          reject(new Error("Timed out waiting for local storage data"));
        }, timeoutMs);
      });
    },
    setTabsGetHook(hook) {
      tabsGetCallCount = 0;
      tabsGetHook = typeof hook === "function" ? hook : null;
    },
    setLocalSetHook(hook) {
      localSetHook = typeof hook === "function" ? hook : null;
    },
    releaseInitialization
  };
}

async function flushBackgroundWork() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function sendRuntimeMessage(listener, message) {
  return sendRuntimeMessageFromSender(listener, message, {
    id: "runtime-test-extension",
    url: "chrome-extension://runtime-test-extension/src/popup.html"
  });
}

async function sendRuntimeMessageFromSender(listener, message, sender) {
  return new Promise((resolve, reject) => {
    const keepAlive = listener(
      message,
      sender,
      resolve
    );
    if (keepAlive !== true) reject(new Error("background did not keep the response channel open"));
  });
}

async function readCompanionState(mock, onMessage, tabId) {
  const tab = mock.tabs.get(tabId);
  const frame = (mock.frames.get(tabId) || []).find((candidate) => candidate.frameId === 0);
  return sendRuntimeMessageFromSender(
    onMessage,
    { type: "GET_COMPANION_OVERLAY_STATE" },
    {
      id: "runtime-test-extension",
      tab: { ...tab },
      frameId: 0,
      documentId: frame?.documentId,
      documentLifecycle: "active",
      url: tab?.url
    }
  );
}

async function verifyIncrementalPolicyHealth(mock, onMessage) {
  const policyText =
    "Privacy Policy. We collect your name, email address, and IP address to provide the service. " +
    "We may share data with service providers. We retain personal information for 30 days. " +
    "You may request access, correction, and deletion of your personal data. Contact privacy@example.com.";
  const policyAnalysis = analyzePolicy(policyText);
  const firstUrl = "https://example.com/privacy-one";
  const secondUrl = "https://example.com/privacy-two";
  const [firstSnapshot, secondSnapshot] = await Promise.all([
    createPolicySnapshot({
      title: "First privacy policy",
      url: firstUrl,
      text: policyText,
      policyAnalysis
    }),
    createPolicySnapshot({
      title: "Second privacy policy",
      url: secondUrl,
      text: policyText,
      policyAnalysis
    })
  ]);
  mock.localData[POLICY_SNAPSHOTS_KEY] = {
    [firstSnapshot.key]: firstSnapshot,
    [secondSnapshot.key]: secondSnapshot
  };

  const originalFetch = globalThis.fetch;
  let releaseSecondFetch;
  const secondFetch = new Promise((resolve) => {
    releaseSecondFetch = resolve;
  });
  let secondFetchReleased = false;
  const response = () =>
    new Response(policyText, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  const releaseBlockedSecondFetch = () => {
    if (secondFetchReleased) return;
    secondFetchReleased = true;
    releaseSecondFetch(response());
  };
  globalThis.fetch = async (url) => {
    if (url === secondUrl) return secondFetch;
    return response();
  };

  let resultPromise;
  try {
    const firstHealthStored = mock.waitForLocalData(
      (localData) => localData[POLICY_CHECK_HEALTH_KEY]?.[firstSnapshot.key]
    );
    resultPromise = sendRuntimeMessage(onMessage, {
      type: "CHECK_SAVED_POLICIES_NOW"
    });
    await firstHealthStored;
    assert.ok(mock.localData[POLICY_CHECK_HEALTH_KEY]?.[firstSnapshot.key]);
    assert.equal(mock.localData[POLICY_CHECK_HEALTH_KEY]?.[secondSnapshot.key], undefined);

    releaseBlockedSecondFetch();
    const result = await resultPromise;
    assert.equal(result.ok, true);
    assert.equal(result.checked, 2);
    assert.ok(mock.localData[POLICY_CHECK_HEALTH_KEY]?.[secondSnapshot.key]);
  } finally {
    releaseBlockedSecondFetch();
    await resultPromise?.catch(() => {});
    globalThis.fetch = originalFetch;
  }
}

test("background isolates same-route navigations and rejects stale-document request events", async () => {
  const mock = createChromeMock();
  const storedAt = Date.now();
  mock.localData.observationSettings = {
    enabled: true,
    excludedOrigins: ["https://excluded.example"]
  };
  mock.localData.companionOverlayEnabled = true;
  mock.tabs.set(8, {
    id: 8,
    status: "complete",
    url: "https://excluded.example/privacy"
  });
  mock.frames.set(8, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "excluded-document",
      url: mock.tabs.get(8).url
    }
  ]);
  mock.tabs.set(6, {
    id: 6,
    status: "complete",
    url: "https://restore.example/app?scope=current"
  });
  mock.frames.set(6, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "document-six",
      url: mock.tabs.get(6).url
    }
  ]);
  mock.sessionData.observationSessionStateV1 = {
    version: 4,
    layout: "per-tab-v1",
    savedAt: storedAt,
    tabs: {
      6: {
        key: "observationSessionTabV4:6",
        session: {
          generation: 4,
          documentId: "document-six",
          origin: "https://restore.example",
          navigationKey: "https://restore.example/:segment",
          startedAt: storedAt - 1_000,
          lastSeenAt: storedAt
        }
      },
      7: {
        key: "observationSessionTabV4:7",
        session: {
          generation: 9,
          documentId: "stale-document",
          origin: "https://example.com",
          navigationKey: "https://example.com/:segment",
          startedAt: storedAt - 100,
          lastSeenAt: storedAt
        }
      }
    }
  };
  mock.sessionData["observationSessionTabV4:6"] = {
    session: mock.sessionData.observationSessionStateV1.tabs[6].session,
    requests: [
      {
        url: "https://collector.example/collect",
        method: "POST",
        type: "xmlhttprequest",
        timeStamp: storedAt - 50,
        queryKeys: ["event"],
        bodyKeys: ["category"]
      }
    ],
    cookies: [],
    snapshots: [],
    frameDocuments: [[0, "document-six"]],
    riskIndicator: null
  };
  mock.sessionData["observationSessionTabV4:7"] = {
    session: mock.sessionData.observationSessionStateV1.tabs[7].session,
    requests: [
      {
        url: "https://stale.example/collect",
        method: "GET",
        type: "xmlhttprequest",
        timeStamp: storedAt - 50
      }
    ],
    cookies: [],
    snapshots: [],
    frameDocuments: [[0, "stale-document"]],
    riskIndicator: {
      level: "high",
      source: "popup-page",
      url: "https://example.com/:segment",
      updatedAt: storedAt
    }
  };
  mock.sessionData["observationSessionTabV3:999"] = { obsolete: true };
  globalThis.chrome = mock.chrome;
  const backgroundModule = await import(`../src/background.js?runtime-test=${Date.now()}`);
  await flushBackgroundWork();

  const beforeRequest = mock.channels.beforeRequest.listeners[0];
  const onMessage = mock.channels.message.listeners[0];
  assert.equal(typeof beforeRequest, "function");
  assert.equal(typeof onMessage, "function");
  assert.deepEqual(
    await sendRuntimeMessage(onMessage, { type: "GET_COMPANION_OVERLAY_PREFERENCE" }),
    { ok: true, enabled: true }
  );
  assert.deepEqual(
    await sendRuntimeMessage(onMessage, {
      type: "SET_COMPANION_OVERLAY_PREFERENCE",
      enabled: false
    }),
    { ok: true, enabled: false }
  );
  assert.deepEqual(
    await sendRuntimeMessage(onMessage, {
      type: "SET_COMPANION_OVERLAY_PREFERENCE",
      enabled: true
    }),
    { ok: true, enabled: true }
  );
  assert.equal(mock.localData.companionOverlayEnabled, true);
  assert.ok(
    mock.tabMessages.some(
      (entry) =>
        entry.message.type === "COMPANION_OVERLAY_VISIBILITY" &&
        entry.options?.documentId === "document-one"
    )
  );
  mock.tabMessages.length = 0;
  assert.equal(mock.sessionData["observationSessionTabV3:999"], undefined);
  assert.ok(
    mock.sessionRemoveCalls.some((keys) => keys.includes("observationSessionTabV3:999"))
  );

  const hydratedActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 6
  });
  assert.equal(hydratedActivity.session.documentId, "document-six");
  assert.equal(hydratedActivity.session.generation, 4);
  assert.equal(hydratedActivity.requests.length, 1);
  assert.equal(hydratedActivity.requests[0].host, "collector.example");
  assert.deepEqual(hydratedActivity.requests[0].bodyKeys, []);

  const recoveredActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 7
  });
  assert.equal(recoveredActivity.session.documentId, "document-one");
  assert.equal(recoveredActivity.requests.length, 0);
  assert.notEqual(recoveredActivity.session.generation, 9);

  const startedAt = Date.now();
  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: "document-one",
    type: "main_frame",
    method: "GET",
    timeStamp: startedAt,
    url: "https://example.com/app?account=one"
  });
  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: "document-one",
    type: "xmlhttprequest",
    method: "POST",
    timeStamp: startedAt + 1,
    url: "https://metrics.example/collect?email=secret@example.com",
    requestBody: { formData: { email: ["secret@example.com"] } }
  });
  await flushBackgroundWork();

  let activity = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: 7 });
  assert.equal(activity.ok, true);
  assert.equal(activity.requests.length, 2);
  assert.deepEqual(activity.requests[1].queryKeys, ["email"]);
  assert.deepEqual(activity.requests[1].bodyKeys, []);
  assert.doesNotMatch(JSON.stringify(activity), /secret@example\.com/);
  const firstDocumentFingerprint = activity.session.documentFingerprint;

  mock.tabs.get(7).url = "https://example.com/app?account=two";
  mock.frames.set(7, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "document-two",
      url: mock.tabs.get(7).url
    }
  ]);
  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: "document-two",
    type: "main_frame",
    method: "GET",
    timeStamp: startedAt + 10,
    url: mock.tabs.get(7).url
  });
  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: "document-one",
    type: "xmlhttprequest",
    method: "GET",
    timeStamp: startedAt + 11,
    url: "https://old.example/collect?old=value"
  });
  await flushBackgroundWork();

  activity = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: 7 });
  assert.equal(activity.requests.length, 1, JSON.stringify(activity));
  assert.equal(activity.requests[0].type, "main_frame");
  assert.equal(activity.session.navigationKey, "https://example.com/:segment");
  assert.match(activity.session.documentFingerprint, /^[a-f0-9]{32}$/);

  assert.equal(mock.channels.connect.listeners.length, 0);
  assert.equal((await readCompanionState(mock, onMessage, 7)).state.status, "unknown");
  assert.equal((await readCompanionState(mock, onMessage, 8)).state.status, "excluded");
  mock.tabMessages.length = 0;
  const explicitExcludedIndicator = await sendRuntimeMessage(onMessage, {
    type: "SET_RISK_INDICATOR",
    tabId: 8,
    indicator: {
      level: "high",
      score: 75,
      source: "popup-page",
      url: mock.tabs.get(8).url,
      documentFingerprint: documentUrlFingerprint(mock.tabs.get(8).url),
      documentId: "excluded-document"
    }
  });
  assert.equal(explicitExcludedIndicator.ok, true);
  await flushBackgroundWork();
  // Ruling R41: a site the user left out gets no page badge, even after the
  // popup's verdict; its page is only ever told "off".
  const excludedState = await readCompanionState(mock, onMessage, 8);
  assert.equal(excludedState.enabled, false, JSON.stringify(excludedState));
  assert.equal(excludedState.state.status, "excluded");
  assert.equal(excludedState.state.score, null);
  assert.deepEqual(
    mock.tabMessages
      .filter((entry) => entry.tabId === 8 && entry.message.type.startsWith("COMPANION_OVERLAY"))
      .map((entry) => [entry.message.type, entry.message.enabled, entry.message.state.score]),
    [["COMPANION_OVERLAY_VISIBILITY", false, null]]
  );
  mock.tabMessages.length = 0;

  assert.equal((await readCompanionState(mock, onMessage, 7)).state.status, "unknown");

  const staleIndicator = await sendRuntimeMessage(onMessage, {
    type: "SET_RISK_INDICATOR",
    tabId: 7,
    indicator: {
      level: "high",
      source: "popup-page",
      url: "https://example.com/app",
      documentFingerprint: firstDocumentFingerprint,
      documentId: "document-one"
    }
  });
  assert.equal(staleIndicator.ok, false);
  assert.equal(staleIndicator.error, "Stale page context");
  assert.equal(
    mock.tabMessages.filter((entry) => entry.message.type === "COMPANION_OVERLAY_STATE").length,
    0
  );

  const currentIndicator = await sendRuntimeMessage(onMessage, {
    type: "SET_RISK_INDICATOR",
    tabId: 7,
    indicator: {
      level: "medium",
      score: 40,
      source: "popup-page",
      url: "https://example.com/app",
      documentFingerprint: activity.session.documentFingerprint,
      documentId: "document-two"
    }
  });
  assert.equal(currentIndicator.ok, true);
  await flushBackgroundWork();
  const companionMessage = mock.tabMessages.find(
    (entry) => entry.tabId === 7 && entry.message.type === "COMPANION_OVERLAY_STATE"
  );
  assert.ok(companionMessage);
  assert.equal(companionMessage.options.documentId, "document-two");
  assert.equal(Number.isInteger(companionMessage.message.revision), true);
  assert.deepEqual(
    Object.keys(companionMessage.message.state).sort(),
    ["level", "score", "source", "status", "updatedAt"]
  );
  assert.equal(companionMessage.message.state.status, "ready");
  assert.equal(companionMessage.message.state.level, "medium");
  assert.equal(companionMessage.message.state.score, 40);
  assert.equal(companionMessage.message.state.source, "page-analysis");
  // Besides the state, only the badge's words travel: no page address, title
  // or document identity.
  const { labels, ...stateMessage } = companionMessage.message;
  assert.doesNotMatch(
    JSON.stringify(stateMessage),
    /https?:|url|title|label|document|fingerprint/i
  );
  assert.deepEqual(Object.keys(labels).sort(), ["ariaLabel", "levelText", "title"]);
  assert.doesNotMatch(Object.values(labels).join(" "), /https?:|example|document|fingerprint/i);
  const invalidOverlayRequest = await sendRuntimeMessageFromSender(
    onMessage,
    { type: "GET_COMPANION_OVERLAY_STATE", tabId: 7 },
    {
      id: "runtime-test-extension",
      tab: { ...mock.tabs.get(7) },
      frameId: 0,
      documentId: "document-two",
      documentLifecycle: "active",
      url: mock.tabs.get(7).url
    }
  );
  assert.equal(invalidOverlayRequest.ok, false);

  mock.frames.set(7, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "document-three",
      url: mock.tabs.get(7).url
    }
  ]);
  const indicatorFromReloadedDocument = await sendRuntimeMessage(onMessage, {
    type: "SET_RISK_INDICATOR",
    tabId: 7,
    indicator: {
      level: "high",
      source: "popup-page",
      url: "https://example.com/app",
      documentFingerprint: activity.session.documentFingerprint,
      documentId: "document-two"
    }
  });
  assert.equal(indicatorFromReloadedDocument.ok, false);
  assert.equal(indicatorFromReloadedDocument.error, "Stale page context");

  activity = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: 7 });
  assert.equal(activity.session.documentId, "document-three");
  assert.equal(activity.requests.length, 0);

  mock.tabs.get(7).url = "https://example.com/privacy?lang=ko";
  mock.frames.set(7, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "document-three",
      url: mock.tabs.get(7).url
    }
  ]);
  mock.channels.history.listeners[0]({
    tabId: 7,
    frameId: 0,
    documentId: "document-three",
    url: mock.tabs.get(7).url
  });
  await flushBackgroundWork();

  const currentRouteActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 7
  });
  const staleContentScan = await sendRuntimeMessageFromSender(
    onMessage,
    {
      type: "PAGE_RISK_SCAN",
      policyLike: false,
      policyConfidence: 0,
      textLength: 0
    },
    {
      id: "runtime-test-extension",
      frameId: 0,
      documentId: "document-three",
      documentLifecycle: "active",
      url: "https://example.com/privacy?lang=ko#previous-section",
      tab: { id: 7, url: "https://example.com/privacy?lang=ko#previous-section" }
    }
  );
  assert.equal(staleContentScan.skipped, true);
  const afterStaleContentScan = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 7
  });
  assert.equal(
    afterStaleContentScan.session.documentFingerprint,
    currentRouteActivity.session.documentFingerprint
  );
  assert.equal(afterStaleContentScan.session.navigationKey, currentRouteActivity.session.navigationKey);

  const monitoredPolicyUrl = normalizePolicyUrl(mock.tabs.get(7).url);
  const stalePolicySave = await sendRuntimeMessage(onMessage, {
    type: "SAVE_MONITORED_POLICY_SNAPSHOT",
    tabId: 7,
    documentId: "document-two",
    policyUrl: monitoredPolicyUrl,
    title: "Privacy policy"
  });
  assert.equal(stalePolicySave.ok, false);
  assert.equal(stalePolicySave.code, "STALE_PAGE", JSON.stringify(stalePolicySave));
  const mismatchedPolicySave = await sendRuntimeMessage(onMessage, {
    type: "SAVE_MONITORED_POLICY_SNAPSHOT",
    tabId: 7,
    documentId: "document-three",
    policyUrl: "https://example.com/different-policy",
    title: "Privacy policy"
  });
  assert.equal(mismatchedPolicySave.ok, false);
  assert.equal(mismatchedPolicySave.code, "STALE_PAGE");

  const fetchedPolicyText =
    "Privacy Policy. We collect your name, email address, and IP address to provide the service. " +
    "We may share data with service providers. We retain personal information for 30 days. " +
    "You may request access, correction, and deletion of your personal data. Contact privacy@example.com.";
  const originalFetch = globalThis.fetch;
  const policyFetches = [];
  let navigateDuringFetch = true;
  globalThis.fetch = async (url, options) => {
    policyFetches.push({ url, options });
    if (navigateDuringFetch) {
      mock.frames.set(7, [
        {
          frameId: 0,
          parentFrameId: -1,
          documentId: "document-four",
          url: mock.tabs.get(7).url
        }
      ]);
    }
    return new Response(`<main>${fetchedPolicyText}</main>`, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" }
    });
  };
  let savedPolicy;
  try {
    const racedPolicySave = await sendRuntimeMessage(onMessage, {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 7,
      documentId: "document-three",
      policyUrl: monitoredPolicyUrl,
      title: "Privacy policy"
    });
    assert.equal(racedPolicySave.ok, false);
    assert.equal(racedPolicySave.code, "STALE_PAGE");
    assert.equal(mock.localData[POLICY_SNAPSHOTS_KEY], undefined);

    navigateDuringFetch = false;
    mock.frames.set(7, [
      {
        frameId: 0,
        parentFrameId: -1,
        documentId: "document-three",
        url: mock.tabs.get(7).url
      }
    ]);
    savedPolicy = await sendRuntimeMessage(onMessage, {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 7,
      documentId: "document-three",
      policyUrl: monitoredPolicyUrl,
      title: "Privacy policy"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(savedPolicy.ok, true, JSON.stringify(savedPolicy));
  assert.equal(policyFetches.length, 2);
  assert.equal(policyFetches[1].url, monitoredPolicyUrl);
  assert.equal(policyFetches[1].options.credentials, "omit");
  assert.match(savedPolicy.snapshot.normalizedText, /request access, correction, and deletion/);
  assert.equal(
    mock.localData[POLICY_SNAPSHOTS_KEY][monitoredPolicyUrl].textHash,
    savedPolicy.snapshot.textHash
  );

  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: "failed-document",
    type: "main_frame",
    method: "GET",
    url: "https://failed-navigation.example/"
  });
  await flushBackgroundWork();
  mock.channels.navigationError.listeners[0]({
    tabId: 7,
    frameId: 0,
    documentId: "failed-document",
    url: "https://failed-navigation.example/"
  });
  await flushBackgroundWork();
  activity = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: 7 });
  assert.equal(activity.session.documentId, "document-three");
  assert.equal(activity.session.documentFingerprint, documentUrlFingerprint(mock.tabs.get(7).url));
  assert.equal(activity.requests.length, 0);

  mock.tabs.set(60, { id: 60, status: "complete", url: "https://recovery.example/app" });
  mock.frames.set(60, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "document-sixty",
      url: mock.tabs.get(60).url
    }
  ]);
  beforeRequest({
    tabId: 60,
    frameId: 0,
    documentId: "stale-document-sixty",
    type: "xmlhttprequest",
    method: "GET",
    url: "https://stale.example/collect"
  });
  beforeRequest({
    tabId: 60,
    frameId: 0,
    documentId: "document-sixty",
    type: "xmlhttprequest",
    method: "GET",
    url: "https://current.example/collect"
  });
  await flushBackgroundWork();
  const recoveredConcurrentActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 60
  });
  assert.equal(recoveredConcurrentActivity.session.documentId, "document-sixty");
  assert.equal(recoveredConcurrentActivity.requests.length, 1);
  assert.equal(recoveredConcurrentActivity.requests[0].host, "current.example");

  const fieldKeys = Array.from(
    { length: 24 },
    (_, index) => `field_${String(index).padStart(2, "0")}_${"x".repeat(30)}`
  );
  const formData = Object.fromEntries(fieldKeys.map((key) => [key, ["never-retain-this-value"]]));
  const query = fieldKeys.map((key) => `${key}=never-retain-this-value`).join("&");
  for (let tabId = 8; tabId <= 55; tabId += 1) {
    const url = `https://site-${tabId}.example/app`;
    mock.tabs.set(tabId, { id: tabId, status: "complete", url });
    mock.frames.set(tabId, [
      { frameId: 0, parentFrameId: -1, documentId: `document-${tabId}`, url }
    ]);
    beforeRequest({
      tabId,
      frameId: 0,
      documentId: `document-${tabId}`,
      type: "main_frame",
      method: "GET",
      url
    });
    mock.channels.committed.listeners[0]({
      tabId,
      frameId: 0,
      documentId: `document-${tabId}`,
      documentLifecycle: "active",
      url
    });
    for (let requestIndex = 0; requestIndex < 299; requestIndex += 1) {
      beforeRequest({
        tabId,
        frameId: 0,
        documentId: `document-${tabId}`,
        type: "xmlhttprequest",
        method: "POST",
        url: `https://collector.example/collect/${requestIndex}?${query}`,
        requestBody: { formData }
      });
    }
  }
  await flushBackgroundWork();

  const persistedState = backgroundModule.buildPersistedObservationState();
  const serializedState = JSON.stringify(persistedState);
  assert.equal(Object.keys(persistedState.tabs).length, 50);
  assert.ok(new TextEncoder().encode(serializedState).byteLength <= 4 * 1024 * 1024);
  assert.doesNotMatch(serializedState, /never-retain-this-value/);
  assert.doesNotMatch(serializedState, /"(?:documentFingerprint|pathFingerprint)"/);

  const onSuspend = mock.channels.suspended.listeners[0];
  assert.equal(typeof onSuspend, "function");
  onSuspend();
  await flushBackgroundWork();

  assert.ok(mock.sessionSetCalls.length >= 1);
  const initialShardedWrite = mock.sessionSetCalls.at(-1);
  const initialWriteKeys = Object.keys(initialShardedWrite);
  assert.ok(initialWriteKeys.includes("observationSessionStateV1"));
  assert.ok(initialWriteKeys.some((key) => key.startsWith("observationSessionTabV4:")));
  assert.equal(initialShardedWrite.observationSessionStateV1.layout, "per-tab-v1");
  assert.equal(Object.keys(initialShardedWrite.observationSessionStateV1.tabs).length, 50);

  const storedObservationState = JSON.stringify(mock.sessionData);
  assert.ok(new TextEncoder().encode(storedObservationState).byteLength <= 4 * 1024 * 1024);
  assert.doesNotMatch(storedObservationState, /never-retain-this-value/);
  assert.doesNotMatch(storedObservationState, /"(?:documentFingerprint|pathFingerprint)"/);

  const callsBeforeIncrementalWrite = mock.sessionSetCalls.length;
  beforeRequest({
    tabId: 55,
    frameId: 0,
    documentId: "document-55",
    type: "xmlhttprequest",
    method: "POST",
    url: "https://collector.example/incremental?token=never-retain-this-value",
    requestBody: { formData: { token: ["never-retain-this-value"] } }
  });
  await flushBackgroundWork();
  onSuspend();
  await flushBackgroundWork();

  assert.equal(mock.sessionSetCalls.length, callsBeforeIncrementalWrite + 1);
  const incrementalWrite = mock.sessionSetCalls.at(-1);
  assert.deepEqual(
    Object.keys(incrementalWrite).sort(),
    ["observationSessionStateV1", "observationSessionTabV4:55"]
  );
  assert.ok(
    new TextEncoder().encode(JSON.stringify(incrementalWrite)).byteLength < 256 * 1024,
    "one dirty tab should not rewrite the multi-megabyte observation history"
  );
  assert.doesNotMatch(JSON.stringify(incrementalWrite), /never-retain-this-value/);

  await verifyIncrementalPolicyHealth(mock, onMessage);

});

test("startup request buffering preserves another tab's main frame under noisy traffic", async () => {
  const mock = createChromeMock({ blockInitialization: true });
  mock.tabs.set(61, {
    id: 61,
    status: "complete",
    url: "https://startup.example/app"
  });
  mock.frames.set(61, [
    {
      frameId: 0,
      parentFrameId: -1,
      documentId: "startup-document",
      url: mock.tabs.get(61).url
    }
  ]);
  globalThis.chrome = mock.chrome;
  await import(`../src/background.js?startup-buffer-test=${Date.now()}`);

  const beforeRequest = mock.channels.beforeRequest.listeners[0];
  const onMessage = mock.channels.message.listeners[0];
  beforeRequest({
    tabId: 61,
    frameId: 0,
    documentId: "startup-document",
    type: "main_frame",
    method: "GET",
    url: mock.tabs.get(61).url
  });
  for (let index = 0; index < 600; index += 1) {
    beforeRequest({
      tabId: 7,
      frameId: 0,
      documentId: "document-one",
      type: "xmlhttprequest",
      method: "GET",
      url: `https://noisy.example/collect/${index}`
    });
  }

  mock.releaseInitialization();
  await flushBackgroundWork();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const protectedActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 61
  });
  assert.equal(protectedActivity.session.documentId, "startup-document");
  assert.equal(protectedActivity.requests.length, 1);
  assert.equal(protectedActivity.requests[0].type, "main_frame");

  const noisyActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 7
  });
  assert.ok(noisyActivity.requests.length <= 50);

  const companionUpdate = await readCompanionState(mock, onMessage, 61);
  assert.equal(companionUpdate.enabled, false);
  assert.equal(companionUpdate.state.status, "unknown");

  mock.channels.suspended.listeners[0]();
  await flushBackgroundWork();
});

test("observation actions reject navigation during context sync without mutating the old session; site documents are fetched safely", async () => {
  const mock = createChromeMock();
  globalThis.chrome = mock.chrome;
  const backgroundModule = await import(`../src/background.js?action-context-test=${Date.now()}`);
  await flushBackgroundWork();

  const beforeRequest = mock.channels.beforeRequest.listeners[0];
  const onMessage = mock.channels.message.listeners[0];
  const originalUrl = mock.tabs.get(7).url;
  const originalDocumentId = "document-one";
  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: originalDocumentId,
    type: "main_frame",
    method: "GET",
    url: originalUrl
  });
  beforeRequest({
    tabId: 7,
    frameId: 0,
    documentId: originalDocumentId,
    type: "xmlhttprequest",
    method: "POST",
    url: "https://collector.example/collect?event=baseline"
  });
  await flushBackgroundWork();

  const activity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 7
  });
  assert.equal(activity.requests.length, 2);
  const companionUpdate = await readCompanionState(mock, onMessage, 7);
  assert.equal(companionUpdate.enabled, false);
  assert.equal(companionUpdate.state.status, "unknown");
  const actionContext = {
    tabId: 7,
    documentId: originalDocumentId,
    documentFingerprint: activity.session.documentFingerprint
  };
  const restoreOriginalPage = () => {
    mock.tabs.get(7).url = originalUrl;
    mock.frames.set(7, [
      {
        frameId: 0,
        parentFrameId: -1,
        documentId: originalDocumentId,
        url: originalUrl
      }
    ]);
  };
  const navigateDuringFinalContextRead = (suffix) => {
    mock.setTabsGetHook(({ tabId, callCount }) => {
      if (tabId !== 7 || callCount !== 2) return;
      mock.setTabsGetHook(null);
      const url = `https://new-page.example/${suffix}`;
      mock.tabs.get(7).url = url;
      mock.frames.set(7, [
        {
          frameId: 0,
          parentFrameId: -1,
          documentId: `new-document-${suffix}`,
          url
        }
      ]);
    });
  };

  const beforeStaleSave = structuredClone(
    backgroundModule.buildPersistedObservationState().tabs["7"]
  );
  navigateDuringFinalContextRead("save");
  const staleSave = await sendRuntimeMessage(onMessage, {
    type: "SAVE_OBSERVATION_SNAPSHOT",
    ...actionContext,
    label: "Must not be saved"
  });
  assert.equal(staleSave.ok, false);
  assert.equal(staleSave.code, "STALE_PAGE");
  assert.deepEqual(
    backgroundModule.buildPersistedObservationState().tabs["7"],
    beforeStaleSave
  );

  restoreOriginalPage();
  const beforeStaleClear = structuredClone(
    backgroundModule.buildPersistedObservationState().tabs["7"]
  );
  navigateDuringFinalContextRead("clear");
  const staleClear = await sendRuntimeMessage(onMessage, {
    type: "CLEAR_NETWORK_ACTIVITY",
    ...actionContext
  });
  assert.equal(staleClear.ok, false);
  assert.equal(staleClear.code, "STALE_PAGE");
  assert.deepEqual(
    backgroundModule.buildPersistedObservationState().tabs["7"],
    beforeStaleClear
  );

  restoreOriginalPage();
  mock.setTabsGetHook(null);
  const saved = await sendRuntimeMessage(onMessage, {
    type: "SAVE_OBSERVATION_SNAPSHOT",
    ...actionContext,
    label: "Current document"
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.snapshots.length, 1);

  const cleared = await sendRuntimeMessage(onMessage, {
    type: "CLEAR_NETWORK_ACTIVITY",
    ...actionContext
  });
  assert.equal(cleared.ok, true);
  const clearedActivity = await sendRuntimeMessage(onMessage, {
    type: "GET_NETWORK_ACTIVITY",
    tabId: 7
  });
  assert.equal(clearedActivity.requests.length, 0);
  assert.equal(clearedActivity.snapshots.length, 0);

  await verifySiteDocumentFetching(mock, onMessage);
});

function htmlResponse(html, finalUrl = "") {
  const response = new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" }
  });
  if (finalUrl) {
    Object.defineProperty(response, "url", { value: finalUrl });
    Object.defineProperty(response, "redirected", { value: true });
  }
  return response;
}

function sendUnkeptRuntimeMessage(listener, message, sender) {
  let response;
  const keepAlive = listener(message, sender, (value) => {
    response = value;
  });
  return { keepAlive, response };
}

const SITE_PRIVACY_POLICY_TEXT =
  "We collect your name, email address, and IP address to provide the service. " +
  "We may share data with service providers who process it on our behalf. " +
  "We retain personal information for 30 days after you close your account. " +
  "You may request access, correction, and deletion of your personal data at any time. " +
  "We use cookies to keep you signed in and to measure how the service is used. " +
  "Contact privacy@example.com with any question about this policy.";

const SITE_TERMS_TEXT =
  "By using the service you agree to these terms of service. You must be at least 14 years old to create an account. " +
  "We may suspend or terminate your account if you violate these terms. The service is provided as is, without warranty, " +
  "and our liability is limited to the extent permitted by law. We may change these terms by giving you notice. " +
  "Disputes are governed by the laws of the Republic of Korea and decided by the competent court.";

// FETCH_SITE_DOCUMENT through the real message listener, validation, tab
// context and fetchPolicyDocument (with a fake network). It runs inside the
// last runtime test's background instance so the coverage gate measures that
// instance more deeply instead of adding a shallow one; the fetcher's cache,
// expiry, eviction and concurrency are unit-tested in test/siteDocuments.test.js.
async function verifySiteDocumentFetching(mock, onMessage) {
  assert.equal(mock.frames.get(7)[0].documentId, "document-one");
  const request = (url, documentId = "document-one") =>
    sendRuntimeMessage(onMessage, { type: "FETCH_SITE_DOCUMENT", tabId: 7, documentId, url });
  const originalFetch = globalThis.fetch;
  const fetches = [];
  let respond = () => assert.fail("unexpected fetch");
  globalThis.fetch = async (url, options) => {
    fetches.push({ url, options });
    return respond(url, options);
  };
  try {
    // Only extension pages may ask: neither the page's content script nor a web page.
    const message = {
      type: "FETCH_SITE_DOCUMENT",
      tabId: 7,
      documentId: "document-one",
      url: "https://example.com/privacy"
    };
    const fromContent = sendUnkeptRuntimeMessage(onMessage, message, {
      id: "runtime-test-extension",
      tab: { id: 7, url: mock.tabs.get(7).url },
      frameId: 0,
      documentId: "document-one",
      documentLifecycle: "active",
      url: mock.tabs.get(7).url
    });
    assert.equal(fromContent.keepAlive, false);
    assert.equal(fromContent.response.ok, false);
    const fromWebPage = sendUnkeptRuntimeMessage(onMessage, message, {
      id: "runtime-test-extension",
      url: "https://example.com/fake-popup.html"
    });
    assert.equal(fromWebPage.response.ok, false);

    assert.deepEqual(await request("http://example.com/privacy"), { ok: false, code: "INVALID_URL" });
    assert.deepEqual(await request("https://example.com/privacy", "document-zero"), {
      ok: false,
      code: "STALE_PAGE"
    });
    assert.equal(fetches.length, 0, "rejected requests must not reach the network");

    respond = () => htmlResponse(`<main>${"Privacy Policy. We collect your email address. ".padEnd(120, ".")}</main>`);
    assert.deepEqual(await request("https://example.com/short"), { ok: false, code: "TOO_LITTLE_TEXT" });
    respond = () =>
      htmlResponse(`<main>${"Slice the onions thinly and fry them slowly until golden brown. ".repeat(12)}</main>`);
    assert.deepEqual(await request("https://example.com/recipes"), { ok: false, code: "NOT_POLICY" });
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    assert.deepEqual(await request("https://example.com/offline"), { ok: false, code: "FETCH_FAILED" });

    // Review Focus 3 / ruling R24: redirects are never followed, same-site or
    // not. Chrome hands back an opaque redirect for redirect: "manual"; the
    // popup then offers to open the document in a tab.
    for (const redirect of [
      () => ({ type: "opaqueredirect", status: 0, ok: false, url: "", body: null, headers: new Headers() }),
      () => htmlResponse(`<main>${SITE_PRIVACY_POLICY_TEXT}</main>`, "https://www.example.com/moved"),
      () => htmlResponse(`<main>${SITE_PRIVACY_POLICY_TEXT}</main>`, "https://tracker.example.net/privacy"),
      () => htmlResponse(`<main>${SITE_PRIVACY_POLICY_TEXT}</main>`, "http://example.com/moved")
    ]) {
      respond = redirect;
      assert.deepEqual(await request("https://example.com/moved"), { ok: false, code: "REDIRECTED" });
    }
    assert.equal(fetches.at(-1).options.redirect, "manual");

    respond = () =>
      htmlResponse(
        `<html><head><title>Privacy Policy | Example</title></head><body><nav>Home</nav><main><h1>Privacy Policy</h1><p>${SITE_PRIVACY_POLICY_TEXT}</p></main></body></html>`
      );
    const fetched = await request("https://example.com/privacy");
    assert.deepEqual(Object.keys(fetched).sort(), ["finalUrl", "kind", "ok", "text", "title", "truncated", "url"]);
    assert.equal(fetched.ok, true, JSON.stringify(fetched));
    assert.equal(fetched.url, "https://example.com/privacy");
    assert.equal(fetched.finalUrl, "https://example.com/privacy");
    assert.equal(fetched.title, "Privacy Policy | Example");
    assert.equal(fetched.kind, "privacy");
    assert.equal(fetched.truncated, false);
    assert.match(fetched.text, /request access, correction, and deletion/);
    assert.doesNotMatch(fetched.text, /\bHome\b/);
    const lastFetch = fetches.at(-1);
    assert.equal(lastFetch.url, "https://example.com/privacy");
    assert.equal(lastFetch.options.credentials, "omit");
    assert.equal(lastFetch.options.cache, "no-store");
    assert.equal(lastFetch.options.redirect, "manual");

    // A second request within 30 minutes does not fetch again.
    const fetchCount = fetches.length;
    respond = () => assert.fail("a cached document must not be fetched again");
    assert.deepEqual(await request("https://example.com/privacy"), fetched);
    assert.equal(fetches.length, fetchCount);

    // DISCOVER_SITE_DOCUMENTS: the page has no link, so the site's home page
    // names the terms; only extension pages may ask, and a changed page is stale.
    const discover = (documentId = "document-one", extra = {}) =>
      sendRuntimeMessage(onMessage, {
        type: "DISCOVER_SITE_DOCUMENTS",
        tabId: 7,
        documentId,
        kinds: ["terms"],
        ...extra
      });
    assert.deepEqual(await discover("document-zero"), { ok: false, code: "STALE_PAGE" });
    const discoveryFetches = fetches.length;
    respond = (url) =>
      url === "https://example.com/"
        ? htmlResponse('<footer><a href="/legal/terms-of-service">Terms of Service</a></footer>')
        : htmlResponse(`<html><head><title>Terms of Service</title></head><body><main><h1>Terms of Service</h1><p>${SITE_TERMS_TEXT}</p></main></body></html>`);
    const discovered = await discover("document-one", { language: "en" });
    assert.deepEqual(discovered, {
      ok: true,
      found: { terms: { url: "https://example.com/legal/terms-of-service", via: "home" } },
      complete: true
    });
    assert.deepEqual(
      fetches.slice(discoveryFetches).map((entry) => entry.url),
      ["https://example.com/", "https://example.com/legal/terms-of-service"]
    );
    const discoverFromContent = sendUnkeptRuntimeMessage(
      onMessage,
      { type: "DISCOVER_SITE_DOCUMENTS", tabId: 7, documentId: "document-one", kinds: ["terms"] },
      { id: "runtime-test-extension", tab: { id: 7, url: mock.tabs.get(7).url }, frameId: 0, documentId: "document-one", documentLifecycle: "active", url: mock.tabs.get(7).url }
    );
    assert.equal(discoverFromContent.response.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const SAVED_TAB = { id: 15, url: "https://saved.example.com/inbox", documentId: "document-saved" };
// A product page the worker saved as it saves one: its address and its
// requests reduced once, as Chrome reported them.
const SAVED_PRODUCT_TAB = {
  id: 19,
  url: "https://store.example.com/products/12345?color=red",
  documentId: "document-saved-product"
};
const TRACKER_SCRIPTS = Object.freeze([
  "https://www.google-analytics.com/analytics.js",
  "https://connect.facebook.net/en_US/fbevents.js"
]);

function seedSavedObservation(mock, { id, url, documentId }, saved = {}) {
  const savedAt = Date.now();
  mock.tabs.set(id, { id, status: "complete", url });
  mock.frames.set(id, [{ frameId: 0, parentFrameId: -1, documentId, url }]);
  const navigationKey = saved.navigationKey || `${new URL(url).origin}/inbox`;
  const session = {
    generation: 3,
    documentId,
    origin: new URL(url).origin,
    navigationKey,
    documentFingerprint: documentUrlFingerprint(url),
    startedAt: savedAt - 5_000,
    lastSeenAt: savedAt - 1_000
  };
  const index = mock.sessionData.observationSessionStateV1 || {
    version: 4,
    layout: "per-tab-v1",
    savedAt,
    tabs: {}
  };
  index.tabs[id] = { key: `observationSessionTabV4:${id}`, session };
  mock.sessionData.observationSessionStateV1 = index;
  mock.sessionData[`observationSessionTabV4:${id}`] = {
    session,
    requests: saved.requests || [
      { url: "https://pixel.tracker.example/:segment", host: "pixel.tracker.example", path: "/:segment", method: "GET", type: "image", timeStamp: savedAt - 2_000, queryKeys: [], bodyKeys: [] }
    ],
    cookies: [],
    snapshots: [],
    frameDocuments: [[0, documentId]],
    riskIndicator: { level: "medium", source: "popup-page", url: navigationKey, updatedAt: savedAt - 1_500 }
  };
}

function seedSavedProductObservation(mock) {
  const { id, url } = SAVED_PRODUCT_TAB;
  const savedAt = Date.now();
  const saved = (details) => ({ ...sanitizeRequestDetails({ tabId: id, method: "GET", ...details }), timeStamp: savedAt - 3_000 });
  seedSavedObservation(mock, SAVED_PRODUCT_TAB, {
    navigationKey: sanitizeNetworkUrl(url).url,
    requests: [
      saved({ type: "main_frame", url }),
      ...TRACKER_SCRIPTS.map((script) => saved({ type: "script", url: script }))
    ]
  });
}

// One worker for the badge and language tests: every query-string copy of
// background.js counts as a separate file in the coverage totals.
let sharedWorker = null;
async function sharedBackground() {
  if (!sharedWorker) {
    const mock = createChromeMock();
    // Chrome itself is in Korean; the language tests pick English inside unveily.
    mock.chrome.i18n.getUILanguage = () => "ko";
    mock.chrome.i18n.getMessage = (key) => ({ companionHighRisk: "높은 위험", companionUnknown: "알 수 없음" })[key] || "";
    mock.notifications = [];
    mock.chrome.notifications.create = async (id, options) => {
      mock.notifications.push({ id, ...options });
    };
    mock.localData.observationSettings = { enabled: true, excludedOrigins: [] };
    mock.localData.companionOverlayEnabled = true;
    // A tab this worker saw before it was stopped, as it saved it.
    seedSavedObservation(mock, SAVED_TAB);
    seedSavedProductObservation(mock);
    globalThis.chrome = mock.chrome;
    await import(`../src/background.js?shared-test=${Date.now()}`);
    await flushBackgroundWork();
    sharedWorker = { mock, onMessage: mock.channels.message.listeners[0] };
  }
  globalThis.chrome = sharedWorker.mock.chrome;
  return sharedWorker;
}

test("the toolbar badge shows one word and colour per verdict level, and nothing before one", async () => {
  const { mock, onMessage } = await sharedBackground();
  const url = mock.tabs.get(7).url;
  const scores = { low: 15, medium: 50, high: 85, unknown: null };
  for (const [level, text, color] of [
    ["low", "OK", "#039855"],
    ["medium", "!", "#dc6803"],
    ["high", "!!", "#d92d20"],
    ["unknown", "?", "#667085"]
  ]) {
    mock.badges.length = 0;
    const response = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId: 7,
      indicator: {
        level,
        score: scores[level],
        source: "popup-page",
        url,
        documentFingerprint: documentUrlFingerprint(url),
        documentId: "document-one"
      }
    });
    assert.equal(response.ok, true, JSON.stringify(response));
    // The first indicator starts this tab's observation: the fresh
    // navigation has no verdict yet, so its badge is empty, not "?". The
    // last two calls are the verdict's.
    assert.deepEqual(mock.badges.slice(-2), [
      { tabId: 7, text },
      { tabId: 7, color }
    ], level);
    for (const earlier of mock.badges.slice(0, -2)) assert.equal(earlier.text, "", level);
    // The page badge is on in this worker: the toolbar shows the shield logo
    // next to the words, and its plain name.
    assert.deepEqual(mock.lastIcon(7), LOGO_ICON_PATHS, level);
    assert.equal(mock.lastTitle(7), "unveily", level);
  }
});

// The toolbar shows the result in one place at a time: the shield logo with
// words while the page badge is on, the mascot (no words) while it is off.
test("turning the page badge off or on switches the toolbar between the mascot and the logo at once", async () => {
  const { mock, onMessage } = await sharedBackground();
  const url = mock.tabs.get(7).url;
  const publish = (level, score) =>
    sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId: 7,
      indicator: { level, score, source: "popup-page", url, documentFingerprint: documentUrlFingerprint(url), documentId: "document-one" }
    });
  try {
    assert.equal((await publish("medium", 50)).ok, true);
    assert.equal(mock.lastBadgeText(7), "!");
    assert.deepEqual(mock.lastIcon(7), LOGO_ICON_PATHS);

    const off = await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: false });
    assert.deepEqual(off, { ok: true, enabled: false });
    await flushBackgroundWork();
    assert.equal(mock.lastBadgeText(7), "", "no words on the mascot");
    assert.deepEqual(mock.lastIcon(7), framePaths("medium", 9), "the held frame: switching modes is not a new level");
    assert.match(mock.lastTitle(7), /unveily/);
    assert.notEqual(mock.lastTitle(7), "unveily", "the title says the level");
    // A tab with no answer keeps the default icon while the badge is off.
    assert.deepEqual(mock.lastIcon(15), framePaths("medium", 9), "the resumed tab's saved answer shows as the mascot");

    // A new level on a background tab paints its last frame at once.
    mock.icons.length = 0;
    assert.equal((await publish("high", 85)).ok, true);
    await flushBackgroundWork();
    assert.deepEqual(mock.icons.filter((entry) => entry.tabId === 7).map((entry) => entry.path), [framePaths("high", 9)]);

    // A tab navigating to a new page has no answer: the default icon.
    const nextUrl = "https://example.com/next";
    mock.tabs.get(7).url = nextUrl;
    mock.frames.set(7, [{ frameId: 0, parentFrameId: -1, documentId: "document-next", url: nextUrl }]);
    for (const listener of mock.channels.committed.listeners) {
      listener({ tabId: 7, frameId: 0, documentId: "document-next", documentLifecycle: "active", url: nextUrl, timeStamp: Date.now() });
    }
    await flushBackgroundWork();
    assert.deepEqual(mock.lastIcon(7), DEFAULT_ICON_PATHS);
    assert.equal(mock.lastBadgeText(7), "");

    const on = await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true });
    assert.deepEqual(on, { ok: true, enabled: true });
    await flushBackgroundWork();
    assert.deepEqual(mock.lastIcon(7), LOGO_ICON_PATHS, "the badge is on for this page: the logo, even with no answer yet");
    assert.equal(mock.lastTitle(7), "unveily");
    assert.deepEqual(mock.lastIcon(15), LOGO_ICON_PATHS);
    assert.equal(mock.lastBadgeText(15), "!", "the saved answer's word comes back with the logo");
  } finally {
    mock.tabs.get(7).url = url;
    mock.frames.set(7, [{ frameId: 0, parentFrameId: -1, documentId: "document-one", url }]);
    for (const listener of mock.channels.committed.listeners) {
      listener({ tabId: 7, frameId: 0, documentId: "document-one", documentLifecycle: "active", url, timeStamp: Date.now() });
    }
    await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true });
    await flushBackgroundWork();
  }
});

// Chrome resets a tab's icon, title and badge only for a new top-level
// document; a subframe or a page prerendered in the background must not
// repaint the toolbar. Seen in Chrome 158: a prerender commits as frame 5
// with documentLifecycle "prerender", and its activation then commits as
// frame 0, "active" (when Chrome resets the tab's action state).
test("only a new top-level document resets the toolbar; a subframe or a prerender does not, its activation does", async () => {
  const { mock, onMessage } = await sharedBackground();
  const url = mock.tabs.get(7).url;
  const commit = (details) => {
    for (const listener of mock.channels.committed.listeners) listener({ tabId: 7, timeStamp: Date.now(), ...details });
  };
  const counts = () => ["icons", "badges", "titles"].map((name) => mock[name].filter((entry) => entry.tabId === 7).length);
  try {
    const verdict = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId: 7,
      indicator: { level: "medium", score: 50, source: "popup-page", url, documentFingerprint: documentUrlFingerprint(url), documentId: "document-one" }
    });
    assert.equal(verdict.ok, true, JSON.stringify(verdict));
    await flushBackgroundWork();
    assert.equal(mock.lastBadgeText(7), "!");
    const before = counts();

    commit({ frameId: 3, documentId: "document-frame", documentLifecycle: "active", url: "https://ads.example.net/frame" });
    commit({ frameId: 5, documentId: "document-prerender", documentLifecycle: "prerender", url: "https://example.com/next" });
    commit({ frameId: 0, documentId: "document-prerender-0", documentLifecycle: "prerender", url: "https://example.com/next" });
    await flushBackgroundWork();
    assert.deepEqual(counts(), before, "no icon, badge or title call for a subframe or a prerender");
    assert.equal(mock.lastBadgeText(7), "!");

    // The prerendered page is shown: a top-level commit, so the toolbar is
    // repainted for the new page (the logo, no answer yet).
    const nextUrl = "https://example.com/next";
    mock.tabs.get(7).url = nextUrl;
    mock.frames.set(7, [{ frameId: 0, parentFrameId: -1, documentId: "document-prerender", url: nextUrl }]);
    commit({ frameId: 0, documentId: "document-prerender", documentLifecycle: "active", url: nextUrl });
    await flushBackgroundWork();
    assert.equal(mock.lastBadgeText(7), "");
    assert.deepEqual(mock.lastIcon(7), LOGO_ICON_PATHS);
    assert.equal(mock.lastTitle(7), "unveily");
  } finally {
    mock.tabs.get(7).url = url;
    mock.frames.set(7, [{ frameId: 0, parentFrameId: -1, documentId: "document-one", url }]);
    commit({ frameId: 0, documentId: "document-one", documentLifecycle: "active", url });
    await flushBackgroundWork();
  }
});

test("the mascot moves only on the tab in front and only when the system allows motion", async () => {
  const { mock, onMessage } = await sharedBackground();
  const url = mock.tabs.get(7).url;
  const publish = (level, score) =>
    sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId: 7,
      indicator: { level, score, source: "popup-page", url, documentFingerprint: documentUrlFingerprint(url), documentId: "document-one" }
    });
  const setStored = (key, value) => {
    mock.localData[key] = value;
    for (const listener of mock.chrome.storage.onChanged.listeners) listener({ [key]: { newValue: value } }, "local");
  };
  try {
    setStored("companionOverlayEnabled", false);
    mock.tabs.get(7).active = true;
    assert.equal((await publish("low", 15)).ok, true);
    await flushBackgroundWork();
    mock.icons.length = 0;
    assert.equal((await publish("high", 85)).ok, true);
    await flushBackgroundWork();
    assert.deepEqual(mock.icons.filter((entry) => entry.tabId === 7).map((entry) => entry.path), [framePaths("high", 0)]);
    await new Promise((resolve) => setTimeout(resolve, 1_150));
    assert.deepEqual(
      mock.icons.filter((entry) => entry.tabId === 7).map((entry) => entry.path),
      Array.from({ length: 10 }, (_, index) => framePaths("high", index))
    );

    // The popup or settings recorded "reduce motion": the last frame only.
    setStored("prefersReducedMotion", true);
    mock.icons.length = 0;
    assert.equal((await publish("medium", 50)).ok, true);
    await flushBackgroundWork();
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.deepEqual(mock.icons.filter((entry) => entry.tabId === 7).map((entry) => entry.path), [framePaths("medium", 9)]);
  } finally {
    setStored("prefersReducedMotion", false);
    delete mock.tabs.get(7).active;
    setStored("companionOverlayEnabled", true);
    await flushBackgroundWork();
  }
});

// The page badge asks for its mascot picture; the worker answers from the
// packaged file, only to this extension's content script, only while the
// page badge is on for that page.
test("the worker answers the page badge's picture request with the packaged WebP as a data URL", async () => {
  const { mock, onMessage } = await sharedBackground();
  const tab = mock.tabs.get(7);
  const contentSender = { id: "runtime-test-extension", tab: { ...tab }, frameId: 0, documentId: "document-one", documentLifecycle: "active", url: tab.url };
  const originalFetch = globalThis.fetch;
  const reads = [];
  globalThis.fetch = async (url) => {
    reads.push(String(url));
    const path = String(url).replace("chrome-extension://runtime-test-extension/", "");
    return new Response(await readFile(new URL(`../${path}`, import.meta.url)), { status: 200 });
  };
  try {
    const answer = await sendRuntimeMessageFromSender(onMessage, { type: "GET_MASCOT_IMAGE", state: "high" }, contentSender);
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 200));
    assert.equal(answer.state, "high");
    assert.match(answer.dataUrl, /^data:image\/webp;base64,/);
    assert.deepEqual(
      Buffer.from(answer.dataUrl.slice("data:image/webp;base64,".length), "base64"),
      await readFile(new URL("../src/brand/page/high.webp", import.meta.url))
    );
    assert.deepEqual(reads, ["chrome-extension://runtime-test-extension/src/brand/page/high.webp"]);
    await sendRuntimeMessageFromSender(onMessage, { type: "GET_MASCOT_IMAGE", state: "high" }, contentSender);
    assert.equal(reads.length, 1, "kept in memory");

    // Refused: a name that is not a picture, the popup asking, or a page
    // where the badge is off.
    const invalid = await sendRuntimeMessageFromSender(onMessage, { type: "GET_MASCOT_IMAGE", state: "../popup/high" }, contentSender);
    assert.equal(invalid.ok, false);
    const fromPopup = await sendRuntimeMessage(onMessage, { type: "GET_MASCOT_IMAGE", state: "low" });
    assert.equal(fromPopup.ok, false);
    await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: false });
    const off = await sendRuntimeMessageFromSender(onMessage, { type: "GET_MASCOT_IMAGE", state: "low" }, contentSender);
    assert.equal(off.ok, false);
    assert.equal(off.dataUrl, undefined);
    await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true });
    // A site the user left out never shows the badge, so it gets no picture.
    const settings = (value) => {
      mock.localData.observationSettings = value;
      for (const listener of mock.chrome.storage.onChanged.listeners) listener({ observationSettings: { newValue: value } }, "local");
    };
    settings({ enabled: true, excludedOrigins: [new URL(tab.url).origin] });
    await flushBackgroundWork();
    const leftOut = await sendRuntimeMessageFromSender(onMessage, { type: "GET_MASCOT_IMAGE", state: "medium" }, contentSender);
    assert.equal(leftOut.ok, false);
    assert.equal(leftOut.dataUrl, undefined);
    settings({ enabled: true, excludedOrigins: [] });
    await flushBackgroundWork();
    assert.equal(reads.length, 1, "nothing is read for a refused request");
    const back = await sendRuntimeMessageFromSender(onMessage, { type: "GET_MASCOT_IMAGE", state: "medium" }, contentSender);
    assert.equal(back.ok, true, "let back in, it gets its picture again");
  } finally {
    globalThis.fetch = originalFetch;
    await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true });
  }
});

function changeLanguage(mock, locale) {
  for (const listener of mock.chrome.storage.onChanged.listeners) {
    listener({ uiLocaleOverride: { newValue: locale } }, "local");
  }
}

test("background language: the badge labels, notifications and old saved documents follow the chosen language and today's rules", async () => {
  const { mock, onMessage } = await sharedBackground();
  const notifications = mock.notifications;
  const url = mock.tabs.get(7).url;

  try {
    // The on-page badge: labels come from the worker in the chosen language.
    mock.tabMessages.length = 0;
    changeLanguage(mock, "en");
    await flushBackgroundWork();
    await flushBackgroundWork();
    const englishBroadcast = mock.tabMessages.find(
      (entry) => entry.tabId === 7 && entry.message.type === "COMPANION_OVERLAY_VISIBILITY"
    );
    assert.ok(englishBroadcast, "a language change re-sends the badge text to open pages");
    assert.deepEqual(Object.keys(englishBroadcast.message.labels).sort(), ["ariaLabel", "levelText", "title"]);
    assert.doesNotMatch(JSON.stringify(englishBroadcast.message.labels), /[가-힣]/);

    const published = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId: 7,
      indicator: {
        level: "high",
        score: 84,
        source: "popup-page",
        url,
        documentFingerprint: documentUrlFingerprint(url),
        documentId: "document-one"
      }
    });
    assert.equal(published.ok, true, JSON.stringify(published));
    await flushBackgroundWork();
    const stateMessage = mock.tabMessages.findLast(
      (entry) => entry.tabId === 7 && entry.message.type === "COMPANION_OVERLAY_STATE"
    );
    assert.equal(stateMessage.message.state.score, 84);
    assert.match(stateMessage.message.labels.ariaLabel, /High/);
    assert.doesNotMatch(stateMessage.message.labels.ariaLabel, /84|\/100/, "no score is spoken (R29)");
    assert.doesNotMatch(stateMessage.message.labels.ariaLabel, /[가-힣]/);
    // Labels carry words only: nothing that identifies the page.
    assert.doesNotMatch(Object.values(stateMessage.message.labels).join(" "), /https?:|example|document/i);

    const englishState = await readCompanionState(mock, onMessage, 7);
    assert.equal(englishState.ok, true);
    assert.match(englishState.labels.ariaLabel, /High/);

    mock.tabMessages.length = 0;
    changeLanguage(mock, "ko");
    await flushBackgroundWork();
    await flushBackgroundWork();
    const koreanBroadcast = mock.tabMessages.find(
      (entry) => entry.tabId === 7 && entry.message.type === "COMPANION_OVERLAY_VISIBILITY"
    );
    assert.match(koreanBroadcast.message.labels.ariaLabel, /높음/);
    assert.doesNotMatch(koreanBroadcast.message.labels.ariaLabel, /84|\/100/);

    // Saved documents: a new risk is named in words, in the chosen language.
    changeLanguage(mock, "en");
    await flushBackgroundWork();
    const savedText = ["Privacy Policy", "We collect your email address to provide the service.", "We keep it for 30 days."].join("\n");
    const changedText = ["Privacy Policy", "We collect your email address to provide the service.", "We use your activity to personalize the ads you see."].join("\n");
    const currentUrl = "https://example.com/privacy-current";
    const oldUrl = "https://example.com/privacy-old-rules";
    const current = await createPolicySnapshot({
      title: "Privacy",
      url: currentUrl,
      text: savedText,
      policyAnalysis: analyzePolicy(savedText)
    });
    // Saved by an earlier version: old rule ids and no rules version.
    const old = await createPolicySnapshot({
      title: "Privacy",
      url: oldUrl,
      text: savedText,
      policyAnalysis: analyzePolicy(savedText)
    });
    delete old.rulesVersion;
    old.riskSummary.riskIds = ["broad_data_sharing", "children", "policy_change"];
    mock.localData[POLICY_SNAPSHOTS_KEY] = { [current.key]: current, [old.key]: old };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(changedText, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    let result;
    try {
      result = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.checked, 2);
    assert.equal(result.failed, 0);

    assert.equal(notifications.length, 1, JSON.stringify(notifications));
    assert.equal(notifications[0].title, "A privacy policy you saved has changed");
    assert.match(notifications[0].message, /personalized/i);
    assert.doesNotMatch(`${notifications[0].title} ${notifications[0].message}`, /behavioral_ads|[가-힣]/);

    // Ruling R8: the old-rules snapshot is re-baselined without an alert and
    // its check counts as a normal success.
    const rebaselined = mock.localData[POLICY_SNAPSHOTS_KEY][old.key];
    assert.equal(rebaselined.rulesVersion, POLICY_RULES_VERSION);
    assert.deepEqual(rebaselined.riskSummary.riskIds, ["behavioral_ads"]);
    assert.notEqual(rebaselined.capturedAt, old.capturedAt);
    const oldResult = result.results.find((entry) => entry.snapshotKey === old.key);
    assert.equal(oldResult.ok, true);
    assert.equal(oldResult.changed, false);
    assert.equal(oldResult.notified, false);
    assert.equal(oldResult.rebaselined, true);
    const health = mock.localData[POLICY_CHECK_HEALTH_KEY][old.key];
    assert.equal(health.consecutiveFailures, 0);
    assert.equal(health.lastSuccessAt, health.lastAttemptAt);
    // The current-rules snapshot is still compared against what the user saved.
    assert.equal(mock.localData[POLICY_SNAPSHOTS_KEY][current.key].capturedAt, current.capturedAt);
  } finally {
    changeLanguage(mock, "auto");
    await flushBackgroundWork();
  }
});

// Important 2 (final review): terms named only by their title are terms in
// the background too, for the automatic page scan and for watched documents.
const TERMS_BASE_LINES = [
  "Conditions of Use",
  "Welcome to Example Store. Please read these conditions carefully before using our services.",
  "By using Example Store services, you agree to be bound by the following conditions.",
  "Our privacy notice explains how we collect and use your personal information when you use our services.",
  "You are responsible for maintaining the confidentiality of your account and password.",
  "You may close your account at any time from your account settings.",
  "We will give you 30 days notice before changes to these conditions take effect."
];
const TERMS_ARBITRATION_LINES = [
  "Any dispute or claim relating in any way to your use of our services will be resolved by binding arbitration, rather than in court.",
  "You agree that any dispute resolution proceedings will be conducted only on an individual basis and not in a class, consolidated or representative action."
];

function addTab(mock, tabId, url, documentId, title) {
  mock.tabs.set(tabId, { id: tabId, status: "complete", url, title });
  mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url }]);
}

test("the automatic page scan reads a terms page named only by its title as terms", async () => {
  const { mock, onMessage } = await sharedBackground();
  const url = "https://shop.example.com/conditions-of-use";
  addTab(mock, 8, url, "document-terms-scan", "Conditions of Use");
  const text = [...TERMS_BASE_LINES.slice(1), ...TERMS_ARBITRATION_LINES].join("\n");
  assert.equal(analyzePolicy(text).kind, "privacy", "the text alone does not say it is terms");

  mock.badges.length = 0;
  const scan = await sendRuntimeMessageFromSender(
    onMessage,
    { type: "PAGE_RISK_SCAN", policyLike: true, policyConfidence: 0.8, textLength: text.length, text },
    {
      id: "runtime-test-extension",
      frameId: 0,
      documentId: "document-terms-scan",
      documentLifecycle: "active",
      url,
      tab: { id: 8, url, title: "Conditions of Use" }
    }
  );
  assert.equal(scan.ok, true, JSON.stringify(scan));
  assert.equal(scan.indicator.level, "high", "binding arbitration with a class waiver is high in terms");
  assert.deepEqual(mock.badges.filter((badge) => badge.tabId === 8 && "text" in badge).at(-1), { tabId: 8, text: "!!" });

  // A very long title is cut like other page strings and still names the kind.
  const longTitle = `Conditions of Use ${"x".repeat(5_000)}`;
  const longScan = await sendRuntimeMessageFromSender(
    onMessage,
    { type: "PAGE_RISK_SCAN", policyLike: true, policyConfidence: 0.8, textLength: text.length + 1, text: `${text} ` },
    {
      id: "runtime-test-extension",
      frameId: 0,
      documentId: "document-terms-scan",
      documentLifecycle: "active",
      url,
      tab: { id: 8, url, title: longTitle }
    }
  );
  assert.equal(longScan.indicator.level, "high");
});

test("a watched terms document is saved as terms and a new hostile clause notifies as a new terms risk", async () => {
  const { mock, onMessage } = await sharedBackground();
  const notifications = mock.notifications;
  const url = "https://shop.example.com/conditions";
  addTab(mock, 9, url, "document-terms-watch", "Conditions of Use");
  const plain = (lines) => new Response(lines.join("\n"), { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  const originalFetch = globalThis.fetch;
  changeLanguage(mock, "en");
  await flushBackgroundWork();
  try {
    // Saved from the popup: plain text has no <title>, so the popup's title names it.
    globalThis.fetch = async () => plain(TERMS_BASE_LINES.slice(1));
    const saved = await sendRuntimeMessage(onMessage, {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 9,
      documentId: "document-terms-watch",
      policyUrl: url,
      title: "Conditions of Use"
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.snapshot.kind, "terms");
    assert.deepEqual(saved.snapshot.riskSummary.riskIds, []);
    // Only this document is checked.
    mock.localData[POLICY_SNAPSHOTS_KEY] = { [url]: mock.localData[POLICY_SNAPSHOTS_KEY][url] };

    notifications.length = 0;
    globalThis.fetch = async () => plain([...TERMS_BASE_LINES.slice(1), ...TERMS_ARBITRATION_LINES]);
    const result = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.notified, 1, JSON.stringify(result));
    assert.equal(notifications.length, 1, JSON.stringify(notifications));
    assert.equal(notifications[0].title, "Terms you saved have changed");
    assert.match(notifications[0].message, /Newly added: .*Arbitration instead of court/);
    assert.doesNotMatch(notifications[0].message, /privacy/i);

    // A fetched page's own <title> names it when it has one.
    const htmlUrl = "https://shop.example.com/conditions-html";
    addTab(mock, 10, htmlUrl, "document-terms-html", "Example Store");
    const html = (lines) =>
      new Response(`<html><head><title>Conditions of Use</title></head><body><main>${lines.map((line) => `<p>${line}</p>`).join("")}</main></body></html>`, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    globalThis.fetch = async () => html(TERMS_BASE_LINES.slice(1));
    const savedHtml = await sendRuntimeMessage(onMessage, {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 10,
      documentId: "document-terms-html",
      policyUrl: htmlUrl,
      title: "Example Store"
    });
    assert.equal(savedHtml.ok, true, JSON.stringify(savedHtml));
    assert.equal(savedHtml.snapshot.kind, "terms");
    mock.localData[POLICY_SNAPSHOTS_KEY] = { [htmlUrl]: mock.localData[POLICY_SNAPSHOTS_KEY][htmlUrl] };
    notifications.length = 0;
    globalThis.fetch = async () => html([...TERMS_BASE_LINES.slice(1), ...TERMS_ARBITRATION_LINES]);
    const htmlResult = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    assert.equal(htmlResult.notified, 1, JSON.stringify(htmlResult));
    assert.equal(notifications[0].title, "Terms you saved have changed");
  } finally {
    globalThis.fetch = originalFetch;
    delete mock.localData[POLICY_SNAPSHOTS_KEY];
    changeLanguage(mock, "auto");
    await flushBackgroundWork();
  }
});

// Important 3: the same text read by tuned rules yields other risks and
// sections. The baseline is replaced without a notification and keeps the
// kind the user saved it as.
test("a watched document whose unchanged text is read differently today is re-baselined silently", async () => {
  const { mock, onMessage } = await sharedBackground();
  const notifications = mock.notifications;
  const url = "https://shop.example.com/conditions-tuned";
  const text = [...TERMS_BASE_LINES.slice(1), ...TERMS_ARBITRATION_LINES].join("\n");
  const before = await createPolicySnapshot({
    title: "Conditions of Use",
    url,
    text,
    policyAnalysis: analyzePolicy(text, { title: "Conditions of Use" })
  });
  assert.equal(before.kind, "terms");
  // As older rules read it: another risk and another section excerpt.
  before.riskSummary.riskIds = ["terms_change_without_notice"];
  before.policySections = before.policySections.map((section, index) => (index === 0 ? { ...section, hash: "0".repeat(64), legacyHash: "0".repeat(16) } : section));
  mock.localData[POLICY_SNAPSHOTS_KEY] = { [url]: before };
  notifications.length = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  try {
    const result = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    assert.equal(result.ok, true, JSON.stringify(result));
    const entry = result.results.find((item) => item.snapshotKey === url);
    assert.equal(entry.ok, true);
    assert.equal(entry.changed, false);
    assert.equal(entry.notified, false);
    assert.equal(entry.rebaselined, true);
    assert.equal(notifications.length, 0, JSON.stringify(notifications));
    const replaced = mock.localData[POLICY_SNAPSHOTS_KEY][url];
    assert.equal(replaced.kind, "terms");
    assert.deepEqual(replaced.riskSummary.riskIds, ["forced_arbitration"]);
    assert.equal(replaced.textHash, before.textHash);
    assert.equal(mock.localData[POLICY_CHECK_HEALTH_KEY][url].consecutiveFailures, 0);

    // Checked again: nothing to report.
    const again = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    const second = again.results.find((item) => item.snapshotKey === url);
    assert.equal(second.changed, false);
    assert.equal(second.rebaselined, undefined);
    assert.equal(notifications.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    delete mock.localData[POLICY_SNAPSHOTS_KEY];
  }
});

// Ruling R39: a site cannot switch a watched document's rules, or hide a
// change, by renaming it. The kind the user saved is the kind it is read as.
test("a watched document keeps the kind it was saved as when its title changes", async () => {
  const { mock, onMessage } = await sharedBackground();
  const notifications = mock.notifications;
  const url = "https://shop.example.com/conditions-renamed";
  const html = (title, lines) =>
    new Response(`<html><head><title>${title}</title></head><body><main>${lines.map((line) => `<p>${line}</p>`).join("")}</main></body></html>`, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" }
    });
  const base = TERMS_BASE_LINES.slice(1);
  addTab(mock, 11, url, "document-terms-renamed", "Conditions of Use");
  const originalFetch = globalThis.fetch;
  changeLanguage(mock, "en");
  await flushBackgroundWork();
  try {
    globalThis.fetch = async () => html("Conditions of Use", base);
    const saved = await sendRuntimeMessage(onMessage, {
      type: "SAVE_MONITORED_POLICY_SNAPSHOT",
      tabId: 11,
      documentId: "document-terms-renamed",
      policyUrl: url,
      title: "Conditions of Use"
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.snapshot.kind, "terms");
    mock.localData[POLICY_SNAPSHOTS_KEY] = { [url]: mock.localData[POLICY_SNAPSHOTS_KEY][url] };
    const baseline = mock.localData[POLICY_SNAPSHOTS_KEY][url];
    notifications.length = 0;

    // Only the title changes: nothing to report, the stored kind stays.
    globalThis.fetch = async () => html("Privacy Policy", base);
    const renamed = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    const renamedEntry = renamed.results.find((item) => item.snapshotKey === url);
    assert.equal(renamedEntry.ok, true, JSON.stringify(renamed));
    assert.equal(renamedEntry.changed, false);
    assert.equal(renamedEntry.rebaselined, undefined);
    assert.equal(notifications.length, 0, JSON.stringify(notifications));
    assert.equal(mock.localData[POLICY_SNAPSHOTS_KEY][url].kind, "terms");
    assert.equal(mock.localData[POLICY_SNAPSHOTS_KEY][url].capturedAt, baseline.capturedAt);

    // Renamed and given a hostile clause: still read and notified as terms.
    globalThis.fetch = async () => html("Privacy Policy", [...base, ...TERMS_ARBITRATION_LINES]);
    const hostile = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    assert.equal(hostile.notified, 1, JSON.stringify(hostile));
    assert.equal(notifications[0].title, "Terms you saved have changed");
    assert.match(notifications[0].message, /Arbitration instead of court/);
    assert.equal(mock.localData[POLICY_SNAPSHOTS_KEY][url].kind, "terms");
  } finally {
    globalThis.fetch = originalFetch;
    delete mock.localData[POLICY_SNAPSHOTS_KEY];
    changeLanguage(mock, "auto");
    await flushBackgroundWork();
  }
});

// Coverage headroom (final review g): behaviours of the shared worker that no
// other test drives through background.js itself.
test("saved-document checks record each failure by kind, the alarm checks only documents that are due, and a notification opens its document", async () => {
  await savedDocumentChecksFlow(await sharedBackground());
});

async function savedDocumentChecksFlow({ mock, onMessage }) {
  const text = "Privacy Policy. We collect your email address to provide the service. We keep it for 30 days. You can access or delete your data at any time.";
  const urls = {
    timeout: "https://docs.example.net/timeout",
    redirect: "https://docs.example.net/redirect",
    content_type: "https://docs.example.net/stylesheet",
    http_status: "https://docs.example.net/missing",
    network: "https://docs.example.net/offline",
    not_policy: "https://docs.example.net/not-a-policy",
    ok: "https://docs.example.net/privacy"
  };
  const snapshots = {};
  for (const url of Object.values(urls)) {
    snapshots[url] = await createPolicySnapshot({ title: "Privacy", url, text, policyAnalysis: analyzePolicy(text) });
  }
  mock.localData[POLICY_SNAPSHOTS_KEY] = snapshots;
  delete mock.localData[POLICY_CHECK_HEALTH_KEY];
  const fetched = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetched.push(url);
    switch (url) {
      case urls.timeout:
        throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
      case urls.redirect:
        return new Response("", { status: 301, headers: { location: "https://elsewhere.example/" } });
      case urls.content_type:
        return new Response("body { color: red }", { status: 200, headers: { "content-type": "text/css" } });
      case urls.http_status:
        return new Response("Not found", { status: 404, headers: { "content-type": "text/html" } });
      case urls.network:
        throw new TypeError("Failed to fetch");
      case urls.not_policy:
        return new Response("Today's weather is sunny with a light breeze.", { status: 200, headers: { "content-type": "text/plain" } });
      default:
        return new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  };
  try {
    const result = await sendRuntimeMessage(onMessage, { type: "CHECK_SAVED_POLICIES_NOW" });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.checked, 7);
    assert.equal(result.failed, 6);
    const health = mock.localData[POLICY_CHECK_HEALTH_KEY];
    for (const [category, url] of Object.entries(urls)) {
      if (category === "ok") {
        assert.equal(health[url].consecutiveFailures, 0, url);
        assert.equal(health[url].lastSuccessAt, health[url].lastAttemptAt);
      } else {
        assert.equal(health[url].errorCategory, category, url);
        assert.equal(health[url].consecutiveFailures, 1, url);
        assert.equal(health[url].lastSuccessAt, "");
      }
    }
    // Health keeps categories and times only: no bodies, no addresses beyond its keys.
    assert.doesNotMatch(JSON.stringify(Object.values(health)), /docs\.example|weather|color: red|Not found/);

    // The six-hour alarm: every document was just attempted, so none is due.
    fetched.length = 0;
    for (const listener of mock.chrome.alarms.onAlarm.listeners) listener({ name: "policy-snapshot-check" });
    for (let index = 0; index < 20; index += 1) await flushBackgroundWork();
    assert.deepEqual(fetched, []);
    // One document last tried seven hours ago is due again; the others are not.
    health[urls.network].lastAttemptAt = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    for (const listener of mock.chrome.alarms.onAlarm.listeners) listener({ name: "policy-snapshot-check" });
    await mock.waitForLocalData((data) => data[POLICY_CHECK_HEALTH_KEY]?.[urls.network]?.consecutiveFailures === 2);
    assert.deepEqual(fetched, [urls.network]);

    // A change notification opens the document it is about, by its address.
    const created = [];
    const originalCreate = mock.chrome.tabs.create;
    mock.chrome.tabs.create = async (details) => {
      created.push(details);
      return {};
    };
    try {
      for (const listener of mock.chrome.notifications.onClicked.listeners) listener(`policy-change:${hashText(urls.ok)}`);
      for (const listener of mock.chrome.notifications.onClicked.listeners) listener("policy-change:unknown-token");
      for (const listener of mock.chrome.notifications.onClicked.listeners) listener("another-extension-notification");
      for (let index = 0; index < 10; index += 1) await flushBackgroundWork();
      assert.deepEqual(created, [{ url: urls.ok }]);

      // Installing opens the welcome page once; an update opens nothing.
      for (const listener of mock.chrome.runtime.onInstalled.listeners) listener({ reason: "update" });
      for (const listener of mock.chrome.runtime.onInstalled.listeners) listener({ reason: "install" });
      await flushBackgroundWork();
      assert.deepEqual(created.slice(1), [{ url: "chrome-extension://runtime-test-extension/src/welcome.html" }]);
    } finally {
      mock.chrome.tabs.create = originalCreate;
    }
  } finally {
    globalThis.fetch = originalFetch;
    delete mock.localData[POLICY_SNAPSHOTS_KEY];
    delete mock.localData[POLICY_CHECK_HEALTH_KEY];
  }
}

test("a visit watched by the shared worker keeps no values, saves a baseline, and is forgotten when its site is left out or its tab closes", async () => {
  await watchedVisitFlow(await sharedBackground(), 12);
});

async function watchedVisitFlow({ mock, onMessage }, tabId) {
  const pageUrl = "https://news.example.org/story/2026?ref=front&session=abc123";
  addTab(mock, tabId, pageUrl, "document-visit", "A story");
  const beforeRequest = mock.channels.beforeRequest.listeners[0];
  const cookieChanged = mock.chrome.cookies.onChanged.listeners[0];
  const originalGetAll = mock.chrome.cookies.getAll;
  const gaCookie = { name: "_ga", value: "GA1.2.987654.321", domain: ".news.example.org", path: "/", secure: true, sameSite: "lax", httpOnly: false, session: false, hostOnly: false, storeId: "0" };
  mock.chrome.cookies.getAll = async (details) => (details?.url ? [{ ...gaCookie }] : []);
  const activity = () => sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
  try {
    // The page loads as in Chrome: its request, its commit, then what it loads.
    const at = Date.now();
    const request = (details) => beforeRequest({ tabId, frameId: 0, documentId: "document-visit", method: "GET", timeStamp: at, ...details });
    request({ type: "main_frame", url: pageUrl });
    for (const listener of mock.channels.committed.listeners) {
      listener({ tabId, frameId: 0, documentId: "document-visit", documentLifecycle: "active", url: pageUrl, timeStamp: at });
    }
    await flushBackgroundWork();
    const started = await activity();
    assert.equal(started.ok, true);
    assert.equal(started.observationEnabled, true);
    assert.equal(started.session.documentId, "document-visit");
    request({ type: "script", url: "https://connect.facebook.net/en_US/fbevents.js?id=998877" });
    request({
      type: "xmlhttprequest",
      method: "POST",
      url: "https://www.google-analytics.com/g/collect?tid=G-SECRET1&cid=555.666",
      requestBody: { formData: { email: ["reader@example.org"] } }
    });
    request({ type: "image", url: "https://news.example.org/img/photo.jpg?w=640" });
    cookieChanged({ cookie: { ...gaCookie }, cause: "explicit", removed: false });
    // The site set the cookie during this visit (flag kept from the change event).
    await waitForValue(
      async () => (await activity()).cookies.some((cookie) => cookie.name === "_ga" && cookie.changedThisSession === true),
      "the cookie batch"
    );

    const watched = await activity();
    const hosts = watched.requests.map((entry) => entry.host);
    for (const host of ["connect.facebook.net", "www.google-analytics.com", "news.example.org"]) assert.ok(hosts.includes(host), host);
    assert.ok(watched.requests.every((entry) => !entry.url.includes("?")), "addresses keep no query");
    const analytics = watched.requests.find((entry) => entry.host === "www.google-analytics.com");
    // A tracker's parameter names are not kept either, nor what was posted.
    assert.deepEqual(analytics.queryKeys, []);
    assert.deepEqual(analytics.bodyKeys, []);
    assert.equal(analytics.method, "POST");
    const ga = watched.cookies.find((cookie) => cookie.name === "_ga");
    assert.equal(ga.domain, ".news.example.org");
    assert.equal(ga.changedThisSession, true);
    // Values never reach the observation record.
    assert.doesNotMatch(JSON.stringify(watched), /G-SECRET1|555\.666|998877|reader@example|GA1\.2\.987654|abc123|front/);

    // More cookie changes in one batch: a cookie set and removed again, and
    // an update of _ga. Suspending the worker flushes the batch and saves the
    // state it keeps for its own restart.
    const sessionCookie = { ...gaCookie, name: "cart_token", value: "TOKEN-VALUE-42", path: "/cart" };
    cookieChanged({ cookie: { ...sessionCookie }, cause: "explicit", removed: false });
    cookieChanged({ cookie: { ...sessionCookie }, cause: "explicit", removed: true });
    cookieChanged({ cookie: { ...gaCookie, value: "GA1.2.987654.999" }, cause: "overwrite", removed: false });
    delete mock.sessionData[`observationSessionTabV4:${tabId}`];
    for (const listener of mock.chrome.runtime.onSuspend.listeners) listener();
    await waitForValue(async () => Boolean(mock.sessionData[`observationSessionTabV4:${tabId}`]), "the saved state");
    const batched = await activity();
    assert.equal(batched.cookies.filter((cookie) => cookie.name === "_ga").length, 1, "an update is the same cookie");
    assert.ok(!batched.cookies.some((cookie) => cookie.name === "cart_token" && cookie.removed !== true), "a removed cookie is not current");
    const kept = mock.sessionData[`observationSessionTabV4:${tabId}`];
    assert.ok(kept.requests.some((entry) => entry.host === "connect.facebook.net"));
    assert.ok(mock.sessionData.observationSessionStateV1.tabs[tabId], "the index names this tab");
    for (const record of [batched, kept]) {
      assert.doesNotMatch(JSON.stringify(record), /G-SECRET1|555\.666|998877|reader@example|GA1\.2\.987654|TOKEN-VALUE-42|abc123|front/);
    }

    // A link that fails to load leaves the page's own record in place.
    request({ type: "main_frame", url: "https://broken.example.org/missing", documentId: "document-failed" });
    for (const listener of mock.channels.navigationError.listeners) {
      listener({ tabId, frameId: 0, documentId: "document-failed", url: "https://broken.example.org/missing", error: "net::ERR_NAME_NOT_RESOLVED" });
    }
    await flushBackgroundWork();
    const afterFailure = await activity();
    assert.equal(afterFailure.session.documentId, "document-visit");
    assert.ok(afterFailure.requests.some((entry) => entry.host === "connect.facebook.net"), "the page's requests are still there");

    // A baseline counts what was seen, under a label key.
    const fingerprint = documentUrlFingerprint(pageUrl);
    const saved = await sendRuntimeMessage(onMessage, {
      type: "SAVE_OBSERVATION_SNAPSHOT",
      tabId,
      documentId: "document-visit",
      documentFingerprint: fingerprint,
      labelKey: "snapshotLabelUser"
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.snapshot.labelKey, "snapshotLabelUser");
    assert.equal(saved.snapshot.requestCount, watched.requests.length);
    assert.equal(saved.snapshots.length, 1);
    const stale = await sendRuntimeMessage(onMessage, {
      type: "SAVE_OBSERVATION_SNAPSHOT",
      tabId,
      documentId: "another-document",
      documentFingerprint: fingerprint,
      labelKey: "snapshotLabelUser"
    });
    assert.equal(stale.code, "STALE_PAGE");

    // Starting over clears what was seen on this page.
    const cleared = await sendRuntimeMessage(onMessage, {
      type: "CLEAR_NETWORK_ACTIVITY",
      tabId,
      documentId: "document-visit",
      documentFingerprint: fingerprint
    });
    assert.equal(cleared.ok, true, JSON.stringify(cleared));
    mock.chrome.cookies.getAll = async () => [];
    const afterClear = await activity();
    assert.equal(afterClear.requests.length, 0);
    assert.equal(afterClear.snapshots.length, 0);

    // Leaving the site out stops watching it and drops what was kept; the
    // page is told so.
    request({ type: "script", url: "https://connect.facebook.net/signals/config/1.js" });
    mock.tabMessages.length = 0;
    const changeSettings = (settings) => {
      mock.localData.observationSettings = settings;
      for (const listener of mock.chrome.storage.onChanged.listeners) listener({ observationSettings: { newValue: settings } }, "local");
    };
    changeSettings({ enabled: true, excludedOrigins: ["https://news.example.org"] });
    await waitForValue(async () => (await activity()).observationEnabled === false, "the site to be left out");
    const leftOut = await activity();
    assert.deepEqual(leftOut.requests, []);
    assert.deepEqual(leftOut.cookies, []);
    const update = mock.tabMessages.find((entry) => entry.tabId === tabId && entry.message.type === "OBSERVATION_SETTINGS_UPDATE");
    assert.ok(update, "the page hears that it is no longer watched");
    assert.doesNotMatch(JSON.stringify(update.message), /news\.example\.org/);
    changeSettings({ enabled: true, excludedOrigins: [] });
    await waitForValue(async () => (await activity()).observationEnabled === true, "watching again");

    // A closed tab leaves nothing behind; the same address in a new tab starts afresh.
    request({ type: "script", url: "https://connect.facebook.net/en_US/fbevents.js" });
    for (const listener of mock.chrome.tabs.onRemoved.listeners) listener(tabId, { windowId: 1, isWindowClosing: false });
    await flushBackgroundWork();
    addTab(mock, tabId, pageUrl, "document-visit-2", "A story");
    const reopened = await activity();
    assert.equal(reopened.session.documentId, "document-visit-2");
    assert.equal(reopened.requests.length, 0);
  } finally {
    mock.chrome.cookies.getAll = originalGetAll;
    mock.localData.observationSettings = { enabled: true, excludedOrigins: [] };
    for (const listener of mock.chrome.storage.onChanged.listeners) {
      listener({ observationSettings: { newValue: { enabled: true, excludedOrigins: [] } } }, "local");
    }
    await flushBackgroundWork();
  }
}

async function waitForValue(check, label, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test("the shared worker resumes a tab it saved before it was stopped", async () => {
  const { mock, onMessage } = await sharedBackground();
  const restored = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: SAVED_TAB.id });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.observationEnabled, true);
  assert.equal(restored.session.documentId, SAVED_TAB.documentId);
  assert.equal(restored.session.generation, 3);
  assert.deepEqual(restored.requests.map((entry) => entry.host), ["pixel.tracker.example"]);
  // The badge the tab had is shown again on the page.
  const state = await readCompanionState(mock, onMessage, SAVED_TAB.id);
  assert.equal(state.ok, true, JSON.stringify(state));
  assert.equal(state.state.level, "medium");
});

// Ruling R40: the main-frame request's address, already reduced, is reduced
// again into the visit's key; the commit, the popup's look at the tab and a
// restarted worker's restore each reduce Chrome's address and compare. All of
// them must name the same visit, or the visit is restarted and what it loaded
// is dropped. Product ids, dates, UUIDs and long slugs are the segments whose
// placeholders a second reduction used to rewrite.
test("the shared worker resumes a saved product page, keeping its address, every request and its badge", async () => {
  const { mock, onMessage } = await sharedBackground();
  const { id, documentId } = SAVED_PRODUCT_TAB;
  const saved = mock.sessionData[`observationSessionTabV4:${id}`];
  const restored = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: id });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.session.documentId, documentId);
  assert.equal(restored.session.generation, 3, "the saved visit, not a new one");
  assert.equal(restored.session.navigationKey, "https://store.example.com/:segment/:id");
  assert.deepEqual(
    restored.requests.map((entry) => [entry.type, entry.url]),
    [
      ["main_frame", "https://store.example.com/:segment/:id"],
      ["script", "https://www.google-analytics.com/analytics.js"],
      ["script", "https://connect.facebook.net/:segment/:file.js"]
    ]
  );
  assert.deepEqual(restored.requests.map((entry) => entry.url), saved.requests.map((entry) => entry.url));
  assert.doesNotMatch(restored.requests.map((entry) => entry.url).join(" "), /12345|color/);
  const state = await readCompanionState(mock, onMessage, id);
  assert.equal(state.ok, true, JSON.stringify(state));
  assert.equal(state.state.level, "medium", "the page's saved badge is shown again");
});

const REDUCED_ADDRESS_PAGES = Object.freeze([
  { label: "a numeric product id", url: "https://shop.example.com/products/12345", secret: /12345/ },
  { label: "a dated article path", url: "https://news.example.com/2026/12/05/story", secret: /\/12\/|\/05|story/ },
  {
    label: "a slug longer than 48 characters",
    url: "https://blog.example.com/posts/how-we-rebuilt-our-checkout-flow-for-much-faster-mobile-payments",
    secret: /rebuilt|checkout-flow|mobile-payments/
  },
  {
    label: "a UUID",
    url: "https://app.example.com/orders/123e4567-e89b-42d3-a456-426614174000/receipt",
    secret: /123e4567|426614174000|receipt/
  },
  { label: "a plain word (control)", url: "https://shop.example.com/products/shoes", secret: /shoes/ }
]);

for (const [index, page] of REDUCED_ADDRESS_PAGES.entries()) {
  test(`a page addressed by ${page.label} keeps its own request and the trackers it loads after commit in one visit`, async () => {
    await trackedPageVisitFlow(await sharedBackground(), 40 + index, page);
  });
}

async function trackedPageVisitFlow({ mock, onMessage }, tabId, { url: pageUrl, secret }) {
  const documentId = `document-tracked-${tabId}`;
  addTab(mock, tabId, pageUrl, documentId, "A page");
  const beforeRequest = mock.channels.beforeRequest.listeners[0];
  const at = Date.now();
  const request = (details) => beforeRequest({ tabId, frameId: 0, documentId, method: "GET", timeStamp: at, ...details });
  // As in Chrome: the page's request, its commit, then the trackers it loads,
  // and only then does the popup ask what the visit loaded.
  request({ type: "main_frame", url: pageUrl });
  for (const listener of mock.channels.committed.listeners) {
    listener({ tabId, frameId: 0, documentId, documentLifecycle: "active", url: pageUrl, timeStamp: at });
  }
  await flushBackgroundWork();
  for (const script of TRACKER_SCRIPTS) request({ type: "script", url: script });
  await flushBackgroundWork();
  const activity = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
  assert.equal(activity.ok, true, JSON.stringify(activity));
  assert.equal(activity.observationEnabled, true);
  assert.equal(activity.session.documentId, documentId);
  assert.equal(activity.session.generation, 1, "one visit: the popup did not start another");
  assert.equal(activity.session.navigationKey, sanitizeNetworkUrl(pageUrl).url);
  assert.deepEqual(
    activity.requests.map((entry) => [entry.type, entry.host]),
    [
      ["main_frame", new URL(pageUrl).hostname],
      ["script", "www.google-analytics.com"],
      ["script", "connect.facebook.net"]
    ]
  );
  // The address is reduced, never kept: no id, date, slug or UUID.
  assert.equal(activity.requests[0].url, sanitizeNetworkUrl(pageUrl).url);
  assert.doesNotMatch(activity.requests.map((request) => request.url).join(" "), secret);
  return activity;
}

// Spec §4 through the real listener, gate and tab context: the worker blocks
// the ad companies it saw on the tab's page, for that page's site only.
test("the worker blocks the ad companies it saw on a tab's page for that site, and the settings page can undo it", async () => {
  const shared = await sharedBackground();
  const { mock, onMessage } = shared;
  const tabId = 61;
  const documentId = `document-tracked-${tabId}`;
  await trackedPageVisitFlow(shared, tabId, { url: "https://shop.example.com/products/shoes", secret: /(?!)/ });
  const ask = (type, extra = {}) => sendRuntimeMessage(onMessage, { type, tabId, documentId, ...extra });
  const calls = [];
  const contentSettings = {
    cookies: {
      async set(details) {
        calls.push(["set", details]);
      },
      async clear(details) {
        calls.push(["clear", details]);
      }
    }
  };
  const fromSettings = (message) =>
    sendRuntimeMessageFromSender(onMessage, message, {
      id: "runtime-test-extension",
      frameId: 0,
      tab: { id: 98 },
      url: "chrome-extension://runtime-test-extension/src/options.html"
    });
  try {
    // Before the click grants it, Chrome has no content-settings API.
    delete mock.chrome.contentSettings;
    assert.deepEqual(await ask("GET_COOKIE_BLOCK_STATE"), { ok: true, site: "example.com", domains: [], via: null, permission: false });
    assert.deepEqual(await ask("BLOCK_AD_COOKIES"), { ok: false, code: "NO_PERMISSION" });
    assert.deepEqual(await ask("BLOCK_AD_COOKIES", { documentId: "document-earlier" }), { ok: false, code: "STALE_PAGE" });
    assert.deepEqual(await ask("GET_COOKIE_BLOCK_STATE", { documentId: "document-earlier" }), { ok: false, code: "STALE_PAGE" });

    mock.chrome.contentSettings = contentSettings;
    for (const listener of mock.chrome.permissions.onAdded.listeners) listener({ permissions: ["contentSettings"], origins: [] });
    assert.deepEqual(await ask("BLOCK_AD_COOKIES"), { ok: true, site: "example.com", domains: ["facebook.net"] });
    // Google Analytics is not an ad company; Meta's pixel is.
    assert.deepEqual(calls.filter(([method]) => method === "set").at(-1), [
      "set",
      { primaryPattern: "*://*.facebook.net/*", secondaryPattern: "*://*.example.com/*", setting: "block" }
    ]);
    assert.deepEqual(mock.localData.cookieBlockRules.sites["example.com"].domains, ["facebook.net"]);
    assert.equal(mock.localData.cookieBlockRules.sites["example.com"].via, "button");
    assert.deepEqual(await ask("GET_COOKIE_BLOCK_STATE"), {
      ok: true,
      site: "example.com",
      domains: ["facebook.net"],
      via: "button",
      permission: true
    });

    // Neither the page's content script nor a page claiming domains may ask.
    const contentSender = {
      id: "runtime-test-extension",
      tab: { id: tabId, url: mock.tabs.get(tabId).url },
      frameId: 0,
      documentId,
      documentLifecycle: "active",
      url: mock.tabs.get(tabId).url
    };
    for (const message of [
      { type: "BLOCK_AD_COOKIES", tabId, documentId },
      { type: "UNBLOCK_AD_COOKIES", site: "example.com" }
    ]) {
      assert.equal(sendUnkeptRuntimeMessage(onMessage, message, contentSender).response.ok, false, message.type);
    }
    assert.equal(sendUnkeptRuntimeMessage(onMessage, { type: "BLOCK_AD_COOKIES", tabId, documentId, domains: ["google.com"] }, {
      id: "runtime-test-extension",
      url: "chrome-extension://runtime-test-extension/src/popup.html"
    }).response.ok, false);

    // The settings page undoes it: every rule is cleared, the rest re-applied.
    calls.length = 0;
    assert.deepEqual(await fromSettings({ type: "UNBLOCK_AD_COOKIES", site: "example.com" }), { ok: true });
    assert.deepEqual(calls, [["clear", {}]]);
    assert.deepEqual(mock.localData.cookieBlockRules, { sites: {} });

    // Removing the permission in Chrome forgets every blocked site.
    assert.equal((await ask("BLOCK_AD_COOKIES")).ok, true);
    delete mock.chrome.contentSettings;
    for (const listener of mock.chrome.permissions.onRemoved.listeners) listener({ permissions: ["contentSettings"], origins: [] });
    await mock.waitForLocalData((localData) => !("cookieBlockRules" in localData));
    assert.deepEqual(await ask("GET_COOKIE_BLOCK_STATE"), { ok: true, site: "example.com", domains: [], via: null, permission: false });
  } finally {
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
  }
});

// Chrome's permission prompt may close the popup before it can send
// BLOCK_AD_COOKIES: the click queues the block first, and the worker runs it
// when the permission is added, for the same page only, within 60 s.
test("a block queued before the permission prompt runs once when the permission is added, never for a changed page or after 60 s", async () => {
  const shared = await sharedBackground();
  const { mock, onMessage } = shared;
  const tabId = 62;
  const pageUrl = "https://shop.example.com/products/hats";
  const documentId = `document-tracked-${tabId}`;
  await trackedPageVisitFlow(shared, tabId, { url: pageUrl, secret: /(?!)/ });
  const calls = [];
  const contentSettings = {
    cookies: {
      async set(details) {
        calls.push(["set", details]);
      },
      async clear(details) {
        calls.push(["clear", details]);
      }
    }
  };
  let ruleWrites = 0;
  mock.setLocalSetHook((values) => {
    if ("cookieBlockRules" in values) ruleWrites += 1;
  });
  const queue = (extra = {}) => sendRuntimeMessage(onMessage, { type: "QUEUE_AD_COOKIE_BLOCK", tabId, documentId, ...extra });
  const permissionAdded = () => {
    for (const listener of mock.chrome.permissions.onAdded.listeners) listener({ permissions: ["contentSettings"], origins: [] });
  };
  // The queued request is taken (and its session record removed) whatever happens next.
  const settled = async () => {
    for (let round = 0; round < 50 && "pendingAdCookieBlock" in mock.sessionData; round += 1) await flushBackgroundWork();
    for (let round = 0; round < 5; round += 1) await flushBackgroundWork();
    assert.equal("pendingAdCookieBlock" in mock.sessionData, false);
  };
  const originalNow = Date.now;
  try {
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
    assert.deepEqual(await queue(), { ok: true });
    assert.equal(mock.sessionData.pendingAdCookieBlock.tabId, tabId, "kept where a restarted worker finds it");

    // The popup is gone; the user allows the permission in Chrome's prompt.
    mock.chrome.contentSettings = contentSettings;
    permissionAdded();
    await mock.waitForLocalData((localData) => localData.cookieBlockRules?.sites?.["example.com"]);
    await settled();
    assert.deepEqual(mock.localData.cookieBlockRules.sites["example.com"].domains, ["facebook.net"]);
    assert.equal(mock.localData.cookieBlockRules.sites["example.com"].via, "button");
    assert.deepEqual(calls.filter(([method]) => method === "set").map(([, details]) => details), [
      { primaryPattern: "*://*.facebook.net/*", secondaryPattern: "*://*.example.com/*", setting: "block" }
    ]);
    assert.equal(ruleWrites, 1, "blocked once");
    // The popup survived after all and asks too: the same block, harmlessly.
    assert.deepEqual(await sendRuntimeMessage(onMessage, { type: "BLOCK_AD_COOKIES", tabId, documentId }), {
      ok: true,
      site: "example.com",
      domains: ["facebook.net"]
    });
    assert.deepEqual(mock.localData.cookieBlockRules.sites["example.com"].domains, ["facebook.net"]);
    // A later grant finds nothing queued.
    ruleWrites = 0;
    permissionAdded();
    await settled();
    assert.equal(ruleWrites, 0);

    // A page that changed after the press is not blocked.
    delete mock.localData.cookieBlockRules;
    delete mock.chrome.contentSettings;
    assert.deepEqual(await queue(), { ok: true });
    const nextUrl = "https://shop.example.com/products/socks";
    mock.tabs.get(tabId).url = nextUrl;
    mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId: "document-next-page", url: nextUrl }]);
    mock.chrome.contentSettings = contentSettings;
    ruleWrites = 0;
    permissionAdded();
    await settled();
    assert.equal(ruleWrites, 0);
    assert.equal("cookieBlockRules" in mock.localData, false);

    // A queue older than 60 s is dropped.
    mock.tabs.get(tabId).url = pageUrl;
    mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url: pageUrl }]);
    delete mock.chrome.contentSettings;
    assert.deepEqual(await queue(), { ok: true });
    mock.chrome.contentSettings = contentSettings;
    const queuedAt = originalNow();
    Date.now = () => queuedAt + 61_000;
    ruleWrites = 0;
    permissionAdded();
    await settled();
    Date.now = originalNow;
    assert.equal(ruleWrites, 0);
    assert.equal("cookieBlockRules" in mock.localData, false);

    // Only an extension page may queue, with the exact shape.
    assert.equal(
      sendUnkeptRuntimeMessage(onMessage, { type: "QUEUE_AD_COOKIE_BLOCK", tabId, documentId }, {
        id: "runtime-test-extension",
        tab: { id: tabId, url: pageUrl },
        frameId: 0,
        documentId,
        documentLifecycle: "active",
        url: pageUrl
      }).response.ok,
      false
    );
  } finally {
    Date.now = originalNow;
    mock.setLocalSetHook(null);
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
    delete mock.sessionData.pendingAdCookieBlock;
  }
});

// A press queued before Chrome's prompt is done once the same page is
// blocked: a later grant must not run it again.
test("a queued press is forgotten once its page is blocked, and kept when another page is", async () => {
  const shared = await sharedBackground();
  const { mock, onMessage } = shared;
  const tabId = 64;
  const otherTabId = 65;
  const documentId = `document-tracked-${tabId}`;
  await trackedPageVisitFlow(shared, tabId, { url: "https://shop.example.net/products/scarves", secret: /(?!)/ });
  await trackedPageVisitFlow(shared, otherTabId, { url: "https://deals.example.net/today", secret: /(?!)/ });
  const contentSettings = { cookies: { async set() {}, async clear() {} } };
  let ruleWrites = 0;
  mock.setLocalSetHook((values) => {
    if ("cookieBlockRules" in values) ruleWrites += 1;
  });
  const permissionAdded = () => {
    for (const listener of mock.chrome.permissions.onAdded.listeners) listener({ permissions: ["contentSettings"], origins: [] });
  };
  try {
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
    assert.deepEqual(await sendRuntimeMessage(onMessage, { type: "QUEUE_AD_COOKIE_BLOCK", tabId, documentId }), { ok: true });
    // The prompt is answered and the popup, still open, blocks before Chrome
    // tells the worker about the permission.
    mock.chrome.contentSettings = contentSettings;
    // Another page blocked meanwhile leaves the press queued.
    assert.equal((await sendRuntimeMessage(onMessage, { type: "BLOCK_AD_COOKIES", tabId: otherTabId, documentId: `document-tracked-${otherTabId}` })).ok, true);
    assert.equal(mock.sessionData.pendingAdCookieBlock?.tabId, tabId);
    assert.equal((await sendRuntimeMessage(onMessage, { type: "BLOCK_AD_COOKIES", tabId, documentId })).ok, true);
    assert.equal("pendingAdCookieBlock" in mock.sessionData, false, "the session record is gone");
    ruleWrites = 0;
    permissionAdded();
    for (let round = 0; round < 20; round += 1) await flushBackgroundWork();
    assert.equal(ruleWrites, 0, "the press is not run again");
  } finally {
    mock.setLocalSetHook(null);
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
    delete mock.sessionData.pendingAdCookieBlock;
  }
});

// Spec §4 automatic, with fake timers: 5 s after a top-level page load the
// worker blocks the ad companies it saw on that page, merged into the site's
// entries as "auto". Nothing happens when the setting is off, the permission
// is missing, the site is left out (Review Focus 5) or the tab moved on.
test("with automatic blocking on, a loaded page's ad companies are blocked 5 s later and merged on the popup's request; never when off, without the permission, on a site left out (or another address of it) or after the page changed", async () => {
  const shared = await sharedBackground();
  const { mock, onMessage } = shared;
  const tabId = 63;
  const pageUrl = "https://news.example.org/today";
  const documentId = `document-tracked-${tabId}`;
  await trackedPageVisitFlow(shared, tabId, { url: pageUrl, secret: /(?!)/ });
  const calls = [];
  const contentSettings = {
    cookies: {
      async set(details) {
        calls.push(["set", details]);
      },
      async clear(details) {
        calls.push(["clear", details]);
      }
    }
  };
  const rule = (domain) => ["set", { primaryPattern: `*://*.${domain}/*`, secondaryPattern: "*://*.example.org/*", setting: "block" }];
  // How often the worker looked at the permission: a site left out is not even looked at.
  let permissionChecks = 0;
  const contains = mock.chrome.permissions.contains;
  mock.chrome.permissions.contains = async (details) => {
    permissionChecks += 1;
    return contains(details);
  };
  const storageChanged = (changes) => {
    for (const listener of mock.chrome.storage.onChanged.listeners) listener(changes, "local");
  };
  const setAuto = (value) => {
    mock.localData.cookieBlockAuto = value;
    storageChanged({ cookieBlockAuto: { newValue: value } });
  };
  const completed = (extra = {}) => {
    for (const listener of mock.channels.completed.listeners) {
      listener({ tabId, frameId: 0, documentId, documentLifecycle: "active", url: pageUrl, timeStamp: Date.now(), ...extra });
    }
  };
  const settle = async () => {
    for (let round = 0; round < 30; round += 1) await flushBackgroundWork();
  };
  // A page load, then the 5 s.
  const loadAndWait = async (extra) => {
    completed(extra);
    await settle();
    testMock.timers.tick(5_000);
    await settle();
  };
  const blocked = () => mock.localData.cookieBlockRules?.sites?.["example.org"];
  // The popup asks what is blocked on its page.
  const askState = (id = tabId, document = documentId) =>
    sendRuntimeMessage(onMessage, { type: "GET_COOKIE_BLOCK_STATE", tabId: id, documentId: document });
  const reset = () => {
    delete mock.localData.cookieBlockRules;
    calls.length = 0;
    permissionChecks = 0;
  };
  testMock.timers.enable({ apis: ["setTimeout"] });
  try {
    mock.chrome.contentSettings = contentSettings;
    delete mock.localData.cookieBlockRules;
    // Off by default: a page load starts nothing.
    await loadAndWait();
    assert.equal(blocked(), undefined);
    assert.equal(permissionChecks, 0);

    setAuto(true);
    completed();
    await settle();
    testMock.timers.tick(4_999);
    await settle();
    assert.equal(blocked(), undefined, "nothing before 5 s");
    testMock.timers.tick(1);
    await settle();
    assert.deepEqual(blocked()?.domains, ["facebook.net"]);
    assert.equal(blocked().via, "auto");
    assert.deepEqual(calls, [rule("facebook.net")]);

    // A subframe's load, or a prerendered page's, starts nothing.
    reset();
    await loadAndWait({ frameId: 3 });
    await loadAndWait({ documentLifecycle: "prerender" });
    assert.equal(blocked(), undefined);

    // The user's own block stays theirs; a company seen since is added to it
    // with one rule, without clearing the others.
    reset();
    assert.equal((await sendRuntimeMessage(onMessage, { type: "BLOCK_AD_COOKIES", tabId, documentId })).ok, true);
    mock.channels.beforeRequest.listeners[0]({ tabId, frameId: 0, documentId, method: "GET", timeStamp: Date.now(), type: "script", url: "https://static.criteo.net/js/ld/publishertag.js" });
    calls.length = 0;
    await loadAndWait();
    assert.deepEqual(blocked().domains, ["facebook.net", "criteo.net"]);
    assert.equal(blocked().via, "button");
    assert.deepEqual(calls, [rule("criteo.net")]);
    // The next load finds nothing new: no rule, no write.
    calls.length = 0;
    const before = structuredClone(mock.localData.cookieBlockRules);
    await loadAndWait();
    assert.deepEqual(calls, []);
    assert.deepEqual(mock.localData.cookieBlockRules, before);

    // Ruling R-T6a: an undo sticks. The next page load blocks nothing ...
    assert.deepEqual(await sendRuntimeMessage(onMessage, { type: "UNBLOCK_AD_COOKIES", site: "example.org" }), { ok: true });
    assert.deepEqual(mock.localData.cookieBlockAutoSkip, ["example.org"]);
    calls.length = 0;
    await loadAndWait();
    assert.equal(blocked(), undefined, "the undone site is not blocked again");
    // ... nor when the popup opens and asks for the state ...
    assert.deepEqual((await askState()).domains, []);
    assert.deepEqual(calls, []);
    // ... until the user presses the block button, which clears the skip entry.
    assert.equal((await sendRuntimeMessage(onMessage, { type: "BLOCK_AD_COOKIES", tabId, documentId })).ok, true);
    assert.deepEqual(blocked().domains, ["facebook.net", "criteo.net"]);
    assert.deepEqual(mock.localData.cookieBlockAutoSkip, []);

    // Spec §4, "and on the popup's request": an ad company that loads after
    // the 5 s (an ad shown on scroll) is merged when the popup asks.
    mock.channels.beforeRequest.listeners[0]({ tabId, frameId: 0, documentId, method: "GET", timeStamp: Date.now(), type: "script", url: "https://securepubads.g.doubleclick.net/tag/js/gpt.js" });
    await settle();
    calls.length = 0;
    const state = await askState();
    assert.deepEqual(state.domains, ["facebook.net", "criteo.net", "doubleclick.net"]);
    assert.equal(state.via, "button");
    assert.deepEqual(calls, [rule("doubleclick.net")]);

    // Without the permission: nothing.
    reset();
    delete mock.chrome.contentSettings;
    await loadAndWait();
    assert.equal(blocked(), undefined);
    mock.chrome.contentSettings = contentSettings;

    // The tab shows another page by the time the 5 s are up: nothing.
    reset();
    completed();
    await settle();
    mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId: "document-later", url: pageUrl }]);
    testMock.timers.tick(5_000);
    await settle();
    assert.equal(blocked(), undefined);
    mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url: pageUrl }]);

    // A new page committed in the tab, or the tab closed, cancels the wait.
    completed();
    await settle();
    for (const listener of mock.channels.committed.listeners) {
      listener({ tabId, frameId: 0, documentId: "document-next", documentLifecycle: "active", url: "https://news.example.org/next", timeStamp: Date.now() });
    }
    testMock.timers.tick(5_000);
    await settle();
    assert.equal(permissionChecks, 0, "the wait was cancelled by the new page");
    completed();
    await settle();
    for (const listener of mock.chrome.tabs.onRemoved.listeners) listener(tabId, { windowId: 1, isWindowClosing: false });
    testMock.timers.tick(5_000);
    await settle();
    assert.equal(permissionChecks, 0, "the wait was cancelled with the tab");
    assert.equal(blocked(), undefined);

    // Turned off during the wait: nothing.
    completed();
    await settle();
    setAuto(false);
    testMock.timers.tick(5_000);
    await settle();
    assert.equal(permissionChecks, 0);
    assert.equal(blocked(), undefined);

    // A site left out of watching is never blocked automatically, nor even
    // looked at (Review Focus 5).
    setAuto(true);
    const excluded = { enabled: true, excludedOrigins: ["https://news.example.org"] };
    mock.localData.observationSettings = excluded;
    storageChanged({ observationSettings: { newValue: excluded } });
    await settle();
    reset();
    await loadAndWait();
    assert.equal(permissionChecks, 0);
    assert.equal(blocked(), undefined);
    assert.deepEqual(calls, []);
    // A block is site-wide, so another address of the same site (here
    // www.example.org) gets none either: its rule would apply on the
    // left-out news.example.org too. Not on its load, nor on the popup's request.
    const siblingTabId = 66;
    const siblingUrl = "https://www.example.org/";
    await trackedPageVisitFlow(shared, siblingTabId, { url: siblingUrl, secret: /(?!)/ });
    for (const listener of mock.channels.completed.listeners) {
      listener({ tabId: siblingTabId, frameId: 0, documentId: `document-tracked-${siblingTabId}`, documentLifecycle: "active", url: siblingUrl, timeStamp: Date.now() });
    }
    await settle();
    testMock.timers.tick(5_000);
    await settle();
    assert.equal(permissionChecks, 0);
    assert.deepEqual((await askState(siblingTabId, `document-tracked-${siblingTabId}`)).domains, []);
    assert.equal(blocked(), undefined);
    assert.deepEqual(calls, []);

    // Removing the permission in Chrome turns automatic blocking off: a
    // later grant for one site must not start it again silently.
    for (const listener of mock.chrome.permissions.onRemoved.listeners) listener({ permissions: ["contentSettings"], origins: [] });
    await settle();
    assert.equal(mock.localData.cookieBlockAuto, false);
  } finally {
    // Timers the worker set meanwhile (saving its state) run before real timers return.
    testMock.timers.tick(60_000);
    testMock.timers.reset();
    mock.chrome.permissions.contains = contains;
    const restored = { enabled: true, excludedOrigins: [] };
    mock.localData.observationSettings = restored;
    storageChanged({ observationSettings: { newValue: restored } });
    setAuto(false);
    delete mock.localData.cookieBlockAuto;
    delete mock.localData.cookieBlockAutoSkip;
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
    await flushBackgroundWork();
  }
});

// Review Focus 5: an automatic block is site-wide, so leaving any address of
// a site out of watching removes that site's automatic block, as an undo
// does but without the skip list. A block the user pressed for stays.
test("leaving a site out of watching removes its automatic block and keeps the user's own", async () => {
  const { mock } = await sharedBackground();
  const calls = [];
  const storageChanged = (changes) => {
    for (const listener of mock.chrome.storage.onChanged.listeners) listener(changes, "local");
  };
  try {
    mock.chrome.contentSettings = {
      cookies: {
        async set(details) {
          calls.push(`set:${details.primaryPattern}@${details.secondaryPattern}`);
        },
        async clear() {
          calls.push("clear");
        }
      }
    };
    mock.localData.cookieBlockRules = {
      sites: {
        "example.org": { domains: ["facebook.net"], at: "2026-12-06T01:00:00.000Z", via: "auto" },
        "example.net": { domains: ["criteo.net"], at: "2026-12-06T02:00:00.000Z", via: "button" },
        "other.example": { domains: ["doubleclick.net"], at: "2026-12-06T03:00:00.000Z", via: "auto" }
      }
    };
    const excluded = { enabled: true, excludedOrigins: ["https://news.example.org", "https://shop.example.net"] };
    mock.localData.observationSettings = excluded;
    storageChanged({ observationSettings: { newValue: excluded } });
    await mock.waitForLocalData((localData) => !localData.cookieBlockRules?.sites?.["example.org"]);
    for (let round = 0; round < 10; round += 1) await flushBackgroundWork();
    assert.deepEqual(Object.keys(mock.localData.cookieBlockRules.sites), ["example.net", "other.example"]);
    assert.deepEqual(calls, [
      "clear",
      "set:*://*.criteo.net/*@*://*.example.net/*",
      "set:*://*.doubleclick.net/*@*://*.other.example/*"
    ]);
    assert.equal(mock.localData.cookieBlockAutoSkip?.includes("example.org") === true, false, "nothing is put on the skip list");
  } finally {
    const restored = { enabled: true, excludedOrigins: [] };
    mock.localData.observationSettings = restored;
    storageChanged({ observationSettings: { newValue: restored } });
    for (let round = 0; round < 5; round += 1) await flushBackgroundWork();
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
  }
});

// The settings page (ruling R-P3): the blocked sites, newest first, with the
// number of companies as the popup counts them, and "모두 해제".
test("the settings page lists the blocked sites newest first with their company counts, and unblocks them all", async () => {
  const { mock, onMessage } = await sharedBackground();
  const calls = [];
  const settingsSender = {
    id: "runtime-test-extension",
    frameId: 0,
    tab: { id: 98 },
    url: "chrome-extension://runtime-test-extension/src/options.html"
  };
  const fromSettings = (message) => sendRuntimeMessageFromSender(onMessage, message, settingsSender);
  try {
    mock.chrome.contentSettings = {
      cookies: {
        async set(details) {
          calls.push(["set", details]);
        },
        async clear(details) {
          calls.push(["clear", details]);
        }
      }
    };
    mock.localData.cookieBlockRules = {
      sites: {
        "a.example": { domains: ["facebook.com", "facebook.net", "criteo.net"], at: "2026-12-01T10:00:00.000Z", via: "button" },
        "b.example": { domains: ["doubleclick.net"], at: "2026-12-05T10:00:00.000Z", via: "auto" }
      }
    };
    assert.deepEqual(await fromSettings({ type: "LIST_COOKIE_BLOCKS" }), {
      ok: true,
      sites: [
        { site: "b.example", count: 1, via: "auto", at: "2026-12-05T10:00:00.000Z" },
        // Meta's two domains are one company.
        { site: "a.example", count: 2, via: "button", at: "2026-12-01T10:00:00.000Z" }
      ]
    });
    // Only the settings page may ask, and with nothing else in the message.
    for (const [message, sender] of [
      [{ type: "LIST_COOKIE_BLOCKS" }, { id: "runtime-test-extension", url: "chrome-extension://runtime-test-extension/src/popup.html" }],
      [{ type: "LIST_COOKIE_BLOCKS", site: "a.example" }, settingsSender],
      [{ type: "UNBLOCK_ALL_AD_COOKIES" }, { id: "runtime-test-extension", url: "chrome-extension://runtime-test-extension/src/popup.html" }]
    ]) {
      assert.equal(sendUnkeptRuntimeMessage(onMessage, message, sender).response.ok, false, `${message.type} from ${sender.url}`);
    }

    assert.deepEqual(await fromSettings({ type: "UNBLOCK_ALL_AD_COOKIES" }), { ok: true });
    assert.deepEqual(calls, [["clear", {}]]);
    assert.deepEqual(mock.localData.cookieBlockRules, { sites: {} });
    assert.deepEqual(await fromSettings({ type: "LIST_COOKIE_BLOCKS" }), { ok: true, sites: [] });
  } finally {
    delete mock.chrome.contentSettings;
    delete mock.localData.cookieBlockRules;
  }
});

test("a watched tab follows its page: iframes count once committed, a new route starts afresh, and an idle record expires", async () => {
  await pageFollowingFlow(await sharedBackground(), 13);
});

async function pageFollowingFlow({ mock, onMessage }, tabId) {
  const pageUrl = "https://shop.example.net/catalog";
  addTab(mock, tabId, pageUrl, "document-shop", "Catalog");
  const beforeRequest = mock.channels.beforeRequest.listeners[0];
  const activity = () => sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
  const realNow = Date.now;
  try {
    const first = await activity();
    assert.equal(first.session.documentId, "document-shop");
    beforeRequest({ tabId, frameId: 0, documentId: "document-shop", type: "script", method: "GET", url: "https://cdn.analytics.example/a.js" });

    // An ad iframe: its own requests count once the frame has committed under
    // this page; a request from a document the page never had does not.
    for (const listener of mock.chrome.webNavigation.onBeforeNavigate.listeners) {
      listener({ tabId, frameId: 3, parentFrameId: 0, url: "https://ads.example.com/frame", timeStamp: realNow() });
    }
    beforeRequest({ tabId, frameId: 3, documentId: "frame-doc", parentDocumentId: "document-shop", type: "sub_frame", method: "GET", url: "https://ads.example.com/frame" });
    await flushBackgroundWork();
    for (const listener of mock.channels.committed.listeners) {
      listener({ tabId, frameId: 3, parentFrameId: 0, documentId: "frame-doc", parentDocumentId: "document-shop", documentLifecycle: "active", url: "https://ads.example.com/frame" });
    }
    await flushBackgroundWork();
    beforeRequest({ tabId, frameId: 3, documentId: "frame-doc", type: "script", method: "GET", url: "https://ads.example.com/bid.js" });
    beforeRequest({ tabId, frameId: 4, documentId: "ghost-doc", type: "script", method: "GET", url: "https://ghost.example.com/x.js" });
    await flushBackgroundWork();
    const withFrame = await activity();
    const hosts = withFrame.requests.map((entry) => entry.host);
    assert.ok(hosts.includes("cdn.analytics.example"));
    assert.ok(hosts.includes("ads.example.com"), JSON.stringify(hosts));
    assert.ok(!hosts.includes("ghost.example.com"), "a request from an unknown document is not this page's");

    // An in-page route change: the new route does not inherit the old one's record.
    const checkoutUrl = "https://shop.example.net/checkout";
    mock.tabs.get(tabId).url = checkoutUrl;
    mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId: "document-shop", url: checkoutUrl }]);
    for (const listener of mock.channels.history.listeners) {
      listener({ tabId, frameId: 0, documentId: "document-shop", documentLifecycle: "active", url: checkoutUrl });
    }
    await flushBackgroundWork();
    const checkout = await activity();
    assert.equal(checkout.requests.length, 0);
    assert.notEqual(checkout.session.navigationKey, withFrame.session.navigationKey);
    assert.ok(checkout.session.generation > withFrame.session.generation);
    beforeRequest({ tabId, frameId: 0, documentId: "document-shop", type: "xmlhttprequest", method: "POST", url: "https://pay.example.org/token" });
    await flushBackgroundWork();
    const beforeExpiry = await activity();
    assert.equal(beforeExpiry.requests.length, 1);

    // More than an hour later the expiry alarm drops the record.
    Date.now = () => realNow() + 61 * 60 * 1000;
    for (const listener of mock.chrome.alarms.onAlarm.listeners) listener({ name: "observation-session-expiry" });
    for (let index = 0; index < 20; index += 1) await flushBackgroundWork();
    Date.now = realNow;
    const afterExpiry = await activity();
    assert.equal(afterExpiry.requests.length, 0, "an idle record is not kept past its hour");
    assert.ok(afterExpiry.session.generation > beforeExpiry.session.generation);
  } finally {
    Date.now = realNow;
  }
}

test("the page badge follows the popup over the automatic scan, an excluded page is told only that the badge is off, and a global pause stops all watching", async () => {
  await pageSignalsFlow(await sharedBackground(), 17);
});

test("watching a document is refused, and nothing is saved, when its address is not canonical, it cannot be read or it is not a policy", async () => {
  await watchRefusalsFlow(await sharedBackground(), 18);
});

async function watchRefusalsFlow({ mock, onMessage }, tabId) {
  const url = "https://help.example.net/privacy";
  addTab(mock, tabId, url, "document-help", "Privacy");
  const save = (policyUrl = url) =>
    sendRuntimeMessage(onMessage, { type: "SAVE_MONITORED_POLICY_SNAPSHOT", tabId, documentId: "document-help", policyUrl, title: "Privacy" });
  const originalFetch = globalThis.fetch;
  delete mock.localData[POLICY_SNAPSHOTS_KEY];
  try {
    // Addresses with a fragment or over http are refused before anything is fetched.
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      throw new Error("no fetch expected");
    };
    for (const address of [`${url}#section`, "http://help.example.net/privacy"]) {
      const refused = await save(address);
      assert.equal(refused.ok, false);
      assert.match(refused.error, /Invalid monitored policy snapshot request/);
    }
    assert.equal(fetches, 0);
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    assert.equal((await save()).code, "FETCH_FAILED");
    globalThis.fetch = async () => new Response("Opening hours: 9 to 5 on weekdays.", { status: 200, headers: { "content-type": "text/plain" } });
    assert.equal((await save()).code, "NOT_POLICY");
    globalThis.fetch = async () => new Response("", { status: 302, headers: { location: "https://help.example.net/legal" } });
    assert.equal((await save()).code, "FETCH_FAILED");
    assert.equal(mock.localData[POLICY_SNAPSHOTS_KEY], undefined, "a refused document is not saved");

    // A notification from before a document was renamed in storage (old
    // token form) still opens it; one whose document is gone opens nothing.
    const text = "Privacy Policy. We collect your email address to provide the service. We keep it for 30 days.";
    const snapshot = await createPolicySnapshot({ title: "Privacy", url, text, policyAnalysis: analyzePolicy(text) });
    mock.localData[POLICY_SNAPSHOTS_KEY] = { [url]: snapshot };
    const created = [];
    const originalCreate = mock.chrome.tabs.create;
    mock.chrome.tabs.create = async (details) => {
      created.push(details);
      return {};
    };
    try {
      for (const listener of mock.chrome.notifications.onClicked.listeners) listener(`policy-change:${encodeURIComponent(url)}`);
      for (const listener of mock.chrome.notifications.onClicked.listeners) listener("policy-change:%E0%A4%A");
      for (let index = 0; index < 10; index += 1) await flushBackgroundWork();
      assert.deepEqual(created, [{ url }]);
    } finally {
      mock.chrome.tabs.create = originalCreate;
    }
  } finally {
    globalThis.fetch = originalFetch;
    delete mock.localData[POLICY_SNAPSHOTS_KEY];
  }
}

async function pageSignalsFlow({ mock, onMessage }, tabId) {
  const pageUrl = "https://forum.example.net/thread/latest";
  addTab(mock, tabId, pageUrl, "document-forum", "Forum");
  const fingerprint = documentUrlFingerprint(pageUrl);
  const sender = (url = pageUrl, documentId = "document-forum") => ({
    id: "runtime-test-extension",
    frameId: 0,
    documentId,
    documentLifecycle: "active",
    url,
    tab: { id: tabId, url, title: "Forum" }
  });
  const scan = (message, from = sender()) =>
    sendRuntimeMessageFromSender(onMessage, { type: "PAGE_RISK_SCAN", policyConfidence: 0.1, textLength: 0, ...message }, from);
  const changeSettings = async (settings) => {
    mock.localData.observationSettings = settings;
    for (const listener of mock.chrome.storage.onChanged.listeners) listener({ observationSettings: { newValue: settings } }, "local");
    for (let index = 0; index < 5; index += 1) await flushBackgroundWork();
  };
  try {
    // An ordinary page is not a policy: the automatic scan leaves no verdict.
    const plain = await scan({ policyLike: false });
    assert.equal(plain.skipped, true);
    assert.equal(plain.indicator.level, "unknown");

    // The popup's verdict outranks the automatic scan for a while.
    const verdict = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId,
      indicator: { level: "medium", score: 50, source: "popup-page", url: pageUrl, documentFingerprint: fingerprint, documentId: "document-forum" }
    });
    assert.equal(verdict.ok, true, JSON.stringify(verdict));
    const text = "Privacy Policy. We sell your personal information to data brokers. We collect your email address to provide the service.";
    const policyScan = await scan({ policyLike: true, policyConfidence: 0.9, textLength: text.length, text });
    assert.equal(policyScan.skipped, true);
    assert.equal(policyScan.indicator.level, "medium");
    assert.equal(policyScan.indicator.source, "popup-page");
    const stale = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId,
      indicator: { level: "low", score: 15, source: "popup-page", url: pageUrl, documentFingerprint: fingerprint, documentId: "an-older-document" }
    });
    assert.equal(stale.ok, false, "a verdict for another document is not shown");

    // A site left out of watching still shows the popup's verdict on its
    // toolbar, but nothing is kept for it. The page badge never shows there,
    // so the toolbar shows the mascot, with no words on it.
    const overlayMessagesBefore = mock.tabMessages.length;
    await changeSettings({ enabled: true, excludedOrigins: ["https://forum.example.net"] });
    mock.badges.length = 0;
    const excluded = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId,
      indicator: { level: "high", score: 85, source: "popup-page", url: pageUrl, documentFingerprint: fingerprint, documentId: "document-forum" }
    });
    assert.equal(excluded.ok, true, JSON.stringify(excluded));
    assert.equal(mock.lastBadgeText(tabId), "");
    await flushBackgroundWork();
    assert.deepEqual(mock.lastIcon(tabId), framePaths("high", 9));
    assert.match(mock.lastTitle(tabId), /unveily.*(?:High|높음)/);
    // Ruling R41: the user left this site out, so its page gets no badge at
    // all, not even the popup's verdict. The page asks and is told "off"; the
    // only word it is sent is "off", never a state or a verdict.
    await flushBackgroundWork();
    const excludedBadge = await readCompanionState(mock, onMessage, tabId);
    assert.equal(excludedBadge.ok, true, JSON.stringify(excludedBadge));
    assert.equal(excludedBadge.enabled, false, JSON.stringify(excludedBadge));
    assert.equal(excludedBadge.state.score, null, JSON.stringify(excludedBadge.state));
    assert.equal(excludedBadge.state.level, "unknown", JSON.stringify(excludedBadge.state));
    const excludedOverlayMessages = mock.tabMessages
      .slice(overlayMessagesBefore)
      .filter((entry) => entry.tabId === tabId && entry.message.type.startsWith("COMPANION_OVERLAY"));
    assert.ok(excludedOverlayMessages.length >= 1, "an excluded page is told it is off");
    for (const { message } of excludedOverlayMessages) {
      assert.equal(message.type, "COMPANION_OVERLAY_VISIBILITY", JSON.stringify(message));
      assert.equal(message.enabled, false, JSON.stringify(message));
      assert.equal(message.state.score, null, JSON.stringify(message));
      assert.equal(message.state.level, "unknown", JSON.stringify(message));
    }
    const leftOut = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
    assert.equal(leftOut.observationEnabled, false);
    assert.equal((await scan({ policyLike: false })).skipped, true);

    // An address change reported by the tab before the page commits.
    await changeSettings({ enabled: true, excludedOrigins: [] });
    const nextUrl = "https://forum.example.net/thread/older";
    for (const listener of mock.channels.tabUpdated.listeners) listener(tabId, { url: nextUrl }, { id: tabId, url: nextUrl });
    mock.tabs.get(tabId).url = nextUrl;
    mock.frames.set(tabId, [{ frameId: 0, parentFrameId: -1, documentId: "document-forum-2", url: nextUrl }]);
    for (const listener of mock.channels.committed.listeners) {
      listener({ tabId, frameId: 0, documentId: "document-forum-2", documentLifecycle: "active", url: nextUrl });
    }
    await flushBackgroundWork();
    const moved = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
    assert.equal(moved.session.documentId, "document-forum-2");
    assert.equal(moved.requests.length, 0);

    // Pausing watching everywhere: nothing is seen or kept until it resumes.
    await changeSettings({ enabled: false, excludedOrigins: [] });
    mock.channels.beforeRequest.listeners[0]({ tabId, frameId: 0, documentId: "document-forum-2", type: "script", method: "GET", url: "https://connect.facebook.net/en_US/fbevents.js" });
    await flushBackgroundWork();
    const paused = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
    assert.equal(paused.observationEnabled, false);
    assert.deepEqual(paused.requests, []);
    // Ruling R41: paused everywhere (no site left out), the page's badge may
    // show the popup's verdict, held in memory only.
    const pausedMessagesBefore = mock.tabMessages.length;
    const pausedVerdict = await sendRuntimeMessage(onMessage, {
      type: "SET_RISK_INDICATOR",
      tabId,
      indicator: { level: "medium", score: 50, source: "popup-page", url: nextUrl, documentFingerprint: documentUrlFingerprint(nextUrl), documentId: "document-forum-2" }
    });
    assert.equal(pausedVerdict.ok, true, JSON.stringify(pausedVerdict));
    await flushBackgroundWork();
    const pausedBadge = await readCompanionState(mock, onMessage, tabId);
    assert.equal(pausedBadge.ok, true, JSON.stringify(pausedBadge));
    assert.equal(pausedBadge.enabled, true, JSON.stringify(pausedBadge));
    assert.equal(pausedBadge.state.level, "medium", JSON.stringify(pausedBadge.state));
    assert.equal(pausedBadge.state.source, "page-analysis", JSON.stringify(pausedBadge.state));
    assert.ok(
      mock.tabMessages
        .slice(pausedMessagesBefore)
        .some((entry) => entry.tabId === tabId && entry.message.type === "COMPANION_OVERLAY_STATE" && entry.message.state.level === "medium"),
      "the page is sent the popup's verdict"
    );
    assert.equal(mock.sessionData[`observationSessionTabV4:${tabId}`], undefined, "nothing is kept while paused");
    await changeSettings({ enabled: true, excludedOrigins: [] });
    const resumed = await sendRuntimeMessage(onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
    assert.equal(resumed.observationEnabled, true);
    assert.deepEqual(resumed.requests, [], "what happened during the pause is not recorded");
  } finally {
    await changeSettings({ enabled: true, excludedOrigins: [] });
  }

  // The page badge switch: turning it off tells open pages to hide it, and a
  // content script then gets no state; turning it on shows it again. A page
  // learns only its own watching decision.
  mock.tabMessages.length = 0;
  const off = await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: false });
  assert.deepEqual(off, { ok: true, enabled: false });
  assert.equal(mock.localData.companionOverlayEnabled, false);
  await flushBackgroundWork();
  const hidden = mock.tabMessages.find((entry) => entry.tabId === tabId && entry.message.type === "COMPANION_OVERLAY_VISIBILITY");
  assert.ok(hidden, "open pages are told");
  assert.equal(hidden.message.enabled, false);
  assert.deepEqual(await sendRuntimeMessage(onMessage, { type: "GET_COMPANION_OVERLAY_PREFERENCE" }), { ok: true, enabled: false });
  const on = await sendRuntimeMessage(onMessage, { type: "SET_COMPANION_OVERLAY_PREFERENCE", enabled: true });
  assert.deepEqual(on, { ok: true, enabled: true });
  const settings = await sendRuntimeMessageFromSender(onMessage, { type: "GET_OBSERVATION_SETTINGS" }, sender(mock.tabs.get(tabId).url, "document-forum-2"));
  assert.equal(settings.ok, true, JSON.stringify(settings));
  assert.doesNotMatch(JSON.stringify(settings), /excludedOrigins|example\.org/);
}

// Review Focus 5 / E2E worker-restart step: Chrome stops an idle worker and
// starts a new one. The new worker starts from exactly what the old one saved
// (not hand-written state): the visit, its baseline and the page's badge carry
// on, and every flow above works the same on the restarted worker.
test("a worker started again from what the shared worker saved carries the visit on, and every flow works the same after the restart", async () => {
  const shared = await sharedBackground();
  const tabId = 16;
  const pageUrl = "https://mail.example.com/inbox";
  addTab(shared.mock, tabId, pageUrl, "document-mail", "Inbox");
  const at = Date.now();
  const sharedRequest = (details) => shared.mock.channels.beforeRequest.listeners[0]({ tabId, frameId: 0, documentId: "document-mail", method: "GET", timeStamp: at, ...details });
  sharedRequest({ type: "main_frame", url: pageUrl });
  for (const listener of shared.mock.channels.committed.listeners) {
    listener({ tabId, frameId: 0, documentId: "document-mail", documentLifecycle: "active", url: pageUrl, timeStamp: at });
  }
  await flushBackgroundWork();
  sharedRequest({ type: "script", url: "https://static.criteo.net/js/ld/publishertag.js" });
  sharedRequest({ type: "image", url: "https://bat.bing.com/action/0?ti=12345" });
  await flushBackgroundWork();
  const before = await sendRuntimeMessage(shared.onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
  const fingerprint = documentUrlFingerprint(pageUrl);
  const baseline = await sendRuntimeMessage(shared.onMessage, {
    type: "SAVE_OBSERVATION_SNAPSHOT",
    tabId,
    documentId: "document-mail",
    documentFingerprint: fingerprint,
    labelKey: "snapshotLabelBaseline"
  });
  assert.equal(baseline.ok, true, JSON.stringify(baseline));
  const verdict = await sendRuntimeMessage(shared.onMessage, {
    type: "SET_RISK_INDICATOR",
    tabId,
    indicator: { level: "high", score: 85, source: "popup-page", url: pageUrl, documentFingerprint: fingerprint, documentId: "document-mail" }
  });
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  // A product page open in another tab (ruling R40): its address has an id.
  const productTabId = 26;
  const productPage = REDUCED_ADDRESS_PAGES[0];
  const productBefore = await trackedPageVisitFlow(shared, productTabId, productPage);
  const productVerdict = await sendRuntimeMessage(shared.onMessage, {
    type: "SET_RISK_INDICATOR",
    tabId: productTabId,
    indicator: {
      level: "medium",
      score: 50,
      source: "popup-page",
      url: productPage.url,
      documentFingerprint: documentUrlFingerprint(productPage.url),
      documentId: productBefore.session.documentId
    }
  });
  assert.equal(productVerdict.ok, true, JSON.stringify(productVerdict));
  // Chrome stops the worker: it saves what it holds.
  delete shared.mock.sessionData[`observationSessionTabV4:${tabId}`];
  delete shared.mock.sessionData[`observationSessionTabV4:${productTabId}`];
  for (const listener of shared.mock.chrome.runtime.onSuspend.listeners) listener();
  await waitForValue(
    async () =>
      Boolean(shared.mock.sessionData[`observationSessionTabV4:${tabId}`]) &&
      Boolean(shared.mock.sessionData[`observationSessionTabV4:${productTabId}`]),
    "the stopped worker's saved state"
  );

  // A new worker starts from the same browser state.
  const mock = createChromeMock();
  for (const id of [tabId, productTabId, SAVED_TAB.id]) {
    mock.tabs.set(id, structuredClone(shared.mock.tabs.get(id)));
    mock.frames.set(id, structuredClone(shared.mock.frames.get(id)));
  }
  Object.assign(mock.sessionData, structuredClone(shared.mock.sessionData));
  mock.localData.observationSettings = { enabled: true, excludedOrigins: [] };
  mock.localData.companionOverlayEnabled = true;
  mock.notifications = [];
  mock.chrome.notifications.create = async (id, options) => {
    mock.notifications.push({ id, ...options });
  };
  // The old worker stopped half way through re-applying the blocked sites'
  // rules (its mark is in local storage, which a browser restart keeps as
  // Chrome keeps the rules): the new one repeats it at start.
  const ruleCalls = [];
  mock.chrome.contentSettings = {
    cookies: {
      async set(details) {
        ruleCalls.push(["set", details]);
      },
      async clear(details) {
        ruleCalls.push(["clear", details]);
      }
    }
  };
  mock.localData.cookieBlockRules = { sites: { "example.com": { domains: ["criteo.net"], at: "2026-12-06T08:00:00.000Z", via: "button" } } };
  mock.localData.cookieBlockNeedsResync = true;
  globalThis.chrome = mock.chrome;
  await import(`../src/background.js?restarted-test=${Date.now()}`);
  await flushBackgroundWork();
  const worker = { mock, onMessage: mock.channels.message.listeners[0] };
  try {
    await waitForValue(() => !("cookieBlockNeedsResync" in mock.localData), "the rules re-applied at start");
    assert.deepEqual(ruleCalls, [
      ["clear", {}],
      ["set", { primaryPattern: "*://*.criteo.net/*", secondaryPattern: "*://*.example.com/*", setting: "block" }]
    ]);

    const after = await sendRuntimeMessage(worker.onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
    assert.equal(after.ok, true, JSON.stringify(after));
    assert.deepEqual(after.session, before.session, "the same visit, not a new one");
    assert.deepEqual(after.requests.map((entry) => entry.host), before.requests.map((entry) => entry.host));
    assert.deepEqual(after.snapshots.map((snapshot) => snapshot.id), [baseline.snapshot.id]);
    const badge = await readCompanionState(mock, worker.onMessage, tabId);
    assert.equal(badge.ok, true, JSON.stringify(badge));
    assert.equal(badge.state.level, "high", "the page's badge keeps the popup's verdict");

    // The product page's visit is the same one too, with every request.
    const productAfter = await sendRuntimeMessage(worker.onMessage, { type: "GET_NETWORK_ACTIVITY", tabId: productTabId });
    assert.equal(productAfter.ok, true, JSON.stringify(productAfter));
    assert.deepEqual(productAfter.session, productBefore.session, "the product page's visit, not a new one");
    assert.deepEqual(productAfter.requests, productBefore.requests);
    const productBadge = await readCompanionState(mock, worker.onMessage, productTabId);
    assert.equal(productBadge.state.level, "medium", "the product page's badge keeps the popup's verdict");

    // The visit goes on in the same record.
    mock.channels.beforeRequest.listeners[0]({ tabId, frameId: 0, documentId: "document-mail", type: "xmlhttprequest", method: "POST", url: "https://www.google-analytics.com/g/collect?v=2" });
    await flushBackgroundWork();
    const continued = await sendRuntimeMessage(worker.onMessage, { type: "GET_NETWORK_ACTIVITY", tabId });
    assert.equal(continued.requests.length, before.requests.length + 1);
    assert.equal(continued.session.generation, before.session.generation);

    // Everything else behaves as it did before the restart.
    await watchedVisitFlow(worker, 22);
    await pageFollowingFlow(worker, 23);
    await savedDocumentChecksFlow(worker);
    await pageSignalsFlow(worker, 24);
    await watchRefusalsFlow(worker, 25);
    for (const [index, page] of REDUCED_ADDRESS_PAGES.entries()) {
      await trackedPageVisitFlow(worker, 50 + index, page);
    }
  } finally {
    globalThis.chrome = shared.mock.chrome;
  }
});
