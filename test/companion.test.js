import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const overlaySource = await readFile(
  new URL("../src/companionOverlay.js", import.meta.url),
  "utf8"
);

class FakeStyle {
  constructor() {
    this.values = new Map();
    this.priorities = new Map();
  }

  setProperty(name, value, priority = "") {
    this.values.set(name, String(value));
    this.priorities.set(name, String(priority));
  }

  getPropertyValue(name) {
    return this.values.get(name) || "";
  }

  getPropertyPriority(name) {
    return this.priorities.get(name) || "";
  }
}

class FakeShadowRoot {
  constructor(host, mode) {
    this.host = host;
    this.mode = mode;
    this.children = [];
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parentNode = this;
      node.rootNode = this;
      this.children.push(node);
    }
  }
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.className = "";
    this.parentNode = null;
    this.rootNode = null;
    this.style = new FakeStyle();
    this.textContent = "";
    this.connectedRoot = false;
    this.closedShadow = null;
    this.shadowRoot = null;
  }

  get isConnected() {
    if (this.connectedRoot) return true;
    let current = this.parentNode;
    while (current) {
      if (current.connectedRoot) return true;
      current = current.parentNode || current.host?.parentNode || null;
    }
    return false;
  }

  appendChild(node) {
    node.parentNode = this;
    node.rootNode = this.rootNode;
    this.children.push(node);
    return node;
  }

  attachShadow({ mode }) {
    const root = new FakeShadowRoot(this, mode);
    this.closedShadow = root;
    this.shadowRoot = mode === "open" ? root : null;
    return root;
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

  getRootNode() {
    return this.rootNode || this;
  }

  remove() {
    const siblings = this.parentNode?.children;
    if (Array.isArray(siblings)) {
      const index = siblings.indexOf(this);
      if (index >= 0) siblings.splice(index, 1);
    }
    this.parentNode = null;
  }
}

class FakeDocument {
  constructor() {
    this.documentElement = new FakeElement("html");
    this.documentElement.connectedRoot = true;
    this.documentElement.rootNode = this;
  }

  createElement(tagName) {
    return new FakeElement(tagName);
  }
}

function readyState(score, source = "page-analysis") {
  return {
    status: "ready",
    level: score >= 67 ? "high" : score >= 34 ? "medium" : "low",
    score,
    source,
    updatedAt: 1_700_000_000_000
  };
}

function executeOverlay({
  initialResponse = {
    ok: true,
    enabled: false,
    revision: 1,
    state: { status: "unknown", level: "unknown", score: null, source: "none" }
  },
  deferInitial = false,
  topFrame = true,
  chromeMessages = null,
  // The worker's answer to a picture request, or null to hold it.
  imageAnswer = (message) => ({ ok: true, state: message.state, dataUrl: fakeDataUrl(message.state) })
} = {}) {
  const withGeneration = (message) =>
    message && Number.isFinite(message.revision) && message.generation === undefined
      ? { ...message, generation: 1 }
      : message;
  const document = new FakeDocument();
  const listeners = [];
  const windowListeners = new Map();
  const requests = [];
  const imageRequests = [];
  const heldImageAnswers = [];
  const deferredCallbacks = [];
  let runtimeResponse = initialResponse;
  const runtime = {
    id: "test-extension",
    lastError: null,
    onMessage: {
      addListener(listener) {
        listeners.push(listener);
      }
    },
    sendMessage(message, callback) {
      if (message?.type === "GET_MASCOT_IMAGE") {
        imageRequests.push(structuredClone(message));
        const answer = imageAnswer(message);
        if (answer === null) heldImageAnswers.push({ message, callback });
        else callback(answer);
        return;
      }
      requests.push(message);
      if (deferInitial) deferredCallbacks.push(callback);
      else callback(withGeneration(runtimeResponse));
    }
  };
  const chrome = {
    i18n: {
      getMessage(key) {
        if (chromeMessages) return chromeMessages[key] || "";
        const messages = {
          companionUnknown: "Unknown does not mean safe.",
          companionAnalyzing: "Analyzing the current page.",
          companionPaused: "Always-on observation is paused.",
          companionExcluded: "The current site is excluded from observation.",
          companionUnsupported: "This page type cannot be analyzed.",
          companionUnavailable: "The companion state is unavailable.",
          companionLowRisk: "Low risk",
          companionCautionRisk: "Caution risk",
          companionHighRisk: "High risk"
        };
        return messages[key] || "";
      }
    },
    runtime
  };
  // Timers the tests run by hand (the picture retry).
  const timers = [];
  const sandbox = {
    addEventListener(type, listener) {
      const registered = windowListeners.get(type) || [];
      registered.push(listener);
      windowListeners.set(type, registered);
    },
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },
    chrome,
    document,
    WeakSet,
    console
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.top = topFrame ? sandbox : {};
  vm.runInNewContext(overlaySource, sandbox, { filename: "companionOverlay.js" });

  return {
    chrome,
    document,
    requests,
    imageRequests,
    heldImageAnswers,
    timers,
    runTimers() {
      for (const timer of timers.splice(0)) timer.callback();
    },
    sandbox,
    dispatch(message, sender = { id: runtime.id }) {
      let response;
      for (const listener of listeners) {
        listener(withGeneration(message), sender, (value) => {
          response = value;
        });
      }
      return response;
    },
    resolveInitial(response = initialResponse) {
      const callback = deferredCallbacks[0];
      assert.equal(typeof callback, "function");
      deferredCallbacks[0] = null;
      callback(withGeneration(response));
    },
    resolveDeferredRequest(index, response = initialResponse) {
      const callback = deferredCallbacks[index];
      assert.equal(typeof callback, "function");
      deferredCallbacks[index] = null;
      callback(withGeneration(response));
    },
    setRuntimeResponse(response) {
      runtimeResponse = response;
    },
    dispatchWindow(type, event = {}) {
      for (const listener of windowListeners.get(type) || []) listener(event);
    }
  };
}

