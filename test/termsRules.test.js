import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { analyzePolicy } from "../src/analyzer.js";
import { setLocalePreference } from "../src/i18n.js";

const probe = (name) => readFileSync(new URL(`./fixtures/probes/${name}`, import.meta.url), "utf8");

// A bare sentence is not recognised as a document, so terms cases sit inside a
// minimal neutral terms document: a title line, a purpose clause, an agreement
// line and a governing-law line that trigger no terms rule.
const KO_TITLE = "서비스 이용약관";
const EN_TITLE = "Terms of Service";
const koDoc = (...lines) => [
  KO_TITLE,
  "제1조(목적) 이 약관은 회사가 제공하는 서비스의 이용 조건과 절차를 정합니다.",
  "이용자는 이 약관에 동의함으로써 서비스를 이용할 수 있습니다.",
  "이 약관은 대한민국 법을 준거법으로 합니다.",
  ...lines
].join("\n");
const enDoc = (...lines) => [
  EN_TITLE,
  "By using the service you agree to these Terms.",
  "These Terms are governed by the laws of the State of New York.",
  ...lines
].join("\n");
const ko = (...lines) => analyzePolicy(koDoc(...lines), { title: KO_TITLE });
const en = (...lines) => analyzePolicy(enDoc(...lines), { title: EN_TITLE });
const wrap = (text) => (/[가-힣]/u.test(text) ? ko(text) : en(text));

const ids = (items) => (items || []).map((item) => item.id);

// A document whose arbitration agreement has an opt-out window: its advice is
// the opt-out advice the corpus compares against.
const OPT_OUT_DOC = [
  "You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.",
  "You may opt out of this arbitration agreement within 30 days of first using the service."
];

const TERMS_RISK_IDS = [
  "forced_arbitration",
  "company_seat_venue",
  "terms_change_without_notice",
  "termination_forfeiture",
  "short_notice_change",
  "broad_liability_exclusion",
  "perpetual_content_license",
  "terms_ai_training"
];
const TERMS_POSITIVE_IDS = ["consumer_domicile_court", "advance_notice", "refund_rules", "statutory_liability_only"];

test("the neutral terms wrappers are terms documents with no findings", () => {
  for (const result of [ko(), en()]) {
    assert.equal(result.ok, true);
    assert.equal(result.kind, "terms");
    assert.deepEqual(result.risks, []);
    assert.deepEqual(result.positives, []);
    assert.deepEqual(result.dataCategories, []);
    assert.equal(result.level, "low");
    assert.equal(result.score, 15);
  }
});

test("the KFTC consumer-domicile court clause is a positive, not a venue risk", () => {
  const result = ko("제소 당시의 이용자의 주소에 의하고, 주소가 없는 경우에는 거소를 관할하는 지방법원의 전속관할로 합니다.");

  assert.equal(ids(result.risks).includes("company_seat_venue"), false);
  assert.deepEqual(result.risks, []);
  assert.ok(ids(result.positives).includes("consumer_domicile_court"), JSON.stringify(ids(result.positives)));
  assert.equal(result.level, "low");
});

test("an exclusive venue at the company's seat is high", () => {
  const result = ko("본 약관과 관련된 분쟁은 회사의 본사 소재지를 관할하는 법원을 전속관할로 합니다.");

  assert.deepEqual(ids(result.risks), ["company_seat_venue"]);
  assert.equal(result.risks[0].severity, "high");
  assert.equal(result.level, "high");
  assert.equal(ids(result.positives).includes("consumer_domicile_court"), false);
});

test("mandatory arbitration with a class waiver is high; arbitration alone or an opt-out sentence alone is not", () => {
  const forced = en("You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.");
  const alone = en("Any dispute arising from these Terms will be resolved by binding arbitration.");
  const optOut = en("You may opt out of arbitration within 30 days.");

  assert.deepEqual(ids(forced.risks), ["forced_arbitration"]);
  assert.equal(forced.risks[0].severity, "high");
  assert.equal(forced.level, "high");
  assert.deepEqual(alone.risks, []);
  assert.equal(alone.level, "low");
  assert.deepEqual(optOut.risks, []);
  assert.notEqual(optOut.level, "high");
});

