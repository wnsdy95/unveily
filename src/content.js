(() => {
  if (globalThis.__unveilyContentScriptLoaded) return;
  const createDomWorkContext = globalThis.__unveilyDomWorkLimits?.createContext;
  const collectMutationRoots = globalThis.__unveilyDomWorkLimits?.collectMutationRoots;
  if (typeof createDomWorkContext !== "function" || typeof collectMutationRoots !== "function") return;
  globalThis.__unveilyContentScriptLoaded = true;

  const RISK_SCAN_DELAY_MS = 900;
  const RISK_RESCAN_MIN_INTERVAL_MS = 15000;
  const MAX_POLICY_GATE_TEXT_LENGTH = 120000;
  const MAX_POLICY_AUTO_SCAN_TEXT_LENGTH = 80000;
  const MAX_READABLE_CANDIDATES = 80;
  const MAX_SCORE_TEXT_LENGTH = 20000;
  const MAX_FORM_CANDIDATES = 500;
  const MAX_CONSENT_CANDIDATES = 120;
  const MAX_DOM_NODES_VISITED = 20000;
  const MAX_CONTAINER_NODES_VISITED = 2000;
  const MAX_TEXT_NODES_VISITED = 50000;
  const MAX_MUTATION_ROOTS = 8;
  const MAX_MUTATION_RECORDS = 64;
  const MAX_MUTATION_ADDED_NODES = 64;
  const MAX_MUTATION_CONSENT_CANDIDATES = 24;
  const MAX_MUTATION_NODES_VISITED = 600;
  const MAX_MUTATION_FILTER_NODES = 4096;
  const MAX_MUTATION_FILTER_STYLES = 4096;
  const MAX_MUTATION_FILTER_TIME_MS = 25;
  const MAX_VISIBILITY_ANCESTORS = 64;
  const MAX_AUTOMATIC_SCAN_NODES = 50_000;
  const MAX_AUTOMATIC_SCAN_STYLES = 12_000;
  const MAX_AUTOMATIC_SCAN_TIME_MS = 75;
  const MAX_EXPLICIT_SCAN_NODES = 120_000;
  const MAX_EXPLICIT_SCAN_STYLES = 30_000;
  const MAX_EXPLICIT_SCAN_TIME_MS = 200;
  const MAX_CONSENT_SCAN_NODES = 30_000;
  const MAX_CONSENT_SCAN_STYLES = 8_000;
  const MAX_CONSENT_SCAN_TIME_MS = 50;
  const CONSENT_ATTRIBUTE_WATCH_MS = 30000;
  // Consent management platforms, matched by iframe src host (registrable
  // domain or subdomain). Content scripts cannot import modules, so this list
  // is duplicated from CONSENT_FRAMEWORK_HOSTS in behavior.js and in the popup
  // fallback; test/popupFallbackRuntime.test.js keeps all three equal.
  const CMP_FRAME_HOSTS = [
    ["privacy-mgmt.com", "Sourcepoint"],
    ["sp-prod.net", "Sourcepoint"],
    ["cookielaw.org", "OneTrust"],
    ["onetrust.com", "OneTrust"],
    ["cookiebot.com", "Cookiebot"],
    ["privacy-center.org", "Didomi"],
    ["quantcast.mgr.consensu.org", "Quantcast"],
    ["trustarc.com", "TrustArc"]
  ];
  const MAX_CMP_FRAME_SCAN = 50;
  const MAX_CMP_FRAMES = 4;
  // Links to the site's own documents (design §5). Collected raw here and
  // ranked by rankDocumentLinks (src/documentLinks.js) in the popup. The popup
  // fallback duplicates this collection; test/contentTextPrivacyRuntime.test.js
  // keeps both equal.
  const MAX_DOCUMENT_LINK_NODES = 20000;
  const MAX_DOCUMENT_LINK_ANCHORS = 200;
  const MAX_DOCUMENT_LINK_TAIL_ANCHORS = 120;
  const MAX_DOCUMENT_LINK_TEXT_NODES = 48;
  const MAX_DOCUMENT_LINK_TEXT_LENGTH = 200;
  const MAX_DOCUMENT_LINK_HREF_LENGTH = 2048;
  const MAX_DOCUMENT_LINK_FOOTER_ANCESTORS = 32;
  const MAX_DOCUMENT_LINK_FOOTER_NAME_LENGTH = 300;
  const MAX_PAGE_LANGUAGE_LENGTH = 35;
  const MAX_REMEMBERED_CONSENT_CONTAINERS = 8;
  const MAX_CONSENT_OPTION_LABEL_LENGTH = 60;
  // Page text is cut before it is compared, so a hostile label stays cheap.
  const MAX_CONSENT_OPTION_MATCH_LENGTH = 120;
  const MAX_SETTINGS_LINK_SCAN = 400;
  const CONSENT_OPTION_KINDS = ["reject_all", "necessary_only", "accept_all"];
  // Automatic refusal (opt-in): press once, a moment after the banner is seen.
  const AUTO_REJECT_DELAY_MS = 600;
  const AUTO_REJECT_CHECK_DELAY_MS = 200;
  const AUTO_REJECT_WATCH_MS = 30000;
  const MAX_AUTO_REJECT_LABEL_LENGTH = 40;
  const MAX_AUTO_REJECT_LABEL_WORDS = 6;
  const MAX_COOKIE_WALL_TEXT_LENGTH = 3000;
  // Korean has no spaces between words, so these match inside a word; the
  // Latin ones below only match a whole word ("payment" is not "pay").
  const COOKIE_WALL_KOREAN_WORDS = ["구독", "결제", "유료"];
  const COOKIE_WALL_LATIN_WORDS = new Set(["abo", "pay", "paywall"]);
  const AD_FREE_PHRASES = ["ad-free", "ad free", "adfree", "광고 없이", "광고없이"];
  // Ids the big consent platforms give their banner buttons, tried first.
  const KNOWN_CONSENT_BUTTONS = [
    { id: "onetrust-reject-all-handler", kind: "reject_all" },
    { id: "onetrust-accept-btn-handler", kind: "accept_all" },
    { id: "CybotCookiebotDialogBodyButtonDecline", kind: "reject_all" },
    { id: "CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll", kind: "accept_all" },
    { id: "didomi-notice-disagree-button", kind: "reject_all" },
    { id: "didomi-notice-agree-button", kind: "accept_all" }
  ];
  // Compacted labels (letters and digits only, lower case) of the controls
  // that reopen a site's cookie settings.
  const COOKIE_SETTINGS_LABELS = [
    "쿠키 설정",
    "쿠키 설정 변경",
    "쿠키 관리",
    "개인정보 선택",
    "cookie settings",
    "cookie preferences",
    "manage cookies",
    "privacy choices",
    "your privacy choices",
    "do not sell or share"
  ].map(compactConsentLabel);
  // A control with one of these words saves or opens settings, never a choice.
  const CONSENT_SETTINGS_WORD_PATTERN = /설정|저장|save|manage|preferences|settings|customi[sz]e/i;
  const CONSENT_CANDIDATE_SELECTOR = [
    "[role='dialog']",
    "dialog",
    "aside[id*='cookie' i]",
    "aside[class*='cookie' i]",
    "footer[id*='cookie' i]",
    "footer[class*='cookie' i]",
    "[aria-label*='cookie' i]",
    "[aria-label*='consent' i]",
    "[id*='cookie' i]",
    "[class*='cookie' i]",
    "[id*='consent' i]",
    "[class*='consent' i]",
    "[id*='cmp' i]",
    "[class*='cmp' i]",
    "[id*='onetrust' i]",
    "[class*='onetrust' i]",
    "[id*='cookiebot' i]",
    "[class*='cookiebot' i]",
    "[id*='didomi' i]",
    "[class*='didomi' i]",
    "[id*='quantcast' i]",
    "[class*='quantcast' i]",
    "[id*='trustarc' i]",
    "[class*='trustarc' i]",
    "[id*='gdpr' i]",
    "[class*='gdpr' i]",
    "[data-testid*='cookie' i]",
    "[data-testid*='consent' i]",
    "[data-consent]"
  ].join(", ");
  const BLOCKED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CANVAS"]);
  const USER_INPUT_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);
  const USER_INPUT_ROLES = new Set(["textbox", "searchbox", "combobox"]);
  const POLICY_HINTS = [
    "terms",
    "privacy",
    "policy",
    "agreement",
    "condition",
    "약관",
    "개인정보",
    "처리방침",
    "이용약관",
    "동의"
  ];
  const CONSENT_HINTS = [
    "cookie",
    "cookies",
    "consent",
    "privacy choices",
    "do not sell",
    "opt out",
    "쿠키",
    "동의",
    "개인정보 선택",
    "판매 거부"
  ];
  const STRONG_POLICY_HINTS = [
    "privacy policy",
    "privacy notice",
    "terms of service",
    "terms and conditions",
    "개인정보처리방침",
    "개인정보 처리방침",
    "서비스 이용약관",
    "이용약관"
  ];
  const SUPPORTING_POLICY_HINTS = [
    "personal data",
    "personal information",
    "data controller",
    "retention period",
    "third parties",
    "수집하는 개인정보",
    "개인정보 보호책임자",
    "보유 및 이용기간",
    "제3자 제공",
    "처리 목적"
  ];
  let riskScanTimer = null;
  let riskMutationObserver = null;
  let lastRiskScanAt = 0;
  let riskNavigationGeneration = 0;
  let lastRiskScanFingerprint = "";
  let consentDetectedAt = null;
  let consentChoiceAt = null;
  let consentChoice = null;
  // Controls found by the last GET_CONSENT_OPTIONS, so a later press acts on
  // the element the popup showed. Rebuilt on every read.
  let consentOptionElements = new Map();
  // Ruling R23: banners seen during this page load, kept after they leave the
  // page so a choice made before the popup opened is still judged.
  let rememberedConsentContainers = new Map();
  let seenCmpFrames = [];
  let detectedConsentContainer = null;
  let consentPresenceObserver = null;
  let consentPresenceTimer = null;
  let consentAttributeWatchTimer = null;
  const pendingConsentRoots = new Set();
  let automaticObservationActive = false;
  let autoRejectEnabled = false;
  let autoRejectDone = false;
  let autoRejectTimer = null;
  let autoRejectCheckTimer = null;
  let autoRejectObserver = null;
  let autoRejectWindowEndsAt = 0;
  let autoRejectWindowOver = false;
  let autoRejectWindowTimer = null;
  let prerenderActivationListenerRegistered = false;
  let settingsSyncSequence = 0;

  function compactConsentLabel(text) {
    return String(text || "")
      .slice(0, MAX_CONSENT_OPTION_MATCH_LENGTH)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function automaticScanContext() {
    return createDomWorkContext({
      maxNodes: MAX_AUTOMATIC_SCAN_NODES,
      maxStyles: MAX_AUTOMATIC_SCAN_STYLES,
      maxElapsedMs: MAX_AUTOMATIC_SCAN_TIME_MS
    });
  }

  function explicitScanContext() {
    return createDomWorkContext({
      maxNodes: MAX_EXPLICIT_SCAN_NODES,
      maxStyles: MAX_EXPLICIT_SCAN_STYLES,
      maxElapsedMs: MAX_EXPLICIT_SCAN_TIME_MS
    });
  }

  function consentScanContext() {
    return createDomWorkContext({
      maxNodes: MAX_CONSENT_SCAN_NODES,
      maxStyles: MAX_CONSENT_SCAN_STYLES,
      maxElapsedMs: MAX_CONSENT_SCAN_TIME_MS
    });
  }

  function mutationFilterContext() {
    return createDomWorkContext({
      maxNodes: MAX_MUTATION_FILTER_NODES,
      maxStyles: MAX_MUTATION_FILTER_STYLES,
      maxElapsedMs: MAX_MUTATION_FILTER_TIME_MS
    });
  }

  function takeDomNode(context) {
    return context?.budget?.takeNode() !== false;
  }

  function takeStyleRead(context) {
    return context?.budget?.takeStyle() !== false;
  }

  function domWorkAvailable(context) {
    return context?.budget?.check() !== false;
  }

  function shadowIncludingParentElement(element) {
    if (!(element instanceof Element)) return null;
    if (element.parentElement instanceof Element) return element.parentElement;
    try {
      const root = element.getRootNode?.();
      return root?.host instanceof Element ? root.host : null;
    } catch {
      return null;
    }
  }

  function documentIsEditable() {
    try {
      return String(document.designMode || "").toLowerCase() === "on";
    } catch {
      return true;
    }
  }

  function styleAllowsUserEditing(style) {
    return [style?.userModify, style?.webkitUserModify].some((value) =>
      String(value || "").toLowerCase().startsWith("read-write")
    );
  }

  function elementMarksUserInput(element, context = null) {
    if (!(element instanceof Element)) return false;
    try {
      if (element.isContentEditable === true) return true;
      if (USER_INPUT_TAGS.has(element.tagName)) return true;
      const contentEditable = element.getAttribute("contenteditable");
      if (contentEditable !== null && String(contentEditable).toLowerCase() !== "false") return true;
      const roles = String(element.getAttribute("role") || "")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      if (roles.some((role) => USER_INPUT_ROLES.has(role))) return true;
      return context?.userInputStyleCache?.get(element) === true;
    } catch {
      return true;
    }
  }

  function isUserInputSubtree(node, context = null) {
    if (documentIsEditable()) return true;
    let current = node instanceof Element ? node : node?.parentElement;
    if (!(current instanceof Element)) return false;
    const cache = context?.userInputCache || null;
    if (cache?.has(current)) return cache.get(current);

    const traversed = [];
    let excluded = false;
    let depth = 0;
    while (current && depth < MAX_VISIBILITY_ANCESTORS) {
      if (cache?.has(current)) {
        excluded = cache.get(current);
        current = null;
        break;
      }
      traversed.push(current);
      if (elementMarksUserInput(current, context)) {
        excluded = true;
        current = null;
        break;
      }
      current = shadowIncludingParentElement(current);
      depth += 1;
    }
    if (current) excluded = true;
    if (cache) {
      for (const element of traversed) cache.set(element, excluded);
    }
    return excluded;
  }

  function isVisible(element, context) {
    return isElementTreeVisible(element, context);
  }

  function isElementTreeVisible(element, context = null) {
    if (!(element instanceof Element)) return false;
    if (!domWorkAvailable(context)) return false;
    const visibilityCache = context?.visibilityCache || null;
    const ancestors = [];
    let current = element;
    let visible = true;
    let reachedKnownAncestor = false;

    while (current && ancestors.length < MAX_VISIBILITY_ANCESTORS) {
      if (visibilityCache?.has(current)) {
        visible = visibilityCache.get(current);
        reachedKnownAncestor = true;
        break;
      }
      if (!takeDomNode(context) || !takeStyleRead(context)) {
        visible = false;
        break;
      }
      ancestors.push(current);
      try {
        const style = window.getComputedStyle(current);
        context?.userInputStyleCache?.set(current, styleAllowsUserEditing(style));
        if (
          current.hidden ||
          String(current.getAttribute("aria-hidden") || "").toLowerCase() === "true" ||
          ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS"].includes(current.tagName) ||
          style.display === "none" ||
          ["hidden", "collapse"].includes(style.visibility) ||
          Number.parseFloat(style.opacity) === 0 ||
          style.contentVisibility === "hidden"
        ) {
          visible = false;
          break;
        }
      } catch {
        visible = false;
        break;
      }
      current = shadowIncludingParentElement(current);
    }

    if (current && !reachedKnownAncestor && ancestors.length >= MAX_VISIBILITY_ANCESTORS) visible = false;
    if (visibilityCache) {
      for (const ancestor of ancestors) visibilityCache.set(ancestor, visible);
    }
    return visible;
  }

  function normalizeText(text) {
    return text
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function elementAttributeSummary(element, maxLength = 600) {
    if (!(element instanceof Element)) return "";
    try {
      return ["id", "class", "aria-label", "title"]
        .map((name) => String(element.getAttribute(name) || "").slice(0, 200))
        .join(" ")
        .slice(0, Math.max(0, Math.min(Number(maxLength) || 0, 1200)));
    } catch {
      return "";
    }
  }

  function boundedClosest(element, selector, context, maxAncestors = MAX_VISIBILITY_ANCESTORS) {
    if (!(element instanceof Element) || !domWorkAvailable(context)) return null;
    let selectorCache = context?.closestCache?.get(element);
    if (selectorCache?.has(selector)) return selectorCache.get(selector);

    let match = null;
    let current = element;
    for (let depth = 0; current && depth < maxAncestors; depth += 1) {
      if (!takeDomNode(context)) break;
      if (current.matches(selector)) {
        match = current;
        break;
      }
      current = shadowIncludingParentElement(current);
    }

    if (context?.closestCache) {
      if (!selectorCache) {
        selectorCache = new Map();
        context.closestCache.set(element, selectorCache);
      }
      selectorCache.set(selector, match);
    }
    return match;
  }

  function boundedElements(
    root,
    selector,
    maxMatches,
    maxVisited = MAX_DOM_NODES_VISITED,
    context = null
  ) {
    const start = root instanceof Document ? root.documentElement : root;
    if (
      !(start instanceof Element) ||
      maxMatches <= 0 ||
      maxVisited <= 0 ||
      !domWorkAvailable(context)
    ) {
      return [];
    }

    const matches = [];
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_ALL);
    let node = start;
    let visited = 0;
    while (node && visited < maxVisited && matches.length < maxMatches) {
      if (!takeDomNode(context)) break;
      visited += 1;
      if (node instanceof Element && node.matches(selector)) matches.push(node);
      node = walker.nextNode();
    }
    return matches;
  }

  function cachedTextResult(context, root, maxLength, maxVisited) {
    const cache = context?.textCache?.get(root);
    const exact = cache?.get(`${maxLength}:${maxVisited}`);
    if (exact) return exact;
    if (!cache) return null;
    for (const [, cached] of cache) {
      if (cached.complete && cached.text.length <= maxLength) return cached;
    }
    return null;
  }

  function rememberTextResult(context, root, maxLength, maxVisited, result) {
    if (!context?.textCache) return;
    let cache = context.textCache.get(root);
    if (!cache) {
      cache = new Map();
      context.textCache.set(root, cache);
    }
    cache.set(`${maxLength}:${maxVisited}`, result);
  }

  function boundedTextResult(root, maxLength, maxVisited = MAX_TEXT_NODES_VISITED, context = null) {
    if (
      !(root instanceof Element) ||
      maxLength <= 0 ||
      maxVisited <= 0 ||
      !domWorkAvailable(context)
    ) {
      return { text: "", complete: false };
    }
    const cached = cachedTextResult(context, root, maxLength, maxVisited);
    if (cached) return cached;
    const chunks = [];
    let length = 0;
    let visited = 0;
    let lastBlock = null;
    let textTruncated = false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
    let node = walker.nextNode();
    while (node && visited < maxVisited && length < maxLength) {
      if (!takeDomNode(context)) break;
      visited += 1;
      if (node.nodeType !== 3) {
        node = walker.nextNode();
        continue;
      }
      const parent = node.parentElement;
      if (isElementTreeVisible(parent, context) && !isUserInputSubtree(parent, context)) {
        const block = boundedClosest(
          parent,
          "p, li, dt, dd, blockquote, pre, h1, h2, h3, h4, h5, h6, div, main, section, article",
          context
        );
        const separator = chunks.length > 0 ? (block && block !== lastBlock ? "\n\n" : " ") : "";
        const remaining = Math.max(0, maxLength - length - separator.length);
        const nodeValue = typeof node.nodeValue === "string" ? node.nodeValue : "";
        if (nodeValue.length > remaining) textTruncated = true;
        const nodeText = nodeValue.slice(0, remaining);
        const chunk = `${separator}${nodeText}`.slice(0, maxLength - length);
        chunks.push(chunk);
        length += chunk.length;
        lastBlock = block;
      }
      node = walker.nextNode();
    }
    const result = Object.freeze({
      text: normalizeText(chunks.join("")),
      complete: !node && !textTruncated && domWorkAvailable(context),
      // The character limit (not the node or time budget) cut the text.
      truncated: textTruncated || Boolean(node && length >= maxLength)
    });
    rememberTextResult(context, root, maxLength, maxVisited, result);
    return result;
  }

  function boundedText(root, maxLength, maxVisited = MAX_TEXT_NODES_VISITED, context = null) {
    return boundedTextResult(root, maxLength, maxVisited, context).text;
  }

  function boundedPageUrl() {
    try {
      const parsed = new URL(String(location.href || ""));
      if (!["http:", "https:"].includes(parsed.protocol)) return "";
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      return parsed.href.length <= 4096 ? parsed.href : parsed.origin;
    } catch {
      return "";
    }
  }

  function scoreElement(element, context) {
    const textResult = boundedTextResult(
      element,
      MAX_SCORE_TEXT_LENGTH,
      MAX_CONTAINER_NODES_VISITED,
      context
    );
    const text = textResult.text;
    if (text.length < 120) return { score: 0, textResult };

    const attrs = elementAttributeSummary(element).toLowerCase();
    const hintScore = POLICY_HINTS.reduce((score, hint) => score + (attrs.includes(hint) ? 3 : 0), 0);
    const textScore = POLICY_HINTS.reduce((score, hint) => score + (text.toLowerCase().includes(hint) ? 1 : 0), 0);

    return { score: Math.min(text.length / 1000, 20) + hintScore + textScore, textResult };
  }

  function getBestReadableText(context = explicitScanContext()) {
    return getBestReadableTextResult(context).text;
  }

  function getBestReadableTextResult(context = explicitScanContext()) {
    const candidates = boundedElements(
      document,
      "main, article, section, [role='main'], body",
      MAX_READABLE_CANDIDATES,
      MAX_DOM_NODES_VISITED,
      context
    )
      .filter((element) => !BLOCKED_TAGS.has(element.tagName) && isVisible(element, context))
      .map((element) => ({ element, ...scoreElement(element, context) }))
      .sort((a, b) => b.score - a.score);

    const bestCandidate = candidates[0];
    const best = bestCandidate?.element || document.body;
    if (bestCandidate?.textResult.complete) return { text: bestCandidate.textResult.text, truncated: false };
    const result = boundedTextResult(
      best || document.documentElement,
      MAX_POLICY_GATE_TEXT_LENGTH,
      MAX_TEXT_NODES_VISITED,
      context
    );
    return { text: result.text, truncated: result.truncated === true };
  }

  function getLabelText(input, context) {
    const labels = Array.from(input.labels || [])
      .slice(0, 8)
      .map((label) => boundedText(label, 240, 200, context));
    if (labels.length > 0) return labels.join(" ").slice(0, 240);

    const ariaLabel = input.getAttribute("aria-label");
    if (ariaLabel) return ariaLabel.slice(0, 240);

    const labelledBy = input.getAttribute("aria-labelledby");
    if (labelledBy) {
      return labelledBy
        .split(/\s+/)
        .slice(0, 8)
        .map((id) => boundedText(document.getElementById(id), 240, 200, context))
        .filter(Boolean)
        .join(" ")
        .slice(0, 240);
    }

    const wrapper = boundedClosest(
      input,
      "label, .field, .form-group, .input, .control, li, p, div",
      context
    );
    if (!wrapper) return "";

    const wrapperText = boundedText(wrapper, 240, 400, context);
    return wrapperText.length > 120 ? wrapperText.slice(0, 120) : wrapperText;
  }

  function getFormFields(context = explicitScanContext()) {
    return boundedElements(
      document,
      "input, textarea, select",
      MAX_FORM_CANDIDATES,
      MAX_DOM_NODES_VISITED,
      context
    )
      .filter(
        (input) =>
          isVisible(input, context) &&
          !["hidden", "submit", "button", "reset", "image"].includes(input.type)
      )
      .map((input) => ({
        tag: input.tagName.toLowerCase(),
        type: String(input.getAttribute("type") || input.tagName.toLowerCase()).slice(0, 40),
        name: String(input.getAttribute("name") || "").slice(0, 160),
        id: String(input.id || "").slice(0, 160),
        autocomplete: String(input.getAttribute("autocomplete") || "").slice(0, 160),
        placeholder: String(input.getAttribute("placeholder") || "").slice(0, 240),
        label: getLabelText(input, context),
        required: Boolean(input.required || input.getAttribute("aria-required") === "true")
      }))
      .slice(0, 120);
  }

  function getStorageSnapshot() {
    return {
      localStorageKeys: getWindowStorageKeys("localStorage"),
      sessionStorageKeys: getWindowStorageKeys("sessionStorage")
    };
  }

  function getWindowStorageKeys(storageName) {
    try {
      return getStorageKeys(window[storageName]);
    } catch {
      return [];
    }
  }

  function getStorageKeys(storage) {
    try {
      const keys = [];
      const length = Math.min(Number(storage.length) || 0, 80);
      for (let index = 0; index < length; index += 1) {
        const key = storage.key(index);
        if (key) keys.push(String(key).slice(0, 160));
      }
      return keys;
    } catch {
      return [];
    }
  }

  function buildConsentItem(element, context) {
    const text = boundedText(element, 3001, MAX_CONTAINER_NODES_VISITED, context);
    const item = {
      text: text.slice(0, 600),
      buttons: getConsentButtons(element, context),
      toggles: getConsentToggles(element, context)
    };
    return item.text || item.buttons.length || item.toggles.length ? item : null;
  }

  function consentItemKey(item) {
    return `${item.text.slice(0, 80)}|${item.buttons.join("|")}`;
  }

  function rememberConsentItem(item) {
    const key = consentItemKey(item);
    rememberedConsentContainers.delete(key);
    rememberedConsentContainers.set(key, item);
    while (rememberedConsentContainers.size > MAX_REMEMBERED_CONSENT_CONTAINERS) {
      for (const oldest of rememberedConsentContainers.keys()) {
        rememberedConsentContainers.delete(oldest);
        break;
      }
    }
  }

  function cmpNameForFrame(frame) {
    const label = `${frame.getAttribute("id") || frame.id || ""} ${frame.getAttribute("name") || ""}`
      .slice(0, 200)
      .toLowerCase();
    if (label.includes("sp_message_iframe")) return "Sourcepoint";
    let host = "";
    try {
      host = new URL(String(frame.getAttribute("src") || "").slice(0, 2048), location.href).hostname
        .toLowerCase()
        .replace(/\.$/, "");
    } catch {
      return "";
    }
    for (const [domain, name] of CMP_FRAME_HOSTS) {
      if (host === domain || host.endsWith(`.${domain}`)) return name;
    }
    return "";
  }

  // Banners drawn inside a CMP's iframe are invisible to the DOM scan above, so
  // the iframe itself is the signal: a visible, non-empty frame from a known CMP.
  function getCmpFrames(context) {
    const frames = boundedElements(document, "iframe", MAX_CMP_FRAME_SCAN, MAX_DOM_NODES_VISITED, context);
    for (const frame of frames) {
      if (seenCmpFrames.length >= MAX_CMP_FRAMES) break;
      const name = cmpNameForFrame(frame);
      if (!name || seenCmpFrames.includes(name) || !isVisible(frame, context)) continue;
      const rect = frame.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) continue;
      seenCmpFrames.push(name);
    }
    return seenCmpFrames.slice(0, MAX_CMP_FRAMES);
  }

  function getConsentSnapshot(context = consentScanContext()) {
    const containers = [];
    const candidates = boundedElements(
      document,
      CONSENT_CANDIDATE_SELECTOR,
      MAX_CONSENT_CANDIDATES,
      MAX_DOM_NODES_VISITED,
      context
    );
    if (detectedConsentContainer?.isConnected && !candidates.includes(detectedConsentContainer)) {
      candidates.unshift(detectedConsentContainer);
      if (candidates.length > MAX_CONSENT_CANDIDATES) candidates.pop();
    } else if (detectedConsentContainer && !detectedConsentContainer.isConnected) {
      detectedConsentContainer = null;
    }
    const liveKeys = new Set();
    for (const element of candidates) {
      if (!isVisible(element, context) || !looksLikeConsentElement(element, context)) continue;
      const item = buildConsentItem(element, context);
      if (item) {
        containers.push(item);
        liveKeys.add(consentItemKey(item));
        rememberConsentItem(item);
      }
      if (!detectedConsentContainer) detectedConsentContainer = element;
      if (containers.length >= 8) break;
    }
    for (const [key, item] of rememberedConsentContainers) {
      if (containers.length >= 8) break;
      if (!liveKeys.has(key)) containers.push({ ...item, hidden: true });
    }

    const cmpFrames = getCmpFrames(context);
    if ((containers.length > 0 || cmpFrames.length > 0) && !consentDetectedAt) {
      consentDetectedAt = new Date().toISOString();
      stopConsentPresenceObservation();
    }

    return {
      detected: Boolean(consentDetectedAt || containers.length > 0 || cmpFrames.length > 0),
      detectedAt: consentDetectedAt,
      choiceAt: consentChoice?.at || consentChoiceAt,
      choiceKind: consentChoice?.kind || null,
      choice: consentChoice,
      containers,
      cmpFrames
    };
  }

  function documentLinkText(anchor) {
    let text = "";
    try {
      const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_ALL);
      let node = walker.nextNode();
      for (
        let visited = 0;
        node && visited < MAX_DOCUMENT_LINK_TEXT_NODES && text.length < MAX_DOCUMENT_LINK_TEXT_LENGTH;
        visited += 1
      ) {
        if (node.nodeType === 3 && !BLOCKED_TAGS.has(node.parentElement?.tagName)) {
          text += ` ${String(node.nodeValue || "").slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH)}`;
        } else if (node.nodeType === 1 && node.tagName === "IMG") {
          // Image links name the document in their alt text.
          text += ` ${String(node.getAttribute("alt") || "").slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH)}`;
        }
        node = walker.nextNode();
      }
      if (!text.trim()) {
        text = String(anchor.getAttribute("aria-label") || anchor.getAttribute("title") || "").slice(
          0,
          MAX_DOCUMENT_LINK_TEXT_LENGTH
        );
      }
    } catch {
      return "";
    }
    return text.replace(/\s+/g, " ").trim().slice(0, MAX_DOCUMENT_LINK_TEXT_LENGTH);
  }

  // <footer>, [role=contentinfo], or a div footer named like #footer,
  // .footer-wrap, #ft or .foot_area.
  function isDocumentFooter(element) {
    if (element.tagName === "FOOTER" || element.getAttribute("role") === "contentinfo") return true;
    const names = `${element.getAttribute("id") || ""} ${element.getAttribute("class") || ""}`
      .slice(0, MAX_DOCUMENT_LINK_FOOTER_NAME_LENGTH)
      .toLowerCase()
      .split(/\s+/);
    return names.some(
      (name) =>
        name.includes("footer") ||
        name === "foot" ||
        name === "ft" ||
        name.startsWith("foot-") ||
        name.startsWith("foot_") ||
        name.startsWith("ft-") ||
        name.startsWith("ft_")
    );
  }

  // Ancestor answers are remembered per walk, so the check costs about one
  // step per element however many links share a footer.
  function insideDocumentFooter(element, footerCache) {
    const path = [];
    let current = element?.parentElement;
    let inside = null;
    for (let depth = 0; current && depth < MAX_DOCUMENT_LINK_FOOTER_ANCESTORS; depth += 1) {
      if (footerCache.has(current)) {
        inside = footerCache.get(current);
        break;
      }
      path.push(current);
      if (isDocumentFooter(current)) {
        inside = true;
        break;
      }
      current = current.parentElement;
    }
    if (inside === null && !current) inside = false;
    if (inside !== null) for (const ancestor of path) footerCache.set(ancestor, inside);
    return inside === true;
  }

  // The links at the end of the page, where sites put their privacy policy
  // and terms: up to MAX_DOCUMENT_LINK_ANCHORS kept links, every footer link
  // plus the last MAX_DOCUMENT_LINK_TAIL_ANCHORS outside a footer.
  function getDocumentLinkCandidates() {
    const candidates = [];
    try {
      const root = document.body || document.documentElement;
      if (!root) return candidates;
      // Walk backwards from the end of the page, where footers sit, with a
      // fixed node budget instead of matching the whole document. Only kept
      // links count toward MAX_DOCUMENT_LINK_ANCHORS, so a long menu after the
      // footer cannot use up the budget before the footer is reached.
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      const footerCache = new Map();
      let visited = 0;
      while (visited < MAX_DOCUMENT_LINK_NODES && walker.lastChild()) visited += 1;
      let tailAnchors = 0;
      for (
        let node = walker.currentNode;
        node && node !== root && visited < MAX_DOCUMENT_LINK_NODES && candidates.length < MAX_DOCUMENT_LINK_ANCHORS;
        node = walker.previousNode()
      ) {
        visited += 1;
        if (node.nodeType !== 1 || node.tagName !== "A") continue;
        const href = typeof node.href === "string" ? node.href : "";
        if (!href || href.length > MAX_DOCUMENT_LINK_HREF_LENGTH) continue;
        const inFooter = insideDocumentFooter(node, footerCache);
        if (!inFooter) {
          if (tailAnchors >= MAX_DOCUMENT_LINK_TAIL_ANCHORS) continue;
          tailAnchors += 1;
        }
        candidates.push({ href, text: documentLinkText(node), inFooter });
      }
    } catch {
      // Keep the candidates collected so far.
    }
    return candidates.reverse();
  }

  // Ruling R18: the page's own declared language, not the browser's.
  function pageLanguage() {
    try {
      const lang = document.documentElement?.lang;
      return typeof lang === "string" ? lang.trim().slice(0, MAX_PAGE_LANGUAGE_LENGTH) : "";
    } catch {
      return "";
    }
  }

  function getJurisdictionSignals() {
    return {
      language: String(navigator.language || "").slice(0, 40),
      languages: Array.from(navigator.languages || []).slice(0, 20).map((language) => String(language).slice(0, 40)),
      timeZone: String(Intl.DateTimeFormat().resolvedOptions().timeZone || "").slice(0, 100),
      host: String(location.hostname || "").slice(0, 255),
      url: boundedPageUrl()
    };
  }

  function looksLikeConsentElement(element, context) {
    if (!domWorkAvailable(context)) return false;
    const attrs = elementAttributeSummary(element).toLowerCase();
    const text = boundedText(element, 3001, MAX_CONTAINER_NODES_VISITED, context).toLowerCase();
    const haystack = `${attrs} ${text}`;
    const hasConsentLanguage = CONSENT_HINTS.some((hint) => haystack.includes(hint));
    const hasManagerMarker = /(?:^|[^a-z])(?:cmp|cookiebot|didomi|onetrust|quantcast|trustarc)(?:$|[^a-z])/.test(attrs);
    const hasDialogSemantics = element.getAttribute("role") === "dialog" || element.tagName === "DIALOG";
    const hasChoiceControl = boundedElements(
      element,
      "button, [role='button'], a",
      24,
      600,
      context
    ).some((control) => Boolean(consentChoiceKind(control, context)));
    if (!domWorkAvailable(context)) return false;
    return (
      text.length < 3000 &&
      (hasConsentLanguage || hasManagerMarker) &&
      (hasChoiceControl || hasDialogSemantics || hasManagerMarker)
    );
  }

  function findConsentContainer(target, context) {
    if (!(target instanceof Element)) return null;

    let candidate = target;
    for (let depth = 0; candidate && depth < 8; depth += 1, candidate = candidate.parentElement) {
      if (!takeDomNode(context)) return null;
      if (looksLikeConsentElement(candidate, context)) return candidate;
    }
    return null;
  }

  function recordConsentChoice(event) {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const context = consentScanContext();
    const control = boundedClosest(event.target, "button, [role='button'], a", context, 16);
    const kind = control && consentChoiceKind(control, context);
    if (!control || !kind) return;
    const container = findConsentContainer(control, context);
    if (!container) return;
    const at = new Date().toISOString();
    if (!consentDetectedAt) consentDetectedAt = at;
    detectedConsentContainer = container;
    const clicked = buildConsentItem(container, context);
    if (clicked) rememberConsentItem(clicked);
    stopConsentPresenceObservation();
    consentChoiceAt = at;
    consentChoice = {
      kind,
      at,
      toggles: kind === "save_preferences" ? getConsentToggles(container, context) : [],
      via: "user"
    };
  }

  function consentChoiceKind(control, context) {
    const controlText = normalizeText(
      `${boundedText(control, 240, 200, context)} ${elementAttributeSummary(control, 400)}`
    ).toLowerCase();
    if (!controlText) return "";
    if (
      /\b(?:necessary only|essential only|only necessary|only essential|accept necessary|accept essential)\b|필수\s*(?:쿠키)?\s*만/.test(
        controlText
      )
    ) {
      return "necessary_only";
    }
    if (
      /\b(?:reject|reject all|decline|decline all|deny|deny all|refuse|do not accept|opt[ -]?out)\b|(?:모두|전체)?\s*(?:거부|거절)/.test(
        controlText
      )
    ) {
      return "reject_all";
    }
    if (
      /\b(?:accept all|allow all|agree all|accept|agree|allow)\b|(?:모두|전체|전부)\s*(?:허용|동의|수락)|수락|허용|^동의$/.test(
        controlText
      )
    ) {
      return "accept_all";
    }
    if (
      /\b(?:save|apply)\s+(?:my\s+)?(?:preferences|settings|choices?|selections?)\b|\bconfirm\s+(?:my\s+)?(?:preferences|settings|choices?|selections?)\b|(?:설정|선택)\s*(?:저장|적용)|저장\s*(?:및\s*)?(?:닫기|종료)?$/.test(
        controlText
      )
    ) {
      return "save_preferences";
    }
    return "";
  }

  function consentCandidates(root, maxMatches, maxVisited, context) {
    const candidates = boundedElements(
      root,
      CONSENT_CANDIDATE_SELECTOR,
      maxMatches,
      maxVisited,
      context
    );
    if (root instanceof Element && !candidates.includes(root)) candidates.unshift(root);
    return candidates.slice(0, maxMatches);
  }

  function markConsentPresence(roots = [document]) {
    if (consentDetectedAt || !automaticObservationActive) return Boolean(consentDetectedAt);
    const context = consentScanContext();
    let detectedContainer = null;
    for (const root of roots) {
      detectedContainer = consentCandidates(
        root,
        root === document ? MAX_CONSENT_CANDIDATES : MAX_MUTATION_CONSENT_CANDIDATES,
        root === document ? MAX_DOM_NODES_VISITED : MAX_MUTATION_NODES_VISITED,
        context
      ).find(
        (element) =>
          isVisible(element, context) && looksLikeConsentElement(element, context)
      );
      if (detectedContainer) break;
      if (!domWorkAvailable(context)) break;
    }
    if (detectedContainer) {
      detectedConsentContainer = detectedContainer;
      const seen = buildConsentItem(detectedContainer, context);
      if (seen) rememberConsentItem(seen);
      consentDetectedAt = new Date().toISOString();
      stopConsentPresenceObservation();
    }
    return Boolean(detectedContainer);
  }

  function queueConsentPresenceCheck(delay = 200, roots = []) {
    if (!automaticObservationActive || consentDetectedAt) return;
    for (const root of roots) {
      if (pendingConsentRoots.size >= MAX_MUTATION_ROOTS) break;
      if (root instanceof Element) pendingConsentRoots.add(root);
    }
    window.clearTimeout(consentPresenceTimer);
    consentPresenceTimer = window.setTimeout(() => {
      const pendingRoots = Array.from(pendingConsentRoots);
      pendingConsentRoots.clear();
      markConsentPresence(pendingRoots.length > 0 ? pendingRoots : [document]);
    }, delay);
  }

  function mutationsOnlyAddOrRemoveCompanionHosts(records) {
    const ownedHosts = globalThis.__unveilyCompanionOverlayOwnedHosts;
    if (!ownedHosts || !records || records.length === 0) return false;
    for (const record of records) {
      if (record?.type !== "childList") return false;
      const changedNodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
      if (changedNodes.length === 0 || changedNodes.some((node) => !ownedHosts.has(node))) {
        return false;
      }
    }
    return true;
  }

  function startConsentPresenceObservation() {
    if (!automaticObservationActive || document.visibilityState === "hidden") return;
    if (markConsentPresence() || consentPresenceObserver || !document.documentElement) return;
    consentPresenceObserver = new MutationObserver((records) => {
      if (mutationsOnlyAddOrRemoveCompanionHosts(records)) return;
      const roots = collectMutationRoots(records, (node) => node instanceof Element, {
        maxRecords: MAX_MUTATION_RECORDS,
        maxAddedNodes: MAX_MUTATION_ADDED_NODES,
        maxRoots: MAX_MUTATION_ROOTS
      });
      if (roots.length > 0) queueConsentPresenceCheck(200, roots);
    });
    observeConsentMutations(true);
    window.clearTimeout(consentAttributeWatchTimer);
    consentAttributeWatchTimer = window.setTimeout(() => {
      consentAttributeWatchTimer = null;
      if (!automaticObservationActive || consentDetectedAt || !consentPresenceObserver) return;
      observeConsentMutations(false);
    }, CONSENT_ATTRIBUTE_WATCH_MS);
  }

  function stopConsentPresenceObservation() {
    consentPresenceObserver?.disconnect();
    consentPresenceObserver = null;
    window.clearTimeout(consentAttributeWatchTimer);
    consentAttributeWatchTimer = null;
  }

  function observeConsentMutations(includeAttributes) {
    if (!consentPresenceObserver || !document.documentElement) return;
    consentPresenceObserver.disconnect();
    consentPresenceObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      ...(includeAttributes
        ? {
            attributes: true,
            attributeFilter: ["class", "style", "hidden", "aria-hidden"]
          }
        : {})
    });
  }

  function getConsentButtons(container, context) {
    return boundedElements(
      container,
      "button, [role='button'], a",
      100,
      MAX_CONTAINER_NODES_VISITED,
      context
    )
      .filter((button) => isVisible(button, context))
      .map((button) =>
        normalizeText(
          `${boundedText(button, 240, 200, context)} ${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""}`.slice(0, 240)
        )
      )
      .filter(Boolean)
      .slice(0, 16);
  }

  function getConsentToggles(container, context) {
    return boundedElements(
      container,
      "input[type='checkbox'], input[type='radio'], [role='switch']",
      100,
      MAX_CONTAINER_NODES_VISITED,
      context
    )
      .filter((input) => isVisible(input, context))
      .map((input) => ({
        label: getLabelText(input, context),
        checked: Boolean(input.checked || input.getAttribute("aria-checked") === "true"),
        name: String(input.getAttribute("name") || "").slice(0, 160),
        id: String(input.id || "").slice(0, 160)
      }))
      .slice(0, 20);
  }

  // Audit runners drive consent banners with real pointer input, so they need
  // to know where each choice control is. Classification stays here so the
  // runner and the extension agree on what counts as accept or reject.
  function visibleConsentControls(context) {
    const candidates = boundedElements(
      document,
      CONSENT_CANDIDATE_SELECTOR,
      MAX_CONSENT_CANDIDATES,
      MAX_DOM_NODES_VISITED,
      context
    );
    if (detectedConsentContainer?.isConnected && !candidates.includes(detectedConsentContainer)) {
      candidates.unshift(detectedConsentContainer);
    }
    const seen = new Set();
    const controls = [];
    let containerCount = 0;
    for (const container of candidates) {
      if (containerCount >= 8 || controls.length >= 16) break;
      if (!isVisible(container, context) || !looksLikeConsentElement(container, context)) continue;
      containerCount += 1;
      for (const control of boundedElements(
        container,
        "button, [role='button'], a",
        100,
        MAX_CONTAINER_NODES_VISITED,
        context
      )) {
        if (controls.length >= 16) break;
        if (seen.has(control) || !isVisible(control, context)) continue;
        seen.add(control);
        const kind = consentChoiceKind(control, context);
        if (kind) controls.push({ element: control, kind });
      }
    }
    return controls;
  }

  function locateConsentControls(focusKind) {
    const context = consentScanContext();
    let controls = visibleConsentControls(context);
    // Many banners only offer "necessary only". For a runner asking for the
    // refusal, that button is the refusal unless a true reject-all exists.
    if (focusKind === "reject_all" && !controls.some((control) => control.kind === "reject_all")) {
      controls = controls.map((control) =>
        control.kind === "necessary_only" ? { ...control, kind: "reject_all" } : control
      );
    }
    const focused = controls.find((control) => control.kind === focusKind);
    try {
      focused?.element.scrollIntoView({ block: "center", inline: "center" });
    } catch {
      // Measuring without scrolling still gives the runner a usable answer.
    }
    return controls.map(({ element, kind }) => {
      const rect = consentControlRect(element);
      return {
        kind,
        text: normalizeText(boundedText(element, 240, 200, context)).slice(0, 240),
        rect,
        hit: consentControlHit(element, rect)
      };
    });
  }

  // An anchor that leads to another URL; empty, "#..." and javascript: stay.
  function anchorNavigates(element) {
    if (element.tagName !== "A") return false;
    const href = String(element.getAttribute("href") || "").trim().slice(0, 16).toLowerCase();
    return !(href === "" || href.startsWith("#") || href.startsWith("javascript:"));
  }

  function consentOptionLabel(element, context) {
    let label = normalizeText(boundedText(element, 240, 200, context));
    if (!label) {
      label = normalizeText(
        String(element.getAttribute("aria-label") || element.getAttribute("title") || element.getAttribute("value") || "")
      );
    }
    return label.slice(0, MAX_CONSENT_OPTION_LABEL_LENGTH);
  }

  function isPressable(element, context) {
    if (!(element instanceof Element) || !element.isConnected || !isVisible(element, context)) return false;
    const rect = consentControlRect(element);
    return rect.width > 0 && rect.height > 0;
  }

  // The last controls on the page, last first, where footers sit. A fixed
  // node budget keeps the backward walk bounded on a huge page.
  function tailControls(maxMatches, maxVisited, context) {
    const controls = [];
    const root = document.body || document.documentElement;
    if (!(root instanceof Element)) return controls;
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let visited = 0;
      while (visited < maxVisited && walker.lastChild()) visited += 1;
      for (
        let node = walker.currentNode;
        node && node !== root && visited < maxVisited && controls.length < maxMatches;
        node = walker.previousNode()
      ) {
        visited += 1;
        if (!takeDomNode(context)) break;
        if (node.nodeType === 1 && node.matches("button, [role='button'], a")) controls.push(node);
      }
    } catch {
      // Keep the controls collected so far.
    }
    return controls;
  }

  function findCookieSettingsLink(context) {
    const seen = new Set();
    const lists = [
      tailControls(MAX_SETTINGS_LINK_SCAN, MAX_DOCUMENT_LINK_NODES, context),
      boundedElements(document, "button, [role='button'], a", MAX_SETTINGS_LINK_SCAN, MAX_DOM_NODES_VISITED, context)
    ];
    for (const control of lists.flat()) {
      if (seen.has(control)) continue;
      seen.add(control);
      const label = consentOptionLabel(control, context);
      const compact = compactConsentLabel(label);
      if (!compact || !COOKIE_SETTINGS_LABELS.some((known) => compact.startsWith(known))) continue;
      if (isPressable(control, context)) return { element: control, label };
    }
    return null;
  }

  // The choices on the page right now: known platform button ids first, then
  // classified buttons inside a visible consent container. One option per kind.
  // The kind of a choice by its visible label alone. Automatic refusal and the
  // popup's options use it, never consentChoiceKind, which also reads ids,
  // classes and titles and tests refusal first: a button reading "Accept all"
  // with a title about rejecting later must not count as a refusal. A label
  // with accept wording beyond the necessary-only phrase gets no kind.
  function strictConsentLabelKind(label) {
    const text = String(label || "").slice(0, MAX_CONSENT_OPTION_LABEL_LENGTH * 2).toLowerCase();
    const necessary =
      /\b(?:necessary only|essential only|only necessary|only essential|accept necessary|accept essential)\b|필수\s*(?:쿠키)?\s*만/;
    const reject = /\b(?:reject all|reject|decline all|decline|deny all|deny|refuse|do not accept|opt[ -]?out)\b|(?:모두|전체)?\s*(?:거부|거절)/;
    const accept = /\b(?:accept all|allow all|agree all|accept|agree|allow)\b|(?:모두|전체|전부)\s*(?:허용|동의|수락)|수락|허용|동의/;
    const leftover = (rest, allowed) =>
      rest
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .every((word) => allowed.has(word));
    if (necessary.test(text)) {
      if (reject.test(text.replace(necessary, " "))) return "";
      return leftover(
        text.replace(necessary, " "),
        new Set(["cookies", "cookie", "쿠키", "허용", "동의", "수락", "only", "please", "만", "하기"])
      )
        ? "necessary_only"
        : "";
    }
    if (reject.test(text)) return accept.test(text.replace(reject, " ")) ? "" : "reject_all";
    if (accept.test(text)) return /않|\bnot\b|\bdon'?t\b|\bno\b|\bnever\b/.test(text) ? "" : "accept_all";
    return "";
  }

  function collectConsentOptions(context) {
    const found = new Map();
    const knownPlatformIds = [];
    const taken = new Set();
    const add = (element, kind, known) => {
      if (found.has(kind) || taken.has(element) || !CONSENT_OPTION_KINDS.includes(kind)) return;
      if (anchorNavigates(element) || !isPressable(element, context)) return;
      const label = consentOptionLabel(element, context);
      if (!label || CONSENT_SETTINGS_WORD_PATTERN.test(label)) return;
      taken.add(element);
      found.set(kind, { element, kind, label, known });
    };
    for (const { id, kind } of KNOWN_CONSENT_BUTTONS) {
      const element = document.getElementById(id);
      if (!(element instanceof Element)) continue;
      knownPlatformIds.push(id);
      add(element, kind, true);
    }
    for (const { element } of visibleConsentControls(context)) {
      const kind = strictConsentLabelKind(consentOptionLabel(element, context));
      if (kind) add(element, kind, false);
    }
    return { found, knownPlatformIds };
  }

  function getConsentOptions() {
    const context = consentScanContext();
    const { found, knownPlatformIds } = collectConsentOptions(context);

    consentOptionElements = new Map();
    const options = [];
    for (const kind of CONSENT_OPTION_KINDS) {
      const option = found.get(kind);
      if (!option) continue;
      const id = `opt-${options.length + 1}`;
      consentOptionElements.set(id, { ref: new WeakRef(option.element), kind, known: option.known, link: false });
      options.push({ id, kind, label: option.label });
    }
    let settingsLink = null;
    const link = findCookieSettingsLink(context);
    if (link) {
      consentOptionElements.set("link-1", { ref: new WeakRef(link.element), kind: "", known: false, link: true });
      settingsLink = { id: "link-1", label: link.label };
    }
    const current = { reject_all: "rejected", necessary_only: "necessary_only", accept_all: "accepted" }[
      consentChoice?.kind
    ];
    return {
      ok: true,
      source: options.length > 0 ? "banner" : settingsLink ? "settings_link" : "none",
      options,
      settingsLink,
      current: current || "none",
      via: consentChoice?.via || null,
      knownPlatformIds
    };
  }

  // The popup's own press or a platform call counts as the choice made on this
  // page, in the same slot a real click fills.
  function recordUnveilyConsentChoice(kind, via = "unveily") {
    const at = new Date().toISOString();
    if (!consentDetectedAt) consentDetectedAt = at;
    consentChoiceAt = at;
    consentChoice = { kind, at, toggles: [], via };
  }

  // --- Automatic refusal -------------------------------------------------------
  // Opt-in. Never accepts, never follows a link away, never presses text that
  // only describes a refusal, and leaves a cookie wall (pay or accept) alone.

  function hasCookieWallWords(text) {
    const lower = String(text || "").slice(0, MAX_COOKIE_WALL_TEXT_LENGTH).toLowerCase();
    if (COOKIE_WALL_KOREAN_WORDS.some((word) => lower.includes(word))) return true;
    for (const word of lower.split(/[^\p{L}\p{N}]+/u)) {
      if (COOKIE_WALL_LATIN_WORDS.has(word) || word.startsWith("subscri")) return true;
    }
    return (
      AD_FREE_PHRASES.some((phrase) => lower.includes(phrase)) &&
      (/[$€£₩¥]\s{0,2}\d/.test(lower) || /\d\s{0,2}(?:원|€|\$|£|₩|usd|eur|krw|per month|\/\s{0,2}(?:mo|month|월))/.test(lower))
    );
  }

  // A real button label is short; a sentence that merely describes a choice
  // is not something to press.
  function autoRejectLabelOk(label) {
    const text = String(label || "").trim();
    if (!text || text.length > MAX_AUTO_REJECT_LABEL_LENGTH || /[.。]$/.test(text)) return false;
    return text.split(/\s+/).length <= MAX_AUTO_REJECT_LABEL_WORDS;
  }

  function autoRejectElementOk(element) {
    const tag = element.tagName;
    const role = String(element.getAttribute("role") || "").toLowerCase();
    if (tag !== "BUTTON" && tag !== "A" && role !== "button") return false;
    if (tag === "A" && anchorNavigates(element)) return false;
    return element.disabled !== true && element.getAttribute("aria-disabled") !== "true";
  }

  // The cookie-wall words sit in the banner's body, not in its button row, so
  // the check needs the outermost banner around the button. Start above the
  // button (a platform id can make the button itself look like a banner).
  function outermostConsentContainer(start, context) {
    let outermost = null;
    let candidate = start;
    for (let depth = 0; candidate && depth < 8; depth += 1, candidate = shadowIncludingParentElement(candidate)) {
      if (!takeDomNode(context)) break;
      if (looksLikeConsentElement(candidate, context)) outermost = candidate;
    }
    return outermost;
  }

  // The refusal to press now, or null. The banner must also offer an accept
  // button, so a lone "refuse" that is not a real choice is never pressed.
  function planAutoReject() {
    if (consentChoice) return null;
    const context = consentScanContext();
    const { found } = collectConsentOptions(context);
    const accept = found.get("accept_all");
    if (!accept) return null;
    for (const kind of ["reject_all", "necessary_only"]) {
      const option = found.get(kind);
      if (!option || !autoRejectElementOk(option.element) || !autoRejectLabelOk(option.label)) continue;
      if (!option.known && strictConsentLabelKind(option.label) !== kind) continue;
      const container = outermostConsentContainer(shadowIncludingParentElement(option.element), context);
      if (!container || !container.contains(accept.element)) continue;
      const text = boundedText(container, MAX_COOKIE_WALL_TEXT_LENGTH + 1, MAX_CONTAINER_NODES_VISITED, context);
      if (hasCookieWallWords(text)) return null;
      return { element: option.element, kind };
    }
    return null;
  }

  function stopAutoReject() {
    autoRejectEnabled = false;
    window.clearTimeout(autoRejectTimer);
    window.clearTimeout(autoRejectCheckTimer);
    autoRejectTimer = null;
    autoRejectCheckTimer = null;
    window.clearTimeout(autoRejectWindowTimer);
    autoRejectWindowTimer = null;
    autoRejectObserver?.disconnect();
    autoRejectObserver = null;
    document.removeEventListener("click", noteUserConsentClick, true);
    document.removeEventListener("visibilitychange", handleAutoRejectVisibility);
  }

  // The watch window opens when the page is first seen and ends the watch for
  // this page load, whatever settings updates or cache restores follow.
  function endAutoRejectWindow() {
    autoRejectWindowOver = true;
    stopAutoReject();
  }

  function startAutoRejectWindow() {
    if (autoRejectWindowTimer || autoRejectWindowOver || document.visibilityState === "hidden") return;
    if (!autoRejectWindowEndsAt) autoRejectWindowEndsAt = Date.now() + AUTO_REJECT_WATCH_MS;
    const remaining = autoRejectWindowEndsAt - Date.now();
    if (remaining <= 0) {
      endAutoRejectWindow();
      return;
    }
    autoRejectWindowTimer = window.setTimeout(endAutoRejectWindow, remaining);
  }

  function handleAutoRejectVisibility() {
    if (!autoRejectEnabled || document.visibilityState === "hidden") return;
    startAutoRejectWindow();
    checkAutoReject();
  }

  // The user's own click on any consent choice ends automatic refusal, even
  // while watching is off and nothing else records clicks.
  function noteUserConsentClick(event) {
    if (event?.isTrusted !== true || !(event.target instanceof Element)) return;
    const context = consentScanContext();
    const control = boundedClosest(event.target, "button, [role='button'], a", context, 16);
    if (!control || !consentChoiceKind(control, context)) return;
    autoRejectDone = true;
    stopAutoReject();
  }

  function queueAutoRejectCheck() {
    if (!autoRejectEnabled || autoRejectCheckTimer) return;
    autoRejectCheckTimer = window.setTimeout(checkAutoReject, AUTO_REJECT_CHECK_DELAY_MS);
  }

  function checkAutoReject() {
    autoRejectCheckTimer = null;
    if (!autoRejectEnabled || autoRejectDone || autoRejectTimer) return;
    if (document.visibilityState === "hidden" || !planAutoReject()) return;
    autoRejectTimer = window.setTimeout(pressAutoReject, AUTO_REJECT_DELAY_MS);
  }

  function pressAutoReject() {
    autoRejectTimer = null;
    if (!autoRejectEnabled || autoRejectDone || document.visibilityState === "hidden") return;
    const plan = planAutoReject();
    if (!plan) return;
    autoRejectDone = true;
    recordUnveilyConsentChoice(plan.kind, "auto");
    stopConsentPresenceObservation();
    stopAutoReject();
    plan.element.click();
  }

  // The background decides the setting; a site the user left out gets none.
  // Watching being off everywhere does not stop it, only the exclusion does.
  function applyAutoRejectSetting(settings) {
    const excluded = settings?.enabled === true && settings?.allowed === false;
    if (settings?.consentAutoReject !== true || excluded || autoRejectDone || autoRejectWindowOver || document.prerendering === true) {
      stopAutoReject();
      return;
    }
    if (!autoRejectEnabled) {
      autoRejectEnabled = true;
      document.addEventListener("click", noteUserConsentClick, true);
      document.addEventListener("visibilitychange", handleAutoRejectVisibility);
      startAutoRejectWindow();
      if (typeof MutationObserver === "function" && document.documentElement) {
        autoRejectObserver = new MutationObserver(queueAutoRejectCheck);
        autoRejectObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style", "hidden", "aria-hidden"]
        });
      }
    }
    checkAutoReject();
  }

  function liveConsentElement(entry) {
    const element = entry?.ref.deref();
    return element && isPressable(element, consentScanContext()) ? element : null;
  }

  // `expectedKind` is the kind the popup showed for this id. Ids are positions
  // in the latest read, so after the banner changes the same id can name
  // another button: a different kind is never pressed.
  function applyConsentChoice(optionId, expectedKind) {
    const entry = typeof optionId === "string" ? consentOptionElements.get(optionId) : undefined;
    if (!entry || entry.link) return { ok: false, code: "NOT_FOUND" };
    if (entry.kind !== expectedKind) return { ok: false, code: "STALE" };
    const element = liveConsentElement(entry);
    // A button whose wording changed since it was listed is not the one the
    // popup showed.
    if (!element || (!entry.known && strictConsentLabelKind(consentOptionLabel(element, consentScanContext())) !== entry.kind)) {
      return { ok: false, code: "STALE" };
    }
    recordUnveilyConsentChoice(entry.kind);
    element.click();
    return { ok: true, kind: entry.kind };
  }

  function openCookieSettings(linkId) {
    const entry = typeof linkId === "string" ? consentOptionElements.get(linkId) : undefined;
    if (!entry || !entry.link) return { ok: false, code: "NOT_FOUND" };
    const element = liveConsentElement(entry);
    if (!element) return { ok: false, code: "STALE" };
    if (anchorNavigates(element)) return { ok: false, code: "NAVIGATES" };
    element.click();
    return { ok: true };
  }

  function consentControlRect(element) {
    const finite = (value) => (Number.isFinite(value) ? value : 0);
    try {
      const rect = element.getBoundingClientRect();
      return {
        x: finite(rect.x ?? rect.left),
        y: finite(rect.y ?? rect.top),
        width: finite(rect.width),
        height: finite(rect.height)
      };
    } catch {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
  }

  function consentControlHit(element, rect) {
    if (rect.width <= 0 || rect.height <= 0) return false;
    try {
      const root = element.getRootNode?.();
      const scope = typeof root?.elementFromPoint === "function" ? root : document;
      const target = scope.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return Boolean(target && (target === element || element.contains(target)));
    } catch {
      return false;
    }
  }

  function riskScanFingerprint(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
    }
    return `${riskNavigationGeneration}|${text.length}|${hash.toString(16).padStart(8, "0")}`;
  }

  function countHints(haystack, hints) {
    return hints.reduce((count, hint) => count + (haystack.includes(hint) ? 1 : 0), 0);
  }

  function policyHeadingHintCount(context) {
    if (Number.isInteger(context?.headingHintCount)) return context.headingHintCount;
    const count = boundedElements(
      document,
      "h1, h2, h3",
      80,
      MAX_DOM_NODES_VISITED,
      context
    ).reduce((total, heading) => {
      const headingText = boundedText(heading, 500, 300, context).toLowerCase();
      return total + (countHints(headingText, STRONG_POLICY_HINTS) > 0 ? 1 : 0);
    }, 0);
    if (context) context.headingHintCount = count;
    return count;
  }

  function assessPolicyLikelihood(text, context) {
    const normalizedText = text.toLowerCase();
    let decodedPath = String(location.pathname || "").slice(0, 4096).toLowerCase();
    try {
      decodedPath = decodeURIComponent(decodedPath);
    } catch {
      // A malformed path is still safe to score in its encoded form.
    }

    const title = String(document.title || "").slice(0, 512).toLowerCase();
    const pathHintCount = countHints(decodedPath, STRONG_POLICY_HINTS.concat(["privacy", "terms", "policy", "약관", "개인정보"]));
    const titleHintCount = countHints(title, STRONG_POLICY_HINTS);
    const leadingPolicyHintCount = countHints(normalizedText.slice(0, 800), STRONG_POLICY_HINTS);
    const strongTextHintCount = countHints(normalizedText, STRONG_POLICY_HINTS);
    const supportingHintCount = countHints(normalizedText, SUPPORTING_POLICY_HINTS);
    const headingHintCount = policyHeadingHintCount(context);

    const score =
      Math.min(pathHintCount, 1) * 4 +
      Math.min(titleHintCount, 1) * 3 +
      Math.min(leadingPolicyHintCount, 1) * 4 +
      Math.min(strongTextHintCount, 3) * 1.5 +
      Math.min(supportingHintCount, 4) * 0.75 +
      Math.min(headingHintCount, 2) * 1.5 +
      (text.length >= 1200 ? 0.5 : 0);
    const confidence = Math.round(Math.min(0.99, score / 10) * 100) / 100;

    return {
      policyLike:
        text.length >= 600 &&
        score >= 4 &&
        (titleHintCount > 0 ||
          leadingPolicyHintCount > 0 ||
          supportingHintCount >= 2 ||
          headingHintCount > 0),
      confidence
    };
  }

  function sendRuntimeMessage(message, callback) {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          callback?.(null);
          return;
        }
        callback?.(response);
      });
    } catch {
      // The extension context can be invalidated while a page is still open.
      callback?.(null);
    }
  }

  function scanPageRisk() {
    riskScanTimer = null;
    if (!automaticObservationActive || document.visibilityState === "hidden") return;
    lastRiskScanAt = Date.now();
    const context = automaticScanContext();
    const preflightText = boundedText(
      document.body || document.documentElement,
      12000,
      5000,
      context
    );
    let text = preflightText;
    let policyAssessment = assessPolicyLikelihood(preflightText, context);
    if (policyAssessment.policyLike) {
      text = getBestReadableText(context).slice(0, MAX_POLICY_GATE_TEXT_LENGTH);
      policyAssessment = assessPolicyLikelihood(text, context);
    }
    if (context.budget.exhausted) {
      text = "";
      policyAssessment = { policyLike: false, confidence: 0 };
    }
    const fingerprint = riskScanFingerprint(text);
    if (fingerprint === lastRiskScanFingerprint) return;

    lastRiskScanFingerprint = fingerprint;
    sendRuntimeMessage(
      {
        type: "PAGE_RISK_SCAN",
        policyLike: policyAssessment.policyLike,
        policyConfidence: policyAssessment.confidence,
        textLength: text.length,
        ...(policyAssessment.policyLike ? { text: text.slice(0, MAX_POLICY_AUTO_SCAN_TEXT_LENGTH) } : {})
      }
    );
  }

  function queueRiskScan(delay = RISK_SCAN_DELAY_MS) {
    if (!automaticObservationActive || riskScanTimer || document.visibilityState === "hidden") return;
    const minimumWait = Math.max(0, lastRiskScanAt + RISK_RESCAN_MIN_INTERVAL_MS - Date.now());
    riskScanTimer = window.setTimeout(scanPageRisk, Math.max(delay, minimumWait));
  }

  function mutationsOnlyAffectUserInput(records) {
    if (!records || records.length === 0 || records.length > MAX_MUTATION_RECORDS) return false;
    const context = mutationFilterContext();
    for (const record of records) {
      const target = record?.target instanceof Element ? record.target : record?.target?.parentElement;
      if (!(target instanceof Element)) return false;
      // Populate the bounded computed-style cache so CSS user-modify editors are covered
      // without adding unbudgeted style reads to the mutation hot path.
      isElementTreeVisible(target, context);
      if (!domWorkAvailable(context) || !isUserInputSubtree(target, context)) return false;
    }
    return true;
  }

  function startRiskMutationObservation() {
    if (
      !automaticObservationActive ||
      document.visibilityState === "hidden" ||
      riskMutationObserver ||
      !document.documentElement
    ) {
      return;
    }
    riskMutationObserver = new MutationObserver((records) => {
      if (mutationsOnlyAddOrRemoveCompanionHosts(records)) return;
      if (!mutationsOnlyAffectUserInput(records)) queueRiskScan();
    });
    riskMutationObserver.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  function stopRiskMutationObservation() {
    riskMutationObserver?.disconnect();
    riskMutationObserver = null;
  }

  function suspendAutomaticDomWork() {
    window.clearTimeout(riskScanTimer);
    window.clearTimeout(consentPresenceTimer);
    window.clearTimeout(consentAttributeWatchTimer);
    riskScanTimer = null;
    consentPresenceTimer = null;
    consentAttributeWatchTimer = null;
    stopConsentPresenceObservation();
    stopRiskMutationObservation();
    pendingConsentRoots.clear();
  }

  function resumeAutomaticDomWork(delay = 300) {
    if (!automaticObservationActive || document.visibilityState === "hidden") return;
    startConsentPresenceObservation();
    startRiskMutationObservation();
    queueRiskScan(delay);
  }

  function handleVisibilityChange() {
    if (!automaticObservationActive) return;
    if (document.visibilityState === "hidden") {
      suspendAutomaticDomWork();
      return;
    }
    resumeAutomaticDomWork();
  }

  function automaticObservationAllowed(settings) {
    return settings?.enabled === true && settings?.allowed === true;
  }

  function handlePrerenderingChange(event) {
    if (event?.isTrusted !== true || document.prerendering === true) return;
    document.removeEventListener("prerenderingchange", handlePrerenderingChange);
    prerenderActivationListenerRegistered = false;
    initializeAutomaticObservation();
  }

  function startAutomaticObservation() {
    if (automaticObservationActive || document.prerendering === true) return;
    automaticObservationActive = true;
    document.addEventListener("click", recordConsentChoice, true);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    resumeAutomaticDomWork(RISK_SCAN_DELAY_MS);
    if (document.readyState !== "complete") {
      window.addEventListener("load", () => automaticObservationActive && queueRiskScan(300), {
        once: true
      });
    }
  }

  function stopAutomaticObservation() {
    automaticObservationActive = false;
    suspendAutomaticDomWork();
    document.removeEventListener("click", recordConsentChoice, true);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    lastRiskScanFingerprint = "";
    lastRiskScanAt = 0;
    riskNavigationGeneration = 0;
    consentDetectedAt = null;
    consentChoiceAt = null;
    consentChoice = null;
    detectedConsentContainer = null;
    rememberedConsentContainers = new Map();
    seenCmpFrames = [];
  }

  function handleObservationPageHide(event) {
    if (event?.isTrusted !== true || event.persisted !== true) return;
    settingsSyncSequence += 1;
    stopAutoReject();
    stopAutomaticObservation();
  }

  function handleObservationPageShow(event) {
    if (event?.isTrusted !== true || event.persisted !== true) return;
    settingsSyncSequence += 1;
    stopAutomaticObservation();
    initializeAutomaticObservation();
  }

  function initializeAutomaticObservation() {
    if (document.prerendering === true) {
      if (!prerenderActivationListenerRegistered) {
        prerenderActivationListenerRegistered = true;
        document.addEventListener("prerenderingchange", handlePrerenderingChange);
      }
      return;
    }
    const requestSequence = ++settingsSyncSequence;
    sendRuntimeMessage({ type: "GET_OBSERVATION_SETTINGS" }, (settingsResponse) => {
      if (requestSequence !== settingsSyncSequence || document.prerendering === true) return;
      applyAutoRejectSetting(settingsResponse?.ok ? settingsResponse.settings : null);
      if (settingsResponse?.ok && automaticObservationAllowed(settingsResponse.settings)) {
        startAutomaticObservation();
      } else {
        stopAutomaticObservation();
      }
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "RESET_CONSENT_TIMELINE") {
      consentDetectedAt = null;
      consentChoiceAt = null;
      consentChoice = null;
      detectedConsentContainer = null;
      rememberedConsentContainers = new Map();
      seenCmpFrames = [];
      startConsentPresenceObservation();
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "RESET_CONSENT_CHOICE") {
      consentChoiceAt = null;
      consentChoice = null;
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "OBSERVATION_SETTINGS_UPDATE") {
      settingsSyncSequence += 1;
      applyAutoRejectSetting(message.settings);
      if (automaticObservationAllowed(message.settings)) startAutomaticObservation();
      else stopAutomaticObservation();
      sendResponse({ ok: true, active: automaticObservationActive });
      return false;
    }

    if (message?.type === "PAGE_CONTEXT_CHANGED") {
      if (automaticObservationActive) {
        riskNavigationGeneration += 1;
        lastRiskScanFingerprint = "";
        queueRiskScan(300);
      }
      sendResponse({ ok: automaticObservationActive });
      return false;
    }

    if (message?.type === "LOCATE_CONSENT_CONTROLS") {
      sendResponse({ ok: true, controls: locateConsentControls(message.focusKind) });
      return false;
    }

    if (message?.type === "GET_CONSENT_OPTIONS") {
      sendResponse(getConsentOptions());
      return false;
    }

    if (message?.type === "APPLY_CONSENT_CHOICE") {
      sendResponse(applyConsentChoice(message.optionId, message.kind));
      return false;
    }

    if (message?.type === "OPEN_COOKIE_SETTINGS") {
      sendResponse(openCookieSettings(message.linkId));
      return false;
    }

    if (message?.type === "RECORD_CONSENT_CHOICE") {
      if (!CONSENT_OPTION_KINDS.includes(message.kind) || message.via !== "unveily") {
        sendResponse({ ok: false });
        return false;
      }
      recordUnveilyConsentChoice(message.kind);
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type !== "GET_PAGE_TEXT") return false;

    const textContext = explicitScanContext();
    const formContext = explicitScanContext();
    const consentContext = consentScanContext();
    const readable = getBestReadableTextResult(textContext);
    sendResponse({
      title: String(document.title || "").slice(0, 512),
      url: boundedPageUrl(),
      text: readable.text.slice(0, 120000),
      textTruncated: readable.truncated || readable.text.length > 120000,
      lang: pageLanguage(),
      documentLinkCandidates: getDocumentLinkCandidates(),
      forms: {
        fields: getFormFields(formContext)
      },
      storage: getStorageSnapshot(),
      consent: getConsentSnapshot(consentContext),
      jurisdictionSignals: getJurisdictionSignals()
    });

    return false;
  });

  window.addEventListener("pagehide", handleObservationPageHide);
  window.addEventListener("pageshow", handleObservationPageShow);
  initializeAutomaticObservation();
})();
