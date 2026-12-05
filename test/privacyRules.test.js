import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  analyzeBehaviorPolicyAlignment,
  analyzePolicy,
  MAX_POLICY_ANALYSIS_CHARS
} from "../src/analyzer.js";
import { setLocalePreference } from "../src/i18n.js";

const probe = (name) => readFileSync(new URL(`./fixtures/probes/${name}`, import.meta.url), "utf8");

// A bare sentence is not recognised as a policy document (policy detection is
// unchanged), so rule cases sit inside a minimal neutral policy: a title line
// and one data-practice sentence that triggers no rule.
const ko = (...lines) => ["개인정보 처리방침", "회사는 서비스 제공을 위해 이메일을 수집합니다.", ...lines].join("\n");
const en = (...lines) => ["Privacy Policy", "We collect your email address to provide the service.", ...lines].join("\n");

const ids = (items) => (items || []).map((item) => item.id);

test("the neutral wrappers are policies with no findings", () => {
  for (const text of [ko(), en()]) {
    const result = analyzePolicy(text);
    assert.equal(result.ok, true, text);
    assert.deepEqual(result.risks, []);
    assert.equal(result.level, "low");
    assert.equal(result.score, 15);
  }
});

test("a model Korean policy is low and credits its no-provision statement", () => {
  const result = analyzePolicy(probe("model-policy-ko.txt"), { title: "개인정보 처리방침" });

  assert.equal(result.ok, true);
  assert.equal(result.kind, "privacy");
  assert.equal(result.level, "low", JSON.stringify(ids(result.risks)));
  assert.equal(result.score, 15);
  assert.ok(ids(result.positives).includes("no_third_party_provision"), JSON.stringify(ids(result.positives)));
});

test("a hostile policy is high with the concrete hostile practices", () => {
  const result = analyzePolicy(probe("hostile-policy-en.txt"), { title: "Privacy Policy" });

  assert.equal(result.ok, true);
  assert.equal(result.level, "high");
  assert.equal(result.score, 85);
  for (const id of ["sells_data", "biometric_or_keystroke", "indefinite_retention", "change_without_notice"]) {
    assert.ok(ids(result.risks).includes(id), `${id} in ${JSON.stringify(ids(result.risks))}`);
  }
  for (const risk of result.risks) {
    assert.ok(risk.evidence.length > 0 && risk.evidence.length <= 240, risk.id);
    assert.ok(risk.title && risk.detail && risk.advice, risk.id);
  }
});

test("legally mandated Korean sections alone stay low", () => {
  const result = analyzePolicy([
    "개인정보 처리방침",
    "개인정보의 제3자 제공",
    "14세 미만 아동의 개인정보 처리에 관한 사항",
    "개인정보 처리방침의 변경",
    "개인정보의 국외 이전",
    "회사는 법령에 따라 필요한 경우 수사기관에 개인정보를 제공할 수 있습니다."
  ].join("\n"));

  assert.equal(result.ok, true);
  assert.equal(result.level, "low", JSON.stringify(ids(result.risks)));
  assert.deepEqual(result.risks, []);
});

test("behavioural advertising with an opt-out is medium", () => {
  const result = analyzePolicy(ko("회사는 맞춤형 광고 제공을 위해 행태정보를 수집하며, 이용자는 설정에서 거부할 수 있습니다."));

  assert.deepEqual(ids(result.risks), ["behavioral_ads"]);
  assert.equal(result.level, "medium");
  assert.equal(result.score, 50);
});

test("change without notice is high; change with advance notice is not a risk", () => {
  const silent = analyzePolicy(en("We may change this policy at any time without notice."));
  const notified = analyzePolicy(en("We will notify you 30 days before changes take effect."));

  assert.ok(ids(silent.risks).includes("change_without_notice"));
  assert.equal(silent.level, "high");
  assert.equal(notified.ok, true);
  assert.equal(ids(notified.risks).includes("change_without_notice"), false);
  assert.equal(notified.level, "low");
});

test("selling data is high; a no-sale statement is a positive", () => {
  const sells = analyzePolicy("We sell personal information to data brokers.");
  const noSale = analyzePolicy("We do not sell your personal information.");

  assert.equal(sells.ok, true);
  assert.ok(ids(sells.risks).includes("sells_data"));
  assert.equal(sells.level, "high");
  assert.equal(noSale.ok, true);
  assert.equal(ids(noSale.risks).includes("sells_data"), false);
  assert.ok(ids(noSale.positives).includes("no_sale"));
});

test("data received from partners is not sharing", () => {
  const result = analyzePolicy(ko("제3자로부터 제공받는 개인정보", "회사는 제휴사로부터 이용자의 정보를 제공받습니다."));

  assert.equal(result.ok, true);
  assert.deepEqual(result.risks, []);
  assert.equal(result.level, "low");
});

test("data categories use Korean word boundaries and do not raise the level", () => {
  const rights = analyzePolicy(ko("정보주체는 열람청구권을 행사할 수 있습니다."));
  const blog = analyzePolicy(ko("회사는 블로그 주소를 수집합니다."));
  const many = analyzePolicy(en(
    "We collect your name, phone number, payment card details, IP address, device identifiers, precise location and health information."
  ));

  assert.equal(ids(rights.dataCategories).includes("payment"), false);
  assert.equal(ids(blog.dataCategories).includes("device"), false);
  assert.ok(many.dataCategories.length >= 5);
  for (const category of many.dataCategories) {
    assert.equal(typeof category.sensitive, "boolean", category.id);
  }
  assert.equal(many.dataCategories.find((category) => category.id === "biometric")?.sensitive, true);
  assert.equal(many.dataCategories.find((category) => category.id === "contact")?.sensitive, false);
  assert.equal(many.level, "low");
});

