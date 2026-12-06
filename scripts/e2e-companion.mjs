import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

const REPOSITORY_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MINIMUM_CHROME_VERSION = 140;
const DEFAULT_TIMEOUT_MS = 15_000;
const HIDDEN_SCAN_WAIT_MS = 16_000;
const COMPANION_OVERLAY_GENERATION_KEY = "companionOverlayWorkerGenerationV1";
const COMPANION_OVERLAY_ENABLED_KEY = "companionOverlayEnabled";
// The popup's verdict levels, their canonical scores (verdict.js levelScore)
// and the toolbar badge each one shows next to the logo while the page badge
// is on (background.js BADGE_BY_LEVEL).
const LEVEL_SCORES = Object.freeze({ low: 15, medium: 50, high: 85, unknown: null });
const BADGES = Object.freeze({
  low: { text: "OK", rgba: [3, 152, 85, 255] },
  medium: { text: "!", rgba: [220, 104, 3, 255] },
  high: { text: "!!", rgba: [217, 45, 32, 255] }
});
// With the page badge off, the toolbar shows the mascot (its mark is drawn
// into the frames, so no badge text) and names the level in its title, in
// the language chosen in unveily. With it on, the title is just the name.
const TOOLBAR_TITLES = Object.freeze({
  analyzing: /^(?:Checking this page|이 페이지를 살펴보는 중)/,
  low: /^unveily.*(?:Low|낮음)$/,
  medium: /^unveily.*(?:Caution|주의)$/,
  high: /^unveily.*(?:High|높음)$/,
  unknown: /^unveily.*(?:Not enough information|판단 보류)$/
});
const PLAIN_TOOLBAR_TITLE = "unveily";
// The on-page badge is the mascot with a corner mark in the toolbar frames'
// colours, and never a number (ruling R29).
const PAGE_MARKS = Object.freeze({
  low: { mark: "✓", hex: "#2fa84f" },
  medium: { mark: "!", hex: "#f2a516" },
  high: { mark: "!", hex: "#e5484d" }
});
const SYNTHETIC_SCORES = Object.freeze([0, 25, 50, 75, 100]);
// A tracker host the product-page fixture loads. Chrome is told it does not
// resolve, so the request is seen by the extension and never leaves the machine.
const TRACKER_SCRIPT_URL = "https://www.google-analytics.com/analytics.js";
const TRACKER_HOST = new URL(TRACKER_SCRIPT_URL).hostname;
const SITE_AUDIT_URLS = Object.freeze([
  "https://unveily-audit-trial.onrender.com/",
  "https://unveily-audit-trial.onrender.com/?hl=en"
]);

function levelForScore(score) {
  return score >= 67 ? "high" : score >= 34 ? "medium" : "low";
}

function assertPageBadgeLevel(snapshot, level) {
  assert.equal(snapshot?.status, "ready");
  assert.equal(snapshot?.level, level);
  assert.equal(snapshot?.mascot, level);
  assert.equal(snapshot?.mark, PAGE_MARKS[level].mark);
  assert.equal(snapshot?.color, PAGE_MARKS[level].hex);
  assert.equal(snapshot?.role, "status");
  assert.ok((snapshot?.ariaLabel || "").includes("unveily"), JSON.stringify(snapshot));
  assert.doesNotMatch(snapshot?.ariaLabel || "", /\d/, "the badge speaks no score");
}

const SAFE_POLICY_TEXT = [
  "Privacy Policy. This notice explains how personal information is handled when an account is created and used.",
  "We collect a name and email address only to provide the requested account, answer support requests, and secure the service.",
  "We do not sell personal information and do not use it for behavioral advertising.",
  "Account information is retained for thirty days after closure and is then deleted unless a legal obligation requires a shorter documented exception.",
  "Users can request access, correction, export, or deletion by contacting the privacy team.",
  "Service providers may process limited information only under written instructions and confidentiality duties.",
  "Encryption, access controls, audit logging, and incident response procedures protect stored information.",
  "Material notice updates are presented before they take effect, and users may stop using the service without penalty."
].join(" ");

const HIGH_RISK_POLICY_TEXT = [
  "Privacy Policy. This policy describes extensive collection and use of personal information across the service.",
  "We collect names, email addresses, precise location, financial information, health information, passwords, device identifiers, browsing history, biometric identifiers, and information about children.",
  "We sell personal information to advertisers and data brokers, and we share it with unrelated partners for their own marketing purposes.",
  "We may retain all collected information indefinitely without a fixed deletion schedule and may transfer it overseas to any jurisdiction.",
  "We may change this policy and the service terms at any time without prior notice or renewed consent.",
  "Every dispute requires binding arbitration, users waive class actions, and the provider may terminate access at its sole discretion.",
  "The service may combine account details with advertising profiles, location histories, purchase records, and third-party datasets.",
  "These practices apply to account holders, visitors, children, household members, and any person whose information is uploaded by another user."
].join(" ");

assert.ok(SAFE_POLICY_TEXT.length >= 600, "safe policy fixture must pass the policy preflight");
assert.ok(HIGH_RISK_POLICY_TEXT.length >= 600, "high-risk policy fixture must pass the policy preflight");

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withTimeout(promise, label, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let timeoutId;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`Timed out during ${label}.`)), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function closeTransientPage(page, label) {
  if (!page || page.isClosed()) return;
  await withTimeout(page.close(), label, 5_000);
}

function step(message) {
  process.stdout.write(`✓ ${message}\n`);
}

function overlayStamp(snapshot) {
  const generation = snapshot?.generation;
  const revision = snapshot?.revision;
  assert.ok(Number.isSafeInteger(generation) && generation >= 1, `invalid generation: ${generation}`);
  assert.ok(Number.isSafeInteger(revision) && revision >= 0, `invalid revision: ${revision}`);
  return { generation, revision };
}

function compareOverlayStamps(left, right) {
  return left.generation === right.generation
    ? left.revision - right.revision
    : left.generation - right.generation;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// `stopOn(error)` ends the wait at once for an error that waiting cannot
// cure (a page whose frame Chrome detached), so the caller can re-acquire it.
async function waitFor(check, { timeoutMs = DEFAULT_TIMEOUT_MS, intervalMs = 100, label, stopOn = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      if (stopOn?.(error)) throw error;
      lastError = error;
    }
    await delay(intervalMs);
  }
  const suffix = lastError ? ` Last error: ${lastError.message}` : "";
  throw new Error(`Timed out waiting for ${label || "condition"}.${suffix}`);
}

function chromeCandidates() {
  const configured = process.env.E2E_CHROME_PATH || process.env.CHROME_PATH;
  const candidates = configured ? [configured] : [];
  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"
    );
  } else if (process.platform === "win32") {
    for (const root of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
      if (root) candidates.push(join(root, "Google", "Chrome", "Application", "chrome.exe"));
    }
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser"
    );
  }
  return candidates;
}

function resolveChrome() {
  const executablePath = chromeCandidates().find((candidate) => candidate && existsSync(candidate));
  if (!executablePath) {
    throw new Error("Chrome was not found. Set E2E_CHROME_PATH to a Chrome 140+ executable.");
  }
  const versionResult = spawnSync(executablePath, ["--version"], { encoding: "utf8" });
  const versionText = `${versionResult.stdout || ""} ${versionResult.stderr || ""}`.trim();
  const majorVersion = Number(/(?:Chrome|Chromium)\s+(\d+)/i.exec(versionText)?.[1]);
  if (!Number.isInteger(majorVersion) || majorVersion < MINIMUM_CHROME_VERSION) {
    throw new Error(`Chrome ${MINIMUM_CHROME_VERSION}+ is required; found ${versionText || "unknown version"}.`);
  }
  return { executablePath, majorVersion, versionText };
}

