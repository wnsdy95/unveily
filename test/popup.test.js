import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { rankDocumentLinks } from "../src/documentLinks.js";

const popupSource = await readFile(new URL("../src/popup.js", import.meta.url), "utf8");
const popupHtml = await readFile(new URL("../src/popup.html", import.meta.url), "utf8");
const popupCss = await readFile(new URL("../src/popup.css", import.meta.url), "utf8");

function loadPageTextRetry(chrome) {
  const start = popupSource.indexOf("function requestPageText(tabId, documentId) {");
  const end = popupSource.indexOf("\nfunction extractTextFallbackFromPage", start);
  assert.ok(start >= 0 && end > start, "page text request helpers should be present");
  const sandbox = {
    Error,
    Promise,
    chrome,
    collectPageDataByScripting: async () => ({ text: "fallback" }),
    rankDocumentLinks,
    setTimeout(callback) {
      callback();
      return 1;
    }
  };
  vm.runInNewContext(
    `${popupSource.slice(start, end)}\nglobalThis.pageTextRetry = requestPageTextWithRetry;`,
    sandbox,
    { filename: "popup-page-text-retry-runtime.js" }
  );
  return sandbox.pageTextRetry;
}

test("the popup shows the answer first: verdict, areas, actions, and tools behind ⋯", () => {
  for (const id of ["siteHost", "verdict", "areas", "actions", "moreMenuButton", "moreMenu", "settingsButton", "pastePanel", "policyText", "status"]) {
    assert.match(popupHtml, new RegExp(`id="${id}"`), id);
  }
  // Order on screen: header, verdict card, the three areas, what to do.
  const order = ["moreMenuButton", "verdict", "areas", "actions"].map((id) => popupHtml.indexOf(`id="${id}"`));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(popupHtml, /id="moreMenuButton"[\s\S]*?aria-expanded="false"[\s\S]*?aria-controls="moreMenu"/);
  assert.match(popupHtml, /<div id="moreMenu" class="more-menu" hidden><\/div>/);
  assert.match(popupHtml, /id="pastePanel" class="paste-panel" hidden/);
  assert.match(popupHtml, /data-i18n="popupFooter">모든 분석은 내 브라우저 안에서만 해요 · 법률 자문이 아니에요</);
  // The old controls and disclosures are gone from the popup.
  for (const removed of [
    "analyzePageButton",
    "analyzeCookiesButton",
    "analyzePasteButton",
    "menuToggleButton",
    "actionsPanel",
    "openObservationSettingsButton",
    "companionOverlayDisclosure",
    "policyMonitoringDisclosure",
    "sourceLabel",
    "uiLanguageSelect"
  ]) {
    assert.doesNotMatch(popupHtml, new RegExp(`id="${removed}"`), removed);
  }
  assert.doesNotMatch(popupHtml, /컴패니언|상시 관찰|정합도|origin|메타데이터|스냅샷/);
  assert.match(popupSource, /startPopup\(\);\s*$/);
});

test("the popup header shows the unveily logo with its name, and keeps its controls", () => {
  const header = /<header class="topbar">([\s\S]*?)<\/header>/.exec(popupHtml)?.[1] || "";
  assert.match(header, /<img class="brand-logo" src="\.\/brand\/logo-wordmark\.svg" alt="unveily" width="88" height="22">/);
  assert.doesNotMatch(header, /brand-name/, "the plain text title is gone");
  for (const id of ["siteHost", "settingsButton", "moreMenuButton", "moreMenu"]) assert.match(header, new RegExp(`id="${id}"`), id);
  const logoRule = /\.brand-logo\s*\{([^}]*)\}/.exec(popupCss)?.[1] || "";
  const height = Number(/height:\s*(\d+)px/.exec(logoRule)?.[1]);
  assert.ok(height >= 22 && height <= 24, `logo height ${height}`);
});

