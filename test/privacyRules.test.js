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
  const filler = "We collect your email address to provide the service. ";
  const head = `Privacy Policy\n${filler.repeat(100)}`;
  const pad = (text, length) => `${text}${filler.repeat(Math.ceil((length - text.length) / filler.length))}`;
  const beforeLimit = pad(`${head}We sell personal information to data brokers.\n`, 130_000);
  const afterLimit = `${pad(head, MAX_POLICY_ANALYSIS_CHARS + 10)}\nWe sell personal information to data brokers.`;

  assert.ok(beforeLimit.length > MAX_POLICY_ANALYSIS_CHARS && afterLimit.length > MAX_POLICY_ANALYSIS_CHARS);
  const found = analyzePolicy(beforeLimit);
  const cut = analyzePolicy(afterLimit);
  assert.equal(found.ok, true);
  assert.equal(found.truncated, true);
  assert.ok(ids(found.risks).includes("sells_data"));
  assert.equal(cut.ok, true);
  assert.equal(cut.truncated, true);
  assert.equal(ids(cut.risks).includes("sells_data"), false);
  assert.equal(analyzePolicy(en()).truncated, false);
});

test("a caller that already cut the text can mark the analysis truncated", () => {
  assert.equal(analyzePolicy(en(), { truncated: true }).truncated, true);
  assert.equal(analyzePolicy(en(), { truncated: false }).truncated, false);
  assert.equal(analyzePolicy("Welcome to our shop.", { truncated: true }).truncated, true);
});

