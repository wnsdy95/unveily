import assert from "node:assert/strict";
import test from "node:test";
import { analyzePolicy } from "../src/analyzer.js";
import { documentUrlFingerprint } from "../src/backgroundSecurity.js";
import {
  POLICY_CHECK_HEALTH_KEY,
  POLICY_RULES_VERSION,
  POLICY_SNAPSHOTS_KEY,
  createPolicySnapshot,
  normalizePolicyUrl
} from "../src/policySnapshots.js";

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
  assert.equal((await readCompanionState(mock, onMessage, 8)).state.status, "ready");
  assert.equal((await readCompanionState(mock, onMessage, 8)).state.score, 75);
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
  } finally {
    globalThis.fetch = originalFetch;
  }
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