test("analysis runs on open, without remembered modes or a cookie-only analysis", () => {
  assert.doesNotMatch(popupSource, /analysisModePreference|ANALYSIS_MODE_PREFERENCE|analyzeCookies|popup-cookie|mode-button/);
  assert.match(popupSource, /async function startPopup\(\) \{[\s\S]*?await analyzeCurrentPage\(\);\s*\n\}/);
  assert.match(popupSource, /bindPopupEvents\(\);[\s\S]*?renderMenu\(\);[\s\S]*?await analyzeCurrentPage\(\);/);
});

test("invalidates stale analysis state and ignores superseded async results", () => {
  assert.match(popupSource, /let analysisGeneration\s*=\s*0;/);
  assert.match(popupSource, /function clearLatestAnalysisState\(\)/);
  assert.match(popupSource, /lastInputs\s*=\s*null;/);
  assert.match(popupSource, /latestPolicySaveContext\s*=\s*null;/);
  assert.match(popupSource, /function beginAnalysis\(\)/);
  assert.match(popupSource, /function isCurrentAnalysis\(generation\)/);

  const analyze = popupSource.match(/async function analyzeCurrentPage\(\) \{([\s\S]*?)\n\}\n/);
  assert.ok(analyze, "analyzeCurrentPage should be present");
  const generationGuards = analyze[1].match(/if \(!isCurrentAnalysis\(generation\)\) return;/g) || [];
  assert.ok(generationGuards.length >= 10, "every await in the page analysis is followed by a generation check");

  const load = popupSource.match(/async function loadSiteDocument\(kind, generation\) \{([\s\S]*?)\n\}\n/);
  assert.ok(load, "loadSiteDocument should be present");
  assert.match(load[1], /type: "FETCH_SITE_DOCUMENT",\s*\n\s*tabId: inputs\.tabId,\s*\n\s*documentId: inputs\.documentId,/);
  assert.match(load[1], /if \(!isCurrentAnalysis\(generation\) \|\| lastInputs !== inputs\) return;/);
  assert.ok(
    load[1].indexOf("lastInputs !== inputs") < load[1].indexOf("storeSiteDocument("),
    "a document for a replaced analysis is dropped before it is stored"
  );
});

