// Pure render functions for the answer-first popup (design §7). They take the
// verdict from verdict.js plus a translator and return HTML strings; nothing
// here touches chrome.* or the DOM, so test/popupView.test.js runs in Node.
//
// Every value that reaches the HTML is escaped, translated strings included:
// translations carry site-supplied names (vendors, document titles, hosts) in
// their parameters, and analyzer findings quote the site's own sentences.

const LEVELS = new Set(["low", "medium", "high", "unknown"]);
const AREA_IDS = new Set(["behavior", "policy", "terms"]);
const DOCUMENT_AREA_IDS = new Set(["policy", "terms"]);
const AREA_STATES = new Set(["ready", "not_found", "unreadable", "loading", "not_policy"]);
const DISCOVERY_VIA = new Set(["home", "main_site", "known_address"]);
const SEVERITY_RANK = Object.freeze({ high: 3, medium: 2, low: 1 });
const BEHAVIOR_FINDING_IDS = new Set([
  "tracking_after_reject",
  "ads_before_choice_optin",
  "no_reject_option_optin",
  "many_ad_vendors",
  "ad_vendors",
  "session_replay"
]);
// Headlines that name the companies involved; the others are fixed sentences.
const VENDOR_HEADLINE_IDS = new Set(["ads_before_choice_optin", "many_ad_vendors", "ad_vendors", "session_replay"]);
const ACTION_IDS = new Set([
  "reject_in_banner",
  "block_ad_cookies",
  "block_third_party_cookies",
  "turn_off_personalized_ads",
  "read_terms_clause",
  "nothing_needed"
]);
// What the ad-cookie action says after a press that blocked nothing (design
// 2026-12-06 §4). Keys are written out so the language tests find every one.
const COOKIE_BLOCK_NOTICES = Object.freeze({
  needs_permission: { key: "cookieBlockNeedsPermission", error: true },
  nothing: { key: "cookieBlockNothing", error: false },
  failed: { key: "cookieBlockFailed", error: true },
  undo_failed: { key: "cookieBlockUndoFailed", error: true }
});
// Ruling R-T5a: the ad findings' advice when nothing seen on the site can be
// blocked there. Keys are written out so the language tests find every one.
const BROWSER_COOKIE_ADVICE_KEYS = Object.freeze({
  ads_before_choice_optin: "behaviorFinding_ads_before_choice_optin_action_browser",
  many_ad_vendors: "behaviorFinding_many_ad_vendors_action_browser",
  ad_vendors: "behaviorFinding_ad_vendors_action_browser"
});
const JURISDICTIONS = new Set(["optin", "kr", "other"]);
const UNREADABLE_REASONS = new Set(["REDIRECTED", "OTHER_SITE", "TOO_LITTLE_TEXT", "NOT_POLICY"]);
// Only a failed load is worth trying again; a redirect, another site or a page that is not
// a policy answers the same way every time.
const RETRYABLE_CODES = new Set(["FETCH_FAILED"]);
// The "쿠키 선택" block (design 2026-12-06 §2). Keys are written out so the
// language tests find every one.
const CONSENT_OPTION_KEYS = Object.freeze({
  reject_all: "consentOption_reject_all",
  necessary_only: "consentOption_necessary_only",
  accept_all: "consentOption_accept_all"
});
const CONSENT_CURRENT_KEYS = Object.freeze({
  none: "consentCurrent_none",
  rejected: "consentCurrent_rejected",
  necessary_only: "consentCurrent_necessary_only",
  accepted: "consentCurrent_accepted",
  earlier: "consentCurrent_earlier",
  unknown: "consentCurrent_unknown"
});
const CONSENT_APPLIED_KEYS = Object.freeze({
  reject_all: "consentApplied_reject_all",
  necessary_only: "consentApplied_necessary_only",
  accept_all: "consentApplied_accept_all"
});
const CONSENT_NOTICES = Object.freeze({
  apply_failed: { key: "consentApplyFailed", error: true },
  settings_opened: { key: "consentSettingsOpened", error: false },
  settings_failed: { key: "consentSettingsFailed", error: true },
  settings_navigates: { key: "consentSettingsNavigates", error: true }
});
const CONSENT_PLATFORM_NAMES = Object.freeze({
  onetrust: "OneTrust",
  cookiebot: "Cookiebot",
  didomi: "Didomi"
});
const CONSENT_KIND_ORDER = Object.keys(CONSENT_OPTION_KEYS);
const MAX_CONSENT_LABEL_CHARS = 60;
const MAX_CONSENT_ID_CHARS = 16;
const SUMMARY_NAMES = 3;
const FACT_NAMES = 8;
const EVIDENCE_HOSTS = 4;
const MAX_URL_CHARS = 2048;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Web addresses only: the popup opens these with chrome.tabs.create.
export function safeDocumentUrl(value) {
  const text = String(value || "");
  if (!text || text.length > MAX_URL_CHARS) return "";
  try {
    const url = new URL(text);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

function normalizeLevel(level) {
  return LEVELS.has(level) ? level : "unknown";
}

function levelWord(level, t) {
  return t(`verdictLevel_${normalizeLevel(level)}`);
}

function textList(values) {
  return (Array.isArray(values) ? values : []).map((value) => String(value ?? "")).filter(Boolean).slice(0, 200);
}

// "Meta Pixel, Kakao Pixel, Criteo and 2 more". `total` counts companies
// beyond the names a finding carries (behavior.js keeps at most 12 names).
function formatNames(values, t, limit = SUMMARY_NAMES, total = 0) {
  const names = textList(values);
  const shown = names.slice(0, limit);
  const rest = Math.max(names.length, Number(total) || 0) - shown.length;
  return rest > 0 ? `${shown.join(", ")} ${t("listMore", [rest])}` : shown.join(", ");
}

function bySeverity(findings) {
  return (Array.isArray(findings) ? findings : [])
    .filter((finding) => finding && typeof finding === "object")
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => (SEVERITY_RANK[b.finding.severity] || 0) - (SEVERITY_RANK[a.finding.severity] || 0) || a.index - b.index)
    .map(({ finding }) => finding);
}

function vendorCount(params) {
  const count = Number(params?.count);
  return Number.isFinite(count) && count >= 0 ? count : textList(params?.vendors).length;
}

// What a finding says, in the current language. Behavior findings carry ids
// and params only; document findings carry the analyzer's own localized text
// (the popup re-runs the analyzer when the language changes).
// `siteCookieBlock`: the behavior area can block ad cookies on this site.
function findingText(areaId, finding, t, siteCookieBlock = false) {
  const params = finding.params || {};
  if (areaId === "behavior") {
    if (!BEHAVIOR_FINDING_IDS.has(finding.id)) return null;
    const names = formatNames(params.vendors, t, SUMMARY_NAMES, vendorCount(params));
    const cookiesOnly = finding.id === "tracking_after_reject" && vendorCount(params) === 0 && Number(params.cookieCount) > 0;
    return {
      title: t(`behaviorFinding_${finding.id}_title`),
      detail: cookiesOnly
        ? t("behaviorFinding_tracking_after_reject_detail_cookies", [params.cookieCount])
        : t(`behaviorFinding_${finding.id}_detail`, [vendorCount(params), names]),
      advice: t(
        !siteCookieBlock && Object.hasOwn(BROWSER_COOKIE_ADVICE_KEYS, finding.id)
          ? BROWSER_COOKIE_ADVICE_KEYS[finding.id]
          : `behaviorFinding_${finding.id}_action`
      ),
      hosts: textList(finding.evidence).slice(0, EVIDENCE_HOSTS),
      sentence: ""
    };
  }
  if (finding.id === "contacted_ad_vendor_unnamed") {
    return {
      title: t("verdictFinding_contacted_ad_vendor_unnamed_title"),
      detail: t("verdictFinding_contacted_ad_vendor_unnamed_detail", [formatNames(params.unnamed, t, FACT_NAMES)]),
      advice: t("verdictFinding_contacted_ad_vendor_unnamed_action"),
      hosts: [],
      sentence: ""
    };
  }
  return {
    title: String(finding.title || finding.id || ""),
    detail: String(finding.detail || ""),
    advice: String(finding.advice || ""),
    hosts: [],
    sentence: typeof finding.evidence === "string" ? finding.evidence : ""
  };
}

function headline(verdict, t) {
  const level = normalizeLevel(verdict?.overall?.level);
  if (level === "low") return t("verdictHeadline_low");
  if (level === "unknown") return t("verdictHeadline_unknown");
  const area = (verdict.areas || []).find((item) => item?.id === verdict.overall.areaId);
  if (!area) return "";
  const finding =
    (area.findings || []).find((item) => item?.id === verdict.overall.findingId) || bySeverity(area.findings)[0];
  if (!finding) return "";
  if (area.id === "behavior" && BEHAVIOR_FINDING_IDS.has(finding.id)) {
    return VENDOR_HEADLINE_IDS.has(finding.id)
      ? t(`verdictHeadline_${finding.id}`, [
          vendorCount(finding.params),
          formatNames(finding.params?.vendors, t, SUMMARY_NAMES, vendorCount(finding.params))
        ])
      : t(`verdictHeadline_${finding.id}`);
  }
  return findingText(area.id, finding, t)?.title || "";
}

// The mascot for the overall answer. Only these names reach a class (and,
// through popup.css, a file name).
const MASCOT_STATES = new Set(["analyzing", "low", "medium", "high", "unknown"]);

export function verdictMascotState(verdict) {
  return normalizeLevel(verdict?.overall?.level);
}

// Decorative: the level word and the sentence beside it are what is read.
// popup.css plays the sprite once; `settled` holds its last frame when the
// card is drawn again with the same mascot (a document landed, the language
// changed).
function renderMascot(state, settled) {
  const name = MASCOT_STATES.has(state) ? state : "unknown";
  return `<span class="verdict-mascot mascot-${name}${settled ? " is-settled" : ""}" data-mascot="${name}" aria-hidden="true"></span>`;
}

export function renderVerdict(verdict, { t, mascotSettled = false } = {}) {
  const level = normalizeLevel(verdict?.overall?.level);
  const areas = Array.isArray(verdict?.areas) ? verdict.areas : [];
  const pending = areas.some((area) => area?.state === "loading");
  // A verdict built without a document says so, so "low" is never read as
  // "the policy was checked and is fine" when it could not be read.
  const partial =
    !pending &&
    level !== "unknown" &&
    areas.some((area) => DOCUMENT_AREA_IDS.has(area?.id) && ["unreadable", "not_found", "not_policy"].includes(area.state));
  const sentence = headline(verdict || {}, t);
  return `<div class="verdict-card level-${level}" data-level="${level}">
  ${renderMascot(level, mascotSettled)}
  <div class="verdict-body">
  <h2 class="verdict-level"><span class="level-dot" aria-hidden="true"></span><span class="level-word">${escapeHtml(levelWord(level, t))}</span></h2>
  ${sentence ? `<p class="verdict-sentence">${escapeHtml(sentence)}</p>` : ""}
  ${pending ? `<p class="verdict-pending"><span class="spinner" aria-hidden="true"></span>${escapeHtml(t("verdictPending"))}</p>` : ""}
  ${partial ? `<p class="verdict-detail">${escapeHtml(t("verdictPartial"))}</p>` : ""}
  </div>
</div>`;
}

// The card shown while the page is being read.
export function renderLoading({ t, mascotSettled = false } = {}) {
  return `<div class="verdict-card is-loading" data-level="loading">
  ${renderMascot("analyzing", mascotSettled)}
  <div class="verdict-body">
  <p class="verdict-sentence"><span class="spinner" aria-hidden="true"></span>${escapeHtml(t("verdictLoading"))}</p>
  </div>
</div>`;
}

// A card for a page that cannot be judged (unsupported tab, read failure).
export function renderMessage({ title = "", detail = "", mascotSettled = false } = {}) {
  return `<div class="verdict-card is-message" data-level="unknown">
  ${renderMascot("unknown", mascotSettled)}
  <div class="verdict-body">
  <h2 class="verdict-level"><span class="level-word">${escapeHtml(title)}</span></h2>
  ${detail ? `<p class="verdict-detail">${escapeHtml(detail)}</p>` : ""}
  </div>
</div>`;
}

function behaviorSummary(area, t) {
  const facts = new Map((area.facts || []).map((fact) => [fact?.key, fact?.params || {}]));
  const parts = [];
  for (const [key, summaryKey] of [
    ["adVendors", "summaryAds"],
    ["analyticsVendors", "summaryAnalytics"],
    ["replayVendors", "summaryReplay"]
  ]) {
    const count = textList(facts.get(key)?.vendors).length;
    if (count > 0) parts.push(t(summaryKey, [count]));
  }
  return parts.length ? parts.join(" · ") : t("summaryNoTrackers");
}

function documentSummary(area, t) {
  const findings = bySeverity(area.findings);
  if (findings.length > 0) {
    const first = findingText(area.id, findings[0], t)?.title || "";
    return findings.length > 1 ? `${first} ${t("summaryMoreConcerns", [findings.length - 1])}` : first;
  }
  const positives = Array.isArray(area.positives) ? area.positives.length : 0;
  return positives > 0
    ? `${t("summaryNoConcerns")} · ${t("summaryGoodPoints", [positives])}`
    : t("summaryNoConcerns");
}

function factText(fact, { t, tA }) {
  const params = fact?.params || {};
  switch (fact?.key) {
    case "behaviorFact_cookies":
      return t("behaviorFact_cookies", [Number(params.total) || 0, Number(params.tracking) || 0]);
    case "adVendors":
    case "analyticsVendors":
    case "replayVendors":
      return t(`behaviorFact_${fact.key}`, [formatNames(params.vendors, t, FACT_NAMES)]);
    case "behaviorConsent_choice_earlier":
    case "behaviorFact_firstPartyOnly":
    case "behaviorFact_noRefusalOption":
      return t(fact.key);
    case "baselineDelta":
      return t("verdictFact_baselineDelta", [Number(params.requests) || 0, Number(params.cookies) || 0]);
    case "dataCategories":
      return t("verdictFact_dataCategories", [Number(params.count) || 0, Number(params.sensitive) || 0]);
    case "analysisTruncated":
      return typeof tA === "function" ? tA("analysisTruncated") : "";
    case "policyNamesVendors":
      return t("verdictFact_policyNamesVendors", [textList(params.named).length, textList(params.unnamed).length]);
    default:
      return "";
  }
}

function renderFinding(areaId, finding, t, siteCookieBlock = false) {
  const text = findingText(areaId, finding, t, siteCookieBlock);
  if (!text) return "";
  const severity = SEVERITY_RANK[finding.severity] ? finding.severity : "low";
  const evidence = text.sentence
    ? `<p class="finding-label">${escapeHtml(t("evidenceLabel"))}</p><blockquote>${escapeHtml(text.sentence)}</blockquote>`
    : text.hosts.length
      ? `<p class="finding-hosts"><span class="finding-label">${escapeHtml(t("evidenceHostsLabel"))}</span> ${escapeHtml(text.hosts.join(", "))}</p>`
      : "";
  return `<article class="finding sev-${severity}">
      <h3 class="finding-title">${escapeHtml(text.title)}</h3>
      ${evidence}
      ${text.detail ? `<p class="finding-meaning"><span class="finding-label">${escapeHtml(t("meaningLabel"))}</span> ${escapeHtml(text.detail)}</p>` : ""}
      ${text.advice ? `<p class="finding-advice"><span class="finding-label">${escapeHtml(t("adviceLabel"))}</span> ${escapeHtml(text.advice)}</p>` : ""}
    </article>`;
}

function areaDetails(area, { t, tA }) {
  const findings = bySeverity(area.findings)
    .map((finding) => renderFinding(area.id, finding, t, area.adCookiesBlockable === true))
    .join("");
  const facts = [];
  if (area.id === "behavior" && JURISDICTIONS.has(area.jurisdiction)) {
    facts.push(t(`behaviorJurisdiction_${area.jurisdiction}`));
  }
  for (const fact of area.facts || []) {
    const line = factText(fact, { t, tA });
    if (line) facts.push(line);
  }
  const positives = (Array.isArray(area.positives) ? area.positives : [])
    .map((item) => String(item?.title || ""))
    .filter(Boolean);
  const url = DOCUMENT_AREA_IDS.has(area.id) ? safeDocumentUrl(area.url) : "";
  const source = DOCUMENT_AREA_IDS.has(area.id) ? sourceLine(area, t) : "";
  return [
    area.id === "behavior" ? renderConsentChoices(area.consentChoices, { t }) : "",
    source ? `<p class="area-source">${escapeHtml(source)}</p>` : "",
    findings,
    positives.length
      ? `<h3 class="details-title">${escapeHtml(t("positivesTitle"))}</h3><ul class="positives">${positives.map((title) => `<li>${escapeHtml(title)}</li>`).join("")}</ul>`
      : "",
    facts.length
      ? `<h3 class="details-title">${escapeHtml(t("factsTitle"))}</h3><ul class="facts">${facts.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`
      : "",
    url
      ? `<button type="button" class="link-button" data-action="open-document" data-url="${escapeHtml(url)}">${escapeHtml(t("openDocument"))}</button>`
      : ""
  ].join("");
}

function stateText(area, t) {
  if (area.id === "behavior") {
    if (area.state === "loading") return t("verdictLoading");
    if (area.observationOff) return t("verdictState_observation_off");
    return t("verdictBehavior_noActivity");
  }
  if (area.state === "loading" && area.discovering === true) return t("documentSearching");
  return t(`verdictState_${area.state}`);
}

// The extra line under a document area's state: why it could not be read, or
// that the site's home page and common addresses were checked as well.
function stateNote(area, state, t) {
  if (state === "unreadable") {
    const code = typeof area.code === "string" ? area.code : "";
    return t(UNREADABLE_REASONS.has(code) ? `verdictUnreadable_${code}` : "verdictUnreadable_other");
  }
  return state === "not_found" && area.searched === true && DOCUMENT_AREA_IDS.has(area.id)
    ? t("documentNotFoundSearched")
    : "";
}

// Where a document found by searching the site was found: the source and host.
function sourceLine(area, t) {
  const via = typeof area.via === "string" ? area.via : "";
  if (!DISCOVERY_VIA.has(via)) return "";
  const url = safeDocumentUrl(area.url);
  if (!url) return "";
  try {
    return t(`documentFoundVia_${via}`, [new URL(url).hostname.replace(/^www\./, "")]);
  } catch {
    return "";
  }
}

export function renderArea(area, { t, tA, expanded = false } = {}) {
  const id = area?.id;
  if (!AREA_IDS.has(id)) return "";
  const state = AREA_STATES.has(area.state) ? area.state : "not_found";
  const title = escapeHtml(t(`verdictArea_${id}`));

  if (state === "ready") {
    const level = normalizeLevel(area.level);
    const summary = id === "behavior" ? behaviorSummary(area, t) : documentSummary(area, t);
    const open = expanded === true;
    return `<li class="area level-${level}" data-area="${id}" data-state="ready">
  <button type="button" class="area-toggle" data-action="toggle-area" data-area="${id}" aria-expanded="${open}" aria-controls="area-${id}-details">
    <span class="area-text"><span class="area-title">${title}</span><span class="area-summary">${escapeHtml(summary)}</span></span>
    <span class="level-pill level-${level}">${escapeHtml(levelWord(level, t))}</span>
    <span class="chevron" aria-hidden="true"></span>
  </button>
  <div class="area-details" id="area-${id}-details"${open ? "" : " hidden"}>${areaDetails(area, { t, tA })}</div>
</li>`;
  }

  const unreadable = state === "unreadable";
  const code = typeof area.code === "string" ? area.code : "";
  const reason = stateNote(area, state, t);
  const url = unreadable ? safeDocumentUrl(area.url) : "";
  const buttons = [
    url
      ? `<button type="button" class="area-button" data-action="open-document" data-url="${escapeHtml(url)}">${escapeHtml(t("openDocumentUnreadable"))}</button>`
      : "",
    unreadable && url && RETRYABLE_CODES.has(code)
      ? `<button type="button" class="area-button" data-action="retry-document" data-area="${id}">${escapeHtml(t("retryDocument"))}</button>`
      : ""
  ].join("");
  // Behavior not judged (an unwatched load): the site's cookie choices still
  // work, so they sit open below the row.
  const choices = id === "behavior" && state !== "loading" ? renderConsentChoices(area.consentChoices, { t }) : "";
  return `<li class="area state-${state}" data-area="${id}" data-state="${state}">
  <div class="area-row">
    <span class="area-text"><span class="area-title">${title}</span><span class="area-summary">${escapeHtml(stateText({ ...area, state }, t))}</span>${reason ? `<span class="area-reason">${escapeHtml(reason)}</span>` : ""}</span>
    ${state === "loading" ? `<span class="spinner" aria-hidden="true"></span>` : ""}
    ${buttons ? `<span class="area-buttons">${buttons}</span>` : ""}
  </div>${choices ? `\n  <div class="area-details">${choices}</div>` : ""}
</li>`;
}

function compactLabel(value) {
  return String(value ?? "").replace(/\s+/g, "").toLowerCase();
}

function consentOptionButton(option, { t, disabled }) {
  const kind = option.kind;
  const platform = Object.hasOwn(CONSENT_PLATFORM_NAMES, option.platform) ? option.platform : "";
  const id = typeof option.optionId === "string" ? option.optionId.slice(0, MAX_CONSENT_ID_CHARS) : "";
  if (!platform && !id) return "";
  const kindText = t(platform && kind === "reject_all" ? "consentOption_reject_all_platform" : CONSENT_OPTION_KEYS[kind]);
  // The site's own wording (already cut by the content script), unless it
  // only repeats the kind.
  const label = platform ? "" : String(option.label ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_CONSENT_LABEL_CHARS);
  const siteLabel = label && compactLabel(label) !== compactLabel(kindText) ? label : "";
  const target = platform
    ? `data-consent-platform="${kind}"`
    : `data-consent-option="${escapeHtml(id)}"`;
  return `<button type="button" class="consent-option kind-${kind}" data-action="consent-choice" ${target}${disabled}><span class="consent-option-kind">${escapeHtml(kindText)}</span>${siteLabel ? `<span class="consent-option-label">${escapeHtml(`“${siteLabel}”`)}</span>` : ""}</button>`;
}

function consentNotice(notice, t) {
  if (!notice || typeof notice !== "object") return "";
  if (notice.id === "applied" && Object.hasOwn(CONSENT_APPLIED_KEYS, notice.kind)) {
    return `<p class="consent-notice" role="status">${escapeHtml(`${t(CONSENT_APPLIED_KEYS[notice.kind])} ${t("consentChecking")}`)}</p>`;
  }
  const known = Object.hasOwn(CONSENT_NOTICES, notice.id) ? CONSENT_NOTICES[notice.id] : null;
  if (!known) return "";
  return `<p class="consent-notice${known.error ? " is-error" : ""}" role="status">${escapeHtml(t(known.key))}</p>`;
}

// The site's own cookie choices, one button per kind it offers, refusal
// first. `state` comes from popup.js: options carry an optionId (a banner
// button the content script presses) or a platform (the page-world call).
export function renderConsentChoices(state, { t } = {}) {
  if (!state || typeof state !== "object") return "";
  const disabled = state.busy === true ? " disabled" : "";
  const options = Array.isArray(state.options) ? state.options : [];
  const buttons = CONSENT_KIND_ORDER.map((kind) => options.find((option) => option?.kind === kind))
    .filter(Boolean)
    .map((option) => consentOptionButton(option, { t, disabled }))
    .filter(Boolean);
  const current = Object.hasOwn(CONSENT_CURRENT_KEYS, state.current) ? state.current : "unknown";
  const platform = Object.hasOwn(CONSENT_PLATFORM_NAMES, state.platform) ? CONSENT_PLATFORM_NAMES[state.platform] : "";
  const usesPlatform = platform && options.some((option) => option?.platform === state.platform);
  const linkId =
    typeof state.settingsLink?.id === "string" ? state.settingsLink.id.slice(0, MAX_CONSENT_ID_CHARS) : "";
  let body;
  if (buttons.length > 0) {
    body = `<div class="consent-options">${buttons.join("")}</div>${usesPlatform ? `<p class="consent-note">${escapeHtml(t("consentPlatformVia", [platform]))}</p>` : ""}`;
  } else if (linkId) {
    body = `<div class="consent-options"><button type="button" class="consent-option consent-settings" data-action="open-cookie-settings" data-cookie-settings="${escapeHtml(linkId)}"${disabled}><span class="consent-option-kind">${escapeHtml(t("consentSettingsLink"))}</span></button></div>`;
  } else {
    // A consent tool seen on the page has a choice screen, only not one
    // readable here.
    const noScreenKey =
      state.consentTool === true
        ? "consentChoiceScreenUnreadable"
        : ["none", "unknown"].includes(current)
          ? "consentNoChoiceScreen"
          : "consentNoChoiceNow";
    body = `<p class="consent-note">${escapeHtml(t(noScreenKey))}</p>`;
    // Ruling R-P1: no choice to make here, but the ad companies' cookies can
    // be blocked with the action below.
    if (state.adCookieHint === true) body += `<p class="consent-note">${escapeHtml(t("consentNoChoiceAdCookies"))}</p>`;
  }
  return `<section class="consent-choices">
    <h3 class="details-title">${escapeHtml(t("consentChoicesTitle"))}</h3>
    <p class="consent-current">${escapeHtml(t(CONSENT_CURRENT_KEYS[current]))}</p>
    ${state.via === "auto" ? `<p class="consent-note">${escapeHtml(t("consentAppliedAuto"))}</p>` : ""}
    ${body}
    ${consentNotice(state.notice, t)}
  </section>`;
}

// The verdict in words, for saved results (report.js): the same sentences the
// popup shows, next to the ids, levels and params they come from. Plain
// strings, not HTML; the caller escapes for its own format.
export function describeVerdict(verdict, { t, tA } = {}) {
  const level = normalizeLevel(verdict?.overall?.level);
  const areas = (Array.isArray(verdict?.areas) ? verdict.areas : []).filter((area) => AREA_IDS.has(area?.id));
  const pending = areas.some((area) => area.state === "loading");
  const partial =
    !pending &&
    level !== "unknown" &&
    areas.some((area) => DOCUMENT_AREA_IDS.has(area.id) && ["unreadable", "not_found", "not_policy"].includes(area.state));
  return {
    overall: {
      level,
      levelLabel: levelWord(level, t),
      headline: headline(verdict || {}, t),
      areaId: verdict?.overall?.areaId ?? null,
      findingId: verdict?.overall?.findingId ?? null,
      note: pending ? t("verdictPending") : partial ? t("verdictPartial") : ""
    },
    areas: areas.map((area) => describeArea(area, { t, tA })),
    actions: (Array.isArray(verdict?.actions) ? verdict.actions : [])
      .filter((action) => ACTION_IDS.has(action?.id))
      .map((action) => ({ id: action.id, params: action.params || {}, text: t(`verdictAction_${action.id}`) }))
  };
}

function describeArea(area, { t, tA }) {
  const state = AREA_STATES.has(area.state) ? area.state : "not_found";
  const ready = state === "ready";
  const level = ready ? normalizeLevel(area.level) : "unknown";
  const code = typeof area.code === "string" ? area.code : "";
  const facts = [];
  if (ready && area.id === "behavior" && JURISDICTIONS.has(area.jurisdiction)) {
    facts.push({ key: "jurisdiction", params: { jurisdiction: area.jurisdiction }, text: t(`behaviorJurisdiction_${area.jurisdiction}`) });
  }
  if (ready) {
    for (const fact of area.facts || []) {
      const text = factText(fact, { t, tA });
      if (text) facts.push({ key: fact.key, params: fact.params || {}, text });
    }
  }
  const url = DOCUMENT_AREA_IDS.has(area.id) ? safeDocumentUrl(area.url) : "";
  return {
    id: area.id,
    title: t(`verdictArea_${area.id}`),
    state,
    stateLabel: ready ? "" : stateText({ ...area, state }, t),
    reason: stateNote(area, state, t),
    level,
    levelLabel: levelWord(level, t),
    summary: ready ? (area.id === "behavior" ? behaviorSummary(area, t) : documentSummary(area, t)) : "",
    ...(url ? { url } : {}),
    ...(code ? { code } : {}),
    findings: ready
      ? bySeverity(area.findings)
          .map((finding) => {
            const text = findingText(area.id, finding, t, area.adCookiesBlockable === true);
            if (!text) return null;
            const severity = SEVERITY_RANK[finding.severity] ? finding.severity : "low";
            return {
              id: String(finding.id || ""),
              severity,
              severityLabel: levelWord(severity, t),
              params: finding.params || {},
              title: text.title,
              detail: text.detail,
              advice: text.advice,
              evidence: text.sentence,
              hosts: text.hosts
            };
          })
          .filter(Boolean)
      : [],
    positives: ready
      ? (Array.isArray(area.positives) ? area.positives : [])
          .filter((item) => item?.title)
          .map((item) => ({ id: String(item.id || ""), title: String(item.title) }))
      : [],
    facts
  };
}

// The ad-cookie action (spec §4): a button that blocks the ad companies'
// cookies on this site, or, once blocked, what is blocked and an undo.
// `state` comes from popup.js: { blocked, companies, busy, notice }.
function cookieBlockAction(state, t) {
  const disabled = state?.busy === true ? " disabled" : "";
  const known = Object.hasOwn(COOKIE_BLOCK_NOTICES, state?.notice) ? COOKIE_BLOCK_NOTICES[state.notice] : null;
  const notice = known
    ? `<p class="action-note${known.error ? " is-error" : ""}" role="status">${escapeHtml(t(known.key))}</p>`
    : "";
  if (state?.blocked === true) {
    const companies = Number.isInteger(state.companies) && state.companies > 0 ? state.companies : 1;
    return `<li class="action-cookie-block is-blocked"><span class="action-text">${escapeHtml(t("cookieBlockActive", [String(companies)]))}</span> · <button type="button" class="action-link" data-action="unblock-ad-cookies"${disabled}>${escapeHtml(t("cookieBlockUndo"))}</button>${notice}</li>`;
  }
  return `<li class="action-cookie-block"><button type="button" class="action-button" data-action="block-ad-cookies"${disabled}>${escapeHtml(t("verdictAction_block_ad_cookies"))}</button>${notice}</li>`;
}

export function renderActions(verdict, { t, cookieBlock = null } = {}) {
  const actions = (Array.isArray(verdict?.actions) ? verdict.actions : []).filter((action) => ACTION_IDS.has(action?.id));
  // A blocked site can be undone even on a visit that shows no ad company.
  if (cookieBlock?.blocked === true && !actions.some((action) => action.id === "block_ad_cookies")) {
    actions.push({ id: "block_ad_cookies", params: {} });
  }
  if (actions.length === 0) return "";
  const item = (action) =>
    action.id === "block_ad_cookies" ? cookieBlockAction(cookieBlock, t) : `<li>${escapeHtml(t(`verdictAction_${action.id}`))}</li>`;
  return `<h2 class="section-title">${escapeHtml(t("actionsTitle"))}</h2>
<ul class="action-list">${actions.map(item).join("")}</ul>`;
}

function menuButton(action, label, { enabled = true, hint = "", extra = "" } = {}) {
  return `<button type="button" class="menu-item" data-action="${action}"${extra}${enabled ? "" : " disabled"}>${escapeHtml(label)}${hint ? `<span class="menu-hint">${escapeHtml(hint)}</span>` : ""}</button>`;
}

// The ⋯ menu: secondary tools in plain words. Tools that read or write stored
// data are disabled when trusted local storage is unavailable. The page-badge
// switch lives on the settings page.
export function renderMoreMenu({
  t,
  canWatchPolicy = false,
  canExport = false,
  storageAvailable = false,
  locale = "auto"
} = {}) {
  const stored = storageAvailable === true;
  const watch = stored && canWatchPolicy === true;
  const selected = ["auto", "ko", "en"].includes(locale) ? locale : "auto";
  const option = (value, key) =>
    `<option value="${value}"${value === selected ? " selected" : ""}>${escapeHtml(t(key))}</option>`;
  return `<div class="menu-group">
  ${menuButton("paste", t("menuPaste"))}
  ${menuButton("export-markdown", t("menuExportMarkdown"), { enabled: canExport === true })}
  ${menuButton("export-json", t("menuExportJson"), { enabled: canExport === true })}
</div>
<div class="menu-group">
  ${menuButton("watch-policy", t("menuWatchPolicy"), {
    enabled: watch,
    hint: canWatchPolicy === true ? t("menuWatchPolicyHint") : t("menuWatchPolicyUnavailable")
  })}
  ${menuButton("stop-watching", t("menuStopWatching"), { enabled: watch })}
  ${menuButton("check-policies", t("menuCheckPolicies"), { enabled: stored })}
</div>
<div class="menu-group">
  ${menuButton("save-baseline", t("menuSaveBaseline"), { enabled: stored })}
  ${menuButton("reset-observation", t("menuResetObservation"), { enabled: stored })}
</div>
<div class="menu-group">
  <label class="menu-language"><span>${escapeHtml(t("languageLabel"))}</span><select id="uiLanguageSelect" data-action="language"${stored ? "" : " disabled"}>${option("auto", "languageAuto")}${option("ko", "languageKorean")}${option("en", "languageEnglish")}</select></label>
</div>`;
}