test("a privacy policy that mentions \"these terms\" is still judged as a privacy policy", () => {
  const result = analyzePolicy(
    "This Privacy Policy explains how we handle your data. By using the service you agree to these terms. We sell your personal information to data brokers."
  );

  assert.equal(result.kind, "privacy");
  assert.ok(ids(result.risks).includes("sells_data"), JSON.stringify(ids(result.risks)));
  assert.equal(result.level, "high");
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
  const listed = analyzePolicy(en("We do not sell, rent or monetize your personal data or content in any way."));
  assert.ok(ids(listed.positives).includes("no_sale"));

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

// Fix round 1: regression sentences from the Task 3 review.
const hostile = [
  // 1a. A negated match must not swallow a later affirmative one.
  [en("We do not sell your personal information, but we share it with advertising partners."), "ad_partner_sharing"],
  [en("We do not sell your personal information, but we may share it with advertising partners for cross-context behavioral advertising."), "ad_partner_sharing"],
  [en("We do not sell your data and share it with advertisers."), "ad_partner_sharing"],
  // 1b. A comma after 않으며/않고 still ends the negated clause.
  [ko("회사는 이용자의 행태정보를 수집하지 않으며, 개인정보를 데이터 브로커에게 판매합니다."), "sells_data"],
  [ko("회사는 개인정보를 제3자에게 제공하지 않으며, 맞춤형 광고를 제공합니다."), "behavioral_ads"],
  // 2. "received from" and identity wording only matter for the recipient / the device.
  [ko("회사는 이용자로부터 수집한 개인정보를 데이터 브로커에게 판매할 수 있습니다."), "sells_data"],
  [ko("회사는 회원으로부터 수집한 개인정보를 광고주에게 제공합니다."), "ad_partner_sharing"],
  [en("Personal information you share with us may be disclosed to advertisers for their own marketing."), "ad_partner_sharing"],
  [en("We collect a scan of your face geometry to verify your identity and keep it for three years."), "biometric_or_keystroke"],
  [en("We collect voiceprints to authenticate callers and share them with our partners."), "biometric_or_keystroke"],
  [ko("회사는 본인 확인을 위해 이용자의 안면 인식 정보를 수집하여 서버에 보관합니다."), "biometric_or_keystroke"],
  [en("We share hashed email addresses with advertising partners such as Meta so they can show you ads."), "ad_partner_sharing"],
  // 3. Paraphrases.
  [en("We may sell, rent, or lease your personal information to third parties."), "sells_data"],
  [en("We use cookies to show you ads based on your interests and browsing history."), "behavioral_ads"],
  [en("We use your activity to personalize the ads you see."), "behavioral_ads"],
  [en("We show you more relevant ads."), "behavioral_ads"],
  [en("We use your information to build a profile of your interests for advertising."), "behavioral_ads"],
  // 5. Short list and table lines that state a practice or a retention value.
  [ko("보관기간: 영구"), "indefinite_retention"],
  [ko("• 수집한 개인정보는 탈퇴 후에도 영구 보관됨"), "indefinite_retention"],
  [en("- Your personal information may be sold to data brokers"), "sells_data"]
];

const lastLine = (text) => text.split("\n").at(-1);

test("review regressions: hostile statements produce their risk", () => {
  const missed = hostile
    .map(([text, id]) => [text, id, analyzePolicy(text)])
    .filter(([, id, result]) => !result.ok || !ids(result.risks).includes(id))
    .map(([text, id, result]) => `${id} expected for: ${lastLine(text)} → ${JSON.stringify(ids(result.risks))}`);
  assert.deepEqual(missed, []);
});

const neutral = [
  // 1c. Passive Korean negations.
  [ko("회사는 이용자의 개인정보가 제3자에게 판매되지 않도록 관리하고 있습니다."), "sells_data"],
  [ko("이용자의 개인정보는 판매되지 않을 것입니다."), "sells_data"],
  // 4. Neutral text.
  [en("We may create a unique fingerprint of your browser or device to recognise you."), "biometric_or_keystroke"],
  [en("Sellers who sell through our platform provide information to buyers."), "sells_data"],
  [ko("회사는 AI 기반 맞춤 학습 서비스를 제공하기 위해 학습 기록을 수집합니다."), "ai_training"],
  [en("Our staff are trained in privacy, and we use automated algorithms to detect fraud."), "ai_training"],
  [en("We use GPS to provide navigation and do not use it for ads."), "sensitive_health_location"]
];

test("review regressions: protective and neutral sentences do not produce the risk", () => {
  const wrong = neutral
    .map(([text, id]) => [text, id, analyzePolicy(text)])
    .filter(([, id, result]) => !result.ok || ids(result.risks).includes(id))
    .map(([text, id]) => `${id} not expected for: ${lastLine(text)}`);
  assert.deepEqual(wrong, []);
});

test("review regressions: a clause-negated statement only credits what it negates", () => {
  const result = analyzePolicy(ko("회사는 이용자의 행태정보를 수집하지 않으며, 개인정보를 데이터 브로커에게 판매합니다."));
  assert.equal(ids(result.positives).includes("no_sale"), false);
  assert.equal(result.level, "high");
  const sale = analyzePolicy(ko("회사는 이용자의 개인정보가 제3자에게 판매되지 않도록 관리하고 있습니다."));
  assert.ok(ids(sale.positives).includes("no_sale"));
});

test("review regressions: a retention value in a table cell is judged", () => {
  const forever = analyzePolicy(ko("보관기간: 영구"));
  const fiveYears = analyzePolicy(ko("보관기간: 5년"));
  assert.equal(forever.level, "high");
  assert.ok(ids(fiveYears.positives).includes("concrete_retention"));
  assert.equal(ids(fiveYears.risks).includes("indefinite_retention"), false);
});

test("review regressions: ad sharing limited to consent is behavioural advertising, not high", () => {
  for (const text of [
    en("With your consent, we may share your personal information with advertising partners."),
    ko("회사는 이용자가 동의한 경우에 한하여 개인정보를 광고주에게 제공합니다.")
  ]) {
    const result = analyzePolicy(text);
    assert.equal(ids(result.risks).includes("ad_partner_sharing"), false, text);
    assert.ok(ids(result.risks).includes("behavioral_ads"), text);
    assert.equal(result.level, "medium", text);
  }
});

test("review regressions: Korean advice never tells users to switch an opt-out off", async () => {
  try {
    await setLocalePreference("ko");
    const result = analyzePolicy([
      probe("hostile-policy-en.txt"),
      "We share your personal information with advertisers for their own marketing.",
      "We use your posts to train our AI models."
    ].join("\n"));
    assert.ok(ids(result.risks).includes("ad_partner_sharing"));
    assert.ok(ids(result.risks).includes("ai_training"));
    for (const risk of result.risks) {
      assert.doesNotMatch(risk.advice, /(?:거부|제외)[^.]{0,20}꺼/u, risk.id);
    }
  } finally {
    await setLocalePreference("auto");
  }
});

// Fix round 2: regressions found in the re-review, plus the reviewer's protective list.
const hostileRound2 = [
  // "from" that describes the data, not where the company receives it from.
  [en("We share information we collect from you with advertisers."), "ad_partner_sharing"],
  [en("We may share personal information collected from your devices with advertising partners."), "ad_partner_sharing"],
  [en("We may share information from your profile with advertisers."), "ad_partner_sharing"],
  [en("We disclose data collected from cookies to ad networks."), "ad_partner_sharing"],
  [en("We share information collected from you with our affiliates for marketing purposes."), "affiliate_marketing_sharing"],
  // Korean AI-training phrasings: a model/AI as the thing being trained.
  [ko("회사는 이용자의 대화 내용을 인공지능 모델 학습을 위하여 이용할 수 있습니다."), "ai_training"],
  [ko("회사는 서비스 이용 기록을 AI 학습을 위한 데이터로 활용합니다."), "ai_training"],
  [ko("회사는 이용자의 게시물을 AI 모델 학습 및 개선에 이용합니다."), "ai_training"],
  [ko("회사는 이용자의 게시물을 AI 서비스 개발 및 학습에 활용할 수 있습니다."), "ai_training"],
  [ko("회사는 수집한 정보를 AI 모델의 학습 및 고도화에 이용합니다."), "ai_training"],
  [ko("회사는 이용자의 대화 기록을 인공지능 학습용 데이터로 활용합니다."), "ai_training"],
  [ko("회사는 이용자가 입력한 프롬프트를 AI 모델 학습 목적으로 이용합니다."), "ai_training"],
  // "…되지 않도록" negates only its own purpose clause.
  [ko("회사는 개인정보가 유출되지 않도록 암호화하여 영구 보관합니다."), "indefinite_retention"]
];

test("round 2 regressions: hostile statements produce their risk", () => {
  const missed = hostileRound2
    .map(([text, id]) => [text, id, analyzePolicy(text)])
    .filter(([, id, result]) => !result.ok || !ids(result.risks).includes(id))
    .map(([text, id, result]) => `${id} expected for: ${lastLine(text)} → ${JSON.stringify(ids(result.risks))}`);
  assert.deepEqual(missed, []);
});

const neutralRound2 = [
  // On-device biometrics with an explicit "not uploaded".
  [en("Your biometric data stays on your device; we do not transmit it to our servers."), "biometric_or_keystroke"],
  [ko("지문 정보는 휴대폰에만 저장되며 회사 서버로 전송되지 않습니다."), "biometric_or_keystroke"],
  // A user profile or a right to object is not ad profiling.
  [en("When you create a profile, we may send you marketing emails."), "behavioral_ads"],
  [en("Creating a profile lets us send you marketing updates you asked for."), "behavioral_ads"],
  [en("You have the right to object at any time to the processing of your personal data for direct marketing purposes, which includes profiling to the extent that it is related to such direct marketing."), "behavioral_ads"],
  [en("Where we process your personal data for direct marketing purposes, you have the right to object at any time, including to profiling to the extent it is related to direct marketing."), "behavioral_ads"],
  [en("You may object to the use of your data for marketing and profiling at any time."), "behavioral_ads"],
  // Data flowing in to the company.
  [en("We receive information about you from advertising partners."), "ad_partner_sharing"],
  [en("Advertisers may share information with us about your purchases."), "ad_partner_sharing"],
  [ko("회사는 광고주로부터 이용자의 정보를 제공받습니다."), "ad_partner_sharing"],
  [en("Information shared by advertising partners with us is used to measure campaigns."), "ad_partner_sharing"],
  [en("We obtain data from data brokers to verify your identity."), "sells_data"],
  // "sell" that is not selling data.
  [en("When you buy or sell, your personal information is shared with the other party."), "sells_data"],
  [en("If you choose to sell, your contact information will be visible to buyers."), "sells_data"],
  [en("We will never take your data and sell it to advertisers."), "ad_partner_sharing"],
  [en("We will never take your data and sell it to advertisers."), "sells_data"],
  [en("In the event of a merger or acquisition, we may sell or transfer your personal information to the buyer."), "sells_data"]
];

test("round 2 regressions: protective and neutral sentences do not produce the risk", () => {
  const wrong = neutralRound2
    .map(([text, id]) => [text, id, analyzePolicy(text)])
    .filter(([, id, result]) => !result.ok || ids(result.risks).includes(id))
    .map(([text, id]) => `${id} not expected for: ${lastLine(text)}`);
  assert.deepEqual(wrong, []);
});

test("round 2 regressions: protective statements produce no risk at all", () => {
  const protective = [
    "We do not sell or share your personal information with advertisers.",
    "회사는 이용자의 동의 없이 개인정보를 제3자에게 제공하지 않습니다.",
    "We will never rent or sell your data.",
    "We do not sell, rent, or lease your personal information to anyone.",
    "We don't sell your data, and we don't share it with advertisers.",
    "We do not sell your data or share it with advertisers.",
    "We do not sell your data and do not share it with advertisers.",
    "We neither sell nor share your personal information with advertisers.",
    "We will not, under any circumstances, sell or share your information with advertisers.",
    "We do not use your content to train our AI models.",
    "We do not use your precise location for advertising.",
    "We do not create advertising profiles about you.",
    "We do not show you personalized ads.",
    "You can opt out of ads based on your interests in your account settings.",
    "You can turn off personalized ads in settings.",
    "We use device fingerprinting to prevent fraud.",
    "회사는 개인정보를 판매하지 않으며, 제3자에게 제공하지 않습니다.",
    "회사는 이용자의 개인정보를 광고주에게 제공하지 않습니다.",
    "회사는 이용자의 개인정보를 데이터 브로커에게 판매하지 않습니다.",
    "We do not share personal information with advertisers without your consent.",
    "We never share your personal information with advertising partners, even with your consent.",
    "회사는 AI 기반 맞춤 학습 서비스를 제공하기 위해 학습 기록을 수집합니다.",
    "Our staff are trained in privacy, and we use automated algorithms to detect fraud.",
    "We keep a one-way hash of your email permanently to prevent duplicate sign-ups.",
    "We may use information from your account to send you marketing communications.",
    "We share your information with service providers who help us with marketing, and they may not use it for their own purposes."
  ];
  const wrong = protective
    .map((line) => [line, analyzePolicy(/[가-힣]/u.test(line) ? ko(line) : en(line))])
    .filter(([, result]) => !result.ok || result.risks.length > 0)
    .map(([line, result]) => `${line} → ${JSON.stringify(ids(result.risks))}`);
  assert.deepEqual(wrong, []);
});

test("round 2 regressions: positives follow the clause, not the sentence", () => {
  const collectedFromYou = analyzePolicy(en("We do not share information collected from you with third parties."));
  assert.ok(ids(collectedFromYou.positives).includes("no_third_party_provision"));
  const provides = analyzePolicy(ko("회사는 이용자의 개인정보가 유출되지 않도록 안전하게 관리하여 제휴사 및 제3자에게 제공합니다."));
  assert.equal(ids(provides.positives).includes("no_third_party_provision"), false);
});

// Cumulative review corpus: every sentence the Task 3 reviews used, with the
// expected level and the risk that must fire ("none": no risk may fire).
test("review corpus: every reviewed sentence gets its expected level and risk", () => {
  const corpus = JSON.parse(readFileSync(new URL("./fixtures/privacy-sentences.json", import.meta.url), "utf8"));
  const mismatches = corpus.sentences.flatMap(({ text, level, risk }) => {
    const result = analyzePolicy(/[가-힣]/u.test(text) ? ko(text) : en(text));
    const got = ids(result.risks);
    const riskOk = risk === "none" ? got.length === 0 : got.includes(risk);
    return result.ok && result.level === level && riskOk
      ? []
      : [`want ${level}/${risk} got ${result.level}/${JSON.stringify(got)}: ${text}`];
  });
  assert.ok(corpus.sentences.length >= 200, String(corpus.sentences.length));
  assert.deepEqual(mismatches, []);
});

// Page text is untrusted: the rule regexes stay linear on long runs of their
// own trigger words (Task 12 additions included).
test("privacy rules finish quickly on adversarial runs of trigger words", () => {
  const fill = (unit, length = 120_000) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  for (const unit of [
    "수집하고 ",
    "가가가가가가가가하고 ",
    "판매하고 공유하지 않고 ",
    "We use your fingerprint and keep ",
    "fraud fingerprint ",
    "share information with us ",
    "share with with with with ",
    "fingerprint to unlock ",
    "your fingerprint is stored in the secure ",
    "회사는 이용자의 게시물로 AI 모델을 학습시",
    "right to object profiling , and we build advertising profiles about you ",
    // Fix round 1 additions.
    "We use your fingerprint and keep your the data the data ",
    "share information with US with us to us ",
    "called a fingerprint of browser configuration identifier ",
    "비 개인정보 및 개인정보 개인을 식별할 수 없는 ",
    "AI 학습 목적 및 AI 학습 목적, "
  ]) {
    const started = performance.now();
    const result = analyzePolicy(/[가-힣]/u.test(unit) ? ko(fill(unit)) : en(fill(unit)));
    const elapsed = performance.now() - started;
    assert.equal(result.ok, true, unit);
    assert.ok(elapsed < 1_000, `${unit.trim()}: ${elapsed.toFixed(0)} ms`);
  }
});

// Ruling R35: "does not give your data to other companies" next to sharing
// with advertising networks or selling data contradicts itself for users.
test("no-sale and no-provision positives are not credited next to ad sharing or a sale", () => {
  const shares = analyzePolicy(en(
    "We do not sell your personal information.",
    "We do not share your personal information with third parties except as described below.",
    "We shared each category to or with advertising networks, data analytics providers, and social networks."
  ));
  assert.ok(ids(shares.risks).includes("ad_partner_sharing"), JSON.stringify(ids(shares.risks)));
  assert.equal(ids(shares.positives).includes("no_sale"), false);
  assert.equal(ids(shares.positives).includes("no_third_party_provision"), false);
  const sells = analyzePolicy(ko("회사는 개인정보를 제3자에게 제공하지 않습니다.", "회사는 개인정보를 데이터 브로커에게 판매합니다."));
  assert.ok(ids(sells.risks).includes("sells_data"));
  assert.equal(ids(sells.positives).includes("no_third_party_provision"), false);
  // Without such a risk both positives stay.
  const clean = analyzePolicy(en("We do not sell your personal information.", "We do not share your personal information with third parties."));
  assert.ok(ids(clean.positives).includes("no_sale"));
  assert.ok(ids(clean.positives).includes("no_third_party_provision"));
  // "US companies" are not "us": the no-sale statement is credited.
  assert.ok(ids(analyzePolicy(en("We do not sell personal information to US companies.")).positives).includes("no_sale"));
});