test("arbitration and the class waiver may sit in different sentences of the document", () => {
  const both = en(
    "Any dispute arising from these Terms will be resolved by binding arbitration.",
    "YOU AND WE AGREE THAT ANY ARBITRATION WILL BE CONDUCTED ONLY ON AN INDIVIDUAL BASIS AND NOT IN A CLASS OR REPRESENTATIVE ACTION."
  );
  const waiverOnly = en("You waive any right to participate in a class action.");

  assert.deepEqual(ids(both.risks), ["forced_arbitration"]);
  assert.match(both.risks[0].evidence, /binding arbitration/u);
  assert.deepEqual(waiverOnly.risks, []);
});

test("an opt-out window for the arbitration agreement is told to the user in the advice", async () => {
  const lines = [
    "You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.",
    "You may opt out of this arbitration agreement by emailing us.",
    "The opt-out notice must be sent within 30 days of your first use of the service."
  ];
  const changeOnly = [
    "You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.",
    "If we make a material change to the arbitration agreement, you may opt out of that change within 30 days."
  ];
  const massArbitrationOnly = [
    "You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.",
    "Option One: you and we may opt out of arbitration and have the case heard in court.",
    "You may opt out of arbitration by emailing us within 30 days after the conclusion of the second global mediation session."
  ];
  try {
    await setLocalePreference("ko");
    const koWindow = en(...lines).risks.find((risk) => risk.id === "forced_arbitration");
    const koNoWindow = en(...changeOnly).risks.find((risk) => risk.id === "forced_arbitration");
    assert.match(koWindow.advice, /거부/u);
    assert.match(koWindow.advice, /요\.?$/u);
    assert.doesNotMatch(koNoWindow.advice, /거부할 수 있는 기간/u);
    assert.notEqual(koWindow.advice, koNoWindow.advice);
    const koMass = en(...massArbitrationOnly).risks.find((risk) => risk.id === "forced_arbitration");
    assert.equal(koMass.advice, koNoWindow.advice);
    // The company opting a case out is not the user's window.
    const companyOptOut = en(
      "You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.",
      "We may opt your case out of arbitration by sending a notice of intent to opt out to your counsel within 14 days."
    ).risks.find((risk) => risk.id === "forced_arbitration");
    assert.equal(companyOptOut.advice, koNoWindow.advice);
    await setLocalePreference("en");
    const enWindow = en(...lines).risks.find((risk) => risk.id === "forced_arbitration");
    assert.match(enWindow.advice, /opt out/iu);
  } finally {
    await setLocalePreference("auto");
  }
});

test("seven days' notice of a terms change is a positive; change without notice is high", () => {
  const notice = ko("회사는 약관을 개정할 경우 적용일자 7일 전부터 공지합니다.");
  const silent = en("We may modify these Terms at any time without notice.");

  assert.deepEqual(notice.risks, []);
  assert.ok(ids(notice.positives).includes("advance_notice"));
  assert.deepEqual(ids(silent.risks), ["terms_change_without_notice"]);
  assert.equal(silent.level, "high");
});

test("a change at any time is not short notice when the document promises advance notice elsewhere", () => {
  const anyTime = en("We may change these Terms at any time.");
  const withNotice = en(
    "We may change these Terms at any time.",
    "If we make material changes, we will notify you at least 30 days before they take effect."
  );

  assert.deepEqual(ids(anyTime.risks), ["short_notice_change"]);
  assert.equal(anyTime.level, "medium");
  assert.deepEqual(withNotice.risks, []);
  assert.ok(ids(withNotice.positives).includes("advance_notice"));
});