function overlayHost(harness) {
  return harness.document.documentElement.children[0] || null;
}

// A short, valid-looking WebP data URL per state (the real ones come from the worker).
function fakeDataUrl(state) {
  return `data:image/webp;base64,${Buffer.from(`RIFF0000WEBP${state}`).toString("base64")}`;
}

// The badge inside the closed shadow root: [style, indicator]; the
// indicator holds the mascot picture and its corner mark.
function badgeParts(harness) {
  const indicator = overlayHost(harness)?.closedShadow?.children[1] || null;
  return {
    indicator,
    mascot: indicator?.children[0] || null,
    mark: indicator?.children[1] || null,
    label: indicator?.children[2] || null
  };
}

test("is a top-frame, display-only classic content script with a closed shadow root", () => {
  assert.doesNotMatch(overlaySource, /^\s*(?:import|export)\s/m);
  assert.match(overlaySource, /window\.top !== window/);
  assert.match(overlaySource, /attachShadow\(\{ mode: "closed" \}\)/);
  assert.match(overlaySource, /pointerEvents: "none"/);
  assert.doesNotMatch(overlaySource, /addEventListener\(["']click/);
  assert.doesNotMatch(overlaySource, /createElement\(["']button/);
  assert.doesNotMatch(overlaySource, /data-(?:status|score|color|source)/i);

  const frameHarness = executeOverlay({ topFrame: false });
  assert.equal(frameHarness.sandbox.__unveilyCompanionOverlay, undefined);
  assert.equal(frameHarness.requests.length, 0);
  assert.equal(overlayHost(frameHarness), null);
});

test("mounts one fixed 56px bottom-left host without exposing state in light DOM", () => {
  const harness = executeOverlay();
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0]?.type, "GET_COMPANION_OVERLAY_STATE");
  assert.equal(overlayHost(harness), null, "the companion is opt-in");

  const response = harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: true,
    revision: 2,
    state: { status: "unknown", level: "unknown", score: null, source: "none" }
  });
  assert.equal(response?.ok, true);
  const host = overlayHost(harness);
  assert.ok(host);
  assert.equal(harness.document.documentElement.children.length, 1);
  assert.equal(host.shadowRoot, null);
  assert.equal(host.closedShadow?.mode, "closed");
  assert.equal(host.children.length, 0);
  assert.deepEqual(Array.from(host.attributes), []);
  assert.equal(host.style.getPropertyValue("position"), "fixed");
  assert.equal(host.style.getPropertyValue("left"), "16px");
  assert.equal(host.style.getPropertyValue("bottom"), "16px");
  assert.equal(host.style.getPropertyValue("width"), "56px");
  assert.equal(host.style.getPropertyValue("height"), "56px");
  assert.equal(host.style.getPropertyValue("pointer-events"), "none");
  assert.equal(host.style.getPropertyPriority("pointer-events"), "important");
  assert.equal(harness.sandbox.__unveilyCompanionOverlayOwnedHosts.has(host), true);

  const snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.mounted, true);
  assert.equal(snapshot.status, "unknown");
  assert.equal(snapshot.score, null);
  assert.equal(snapshot.mascot, "unknown");
  assert.equal(snapshot.mark, "");
  assert.equal(snapshot.role, "status");
  assert.match(snapshot.ariaLabel, /safe/i);
});

// Ruling R29 with the mascot (design: mascot brand): the page badge shows the
// level as the mascot's picture and a small corner mark in the toolbar
// frames' colours: a green shield with a tick, a yellow "!" or a red "!".
// No score is shown, spoken or exposed as a meter value.
const LEVEL_MARKS = Object.freeze({
  low: { mark: "✓", color: "#2fa84f", shape: "shield", motion: "bob" },
  medium: { mark: "!", color: "#f2a516", shape: "round", motion: "tilt" },
  high: { mark: "!", color: "#e5484d", shape: "round", motion: "shake" }
});

test("shows the level as the mascot with its corner mark, never a number", () => {
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(0) }
  });
  let revision = 1;
  for (const [score, level] of [[0, "low"], [15, "low"], [25, "low"], [50, "medium"], [75, "high"], [85, "high"], [100, "high"]]) {
    revision += 1;
    harness.dispatch({
      type: "COMPANION_OVERLAY_STATE",
      revision,
      state: readyState(score, "page-analysis")
    });
    const snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
    assert.equal(snapshot.status, "ready");
    assert.equal(snapshot.level, level);
    assert.equal(snapshot.mascot, level, `score ${score}`);
    assert.equal(snapshot.mark, LEVEL_MARKS[level].mark, `score ${score}`);
    assert.equal(snapshot.color, LEVEL_MARKS[level].color, `score ${score}`);
    assert.equal(Object.hasOwn(snapshot, "text"), false, "no badge word any more");
    assert.equal(snapshot.role, "status");
    assert.equal(snapshot.source, "page-analysis");
    assert.equal(Object.hasOwn(snapshot, "ariaValueNow"), false);
    assert.doesNotMatch(snapshot.ariaLabel, /\d/, `no number is spoken: ${snapshot.ariaLabel}`);
    assert.match(snapshot.ariaLabel, { low: /Low/, medium: /Caution/, high: /High/ }[level]);

    const { indicator, mascot, mark } = badgeParts(harness);
    assert.equal(indicator.children.length, 3, "picture, mark and spoken label");
    assert.equal(mascot.tagName, "IMG");
    assert.equal(mascot.getAttribute("alt"), "", "the picture is decorative; the status carries the words");
    assert.equal(mascot.getAttribute("width"), "48");
    assert.equal(mascot.getAttribute("height"), "48");
    assert.equal(mascot.className, `mascot motion-${LEVEL_MARKS[level].motion}`);
    assert.equal(mark.tagName, "SPAN");
    assert.equal(mark.getAttribute("aria-hidden"), "true");
    assert.equal(mark.textContent, LEVEL_MARKS[level].mark);
    assert.equal(mark.className, `mark mark-${LEVEL_MARKS[level].shape}`);
    assert.equal(mark.style.backgroundColor, LEVEL_MARKS[level].color);
    // The live region's text, so a level change is announced (an
    // aria-label change alone generally is not).
    const label = badgeParts(harness).label;
    assert.equal(label.tagName, "SPAN");
    assert.equal(label.className, "label");
    assert.equal(label.getAttribute("aria-hidden"), null);
    assert.equal(label.textContent, snapshot.ariaLabel, `score ${score}`);
  }

  // What the badge holds as text: the decorative mark (hidden from screen
  // readers) and the spoken label, the same words as its name. No number.
  const { indicator, mascot, mark, label } = badgeParts(harness);
  assert.equal(indicator.children.length, 3);
  assert.equal(mascot.textContent, "");
  assert.equal(mark.textContent, "!");
  assert.equal(label.textContent, indicator.getAttribute("aria-label"));
  assert.doesNotMatch(label.textContent, /\d/);
  assert.equal(indicator.getAttribute("role"), "status");
  for (const attribute of ["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"]) {
    assert.equal(indicator.getAttribute(attribute), null, attribute);
  }
  assert.doesNotMatch(indicator.getAttribute("aria-label"), /\d/);

  // The level the worker sends wins over the score's band.
  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: revision + 1,
    state: { status: "ready", level: "high", score: 15, source: "page-analysis", updatedAt: 1 }
  });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().mascot, "high");
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().color, "#e5484d");

  // An explicit "unknown" level is the plain mascot (no mark) whatever score
  // comes with it, as on the toolbar (R33); only a state with no level at
  // all (an older worker) falls back to the score's band.
  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: revision + 2,
    state: { status: "ready", level: "unknown", score: 85, source: "page-analysis", updatedAt: 1 }
  });
  let snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
  assert.equal(snapshot.mascot, "unknown");
  assert.equal(snapshot.mark, "");
  assert.equal(snapshot.color, "#667085");
  assert.equal(snapshot.level, "unknown");
  assert.match(snapshot.ariaLabel, /safe/i);
  assert.equal(badgeParts(harness).mascot.className, "mascot");
  assert.equal(badgeParts(harness).mark.className, "mark mark-none");
  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: revision + 3,
    state: { status: "ready", score: 85, source: "page-analysis", updatedAt: 1 }
  });
  snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
  assert.equal(snapshot.mascot, "high");
});