function fixtureHtml({ title, heading, text, scriptUrl = "" }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    <style>body { min-height: 1100px; margin: 0; font: 16px/1.6 system-ui, sans-serif; } main { max-width: 760px; margin: 40px auto; padding: 24px; }</style>${
      scriptUrl ? `\n    <script async src="${escapeHtml(scriptUrl)}"></script>` : ""
    }
  </head>
  <body>
    <main id="fixture">
      <h1>${escapeHtml(heading)}</h1>
      <p id="fixtureText">${escapeHtml(text)}</p>
    </main>
  </body>
</html>`;
}

async function startFixtureServer() {
  const server = http.createServer((request, response) => {
    const path = new URL(request.url || "/", "http://127.0.0.1").pathname;
    if (path === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (path.startsWith("/api/")) {
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end(JSON.stringify({ ok: true, path }));
      return;
    }

    const policyFixture = path === "/idle-policy";
    const strictCspFixture = path === "/strict-csp";
    const productFixture = path.startsWith("/products/");
    const body = fixtureHtml(
      policyFixture
        ? { title: "E2E Privacy Policy", heading: "Privacy Policy", text: SAFE_POLICY_TEXT }
        : productFixture
          ? {
              title: "E2E Product",
              heading: "Product",
              text: "This controlled product page loads one analytics script.",
              scriptUrl: TRACKER_SCRIPT_URL
            }
        : strictCspFixture
          ? {
              title: "E2E Strict CSP",
              heading: "Strict CSP fixture",
              text: "This controlled page blocks page scripts, styles, connections, frames, and objects."
            }
          : {
              title: "E2E Ordinary Page",
              heading: "Ordinary page",
              text: "This controlled page intentionally contains no complete privacy policy or terms document."
            }
    );
    const headers = {
      "content-type": "text/html; charset=utf-8",
      // BFCache stores a live document rather than an HTTP response; avoid
      // no-store so the lifecycle boundary can be exercised in real Chrome.
      "cache-control": "no-cache"
    };
    if (strictCspFixture) {
      headers["content-security-policy"] =
        "default-src 'none'; base-uri 'none'; connect-src 'none'; font-src 'none'; form-action 'none'; frame-src 'none'; img-src 'none'; object-src 'none'; script-src 'none'; style-src 'none'";
    }
    response.writeHead(200, headers);
    response.end(body);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  };
}

// Names the wait in the error, so a CI timeout says which step stalled.
async function labeledWait(promise, label) {
  try {
    return await promise;
  } catch (error) {
    if (error?.name === "TimeoutError") throw new Error(`Timed out waiting for ${label}`, { cause: error });
    throw error;
  }
}

const WORKER_URL_PATH = "/src/background.js";
const WORKER_GENERATION_KEY = "__unveilyE2eWorkerGeneration";
const FORCED_STOP_AFTER_MS = 3_000;

function settleWithin(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("no answer")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

// Errors that mean the page or worker instance behind a handle is gone
// (Chrome closed, replaced or detached it), not that a condition is unmet.
function isDetachedError(error) {
  return /\bdetached\b|Target closed|Session closed|No target with given id|Execution context was destroyed|Cannot find context/i.test(
    String(error?.message || error || "")
  );
}

async function openWorkerSession(target) {
  const session = await target.createCDPSession();
  const { targetInfo } = await session.send("Target.getTargetInfo");
  // A worker that Chrome starts while a debugger is attached waits for it;
  // this is a no-op for a running worker.
  await session.send("Runtime.runIfWaitingForDebugger").catch(() => {});
  return { session, targetInfo };
}

async function evaluateInSession(session, fn, args) {
  const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
    expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}

// A handle to the extension service worker over its own CDP session.
// Chrome can restart an MV3 worker under the same target id; Puppeteer's
// cached Target.worker() session then points at the stopped instance, while a
// new session reaches the new one. Only evaluate() and close() are needed.
// With `reacquire` (the browser and extension id), an evaluate whose session
// Chrome closed under a restart is sent once more to the running worker,
// looked up again; a restart the test makes itself uses a plain handle.
async function attachServiceWorker(target, reacquire = null) {
  let current = await openWorkerSession(target);
  const handle = {
    target,
    async evaluate(fn, ...args) {
      try {
        return await evaluateInSession(current.session, fn, args);
      } catch (error) {
        if (!reacquire || !isDetachedError(error)) throw error;
        const live = reacquire.browser.targets().find((candidate) => isExtensionWorker(candidate, reacquire.extensionId));
        if (!live) throw error;
        await current.session.detach().catch(() => {});
        current = await openWorkerSession(live);
        handle.target = live;
        return evaluateInSession(current.session, fn, args);
      }
    },
    // Same as Puppeteer's WebWorker.close() for service workers: close the
    // target, then detach so the worker is allowed to stop.
    async close() {
      await current.session.connection()?.send("Target.closeTarget", { targetId: current.targetInfo.targetId });
      await current.session.detach().catch(() => {});
    },
    detach: () => current.session.detach().catch(() => {})
  };
  return handle;
}

const isExtensionWorker = (target, extensionId) =>
  target.type() === "service_worker" && target.url() === `chrome-extension://${extensionId}${WORKER_URL_PATH}`;

async function extensionWorker(browser, extensionId) {
  const target = await labeledWait(
    browser.waitForTarget((candidate) => isExtensionWorker(candidate, extensionId), { timeout: DEFAULT_TIMEOUT_MS }),
    "the extension service worker"
  );
  return { target, worker: await attachServiceWorker(target, { browser, extensionId }) };
}

// Stops the extension service worker and returns a promise for its next
// instance. The next instance is recognized by a fresh global scope (the
// marker set here is gone), not by target identity, because Chrome may bring
// the worker back under the same target. If the old instance still answers
// after a few seconds, it is stopped through the DevTools ServiceWorker domain
// and woken again with a read-only message from the extension's options page.
async function stopExtensionWorker({ browser, extensionId, worker, extensionPage }) {
  const token = `restart-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await worker.evaluate(
    (key, value) => {
      globalThis[key] = value;
    },
    WORKER_GENERATION_KEY,
    token
  );
  await worker.close().catch(() => {});
  return { restarted: nextExtensionWorker({ browser, extensionId, token, extensionPage }) };
}

async function nextExtensionWorker({ browser, extensionId, token, extensionPage }) {
  const started = Date.now();
  let forced = false;
  let seen = "none";
  while (Date.now() - started < DEFAULT_TIMEOUT_MS) {
    const states = [];
    let previousStillRunning = false;
    for (const target of browser.targets().filter((candidate) => isExtensionWorker(candidate, extensionId))) {
      let candidate = null;
      try {
        candidate = await settleWithin(attachServiceWorker(target), 2_000);
        const isPrevious = await settleWithin(
          candidate.evaluate((key, value) => globalThis[key] === value, WORKER_GENERATION_KEY, token),
          2_000
        );
        if (!isPrevious) {
          await candidate.detach();
          return { target, worker: await attachServiceWorker(target, { browser, extensionId }) };
        }
        previousStillRunning = true;
        states.push("previous instance still running");
      } catch {
        states.push("not answering");
      }
      await candidate?.detach();
    }
    seen = states.join(", ") || "none";
    if (previousStillRunning && !forced && Date.now() - started > FORCED_STOP_AFTER_MS) {
      forced = true;
      const session = await extensionPage.createCDPSession();
      try {
        await session.send("ServiceWorker.enable");
        await session.send("ServiceWorker.stopAllWorkers");
      } finally {
        await session.detach().catch(() => {});
      }
      await settleWithin(
        extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" })),
        5_000
      ).catch(() => {});
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for the restarted extension service worker; service workers: ${seen}${forced ? " (after a forced stop)" : ""}`);
}

async function tabForUrl(worker, url) {
  const tab = await worker.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({ url: targetUrl });
    return tabs[0] || null;
  }, url);
  assert.ok(Number.isInteger(tab?.id), `Chrome tab was not found for ${url}`);
  assert.ok(Number.isInteger(tab?.windowId), `Chrome window was not found for ${url}`);
  return tab;
}

async function activateTab(worker, tabId) {
  await worker.evaluate(async (targetTabId) => {
    await chrome.tabs.update(targetTabId, { active: true });
  }, tabId);
}

async function createTab(worker, { windowId, url, active = true }) {
  return worker.evaluate(async (createProperties) => {
    const tab = await chrome.tabs.create(createProperties);
    return { id: tab.id, windowId: tab.windowId, url: tab.url };
  }, { windowId, url, active });
}

async function badgeState(worker, tabId) {
  return worker.evaluate(async (targetTabId) => ({
    text: await chrome.action.getBadgeText({ tabId: targetTabId }),
    color: await chrome.action.getBadgeBackgroundColor({ tabId: targetTabId })
  }), tabId);
}

async function waitForBadge(worker, tabId, expectedText, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return waitFor(async () => {
    const state = await badgeState(worker, tabId);
    return state.text === expectedText ? state : null;
  }, { timeoutMs, label: `badge ${expectedText} on tab ${tabId}` });
}

// The toolbar as Chrome reports it for a tab: badge text, colour and title.
// Chrome has no getIcon, so the title tells the mascot (level words) from
// the logo (plain name); the icon paths themselves are checked separately.
async function toolbarState(worker, tabId) {
  return worker.evaluate(async (targetTabId) => ({
    text: await chrome.action.getBadgeText({ tabId: targetTabId }),
    color: await chrome.action.getBadgeBackgroundColor({ tabId: targetTabId }),
    title: await chrome.action.getTitle({ tabId: targetTabId })
  }), tabId);
}

// Mascot mode: the level's title and no badge text.
async function waitForToolbarMascot(worker, tabId, level, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let latest = null;
  try {
    return await waitFor(async () => {
      latest = await toolbarState(worker, tabId);
      return latest.text === "" && TOOLBAR_TITLES[level].test(latest.title) ? latest : null;
    }, { timeoutMs, label: `the ${level} mascot on the toolbar of tab ${tabId}` });
  } catch (error) {
    throw new Error(`${error.message} Last toolbar: ${JSON.stringify(latest)}`);
  }
}

// Logo mode (the page badge is on): today's badge word and colour, plain title.
async function waitForToolbarLogo(worker, tabId, level, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let latest = null;
  try {
    const state = await waitFor(async () => {
      latest = await toolbarState(worker, tabId);
      return latest.text === BADGES[level].text && latest.title === PLAIN_TOOLBAR_TITLE ? latest : null;
    }, { timeoutMs, label: `the logo with ${BADGES[level].text} on the toolbar of tab ${tabId}` });
    assert.deepEqual(state.color, BADGES[level].rgba);
    return state;
  } catch (error) {
    throw new Error(`${error.message} Last toolbar: ${JSON.stringify(latest)}`);
  }
}

// Every icon the worker can set loads in Chrome (a missing or wrongly based
// path makes setIcon fail). Set on a scratch tab that is closed afterwards.
async function verifyToolbarIconPaths(worker, extensionPage, windowId) {
  const paths = await extensionPage.evaluate(async () => {
    const icons = await import(chrome.runtime.getURL("src/toolbarIcon.js"));
    const sets = [icons.LOGO_ICON_PATHS, icons.DEFAULT_ICON_PATHS];
    for (const state of icons.TOOLBAR_ICON_STATES) {
      for (let index = 0; index <= icons.lastFrameIndex(state); index += 1) sets.push(icons.framePaths(state, index));
    }
    return sets;
  });
  const scratch = await createTab(worker, { windowId, url: "about:blank", active: false });
  try {
    const failures = await worker.evaluate(async ({ tabId, sets }) => {
      const failed = [];
      for (const path of sets) {
        try {
          await chrome.action.setIcon({ tabId, path });
        } catch (error) {
          failed.push(`${JSON.stringify(path)}: ${error?.message || error}`);
        }
      }
      return failed;
    }, { tabId: scratch.id, sets: paths });
    assert.deepEqual(failures, [], "every toolbar icon path loads");
    return paths.length;
  } finally {
    await worker.evaluate(async (tabId) => chrome.tabs.remove(tabId).catch(() => {}), scratch.id);
  }
}

// The page mascot's picture came from the worker and decoded in the page
// (a page CSP must not block it).
async function waitForPagePicture(worker, tabId, state) {
  return waitForOverlay(
    worker,
    tabId,
    (overlay) => overlay.snapshot?.image === state && overlay.snapshot?.imageWidth > 0,
    `the ${state} mascot picture decoded on tab ${tabId}`
  );
}

async function networkActivity(extensionPage, tabId) {
  return extensionPage.evaluate(
    async (targetTabId) => chrome.runtime.sendMessage({ type: "GET_NETWORK_ACTIVITY", tabId: targetTabId }),
    tabId
  );
}

