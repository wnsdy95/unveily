import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [readme, privacy, security, contributing, manualTesting, storeGuide] = await Promise.all(
  ["README.md", "PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md", "MANUAL_TESTING.md", "docs/store/README.md"].map((file) =>
    readFile(new URL(`../${file}`, import.meta.url), "utf8")
  )
);
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

test("documents policy monitoring network and scheduling boundaries", () => {
  for (const document of [readme, privacy, security]) {
    assert.match(document, /six-hour|six hours/);
    assert.match(document, /no-store/);
    assert.match(document, /IP address/);
    assert.match(document, /user-agent/);
    assert.match(document, /50/);
    assert.match(document, /best-effort/);
  }
  assert.match(manualTesting, /always-visible nearby disclosure/);
  assert.match(manualTesting, /at most once every six hours/);
  assert.match(manualTesting, /“Check changes” may contact it sooner/);
  assert.match(manualTesting, /deleting the saved policy stops monitoring that URL/);
});

test("documents request-body non-collection and the local storage boundary", () => {
  for (const document of [readme, privacy, security]) {
    assert.match(document, /does not (?:ask Chrome for|request Chrome's).*request-body view/i);
    assert.match(document, /raw upload bytes/);
    assert.match(document, /not (?:an )?(?:end-to-end encrypted|encrypted vault)/);
  }
  assert.match(privacy, /one-shot alarm/);
  assert.match(privacy, /logical expiry/);
});

test("documents fail-closed local storage isolation for every extension entry point", () => {
  for (const document of [privacy, security]) {
    assert.match(document, /service worker/);
    assert.match(document, /popup/);
    assert.match(document, /options page/);
    assert.match(document, /before (?:its|their) first local read or write/);
    assert.match(document, /observation paused|observation remains paused/);
  }
  assert.match(manualTesting, /Trusted local-storage isolation failure/);
  assert.match(manualTesting, /setAccessLevel\(\{ accessLevel: "TRUSTED_CONTEXTS" \}\)/);
  assert.match(manualTesting, /zero local reads and writes/);
  assert.match(manualTesting, /persistent isolation warning/);
});

test("documents the verdict-first popup and that the old analysis modes and scores are gone", () => {
  for (const document of [readme, privacy, storeGuide]) {
    assert.match(document, /low, caution, high|Low, Caution, High|낮음, 주의, 높음/);
    assert.match(document, /not enough information|Not enough information|판단 보류/);
  }
  assert.match(readme, /verdict-first popup/);
  assert.match(readme, /⋯ menu/);
  assert.match(readme, /welcome page/);
  assert.match(privacy, /No score|no score|Nothing in this document is shown as a score/);
  assert.match(privacy, /language chosen in unveily, except Chrome's own extensions page/);
  for (const document of [privacy, security, manualTesting]) {
    assert.doesNotMatch(document, /web-analysis mode|analysis-mode preference|Select cookie analysis|current-page or cookie analysis/);
    assert.doesNotMatch(document, /green at 0|role="meter"|0, 25, 50, 75, and 100|0–100 score or/);
  }
  assert.doesNotMatch(readme, /last selected current-page or cookie analysis mode|continuous green/);
  assert.match(security, /earlier page-or-cookie mode and its message types were removed/);
});

test("documents the site-document fetch and its limits wherever fetching is disclosed", () => {
  for (const document of [readme, privacy, security]) {
    assert.match(document, /30 minutes/);
    assert.match(document, /redirect/);
    assert.match(document, /no cookies|omit cookies|without cookies|carry no cookies|omits? (?:browser )?(?:cookies|credentials)/i);
    assert.match(document, /https/i);
  }
  assert.match(privacy, /fetches each one once/);
  assert.match(privacy, /open the page in a tab/);
  assert.match(privacy, /nip\.io/);
  assert.match(readme, /nip\.io/);
  assert.match(privacy, /`changedThisSession`/);
  for (const name of ["euconsent-v2", "OptanonAlertBoxClosed", "CookieConsent", "didomi_token", "notice_preferences", "notice_gdpr_prefs"]) {
    assert.match(privacy, new RegExp(name));
  }
  assert.match(privacy, /names only|only by name|by name, and only by name/);
  for (const document of [privacy, security, readme]) {
    assert.match(document, /sister domain/);
  }
  assert.match(security, /OTHER_SITE/);
  assert.match(privacy, /only when you open it yourself/);
  assert.match(storeGuide, /only opened by the user/);
  assert.match(storeGuide, /다른 사이트에 있는 문서는 직접 열 수 있게/);
  assert.match(manualTesting, /another registrable domain/);
  assert.match(manualTesting, /The site's own privacy policy and terms \(popup fetch\)/);
  assert.match(manualTesting, /welcome page opens once/);
});

test("the store listing describes the new flow in both languages and keeps the operator paragraph and permissions", () => {
  assert.match(storeGuide, /Click the unveily icon on any site and the answer appears right away/);
  assert.match(storeGuide, /사이트에서 unveily 아이콘을 누르면 바로 답이 나와요/);
  assert.match(storeGuide, /30 minutes/);
  assert.match(storeGuide, /30분/);
  assert.match(storeGuide, /https:\/\/unveily-audit-trial\.onrender\.com\/\?hl=en/);
  assert.match(storeGuide, /Run a website\?/);
  assert.match(storeGuide, /사이트를 운영하신다면/);
  assert.match(storeGuide, /Release checklist/);
  assert.match(storeGuide, /gh api markdown/);
  for (const permission of [...manifest.permissions, ...(manifest.optional_permissions || [])]) {
    assert.ok(storeGuide.includes(`\`${permission}\``), `store guide justifies ${permission}`);
  }
});

test("keeps the manifest and package versions together", () => {
  assert.equal(manifest.version, packageJson.version);
  assert.equal(manifest.version, "0.2.0");
});

test("documents page-text editing-area exclusions and first-run disclosure", () => {
  for (const document of [readme, privacy, security]) {
    assert.match(document, /editable|editing|user-input/);
    assert.match(document, /form controls|form metadata/);
  }
  assert.match(manualTesting, /textarea/);
  assert.match(manualTesting, /contenteditable/);
  assert.match(manualTesting, /policy-like excerpt reaches the service worker/);
  assert.match(manualTesting, /not stored in observation history or sent remotely/);
});

test("documents hidden-tab DOM idling without overstating the observation pause", () => {
  for (const document of [readme, privacy, security]) {
    assert.match(document, /hidden/i);
    assert.match(document, /disconnect/i);
    assert.match(document, /request\/cookie|request.*cookie/i);
  }
  assert.match(manualTesting, /hidden-tab automatic DOM observer\/timer suspension/);
});

test("documents the opt-in display-only companion overlay and its non-verdict semantics", () => {
  for (const document of [readme, privacy, security]) {
    assert.match(document, /companion overlay|companion-overlay/i);
    assert.match(document, /explicit opt-in|explicitly enable|explicitly enables/i);
    assert.match(document, /display-only/i);
    assert.match(document, /toolbar badge.{0,80}authoritative|authoritative.{0,80}toolbar badge/is);
    assert.match(document, /detect|observable/i);
    assert.match(document, /remove/i);
    assert.match(document, /hide/i);
    assert.match(document, /cover/i);
    assert.match(document, /spoof|imitate/i);
    assert.doesNotMatch(document, /side-panel|side panel/i);
  }
  assert.match(privacy, /most recent analysis of that page/);
  assert.match(privacy, /does not mean the page is safe/);
  assert.match(privacy, /OK for low, ! for caution, !! for high and \? for not enough information/);
  assert.match(privacy, /companionOverlayEnabled/);
  assert.match(privacy, /chrome\.storage\.local/);
  assert.match(privacy, /document-bound companion messaging path/);
  assert.match(security, /never a URL, title, label/);
  assert.match(security, /current top-level `documentId`/);
  assert.match(security, /worker generation.{0,120}per-worker revision/is);
  assert.match(security, /without relying on the wall clock/);
  assert.match(security, /no .*unbounded reinsertion loop/);
  assert.doesNotMatch(security, /runtime port/i);
  assert.match(manualTesting, /OK for low, ! for caution, !! for high, \? for not enough information/);
  assert.match(manualTesting, /older-generation state is rejected/);
  assert.match(manualTesting, /startup broadcast removes the host/);
});

test("documents the automated Chrome companion-overlay E2E and remaining manual release matrix", () => {
  assert.match(readme, /\[MANUAL_TESTING\.md\]\(MANUAL_TESTING\.md\)/);
  assert.match(contributing, /\[MANUAL_TESTING\.md\]\(MANUAL_TESTING\.md\)/);
  for (const document of [readme, contributing, manualTesting]) {
    assert.match(document, /npm run test:e2e:chrome/);
    assert.match(document, /clean temporary profile/);
    assert.match(document, /controlled localhost fixture/);
    assert.match(document, /manual|does not automate|not automate/i);
  }
  assert.equal(packageJson.scripts["test:e2e:chrome"], "node scripts/e2e-companion.mjs");
  for (const heading of [
    "Installation, permissions, and first-run disclosure",
    "Observation, pause, and exclusions",
    "Trusted local-storage isolation failure",
    "Navigation and document isolation",
    "Cookies and consent timing",
    "Manifest V3 restart, persistence, and expiry",
    "Saved-policy fetch and alarm behavior",
    "Report and export redaction",
    "Companion overlay"
  ]) {
    assert.match(manualTesting, new RegExp(heading));
  }
  assert.doesNotMatch(readme, /IP country code is provided by a trusted caller or user setting/);
});

test("keeps the Chrome 140 storage-isolation baseline consistent across release docs", () => {
  for (const document of [readme, security, contributing, manualTesting]) {
    assert.match(document, /Chrome 140/);
  }
});

test("documents reproducible allowlisted release packaging without treating it as a store release", () => {
  for (const document of [readme, contributing, manualTesting]) {
    assert.match(document, /npm run package:extension/);
    assert.match(document, /npm run test:package/);
    assert.match(document, /allowlist/i);
  }
  assert.match(readme, /fixed ZIP metadata/);
  assert.match(readme, /not yet a reviewed or published store release/);
  assert.match(manualTesting, /Extract the generated `dist\/unveily-<version>\.zip`/);
});

// R38 (final review): the docs describe today's findings, where custom vendor
// rules are managed, and the sister domains in the store's own words.
test("the README lists today's privacy and terms findings, not the old rule list", () => {
  const section = readme.slice(readme.indexOf("**Reads each document on its own scale.**"), readme.indexOf("**Judges what the site does.**"));
  assert.ok(section.length > 100, "the README describes how documents are read");
  assert.doesNotMatch(section, /broad third-party sharing|overseas transfer, arbitration, liability limits/);
  for (const finding of [
    /sells? (?:your )?personal data|selling personal data/i,
    /data brokers/,
    /biometric/,
    /indefinitely/,
    /without notice/,
    /personali[sz]ed ads/,
    /AI/,
    /class-action waiver/,
    /company's (?:seat|home court)/,
    /forfeit/,
    /liability/,
    /licen[cs]e/
  ]) {
    assert.match(section, finding);
  }
  assert.match(section, /not counted as risks|never count as risks|are not risks/);
});

test("privacy controls say custom vendor rules are managed in settings under Advanced", () => {
  const section = privacy.slice(privacy.indexOf("## User controls"), privacy.indexOf("## Remote features"));
  assert.match(section, /settings[^.]*Advanced[^.]*custom vendor rules|custom vendor rules[^.]*settings[^.]*Advanced/i);
  assert.doesNotMatch(section, /⋯ menu[^.]*custom vendor rules/);
  assert.match(section, /stop watching/i);
});

test("the store guide's host-permission and data-usage text name the sister domains", () => {
  const hostRow = storeGuide.split("\n").find((line) => line.startsWith("| Host permissions"));
  assert.ok(hostRow, "the store guide justifies host permissions");
  assert.doesNotMatch(hostRow, /their own hosts/);
  assert.match(hostRow, /own domain or a listed sister domain/);
  const dataUsage = storeGuide.split("\n").find((line) => line.startsWith("**Data usage.**"));
  assert.doesNotMatch(dataUsage, /go to that site and/);
  assert.match(dataUsage, /own domain or a listed sister domain/);
});

// Final review: what the privacy policy and the store kit promise about
// cookie blocking, the permission and the discovery budget.
test("the privacy policy names the protected domains, the release control and the 60-second pending press", () => {
  const blocking = privacy.split("\n").find((line) => line.startsWith("**Ad-cookie blocking.**"));
  assert.ok(blocking);
  assert.match(blocking, /fixed list of login, payment, captcha and CDN domains/);
  assert.match(blocking, /daum\.net/);
  assert.match(blocking, /Facebook login button, may stop working/);
  assert.match(blocking, /undoing the site brings them back/);
  assert.match(blocking, /custom company rules/);
  assert.match(blocking, /"Release permission"/);
  assert.doesNotMatch(blocking, /extensions page|withdraw/);
  const session = privacy.split("\n").find((line) => line.startsWith("`chrome.storage.session` is used"));
  assert.match(session, /60 seconds/);
  assert.doesNotMatch(privacy, /Usercentrics/);
  const discovery = privacy.split("\n").find((line) => line.startsWith("**Document discovery"));
  assert.match(discovery, /up to 21 requests per site address, at most once per 30 minutes/);
  assert.doesNotMatch(discovery, /\b15 requests/);
  assert.match(discovery, /about 20 seconds/);
  assert.match(discovery, /per site address \(host\)/);
});

test("the store kit states the discovery budget as up to 21 requests per site address, at most once per 30 minutes", () => {
  const hostRow = storeGuide.split("\n").find((line) => line.startsWith("| Host permissions"));
  const dataUsage = storeGuide.split("\n").find((line) => line.startsWith("**Data usage.**"));
  for (const text of [hostRow, dataUsage]) {
    assert.match(text, /up to 21 requests per site address, at most once per 30 minutes/);
    assert.doesNotMatch(text, /a few requests|at most a few/);
  }
  assert.match(storeGuide, /사이트 주소당 최대 21번, 30분에 한 번까지/);
  assert.match(storeGuide, /up to 21 requests per site address, at most once per 30 minutes\), and re-checking/);
  assert.doesNotMatch(storeGuide, /\b15 (?:requests )?per site|최대 15번/);
  assert.doesNotMatch(storeGuide, /사이트당 몇 번뿐/);
  assert.match(storeGuide, /"Release permission" button lifts every block/);
});