test("asks the worker for a state's picture only while the badge shows, once per picture", () => {
  const harness = executeOverlay();
  assert.deepEqual(harness.imageRequests, [], "nothing is asked while the badge is off");
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 2, state: readyState(75) });
  assert.deepEqual(harness.imageRequests, [], "a state push alone does not show the badge");

  harness.dispatch({ type: "COMPANION_OVERLAY_VISIBILITY", enabled: true, revision: 3, state: readyState(25) });
  assert.deepEqual(harness.imageRequests, [{ type: "GET_MASCOT_IMAGE", state: "low" }]);
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), fakeDataUrl("low"));
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().image, "low");

  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 4, state: readyState(75) });
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 5, state: readyState(25) });
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 6, state: readyState(80) });
  assert.deepEqual(harness.imageRequests.map((request) => request.state), ["low", "high"], "each picture is asked for once");
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), fakeDataUrl("high"));

  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 7, state: { status: "analyzing", level: "analyzing", score: null, source: "none" } });
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 8, state: { status: "paused", level: "unknown", score: null, source: "none" } });
  assert.deepEqual(harness.imageRequests.map((request) => request.state), ["low", "high", "analyzing", "unknown"]);
  // Hidden again: a new host starts empty but reuses the pictures it has.
  harness.dispatch({ type: "COMPANION_OVERLAY_VISIBILITY", enabled: false, revision: 9, state: readyState(50) });
  harness.dispatch({ type: "COMPANION_OVERLAY_VISIBILITY", enabled: true, revision: 10, state: readyState(10) });
  assert.equal(harness.imageRequests.length, 4);
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), fakeDataUrl("low"));
});