async function setObservationEnabledFromOptions(optionsPage, worker, enabled) {
  await optionsPage.waitForFunction(
    () => {
      const checkbox = document.querySelector("#observationEnabled");
      const button = document.querySelector("#saveObservationSettingsButton");
      return checkbox instanceof HTMLInputElement && button instanceof HTMLButtonElement && !button.disabled;
    },
    { timeout: DEFAULT_TIMEOUT_MS }
  );
  await optionsPage.evaluate((checked) => {
    const checkbox = document.querySelector("#observationEnabled");
    const button = document.querySelector("#saveObservationSettingsButton");
    if (!(checkbox instanceof HTMLInputElement) || !(button instanceof HTMLButtonElement)) {
      throw new Error("Observation controls are unavailable");
    }
    checkbox.checked = checked;
    button.click();
  }, enabled);
  await waitFor(
    () =>
      worker.evaluate(async (expected) => {
        const stored = await chrome.storage.local.get("observationSettings");
        return stored?.observationSettings?.enabled === expected;
      }, enabled),
    { label: `observation setting ${enabled ? "ON" : "OFF"} from the real options page` }
  );
}

async function setCompanionOverlayEnabledFromStorage(extensionPage, worker, enabled) {
  await extensionPage.evaluate(
    async ({ storageKey, nextEnabled }) => {
      await chrome.storage.local.set({ [storageKey]: nextEnabled });
    },
    { storageKey: COMPANION_OVERLAY_ENABLED_KEY, nextEnabled: enabled }
  );
  await waitFor(
    () =>
      worker.evaluate(async ({ storageKey, expected }) => {
        const stored = await chrome.storage.local.get(storageKey);
        return stored?.[storageKey] === expected;
      }, { storageKey: COMPANION_OVERLAY_ENABLED_KEY, expected: enabled }),
    { label: `companion preference ${enabled ? "ON" : "OFF"} in trusted extension storage` }
  );
}

async function companionPreferenceState(popup) {
  return popup.evaluate(async (storageKey) => ({
    stored: (await chrome.storage.local.get(storageKey))?.[storageKey],
    runtime: await chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" })
  }), COMPANION_OVERLAY_ENABLED_KEY);
}

async function contentObservationActive(worker, tabId) {
  return worker.evaluate(async (targetTabId) => {
    try {
      return await chrome.tabs.sendMessage(targetTabId, { type: "PAGE_CONTEXT_CHANGED" });
    } catch {
      return null;
    }
  }, tabId);
}

async function waitForContentObservation(worker, tabId, active) {
  return waitFor(async () => {
    const response = await contentObservationActive(worker, tabId);
    return response?.ok === active ? response : null;
  }, { label: `content observation ${active ? "active" : "inactive"} on tab ${tabId}` });
}

async function installContentMessageTrace(worker, tabId) {
  await worker.evaluate((targetTabId) => {
    if (globalThis.__unveilyE2eContentMessageListener) {
      chrome.runtime.onMessage.removeListener(globalThis.__unveilyE2eContentMessageListener);
    }
    globalThis.__unveilyE2eContentMessages = [];
    globalThis.__unveilyE2eContentMessageListener = (message, sender) => {
      if (sender?.tab?.id !== targetTabId || typeof message?.type !== "string") return;
      globalThis.__unveilyE2eContentMessages.push({
        type: message.type,
        documentId: typeof sender.documentId === "string" ? sender.documentId : "",
        url: typeof sender.url === "string" ? sender.url : ""
      });
    };
    chrome.runtime.onMessage.addListener(globalThis.__unveilyE2eContentMessageListener);
  }, tabId);
}

async function resetContentMessageTrace(worker) {
  await worker.evaluate(() => {
    globalThis.__unveilyE2eContentMessages = [];
  });
}

async function contentMessageTrace(worker) {
  return worker.evaluate(() => globalThis.__unveilyE2eContentMessages || []);
}

async function openPopup({ browser, extension, extensionId, page }) {
  const existingTargets = new Set(browser.targets());
  const popupTargetPromise = labeledWait(
    browser.waitForTarget(
      (target) =>
        !existingTargets.has(target) &&
        target.url() === `chrome-extension://${extensionId}/src/popup.html`,
      { timeout: DEFAULT_TIMEOUT_MS }
    ),
    "the extension popup target"
  );
  await withTimeout(page.triggerExtensionAction(extension), "extension action trigger", 5_000);
  const target = await popupTargetPromise;
  const popup = await target.asPage();
  await labeledWait(
    popup.waitForSelector("#verdict .verdict-card", { timeout: DEFAULT_TIMEOUT_MS }),
    "the popup's verdict card"
  );
  return popup;
}

async function openMoreMenu(popup) {
  if (await popup.$eval("#moreMenu", (menu) => menu.hidden)) await popup.click("#moreMenuButton");
  await popup.waitForFunction(
    () => !document.querySelector("#moreMenu").hidden &&
      document.querySelector("#moreMenuButton").getAttribute("aria-expanded") === "true",
    { timeout: DEFAULT_TIMEOUT_MS }
  );
}

// The page-badge switch lives on the settings page.
async function waitForSettingsBadgeSwitch(optionsPage, enabled) {
  await optionsPage.waitForFunction(
    (expected) => {
      const toggle = document.querySelector("#companionOverlayEnabled");
      return toggle instanceof HTMLInputElement && !toggle.disabled && toggle.checked === expected;
    },
    { timeout: DEFAULT_TIMEOUT_MS },
    enabled
  );
}

// The page-badge preference as the worker answers it to the settings page:
// what the switch must show.
async function savedBadgePreference(optionsPage) {
  return optionsPage.evaluate(async () => chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" }));
}

async function settingsBadgeSwitchState(optionsPage) {
  return optionsPage.evaluate(() => {
    const toggle = document.querySelector("#companionOverlayEnabled");
    return {
      present: toggle instanceof HTMLInputElement,
      checked: toggle?.checked === true,
      disabled: toggle?.disabled !== false,
      status: document.querySelector("#status")?.textContent?.trim() || ""
    };
  });
}

// Clicked in place: bringing the settings tab forward would hide the page
// under test, whose scans idle while hidden. Each wait is on the real
// condition: first the worker's saved preference is the opposite of the
// target, and the switch shows it and can be used; the settings page reads
// the preference once when it loads, so if that read failed (the switch stays
// disabled) or the page shows another state, the page is reloaded to read it
// again. After the click, the worker must answer the new preference and the
// switch must show it; a failed save fails the step with the page's status.
async function toggleOverlayFromSettings(optionsPage, enabled) {
  await waitFor(async () => {
    const saved = await savedBadgePreference(optionsPage);
    return saved?.ok === true && saved.enabled === !enabled;
  }, { label: `the saved page-badge preference ${enabled ? "OFF" : "ON"} before the click` });
  const shows = (state, expected) => state.present && !state.disabled && state.checked === expected;
  let state = await settingsBadgeSwitchState(optionsPage);
  if (!shows(state, !enabled)) {
    try {
      state = await waitFor(async () => {
        const current = await settingsBadgeSwitchState(optionsPage);
        return shows(current, !enabled) ? current : null;
      }, { timeoutMs: 2_000, label: "the settings switch to show the saved preference" });
    } catch {
      process.stdout.write(`↻ the settings switch showed ${JSON.stringify(state)} while the saved preference is ${enabled ? "OFF" : "ON"}; reloading settings to read it again\n`);
      await optionsPage.reload({ waitUntil: "domcontentloaded" });
      await waitForSettingsBadgeSwitch(optionsPage, !enabled);
    }
  }
  await optionsPage.$eval("#companionOverlayEnabled", (toggle) => toggle.click());
  let latest = null;
  try {
    await waitFor(async () => {
      latest = { saved: await savedBadgePreference(optionsPage), page: await settingsBadgeSwitchState(optionsPage) };
      return latest.saved?.ok === true && latest.saved.enabled === enabled && shows(latest.page, enabled);
    }, { label: `the page badge ${enabled ? "ON" : "OFF"} saved and shown in settings` });
  } catch (error) {
    throw new Error(`${error.message} Last state: ${JSON.stringify(latest)}`);
  }
}

async function popupAnalysisState(popup) {
  return popup.evaluate(() => {
    const card = document.querySelector("#verdict .verdict-card");
    return {
      level: card?.dataset.level || "",
      sentence: card?.querySelector(".verdict-sentence")?.textContent?.trim() || "",
      host: document.querySelector("#siteHost")?.textContent?.trim() || "",
      status: document.querySelector("#status")?.textContent?.trim() || "",
      areas: Array.from(document.querySelectorAll("#areas > li[data-area]"), (area) => ({
        id: area.dataset.area,
        state: area.dataset.state
      })),
      shownText: ["#verdict", "#areas", "#actions"]
        .map((selector) => document.querySelector(selector)?.textContent || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
      oldControls: document.querySelectorAll(
        "#analyzePageButton, #analyzeCookiesButton, #analyzePasteButton, .mode-button, #menuToggleButton"
      ).length
    };
  });
}

// The popup analyses the page as soon as it opens; done means a verdict
// level, a sentence, and three areas none of which is still loading.
async function waitForCompletedPopupAnalysis(popup) {
  let latest = null;
  try {
    const state = await waitFor(async () => {
      latest = await popupAnalysisState(popup);
      return Object.hasOwn(LEVEL_SCORES, latest.level) &&
        latest.sentence.length > 0 &&
        latest.areas.length === 3 &&
        latest.areas.every((area) => area.state !== "loading")
        ? latest
        : null;
    }, { label: "a completed verdict in the real popup", stopOn: isDetachedError });
    return { ...state, score: LEVEL_SCORES[state.level] };
  } catch (error) {
    if (isDetachedError(error)) throw error;
    throw new Error(`${error.message} Last popup state: ${JSON.stringify(latest)}`);
  }
}

// Across an MV3 worker restart Chrome can detach the popup's frame while the
// popup is still open (its page is re-created), or close it. The popup is
// then found again by its target, or opened again for the same page, and the
// same step runs on it: no condition or assertion is skipped. Only frame
// loss is recovered, once per step; any other error fails the run.
async function reacquirePopup({ browser, extension, extensionId, page, previous }) {
  const popupUrl = `chrome-extension://${extensionId}/src/popup.html`;
  for (const target of browser.targets().filter((candidate) => candidate.url() === popupUrl)) {
    const candidate = await target.asPage().catch(() => null);
    if (!candidate || candidate === previous || candidate.isClosed()) continue;
    const live = await candidate
      .waitForSelector("#verdict .verdict-card", { timeout: 2_000 })
      .then(() => true, () => false);
    if (live) return candidate;
  }
  if (previous && !previous.isClosed()) await previous.close().catch(() => {});
  return openPopup({ browser, extension, extensionId, page });
}

async function inLivePopup(context, popup, label, action) {
  try {
    return { popup, value: await action(popup) };
  } catch (error) {
    if (!isDetachedError(error) && !popup.isClosed()) throw error;
    process.stdout.write(`↻ ${label}: Chrome detached the popup (${String(error?.message || error).split("\n")[0]}); found it again\n`);
    const reacquired = await reacquirePopup({ ...context, previous: popup });
    return { popup: reacquired, value: await action(reacquired) };
  }
}

async function openPopupAcrossRestart(context) {
  try {
    return await openPopup(context);
  } catch (error) {
    if (!isDetachedError(error)) throw error;
    process.stdout.write(`↻ popup opened during the worker restart lost its frame (${String(error?.message || error).split("\n")[0]}); opening it again\n`);
    return reacquirePopup({ ...context, previous: null });
  }
}

async function setPopupLanguage(popup, value) {
  await openMoreMenu(popup);
  await popup.select("#uiLanguageSelect", value);
}

async function verifyPopupScrolling(popup) {
  const before = await popup.evaluate(() => {
    const scrollingElement = document.scrollingElement || document.documentElement;
    scrollingElement.scrollTop = 0;
    return {
      before: scrollingElement.scrollTop,
      documentScrollHeight: document.documentElement.scrollHeight,
      documentClientHeight: document.documentElement.clientHeight,
      scrollHeight: scrollingElement.scrollHeight,
      clientHeight: scrollingElement.clientHeight
    };
  });
  await popup.mouse.move(200, 300);
  await popup.mouse.wheel({ deltaY: Math.max(800, before.scrollHeight) });
  const after = await waitFor(
    () => popup.evaluate(() => (document.scrollingElement || document.documentElement).scrollTop || 0),
    { label: "popup wheel scrolling" }
  );
  await popup.evaluate(() => {
    (document.scrollingElement || document.documentElement).scrollTop = 0;
  });
  return { ...before, after };
}

async function overlayState(worker, tabId) {
  return worker.evaluate(async (targetTabId) => {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTabId, frameIds: [0] },
      world: "ISOLATED",
      func: () => {
        const api = globalThis.__unveilyCompanionOverlay;
        const ownedHosts = globalThis.__unveilyCompanionOverlayOwnedHosts;
        const allElements = Array.from(document.querySelectorAll("*"));
        const hosts = ownedHosts ? allElements.filter((element) => ownedHosts.has(element)) : [];
        const host = hosts[0] || null;
        const rect = host?.getBoundingClientRect();
        const style = host ? getComputedStyle(host) : null;
        return {
          apiAvailable: Boolean(api?.snapshot),
          ownedHostCount: hosts.length,
          snapshot: api?.snapshot?.() || null,
          viewport: { width: innerWidth, height: innerHeight },
          host: host
            ? {
                tagName: host.tagName,
                id: host.id,
                className: host.className,
                childElementCount: host.childElementCount,
                shadowRootIsNull: host.shadowRoot === null,
                stateAttributes: Array.from(host.attributes)
                  .map((attribute) => attribute.name)
                  .filter((name) => name === "role" || name.startsWith("aria-") || name.startsWith("data-")),
                rect: {
                  left: rect.left,
                  top: rect.top,
                  right: rect.right,
                  bottom: rect.bottom,
                  width: rect.width,
                  height: rect.height
                },
                computed: {
                  position: style.position,
                  left: style.left,
                  bottom: style.bottom,
                  width: style.width,
                  height: style.height,
                  pointerEvents: style.pointerEvents,
                  zIndex: style.zIndex
                }
              }
            : null
        };
      }
    });
    return results[0]?.result || null;
  }, tabId);
}

