import assert from "node:assert/strict";
import test from "node:test";

import { readFile } from "node:fs/promises";

import { setLocalePreference, t as realT } from "../src/i18n.js";
import { analyzePolicy, analyzerText } from "../src/analyzer.js";
import { buildVerdict } from "../src/verdict.js";
import {
  renderActions,
  renderArea,
  renderConsentChoices,
  renderLoading,
  renderMessage,
  renderMoreMenu,
  renderVerdict,
  verdictMascotState
} from "../src/popupView.js";

// A stub that shows which key and params a renderer asked for.
const t = (key, params = []) => `${key}|${[].concat(params).join(",")}`;
const tA = (path, params = []) => `tA:${path}|${[].concat(params).join(",")}`;

function behaviorArea(overrides = {}) {
  return {
    id: "behavior",
    level: "medium",
    state: "ready",
    jurisdiction: "kr",
    facts: [
      { key: "behaviorFact_cookies", params: { total: 12, tracking: 3 } },
      { key: "adVendors", params: { vendors: ["Meta Pixel", "Kakao Pixel"] } }
    ],
    findings: [
      {
        id: "ad_vendors",
        severity: "medium",
        params: { count: 2, vendors: ["Meta Pixel", "Kakao Pixel"] },
        evidence: ["connect.facebook.net", "t1.kakaocdn.net"]
      }
    ],
    positives: [],
    ...overrides
  };
}

function verdictOf(areas, overall) {
  return { overall, areas, actions: [] };
}

test("verdict card shows the overall level key and the headline finding key", () => {
  const html = renderVerdict(
    verdictOf([behaviorArea()], { level: "medium", areaId: "behavior", findingId: "ad_vendors" }),
    { t, tA }
  );
  assert.match(html, /data-level="medium"/);
  assert.match(html, /verdictLevel_medium\|/);
  assert.match(html, /verdictHeadline_ad_vendors\|2,/);
  assert.match(html, /Meta Pixel/);
});

test("a long vendor list names three and counts the rest, including names it does not carry", () => {
  const vendors = Array.from({ length: 12 }, (_, index) => `Vendor ${index + 1}`);
  const area = behaviorArea({
    findings: [{ id: "many_ad_vendors", severity: "high", params: { count: 13, vendors }, evidence: [] }]
  });
  const html = renderVerdict(verdictOf([area], { level: "high", areaId: "behavior", findingId: "many_ad_vendors" }), { t, tA });
  assert.match(html, /verdictHeadline_many_ad_vendors\|13,Vendor 1, Vendor 2, Vendor 3 listMore\|10/);
});

test("verdict card says nothing to worry about for low and not enough information for unknown", () => {
  const low = renderVerdict(verdictOf([behaviorArea({ level: "low", findings: [] })], { level: "low", areaId: "behavior", findingId: null }), { t, tA });
  assert.match(low, /verdictLevel_low\|/);
  assert.match(low, /verdictHeadline_low\|/);

  const unknown = renderVerdict(verdictOf([], { level: "unknown", areaId: null, findingId: null }), { t, tA });
  assert.match(unknown, /data-level="unknown"/);
  assert.match(unknown, /verdictLevel_unknown\|/);
  assert.match(unknown, /verdictHeadline_unknown\|/);
});

test("a document finding headline is the analyzer's own title, escaped", () => {
  const policy = {
    id: "policy",
    level: "high",
    state: "ready",
    facts: [],
    positives: [],
    findings: [{ id: "sells_data", severity: "high", params: {}, title: "Sells <b>data</b>", detail: "", advice: "", evidence: "" }]
  };
  const html = renderVerdict(verdictOf([policy], { level: "high", areaId: "policy", findingId: "sells_data" }), { t, tA });
  assert.match(html, /Sells &lt;b&gt;data&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>/);
});

test("the verdict card says when it was judged without a document", () => {
  const unread = { id: "policy", level: "unknown", state: "unreadable", url: "https://example.com/p", code: "REDIRECTED", facts: [], findings: [], positives: [] };
  const html = renderVerdict(
    verdictOf([behaviorArea({ level: "low", findings: [] }), unread], { level: "low", areaId: "behavior", findingId: null }),
    { t, tA }
  );
  assert.match(html, /verdictPartial\|/);
  const all = renderVerdict(
    verdictOf([behaviorArea({ level: "low", findings: [] })], { level: "low", areaId: "behavior", findingId: null }),
    { t, tA }
  );
  assert.doesNotMatch(all, /verdictPartial/);
});

test("the verdict card notes when documents are still being read", () => {
  const html = renderVerdict(
    verdictOf(
      [behaviorArea(), { id: "policy", level: "unknown", state: "loading", facts: [], findings: [], positives: [] }],
      { level: "medium", areaId: "behavior", findingId: "ad_vendors" }
    ),
    { t, tA }
  );
  assert.match(html, /verdictPending\|/);
});

test("each area renders its level and state", () => {
  const collapsed = renderArea(behaviorArea(), { t, tA, expanded: false });
  assert.match(collapsed, /data-state="ready"/);
  assert.match(collapsed, /data-area="behavior"/);
  assert.match(collapsed, /verdictArea_behavior\|/);
  assert.match(collapsed, /verdictLevel_medium\|/);
  assert.match(collapsed, /aria-expanded="false"/);
  assert.match(collapsed, /<div class="area-details" id="area-behavior-details" hidden>/);
  // The one-line summary counts the vendor kinds.
  assert.match(collapsed, /summaryAds\|2/);

  // A site whose ad cookies can be blocked there (ruling R-T5a).
  const expanded = renderArea(behaviorArea({ adCookiesBlockable: true }), { t, tA, expanded: true });
  assert.match(expanded, /aria-expanded="true"/);
  assert.doesNotMatch(expanded, /id="area-behavior-details" hidden/);
  assert.match(expanded, /behaviorFinding_ad_vendors_title\|/);
  assert.match(expanded, /behaviorFinding_ad_vendors_detail\|2,/);
  assert.match(expanded, /behaviorFinding_ad_vendors_action\|/);
  assert.match(expanded, /connect\.facebook\.net/);
  assert.match(expanded, /behaviorFact_cookies\|12,3/);
  assert.match(expanded, /behaviorJurisdiction_kr\|/);

  const loading = renderArea({ id: "terms", level: "unknown", state: "loading", facts: [], findings: [], positives: [] }, { t, tA });
  assert.match(loading, /data-state="loading"/);
  assert.match(loading, /verdictState_loading\|/);
  assert.doesNotMatch(loading, /verdictLevel_/);
});