test("keeps only raw inputs and re-runs the analyzers on every render and language change", () => {
  assert.match(popupSource, /let lastInputs = null;/);
  const compute = popupSource.match(/function computeSiteAnalysis\(inputs\) \{([\s\S]*?)\n\}\n/);
  assert.ok(compute);
  assert.match(compute[1], /analyzeBehavior\(\{/);
  // Ruling R18: the page's own language, never the browser's.
  assert.match(compute[1], /pageLanguage: inputs\.page\.lang,/);
  assert.doesNotMatch(popupSource, /pageLanguage:\s*navigator/);
  assert.match(compute[1], /buildVerdict\(\{/);
  // Ruling R14: every document is analysed with its own title, and one that
  // names neither kind as the area it sits in (R38b).
  assert.match(popupSource, /\.\.\.analyzePolicy\(entry\.text, \{ title: entry\.title, truncated: entry\.truncated === true, kindHint: areaKind \}\),\s*\n\s*url: entry\.url/);
  assert.match(compute[1], /analyzeDocument\(inputs\.documents\.privacy, "privacy"\)/);
  assert.match(compute[1], /analyzeDocument\(inputs\.documents\.terms, "terms"\)/);
  assert.match(popupSource, /const pageAnalysis = analyzePolicy\(pageDocument\.text, \{ title, truncated: pageDocument\.truncated \}\);/);

  const language = popupSource.match(/async function handleLanguageChange\(value\) \{([\s\S]*?)\n\}\n/);
  assert.ok(language);
  assert.ok(language[1].indexOf("await setLocalePreference(selected)") < language[1].indexOf("rerenderInCurrentLanguage()"));
  assert.doesNotMatch(language[1], /beginAnalysis|analysisGeneration/, "a language switch must not drop documents still loading");
});

test("publishes the verdict level to the toolbar badge with its canonical score", () => {
  const publish = popupSource.match(/function renderAndPublish\(generation\) \{([\s\S]*?)\n\}\n/);
  assert.ok(publish);
  assert.match(publish[1], /if \(!isCurrentAnalysis\(generation\) \|\| !lastInputs\) return;/);
  assert.match(publish[1], /score: levelScore\(level\),/);
  assert.match(publish[1], /source: "popup-page",/);
  assert.match(publish[1], /url: inputs\.documentUrl,\s*\n\s*documentId: inputs\.documentId/);
});

test("requires a URL and delegates canonical policy snapshots to the background", () => {
  assert.match(popupSource, /if \(viewMode === "paste"\) \{\s*setStatus\(t\("statusWatchNeedsUrl"\), true\)/);
  assert.match(popupSource, /const normalizedPolicyUrl = ownKind \? normalizePolicyUrl\(documentUrl\) : "";/);
  assert.match(popupSource, /latestPolicyMonitoringRequiresHttps = Boolean\(ownKind\) && !normalizedPolicyUrl;/);
  assert.match(popupSource, /if \(latestPolicyMonitoringRequiresHttps\) \{\s*setStatus\(t\("statusWatchNeedsHttps"\), true\)/);
  assert.match(popupSource, /latestPolicySaveContext = ownKind && normalizedPolicyUrl/);
  assert.match(popupSource, /tabId:\s*tab\.id,\s*\n\s*documentId,\s*\n\s*policyUrl:\s*normalizedPolicyUrl/);
  assert.match(popupSource, /type:\s*"SAVE_MONITORED_POLICY_SNAPSHOT"/);
  assert.match(popupSource, /const snapshotKey = latestPolicySaveContext\?\.policyUrl;/);
  assert.doesNotMatch(popupSource, /createPolicySnapshot|comparePolicySnapshot|loadPolicySnapshot/);
  assert.doesNotMatch(popupSource, /savePolicySnapshot/);
  // Watching is offered only when the open page is itself the document.
  assert.match(popupSource, /canWatchPolicy: viewMode === "site" && Boolean\(latestPolicySaveContext\)/);
});

test("binds observation save and reset actions to the clicked document context", () => {
  const saveMatch = popupSource.match(
    /async function saveObservationSnapshot\(\) \{([\s\S]*?)\n\}\n/
  );
  const resetMatch = popupSource.match(
    /async function resetObservation\(\) \{([\s\S]*?)\n\}\n/
  );
  assert.ok(saveMatch);
  assert.ok(resetMatch);

  for (const actionSource of [saveMatch[1], resetMatch[1]]) {
    assert.match(actionSource, /const pageContext = await requireCurrentPageContext\(tab\.id\)/);
    assert.match(actionSource, /\n\s*documentFingerprint(?:\s*:\s*documentFingerprint)?,?\s*\n/);
    assert.match(actionSource, /documentId:\s*pageContext\.documentId/);
    assert.match(actionSource, /response\?\.code === "STALE_PAGE"/);
    assert.match(actionSource, /popupError_pageChanged/);
  }
  assert.ok(
    resetMatch[1].indexOf('response?.code === "STALE_PAGE"') <
      resetMatch[1].indexOf("beginAnalysis()"),
    "a stale reset response must not drop the current popup result"
  );
  assert.doesNotMatch(
    resetMatch[1].slice(0, resetMatch[1].indexOf("beginAnalysis()")),
    /analysisGeneration\s*=|analysisGeneration \+= 1/,
    "a reset that fails keeps the current analysis and its loading documents"
  );
  assert.ok(resetMatch[1].indexOf("beginAnalysis()") < resetMatch[1].indexOf("void analyzeCurrentPage();"));
  assert.match(
    popupSource,
    /resetContentConsentTiming\(tab\.id, (?:false|true), pageContext\.documentId\)/
  );
  assert.match(
    popupSource,
    /chrome\.tabs\.sendMessage\([\s\S]*?documentId \? \{ documentId \} : undefined/
  );
});

test("the ⋯ menu routes every tool through data-action and keeps storage tools behind the gate", () => {
  const menu = popupSource.match(/function handleMenuAction\(action\) \{([\s\S]*?)\n\}\n/);
  assert.ok(menu);
  for (const action of ["paste", "export-markdown", "export-json", "watch-policy", "stop-watching", "check-policies", "save-baseline", "reset-observation"]) {
    assert.match(menu[1], new RegExp(`case "${action}":`), action);
  }
  assert.ok(
    menu[1].indexOf("if (!trustedLocalStorageAvailable) return true;") < menu[1].indexOf('case "watch-policy":'),
    "stored-data tools run only behind the trusted storage gate"
  );
  assert.match(popupSource, /if \(!trustedLocalStorageAvailable\) return;\s*\n\s*const selected = LOCALE_PREFERENCES/);
  assert.match(popupSource, /moreMenuButton\.setAttribute\("aria-expanded", String\(open\)\)/);
  assert.match(popupSource, /event\.key !== "Escape"/);
});

test("the page-badge switch lives in settings, not in the popup", () => {
  // Ruling R2 ended with Task 11: the ⋯ menu no longer carries the badge switch.
  assert.doesNotMatch(popupHtml, /data-action="overlay"|companionOverlayToggleButton|companionOverlayEnabled/);
  assert.doesNotMatch(popupSource, /COMPANION_OVERLAY_PREFERENCE|toggleCompanionOverlay|companionOverlay(?:Enabled|Busy|PreferenceAvailable)/);
  assert.doesNotMatch(popupSource, /chrome\.sidePanel/);
});

test("opens settings from the ⚙ button without touching stored data", () => {
  const openSettings = popupSource.match(/async function openSettings\(\) \{([\s\S]*?)\n\}/);
  assert.ok(openSettings, "settings opener should be present");
  assert.match(openSettings[1], /await chrome\.runtime\.openOptionsPage\(\);/);
  assert.match(openSettings[1], /statusSettingsOpenFailed/);
  assert.doesNotMatch(openSettings[1], /storage|sendMessage|tabs\.|window\.open/);
  assert.match(popupSource, /settingsButton\.addEventListener\("click", openSettings\)/);
});

test("unreadable documents open in a tab only by web address", () => {
  const open = popupSource.match(/async function openDocumentInTab\(url\) \{([\s\S]*?)\n\}/);
  assert.ok(open);
  assert.match(open[1], /const safe = safeDocumentUrl\(url\);\s*\n\s*if \(!safe\) return;/);
  assert.match(open[1], /await chrome\.tabs\.create\(\{ url: safe \}\);/);
});

test("the paste panel is its own view and never opens with an error", () => {
  const paste = popupSource.match(/function renderPaste\(\) \{([\s\S]*?)\n\}\n/);
  assert.ok(paste);
  assert.match(paste[1], /if \(!analysis\) \{\s*\n\s*verdictEl\.innerHTML = "";/);
  assert.doesNotMatch(paste[1], /setStatus\(/);
  assert.doesNotMatch(paste[1], /beginAnalysis|analysisGeneration/, "pasting must not drop the site analysis");
  assert.match(popupHtml, /id="policyText"[^>]*maxlength="120000"/);
  assert.match(popupSource, /slice\(0, MAX_PASTED_POLICY_LENGTH\)/);
  assert.match(popupSource, /policyText\.addEventListener\("input", queuePastedTextAnalysis\)/);
  assert.match(popupSource, /source: \{ title: t\("pastedTextSource"\), url: "", type: "pasted-text" \}/);
});

test("the popup fits 400-440px, scrolls as a whole, and keeps a visible focus ring", () => {
  const bodyRule = popupCss.match(/body\s*\{([^}]*)\}/)?.[1] || "";
  const appRule = popupCss.match(/\.app\s*\{([^}]*)\}/)?.[1] || "";
  const width = Number(/width:\s*(\d+)px/.exec(bodyRule)?.[1]);
  assert.ok(width >= 400 && width <= 440, `popup width ${width}`);
  assert.match(bodyRule, /overflow-x:\s*hidden/);
  assert.match(bodyRule, /overflow-y:\s*auto/);
  assert.doesNotMatch(bodyRule, /overflow:\s*hidden/);
  assert.match(appRule, /min-height:\s*600px/);
  assert.match(popupCss, /button:focus-visible,[\s\S]*?outline:\s*3px solid/);
  // Level colours follow the store listing.
  assert.match(popupCss, /--low:\s*#2f7a4f;/);
  assert.match(popupCss, /--medium:\s*#b26a00;/);
  assert.match(popupCss, /--high:\s*#c0362c;/);

  let braceDepth = 0;
  for (const character of popupCss) {
    if (character === "{") braceDepth += 1;
    if (character === "}") braceDepth -= 1;
    assert.ok(braceDepth >= 0, "popup CSS must not contain a stray closing brace");
  }
  assert.equal(braceDepth, 0, "popup CSS blocks must be balanced");
});

test("adds page-readability guards for unsupported schemes and content-script failures", () => {
  assert.match(popupSource, /function isHttpOrHttpsTab\(tab\)/);
  assert.match(popupSource, /return "verdictUnsupported_detail";/);
  assert.match(popupSource, /requestPageTextWithRetry/);
  assert.match(popupSource, /return "popupError_scriptUnavailable";/);
  assert.match(
    popupSource,
    /files:\s*\["src\/domWorkLimits\.js", "src\/content\.js", "src\/companionOverlay\.js"\]/
  );
  assert.match(
    popupSource,
    /chrome\.tabs\.sendMessage\(\s*tabId,\s*\{ type: "GET_PAGE_TEXT" \},\s*\{ documentId \}/
  );
  assert.match(
    popupSource,
    /target:\s*\{ tabId, documentIds: \[documentId\] \}/
  );

  const retryMatch = popupSource.match(
    /async function requestPageTextWithRetry\(tabId, documentId\) \{([\s\S]*?)\n\}\n\nfunction extractTextFallbackFromPage/
  );
  assert.ok(retryMatch, "page text retry flow should be present");
  assert.ok(
    retryMatch[1].indexOf("return await requestPageText(tabId, documentId)") <
      retryMatch[1].indexOf("await ensureContentScriptInjected(tabId, documentId)"),
    "the popup should use an existing content-script listener before attempting reinjection"
  );
  assert.match(
    retryMatch[1],
    /if \(isReceivingEndError\(error\)\) \{[\s\S]*?await ensureContentScriptInjected\(tabId, documentId\)/,
    "reinjection should only recover a missing receiving end"
  );
  assert.match(retryMatch[1], /collectPageDataByScripting\(tabId, documentId\)/);
  assert.equal(
    (popupSource.match(/requestPageTextWithRetry\(tab\.id, documentId\)/g) || []).length,
    1,
    "the page analysis binds its read to the captured document"
  );
});

test("queries an existing page reader before reinjecting only for a missing receiver", async () => {
  const directCalls = { messages: 0, injections: 0, options: [] };
  const directChrome = {
    runtime: { lastError: null },
    tabs: {
      sendMessage(_tabId, _message, options, callback) {
        directCalls.messages += 1;
        directCalls.options.push({ ...options });
        callback({ text: "direct page text" });
      }
    },
    scripting: {
      async executeScript() {
        directCalls.injections += 1;
      }
    }
  };
  const directResult = await loadPageTextRetry(directChrome)(7, "active-document-7");
  assert.equal(directResult.text, "direct page text");
  assert.deepEqual(directCalls, {
    messages: 1,
    injections: 0,
    options: [{ documentId: "active-document-7" }]
  });

  const recoveryCalls = { messages: 0, injections: 0, files: [], options: [], targets: [] };
  const recoveryChrome = {
    runtime: { lastError: null },
    tabs: {
      sendMessage(_tabId, _message, options, callback) {
        recoveryCalls.messages += 1;
        recoveryCalls.options.push({ ...options });
        if (recoveryCalls.messages === 1) {
          recoveryChrome.runtime.lastError = new Error(
            "Could not establish connection. Receiving end does not exist."
          );
          callback();
          recoveryChrome.runtime.lastError = null;
          return;
        }
        callback({ text: "recovered page text" });
      }
    },
    scripting: {
      async executeScript(details) {
        recoveryCalls.injections += 1;
        recoveryCalls.files = [...details.files];
        recoveryCalls.targets.push(structuredClone(details.target));
      }
    }
  };
  const recoveryResult = await loadPageTextRetry(recoveryChrome)(11, "active-document-11");
  assert.equal(recoveryResult.text, "recovered page text");
  assert.equal(recoveryCalls.messages, 2);
  assert.equal(recoveryCalls.injections, 1);
  assert.deepEqual(recoveryCalls.files, [
    "src/domWorkLimits.js",
    "src/content.js",
    "src/companionOverlay.js"
  ]);
  assert.deepEqual(recoveryCalls.options, [
    { documentId: "active-document-11" },
    { documentId: "active-document-11" }
  ]);
  assert.deepEqual(recoveryCalls.targets, [
    { tabId: 11, documentIds: ["active-document-11"] }
  ]);
});

test("both page readers hand the popup ranked document links instead of raw candidates", async () => {
  const chrome = {
    runtime: { lastError: null },
    tabs: {
      sendMessage(_tabId, _message, _options, callback) {
        callback({
          text: "page text",
          url: "https://www.example.com/",
          lang: "en",
          documentLinkCandidates: [
            { href: "https://www.example.com/cookies", text: "Cookie Policy", inFooter: true },
            { href: "https://www.example.com/privacy", text: "Privacy Policy", inFooter: true },
            { href: "https://www.example.com/terms", text: "Terms of Use", inFooter: true }
          ]
        });
      }
    }
  };
  const result = await loadPageTextRetry(chrome)(7, "active-document-7");
  assert.deepEqual(JSON.parse(JSON.stringify(result.documentLinks)), {
    privacy: ["https://www.example.com/privacy"],
    terms: ["https://www.example.com/terms"]
  });
  assert.equal(Object.hasOwn(result, "documentLinkCandidates"), false);
  assert.equal(result.lang, "en");
  assert.equal(result.text, "page text");

  const fallback = popupSource.match(/function collectPageDataByScripting\(tabId, documentId\) \{([\s\S]*?)\n\}/);
  assert.ok(fallback, "the injected fallback reader should be present");
  assert.match(fallback[1], /resolve\(withDocumentLinks\(firstResult\)\)/);
});

test("sanitizes indicator URLs and bounds fallback DOM traversal", () => {
  assert.match(popupSource, /function indicatorUrl\(value\)/);
  assert.match(popupSource, /parsed\.username = ""/);
  assert.match(popupSource, /parsed\.search = ""/);
  assert.match(popupSource, /url:\s*indicatorUrl\(indicator\?\.url\)/);
  assert.match(popupSource, /function boundedElements\(/);
  assert.match(popupSource, /function boundedText\(/);
  assert.match(popupSource, /MAX_DOM_NODES_VISITED\s*=\s*20000/);
  assert.match(popupSource, /MAX_READABLE_CANDIDATES\s*=\s*80/);
  assert.match(popupSource, /MAX_FALLBACK_TOTAL_NODES\s*=\s*100000/);
  assert.match(popupSource, /MAX_FALLBACK_STYLE_READS\s*=\s*30000/);
  assert.match(popupSource, /MAX_FALLBACK_TIME_MS\s*=\s*250/);
  assert.match(popupSource, /const fallbackVisibilityCache = new WeakMap\(\)/);
  assert.match(popupSource, /function takeFallbackNode\(\)/);
  assert.match(popupSource, /function boundedClosest\(/);
  assert.match(popupSource, /NodeFilter\.SHOW_ALL/);
  assert.match(popupSource, /nodeValue\.slice\(0, remaining\)/);
  assert.doesNotMatch(popupSource, /\$\{separator\}\$\{String\(node\.nodeValue/);
  assert.match(popupSource, /CONSENT_CANDIDATE_SELECTOR/);
  assert.doesNotMatch(popupSource, /"\[id\], \[class\], \[role='dialog'\]/);
  assert.match(popupSource, /return getStorageKeys\(window\[property\]\);/);
  assert.match(popupSource, /current\.getAttribute\("aria-hidden"\) === "true"/);
});

test("discards page and observation results when navigation changes mid-analysis", () => {
  assert.match(popupSource, /function documentUrlIdentity\(value\)/);
  assert.match(
    popupSource,
    /async function requireCurrentPageContext\(tabId, expectedUrl, expectedDocumentId\)/
  );
  assert.match(popupSource, /function validateNetworkContext\(network, pageUrl, documentId\)/);
  assert.match(popupSource, /page\.url !== network\.session\.navigationKey/);
  assert.match(popupSource, /network\.session\.documentId !== documentId/);
  assert.match(popupSource, /return "popupError_pageChanged";/);
  const contextChecks =
    popupSource.match(/requireCurrentPageContext\(tab\.id, documentUrl, documentId\)/g) || [];
  assert.ok(contextChecks.length >= 2, "page analysis should re-check the document after awaits");
  assert.doesNotMatch(popupSource, /const sourceUrl = response\.url/);
});

test("clears an in-progress page badge after analysis failures", () => {
  const errorIndicators = popupSource.match(/source:\s*"popup-error"/g) || [];
  assert.equal(errorIndicators.length, 1);
  assert.match(popupSource, /level:\s*"unknown",\s*\n\s*source:\s*"popup-error"/);
  const guardedErrorUpdates = popupSource.match(
    /if \(!isCurrentAnalysis\(generation\)\) return;\s*await updateToolbarRiskIndicator\([\s\S]{0,180}?source:\s*"popup-error"[\s\S]{0,180}?\);\s*if \(!isCurrentAnalysis\(generation\)\) return;/g
  ) || [];
  assert.equal(guardedErrorUpdates.length, 1, "stale failures must not replace the current analysis status");
});

test("the page tells the analyzer when its text was cut", () => {
  assert.match(popupSource, /truncated: response\.textTruncated === true/);
});

test("level words, pills and small text meet 4.5:1 contrast on their backgrounds", () => {
  const tokens = Object.fromEntries(
    [...popupCss.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/gi)].map(([, name, value]) => [name, value])
  );
  const luminance = (hex) => {
    const [r, g, b] = hex
      .slice(1)
      .match(/../g)
      .map((part) => Number.parseInt(part, 16) / 255)
      .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  for (const level of ["low", "medium", "high", "unknown"]) {
    const text = tokens[`${level}-text`];
    const tint = tokens[`${level}-tint`];
    assert.ok(text && tint, `${level} tokens`);
    assert.ok(contrast(text, tint) >= 4.5, `${level} text on its tint: ${contrast(text, tint).toFixed(2)}`);
    assert.ok(contrast(tokens.muted, tint) >= 4.5, `muted text on the ${level} card`);
    if (level !== "unknown") {
      assert.match(popupCss, new RegExp(`\\.level-pill\\.level-${level} \\{\\s*color: var\\(--${level}-text\\);`));
      assert.match(popupCss, new RegExp(`\\.level-${level} \\.level-word \\{\\s*color: var\\(--${level}-text\\);`));
    }
  }
  assert.match(popupCss, /\.level-pill \{[^}]*color: var\(--unknown-text\);/);
  assert.match(popupCss, /footer p \{\s*color: var\(--muted\);/);
  assert.ok(contrast(tokens.muted, "#f5f7fa") >= 4.5, "footer text on the page background");
  assert.ok(contrast(tokens.unknown, "#ffffff") >= 4.5, "an unavailable item's hint");
});