test("a late or malformed picture answer never shows the wrong picture", () => {
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(25) },
    imageAnswer: () => null
  });
  assert.deepEqual(harness.imageRequests.map((request) => request.state), ["low"]);
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), null, "no picture before the answer");
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 2, state: readyState(90) });
  // The low answer arrives after the badge moved on to high.
  const [lowRequest, highRequest] = harness.heldImageAnswers;
  lowRequest.callback({ ok: true, state: "low", dataUrl: fakeDataUrl("low") });
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), null, "a picture for another state is kept, not shown");
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().image, "");
  for (const answer of [
    { ok: false },
    { ok: true, state: "low", dataUrl: fakeDataUrl("low") },
    { ok: true, state: "high", dataUrl: "javascript:alert(1)" },
    { ok: true, state: "high", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
    { ok: true, state: "high", dataUrl: "https://tracker.example/high.webp" },
    { ok: true, state: "high", dataUrl: `data:image/webp;base64,${"A".repeat(200_000)}` },
    { ok: true, state: "high", dataUrl: "data:image/webp;base64,not base64!" },
    { ok: true, state: "high", dataUrl: 7 }
  ]) {
    highRequest.callback(answer);
    assert.equal(badgeParts(harness).mascot.getAttribute("src"), null, JSON.stringify(answer).slice(0, 80));
  }
  highRequest.callback({ ok: true, state: "high", dataUrl: fakeDataUrl("high") });
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), fakeDataUrl("high"));
  // The low picture that came late is used without asking again.
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 3, state: readyState(10) });
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), fakeDataUrl("low"));
  assert.equal(harness.imageRequests.length, 2);
});