test("a not_found area renders the not-found key and no level", () => {
  const html = renderArea({ id: "policy", level: "unknown", state: "not_found", facts: [], findings: [], positives: [] }, { t, tA, expanded: false });
  assert.match(html, /data-state="not_found"/);
  assert.match(html, /verdictArea_policy\|/);
  assert.match(html, /verdictState_not_found\|/);
  assert.doesNotMatch(html, /verdictLevel_/);
  assert.doesNotMatch(html, /aria-expanded/);
});

test("behavior with nothing observed says so instead of a missing document", () => {
  const html = renderArea({ id: "behavior", level: "unknown", state: "not_found", facts: [], findings: [], positives: [] }, { t, tA });
  assert.match(html, /verdictBehavior_noActivity\|/);
  const off = renderArea({ id: "behavior", level: "unknown", state: "not_found", observationOff: true, facts: [], findings: [], positives: [] }, { t, tA });
  assert.match(off, /verdictState_observation_off\|/);
});

// --- The "쿠키 선택" block (spec §2) -----------------------------------------

function consentChoices(overrides = {}) {
  return {
    source: "banner",
    current: "none",
    options: [
      { kind: "reject_all", optionId: "opt-1", label: "Reject all" },
      { kind: "necessary_only", optionId: "opt-2", label: "Necessary only" },
      { kind: "accept_all", optionId: "opt-3", label: "Accept all" }
    ],
    settingsLink: null,
    platform: null,
    busy: false,
    notice: null,
    ...overrides
  };
}

const consentButtons = (html) => [...html.matchAll(/<button[^>]*data-action="(?:consent-choice|open-cookie-settings)"[^>]*>/g)].map((match) => match[0]);

test("the cookie choices block shows the current choice and one button per option, in kind order", () => {
  const html = renderConsentChoices(
    consentChoices({
      options: [
        { kind: "accept_all", optionId: "opt-3", label: "Accept all" },
        { kind: "reject_all", optionId: "opt-1", label: "Reject all" },
        { kind: "necessary_only", optionId: "opt-2", label: "Necessary only" }
      ]
    }),
    { t }
  );
  assert.match(html, /consentChoicesTitle\|/);
  assert.match(html, /consentCurrent_none\|/);
  const buttons = consentButtons(html);
  assert.equal(buttons.length, 3);
  assert.deepEqual(
    buttons.map((button) => /data-consent-option="([^"]+)"/.exec(button)?.[1]),
    ["opt-1", "opt-2", "opt-3"]
  );
  const kinds = [...html.matchAll(/consentOption_([a-z_]+)\|/g)].map((match) => match[1]);
  assert.deepEqual(kinds, ["reject_all", "necessary_only", "accept_all"]);
  // The site's own wording goes with each button.
  assert.match(html, /Reject all/);
  assert.match(html, /Necessary only/);
});

test("a platform option carries its kind, names the platform and says strictly necessary cookies stay", () => {
  const html = renderConsentChoices(
    consentChoices({
      source: "platform",
      platform: "onetrust",
      options: [
        { kind: "reject_all", platform: "onetrust" },
        { kind: "necessary_only", optionId: "opt-2", label: "Necessary only" },
        { kind: "accept_all", platform: "onetrust" }
      ]
    }),
    { t }
  );
  const buttons = consentButtons(html);
  assert.equal(buttons.length, 3);
  assert.match(buttons[0], /data-consent-platform="reject_all"/);
  assert.match(buttons[1], /data-consent-option="opt-2"/);
  assert.match(buttons[2], /data-consent-platform="accept_all"/);
  assert.match(html, /consentOption_reject_all_platform\|/);
  assert.match(html, /consentPlatformVia\|OneTrust/);
  // Only known platform names and kinds reach the page.
  const odd = renderConsentChoices(
    consentChoices({ platform: "evil<b>", options: [{ kind: "reject_all", platform: "evil<b>" }, { kind: "other", optionId: "x" }] }),
    { t }
  );
  assert.equal(consentButtons(odd).length, 0);
  assert.doesNotMatch(odd, /evil/);
});

test("a site label is escaped and cut, and a label that repeats the kind is not shown twice", () => {
  const evil = `<img src=x onerror=alert(1)>${"x".repeat(80)}`;
  const html = renderConsentChoices(
    consentChoices({ options: [{ kind: "reject_all", optionId: "opt-1\"><script>", label: evil }] }),
    { t }
  );
  assert.doesNotMatch(html, /<img|<script>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;x+/);
  assert.ok(!html.includes("x".repeat(61)), "labels are cut to 60 characters");
  assert.match(html, /data-consent-option="opt-1&quot;&gt;&lt;script&gt;"/);

  const same = renderConsentChoices(
    consentChoices({ options: [{ kind: "reject_all", optionId: "opt-1", label: "consentOption_reject_all|" }] }),
    { t }
  );
  assert.equal((same.match(/consentOption_reject_all\|/g) || []).length, 1);
});

