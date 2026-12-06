import assert from "node:assert/strict";
import test from "node:test";
import {
  buildJsonReport,
  buildMarkdownReport,
  buildReportFileName,
  buildReportPayload,
  downloadTextFile
} from "../src/report.js";
import { buildVerdict } from "../src/verdict.js";

// One i18n module instance per language, so each translator keeps its own.
async function translatorFor(locale) {
  const moduleUrl = new URL("../src/i18n.js", import.meta.url);
  moduleUrl.searchParams.set("report", `${locale}-${Math.random()}`);
  const i18n = await import(moduleUrl.href);
  await i18n.setLocalePreference(locale);
  return i18n.t;
}

// A site verdict as the popup builds it: behavior ids and params, and a
// policy analysed in `locale` (the analyzer's own words).
function siteVerdict(locale) {
  const ko = locale === "ko";
  return buildVerdict({
    behavior: {
      level: "medium",
      jurisdiction: "kr",
      facts: { cookieCount: 4, trackingCookieCount: 1, adVendors: ["Criteo"], analyticsVendors: ["Google Analytics"] },
      consent: { present: false, choice: "none" },
      findings: [{ id: "ad_vendors", severity: "medium", params: { vendors: ["Criteo"], count: 1 }, evidence: ["dis.criteo.com"] }]
    },
    policy: {
      ok: true,
      kind: "privacy",
      level: "medium",
      url: "https://shop.example.com/privacy",
      risks: [{
        id: "behavioral_ads",
        severity: "medium",
        title: ko ? "이용 기록으로 맞춤형 광고를 보여 줘요" : "Shows you ads based on your activity",
        detail: ko ? "이용 기록을 모아 광고를 보여 줘요." : "It collects what you view to pick ads.",
        advice: ko ? "설정에서 맞춤형 광고를 끄세요." : "Turn off personalized ads in settings.",
        evidence: ko ? "회사는 이용 기록을 바탕으로 맞춤형 광고를 제공합니다." : "We use your activity to show personalized ads."
      }],
      positives: [{ id: "privacy_contact", title: ko ? "개인정보 담당자 연락처가 있어요" : "Lists a contact for privacy questions" }],
      dataCategories: []
    },
    terms: { state: "not_found" }
  });
}

