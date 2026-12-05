const COMPANION_RISK_SOURCES = new Map([
  ["page-scan", "automatic-policy"],
  ["popup-page", "page-analysis"],
  ["popup-cookie", "cookie-analysis"]
]);

const COMPANION_STATUSES = new Set([
  "ready",
  "unknown",
  "analyzing",
  "paused",
  "excluded",
  "unsupported",
  "unavailable"
]);

export function createCompanionState(indicator = {}, statusOverride = "", now = Date.now()) {
  const level = ["unknown", "analyzing", "low", "medium", "high"].includes(indicator.level)
    ? indicator.level
    : "unknown";
  const score = Number.isFinite(indicator.score)
    ? Math.max(0, Math.min(100, Math.round(indicator.score)))
    : null;
  const inferredStatus = level === "analyzing" ? "analyzing" : score === null ? "unknown" : "ready";
  const status = COMPANION_STATUSES.has(statusOverride) ? statusOverride : inferredStatus;
  return {
    status,
    level,
    score,
    source: COMPANION_RISK_SOURCES.get(indicator.source) || "none",
    updatedAt:
      Number.isFinite(indicator.updatedAt) && indicator.updatedAt >= 0
        ? indicator.updatedAt
        : now
  };
}

const OVERLAY_STATUS_KEYS = Object.freeze({
  unknown: "overlayStatus_unknown",
  analyzing: "overlayStatus_analyzing",
  paused: "overlayStatus_paused",
  excluded: "overlayStatus_excluded",
  unsupported: "overlayStatus_unsupported",
  unavailable: "overlayStatus_unavailable"
});
const READY_LEVELS = new Set(["low", "medium", "high"]);

// The on-page badge's words, made by the worker's t() so they follow the
// language chosen in unveily: a content script cannot read that choice (it
// lives in trusted local storage) and chrome.i18n follows Chrome's language.
// Words only: nothing here names the page, and no score is spoken (R29).
export function companionOverlayLabels(state = {}, translate) {
  const title = translate("overlayTitle");
  const score = Number.isFinite(state?.score) ? state.score : null;
  // An explicit "unknown" level speaks as "no result yet", whatever the score.
  if (state?.status === "ready" && score !== null && state.level !== "unknown") {
    // Same bands as the badge's own fallback.
    const level = READY_LEVELS.has(state.level) ? state.level : score >= 67 ? "high" : score >= 34 ? "medium" : "low";
    const levelText = translate(`verdictLevel_${level}`);
    return { title, levelText, ariaLabel: translate("overlayAriaReady", [levelText]) };
  }
  const status = Object.hasOwn(OVERLAY_STATUS_KEYS, state?.status) ? state.status : "unknown";
  const message = translate(OVERLAY_STATUS_KEYS[status]);
  return { title, levelText: message, ariaLabel: message };
}