async function waitForOverlay(worker, tabId, predicate, label) {
  let latest = null;
  try {
    return await waitFor(async () => {
      latest = await overlayState(worker, tabId);
      return latest && predicate(latest) ? latest : null;
    }, { label });
  } catch (error) {
    throw new Error(`${error.message} Last overlay state: ${JSON.stringify(latest)}`);
  }
}

function assertMountedOverlayLayout(state) {
  assert.equal(state.apiAvailable, true);
  assert.equal(state.ownedHostCount, 1, "the top document must contain exactly one owned overlay host");
  assert.equal(state.snapshot?.enabled, true);
  assert.equal(state.snapshot?.mounted, true);
  assert.equal(state.snapshot?.protocolFailedClosed, false);
  overlayStamp(state.snapshot);
  assert.ok(state.host);
  assert.equal(state.host.tagName, "DIV");
  assert.equal(state.host.id, "");
  assert.equal(state.host.className, "");
  assert.equal(state.host.childElementCount, 0, "the closed shadow UI must not leak into light DOM");
  assert.equal(state.host.shadowRootIsNull, true, "the overlay shadow root must be closed");
  assert.deepEqual(state.host.stateAttributes, [], "the page-visible host must not expose risk state attributes");
  assert.equal(state.host.computed.position, "fixed");
  assert.equal(state.host.computed.left, "16px");
  assert.equal(state.host.computed.bottom, "16px");
  assert.equal(state.host.computed.width, "56px");
  assert.equal(state.host.computed.height, "56px");
  assert.equal(state.host.computed.pointerEvents, "none");
  assert.equal(state.host.computed.zIndex, "2147483647");
  assert.equal(state.host.rect.width, 56);
  assert.equal(state.host.rect.height, 56);
  assert.equal(state.host.rect.left, 16);
  assert.equal(state.viewport.height - state.host.rect.bottom, 16);
}

async function riskContextForUrl(extensionPage, targetUrl) {
  return extensionPage.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({ url });
    const tab = tabs[0];
    if (!tab?.id || !tab.url) throw new Error(`Target tab is unavailable: ${url}`);
    const frame = await chrome.webNavigation.getFrame({ tabId: tab.id, frameId: 0 });
    if (!frame?.documentId) throw new Error(`Target document is unavailable: ${url}`);
    const { documentUrlFingerprint } = await import(chrome.runtime.getURL("src/backgroundSecurity.js"));
    return {
      tabId: tab.id,
      url: tab.url,
      documentFingerprint: documentUrlFingerprint(tab.url),
      documentId: frame.documentId
    };
  }, targetUrl);
}

async function publishSyntheticRiskForContext(extensionPage, context, score) {
  return extensionPage.evaluate(async ({ pageContext, riskScore }) => {
    const level = riskScore >= 67 ? "high" : riskScore >= 34 ? "medium" : "low";
    return chrome.runtime.sendMessage({
      type: "SET_RISK_INDICATOR",
      tabId: pageContext.tabId,
      indicator: {
        level,
        score: riskScore,
        source: "popup-page",
        url: pageContext.url,
        documentFingerprint: pageContext.documentFingerprint,
        documentId: pageContext.documentId
      }
    });
  }, { pageContext: context, riskScore: score });
}

async function publishSyntheticRisk(extensionPage, targetUrl, score) {
  const context = await riskContextForUrl(extensionPage, targetUrl);
  return publishSyntheticRiskForContext(extensionPage, context, score);
}

async function waitForOverlayScore(worker, tabId, score) {
  return waitForOverlay(
    worker,
    tabId,
    (state) => state.ownedHostCount === 1 && state.snapshot?.score === score,
    `overlay score ${score} on tab ${tabId}`
  );
}

// The overlay shows the popup's final verdict (not its "analyzing" state)
// published after `previousStamp`.
async function waitForVerdictOverlayAfterStamp(worker, tabId, previousStamp, score) {
  return waitForOverlay(
    worker,
    tabId,
    (state) => {
      const snapshot = state.snapshot;
      if (
        state.ownedHostCount !== 1 ||
        snapshot?.status !== (score === null ? "unknown" : "ready") ||
        snapshot?.score !== score ||
        !Number.isSafeInteger(snapshot.generation) ||
        !Number.isSafeInteger(snapshot.revision)
      ) {
        return false;
      }
      return compareOverlayStamps(
        { generation: snapshot.generation, revision: snapshot.revision },
        previousStamp
      ) > 0;
    },
    `terminal popup verdict on tab ${tabId}`
  );
}

async function waitForPersistedRisk(worker, { tabId, url, score, source }) {
  const key = `observationSessionTabV4:${tabId}`;
  const expected = {
    storageKey: key,
    navigationOrigin: new URL(url).origin,
    expectedScore: score,
    expectedSource: source
  };
  try {
    return await waitFor(
      () =>
        worker.evaluate(async ({ storageKey, navigationOrigin, expectedScore, expectedSource }) => {
          const stored = (await chrome.storage.session.get(storageKey))[storageKey];
          let storedOrigin = "";
          try {
            storedOrigin = new URL(stored?.session?.navigationKey || "").origin;
          } catch {
            return false;
          }
          return storedOrigin === navigationOrigin &&
            stored?.session?.navigationKey === stored?.riskIndicator?.url &&
            stored?.riskIndicator?.score === expectedScore &&
            stored?.riskIndicator?.source === expectedSource;
        }, expected),
      { label: `persisted risk ${score} on tab ${tabId}` }
    );
  } catch (error) {
    const stored = await worker.evaluate(async (storageKey) => {
      const all = await chrome.storage.session.get(null);
      return { keys: Object.keys(all).sort(), shard: all[storageKey] || null };
    }, key);
    throw new Error(`${error.message} Stored session: ${JSON.stringify(stored)}`);
  }
}