test("a picture that failed is asked for again once after a moment and on the next update, at most three times", () => {
  const answers = [];
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(90) },
    imageAnswer: (message) => answers.shift()?.(message) ?? { ok: false }
  });
  assert.deepEqual(harness.imageRequests.map((request) => request.state), ["high"]);
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), null);
  // One timed retry is scheduled, short and bounded.
  assert.equal(harness.timers.length, 1);
  assert.ok(harness.timers[0].delay >= 500 && harness.timers[0].delay <= 5_000, String(harness.timers[0].delay));
  harness.runTimers();
  assert.deepEqual(harness.imageRequests.map((request) => request.state), ["high", "high"]);
  assert.equal(harness.timers.length, 0, "the timed retry happens once");
  // The next update for the same state tries a last time, and it works.
  answers.push((message) => ({ ok: true, state: message.state, dataUrl: fakeDataUrl(message.state) }));
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 2, state: readyState(95) });
  assert.equal(harness.imageRequests.length, 3);
  assert.equal(badgeParts(harness).mascot.getAttribute("src"), fakeDataUrl("high"));
  assert.equal(badgeParts(harness).mascot.className, "mascot motion-shake");

  // A picture that keeps failing stops after three tries.
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 3, state: readyState(10) });
  harness.runTimers();
  for (let revision = 4; revision < 10; revision += 1) {
    harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision, state: readyState(10) });
    harness.runTimers();
  }
  assert.equal(harness.imageRequests.filter((request) => request.state === "low").length, 3);
  // A timed retry for a state no longer shown does nothing.
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 20, state: { status: "analyzing", level: "analyzing", score: null, source: "none" } });
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 21, state: readyState(50) });
  const before = harness.imageRequests.length;
  harness.runTimers();
  assert.equal(harness.imageRequests.filter((request) => request.state === "analyzing").length, 1, "analyzing is no longer shown");
  assert.ok(harness.imageRequests.length - before <= 1);
});

test("a level change plays a short motion (look, bob, tilt, shake) that a redraw does not restart", () => {
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, revision: 1, state: { status: "analyzing", level: "analyzing", score: null, source: "none" } }
  });
  const classOf = () => badgeParts(harness).mascot.className;
  assert.equal(classOf(), "mascot motion-look");
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 2, state: readyState(20) });
  assert.equal(classOf(), "mascot motion-bob");
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 3, state: readyState(50) });
  assert.equal(classOf(), "mascot motion-tilt");
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 4, state: readyState(90) });
  assert.equal(classOf(), "mascot motion-shake");
  const mascot = badgeParts(harness).mascot;
  const writes = [];
  let className = mascot.className;
  Object.defineProperty(mascot, "className", {
    get: () => className,
    set: (value) => {
      writes.push(value);
      className = value;
    }
  });
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 5, state: readyState(95) });
  assert.deepEqual(writes, [], "the same level is not touched, so its motion does not replay");
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 6, state: { status: "unknown", level: "unknown", score: null, source: "none" } });
  assert.deepEqual(writes, ["mascot"], "unknown stands still");
});

test("the badge's styles size the mascot at 48 px, define each motion for about a second, and drop them for reduced motion", () => {
  const harness = executeOverlay({ initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(10) } });
  const css = overlayHost(harness).closedShadow.children[0].textContent;
  assert.match(css, /\.mascot\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px;/);
  for (const motion of ["look", "bob", "tilt", "shake"]) {
    assert.match(css, new RegExp(`\\.motion-${motion}\\s*\\{[^}]*animation:\\s*unveily-${motion} (?:900ms|1s|1000ms|1\\.1s)`), motion);
    assert.match(css, new RegExp(`@keyframes unveily-${motion}\\s*\\{`), motion);
  }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.mascot\s*\{\s*animation:\s*none !important;/);
  // The spoken label is visually hidden, not hidden from screen readers.
  assert.match(css, /\.label\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\);[^}]*width:\s*1px;/);
  assert.doesNotMatch(css, /\.label\s*\{[^}]*display:\s*none/);
  // Every mark, the shield included, draws its white ring inside its own
  // box, so the host's paint containment never cuts it.
  const shield = /\.mark-shield\s*\{([^}]*)\}/.exec(css)?.[1] || "";
  assert.ok(shield, "the shield has its own rule");
  assert.doesNotMatch(shield, /box-shadow|border:\s*0/);
  assert.match(/\.mark\s*\{([^}]*)\}/.exec(css)?.[1] || "", /border:\s*2px solid #fff;[^}]*box-sizing:\s*border-box;/);
  assert.doesNotMatch(css, /mark-status|Ⅱ|×|—/, "no grey status signs");
  // Only DOM calls build it: no HTML strings, no page-visible attributes.
  assert.doesNotMatch(overlaySource, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(overlaySource, /web_accessible|getURL\(/);
});