test("without options the block offers the site's cookie settings, or says the site has no choice screen", () => {
  const link = renderConsentChoices(
    consentChoices({ source: "settings_link", options: [], settingsLink: { id: "link-1", label: "Cookie settings" } }),
    { t }
  );
  const [button] = consentButtons(link);
  assert.match(button, /data-action="open-cookie-settings"/);
  assert.match(button, /data-cookie-settings="link-1"/);
  assert.match(link, /consentSettingsLink\|/);

  const none = renderConsentChoices(consentChoices({ source: "none", options: [] }), { t });
  assert.equal(consentButtons(none).length, 0);
  assert.match(none, /consentNoChoiceScreen\|/);

  // A choice already made, and no screen to change it now.
  const chosen = renderConsentChoices(consentChoices({ source: "none", options: [], current: "earlier" }), { t });
  assert.match(chosen, /consentCurrent_earlier\|/);
  assert.match(chosen, /consentNoChoiceNow\|/);
  assert.doesNotMatch(chosen, /consentNoChoiceScreen/);
  assert.equal(renderConsentChoices(null, { t }), "");

  // A consent tool behavior saw has a screen, only not one readable here.
  for (const current of ["none", "unknown", "earlier"]) {
    const tool = renderConsentChoices(consentChoices({ source: "none", options: [], current, consentTool: true }), { t });
    assert.match(tool, /consentChoiceScreenUnreadable\|/, current);
    assert.doesNotMatch(tool, /consentNoChoiceScreen|consentNoChoiceNow/, current);
  }
  const unknown = renderConsentChoices(consentChoices({ source: "none", options: [], current: "unknown" }), { t });
  assert.match(unknown, /consentCurrent_unknown\|/);
});

test("while applying, the buttons are disabled; afterwards the block says what was applied or that it failed", () => {
  const busy = renderConsentChoices(consentChoices({ busy: true }), { t });
  assert.ok(consentButtons(busy).every((button) => / disabled/.test(button)));

  const applied = renderConsentChoices(consentChoices({ notice: { id: "applied", kind: "reject_all" } }), { t });
  assert.match(applied, /role="status"/);
  assert.match(applied, /consentApplied_reject_all\| consentChecking\|/);
  assert.ok(consentButtons(applied).every((button) => !/ disabled/.test(button)));

  const failed = renderConsentChoices(consentChoices({ notice: { id: "apply_failed" } }), { t });
  assert.match(failed, /class="consent-notice is-error"/);
  assert.match(failed, /consentApplyFailed\|/);
  for (const [id, key] of [
    ["settings_opened", "consentSettingsOpened"],
    ["settings_failed", "consentSettingsFailed"],
    ["settings_navigates", "consentSettingsNavigates"]
  ]) {
    assert.match(renderConsentChoices(consentChoices({ notice: { id } }), { t }), new RegExp(`${key}\\|`));
  }
  assert.doesNotMatch(renderConsentChoices(consentChoices({ notice: { id: "nope" } }), { t }), /consent-notice/);
});

test("the behavior area carries the block first in its details, and below the row when it has no details", () => {
  const ready = renderArea(behaviorArea({ consentChoices: consentChoices() }), { t, tA, expanded: true });
  const details = ready.slice(ready.indexOf('class="area-details"'));
  assert.ok(details.indexOf("consentChoicesTitle") >= 0);
  assert.ok(details.indexOf("consentChoicesTitle") < details.indexOf("behaviorFinding_ad_vendors_title"));

  const unwatched = renderArea(
    { id: "behavior", level: "unknown", state: "not_found", facts: [], findings: [], positives: [], consentChoices: consentChoices() },
    { t, tA }
  );
  assert.match(unwatched, /verdictBehavior_noActivity\|/);
  assert.equal(consentButtons(unwatched).length, 3);

  // Only the behavior area shows it.
  const policy = renderArea({ id: "policy", level: "low", state: "ready", facts: [], findings: [], positives: [], consentChoices: consentChoices() }, { t, tA, expanded: true });
  assert.doesNotMatch(policy, /consentChoicesTitle/);
});

test("a banner without a refusal option shows the plain note among the behavior facts", () => {
  const html = renderArea(
    behaviorArea({ facts: [...behaviorArea().facts, { key: "behaviorFact_noRefusalOption", params: {} }] }),
    { t, tA, expanded: true }
  );
  assert.match(html, /behaviorFact_noRefusalOption\|/);
});

test("<script> in a vendor name is escaped everywhere", () => {
  const evil = "<script>alert(1)</script>";
  const area = behaviorArea({
    facts: [{ key: "adVendors", params: { vendors: [evil] } }],
    findings: [{ id: "ad_vendors", severity: "medium", params: { count: 1, vendors: [evil] }, evidence: [`${evil}.example`] }]
  });
  const verdict = verdictOf([area], { level: "medium", areaId: "behavior", findingId: "ad_vendors" });
  for (const html of [
    renderArea(area, { t, tA, expanded: true }),
    renderVerdict(verdict, { t, tA })
  ]) {
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  }
});

test("an unreadable area with a URL renders an open-in-tab button carrying that URL", () => {
  const html = renderArea(
    { id: "policy", level: "unknown", state: "unreadable", url: "https://example.com/privacy?a=1&b=\"2\"", code: "REDIRECTED", facts: [], findings: [], positives: [] },
    { t, tA }
  );
  assert.match(html, /data-state="unreadable"/);
  assert.match(html, /verdictState_unreadable\|/);
  assert.match(html, /verdictUnreadable_REDIRECTED\|/);
  // The address is normalized (the quote is percent-encoded) and escaped.
  assert.match(html, /<button type="button" class="area-button" data-action="open-document" data-url="https:\/\/example\.com\/privacy\?a=1&amp;b=%222%22">/);
  // A redirect cannot be retried; the page can only be opened.
  assert.doesNotMatch(html, /data-action="retry-document"/);

  const failed = renderArea(
    { id: "terms", level: "unknown", state: "unreadable", url: "https://example.com/terms", code: "FETCH_FAILED", facts: [], findings: [], positives: [] },
    { t, tA }
  );
  assert.match(failed, /data-action="open-document" data-url="https:\/\/example\.com\/terms"/);
  assert.match(failed, /data-action="retry-document" data-area="terms"/);

  const unsafe = renderArea(
    { id: "terms", level: "unknown", state: "unreadable", url: "javascript:alert(1)", code: "FETCH_FAILED", facts: [], findings: [], positives: [] },
    { t, tA }
  );
  assert.doesNotMatch(unsafe, /data-action="open-document"/);
  assert.doesNotMatch(unsafe, /javascript:/);
});