test("liability excluded only for force majeure or user fault is a positive; total exclusion is medium", () => {
  const statutory = ko("회사는 천재지변 또는 이용자의 귀책사유로 인한 손해에 대하여 책임을 지지 않습니다.");
  const total = ko("회사는 서비스 이용과 관련하여 어떠한 책임도 지지 않습니다.");
  const both = ko(
    "회사는 천재지변 또는 이용자의 귀책사유로 인한 손해에 대하여 책임을 지지 않습니다.",
    "회사는 서비스 이용과 관련하여 어떠한 책임도 지지 않습니다."
  );

  assert.deepEqual(statutory.risks, []);
  assert.ok(ids(statutory.positives).includes("statutory_liability_only"));
  assert.deepEqual(ids(total.risks), ["broad_liability_exclusion"]);
  assert.equal(total.risks[0].severity, "medium");
  assert.equal(total.level, "medium");
  // The positive would be untrue next to a total exclusion.
  assert.equal(ids(both.positives).includes("statutory_liability_only"), false);
});

test("an exclusion of direct damages is not total when the document caps liability", () => {
  const exclusion = "IN NO EVENT SHALL THE COMPANY BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL OR CONSEQUENTIAL DAMAGES ARISING FROM YOUR USE OF THE SERVICE.";
  const uncapped = en(exclusion);
  const capped = en(exclusion, "In no event shall our total liability exceed one hundred U.S. dollars ($100).");

  assert.deepEqual(ids(uncapped.risks), ["broad_liability_exclusion"]);
  assert.deepEqual(capped.risks, []);
});

test("a perpetual, irrevocable licence to sell user content is medium", () => {
  const result = en("You grant us a perpetual, irrevocable, worldwide license to use, modify and sell your content.");

  assert.deepEqual(ids(result.risks), ["perpetual_content_license"]);
  assert.equal(result.risks[0].severity, "medium");
  assert.equal(result.level, "medium");
});

test("termination at will is high only with forfeiture, which may follow in the next sentence", () => {
  const nextSentence = en(
    "We may terminate your account at any time for any reason.",
    "Upon termination, you will lose access to any purchased content and will not receive a refund."
  );
  const paidFees = en(
    "We may terminate this Agreement and your access to the Service at any time without cause.",
    "Fees already paid are non-refundable."
  );
  const atWillOnly = en("We may terminate your account at any time for any reason.");
  const unrelatedRefund = en(
    "We may terminate your account at any time for any reason.",
    "Gift cards are non-refundable."
  );
  const forCause = en(
    "We may suspend your account if you violate these Terms.",
    "Upon termination, any unused credits will be forfeited."
  );

  assert.deepEqual(ids(nextSentence.risks), ["termination_forfeiture"]);
  assert.equal(nextSentence.level, "high");
  assert.deepEqual(ids(paidFees.risks), ["termination_forfeiture"]);
  assert.deepEqual(atWillOnly.risks, []);
  assert.deepEqual(unrelatedRefund.risks, []);
  assert.deepEqual(forCause.risks, []);
});

test("a 서비스 이용약관 titled document is judged by the terms rules only", () => {
  const text = koDoc(
    "회사는 이용자의 개인정보를 데이터 브로커에게 판매합니다.",
    "회사는 맞춤형 광고를 위해 행태정보를 수집합니다.",
    "회사는 이용자의 이름, 이메일, 휴대전화 번호를 수집합니다."
  );
  const result = analyzePolicy(text, { title: KO_TITLE });
  const asPrivacy = analyzePolicy(text.replace(KO_TITLE, "개인정보 처리방침"), { title: "개인정보 처리방침" });

  assert.equal(result.ok, true);
  assert.equal(result.kind, "terms");
  for (const id of ids(result.risks)) {
    assert.ok(TERMS_RISK_IDS.includes(id), id);
  }
  assert.deepEqual(result.dataCategories, []);
  assert.equal(asPrivacy.kind, "privacy");
  assert.ok(ids(asPrivacy.risks).includes("sells_data"), "the same text as a privacy policy keeps its privacy findings");
});

test("a model Korean terms document is low with its protective clauses credited", () => {
  const result = analyzePolicy(probe("model-terms-ko.txt"), { title: KO_TITLE });

  assert.equal(result.ok, true);
  assert.equal(result.kind, "terms");
  assert.equal(result.level, "low", JSON.stringify(ids(result.risks)));
  assert.deepEqual(result.risks, []);
  for (const id of TERMS_POSITIVE_IDS) {
    assert.ok(ids(result.positives).includes(id), `${id} in ${JSON.stringify(ids(result.positives))}`);
  }
});