test("shows analyzing and unavailable states without pretending they are numeric risk", () => {
  const harness = executeOverlay({
    initialResponse: {
      ok: true,
      enabled: true,
      revision: 1,
      state: { status: "analyzing", level: "analyzing", score: null, source: "none" }
    }
  });
  let snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
  assert.equal(snapshot.status, "analyzing");
  assert.equal(snapshot.mascot, "analyzing");
  assert.equal(snapshot.mark, "", "analyzing has no corner mark");
  assert.equal(snapshot.score, null);
  assert.equal(snapshot.role, "status");
  assert.equal(snapshot.color, "#667085");
  assert.match(snapshot.ariaLabel, /Analyzing/i);

  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: 2,
    state: { status: "unavailable", level: "unknown", score: null, source: "none" }
  });
  snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
  assert.equal(snapshot.status, "unavailable");
  // "!" means Caution; a result that can't be loaded is the plain mascot.
  assert.equal(snapshot.mascot, "unknown");
  assert.equal(snapshot.mark, "");
  assert.equal(snapshot.color, "#667085");
  assert.equal(badgeParts(harness).label.textContent, snapshot.ariaLabel, "the unavailable words are spoken too");
  // Where unveily is not looking, the mascot shows no mark; the words say why.
  for (const status of ["paused", "excluded", "unsupported"]) {
    harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 3 + ["paused", "excluded", "unsupported"].indexOf(status), state: { status, level: "unknown", score: null, source: "none" } });
    snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
    assert.equal(snapshot.mascot, "unknown", status);
    assert.equal(snapshot.mark, "", status);
    assert.equal(badgeParts(harness).mark.className, "mark mark-none", status);
    assert.equal(badgeParts(harness).mark.textContent, "", status);
    assert.equal(badgeParts(harness).label.textContent, snapshot.ariaLabel, status);
  }
  const indicator = overlayHost(harness).closedShadow.children[1];
  assert.equal(indicator.getAttribute("aria-valuenow"), null);
  assert.equal(indicator.getAttribute("role"), "status");
});

test("uses worker generations and revisions so stale responses cannot roll state back", () => {
  const harness = executeOverlay({ deferInitial: true });
  harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: true,
    revision: 8,
    state: readyState(75)
  });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 75);

  harness.resolveInitial({ ok: true, enabled: true, revision: 4, state: readyState(25) });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 75);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().revision, 8);

  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 7, state: readyState(100) });
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 8, state: readyState(100) });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 75);

  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 9, state: readyState(100) });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 100);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().revision, 9);

  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    generation: 2,
    revision: 1,
    state: readyState(25)
  });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 25);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().generation, 2);
  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    generation: 1,
    revision: 10,
    state: readyState(75)
  });
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 25);
});

test("unmounts on disable, ignores state while disabled, and identifies only owned mutations", () => {
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(25) }
  });
  const firstHost = overlayHost(harness);
  const internalIndicator = firstHost.closedShadow.children[1];
  const api = harness.sandbox.__unveilyCompanionOverlay;
  assert.equal(
    api.ownsMutationRecord({
      target: harness.document.documentElement,
      addedNodes: [firstHost],
      removedNodes: []
    }),
    true
  );
  assert.equal(api.ownsMutationRecord({ target: internalIndicator, addedNodes: [], removedNodes: [] }), true);
  assert.equal(
    api.ownsMutationRecord({
      target: harness.document.documentElement,
      addedNodes: [firstHost, new FakeElement("p")],
      removedNodes: []
    }),
    false
  );

  harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: false,
    revision: 2,
    state: readyState(25)
  });
  assert.equal(overlayHost(harness), null);
  assert.equal(api.snapshot().enabled, false);
  assert.equal(api.snapshot().mounted, false);

  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 3, state: readyState(100) });
  assert.equal(overlayHost(harness), null, "a state update cannot enable the companion");
  assert.equal(api.snapshot().score, null);

  harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: true,
    revision: 4,
    state: readyState(50)
  });
  assert.equal(harness.document.documentElement.children.length, 1);
  assert.equal(api.snapshot().score, 50);
  assert.notEqual(overlayHost(harness), firstHost);
});

test("resynchronizes visibility when a state push overtakes the initial response", () => {
  const harness = executeOverlay({ deferInitial: true });
  assert.equal(harness.requests.length, 1);

  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: 2,
    state: readyState(25)
  });
  assert.equal(overlayHost(harness), null, "a state-only push cannot enable the companion");
  assert.equal(harness.requests.length, 2, "the state race must trigger an authoritative retry");

  harness.resolveDeferredRequest(1, {
    ok: true,
    enabled: true,
    revision: 2,
    state: readyState(25)
  });
  assert.ok(overlayHost(harness), "an equal-revision authoritative response enables the companion");
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 25);

  harness.resolveDeferredRequest(0, {
    ok: true,
    enabled: false,
    revision: 1,
    state: readyState(100)
  });
  assert.ok(overlayHost(harness), "the late initial callback cannot undo the retry response");
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 25);
});