test("text longer than the analysis limit is analysed up to the limit and marked truncated", () => {
  const sentence = "We collect your email address to provide the service. ";
  const long = `Privacy Policy\n${sentence.repeat(Math.ceil(130_000 / sentence.length))}`;
  const short = en();

  assert.ok(long.length >= 130_000 && long.length > MAX_POLICY_ANALYSIS_CHARS);
  const result = analyzePolicy(long);
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(analyzePolicy(short).truncated, false);
});

test("documents report their kind from the title", () => {
  assert.equal(analyzePolicy(en(), { title: "Privacy Policy" }).kind, "privacy");
  assert.equal(analyzePolicy(en(), { title: "Terms of Service" }).kind, "terms");
  assert.equal(analyzePolicy(en()).kind, "privacy");
});

test("risks and positives carry ids with plain-language text in both languages", async () => {
  try {
    await setLocalePreference("ko");
    const koResult = analyzePolicy(probe("hostile-policy-en.txt"));
    await setLocalePreference("en");
    const enResult = analyzePolicy(probe("hostile-policy-en.txt"));
    for (const [koRisk, enRisk] of koResult.risks.map((risk, index) => [risk, enResult.risks[index]])) {
      assert.equal(koRisk.id, enRisk.id);
      assert.match(koRisk.title, /[가-힣]/u, koRisk.id);
      assert.match(koRisk.advice, /요\.?$/u, koRisk.id);
      assert.doesNotMatch(koRisk.advice, /확인하세요/u, koRisk.id);
      assert.doesNotMatch(enRisk.title, /[가-힣]/u, enRisk.id);
      assert.ok(enRisk.detail && enRisk.advice, enRisk.id);
    }
    await setLocalePreference("ko");
    const koModel = analyzePolicy(probe("model-policy-ko.txt"));
    for (const positive of koModel.positives) {
      assert.equal(typeof positive.id, "string");
      assert.match(positive.title, /[가-힣]/u, positive.id);
    }
  } finally {
    await setLocalePreference("auto");
  }
});

test("behaviour-policy alignment uses its own level words", async () => {
  const policy = `
    Information we collect
    We collect your name and email.

    Cookies
    We use analytics cookies and provide opt-out choices.

    Retention
    We delete your data 30 days after you close your account.
  `;
  try {
    await setLocalePreference("ko");
    const aligned = analyzeBehaviorPolicyAlignment(policy, { hasFormData: true, hasTracking: true });
    assert.equal(aligned.score, 100);
    assert.equal(aligned.level, "aligned");
    assert.notEqual(aligned.levelLabel, "높음");
    assert.equal(aligned.levelLabel, "잘 일치");

    const misaligned = analyzeBehaviorPolicyAlignment("We collect your email.", {
      hasThirdParty: true,
      hasOverseasTransfer: true,
      hasSensitiveData: true
    });
    assert.equal(misaligned.level, "misaligned");
    assert.equal(misaligned.levelLabel, "불일치");

    await setLocalePreference("en");
    const partial = analyzeBehaviorPolicyAlignment(policy, { hasFormData: true, hasThirdParty: true });
    assert.ok(partial.score >= 50 && partial.score < 80, String(partial.score));
    assert.equal(partial.level, "partial");
    assert.equal(partial.levelLabel, "Partly aligned");
  } finally {
    await setLocalePreference("auto");
  }
});

test("opt-out links and instructions are not no-sale promises", () => {
  const link = analyzePolicy(en("Visit our Do Not Sell My Personal Information page."));
  const signal = analyzePolicy(en("Your browser can tell websites not to sell or share information about your browsing."));
  const promise = analyzePolicy(en("We do not sell your personal information."));

  assert.equal(ids(link.positives).includes("no_sale"), false);
  assert.equal(ids(signal.positives).includes("no_sale"), false);
  assert.ok(ids(promise.positives).includes("no_sale"));
});

test("indefinite retention is high unless it only covers non-personal data or rule breakers", () => {
  const forever = analyzePolicy(en("We retain your data indefinitely to prevent fraud."));
  const ruleBreakers = analyzePolicy(en("Your IP address may be retained permanently if you are engaged in activities that breach our Terms."));
  const nonPersonal = analyzePolicy(en("Non-personal information may be retained indefinitely for analytics."));
  const deletion = analyzePolicy(en("You can ask us to permanently delete your account and we will keep nothing."));

  assert.ok(ids(forever.risks).includes("indefinite_retention"));
  assert.deepEqual(ruleBreakers.risks, []);
  assert.deepEqual(nonPersonal.risks, []);
  assert.deepEqual(deletion.risks, []);
});

test("capitalised statements are judged, not skipped as headings", () => {
  const result = analyzePolicy(en("WE SELL YOUR DATA TO DATA BROKERS"));

  assert.ok(ids(result.risks).includes("sells_data"));
});

test("on-device biometric sign-in is not biometric collection", () => {
  const touchId = analyzePolicy(en("If you enable Touch ID, we will ask you to authenticate purchases with your fingerprint."));
  const faceprints = analyzePolicy(en("We collect faceprints from photos you upload."));

  assert.deepEqual(touchId.risks, []);
  assert.ok(ids(faceprints.risks).includes("biometric_or_keystroke"));
});