test("a hostile English terms document is high with every terms risk and plain text in both languages", async () => {
  try {
    await setLocalePreference("ko");
    const koResult = analyzePolicy(probe("hostile-terms-en.txt"), { title: EN_TITLE });
    await setLocalePreference("en");
    const enResult = analyzePolicy(probe("hostile-terms-en.txt"), { title: EN_TITLE });

    assert.equal(koResult.kind, "terms");
    assert.equal(koResult.level, "high");
    assert.equal(koResult.score, 85);
    assert.deepEqual([...ids(koResult.risks)].sort(), [...TERMS_RISK_IDS].sort());
    assert.equal(koResult.risks[0].severity, "high");
    for (const [koRisk, enRisk] of koResult.risks.map((risk, index) => [risk, enResult.risks[index]])) {
      assert.equal(koRisk.id, enRisk.id);
      assert.match(koRisk.title, /[가-힣]/u, koRisk.id);
      assert.match(koRisk.detail, /[가-힣]/u, koRisk.id);
      assert.match(koRisk.advice, /요\.?$/u, koRisk.id);
      assert.doesNotMatch(`${koRisk.title} ${koRisk.detail} ${koRisk.advice}`, /확인하세요|확인해야|검토하세요/u, koRisk.id);
      assert.doesNotMatch(`${enRisk.title} ${enRisk.detail} ${enRisk.advice}`, /[가-힣]/u, enRisk.id);
      assert.ok(enRisk.detail && enRisk.advice, enRisk.id);
      assert.ok(koRisk.evidence.length > 0 && koRisk.evidence.length <= 240, koRisk.id);
    }
    // Terms have no data categories, so the summary does not talk about collected data.
    assert.doesNotMatch(enResult.summary, /collection|personal data category/iu);

    await setLocalePreference("ko");
    const koModel = analyzePolicy(probe("model-terms-ko.txt"), { title: KO_TITLE });
    await setLocalePreference("en");
    const enModel = analyzePolicy(probe("model-terms-ko.txt"), { title: KO_TITLE });
    for (const [koPositive, enPositive] of koModel.positives.map((item, index) => [item, enModel.positives[index]])) {
      assert.match(koPositive.title, /[가-힣]/u, koPositive.id);
      assert.doesNotMatch(enPositive.title, /[가-힣]/u, enPositive.id);
    }
    assert.doesNotMatch(koModel.summary, /개인정보 항목|수집 가능성/u);
  } finally {
    await setLocalePreference("auto");
  }
});

// Permanent terms sentence corpus: brief cases, controller paraphrases,
// review findings and near-paraphrases in both directions. An entry has
// "text" (one sentence) or "lines" (a short document). "none" for risk: no
// risk may fire; "none" for positive: no positive may be credited. "advice"
// ("optOut" or "default") pins which forced_arbitration advice is shown.
test("terms corpus: every sentence gets its expected level, risk and positive", async () => {
  const corpus = JSON.parse(readFileSync(new URL("./fixtures/terms-sentences.json", import.meta.url), "utf8"));
  try {
    await setLocalePreference("en");
    const optOutAdvice = en(...OPT_OUT_DOC).risks.find((risk) => risk.id === "forced_arbitration").advice;
    const mismatches = corpus.sentences.flatMap(({ text, lines, level, risk, positive, advice }) => {
      const sentences = lines || [text];
      const result = /[가-힣]/u.test(sentences.join("")) ? ko(...sentences) : en(...sentences);
      const risks = ids(result.risks);
      const positives = ids(result.positives);
      const riskOk = risk === "none" ? risks.length === 0 : risks.includes(risk);
      const positiveOk = positive === undefined ||
        (positive === "none" ? positives.length === 0 : positives.includes(positive));
      const shown = result.risks.find((item) => item.id === "forced_arbitration")?.advice;
      const adviceOk = advice === undefined || (advice === "optOut") === (shown === optOutAdvice);
      return result.ok && result.kind === "terms" && result.level === level && riskOk && positiveOk && adviceOk
        ? []
        : [`want ${level}/${risk}/${positive ?? "-"}/${advice ?? "-"} got ${result.kind}:${result.level}/${JSON.stringify(risks)}/${JSON.stringify(positives)}/${shown === optOutAdvice ? "optOut" : "default"}: ${sentences.join(" ⏎ ")}`];
    });
    assert.ok(corpus.sentences.length >= 90, String(corpus.sentences.length));
    assert.deepEqual(mismatches, []);
  } finally {
    await setLocalePreference("auto");
  }
});