test("builds JSON and Markdown reports from analysis payload", async () => {
  const payload = buildReportPayload({
    source: {
      title: "Example Terms",
      url: "https://service.example.com/privacy"
    },
    policyAnalysis: {
      level: "주의",
      score: 42,
      summary: "위험도는 주의입니다.",
      risks: [{ id: "risk", title: "제3자 제공", severity: "medium", advice: "확인하세요." }],
      policySections: [{ id: "collected_data", label: "수집 항목", found: true, evidence: [{ excerpt: "We collect email." }] }]
    },
    networkAnalysis: {
      vendorSummary: [{ vendor: "Stripe", category: "payment", host: "js.stripe.com", missingPolicySections: ["processors"] }]
    },
    jurisdictionAnalysis: {
      jurisdiction: { label: "GDPR/EU" },
      findings: [{ id: "gdpr", title: "법적 근거 누락", severity: "high", detail: "법적 근거가 없습니다." }]
    },
    alignmentAnalysis: {
      score: 67,
      findings: [{ id: "alignment", title: "보유 기간 근거 부족", severity: "medium", detail: "보유 기간 없음" }]
    },
    policyChangeAnalysis: {
      findings: [{ id: "policy_text_changed", title: "정책 원문 변경 감지", severity: "medium", detail: "이전 저장본과 다름" }],
      sectionChanges: [
        {
          label: "제3자 제공",
          changeType: "modified",
          before: "We do not share personal data.",
          after: "We may share personal data with partners."
        }
      ]
    }
  });

  const json = buildJsonReport(payload);
  const markdown = buildMarkdownReport(payload, { t: await translatorFor("ko"), locale: "ko" });
  const parsed = JSON.parse(json);

  assert.equal(parsed.source.url, "https://service.example.com/privacy");
  // The machine-readable file keeps every analysis it was given.
  assert.equal(parsed.analysis.network.vendorSummary[0].vendor, "Stripe");
  assert.equal(parsed.analysis.jurisdiction.jurisdiction.label, "GDPR/EU");
  assert.equal(parsed.analysis.policyChange.sectionChanges[0].before, "We do not share personal data.");
  // The readable file shows the document's findings under Korean headings.
  assert.match(markdown, /^# unveily 결과$/m);
  assert.match(markdown, /제3자 제공/);
  assert.match(markdown, /확인하세요/);
});

test("builds safe report file names", () => {
  const fileName = buildReportFileName(
    {
      url: "https://Service.Example.com/privacy?a=1"
    },
    "md",
    new Date("2026-05-12T00:00:00.000Z")
  );

  assert.equal(fileName, "unveily-report-service.example.com-2026-05-12.md");
});

test("falls back to a stable filename when the source title has no ASCII slug", () => {
  assert.equal(
    buildReportFileName({ title: "붙여넣은 텍스트", url: "" }, "json", new Date("2026-01-02T00:00:00.000Z")),
    "unveily-report-report-2026-01-02.json"
  );
});

test("removes credentials and query secrets from report sources", () => {
  const payload = buildReportPayload({
    source: {
      title: "Private report",
      url: "https://user:password@example.com/privacy?access_token=secret#account"
    }
  });

  assert.deepEqual(payload.source, {
    title: "example.com",
    url: "https://example.com/privacy"
  });
  assert.doesNotMatch(buildJsonReport(payload), /password|access_token|secret/);
});

// The page's own document (the tab's address) and a fetched one both reach
// the export as document addresses; neither may carry its query or fragment.
test("document addresses in saved results keep only the host and route shape", async () => {
  const pageDocumentUrl = "https://shop.example/privacy?email=me%40example.com&token=abc123#frag";
  const fetchedDocumentUrl = "https://shop.example/terms/alice?token=abc123&sid=xyz789#frag";
  const verdict = buildVerdict({
    behavior: { level: "low", facts: {}, findings: [] },
    policy: { ok: true, kind: "privacy", level: "low", url: pageDocumentUrl, risks: [], positives: [], dataCategories: [] },
    terms: { state: "unreadable", url: fetchedDocumentUrl, code: "REDIRECTED" }
  });
  for (const locale of ["ko", "en"]) {
    const t = await translatorFor(locale);
    const payload = buildReportPayload(
      {
        source: { title: "Privacy", url: pageDocumentUrl },
        policyAnalysis: { ok: true, kind: "privacy", level: "low", url: pageDocumentUrl, risks: [], positives: [] },
        verdict
      },
      { t, locale }
    );
    const json = buildJsonReport(payload);
    const markdown = buildMarkdownReport(payload, { t, locale });
    for (const [name, text] of [["JSON", json], ["Markdown", markdown]]) {
      assert.doesNotMatch(text, /token=|abc123|xyz789|email=|me%40|me@example|frag|alice|sid=/i, `${name} (${locale}): ${text}`);
    }
    const parsed = JSON.parse(json);
    assert.equal(parsed.verdict.areas[1].url, "https://shop.example/privacy");
    assert.equal(parsed.verdict.areas[2].url, "https://shop.example/terms/:segment");
    assert.equal(parsed.analysis.policy.url, "https://shop.example/privacy");
    assert.match(markdown, /shop\\\.example\/privacy/);
  }
  // A payload built elsewhere still has its addresses reduced when written as Markdown.
  const t = await translatorFor("en");
  const markdown = buildMarkdownReport(
    { generatedAt: new Date().toISOString(), source: {}, verdict: { overall: {}, areas: [{ id: "terms", state: "unreadable", title: "Terms", stateLabel: "x", url: fetchedDocumentUrl }] } },
    { t, locale: "en" }
  );
  assert.doesNotMatch(markdown, /token|abc123|frag|alice/);
});

test("aggregates page identifiers out of exported report metadata", () => {
  const payload = buildReportPayload({
    source: {
      title: "Alice's private dashboard",
      url: "https://example.com/users/alice?account=alice#profile"
    },
    networkAnalysis: {
      requestCount: 1,
      thirdPartyHosts: [],
      trackerHosts: [],
      vendorSummary: [],
      sensitiveFields: ["user_alice"]
    },
    formAnalysis: {
      fieldCount: 1,
      sensitiveFieldCount: 1,
      categories: [{ id: "contact", label: "Contact", fields: [{ name: "email_alice", descriptor: "Alice email", required: true }] }],
      findings: [{ id: "form", severity: "high", title: "Form metadata", detail: "email_alice", advice: "Review" }]
    },
    storageAnalysis: {
      localStorageKeyCount: 1,
      sessionStorageKeyCount: 0,
      cookieCount: 0,
      thirdPartyCookieCount: 0,
      classifiedStorage: [{ category: "account", label: "Account", keys: ["session_alice"] }],
      findings: [{ id: "storage", severity: "medium", title: "Storage metadata", detail: "session_alice", advice: "Review" }]
    },
    consentAnalysis: {
      detected: true,
      choiceAnalyses: [{ type: "accept_all", label: "Accept for Alice", allowedCategories: [], concerns: [], summary: "Accept all", riskLevel: "high" }],
      findings: []
    }
  });
  const json = buildJsonReport(payload);

  assert.equal(payload.source.title, "example.com");
  assert.equal(payload.source.url, "https://example.com/users/:segment");
  assert.deepEqual(payload.analysis.form.categories[0], {
    id: "contact",
    label: "Contact",
    fieldCount: 1,
    requiredCount: 1
  });
  assert.deepEqual(payload.analysis.storage.classifiedStorage[0], {
    category: "account",
    label: "Account",
    keyCount: 1
  });
  assert.equal(payload.analysis.network.sensitiveFieldCount, 1);
  assert.doesNotMatch(json, /alice|email_alice|session_alice|Alice's private dashboard/i);
});

test("escapes page-controlled Markdown syntax in exported findings", async () => {
  const t = await translatorFor("en");
  const markdown = buildMarkdownReport(
    buildReportPayload({
      source: { title: "![tracker](https://attacker.test/pixel)", url: "https://example.com" },
      policyAnalysis: {
        level: "low",
        score: 0,
        risks: [
          {
            title: "[deceptive link](https://attacker.test)",
            severity: "low",
            evidence: "<img src=https://attacker.test/pixel>",
            advice: "review"
          }
        ],
        policySections: []
      }
    }),
    { t, locale: "en" }
  );

  assert.doesNotMatch(markdown, /!\[tracker\]\(https:\/\/attacker\.test\/pixel\)/);
  assert.doesNotMatch(markdown, /<img src=/);
  assert.match(markdown, /- Page: example\\\.com/);
});

test("keeps the triggering sentence of a policy risk next to its plain-language detail", async () => {
  const t = await translatorFor("en");
  const markdown = buildMarkdownReport(buildReportPayload({
    source: { title: "Privacy Policy", url: "https://service.example.com/privacy" },
    policyAnalysis: {
      level: "high",
      score: 85,
      summary: "",
      risks: [{
        id: "sells_data",
        severity: "high",
        title: "Says it may sell your personal data",
        detail: "Your information can be sold to other companies.",
        advice: "Enter only the information this site really needs.",
        evidence: "We sell personal information to data brokers."
      }],
      policySections: []
    }
  }), { t, locale: "en" });

  assert.match(markdown, /What it means: Your information can be sold to other companies/);
  assert.match(markdown, /Because of this sentence: We sell personal information to data brokers/);
  assert.match(markdown, /What you can do: Enter only the information this site really needs/);
});

test("the Markdown export carries the verdict, under headings in the chosen language", async () => {
  const t = await translatorFor("ko");
  const payload = buildReportPayload(
    { source: { title: "shop", url: "https://shop.example.com/" }, verdict: siteVerdict("ko") },
    { t, locale: "ko" }
  );
  const markdown = buildMarkdownReport(payload, { t, locale: "ko" });
  const headings = markdown.split("\n").filter((line) => line.startsWith("#"));

  assert.ok(headings.length >= 5, markdown);
  for (const heading of headings) assert.match(heading, /[가-힣]/, `heading in Korean: ${heading}`);
  assert.match(markdown, /^## 이 사이트가 하는 일 · 주의$/m);
  assert.match(markdown, /^## 개인정보 처리방침 · 주의$/m);
  assert.match(markdown, /^## 이용약관$/m);
  assert.match(markdown, /문서를 찾지 못했어요/);
  assert.match(markdown, /광고 회사에 방문 기록을 보내요/);
  assert.match(markdown, /연결된 주소: dis\\.criteo\\.com/);
  assert.match(markdown, /이 문장 때문이에요: 회사는 이용 기록을 바탕으로 맞춤형 광고를 제공합니다/);
  assert.match(markdown, /좋은 점/);
  assert.match(markdown, /사이트 설정에서 맞춤형 광고를 끄세요/);
  assert.doesNotMatch(markdown, /\b(?:Report|Summary|Key Risks|Generated|Source|Risk level|medium|ad_vendors|behavioral_ads)\b/);
  assert.doesNotMatch(markdown, /\d{4}-\d{2}-\d{2}T/, "the date is written for people");
});

test("in English the Markdown export has no Korean at all", async () => {
  const t = await translatorFor("en");
  const payload = buildReportPayload(
    { source: { title: "shop", url: "https://shop.example.com/" }, verdict: siteVerdict("en") },
    { t, locale: "en" }
  );
  const markdown = buildMarkdownReport(payload, { t, locale: "en" });
  assert.doesNotMatch(markdown, /[가-힣]/, markdown);
  assert.match(markdown, /^## What this site does · Caution$/m);
  assert.match(markdown, /Your visit is shared with ad companies/);
});

test("the JSON export keeps ids, levels and params next to the words shown", async () => {
  const t = await translatorFor("ko");
  const payload = buildReportPayload(
    { source: { title: "shop", url: "https://shop.example.com/" }, verdict: siteVerdict("ko") },
    { t, locale: "ko" }
  );
  const json = JSON.parse(buildJsonReport(payload));
  assert.equal(json.language, "ko");
  assert.equal(json.verdict.overall.level, "medium");
  assert.equal(json.verdict.overall.levelLabel, "주의");
  assert.equal(typeof json.verdict.overall.headline, "string");
  assert.deepEqual(json.verdict.areas.map((area) => [area.id, area.state, area.level]), [
    ["behavior", "ready", "medium"],
    ["policy", "ready", "medium"],
    ["terms", "not_found", "unknown"]
  ]);
  const behavior = json.verdict.areas[0];
  assert.equal(behavior.title, "이 사이트가 하는 일");
  assert.deepEqual(behavior.findings[0].params, { vendors: ["Criteo"], count: 1 });
  assert.equal(behavior.findings[0].id, "ad_vendors");
  assert.equal(behavior.findings[0].title, "광고 회사에 방문 기록을 보내요");
  assert.deepEqual(behavior.findings[0].hosts, ["dis.criteo.com"]);
  const policy = json.verdict.areas[1];
  assert.equal(policy.findings[0].id, "behavioral_ads");
  assert.equal(policy.findings[0].evidence, "회사는 이용 기록을 바탕으로 맞춤형 광고를 제공합니다.");
  assert.deepEqual(policy.positives, [{ id: "privacy_contact", title: "개인정보 담당자 연락처가 있어요" }]);
  assert.ok(policy.facts.every((fact) => typeof fact.key === "string" && typeof fact.text === "string"));
  assert.equal(json.verdict.areas[2].stateLabel, "문서를 찾지 못했어요");
  assert.ok(json.verdict.actions.some((action) => action.id === "turn_off_personalized_ads" && /맞춤형 광고/.test(action.text)));
});

test("the consent section keeps bounded categories and timing and drops everything else", () => {
  const payload = buildReportPayload({
    source: { title: "example.com", url: "https://example.com/" },
    consentAnalysis: {
      detected: true,
      bannerCount: 2,
      choiceKind: "reject",
      pageText: "never exported",
      consentCategories: [{ id: "ads", label: "Ads", risk: "high", reason: "Tracks", defaultEnabled: 1 }],
      choiceAnalyses: [
        {
          type: "reject_all",
          riskLevel: "low",
          allowedCategories: [{ id: "necessary", label: "Necessary" }],
          concerns: ["none"],
          summary: "Reject all"
        }
      ],
      timing: { choiceAt: 100, choiceKind: "reject", secret: "dropped", nested: { a: 1 } },
      findings: [{ id: "f", severity: "low" }]
    }
  });
  const consent = payload.analysis.consent;

  assert.equal(consent.bannerCount, 2);
  assert.equal("pageText" in consent, false);
  assert.deepEqual(consent.consentCategories[0], {
    id: "ads",
    label: "Ads",
    risk: "high",
    reason: "Tracks",
    defaultEnabled: true
  });
  assert.equal(consent.choiceAnalyses[0].allowedCategories[0].id, "necessary");
  assert.deepEqual(consent.timing, { choiceAt: 100, choiceKind: "reject" });
  assert.equal(buildReportPayload({ source: {}, consentAnalysis: { timing: 5 } }).analysis.consent.timing, null);
});

test("a report file is named for its site and day, and downloading hands the browser a link to revoke", async () => {
  assert.equal(
    buildReportFileName({ url: "https://shop.example/a?b=1" }, "md", new Date("2026-03-04T05:06:07Z")),
    "unveily-report-shop.example-2026-03-04.md"
  );

  const original = { Blob: globalThis.Blob, URL: globalThis.URL, document: globalThis.document, window: globalThis.window };
  const calls = [];
  const link = { click: () => calls.push(["click", link.download, link.href]) };
  const RealURL = globalThis.URL;
  function FakeURL(...args) {
    return new RealURL(...args);
  }
  FakeURL.createObjectURL = () => "blob:report";
  FakeURL.revokeObjectURL = (url) => calls.push(["revoke", url]);
  globalThis.URL = FakeURL;
  globalThis.document = { createElement: () => link };
  globalThis.window = { setTimeout: (callback) => callback() };
  try {
    downloadTextFile("{}", "r.json", "application/json");
  } finally {
    globalThis.URL = original.URL;
    for (const key of ["document", "window"]) {
      if (original[key] === undefined) delete globalThis[key];
      else globalThis[key] = original[key];
    }
  }
  assert.deepEqual(calls, [["click", "r.json", "blob:report"], ["revoke", "blob:report"]]);
});