test("document areas render findings with the evidence sentence, meaning and advice", () => {
  const area = {
    id: "policy",
    level: "medium",
    state: "ready",
    url: "https://example.com/privacy",
    facts: [{ key: "dataCategories", params: { count: 4, sensitive: 1 } }, { key: "analysisTruncated" }, { key: "policyNamesVendors", params: { named: ["Meta Pixel"], unnamed: ["Kakao Pixel"] } }],
    positives: [{ id: "rights_explained", title: "Explains your rights" }],
    findings: [
      { id: "behavioral_ads", severity: "medium", params: {}, title: "Shows ads", detail: "It means ads", advice: "Turn them off", evidence: "We show ads based on your activity." },
      { id: "contacted_ad_vendor_unnamed", severity: "medium", params: { unnamed: ["Kakao Pixel"] }, evidence: "" }
    ]
  };
  const html = renderArea(area, { t, tA, expanded: true });
  assert.match(html, /Shows ads/);
  assert.match(html, /<blockquote>We show ads based on your activity\.<\/blockquote>/);
  assert.match(html, /It means ads/);
  assert.match(html, /Turn them off/);
  assert.match(html, /verdictFinding_contacted_ad_vendor_unnamed_title\|/);
  assert.match(html, /verdictFinding_contacted_ad_vendor_unnamed_detail\|Kakao Pixel/);
  assert.match(html, /verdictFact_dataCategories\|4,1/);
  assert.match(html, /tA:analysisTruncated\|/);
  assert.match(html, /verdictFact_policyNamesVendors\|1,1/);
  assert.match(html, /Explains your rights/);
  assert.match(html, /data-action="open-document" data-url="https:\/\/example\.com\/privacy"/);
  // Collapsed, the summary is the first concern plus how many more.
  const collapsed = renderArea(area, { t, tA, expanded: false });
  assert.match(collapsed, /Shows ads/);
  assert.match(collapsed, /summaryMoreConcerns\|1/);
});

test("actions list what the user can do, or nothing for an unknown verdict", () => {
  const html = renderActions({ overall: { level: "medium" }, areas: [], actions: [{ id: "turn_off_personalized_ads", params: {} }, { id: "read_terms_clause", params: { findingId: "forced_arbitration" } }] }, { t });
  assert.match(html, /actionsTitle\|/);
  assert.match(html, /verdictAction_turn_off_personalized_ads\|/);
  assert.match(html, /verdictAction_read_terms_clause\|/);
  assert.equal(renderActions({ overall: { level: "unknown" }, areas: [], actions: [] }, { t }), "");
  // Ruling R-T5a: where nothing on the site can be blocked, the browser
  // setting is the advice, as plain text.
  const browser = renderActions({ overall: { level: "medium" }, areas: [], actions: [{ id: "block_third_party_cookies", params: {} }] }, { t });
  assert.match(browser, /<li>verdictAction_block_third_party_cookies\|<\/li>/);
  assert.doesNotMatch(browser, /data-action=/);
});

// Ruling R-T5a: the ad findings advise the site-level block only when there
// is something on the site to block, and the browser setting otherwise.
test("the ad findings' advice follows whether the site has ad cookies to block", () => {
  const findings = ["ads_before_choice_optin", "many_ad_vendors", "ad_vendors"].map((id) => ({
    id,
    severity: id === "ad_vendors" ? "medium" : "high",
    params: { count: 1, vendors: ["Kakao Pixel"] },
    evidence: ["bc.ds.kakao.com"]
  }));
  const site = renderArea(behaviorArea({ findings, adCookiesBlockable: true }), { t, tA, expanded: true });
  const browser = renderArea(behaviorArea({ findings, adCookiesBlockable: false }), { t, tA, expanded: true });
  for (const finding of findings) {
    assert.match(site, new RegExp(`behaviorFinding_${finding.id}_action\\|`), finding.id);
    assert.doesNotMatch(site, new RegExp(`behaviorFinding_${finding.id}_action_browser`), finding.id);
    assert.match(browser, new RegExp(`behaviorFinding_${finding.id}_action_browser\\|`), finding.id);
  }
  // Other findings keep their one advice.
  const replay = renderArea(behaviorArea({ findings: [{ id: "session_replay", severity: "medium", params: { count: 1, vendors: ["Hotjar"] }, evidence: [] }] }), { t, tA, expanded: true });
  assert.match(replay, /behaviorFinding_session_replay_action\|/);
});

// --- Blocking ad cookies on the site (spec §4) ------------------------------

function cookieBlockItem(html) {
  return /<li class="action-cookie-block[^"]*"[\s\S]*?<\/li>/.exec(html)?.[0] || "";
}

