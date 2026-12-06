(() => {
  if (window.top !== window || globalThis.__unveilyCompanionOverlay) return;

  const ownedHosts =
    globalThis.__unveilyCompanionOverlayOwnedHosts instanceof WeakSet
      ? globalThis.__unveilyCompanionOverlayOwnedHosts
      : new WeakSet();
  globalThis.__unveilyCompanionOverlayOwnedHosts = ownedHosts;

  const FALLBACK_MESSAGES = Object.freeze({
    companionUnknown: "아직 이 페이지의 결과가 없어요. 결과가 없다고 안전하다는 뜻은 아니에요",
    companionAnalyzing: "이 페이지를 살펴보는 중이에요",
    companionPaused: "사이트 활동 살펴보기가 꺼져 있어요",
    companionExcluded: "이 사이트는 살펴보지 않도록 설정했어요",
    companionUnsupported: "이 페이지는 살펴볼 수 없어요",
    companionUnavailable: "지금은 결과를 불러올 수 없어요",
    companionLowRisk: "unveily 위험도 낮음",
    companionCautionRisk: "unveily 위험도 주의",
    companionHighRisk: "unveily 위험도 높음"
  });
  const STATUS_MESSAGES = Object.freeze({
    unknown: "companionUnknown",
    analyzing: "companionAnalyzing",
    paused: "companionPaused",
    excluded: "companionExcluded",
    unsupported: "companionUnsupported",
    unavailable: "companionUnavailable"
  });
  // The badge is the mascot for the page's state (design: mascot brand): its
  // picture (asked from the worker, GET_MASCOT_IMAGE) and a small corner mark
  // in the colours drawn into the toolbar frames. No score is shown (R29).
  const LEVEL_MARKS = Object.freeze({
    low: Object.freeze({ mark: "✓", color: "#2fa84f", shape: "shield", messageKey: "companionLowRisk" }),
    medium: Object.freeze({ mark: "!", color: "#f2a516", shape: "round", messageKey: "companionCautionRisk" }),
    high: Object.freeze({ mark: "!", color: "#e5484d", shape: "round", messageKey: "companionHighRisk" })
  });
  // A short motion when the picture changes; "unknown" stands still.
  const MOTIONS = Object.freeze({
    analyzing: "look",
    low: "bob",
    medium: "tilt",
    high: "shake",
    unknown: ""
  });
  const MASCOT_STATES = new Set(Object.keys(MOTIONS));
  // The page pictures are about 3 KB; a data URL far longer is not one.
  const MAX_DATA_URL_CHARS = 90_000;
  // A picture the worker could not give is asked for again once after a
  // moment and on later updates, at most this many times per document.
  const MAX_IMAGE_ATTEMPTS = 3;
  const IMAGE_RETRY_MS = 1_500;
  const MASCOT_DATA_URL = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;
  const AVAILABLE_STATUSES = new Set(["ready", "available", "complete"]);
  const KNOWN_STATUSES = new Set(Object.keys(STATUS_MESSAGES));
  const KNOWN_SOURCES = new Set([
    "automatic-policy",
    "page-analysis",
    "none"
  ]);
  const NEUTRAL_COLOR = "#667085";
  const MAX_LABEL_CHARS = 200;

  let enabled = false;
  let host = null;
  let shadow = null;
  let indicator = null;
  let mascot = null;
  let mark = null;
  let label = null;
  // The picture state shown now, and the one whose picture is in the <img>.
  let shownMascot = "";
  let imageState = "";
  // Pictures the worker sent, by state, for this document only.
  const mascotImages = new Map();
  const pendingImages = new Set();
  const imageAttempts = new Map();
  // `score` stays in this isolated-world snapshot for the E2E's bookkeeping;
  // it is never shown or spoken.
  const HIDDEN_SNAPSHOT = Object.freeze({
    enabled: false,
    mounted: false,
    status: "unknown",
    level: "unknown",
    score: null,
    source: "none",
    color: NEUTRAL_COLOR,
    mascot: "",
    mark: "",
    image: "",
    role: "status",
    ariaLabel: "",
    title: "",
    levelText: ""
  });
  let currentSnapshot = HIDDEN_SNAPSHOT;
  let latestGeneration = -1;
  let latestRevision = -1;
  let protocolFailedClosed = false;
  let stateRequestSequence = 0;

  // Built-in text in Chrome's language: used only when the worker sent no
  // labels (an older worker). The worker's labels follow the language chosen
  // in unveily, which this content script cannot read itself.
  function t(key) {
    try {
      return chrome.i18n?.getMessage(key) || FALLBACK_MESSAGES[key] || key;
    } catch {
      return FALLBACK_MESSAGES[key] || key;
    }
  }

  function labelText(value) {
    return typeof value === "string" ? value.trim().slice(0, MAX_LABEL_CHARS) : "";
  }

  function workerLabels(labels) {
    if (!labels || typeof labels !== "object") return null;
    const ariaLabel = labelText(labels.ariaLabel);
    if (!ariaLabel) return null;
    return { title: labelText(labels.title), levelText: labelText(labels.levelText), ariaLabel };
  }

  function normalizedScore(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    return Math.max(0, Math.min(100, value));
  }

  // The level the worker sent; an older worker's score falls back to the
  // same bands the toolbar uses.
  function readyLevel(level, score) {
    const normalizedLevel = typeof level === "string" ? level.toLowerCase() : "";
    if (Object.hasOwn(LEVEL_MARKS, normalizedLevel)) return normalizedLevel;
    if (score >= 67) return "high";
    if (score >= 34) return "medium";
    return "low";
  }

  function setHostStyles(element) {
    const declarations = {
      all: "initial",
      position: "fixed",
      left: "16px",
      bottom: "16px",
      width: "56px",
      height: "56px",
      display: "block",
      margin: "0",
      padding: "0",
      border: "0",
      zIndex: "2147483647",
      pointerEvents: "none",
      userSelect: "none",
      contain: "layout style paint",
      isolation: "isolate"
    };
    for (const [property, value] of Object.entries(declarations)) {
      const cssProperty = property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      element.style.setProperty(cssProperty, value, "important");
    }
  }

  function buildOverlayHost() {
    const nextHost = document.createElement("div");
    setHostStyles(nextHost);
    ownedHosts.add(nextHost);
    const nextShadow = nextHost.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      /* A lavender tile inset 2px in the 56px host, so its shadow is not
         cut by the host's paint containment. */
      .indicator {
        background: #e9e2fc;
        border: 1px solid rgb(102 75 213 / 24%);
        border-radius: 13px;
        bottom: 2px;
        box-shadow: 0 1px 3px rgb(16 24 40 / 30%);
        box-sizing: border-box;
        height: 50px;
        left: 2px;
        overflow: visible;
        pointer-events: none;
        position: absolute;
        width: 50px;
      }
      .mascot {
        display: block;
        width: 48px;
        height: 48px;
        left: 0;
        position: absolute;
        top: 0;
        transform-origin: 50% 85%;
        user-select: none;
      }
      .mark {
        align-items: center;
        border: 2px solid #fff;
        box-sizing: border-box;
        color: #fff;
        display: flex;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 12px;
        font-weight: 800;
        height: 22px;
        justify-content: center;
        line-height: 1;
        position: absolute;
        right: -4px;
        top: -4px;
        width: 22px;
      }
      .mark-none { display: none; }
      .mark-round { border-radius: 50%; }
      /* The white ring is the mark's own border, inside its box: the host's
         paint containment would cut a ring drawn outside it. */
      .mark-shield {
        border-radius: 4px 4px 11px 11px;
        padding-bottom: 1px;
        width: 20px;
      }
      /* Read by screen readers as the live region's text, not shown. */
      .label {
        position: absolute;
        clip-path: inset(50%);
        width: 1px;
        height: 1px;
        overflow: hidden;
        white-space: nowrap;
      }
      .motion-look { animation: unveily-look 1s ease-in-out 1; }
      .motion-bob { animation: unveily-bob 1s ease-in-out 1; }
      .motion-tilt { animation: unveily-tilt 1s ease-in-out 1; }
      .motion-shake { animation: unveily-shake 1s ease-in-out 1; }
      @keyframes unveily-look {
        0%, 100% { transform: none; }
        20% { transform: translateX(-3px) rotate(-6deg); }
        45% { transform: translateX(3px) rotate(6deg); }
        70% { transform: translateX(-2px) rotate(-3deg); }
      }
      @keyframes unveily-bob {
        0%, 100% { transform: none; }
        25% { transform: translateY(-5px); }
        50% { transform: none; }
        70% { transform: translateY(-2px); }
      }
      @keyframes unveily-tilt {
        0%, 100% { transform: none; }
        30% { transform: rotate(-12deg); }
        60% { transform: rotate(6deg); }
        80% { transform: rotate(-2deg); }
      }
      @keyframes unveily-shake {
        0%, 100% { transform: none; }
        15% { transform: rotate(-8deg); }
        30% { transform: rotate(8deg); }
        45% { transform: translateX(-2px) rotate(-3deg); }
        55% { transform: translateX(2px) rotate(3deg); }
        65% { transform: translateX(-2px); }
        75% { transform: translateX(2px); }
        85% { transform: translateX(-1px); }
      }
      @media (prefers-reduced-motion: reduce) {
        .mascot { animation: none !important; }
      }
    `;
    const nextIndicator = document.createElement("div");
    nextIndicator.className = "indicator";
    nextIndicator.setAttribute("aria-live", "polite");
    nextIndicator.setAttribute("aria-atomic", "true");
    // Decorative: the status's aria-label carries the words.
    const nextMascot = document.createElement("img");
    nextMascot.className = "mascot";
    nextMascot.setAttribute("alt", "");
    nextMascot.setAttribute("width", "48");
    nextMascot.setAttribute("height", "48");
    nextMascot.setAttribute("draggable", "false");
    const nextMark = document.createElement("span");
    nextMark.className = "mark mark-none";
    nextMark.setAttribute("aria-hidden", "true");
    // The words a screen reader announces when the level changes: a live
    // region speaks its text, while a changed aria-label alone is usually
    // not announced.
    const nextLabel = document.createElement("span");
    nextLabel.className = "label";
    nextIndicator.appendChild(nextMascot);
    nextIndicator.appendChild(nextMark);
    nextIndicator.appendChild(nextLabel);
    nextShadow.append(style, nextIndicator);

    host = nextHost;
    shadow = nextShadow;
    indicator = nextIndicator;
    mascot = nextMascot;
    mark = nextMark;
    label = nextLabel;
    shownMascot = "";
    imageState = "";
    return nextHost;
  }

  function mount() {
    if (!enabled || !document.documentElement) return false;
    if (!host) buildOverlayHost();
    if (!host.isConnected) document.documentElement.appendChild(host);
    return host.isConnected;
  }

  function unmount() {
    if (host?.isConnected) host.remove();
    host = null;
    shadow = null;
    indicator = null;
    mascot = null;
    mark = null;
    label = null;
    shownMascot = "";
    imageState = "";
  }

  function validMascotDataUrl(value) {
    return typeof value === "string" && value.length <= MAX_DATA_URL_CHARS && MASCOT_DATA_URL.test(value);
  }

  // Written only when it changes: a new motion class starts that motion
  // once; an unchanged one leaves it be.
  function setMascotClass(value) {
    if (mascot && mascot.className !== value) mascot.className = value;
  }

  // The picture goes in, and the state's motion starts, once the worker's
  // answer is here (at once when this document already has it).
  function applyMascotImage(state) {
    const url = mascotImages.get(state);
    if (!mascot || shownMascot !== state || !url || imageState === state) return;
    mascot.setAttribute("src", url);
    imageState = state;
    const motion = MOTIONS[state];
    setMascotClass(motion ? `mascot motion-${motion}` : "mascot");
  }

  function requestMascotImage(state) {
    if (mascotImages.has(state) || pendingImages.has(state)) return;
    const attempts = imageAttempts.get(state) || 0;
    if (attempts >= MAX_IMAGE_ATTEMPTS) return;
    imageAttempts.set(state, attempts + 1);
    pendingImages.add(state);
    const failed = () => {
      pendingImages.delete(state);
      // The first failure is tried again once, shortly, if that picture is
      // still the one shown; later updates may try until the cap.
      if (attempts === 0 && typeof setTimeout === "function") {
        setTimeout(() => {
          if (enabled && shownMascot === state && imageState !== state) requestMascotImage(state);
        }, IMAGE_RETRY_MS);
      }
    };
    try {
      chrome.runtime.sendMessage({ type: "GET_MASCOT_IMAGE", state }, (response) => {
        if (
          chrome.runtime.lastError ||
          response?.ok !== true ||
          response.state !== state ||
          !validMascotDataUrl(response.dataUrl)
        ) {
          failed();
          return;
        }
        pendingImages.delete(state);
        mascotImages.set(state, response.dataUrl);
        if (enabled) applyMascotImage(state);
      });
    } catch {
      failed();
    }
  }

  function showMascot(state, markStyle) {
    if (!mascot || !mark || !MASCOT_STATES.has(state)) return;
    if (shownMascot !== state) {
      shownMascot = state;
      // A changed state starts from its own motion class (set with the
      // picture), so the motion plays once per change and not on a redraw.
      if (imageState && imageState !== state) {
        mascot.removeAttribute("src");
        imageState = "";
      }
      setMascotClass("mascot");
      if (mascotImages.has(state)) applyMascotImage(state);
      else requestMascotImage(state);
    } else if (imageState !== state) {
      // Still without its picture (the last request failed): try again.
      requestMascotImage(state);
    }
    mark.textContent = markStyle?.mark || "";
    mark.className = `mark mark-${markStyle?.shape || "none"}`;
    mark.style.backgroundColor = markStyle?.color || "";
  }

  function renderUnavailable(status, labels) {
    if (!mount() || !indicator) return;
    const normalizedStatus = KNOWN_STATUSES.has(status) ? status : "unknown";
    const message = labels?.ariaLabel || t(STATUS_MESSAGES[normalizedStatus]);
    const state = normalizedStatus === "analyzing" ? "analyzing" : "unknown";
    showMascot(state, null);
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-label", message);
    if (label) label.textContent = message;
    currentSnapshot = Object.freeze({
      enabled,
      mounted: host.isConnected,
      status: normalizedStatus,
      level: "unknown",
      score: null,
      source: "none",
      color: NEUTRAL_COLOR,
      mascot: state,
      mark: "",
      image: imageState,
      role: "status",
      ariaLabel: message,
      title: labels?.title || "",
      levelText: labels?.levelText || message
    });
  }

  function renderState(state, rawLabels) {
    if (!enabled) return;
    const labels = workerLabels(rawLabels);
    const status = typeof state?.status === "string" ? state.status.toLowerCase() : "unknown";
    const score = normalizedScore(state?.score);
    // An explicit "unknown" level is the plain mascot whatever score comes
    // with it, as on the toolbar; only a state with no level (an older
    // worker) uses the score.
    const unknownLevel = typeof state?.level === "string" && state.level.toLowerCase() === "unknown";
    if (!AVAILABLE_STATUSES.has(status) || score === null || unknownLevel) {
      renderUnavailable(AVAILABLE_STATUSES.has(status) ? "unknown" : status, labels);
      return;
    }
    if (!mount() || !indicator) return;

    const level = readyLevel(state?.level, score);
    const levelMark = LEVEL_MARKS[level];
    const source = KNOWN_SOURCES.has(state?.source) ? state.source : "none";
    const builtInText = t(levelMark.messageKey);
    const ariaLabel = labels?.ariaLabel || builtInText;
    showMascot(level, levelMark);
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-label", ariaLabel);
    if (label) label.textContent = ariaLabel;
    currentSnapshot = Object.freeze({
      enabled,
      mounted: host.isConnected,
      status: "ready",
      level,
      score,
      source,
      color: levelMark.color,
      mascot: level,
      mark: levelMark.mark,
      image: imageState,
      role: "status",
      ariaLabel,
      title: labels?.title || "",
      levelText: labels?.levelText || builtInText
    });
  }

  function setVisibility(nextEnabled, state, labels) {
    enabled = nextEnabled === true;
    if (!enabled) {
      unmount();
      currentSnapshot = HIDDEN_SNAPSHOT;
      return;
    }
    renderState(state, labels);
  }

  function applyRevision(generation, revision, update, { allowEqual = false } = {}) {
    if (
      protocolFailedClosed ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      generation < latestGeneration ||
      (generation === latestGeneration &&
        (allowEqual ? revision < latestRevision : revision <= latestRevision)) ||
      typeof update !== "function"
    ) {
      return false;
    }
    latestGeneration = generation;
    latestRevision = revision;
    update();
    return true;
  }

  function requestAuthoritativeState({ allowEqual = false } = {}) {
    const requestSequence = ++stateRequestSequence;
    try {
      chrome.runtime.sendMessage({ type: "GET_COMPANION_OVERLAY_STATE" }, (response) => {
        if (
          requestSequence !== stateRequestSequence ||
          chrome.runtime.lastError ||
          response?.ok !== true
        ) {
          return;
        }
        applyRevision(
          response.generation,
          response.revision,
          () => setVisibility(response.enabled, response.state, response.labels),
          { allowEqual }
        );
      });
    } catch {
      // The overlay is opt-in and therefore remains absent when synchronization fails.
    }
  }

  function handlePageHide(event) {
    if (event?.isTrusted !== true || event.persisted !== true) return;
    stateRequestSequence += 1;
    setVisibility(false);
  }

  function handlePageShow(event) {
    if (event?.isTrusted !== true || event.persisted !== true || protocolFailedClosed) return;
    // A BFCache document keeps its JavaScript heap but does not receive runtime
    // broadcasts while frozen. Hide first, then accept an equal trusted stamp so
    // an OFF preference cannot restore a stale indicator and an unchanged ON
    // preference can be mounted again.
    setVisibility(false);
    requestAuthoritativeState({ allowEqual: true });
  }

  function isOwnedNode(node) {
    if (!node) return false;
    if (ownedHosts.has(node)) return true;
    try {
      return ownedHosts.has(node.getRootNode?.().host);
    } catch {
      return false;
    }
  }

  function ownsMutationRecord(record) {
    if (!record) return false;
    if (isOwnedNode(record.target)) return true;
    const changedNodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
    return changedNodes.length > 0 && changedNodes.every(isOwnedNode);
  }

  function validBackgroundSender(sender) {
    return sender?.id === chrome.runtime.id && !sender.tab;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!validBackgroundSender(sender) || !message || typeof message !== "object") return false;
    if (message.type === "COMPANION_OVERLAY_VISIBILITY") {
      if (message.forceDisable === true && message.enabled === false) {
        protocolFailedClosed = true;
        setVisibility(false, message.state);
        sendResponse?.({ ok: true });
        return false;
      }
      applyRevision(message.generation, message.revision, () =>
        setVisibility(message.enabled, message.state, message.labels)
      );
      sendResponse?.({ ok: true });
      return false;
    }
    if (message.type === "COMPANION_OVERLAY_STATE") {
      const applied = applyRevision(message.generation, message.revision, () =>
        renderState(message.state, message.labels)
      );
      if (applied && !enabled) {
        // A state-only push can overtake the initial visibility response. It
        // must not enable the companion by itself, but it also must not make
        // the authoritative response stale forever. Re-read visibility and
        // allow the equal snapshot revision produced by that state push.
        requestAuthoritativeState({ allowEqual: true });
      }
      sendResponse?.({ ok: true });
      return false;
    }
    return false;
  });

  const api = Object.freeze({
    ownsMutationRecord,
    snapshot: () => ({
      ...currentSnapshot,
      image: currentSnapshot.mounted ? imageState : "",
      // For the E2E: whether the picture decoded (a page's CSP must not
      // block it).
      imageWidth: currentSnapshot.mounted && mascot ? Number(mascot.naturalWidth) || 0 : 0,
      generation: latestGeneration,
      revision: latestRevision,
      protocolFailedClosed
    })
  });
  globalThis.__unveilyCompanionOverlay = api;

  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("pageshow", handlePageShow);
  requestAuthoritativeState();
})();