// Ruling R17: page text is untrusted, so rule regexes must stay linear on
// long runs of their own trigger words.
test("terms rules finish quickly on adversarial runs of trigger words", () => {
  const fill = (unit, length = 120_000) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  const runs = [
    "binding ",
    "binding, final and ",
    "final and binding individual confidential mandatory ",
    "resolved by binding, final and ",
    "submit claims to binding final ",
    "we are not liable for any damages, but we are ",
    "we are not liable to you or any third party or ",
    "liability exceed liability limited to ",
    "change , , modify these ",
    "회사는 언제든지 계정을 해지 포인트는 소멸되지 않고 ",
    "고의 또는 중대한 과실로 인한 경우를 제외하고 어떠한 손해에 대해서도 ",
    // With the 서비스 scope, so the carve-out and exception readers run too.
    "서비스 이용과 관련하여 고의 또는 중대한 과실로 인한 경우를 제외하고 어떠한 손해에 대해서도 책임을 지지 않으며 ",
    "서울중앙지방법원을 관할법원으로 ",
    "관할법원은 서울중앙지방법원으로 하며 관할법원이 없는 경우 ",
    "binding arbitration, except that either party may choose ",
    "not liable for any damages of any kind arising from your use of the service, but we're ",
    "neither we nor any third-party provider will be liable to you or any other user or ",
    "credits will not expire or be forfeited or ",
    "change these terms of any promotion at any time with two weeks' notice ",
    // Fix round 1 additions.
    "In no event, the company shall be liable for any damages whatsoever, including loss caused by advertisers including ",
    "you must give us one month's notice and we will notify you a week before you must give us ",
    "다만 이용자의 고의 또는 중대한 과실로 인한 경우는 제외하고 회사의 고의 또는 과실 및 ",
    "You and we may choose binding arbitration except that the company may elect "
  ];
  // A class waiver makes the arbitration matcher run on every sentence.
  const waiver = "You waive any right to participate in a class action against us.";
  const koWaiver = "이용자는 회사를 상대로 집단소송을 제기하지 않기로 합니다.";
  for (const unit of runs) {
    const started = performance.now();
    const result = /[가-힣]/u.test(unit) ? ko(koWaiver, fill(unit)) : en(waiver, fill(unit));
    const elapsed = performance.now() - started;
    assert.equal(result.ok, true, unit);
    assert.equal(result.kind, "terms", unit);
    assert.ok(elapsed < 1_000, `${unit.trim()}: ${elapsed.toFixed(0)} ms`);
  }
});

// Task 7 deferral: a fetched page often names itself only in <title>.
test("a terms page named only in its title is judged as terms", () => {
  const enBody = [
    "Welcome to Example.",
    "By using the service you agree to these terms.",
    "All disputes will be resolved by binding arbitration, and you waive any right to participate in a class action.",
    "These terms are governed by the laws of the State of New York."
  ].join("\n");
  const koBody = [
    "제1조(목적) 이 약관은 회사가 제공하는 서비스의 이용 조건과 절차를 정합니다.",
    "이용자는 이 약관에 동의함으로써 서비스를 이용할 수 있습니다.",
    "회사는 서비스 이용과 관련하여 이용자에게 발생한 어떠한 손해에 대해서도 책임을 지지 않습니다.",
    "이 약관은 대한민국 법을 준거법으로 하며, 관할 법원은 민사소송법에 따릅니다."
  ].join("\n");
  const en = analyzePolicy(enBody, { title: "Terms of Service | Example" });
  assert.equal(en.ok, true, en.status);
  assert.equal(en.kind, "terms");
  assert.equal(en.level, "high");
  const ko = analyzePolicy(koBody, { title: "서비스 이용약관" });
  assert.equal(ko.ok, true, ko.status);
  assert.equal(ko.kind, "terms");
  assert.equal(ko.level, "medium");
  // A title alone does not make an article a policy.
  const article = analyzePolicy("Our team went hiking last weekend.\nThe weather was great.", { title: "Terms of Service" });
  assert.equal(article.ok, false);
});