async function run() {
  const chrome = resolveChrome();
  const fixture = await startFixtureServer();
  const profileDirectory = await mkdtemp(join(tmpdir(), "unveily-companion-e2e-"));
  let browser = null;

  try {
    browser = await puppeteer.launch({
      executablePath: chrome.executablePath,
      headless: process.env.E2E_HEADLESS === "1",
      userDataDir: profileDirectory,
      enableExtensions: true,
      defaultViewport: { width: 1200, height: 900 },
      args: [
        "--enable-unsafe-extension-debugging",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-component-update",
        "--disable-sync",
        "--metrics-recording-only",
        `--host-resolver-rules=MAP ${TRACKER_HOST} ~NOTFOUND`
      ]
    });

    const extensionId = await browser.installExtension(REPOSITORY_ROOT);
    const extension = (await browser.extensions()).get(extensionId);
    assert.ok(extension?.enabled, "unpacked extension must be enabled");
    assert.equal(extension.name, "unveily");
    const initialWorker = await extensionWorker(browser, extensionId);
    let workerTarget = initialWorker.target;
    let worker = initialWorker.worker;
    step(`loaded unpacked extension ${extensionId} in ${chrome.versionText}`);

    // A first install opens the welcome page, not settings; its button
    // opens settings.
    const optionsUrl = `chrome-extension://${extensionId}/src/options.html`;
    const welcomeTarget = await browser.waitForTarget(
      (target) => target.url() === `chrome-extension://${extensionId}/src/welcome.html`,
      { timeout: DEFAULT_TIMEOUT_MS }
    );
    const welcomePage = await welcomeTarget.asPage();
    assert.match(await welcomePage.title(), /unveily/i);
    assert.equal(browser.targets().some((target) => target.url() === optionsUrl), false, "settings do not open on install");
    await welcomePage.waitForFunction(
      () => document.querySelector("#uiLanguageSelect")?.disabled === false &&
        document.querySelectorAll("#steps > li").length === 4 &&
        document.querySelector("#steps > li:nth-child(4) #consentAutoReject[type=checkbox][role=switch]")?.checked === false &&
        document.querySelector("#steps > li:nth-child(4) #cookieBlockAuto[type=checkbox][role=switch]")?.checked === false &&
        document.querySelectorAll("#badgeLegend .toolbar-mascot").length === 5 &&
        document.querySelectorAll("#logoLegend .toolbar-badge").length === 4 &&
        Array.from(document.querySelectorAll(".brand-logo, #badgeLegend img, #logoLegend img")).every((image) => image.complete && image.naturalWidth > 0),
      { timeout: DEFAULT_TIMEOUT_MS }
    );
    const optionsTargetPromise = browser.waitForTarget((target) => target.url() === optionsUrl, {
      timeout: DEFAULT_TIMEOUT_MS
    });
    await welcomePage.click("#openSettingsButton");
    const extensionPage = await (await optionsTargetPromise).asPage();
    assert.match(await extensionPage.title(), /unveily/i);
    await waitForSettingsBadgeSwitch(extensionPage, false);
    const auditLink = await extensionPage.$eval("#siteAuditLink", (link) => ({
      href: link.getAttribute("href"),
      rel: link.getAttribute("rel"),
      target: link.getAttribute("target")
    }));
    assert.ok(SITE_AUDIT_URLS.includes(auditLink.href), JSON.stringify(auditLink));
    assert.deepEqual([auditLink.rel, auditLink.target], ["noopener noreferrer", "_blank"]);
    assert.equal(await extensionPage.$eval("#advancedSettings", (details) => details.open), false);
    // The cookie section starts off: both switches unchecked, no blocked
    // sites, and neither "모두 해제" nor "권한 해제" shown (no permission yet).
    // The permission is optional, so installing asks for nothing.
    const cookieSection = await extensionPage.evaluate(() => ({
      auto: document.querySelector("#cookieTitle ~ .switch-row #consentAutoReject")?.checked,
      block: document.querySelector("#cookieBlockAuto")?.checked,
      rows: document.querySelectorAll("#cookieBlockList > :not(.empty)").length,
      empty: document.querySelectorAll("#cookieBlockList > .empty").length,
      clearHidden: document.querySelector("#cookieBlockClearAll")?.hidden,
      releaseHidden: document.querySelector("#cookieBlockReleasePermission")?.hidden
    }));
    assert.deepEqual(cookieSection, { auto: false, block: false, rows: 0, empty: 1, clearHidden: true, releaseHidden: true });
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    assert.deepEqual(manifest.optional_permissions, ["contentSettings"]);
    assert.equal(manifest.permissions.includes("contentSettings"), false);
    assert.equal(await worker.evaluate(() => chrome.permissions.contains({ permissions: ["contentSettings"] })), false);
    await closeTransientPage(welcomePage, "welcome page close");
    step("verified a clean install opens the welcome page (not settings), whose button opens settings with the badge off");

    // The worker can't read media queries: settings records the system's
    // reduce-motion setting in trusted storage on load and on change.
    const storedMotion = () => worker.evaluate(async () => (await chrome.storage.local.get("prefersReducedMotion")).prefersReducedMotion);
    await waitFor(async () => (await storedMotion()) === false, { label: "the reduce-motion setting recorded as false" });
    await extensionPage.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await waitFor(async () => (await storedMotion()) === true, { label: "the reduce-motion setting recorded as true" });
    await extensionPage.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
    await waitFor(async () => (await storedMotion()) === false, { label: "the reduce-motion setting recorded as false again" });
    step("verified settings records the system's reduce-motion setting for the worker, on load and on change");

    const policyUrl = `${fixture.baseUrl}/idle-policy`;
    const policyPage = await browser.newPage();
    await policyPage.goto(policyUrl, { waitUntil: "domcontentloaded" });
    await policyPage.bringToFront();
    const policyTab = await tabForUrl(worker, policyUrl);
    await activateTab(worker, policyTab.id);

    const defaultOverlay = await waitForOverlay(
      worker,
      policyTab.id,
      (state) => state.apiAvailable && state.snapshot?.enabled === false,
      "disabled overlay initialization in a clean profile"
    );
    assert.equal(defaultOverlay.ownedHostCount, 0);
    assert.equal(defaultOverlay.snapshot?.mounted, false);
    assert.equal(defaultOverlay.host, null);
    step("verified a clean profile does not inject an overlay host by default");

    // The page badge is off: the toolbar shows the low mascot, no badge text.
    await waitForToolbarMascot(worker, policyTab.id, "low");
    const iconSets = await verifyToolbarIconPaths(worker, extensionPage, policyTab.windowId);
    step(`verified the automatic scan shows the low mascot on the toolbar with no badge text, and all ${iconSets} toolbar icon sets load`);
    const hiddenPageUrl = `${fixture.baseUrl}/ordinary-hidden`;
    const hiddenTab = await createTab(worker, {
      windowId: policyTab.windowId,
      url: hiddenPageUrl,
      active: true
    });
    const hiddenTarget = await browser.waitForTarget((target) => target.url() === hiddenPageUrl, {
      timeout: DEFAULT_TIMEOUT_MS
    });
    const hiddenPage = await hiddenTarget.asPage();
    await waitFor(
      () => policyPage.evaluate(() => document.visibilityState === "hidden"),
      { label: "policy tab to become hidden" }
    );
    const hiddenPopup = await openPopup({ browser, extension, extensionId, page: hiddenPage });
    const networkBeforeHidden = await networkActivity(hiddenPopup, policyTab.id);
    assert.equal(networkBeforeHidden?.ok, true, JSON.stringify(networkBeforeHidden));
    // Both path segments are on the request minimizer's semantic allowlist, so
    // the exact value-free probe remains identifiable without retaining secrets.
    const hiddenProbeUrl = `${fixture.baseUrl}/api/metrics`;
    assert.equal(
      (networkBeforeHidden?.requests || []).some((request) => request?.url === hiddenProbeUrl),
      false,
      "the unique hidden-tab probe must not exist in the baseline"
    );
    await policyPage.evaluate((text) => {
      document.querySelector("#fixtureText").textContent = text;
    }, HIGH_RISK_POLICY_TEXT);
    await policyPage.evaluate(async (url) => {
      const response = await fetch(url, { cache: "no-store" });
      await response.text();
    }, hiddenProbeUrl);
    await waitFor(async () => {
      const activity = await networkActivity(hiddenPopup, policyTab.id);
      return (activity?.requests || []).some((request) => request?.url === hiddenProbeUrl);
    }, { label: "the exact value-free network probe in a hidden tab" });
    await delay(HIDDEN_SCAN_WAIT_MS);
    const idleToolbar = await toolbarState(worker, policyTab.id);
    assert.ok(idleToolbar.text === "" && TOOLBAR_TITLES.low.test(idleToolbar.title), `hidden policy scan must remain idle: ${JSON.stringify(idleToolbar)}`);
    await closeTransientPage(hiddenPopup, "hidden-tab popup close");
    await activateTab(worker, policyTab.id);
    await waitFor(
      () => policyPage.evaluate(() => document.visibilityState === "visible"),
      { label: "policy tab to become visible" }
    );
    await waitForToolbarMascot(worker, policyTab.id, "high", 8_000);
    step("verified hidden-tab DOM scans idle/resume while value-free network observation continues");

    const popup = await openPopup({ browser, extension, extensionId, page: policyPage });
    assert.equal(await popup.$("#companionOverlayToggleButton, [data-action='overlay']"), null, "the badge switch is not in the popup");
    const completedAnalysis = await waitForCompletedPopupAnalysis(popup);
    assert.equal(completedAnalysis.oldControls, 0, "the mode buttons and menu toggle are gone");
    assert.equal(completedAnalysis.host, "127.0.0.1");
    assert.deepEqual(completedAnalysis.areas.map((area) => area.id), ["behavior", "policy", "terms"]);
    assert.equal(
      completedAnalysis.areas.find((area) => area.id === "policy")?.state,
      "ready",
      "the open policy page is used as the privacy policy"
    );
    assert.ok(completedAnalysis.score !== null, JSON.stringify(completedAnalysis));
    await waitForToolbarMascot(worker, policyTab.id, completedAnalysis.level);
    // The popup's own brand: the logo in the header and the verdict's mascot
    // beside the level word, on the first screen.
    const popupBrand = await popup.evaluate(() => {
      const logo = document.querySelector(".brand-logo");
      const mascot = document.querySelector("#verdict .verdict-mascot");
      const card = document.querySelector("#verdict .verdict-card").getBoundingClientRect();
      return {
        logo: { alt: logo?.alt, loaded: Boolean(logo?.complete && logo.naturalWidth > 0), height: logo?.getBoundingClientRect().height },
        mascot: mascot && {
          className: mascot.className,
          hidden: mascot.getAttribute("aria-hidden"),
          image: getComputedStyle(mascot).backgroundImage,
          size: [mascot.offsetWidth, mascot.offsetHeight],
          beforeWord: Boolean(mascot.compareDocumentPosition(document.querySelector("#verdict .level-word")) & Node.DOCUMENT_POSITION_FOLLOWING)
        },
        cardBottom: card.bottom,
        viewportHeight: innerHeight
      };
    });
    assert.deepEqual(popupBrand.logo, { alt: "unveily", loaded: true, height: 22 }, JSON.stringify(popupBrand));
    assert.match(popupBrand.mascot.className, new RegExp(`^verdict-mascot mascot-${completedAnalysis.level}\\b`));
    assert.equal(popupBrand.mascot.hidden, "true");
    assert.match(popupBrand.mascot.image, new RegExp(`/src/brand/popup/${completedAnalysis.level}\\.webp`));
    assert.deepEqual(popupBrand.mascot.size, [96, 96]);
    assert.equal(popupBrand.mascot.beforeWord, true);
    assert.ok(popupBrand.cardBottom <= popupBrand.viewportHeight, `the verdict card fits the first screen: ${JSON.stringify(popupBrand)}`);
    step(`rendered the verdict on open (${completedAnalysis.level}: ${completedAnalysis.sentence}) with its mascot and the logo, and set the ${completedAnalysis.level} mascot on the toolbar`);

    // Review Focus 1 in real Chrome: the results already on screen follow a
    // language switch made in the ⋯ menu.
    await setPopupLanguage(popup, "ko");
    await waitFor(async () => /[가-힣]/.test((await popupAnalysisState(popup)).shownText), { label: "Korean results" });
    await setPopupLanguage(popup, "en");
    await waitFor(async () => {
      const shown = (await popupAnalysisState(popup)).shownText;
      return shown.length > 0 && !/[가-힣]/.test(shown);
    }, { label: "the same results re-rendered in English" });
    await setPopupLanguage(popup, "auto");
    await popup.click("#moreMenuButton");
    step("switched the popup language and re-rendered the results already on screen");

    await popup.click('[data-action="toggle-area"][data-area="policy"]');
    await popup.waitForFunction(
      () => document.querySelector('[data-action="toggle-area"][data-area="policy"]')?.getAttribute("aria-expanded") === "true" &&
        !document.querySelector("#area-policy-details").hidden,
      { timeout: DEFAULT_TIMEOUT_MS }
    );
    const scroll = await verifyPopupScrolling(popup);
    assert.ok(
      scroll.documentScrollHeight > scroll.documentClientHeight,
      `popup document must overflow vertically: ${JSON.stringify(scroll)}`
    );
    assert.ok(scroll.scrollHeight > scroll.clientHeight, `popup must expose a scroll range: ${JSON.stringify(scroll)}`);
    assert.ok(scroll.after > scroll.before, `popup scrollTop must change: ${JSON.stringify(scroll)}`);
    step("expanded the policy area in place and scrolled the popup");

    await toggleOverlayFromSettings(extensionPage, true);
    const mountedOverlay = await waitForOverlayScore(worker, policyTab.id, completedAnalysis.score);
    assertMountedOverlayLayout(mountedOverlay);
    assertPageBadgeLevel(mountedOverlay.snapshot, completedAnalysis.level);
    await waitForPagePicture(worker, policyTab.id, completedAnalysis.level);
    await waitForToolbarLogo(worker, policyTab.id, completedAnalysis.level);
    step(`turned the page badge on in settings; the page shows the ${completedAnalysis.level} mascot (mark ${PAGE_MARKS[completedAnalysis.level].mark}, picture from the worker) in one closed 56px bottom-left host, and the toolbar switched to the logo with ${BADGES[completedAnalysis.level].text}`);

    // The page badge speaks the language chosen in unveily, whatever Chrome's
    // own language is: the worker sends its words on every language switch.
    for (const [locale, korean] of [["en", false], ["ko", true]]) {
      await setPopupLanguage(popup, locale);
      const spoken = await waitForOverlay(
        worker,
        policyTab.id,
        (state) => {
          const text = state.snapshot?.ariaLabel || "";
          return state.ownedHostCount === 1 &&
            state.snapshot?.score === completedAnalysis.score &&
            text.includes("unveily") &&
            /[가-힣]/.test(text) === korean;
        },
        `the page badge in ${locale}`
      );
      assertPageBadgeLevel(spoken.snapshot, completedAnalysis.level);
    }
    await setPopupLanguage(popup, "auto");
    step("switched the language and the page badge followed (English, then Korean)");

    let previousColorStamp = overlayStamp(mountedOverlay.snapshot);
    for (const score of SYNTHETIC_SCORES) {
      const response = await publishSyntheticRisk(popup, policyUrl, score);
      assert.equal(response?.ok, true, JSON.stringify(response));
      const state = await waitForOverlayScore(worker, policyTab.id, score);
      const stamp = overlayStamp(state.snapshot);
      assert.ok(
        compareOverlayStamps(stamp, previousColorStamp) > 0,
        `overlay stamp must advance: ${JSON.stringify(previousColorStamp)} -> ${JSON.stringify(stamp)}`
      );
      previousColorStamp = stamp;
      assertPageBadgeLevel(state.snapshot, levelForScore(score));
      assertMountedOverlayLayout(state);
      await waitForPagePicture(worker, policyTab.id, levelForScore(score));
      const toolbar = await waitForToolbarLogo(worker, policyTab.id, levelForScore(score));
      assert.equal(state.snapshot.level, levelForScore(score), `page mascot and toolbar badge show the same level: ${JSON.stringify(toolbar)}`);
    }
    step("verified the page mascot shows ✓/!/! in the toolbar frames' colours, with no number, for 0/25/50/75/100, and the toolbar logo the matching OK/!/!!");

    await toggleOverlayFromSettings(extensionPage, false);
    const removedOverlay = await waitForOverlay(
      worker,
      policyTab.id,
      (state) => state.snapshot?.enabled === false && state.ownedHostCount === 0,
      "overlay removal after popup toggle off"
    );
    assert.equal(removedOverlay.snapshot?.mounted, false);
    // The badge is off: the same tab's toolbar goes back to the mascot at once.
    await waitForToolbarMascot(worker, policyTab.id, "high");
    const whileDisabledResponse = await publishSyntheticRisk(popup, policyUrl, 75);
    assert.equal(whileDisabledResponse?.ok, true, JSON.stringify(whileDisabledResponse));
    await delay(200);
    assert.equal((await overlayState(worker, policyTab.id)).ownedHostCount, 0);
    await toggleOverlayFromSettings(extensionPage, true);
    const restoredOverlay = await waitForOverlayScore(worker, policyTab.id, 75);
    assertMountedOverlayLayout(restoredOverlay);
    await waitForToolbarLogo(worker, policyTab.id, "high");
    step("verified OFF removes the host and switches the toolbar to the mascot, and ON restores the latest tab score and the logo");

    await closeTransientPage(popup, "policy popup close");
    const reopenUrl = `${fixture.baseUrl}/ordinary-reopen`;
    await activateTab(worker, hiddenTab.id);
    await hiddenPage.bringToFront();
    await hiddenPage.goto(reopenUrl, { waitUntil: "domcontentloaded" });
    const reopenedPopup = await openPopup({
      browser,
      extension,
      extensionId,
      page: hiddenPage
    });
    const reopenedAnalysis = await waitForCompletedPopupAnalysis(reopenedPopup);
    assert.equal(reopenedAnalysis.host, "127.0.0.1");
    assert.equal(reopenedAnalysis.areas.find((area) => area.id === "policy")?.state, "not_found");
    assert.equal(reopenedAnalysis.oldControls, 0);
    const reopenedOverlay = await waitForOverlay(
      worker,
      hiddenTab.id,
      (state) =>
        state.ownedHostCount === 1 &&
        state.snapshot?.source === "page-analysis" &&
        state.snapshot?.score === reopenedAnalysis.score,
      "page-analysis overlay after navigation and popup reopen"
    );
    assertMountedOverlayLayout(reopenedOverlay);
    await closeTransientPage(reopenedPopup, "reopened popup close");
    step("analysed a newly opened page as soon as the popup opened, with no remembered mode, and reflected it in the overlay");

    await activateTab(worker, policyTab.id);
    await policyPage.bringToFront();
    await installContentMessageTrace(worker, policyTab.id);
    await waitForContentObservation(worker, policyTab.id, true);
    step("armed content lifecycle tracing before BFCache navigation");

    await policyPage.evaluate(() => {
      globalThis.__unveilyE2ePageHidePersisted = null;
      globalThis.__unveilyE2ePageShowPersisted = null;
      addEventListener("pagehide", (event) => {
        globalThis.__unveilyE2ePageHidePersisted = event.persisted;
      }, { once: true });
      addEventListener("pageshow", (event) => {
        globalThis.__unveilyE2ePageShowPersisted = event.persisted;
      }, { once: true });
    });
    const bfcacheDestinationUrl = `${fixture.baseUrl}/ordinary-bfcache-destination`;
    await policyPage.goto(bfcacheDestinationUrl, { waitUntil: "domcontentloaded" });
    const bfcacheDestinationOverlay = await waitForOverlay(
      worker,
      policyTab.id,
      (state) => state.ownedHostCount === 1 && state.snapshot?.enabled === true,
      "enabled overlay in the BFCache destination document"
    );
    assertMountedOverlayLayout(bfcacheDestinationOverlay);
    step("entered the BFCache destination with the prior observation-enabled document frozen");
    await setCompanionOverlayEnabledFromStorage(extensionPage, worker, false);
    await waitForOverlay(
      worker,
      policyTab.id,
      (state) => state.ownedHostCount === 0 && state.snapshot?.enabled === false,
      "disabled overlay in the BFCache destination document"
    );
    await setObservationEnabledFromOptions(extensionPage, worker, false);
    await waitForContentObservation(worker, policyTab.id, false);
    step("disabled automatic observation from the real options page while the prior document was frozen");
    await policyPage.goBack({ waitUntil: "domcontentloaded", timeout: DEFAULT_TIMEOUT_MS });
    await waitFor(
      () => policyPage.evaluate((expectedUrl) => location.href === expectedUrl, policyUrl),
      { label: "the original policy document to return from BFCache" }
    );
    const bfcacheEvents = await policyPage.evaluate(() => ({
      pagehidePersisted: globalThis.__unveilyE2ePageHidePersisted,
      pageshowPersisted: globalThis.__unveilyE2ePageShowPersisted
    }));
    assert.deepEqual(bfcacheEvents, { pagehidePersisted: true, pageshowPersisted: true });
    const restoredDisabledOverlay = await waitForOverlay(
      worker,
      policyTab.id,
      (state) =>
        state.apiAvailable &&
        state.ownedHostCount === 0 &&
        state.snapshot?.enabled === false &&
        state.snapshot?.mounted === false,
      "authoritative OFF state in the restored BFCache document"
    );
    assert.equal(restoredDisabledOverlay.snapshot.protocolFailedClosed, false);
    await waitForContentObservation(worker, policyTab.id, false);
    step("restored the BFCache document with overlay and automatic observation both OFF");
    await resetContentMessageTrace(worker);
    await policyPage.evaluate(() => {
      const text = document.querySelector("#fixtureText");
      text.append(document.createTextNode(" BFCache restored while observation is disabled."));
    });
    await delay(1_500);
    const disabledRestoreMessages = await contentMessageTrace(worker);
    assert.equal(
      disabledRestoreMessages.some((message) => message.type === "PAGE_RISK_SCAN"),
      false,
      `a restored OFF document must not scan DOM mutations: ${JSON.stringify(disabledRestoreMessages)}`
    );

    await setObservationEnabledFromOptions(extensionPage, worker, true);
    await waitForContentObservation(worker, policyTab.id, true);
    await waitFor(
      async () =>
        (await contentMessageTrace(worker)).some((message) => message.type === "PAGE_RISK_SCAN"),
      { label: "automatic page scan after observation is explicitly re-enabled" }
    );
    step("confirmed restored OFF DOM mutations stay idle and an explicit ON restarts scanning");

    await setCompanionOverlayEnabledFromStorage(extensionPage, worker, true);
    const bfcacheReenabledOverlay = await waitForOverlay(
      worker,
      policyTab.id,
      (state) => state.ownedHostCount === 1 && state.snapshot?.enabled === true,
      "companion re-enable after the BFCache observation boundary"
    );
    assertMountedOverlayLayout(bfcacheReenabledOverlay);
    step("verified BFCache DOM-work suspension, restored OFF idling, and explicit observation reactivation");

    const ordinaryUrl = `${fixture.baseUrl}/ordinary-tab-isolation`;
    const ordinaryTab = await createTab(worker, {
      windowId: policyTab.windowId,
      url: ordinaryUrl,
      active: true
    });
    const ordinaryTarget = await browser.waitForTarget((target) => target.url() === ordinaryUrl, {
      timeout: DEFAULT_TIMEOUT_MS
    });
    const ordinaryPage = await ordinaryTarget.asPage();
    let ordinaryInitial;
    try {
      ordinaryInitial = await waitForOverlay(
        worker,
        ordinaryTab.id,
        (state) => state.ownedHostCount === 1 && state.snapshot?.score === null,
        "unknown overlay in a second tab"
      );
    } catch (error) {
      const diagnosticPopup = await openPopup({ browser, extension, extensionId, page: ordinaryPage });
      const preference = await companionPreferenceState(diagnosticPopup);
      await closeTransientPage(diagnosticPopup, "tab-isolation diagnostic popup close");
      throw new Error(`${error.message} Companion preference: ${JSON.stringify(preference)}`);
    }
    assertMountedOverlayLayout(ordinaryInitial);
    const ordinaryInitialStamp = overlayStamp(ordinaryInitial.snapshot);
    const ordinaryPopup = await openPopup({ browser, extension, extensionId, page: ordinaryPage });
    const ordinaryAnalysis = await waitForCompletedPopupAnalysis(ordinaryPopup);
    await waitForVerdictOverlayAfterStamp(worker, ordinaryTab.id, ordinaryInitialStamp, ordinaryAnalysis.score);
    const restoredPolicyResponse = await publishSyntheticRisk(ordinaryPopup, policyUrl, 75);
    assert.equal(restoredPolicyResponse?.ok, true, JSON.stringify(restoredPolicyResponse));
    await waitForOverlayScore(worker, policyTab.id, 75);
    const ordinaryResponse = await publishSyntheticRisk(ordinaryPopup, ordinaryUrl, 25);
    assert.equal(ordinaryResponse?.ok, true, JSON.stringify(ordinaryResponse));
    await waitForOverlayScore(worker, ordinaryTab.id, 25);
    assert.equal((await overlayState(worker, policyTab.id)).snapshot?.score, 75);
    const policyResponse = await publishSyntheticRisk(ordinaryPopup, policyUrl, 100);
    assert.equal(policyResponse?.ok, true, JSON.stringify(policyResponse));
    await waitForOverlayScore(worker, policyTab.id, 100);
    assert.equal((await overlayState(worker, ordinaryTab.id)).snapshot?.score, 25);
    step("verified risk updates remain isolated between two live tabs");

    assert.deepEqual(await companionPreferenceState(ordinaryPopup), {
      stored: true,
      runtime: { ok: true, enabled: true }
    });
    await closeTransientPage(ordinaryPopup, "tab-isolation popup close");

    const staleSourceUrl = `${fixture.baseUrl}/ordinary-stale-source`;
    const staleDestinationUrl = `${fixture.baseUrl}/ordinary-stale-destination`;
    const staleTab = await createTab(worker, {
      windowId: policyTab.windowId,
      url: staleSourceUrl,
      active: true
    });
    const staleTarget = await browser.waitForTarget((target) => target.url() === staleSourceUrl, {
      timeout: DEFAULT_TIMEOUT_MS
    });
    const stalePage = await staleTarget.asPage();
    let staleInitial;
    try {
      staleInitial = await waitForOverlay(
        worker,
        staleTab.id,
        (state) => state.ownedHostCount === 1 && state.snapshot?.score === null,
        "stale-source initial overlay"
      );
    } catch (error) {
      const diagnosticPopup = await openPopup({ browser, extension, extensionId, page: stalePage });
      const preference = await companionPreferenceState(diagnosticPopup);
      await closeTransientPage(diagnosticPopup, "stale-source diagnostic popup close");
      throw new Error(`${error.message} Companion preference: ${JSON.stringify(preference)}`);
    }
    const staleInitialStamp = overlayStamp(staleInitial.snapshot);
    const staleSourcePopup = await openPopup({ browser, extension, extensionId, page: stalePage });
    const staleSourceAnalysis = await waitForCompletedPopupAnalysis(staleSourcePopup);
    await waitForVerdictOverlayAfterStamp(worker, staleTab.id, staleInitialStamp, staleSourceAnalysis.score);
    const staleContext = await riskContextForUrl(staleSourcePopup, staleSourceUrl);
    const currentResponse = await publishSyntheticRiskForContext(staleSourcePopup, staleContext, 50);
    assert.equal(currentResponse?.ok, true, JSON.stringify(currentResponse));
    await waitForOverlayScore(worker, staleTab.id, 50);
    await closeTransientPage(staleSourcePopup, "stale-source popup close");
    await stalePage.goto(staleDestinationUrl, { waitUntil: "domcontentloaded" });
    const staleDestinationInitial = await waitForOverlay(
      worker,
      staleTab.id,
      (state) => state.ownedHostCount === 1 && state.snapshot?.score === null,
      "new-document unknown overlay"
    );
    const staleDestinationInitialStamp = overlayStamp(staleDestinationInitial.snapshot);
    const staleDestinationPopup = await openPopup({ browser, extension, extensionId, page: stalePage });
    const staleDestinationAnalysis = await waitForCompletedPopupAnalysis(staleDestinationPopup);
    await waitForVerdictOverlayAfterStamp(
      worker,
      staleTab.id,
      staleDestinationInitialStamp,
      staleDestinationAnalysis.score
    );
    const rejectedStaleResponse = await publishSyntheticRiskForContext(staleDestinationPopup, staleContext, 100);
    assert.equal(rejectedStaleResponse?.ok, false);
    assert.equal(rejectedStaleResponse?.error, "Stale page context");
    await delay(300);
    assert.equal((await overlayState(worker, staleTab.id)).snapshot?.score, staleDestinationAnalysis.score);
    assert.equal((await overlayState(worker, policyTab.id)).snapshot?.score, 100);
    step("verified stale-document results are rejected without contaminating another tab");

    const strictCspUrl = `${fixture.baseUrl}/strict-csp`;
    const strictCspTab = await createTab(worker, {
      windowId: policyTab.windowId,
      url: strictCspUrl,
      active: false
    });
    await browser.waitForTarget((target) => target.url() === strictCspUrl, { timeout: DEFAULT_TIMEOUT_MS });
    const strictCspOverlay = await waitForOverlay(
      worker,
      strictCspTab.id,
      (state) => state.ownedHostCount === 1 && state.snapshot?.enabled === true,
      "overlay under a strict page CSP"
    );
    assertMountedOverlayLayout(strictCspOverlay);
    const strictResponse = await publishSyntheticRisk(staleDestinationPopup, strictCspUrl, 50);
    assert.equal(strictResponse?.ok, true, JSON.stringify(strictResponse));
    const strictReady = await waitForOverlayScore(worker, strictCspTab.id, 50);
    assertPageBadgeLevel(strictReady.snapshot, "medium");
    await waitForPagePicture(worker, strictCspTab.id, "medium");
    step("verified the isolated overlay lifecycle on a strict-CSP page, where the mascot picture still decodes");

    await waitForPersistedRisk(worker, {
      tabId: policyTab.id,
      url: policyUrl,
      score: 100,
      source: "popup-page"
    });
    await waitForPersistedRisk(worker, {
      tabId: strictCspTab.id,
      url: strictCspUrl,
      score: 50,
      source: "popup-page"
    });
    await closeTransientPage(staleDestinationPopup, "stale-destination popup close");

    // Ruling R40 in real Chrome: a page whose address carries a product id
    // keeps its own request and the tracker it loads through the commit and
    // the popup's look at the tab, so what the page did is judged. The tab
    // stays open; its record is checked again after the worker restart.
    const productUrl = `${fixture.baseUrl}/products/12345`;
    const productKey = `${fixture.baseUrl}/:segment/:id`;
    const productTab = await createTab(worker, { windowId: policyTab.windowId, url: productUrl, active: true });
    const productPage = await (await browser.waitForTarget((target) => target.url() === productUrl, {
      timeout: DEFAULT_TIMEOUT_MS
    })).asPage();
    await productPage.waitForFunction(() => document.readyState === "complete", { timeout: DEFAULT_TIMEOUT_MS });
    const productPopup = await openPopup({ browser, extension, extensionId, page: productPage });
    const productAnalysis = await waitForCompletedPopupAnalysis(productPopup);
    const productActivity = await networkActivity(productPopup, productTab.id);
    const productRequests = (productActivity?.requests || []).map((request) => [request.type, request.url]);
    assert.equal(
      productAnalysis.areas.find((area) => area.id === "behavior")?.state,
      "ready",
      `the behavior area is judged, not "not enough information": ${JSON.stringify({ areas: productAnalysis.areas, productRequests })}`
    );
    assert.equal(productActivity?.session?.navigationKey, productKey);
    assert.ok(
      productRequests.some(([type, url]) => type === "main_frame" && url === productKey),
      `the page's own request is kept: ${JSON.stringify({ session: productActivity?.session, productRequests })}`
    );
    assert.ok(
      (productActivity?.requests || []).some((request) => request.type === "script" && request.host === TRACKER_HOST),
      JSON.stringify(productRequests)
    );
    assert.doesNotMatch((productActivity?.requests || []).map((request) => request.url).join(" "), /12345/);
    await closeTransientPage(productPopup, "product page popup close");
    step(`judged the behavior of a /products/12345 page from its own request and its tracker (${productAnalysis.level})`);

    const restartModeUrl = `${fixture.baseUrl}/idle-policy?mode-restart=1`;
    await hiddenPage.goto(restartModeUrl, { waitUntil: "domcontentloaded" });
    await activateTab(worker, hiddenTab.id);
    await hiddenPage.bringToFront();
    const beforeRestart = await overlayState(worker, policyTab.id);
    const beforeRestartStrict = await overlayState(worker, strictCspTab.id);
    const beforeRestartStamp = overlayStamp(beforeRestart.snapshot);
    const beforeRestartStrictStamp = overlayStamp(beforeRestartStrict.snapshot);
    // The product page's visit is saved, as the worker saves it, before it stops.
    await waitFor(
      () =>
        worker.evaluate(async ({ storageKey, key, trackerHost }) => {
          const stored = (await chrome.storage.session.get(storageKey))[storageKey];
          return stored?.session?.navigationKey === key &&
            (stored.requests || []).some((request) => request.type === "main_frame") &&
            (stored.requests || []).some((request) => request.host === trackerHost);
        }, { storageKey: `observationSessionTabV4:${productTab.id}`, key: productKey, trackerHost: TRACKER_HOST }),
      { label: "the product page's saved visit" }
    );
    const { restarted: restartedWorkerPromise } = await stopExtensionWorker({ browser, extensionId, worker, extensionPage });
    const restartPopupContext = { browser, extension, extensionId, page: hiddenPage };
    const restoredPagePopupPromise = openPopupAcrossRestart(restartPopupContext);
    const restarted = await restartedWorkerPromise;
    workerTarget = restarted.target;
    worker = restarted.worker;
    let restoredPagePopup = await restoredPagePopupPromise;
    const wake = await inLivePopup(restartPopupContext, restoredPagePopup, "waking the restarted worker from the popup", (livePopup) =>
      livePopup.evaluate(async () => ({
        companion: await chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" })
      }))
    );
    restoredPagePopup = wake.popup;
    const wakeResponse = wake.value;
    assert.deepEqual(wakeResponse?.companion, { ok: true, enabled: true });
    const startupPolicyState = await waitForOverlay(
      worker,
      policyTab.id,
      (state) =>
        state.ownedHostCount === 1 &&
        Number.isSafeInteger(state.snapshot?.generation) &&
        state.snapshot.generation > beforeRestartStamp.generation,
      "startup visibility broadcast to the existing policy document"
    );
    const startupStrictState = await waitForOverlay(
      worker,
      strictCspTab.id,
      (state) =>
        state.ownedHostCount === 1 &&
        Number.isSafeInteger(state.snapshot?.generation) &&
        state.snapshot.generation > beforeRestartStrictStamp.generation,
      "startup visibility broadcast to the existing strict-CSP document"
    );
    const startupPolicyStamp = overlayStamp(startupPolicyState.snapshot);
    const startupStrictStamp = overlayStamp(startupStrictState.snapshot);
    assert.ok(compareOverlayStamps(startupPolicyStamp, beforeRestartStamp) > 0);
    assert.ok(compareOverlayStamps(startupStrictStamp, beforeRestartStrictStamp) > 0);
    assert.equal(startupPolicyState.snapshot.score, 100);
    assert.equal(startupStrictState.snapshot.score, 50);

    const restoredAnalysis = await inLivePopup(
      restartPopupContext,
      restoredPagePopup,
      "the verdict in the popup opened across the restart",
      waitForCompletedPopupAnalysis
    );
    restoredPagePopup = restoredAnalysis.popup;
    const restoredPageAnalysis = restoredAnalysis.value;
    assert.equal(restoredPageAnalysis.host, "127.0.0.1");
    assert.equal(restoredPageAnalysis.areas.find((area) => area.id === "policy")?.state, "ready");
    const restoredPageOverlay = await waitForOverlay(
      worker,
      hiddenTab.id,
      (state) =>
        state.ownedHostCount === 1 &&
        state.snapshot?.source === "page-analysis" &&
        state.snapshot?.score === restoredPageAnalysis.score,
      "page-source overlay after worker restart and popup reopen"
    );
    assertMountedOverlayLayout(restoredPageOverlay);
    step("rendered the verdict and its allowlisted page-analysis source on a popup opened across an MV3 worker restart");

    // The restarted worker resumes the product page's visit from what it saved.
    const productRestore = await inLivePopup(
      restartPopupContext,
      restoredPagePopup,
      "the product page's record after the restart",
      (livePopup) => networkActivity(livePopup, productTab.id)
    );
    restoredPagePopup = productRestore.popup;
    const productAfterRestart = productRestore.value;
    const productRequestsAfterRestart = (productAfterRestart?.requests || []).map((request) => [request.type, request.url]);
    assert.deepEqual(
      {
        generation: productAfterRestart?.session?.generation,
        navigationKey: productAfterRestart?.session?.navigationKey,
        documentId: productAfterRestart?.session?.documentId
      },
      {
        generation: productActivity.session.generation,
        navigationKey: productKey,
        documentId: productActivity.session.documentId
      },
      `the same visit after the restart: ${JSON.stringify({ productAfterRestart, productRequestsAfterRestart })}`
    );
    for (const request of productRequests) {
      assert.ok(
        productRequestsAfterRestart.some(([type, url]) => type === request[0] && url === request[1]),
        `kept across the restart: ${JSON.stringify({ request, productRequestsAfterRestart })}`
      );
    }
    step("resumed the /products/12345 visit, its own request and its tracker, after the MV3 worker restart");

    const postRestartResponse = await publishSyntheticRisk(restoredPagePopup, policyUrl, 0);
    assert.equal(postRestartResponse?.ok, true, JSON.stringify(postRestartResponse));
    const afterRestart = await waitForOverlayScore(worker, policyTab.id, 0);
    const afterRestartStamp = overlayStamp(afterRestart.snapshot);
    assert.ok(
      compareOverlayStamps(afterRestartStamp, startupPolicyStamp) > 0,
      `overlay stamp must advance after restart: ${JSON.stringify(startupPolicyStamp)} -> ${JSON.stringify(afterRestartStamp)}`
    );
    assertPageBadgeLevel(afterRestart.snapshot, "low");
    step("verified startup broadcasts and lexicographically monotonic stamps after MV3 worker restart");
    await closeTransientPage(restoredPagePopup, "restored page-mode popup close");

    await activateTab(worker, policyTab.id);
    await policyPage.bringToFront();
    await waitForOverlayScore(worker, policyTab.id, 0);
    const screenshot = await policyPage.screenshot(
      process.env.E2E_SCREENSHOT_PATH ? { path: process.env.E2E_SCREENSHOT_PATH } : {}
    );
    assert.ok(screenshot.length > 1_000, "the actual fixture-page screenshot must contain rendered pixels");
    step(
      process.env.E2E_SCREENSHOT_PATH
        ? `saved actual page screenshot to ${process.env.E2E_SCREENSHOT_PATH}`
        : "captured the actual page with its rendered overlay"
    );

    const failClosedPopup = await openPopup({ browser, extension, extensionId, page: policyPage });
    await waitForCompletedPopupAnalysis(failClosedPopup);
    await worker.evaluate(async (storageKey) => {
      await chrome.storage.session.set({ [storageKey]: Number.MAX_SAFE_INTEGER });
    }, COMPANION_OVERLAY_GENERATION_KEY);
    const { restarted: failedGenerationWorkerPromise } = await stopExtensionWorker({ browser, extensionId, worker, extensionPage });
    const failClosedContext = { browser, extension, extensionId, page: policyPage };
    const failClosedWakePromise = inLivePopup(failClosedContext, failClosedPopup, "waking the worker after the failed reservation", (livePopup) =>
      livePopup.evaluate(async () => chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_PREFERENCE" }))
    );
    const failedGenerationWorker = await failedGenerationWorkerPromise;
    workerTarget = failedGenerationWorker.target;
    worker = failedGenerationWorker.worker;
    const failClosedWake = (await failClosedWakePromise).value;
    assert.equal(failClosedWake?.ok, true, JSON.stringify(failClosedWake));
    assert.equal(failClosedWake?.enabled, true, "the saved preference remains enabled during protocol failure");
    const failClosedPolicy = await waitForOverlay(
      worker,
      policyTab.id,
      (state) => state.ownedHostCount === 0 && state.snapshot?.protocolFailedClosed === true,
      "fail-closed host removal in the policy document"
    );
    const failClosedStrict = await waitForOverlay(
      worker,
      strictCspTab.id,
      (state) => state.ownedHostCount === 0 && state.snapshot?.protocolFailedClosed === true,
      "fail-closed host removal in the strict-CSP document"
    );
    assert.equal(failClosedPolicy.snapshot.enabled, false);
    assert.equal(failClosedPolicy.snapshot.mounted, false);
    assert.equal(failClosedStrict.snapshot.enabled, false);
    assert.equal(failClosedStrict.snapshot.mounted, false);
    step("verified generation-reservation failure latches existing documents OFF and removes their hosts");

    process.stdout.write(
      `\nCompanion overlay E2E passed in Chrome ${chrome.majorVersion}; extension ${extensionId}; fixture ${fixture.baseUrl}.\n`
    );

    await worker.evaluate(async (tabIds) => {
      await chrome.tabs.remove(tabIds.filter(Number.isInteger)).catch(() => {});
    }, [hiddenTab.id, ordinaryTab.id, staleTab.id, strictCspTab.id, productTab.id]).catch(() => {});
  } finally {
    if (browser) await browser.close().catch(() => {});
    await fixture.close().catch(() => {});
    await rm(profileDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