test("rejects untrusted senders and malformed revisions", () => {
  const harness = executeOverlay();
  harness.dispatch(
    {
      type: "COMPANION_OVERLAY_VISIBILITY",
      enabled: true,
      revision: 2,
      state: readyState(25)
    },
    { id: "different-extension" }
  );
  assert.equal(overlayHost(harness), null);
  harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: true,
    revision: 1.5,
    state: readyState(25)
  });
  assert.equal(overlayHost(harness), null);
});

test("force-disables a stale overlay when worker generation storage fails", () => {
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, generation: 4, revision: 8, state: readyState(75) }
  });
  assert.ok(overlayHost(harness));
  harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: false,
    forceDisable: true,
    state: { status: "unknown", score: null }
  });
  assert.equal(overlayHost(harness), null);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().protocolFailedClosed, true);
  harness.dispatch({
    type: "COMPANION_OVERLAY_VISIBILITY",
    enabled: true,
    generation: 5,
    revision: 1,
    state: readyState(10)
  });
  assert.equal(overlayHost(harness), null);
});

test("fails closed and resynchronizes when a document returns from BFCache", () => {
  const harness = executeOverlay({
    initialResponse: {
      ok: true,
      enabled: true,
      generation: 3,
      revision: 8,
      state: readyState(75)
    }
  });
  assert.ok(overlayHost(harness));

  harness.dispatchWindow("pagehide", { isTrusted: true, persisted: true });
  assert.equal(overlayHost(harness), null);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().enabled, false);

  harness.setRuntimeResponse({
    ok: true,
    enabled: false,
    generation: 3,
    revision: 8,
    state: { status: "unknown", level: "unknown", score: null, source: "none" }
  });
  harness.dispatchWindow("pageshow", { isTrusted: true, persisted: true });
  assert.equal(harness.requests.length, 2);
  assert.equal(overlayHost(harness), null, "an OFF preference stays absent after restore");

  harness.setRuntimeResponse({
    ok: true,
    enabled: true,
    generation: 3,
    revision: 8,
    state: readyState(25)
  });
  harness.dispatchWindow("pagehide", { isTrusted: true, persisted: true });
  harness.dispatchWindow("pageshow", { isTrusted: true, persisted: true });
  assert.equal(harness.requests.length, 3);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().score, 25);
  assert.ok(overlayHost(harness), "an unchanged ON preference remounts after restore");

  harness.setRuntimeResponse({
    ok: true,
    enabled: true,
    generation: 3,
    revision: 7,
    state: readyState(100)
  });
  harness.dispatchWindow("pagehide", { isTrusted: true, persisted: true });
  harness.dispatchWindow("pageshow", { isTrusted: true, persisted: true });
  assert.equal(overlayHost(harness), null, "an older response cannot revive a stale overlay");

  const requestCount = harness.requests.length;
  for (let index = 0; index < 100; index += 1) {
    harness.dispatchWindow("pageshow", { isTrusted: false, persisted: true });
    harness.dispatchWindow("pagehide", { isTrusted: false, persisted: true });
  }
  assert.equal(harness.requests.length, requestCount, "synthetic page events cannot trigger runtime work");
  assert.equal(overlayHost(harness), null);
});

// Chrome's own UI language, which the user's choice in unveily overrides.
const KOREAN_CHROME_MESSAGES = Object.freeze({
  companionUnknown: "아직 완료된 분석 결과가 없습니다. 알 수 없음은 안전 판정이 아닙니다.",
  companionAnalyzing: "현재 페이지를 분석하는 중입니다.",
  companionLowRisk: "낮은 위험",
  companionCautionRisk: "주의 위험",
  companionHighRisk: "높은 위험"
});

async function labelsInLanguage(locale, states) {
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { i18n: { getUILanguage: () => "ko", getMessage: (key) => KOREAN_CHROME_MESSAGES[key] || "" } };
  try {
    const moduleUrl = new URL("../src/i18n.js", import.meta.url);
    moduleUrl.searchParams.set("overlay-labels", `${locale}-${Math.random()}`);
    const { setLocalePreference, t } = await import(moduleUrl.href);
    const { companionOverlayLabels } = await import("../src/companionRuntime.js");
    await setLocalePreference(locale);
    return states.map((state) => companionOverlayLabels(state, t));
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  }
}