test("the ad-cookie action is a button that blocks, and once blocked says so with an undo", () => {
  const verdict = { overall: { level: "medium" }, areas: [], actions: [{ id: "block_ad_cookies", params: {} }] };
  const offer = cookieBlockItem(renderActions(verdict, { t }));
  assert.match(offer, /<button type="button" class="action-button" data-action="block-ad-cookies">verdictAction_block_ad_cookies\|<\/button>/);
  assert.doesNotMatch(offer, /unblock-ad-cookies/);

  const busy = cookieBlockItem(renderActions(verdict, { t, cookieBlock: { busy: true } }));
  assert.match(busy, /data-action="block-ad-cookies" disabled/);

  const blocked = cookieBlockItem(renderActions(verdict, { t, cookieBlock: { blocked: true, companies: 3 } }));
  assert.match(blocked, /class="action-cookie-block is-blocked"/);
  assert.match(blocked, /cookieBlockActive\|3/);
  assert.match(blocked, /<button type="button" class="action-link" data-action="unblock-ad-cookies">cookieBlockUndo\|<\/button>/);
  assert.doesNotMatch(blocked, /data-action="block-ad-cookies"/);

  // A blocked site can be undone even when this visit shows no ad company.
  const quiet = renderActions({ overall: { level: "low" }, areas: [], actions: [{ id: "nothing_needed", params: {} }] }, { t, cookieBlock: { blocked: true, companies: 1 } });
  assert.match(quiet, /verdictAction_nothing_needed\|/);
  assert.match(cookieBlockItem(quiet), /cookieBlockActive\|1/);
  assert.match(cookieBlockItem(renderActions({ overall: { level: "unknown" }, areas: [], actions: [] }, { t, cookieBlock: { blocked: true, companies: 2 } })), /data-action="unblock-ad-cookies"/);
  // Nothing blocked and no ad company: no item.
  assert.equal(cookieBlockItem(renderActions({ overall: { level: "low" }, areas: [], actions: [{ id: "nothing_needed", params: {} }] }, { t, cookieBlock: { blocked: false } })), "");
});

test("the ad-cookie action says why nothing was blocked, as a status line", () => {
  const verdict = { overall: { level: "medium" }, areas: [], actions: [{ id: "block_ad_cookies", params: {} }] };
  for (const [notice, key, error] of [
    ["needs_permission", "cookieBlockNeedsPermission", true],
    ["nothing", "cookieBlockNothing", false],
    ["failed", "cookieBlockFailed", true],
    ["undo_failed", "cookieBlockUndoFailed", true]
  ]) {
    const item = cookieBlockItem(renderActions(verdict, { t, cookieBlock: { notice } }));
    assert.match(item, new RegExp(`<p class="action-note${error ? " is-error" : ""}" role="status">${key}\\|</p>`), notice);
  }
  assert.doesNotMatch(cookieBlockItem(renderActions(verdict, { t, cookieBlock: { notice: "<b>made up</b>" } })), /action-note|made up/);
});

// Ruling R-P1: with no choice screen and ad companies seen, the cookie-choice
// block points to the ad-cookie action.
test("a site with no choice screen points to the ad-cookie action when ad companies were seen", () => {
  const hint = renderConsentChoices(consentChoices({ source: "none", options: [], adCookieHint: true }), { t });
  assert.match(hint, /consentNoChoiceScreen\|/);
  assert.match(hint, /consentNoChoiceAdCookies\|/);
  assert.doesNotMatch(renderConsentChoices(consentChoices({ source: "none", options: [] }), { t }), /consentNoChoiceAdCookies/);
  // A block with buttons has its own choices to offer.
  assert.doesNotMatch(renderConsentChoices(consentChoices({ adCookieHint: true }), { t }), /consentNoChoiceAdCookies/);
});

test("the more menu carries every tool as a data-action", () => {
  const html = renderMoreMenu({
    t,
    canWatchPolicy: false,
    canExport: true,
    storageAvailable: true,
    locale: "en"
  });
  for (const action of [
    "paste",
    "export-markdown",
    "export-json",
    "watch-policy",
    "stop-watching",
    "check-policies",
    "save-baseline",
    "reset-observation",
    "language"
  ]) {
    assert.match(html, new RegExp(`data-action="${action}"`), action);
  }
  // The page-badge switch moved to settings (Task 11).
  assert.doesNotMatch(html, /data-action="overlay"|companionOverlayToggleButton|menuOverlay/);
  assert.match(html, /<button[^>]*data-action="watch-policy"[^>]*disabled/);
  assert.match(html, /<button[^>]*data-action="stop-watching"[^>]*disabled/);
  assert.doesNotMatch(html, /<button[^>]*data-action="export-json"[^>]*disabled/);
  assert.match(html, /<option value="en" selected>/);
  assert.match(html, /menuWatchPolicyUnavailable\|/);

  const locked = renderMoreMenu({ t, canWatchPolicy: true, canExport: false, storageAvailable: false, locale: "auto" });
  assert.match(locked, /<button[^>]*data-action="export-markdown"[^>]*disabled/);
  for (const action of ["watch-policy", "stop-watching", "check-policies", "save-baseline", "reset-observation"]) {
    assert.match(locked, new RegExp(`<button[^>]*data-action="${action}"[^>]*disabled`), action);
  }
  assert.match(locked, /<select[^>]*data-action="language"[^>]*disabled/);
  // Pasting needs no stored data.
  assert.doesNotMatch(locked, /<button[^>]*data-action="paste"[^>]*disabled/);
});

