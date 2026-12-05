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
  // "!" is the Caution level, so a result that can't be loaded reads "?".
  const STATUS_SYMBOLS = Object.freeze({
    unknown: "?",
    analyzing: "…",
    paused: "Ⅱ",
    excluded: "×",
    unsupported: "—",
    unavailable: "?"
  });
  // The same word and colour as the toolbar badge (background.js
  // BADGE_BY_LEVEL). No score is shown (ruling R29).
  const LEVEL_BADGES = Object.freeze({
    low: Object.freeze({ text: "OK", color: "#039855", messageKey: "companionLowRisk" }),
    medium: Object.freeze({ text: "!", color: "#dc6803", messageKey: "companionCautionRisk" }),
    high: Object.freeze({ text: "!!", color: "#d92d20", messageKey: "companionHighRisk" })
  });
  const AVAILABLE_STATUSES = new Set(["ready", "available", "complete"]);
  const KNOWN_STATUSES = new Set(Object.keys(STATUS_MESSAGES));
  const KNOWN_SOURCES = new Set([
    "automatic-policy",
    "page-analysis",
    "cookie-analysis",
    "none"
  ]);
  const NEUTRAL_COLOR = "#667085";
  const MAX_LABEL_CHARS = 200;

  let enabled = false;
  let host = null;
  let shadow = null;
  let indicator = null;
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
    text: "?",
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
    if (Object.hasOwn(LEVEL_BADGES, normalizedLevel)) return normalizedLevel;
    if (score >= 67) return "high";
    if (score >= 34) return "medium";
    return "low";
  }

  function contrastColor(hexColor) {
    const channels = [1, 3, 5].map((index) => Number.parseInt(hexColor.slice(index, index + 2), 16));
    const luminance = channels
      .map((channel) => channel / 255)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const whiteContrast = 1.05 / (luminance + 0.05);
    const darkContrast = (luminance + 0.05) / 0.05;
    return whiteContrast >= darkContrast ? "#FFFFFF" : "#101828";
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
      .indicator {
        align-items: center;
        border: 3px solid #fff;
        border-radius: 50%;
        box-shadow: 0 2px 9px rgb(16 24 40 / 38%), 0 0 0 1px rgb(16 24 40 / 24%);
        box-sizing: border-box;
        display: flex;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 18px;
        font-weight: 800;
        height: 56px;
        justify-content: center;
        letter-spacing: -0.02em;
        line-height: 1;
        overflow: hidden;
        pointer-events: none;
        text-align: center;
        width: 56px;
      }
    `;
    const nextIndicator = document.createElement("div");
    nextIndicator.className = "indicator";
    nextIndicator.setAttribute("aria-live", "polite");
    nextIndicator.setAttribute("aria-atomic", "true");
    nextShadow.append(style, nextIndicator);

    host = nextHost;
    shadow = nextShadow;
    indicator = nextIndicator;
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
  }

  function renderUnavailable(status, labels) {
    if (!mount() || !indicator) return;
    const normalizedStatus = KNOWN_STATUSES.has(status) ? status : "unknown";
    const message = labels?.ariaLabel || t(STATUS_MESSAGES[normalizedStatus]);
    const symbol = STATUS_SYMBOLS[normalizedStatus] || "?";
    indicator.textContent = symbol;
    indicator.style.backgroundColor = NEUTRAL_COLOR;
    indicator.style.color = contrastColor(NEUTRAL_COLOR);
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-label", message);
    currentSnapshot = Object.freeze({
      enabled,
      mounted: host.isConnected,
      status: normalizedStatus,
      level: "unknown",
      score: null,
      source: "none",
      color: NEUTRAL_COLOR,
      text: symbol,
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
    // An explicit "unknown" level is "?" whatever score comes with it, as on
    // the toolbar; only a state with no level (an older worker) uses the score.
    const unknownLevel = typeof state?.level === "string" && state.level.toLowerCase() === "unknown";
    if (!AVAILABLE_STATUSES.has(status) || score === null || unknownLevel) {
      renderUnavailable(AVAILABLE_STATUSES.has(status) ? "unknown" : status, labels);
      return;
    }
    if (!mount() || !indicator) return;

    const level = readyLevel(state?.level, score);
    const badge = LEVEL_BADGES[level];
    const source = KNOWN_SOURCES.has(state?.source) ? state.source : "none";
    const builtInText = t(badge.messageKey);
    const ariaLabel = labels?.ariaLabel || builtInText;
    indicator.textContent = badge.text;
    indicator.style.backgroundColor = badge.color;
    indicator.style.color = contrastColor(badge.color);
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-label", ariaLabel);
    currentSnapshot = Object.freeze({
      enabled,
      mounted: host.isConnected,
      status: "ready",
      level,
      score,
      source,
      color: badge.color,
      text: badge.text,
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
