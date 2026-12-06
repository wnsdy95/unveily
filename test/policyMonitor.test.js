import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import {
  buildPolicyChangeDedupeKey,
  buildPolicyChangeNotification,
  extractPolicyDocumentFromHtml,
  extractPolicyTextFromHtml,
  shouldNotifyPolicyChange
} from "../src/policyMonitor.js";
import { normalizePolicyText } from "../src/policySnapshots.js";
import { policySectionTitle, riskTitle } from "../src/analyzer.js";

test("extracts readable policy text from html", () => {
  const text = extractPolicyTextFromHtml(`
    <html>
      <head><style>.x{}</style><script>track()</script></head>
      <body><main><h1>Privacy Policy</h1><p>We collect email &amp; cookies.</p></main></body>
    </html>
  `);

  assert.equal(text, "Privacy Policy We collect email & cookies.");
});

test("prefers the main policy region and decodes numeric entities", () => {
  const text = extractPolicyTextFromHtml(`
    <html><body>
      <nav>Unrelated navigation and marketing</nav>
      <main><h1>Privacy &#38; Cookies</h1><p>Retention is 30&nbsp;days.</p></main>
      <footer>Unrelated footer</footer>
    </body></html>
  `);

  assert.equal(text, "Privacy & Cookies Retention is 30 days.");
});

test("matches rendered DOM text for common entities and ignores statically hidden policy text", () => {
  const extracted = extractPolicyTextFromHtml(`
    <main>
      <p>Privacy &mdash; we call this &ldquo;clear notice&rdquo;&hellip;</p>
      <aside hidden>We secretly sell everything.</aside>
      <div aria-hidden="true">Hidden tracking copy</div>
      <div style="display: none">Invisible retention copy</div>
    </main>
  `);

  assert.equal(extracted, normalizePolicyText("Privacy — we call this “clear notice”…"));
  assert.doesNotMatch(extracted, /secretly|tracking|retention/i);
});

test("skips non-rendered element subtrees while retaining the readable semantic region", () => {
  const extracted = extractPolicyTextFromHtml(`
    <body>
      <script>secretScript()</script>
      <style>.secret { display: block }</style>
      <noscript>secret noscript fallback</noscript>
      <template><main>secret template policy</main></template>
      <svg><text>secret vector label</text></svg>
      <article>Visible policy &copy; 2026</article>
    </body>
  `);

  assert.equal(extracted, "Visible policy © 2026");
  assert.doesNotMatch(extracted, /secret/i);
});

test("treats self-closing syntax on non-void HTML elements as an opening tag", () => {
  const scriptText = extractPolicyTextFromHtml("<main>Visible<script/>SECRET</main>");
  const hiddenText = extractPolicyTextFromHtml("<main>Visible<div hidden/>HIDDEN</main>");

  assert.equal(scriptText, "Visible");
  assert.equal(hiddenText, "Visible");
});

test("handles a megabyte of malformed hidden semantic tags with bounded work", () => {
  const malformedTag = "<main hidden>secret-policy-value ";
  const malformedHtml = malformedTag.repeat(Math.ceil((1024 * 1024) / malformedTag.length));
  const startedAt = performance.now();
  const extracted = extractPolicyTextFromHtml(malformedHtml);
  const elapsedMilliseconds = performance.now() - startedAt;

  assert.equal(extracted, "");
  assert.ok(elapsedMilliseconds < 5_000, `malformed HTML scan took ${elapsedMilliseconds.toFixed(0)}ms`);
});

test("caps extracted output from a megabyte-scale malformed main region", () => {
  const malformedHtml = `<main>${"visible policy text ".repeat(70_000)}`;
  const extracted = extractPolicyTextFromHtml(malformedHtml);

  assert.match(extracted, /^visible policy text/);
  assert.ok(extracted.length <= 256 * 1024);
});

// Ruling R14: the analyzer needs the document's own name to tell a privacy
// policy from terms, so a fetched page reports its <title> or first heading.
test("a fetched document reports its title, or the first heading that names it", () => {
  const titled = `<html><head><title>Privacy Policy | Example</title></head>
    <body><main><h1>Our privacy policy</h1><p>We collect email &amp; cookies.</p></main></body></html>`;
  assert.deepEqual(extractPolicyDocumentFromHtml(titled), {
    text: extractPolicyTextFromHtml(titled),
    title: "Privacy Policy | Example"
  });

  const brandTitle = `<title>Kakao</title><body><header><h1>Kakao</h1></header>
    <main><h2>카카오 개인정보 처리방침</h2><p>카카오는 이용자의 개인정보를 소중히 다룹니다.</p></main></body>`;
  assert.equal(extractPolicyDocumentFromHtml(brandTitle).title, "카카오 개인정보 처리방침");

  const brandOnly = `<title>Kakao</title><body><h1>Kakao</h1><p>Welcome.</p></body>`;
  assert.equal(extractPolicyDocumentFromHtml(brandOnly).title, "Kakao");

  const untitled = `<body><svg><title>Logo</title></svg><h1 hidden>Hidden heading</h1>
    <script>document.title = "x"</script><h1>Terms &amp; Conditions</h1><p>These terms apply.</p></body>`;
  assert.equal(extractPolicyDocumentFromHtml(untitled).title, "Terms & Conditions");

  assert.equal(extractPolicyDocumentFromHtml("<p>No names here.</p>").title, "");
  assert.equal(extractPolicyDocumentFromHtml("").title, "");
  assert.equal(extractPolicyDocumentFromHtml(`<title>  ${"T".repeat(5_000)}  </title>`).title.length, 512);
  assert.equal(
    extractPolicyDocumentFromHtml("<title>First</title><title>Second</title><p>Body.</p>").title,
    "First"
  );
});