test("every string the popup view shows exists in Korean and English", async () => {
  const policyText = [
    "Privacy Policy. We collect your name, email address and device information to run the service.",
    "We use your browsing activity to show you personalized advertising and interest-based ads.",
    "We may sell personal information to data brokers.",
    "You can access, correct or delete your personal information by contacting privacy@example.com.",
    "We keep account data for 30 days after you close your account."
  ].join(" ");
  const keyPattern = /\b(?:verdict|behavior|summary|menu|actions|area|popup|consent)[A-Za-z]*_[A-Za-z_]+\b|\bconsent[A-Z][A-Za-z]+\b|\b(?:verdictPending|actionsTitle|summaryNoTrackers|summaryNoConcerns|evidenceLabel|meaningLabel|adviceLabel)\b/;
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    const policy = analyzePolicy(policyText, { title: "Privacy Policy" });
    assert.equal(policy.ok, true);
    const verdict = buildVerdict({
      behavior: {
        level: "high",
        jurisdiction: "optin",
        facts: { adVendors: ["Meta Pixel"], analyticsVendors: ["Google Analytics"], replayVendors: ["Hotjar"], cookieCount: 3, trackingCookieCount: 1 },
        findings: [
          { id: "many_ad_vendors", severity: "high", params: { count: 4, vendors: ["A", "B", "C", "D"] }, evidence: ["a.example"] },
          { id: "session_replay", severity: "medium", params: { count: 1, vendors: ["Hotjar"] }, evidence: ["hotjar.com"] }
        ],
        consent: { present: true, cmp: null, rejectAvailable: true, choice: "earlier" }
      },
      policy: { ...policy, truncated: true },
      terms: { state: "unreadable", url: "https://example.com/terms", code: "REDIRECTED" },
      policyText
    });
    const html = [
      renderVerdict(verdict, { t: realT, tA: analyzerText }),
      ...verdict.areas.map((area) => renderArea(area, { t: realT, tA: analyzerText, expanded: true })),
      renderArea({ id: "terms", level: "unknown", state: "loading", facts: [], findings: [], positives: [] }, { t: realT, tA: analyzerText }),
      renderArea({ id: "terms", level: "unknown", state: "not_policy", facts: [], findings: [], positives: [] }, { t: realT, tA: analyzerText }),
      renderArea({ id: "behavior", level: "unknown", state: "not_found", observationOff: true, facts: [], findings: [], positives: [] }, { t: realT, tA: analyzerText }),
      ...["FETCH_FAILED", "TOO_LITTLE_TEXT", "NOT_POLICY", "STALE_PAGE"].map((code) =>
        renderArea({ id: "policy", level: "unknown", state: "unreadable", url: "https://example.com/p", code, facts: [], findings: [], positives: [] }, { t: realT, tA: analyzerText })
      ),
      renderVerdict({ overall: { level: "low", areaId: "behavior", findingId: null }, areas: [], actions: [] }, { t: realT, tA: analyzerText }),
      renderVerdict({ overall: { level: "unknown", areaId: null, findingId: null }, areas: [], actions: [] }, { t: realT, tA: analyzerText }),
      renderActions(verdict, { t: realT }),
      renderActions({ ...verdict, actions: [{ id: "nothing_needed", params: {} }] }, { t: realT }),
      renderMoreMenu({ t: realT, canWatchPolicy: false, canExport: true, storageAvailable: true, locale: "auto" }),
      ...consentBlockVariants().map((state) => renderConsentChoices(state, { t: realT }))
    ].join("\n");
    assert.doesNotMatch(html, keyPattern, `${locale}: a raw message key is shown`);
    assert.doesNotMatch(html, /tA:|undefined|\[object Object\]/);
    if (locale === "en") {
      // Vendor names and URLs are Latin, so any Hangul is a missing English string.
      assert.doesNotMatch(html.replace(/<option value="ko"[^<]*<\/option>/, ""), /[가-힣]/, "en: Korean text leaked");
    }
  }
  await setLocalePreference("auto");
});

// The words the user said nobody would understand, formal 합니다체, and
// pointers to controls the popup no longer has.
const BANNED_KO = /관찰|정합도|origin|DOM|메타데이터|스냅샷|컴패니언|오버레이|상시|감시|스크립트|리포트|URL|fragment|다시 실행|현재 페이지 분석|쿠키 분석|붙여넣기 분석|메뉴 (?:접기|열기)|기준 저장/i;
const FORMAL_KO = /습니다|입니다|합니다|됩니다|십시오/;
const BANNED_EN = /observ|\borigin\b|\bDOM\b|metadata|snapshot|companion|overlay|monitoring|\bscript\b|fragment|query parameter|run (?:it|the analysis) again|\banalys(?:e|ed|es|ing)\b|personalis|recognis|licence|cookie analysis/i;