test("the short-notice finding also covers terms that promise no notice period at all", async () => {
  try {
    await setLocalePreference("en");
    const risk = en("We may change these Terms from time to time at our sole discretion.").risks.find((item) => item.id === "short_notice_change");
    assert.ok(risk);
    assert.match(risk.detail, /no set notice period/u);
    await setLocalePreference("ko");
    const koRisk = ko("회사는 언제든지 이 약관을 변경할 수 있습니다.").risks.find((item) => item.id === "short_notice_change");
    assert.ok(koRisk);
    assert.match(koRisk.detail, /예고 기간 없이/u);
  } finally {
    await setLocalePreference("auto");
  }
});

// Ruling R39: a watched document keeps the kind it was saved as. The caller
// passes that kind and the rules follow it, whatever the title now says.
test("a known document kind decides the rules, over the title and text", () => {
  const text = [
    "Welcome to Example Store. Please read these conditions carefully before using our services.",
    "By using Example Store services, you agree to be bound by the following conditions.",
    "Our privacy notice explains how we collect and use your personal information when you use our services.",
    "You are responsible for maintaining the confidentiality of your account and password.",
    "Any dispute or claim relating in any way to your use of our services will be resolved by binding arbitration, rather than in court.",
    "You agree that any dispute resolution proceedings will be conducted only on an individual basis and not in a class, consolidated or representative action."
  ].join("\n");
  const asTerms = analyzePolicy(text, { title: "Privacy Policy", kind: "terms" });
  assert.equal(asTerms.ok, true);
  assert.equal(asTerms.kind, "terms");
  assert.deepEqual(ids(asTerms.risks), ["forced_arbitration"]);
  const asPrivacy = analyzePolicy(enDoc("Any dispute will be resolved by binding arbitration and you waive any class action."), {
    title: EN_TITLE,
    kind: "privacy"
  });
  assert.equal(asPrivacy.kind, "privacy");
  assert.deepEqual(ids(asPrivacy.risks), []);
  // Anything else is not a kind: the title and text decide as before.
  assert.equal(analyzePolicy(text, { title: "Privacy Policy", kind: "unknown" }).kind, "privacy");
  assert.equal(analyzePolicy(text, { title: "Conditions of Use", kind: "" }).kind, "terms");
});

// R38b (final review): a document that names neither kind takes the kind of
// the link that led to it; a document that names its kind keeps it.
test("a kind hint decides only when the title and text name neither kind", () => {
  const unnamed = [
    "Welcome to Example Store. Please read these conditions carefully before using our services.",
    "By using Example Store services, you agree to be bound by the following conditions.",
    "Our privacy notice explains how we collect and use your personal information when you use our services.",
    "You are responsible for maintaining the confidentiality of your account and password.",
    "Any dispute or claim relating in any way to your use of our services will be resolved by binding arbitration, rather than in court.",
    "You agree that any dispute resolution proceedings will be conducted only on an individual basis and not in a class, consolidated or representative action."
  ].join("\n");
  const hinted = analyzePolicy(unnamed, { title: "Example Store", kindHint: "terms" });
  assert.equal(hinted.kind, "terms");
  assert.deepEqual(ids(hinted.risks), ["forced_arbitration"]);
  assert.equal(analyzePolicy(unnamed, { title: "Example Store" }).kind, "privacy", "without a hint, unknown reads as privacy");
  assert.equal(analyzePolicy(unnamed, { title: "Privacy Policy", kindHint: "terms" }).kind, "privacy", "a named document keeps its kind");
  assert.equal(analyzePolicy(enDoc(), { title: EN_TITLE, kindHint: "privacy" }).kind, "terms");
  assert.equal(analyzePolicy(unnamed, { title: "Example Store", kindHint: "cookies" }).kind, "privacy");
});