test("the badge speaks the language chosen in unveily, not Chrome's (English chosen, Chrome in Korean)", async () => {
  const [ready, analyzing] = await labelsInLanguage("en", [
    readyState(84),
    { status: "analyzing", level: "analyzing", score: null, source: "none" }
  ]);
  assert.deepEqual(Object.keys(ready).sort(), ["ariaLabel", "levelText", "title"]);

  const harness = executeOverlay({
    chromeMessages: KOREAN_CHROME_MESSAGES,
    initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(84), labels: ready }
  });
  const indicator = overlayHost(harness).closedShadow.children[1];
  const ariaLabel = indicator.getAttribute("aria-label");
  assert.doesNotMatch(ariaLabel, /[가-힣]/, ariaLabel);
  assert.match(ariaLabel, /High/);
  assert.doesNotMatch(ariaLabel, /84|\/100/, "no score is spoken");
  const snapshot = harness.sandbox.__unveilyCompanionOverlay.snapshot();
  assert.equal(snapshot.levelText, "High");
  assert.doesNotMatch(snapshot.title, /[가-힣]/);
  assert.equal(snapshot.mascot, "high", "the badge shows the level, not the number");

  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: 2,
    state: { status: "analyzing", level: "analyzing", score: null, source: "none" },
    labels: analyzing
  });
  assert.doesNotMatch(indicator.getAttribute("aria-label") || "", /[가-힣]/);
  assert.match(harness.sandbox.__unveilyCompanionOverlay.snapshot().ariaLabel, /Checking/);
});

test("the badge speaks Korean when Korean is chosen, and uses Chrome's text only without labels", async () => {
  const [ready] = await labelsInLanguage("ko", [readyState(30)]);
  const harness = executeOverlay({
    initialResponse: { ok: true, enabled: true, revision: 1, state: readyState(30), labels: ready }
  });
  const indicator = overlayHost(harness).closedShadow.children[1];
  assert.match(indicator.getAttribute("aria-label"), /낮음/);
  assert.doesNotMatch(indicator.getAttribute("aria-label"), /\d/);
  assert.equal(harness.sandbox.__unveilyCompanionOverlay.snapshot().mark, "✓");

  // An older worker that sends no labels: the built-in text (Chrome's language) remains.
  harness.dispatch({ type: "COMPANION_OVERLAY_STATE", revision: 2, state: readyState(90) });
  assert.equal(indicator.getAttribute("aria-label"), "High risk");

  // Malformed labels are ignored rather than shown.
  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: 3,
    state: readyState(90),
    labels: { title: 7, levelText: ["x"], ariaLabel: "" }
  });
  assert.equal(indicator.getAttribute("aria-label"), "High risk");
  harness.dispatch({
    type: "COMPANION_OVERLAY_STATE",
    revision: 4,
    state: readyState(90),
    labels: { title: "t", levelText: "l", ariaLabel: "x".repeat(5_000) }
  });
  assert.ok(indicator.getAttribute("aria-label").length <= 300, "labels are bounded");
});

test("badge labels cover every status in plain words", async () => {
  const statuses = ["unknown", "analyzing", "paused", "excluded", "unsupported", "unavailable"];
  for (const locale of ["ko", "en"]) {
    const labels = await labelsInLanguage(locale, [
      ...statuses.map((status) => ({ status, level: "unknown", score: null, source: "none" })),
      readyState(10),
      readyState(50),
      readyState(90),
      { status: "ready", level: "unknown", score: 70, source: "none" }
    ]);
    for (const label of labels) {
      for (const value of Object.values(label)) {
        assert.equal(typeof value, "string");
        assert.ok(value.length > 0);
        assert.doesNotMatch(value, /companion|overlay|observ|컴패니언|오버레이|관찰|습니다|^overlay|^verdictLevel/i, value);
        if (locale === "en") assert.doesNotMatch(value, /[가-힣]/, value);
        // Ruling R29: no score, in any form.
        assert.doesNotMatch(value, /\d/, value);
      }
    }
    assert.equal(new Set(labels.slice(0, statuses.length).map((label) => label.ariaLabel)).size, statuses.length);
    assert.deepEqual(
      labels.slice(statuses.length, -1).map((label) => label.levelText),
      locale === "ko" ? ["낮음", "주의", "높음"] : ["Low", "Caution", "High"]
    );
    // An explicit "unknown" level with a score speaks as "no result yet",
    // never as the score's band (R33).
    assert.deepEqual(labels.at(-1), labels[0]);
  }
});