function visibleText(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// Every analyzer finding and good point the popup can show, by id, read from
// the analyzer's text tables.
const analyzerSource = await readFile(new URL("../src/analyzerText.js", import.meta.url), "utf8");
function analyzerBlockIds(name, pattern) {
  const start = analyzerSource.indexOf(`    ${name}: {`);
  const end = analyzerSource.indexOf("\n    },", start);
  return [...analyzerSource.slice(start, end).matchAll(pattern)].map((match) => match[1]);
}
const RISK_IDS = analyzerBlockIds("riskRuleTexts", /^      ([a-z_]+): \{/gm);
const POSITIVE_IDS = analyzerBlockIds("positiveRuleTitles", /^      ([a-z_]+):/gm);

// Every state the cookie choices block can show.
function consentBlockVariants() {
  const banner = [
    { kind: "reject_all", optionId: "opt-1", label: "Reject all" },
    { kind: "necessary_only", optionId: "opt-2", label: "Necessary only" },
    { kind: "accept_all", optionId: "opt-3", label: "Accept all" }
  ];
  const platform = [
    { kind: "reject_all", platform: "cookiebot" },
    { kind: "accept_all", platform: "cookiebot" }
  ];
  const base = { source: "banner", current: "none", options: banner, settingsLink: null, platform: null, busy: false, notice: null };
  return [
    ...["none", "rejected", "necessary_only", "accepted", "earlier", "unknown"].map((current) => ({ ...base, current })),
    { ...base, source: "platform", platform: "cookiebot", options: platform },
    { ...base, source: "settings_link", options: [], settingsLink: { id: "link-1", label: "Cookie settings" } },
    { ...base, source: "none", options: [] },
    { ...base, source: "none", options: [], adCookieHint: true },
    { ...base, source: "none", options: [], current: "rejected" },
    ...["reject_all", "necessary_only", "accept_all"].map((kind) => ({ ...base, notice: { id: "applied", kind } })),
    ...["apply_failed", "settings_opened", "settings_failed", "settings_navigates"].map((id) => ({ ...base, notice: { id } }))
  ];
}

function everyMainScreen() {
  const behaviorFindings = [
    { id: "tracking_after_reject", severity: "high", params: { count: 1, vendors: ["Meta Pixel"], cookieCount: 1 }, evidence: ["connect.facebook.net"] },
    { id: "tracking_after_reject", severity: "high", params: { count: 0, vendors: [], cookieCount: 2 }, evidence: [] },
    { id: "ads_before_choice_optin", severity: "high", params: { count: 2, vendors: ["Criteo", "Taboola"] }, evidence: ["criteo.com"] },
    { id: "no_reject_option_optin", severity: "high", params: { count: 0, vendors: [] }, evidence: [] },
    { id: "many_ad_vendors", severity: "high", params: { count: 5, vendors: ["A", "B", "C", "D", "E"] }, evidence: ["a.example"] },
    { id: "ad_vendors", severity: "medium", params: { count: 1, vendors: ["Kakao Pixel"] }, evidence: ["kakao.com"] },
    { id: "session_replay", severity: "medium", params: { count: 1, vendors: ["Hotjar"] }, evidence: ["hotjar.com"] }
  ];
  const behavior = (jurisdiction) => ({
    id: "behavior",
    level: "high",
    state: "ready",
    jurisdiction,
    findings: behaviorFindings,
    positives: [],
    facts: [
      { key: "behaviorFact_cookies", params: { total: 9, tracking: 2 } },
      { key: "adVendors", params: { vendors: ["Criteo"] } },
      { key: "analyticsVendors", params: { vendors: ["Google Analytics"] } },
      { key: "replayVendors", params: { vendors: ["Hotjar"] } },
      { key: "behaviorConsent_choice_earlier" },
      { key: "behaviorFact_noRefusalOption" },
      { key: "baselineDelta", params: { requests: 3, cookies: 1 } }
    ]
  });
  const documentFindings = RISK_IDS.map((id) => ({
    id,
    severity: "medium",
    params: {},
    title: analyzerText(`riskRuleTexts.${id}.title`),
    detail: analyzerText(`riskRuleTexts.${id}.detail`),
    advice: [analyzerText(`riskRuleTexts.${id}.advice`), analyzerText(`riskRuleTexts.${id}.adviceOptOut`)].filter(Boolean).join(" "),
    evidence: "We show ads based on your activity."
  }));
  documentFindings.push({ id: "contacted_ad_vendor_unnamed", severity: "medium", params: { unnamed: ["Criteo"] }, evidence: "" });
  const documentArea = (id) => ({
    id,
    level: "medium",
    state: "ready",
    url: "https://example.com/doc",
    findings: documentFindings,
    positives: POSITIVE_IDS.map((positive) => ({ id: positive, title: analyzerText(`positiveRuleTitles.${positive}`) })),
    facts: [
      { key: "dataCategories", params: { count: 4, sensitive: 1 } },
      { key: "analysisTruncated" },
      { key: "policyNamesVendors", params: { named: ["Meta Pixel"], unnamed: ["Criteo"] } }
    ]
  });
  const notReady = [
    { id: "behavior", state: "loading" },
    { id: "behavior", state: "not_found" },
    { id: "behavior", state: "not_found", observationOff: true },
    { id: "policy", state: "loading" },
    { id: "policy", state: "not_found" },
    { id: "terms", state: "not_policy" },
    ...["REDIRECTED", "OTHER_SITE", "TOO_LITTLE_TEXT", "NOT_POLICY", "FETCH_FAILED", "STALE_PAGE", "INVALID_URL"].map((code) => ({
      id: "policy",
      state: "unreadable",
      url: "https://example.com/doc",
      code
    }))
  ].map((area) => ({ level: "unknown", facts: [], findings: [], positives: [], ...area }));
  const areas = [
    ...["optin", "kr", "other"].map(behavior),
    { ...behavior("kr"), adCookiesBlockable: true },
    documentArea("policy"),
    documentArea("terms"),
    ...notReady
  ];
  const view = { t: realT, tA: analyzerText };
  const verdicts = [
    ...behaviorFindings.map((finding) => ({ overall: { level: "high", areaId: "behavior", findingId: finding.id }, areas })),
    ...documentFindings.map((finding) => ({ overall: { level: "medium", areaId: "policy", findingId: finding.id }, areas })),
    { overall: { level: "low", areaId: "behavior", findingId: null }, areas },
    { overall: { level: "unknown", areaId: null, findingId: null }, areas: [] }
  ].map((verdict) => ({
    ...verdict,
    actions: ["reject_in_banner", "block_ad_cookies", "block_third_party_cookies", "turn_off_personalized_ads", "read_terms_clause", "nothing_needed"].map((id) => ({ id, params: {} }))
  }));
  return [
    ...verdicts.map((verdict) => renderVerdict(verdict, view)),
    renderActions(verdicts[0], view),
    ...[
      { busy: true },
      { blocked: true, companies: 3 },
      ...["needs_permission", "nothing", "failed", "undo_failed"].map((notice) => ({ notice }))
    ].map((cookieBlock) => renderActions(verdicts[0], { ...view, cookieBlock })),
    ...areas.flatMap((area) => [renderArea(area, { ...view, expanded: false }), renderArea(area, { ...view, expanded: true })]),
    ...consentBlockVariants().map((state) => renderConsentChoices(state, view)),
    renderLoading(view),
    ...[
      ["verdictUnsupported_title", "verdictUnsupported_detail"],
      ["verdictPageChanged_title", "popupError_pageChanged"],
      ...["popupError_noTab", "popupError_scriptUnavailable", "popupError_noResponse", "popupError_readFailed"].map((key) => ["verdictReadFailed_title", key])
    ].map(([title, detail]) => renderMessage({ title: realT(title), detail: realT(detail) })),
    ...[true, false].flatMap((stored) =>
      [true, false].map((canWatchPolicy) =>
        renderMoreMenu({ t: realT, canWatchPolicy, canExport: true, storageAvailable: stored, locale: "auto" })
      )
    )
  ].map(visibleText);
}

test("the main screen speaks plainly: no jargon, no 합니다체, no removed controls, in both languages", async () => {
  assert.ok(RISK_IDS.length >= 15 && POSITIVE_IDS.length >= 5, "analyzer ids should be parsed");
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const text of everyMainScreen()) {
      if (locale === "ko") {
        assert.doesNotMatch(text, BANNED_KO, `ko jargon: ${text}`);
        assert.doesNotMatch(text, FORMAL_KO, `ko formal tone: ${text}`);
      } else {
        assert.doesNotMatch(text, BANNED_EN, `en jargon: ${text}`);
        assert.doesNotMatch(text, /[가-힣]/, `en shows Korean: ${text}`);
      }
    }
  }
  await setLocalePreference("auto");
});