test("title extraction stays bounded on a megabyte of headings", () => {
  const html = `<title>${"x".repeat(300_000)}</title>${"<h2>Section</h2>".repeat(50_000)}`;
  const started = performance.now();
  const { title } = extractPolicyDocumentFromHtml(html);
  assert.ok(performance.now() - started < 2_000);
  assert.ok(title.length <= 512);
});

test("notifies only important policy changes", () => {
  assert.equal(
    shouldNotifyPolicyChange({
      hasPrevious: true,
      changed: true,
      sectionChanges: [{ id: "third_party", label: "제3자 제공", changeType: "modified" }],
      riskChanges: { added: [] }
    }),
    true
  );

  assert.equal(
    shouldNotifyPolicyChange({
      hasPrevious: true,
      changed: true,
      sectionChanges: [{ id: "purpose", label: "수집 목적", changeType: "modified" }],
      riskChanges: { added: [] }
    }),
    true
  );

  assert.equal(
    shouldNotifyPolicyChange({
      hasPrevious: true,
      changed: true,
      sectionChanges: [],
      riskChanges: { added: ["broad_data_sharing"] }
    }),
    true
  );
});

test("builds notification message and dedupe key", () => {
  const snapshot = {
    origin: "https://example.com",
    url: "https://example.com/privacy",
    textHash: "abc"
  };
  const change = {
    sectionChanges: [{ id: "cookies_tracking", changeType: "added" }],
    riskChanges: { added: ["behavioral_ads"] }
  };

  const notification = buildPolicyChangeNotification(snapshot, change);
  const key = buildPolicyChangeDedupeKey(snapshot.origin, change, snapshot);

  assert.match(notification.message, /example.com/);
  assert.match(key, /^[a-f0-9]{16}$/);
  assert.equal(key, buildPolicyChangeDedupeKey(snapshot.origin, change, snapshot));
});

async function translatorFor(locale) {
  const moduleUrl = new URL("../src/i18n.js", import.meta.url);
  moduleUrl.searchParams.set("notification", `${locale}-${Math.random()}`);
  const i18n = await import(moduleUrl.href);
  await i18n.setLocalePreference(locale);
  // Each module instance keeps its own language, so this t stays in `locale`.
  return i18n.t;
}

test("a policy-change notification names new risks and changed parts in words, in the chosen language", async () => {
  const snapshot = { origin: "https://example.com", url: "https://example.com/privacy", textHash: "abc", kind: "privacy" };
  const change = {
    hasPrevious: true,
    changed: true,
    // A removed section carries no stored label: its name comes from its id now.
    sectionChanges: [
      { id: "third_party", changeType: "removed", label: "제3자 제공" },
      { id: "retention", changeType: "modified" }
    ],
    riskChanges: { added: ["behavioral_ads"], removed: [] }
  };

  const en = buildPolicyChangeNotification(snapshot, change, {
    t: await translatorFor("en"),
    riskTitle: (id) => riskTitle(id, "en"),
    sectionLabel: (id) => policySectionTitle(id, "en")
  });
  assert.match(en.message, /personalized/i, en.message);
  assert.doesNotMatch(`${en.title} ${en.message}`, /behavioral_ads|third_party|[가-힣]/, en.message);
  assert.match(en.message, /example\.com/);
  assert.match(en.title, /privacy policy/i);

  const ko = buildPolicyChangeNotification(snapshot, change, {
    t: await translatorFor("ko"),
    riskTitle: (id) => riskTitle(id, "ko"),
    sectionLabel: (id) => policySectionTitle(id, "ko")
  });
  assert.equal(ko.title, "저장한 처리방침이 바뀌었어요");
  assert.match(ko.message, /새로 생긴 내용: 맞춤형 광고/, ko.message);
  assert.doesNotMatch(ko.message, /behavioral_ads|third_party|제3자 제공/, ko.message);

  const terms = buildPolicyChangeNotification({ ...snapshot, kind: "terms" }, change, { t: await translatorFor("ko") });
  assert.equal(terms.title, "저장한 약관이 바뀌었어요");
});

test("a risk id without a title is never shown raw", async () => {
  const t = await translatorFor("en");
  const notification = buildPolicyChangeNotification(
    { origin: "https://example.com", url: "https://example.com/privacy" },
    { sectionChanges: [], riskChanges: { added: ["broad_data_sharing", "children"] } },
    { t, riskTitle: (id) => riskTitle(id, "en") }
  );
  assert.doesNotMatch(notification.message, /broad_data_sharing|children/);
  assert.match(notification.message, /example\.com/);
});