test("a first-party-only visit shows that fact in the behavior details", () => {
  const html = renderArea(
    behaviorArea({ level: "low", findings: [], facts: [{ key: "behaviorFact_firstPartyOnly", params: {} }] }),
    { t, tA, expanded: true }
  );
  assert.match(html, /behaviorFact_firstPartyOnly\|/);
});

// --- The mascot on the verdict card (design: mascot brand) ------------------

function mascotTag(html) {
  return /<span class="verdict-mascot[^"]*"[^>]*><\/span>/.exec(html)?.[0] || "";
}

test("the verdict card shows the mascot for its level, beside the level word, hidden from screen readers", () => {
  for (const level of ["low", "medium", "high", "unknown"]) {
    const verdict = verdictOf(level === "unknown" ? [] : [behaviorArea({ level })], { level, areaId: level === "unknown" ? null : "behavior", findingId: null });
    const html = renderVerdict(verdict, { t, tA });
    const mascot = mascotTag(html);
    assert.equal(mascot, `<span class="verdict-mascot mascot-${level}" data-mascot="${level}" aria-hidden="true"></span>`, level);
    assert.equal(verdictMascotState(verdict), level);
    // The mascot comes first, then the level word and the sentence, which
    // stay the card's readable content.
    assert.ok(html.indexOf("verdict-mascot") < html.indexOf("level-word"), level);
    assert.match(html, /class="verdict-body"/);
    assert.match(html, new RegExp(`verdictLevel_${level}\\|`));
  }
  // Anything else is "unknown": no class or file name comes from the input.
  for (const level of ["critical", "<img>", undefined]) {
    const verdict = verdictOf([], { level, areaId: null, findingId: null });
    assert.equal(verdictMascotState(verdict), "unknown");
    assert.match(mascotTag(renderVerdict(verdict, { t, tA })), /mascot-unknown/);
  }
  assert.equal(verdictMascotState(null), "unknown");
});

test("the loading card shows the analyzing mascot and a message card the unknown one", () => {
  assert.equal(mascotTag(renderLoading({ t })), '<span class="verdict-mascot mascot-analyzing" data-mascot="analyzing" aria-hidden="true"></span>');
  assert.equal(mascotTag(renderMessage({ title: "x", detail: "y" })), '<span class="verdict-mascot mascot-unknown" data-mascot="unknown" aria-hidden="true"></span>');
});

test("a card re-rendered with the same mascot asks it not to play again", () => {
  const verdict = verdictOf([behaviorArea({ level: "high" })], { level: "high", areaId: "behavior", findingId: null });
  assert.match(mascotTag(renderVerdict(verdict, { t, tA, mascotSettled: true })), /class="verdict-mascot mascot-high is-settled"/);
  assert.doesNotMatch(mascotTag(renderVerdict(verdict, { t, tA, mascotSettled: false })), /is-settled/);
  assert.match(mascotTag(renderLoading({ t, mascotSettled: true })), /mascot-analyzing is-settled/);
  assert.match(mascotTag(renderMessage({ title: "x", mascotSettled: true })), /mascot-unknown is-settled/);
});

test("the popup CSS plays each sprite once in ten steps and holds the last frame, still under reduced motion", async () => {
  const css = await readFile(new URL("../src/popup.css", import.meta.url), "utf8");
  const rule = (selector) => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] || "";
  const mascot = rule(".verdict-mascot");
  assert.match(mascot, /width:\s*96px/);
  assert.match(mascot, /height:\s*96px/);
  assert.match(mascot, /background-size:\s*auto 96px/);
  assert.match(mascot, /animation:\s*mascot-play 1s steps\(10, jump-none\) forwards/);
  for (const state of ["analyzing", "low", "medium", "high", "unknown"]) {
    assert.match(rule(`.mascot-${state}`), new RegExp(`background-image:\\s*url\\("\\./brand/popup/${state}\\.webp"\\)`), state);
  }
  // The sprite slides from the first to the last frame.
  assert.match(css, /@keyframes mascot-play\s*\{\s*from\s*\{\s*background-position:\s*0 0;\s*\}\s*to\s*\{\s*background-position:\s*100% 0;\s*\}\s*\}/);
  // unknown is one frame; a settled card and reduced motion show the last frame.
  assert.match(rule(".verdict-mascot.mascot-unknown"), /animation:\s*none/);
  assert.match(rule(".verdict-mascot.is-settled"), /animation:\s*none/);
  assert.match(rule(".verdict-mascot.is-settled"), /background-position:\s*100% 0/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.verdict-mascot\s*\{[^}]*animation:\s*none[^}]*background-position:\s*100% 0/);
});

test("the cookie choice block says unveily refused for the user only when the choice was automatic", async () => {
  const state = { source: "banner", current: "rejected", options: [], settingsLink: null };
  assert.doesNotMatch(renderConsentChoices(state, { t }), /consentAppliedAuto/);
  assert.doesNotMatch(renderConsentChoices({ ...state, via: "unveily" }, { t }), /consentAppliedAuto/);
  assert.match(renderConsentChoices({ ...state, via: "auto" }, { t }), /consentAppliedAuto\|/);
  await setLocalePreference("ko");
  assert.equal(realT("consentAppliedAuto"), "unveily가 자동으로 거절했어요");
  assert.match(renderConsentChoices({ ...state, via: "auto" }, { t: realT }), /unveily가 자동으로 거절했어요/);
  await setLocalePreference("en");
  assert.doesNotMatch(realT("consentAppliedAuto"), /[가-힣]/);
  await setLocalePreference("auto");
});
