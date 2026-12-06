import assert from "node:assert/strict";
import test from "node:test";
import {
  extractPolicySections,
  analyzeObservationDelta,
  analyzePolicy,
  MAX_POLICY_ANALYSIS_CHARS,
  policySectionTitle,
  riskTitle
} from "../src/analyzer.js";
import { classifyVendorHost } from "../src/vendorRules.js";
import { setLocalePreference } from "../src/i18n.js";

test("detects data categories and user-hostile practices", () => {
  const result = analyzePolicy(`
    We collect your name, email, phone number, IP address, cookie identifiers, location, and payment information.
    We may share or transfer this information to third parties and partners for advertising and analytics.
    We sell personal information to data brokers.
  `);

  assert.equal(result.ok, true);
  assert.equal(result.level, "high");
  assert.ok(result.dataCategories.some((category) => category.id === "contact"));
  assert.ok(result.dataCategories.some((category) => category.id === "payment"));
  assert.ok(result.risks.some((risk) => risk.id === "sells_data"));
  assert.ok(result.risks.some((risk) => risk.id === "affiliate_marketing_sharing"));
  assert.ok(result.policySections.some((section) => section.id === "third_party" && section.found));
});

test("handles Korean policy language", () => {
  const result = analyzePolicy(`
    회사는 회원가입 시 이름, 이메일, 전화번호, 쿠키, 접속 로그, 위치 정보를 수집합니다.
    개인정보는 목적 달성 후 파기하나 관계 법령에 따라 필요한 기간 보관할 수 있습니다.
    회원은 동의 철회 및 회원탈퇴를 요청할 수 있으며, 회사는 암호화와 접근통제를 적용합니다.
  `);

  assert.equal(result.ok, true);
  assert.ok(result.dataCategories.some((category) => category.id === "identity"));
  assert.ok(result.dataCategories.some((category) => category.id === "device"));
  assert.ok(result.positives.some((item) => item.id === "rights_explained"));
  assert.ok(result.risks.some((risk) => risk.id === "retention_vague"));
  assert.equal(result.level, "medium");
});

test("rejects empty text", () => {
  const result = analyzePolicy("   ");

  assert.equal(result.ok, false);
  assert.equal(result.message, "No text available to analyze.");
});

test("compares tracking activity after a saved snapshot", () => {
  const snapshot = {
    label: "after reject",
    createdAt: 1000,
    requestCount: 1,
    cookieCount: 0
  };
  const result = analyzeObservationDelta(
    snapshot,
    [
      {
        timeStamp: 800,
        url: "https://service.example.com/app",
        host: "service.example.com",
        method: "GET"
      },
      {
        timeStamp: 1200,
        url: "https://www.google-analytics.com/g/collect",
        host: "www.google-analytics.com",
        method: "GET"
      },
      {
        timeStamp: 1300,
        url: "https://api.example.com/profile",
        host: "api.example.com",
        method: "POST"
      }
    ],
    [
      {
        timeStamp: 1400,
        name: "_ga",
        domain: ".example.com",
        timingConfidence: "observed",
        partitionKey: { topLevelSite: "https://service.example.com" },
        removed: false
      }
    ]
  );

  assert.equal(result.hasSnapshot, true);
  assert.equal(result.trackingRequestDelta, 1);
  assert.equal(result.trackingCookieDelta, 1);
  assert.ok(result.findings.some((finding) => finding.id === "tracking_after_snapshot"));
  assert.ok(result.findings.some((finding) => finding.id === "write_request_after_snapshot"));
});

test("extracts structured policy sections", () => {
  const sections = extractPolicySections(`
    수집하는 개인정보 항목
    회사는 이름, 이메일, 전화번호, 쿠키 및 접속 로그를 수집합니다.

    개인정보의 보유 및 파기
    회원 탈퇴 시 지체 없이 파기하나 관계 법령에 따라 3년간 보관할 수 있습니다.

    제3자 제공 및 처리위탁
    회사는 결제 처리를 위해 결제대행사에 개인정보 처리를 위탁할 수 있습니다.

    쿠키와 맞춤형 광고
    회사는 쿠키와 행태정보를 이용하여 맞춤형 광고를 제공할 수 있으며 사용자는 거부할 수 있습니다.
  `);

  assert.ok(sections.some((section) => section.id === "collected_data" && section.found));
  assert.ok(sections.some((section) => section.id === "retention" && section.found));
  assert.ok(sections.some((section) => section.id === "third_party" && section.found));
  assert.ok(sections.some((section) => section.id === "cookies_tracking" && section.found));
});

test("requires sharing target and action in the same non-negated context", () => {
  const servicePurpose = analyzePolicy("We collect your email to provide the service.");
  const separatedSignals = analyzePolicy(
    "We collect your email. We work with advertisers. We provide a reliable service to customers."
  );
  const negativeDisclosure = analyzePolicy(
    "We do not sell or share personal information with advertisers."
  );
  const positiveDisclosure = analyzePolicy(
    "We may share personal information with advertisers for their own marketing."
  );
  const hasRisk = (result, id) => result.risks.some((risk) => risk.id === id);

  assert.equal(servicePurpose.ok, true);
  assert.deepEqual(servicePurpose.risks, []);
  assert.deepEqual(separatedSignals.risks, []);
  assert.equal(hasRisk(negativeDisclosure, "ad_partner_sharing"), false);
  assert.equal(hasRisk(negativeDisclosure, "sells_data"), false);
  assert.ok(negativeDisclosure.positives.some((item) => item.id === "no_sale"));
  assert.equal(hasRisk(positiveDisclosure, "ad_partner_sharing"), true);
});

test("preserves a positive sharing action after a separately negated action", () => {
  const english = analyzePolicy(
    "We collect email. We do not sell and may share personal information with third parties for advertising."
  );
  const korean = analyzePolicy(
    "회사는 이메일을 수집합니다. 개인정보를 판매하지 않으며 광고주에게 제공합니다."
  );

  assert.equal(english.risks.some((risk) => risk.id === "affiliate_marketing_sharing"), true);
  assert.equal(english.risks.some((risk) => risk.id === "sells_data"), false);
  assert.equal(korean.risks.some((risk) => risk.id === "ad_partner_sharing"), true);
  assert.equal(korean.risks.some((risk) => risk.id === "sells_data"), false);
});

test("keeps a wrapped sharing sentence in one risk context", () => {
  const result = analyzePolicy(
    "We collect email.\nWe may share personal information\nwith advertisers for their own marketing."
  );

  assert.equal(result.risks.some((risk) => risk.id === "ad_partner_sharing"), true);
});

test("does not treat children's-privacy sections as risks", () => {
  const english = analyzePolicy(
    "We do not knowingly collect personal information from children under 13."
  );
  const korean = analyzePolicy(
    "회사는 만 14세 미만 아동의 개인정보를 수집하지 않습니다."
  );
  const guardianConsent = analyzePolicy(
    "회사는 만 14세 미만 아동의 개인정보를 처리하는 경우 법정대리인의 동의를 받습니다."
  );

  for (const result of [english, korean, guardianConsent]) {
    assert.equal(result.ok, true);
    assert.deepEqual(result.risks, []);
    assert.equal(result.level, "low");
  }
});

test("makes any high-severity finding an overall high level", () => {
  const result = analyzePolicy(
    "We sell personal information to data brokers."
  );

  assert.equal(result.risks[0].severity, "high");
  assert.equal(result.overallSeverity, "high");
  assert.equal(result.level, "high");
  assert.equal(result.score, 85);
  assert.match(result.summary, /High|높음/);
});

test("returns an explicit unknown state for ordinary non-policy page text", () => {
  const result = analyzePolicy(
    "Welcome to our workspace. Build projects with your team and ship faster today."
  );

  assert.equal(result.ok, false);
  assert.equal(result.status, "not_policy");
  assert.equal(result.level, "unknown");
  assert.equal(result.score, null);
});

test("does not accept a policy footer link or bare title as policy body", () => {
  const footer = analyzePolicy(
    "Welcome to our shop. Browse products and contact support. About Careers Privacy Policy Terms of Service Copyright 2026."
  );
  const bareTitle = analyzePolicy("Privacy Policy");
  const koreanBareTitle = analyzePolicy("개인정보 처리방침");

  assert.equal(footer.status, "not_policy");
  assert.equal(bareTitle.status, "not_policy");
  assert.equal(koreanBareTitle.status, "not_policy");
});

test("does not combine ordinary page copy with weak policy footer signals", () => {
  const wikipediaStyleFooter = analyzePolicy(
    "Wikipedia helps people find public knowledge. By using this site, you agree to the Terms of Use and Privacy Policy."
  );
  const koreanFooter = analyzePolicy(
    "새로운 소식과 공개 자료를 확인하세요. 서비스를 계속 사용하면 이용약관에 동의하며 개인정보 처리방침을 확인할 수 있습니다."
  );
  const genericDataCopy = analyzePolicy(
    "We use data to rank public search results. Explore articles and community projects. Privacy Policy Terms of Use."
  );
  const genericRightsCopy = analyzePolicy(
    "Visitors have the right to access public articles. Explore community projects. Privacy Policy Terms of Use."
  );
  const headerBeforeGenericCopy = analyzePolicy(
    "Privacy Policy Terms of Use. We use data to rank public search results. Explore community projects."
  );
  const headerBeforeExpositoryCopy = analyzePolicy(
    "Privacy Policy Terms of Use. This article explains how Acme collects personal information from public court records."
  );
  const headerBeforePageCopy = analyzePolicy(
    "Privacy Policy Terms of Use. This page describes how Acme collects personal information from public court records."
  );
  const headerBeforeLearningCopy = analyzePolicy(
    "Privacy Policy Terms of Use. Learn how Acme collects personal information from public court records."
  );
  const emailButtonCopy = analyzePolicy(
    "Use the email button to share this article with friends."
  );

  for (const result of [
    wikipediaStyleFooter,
    koreanFooter,
    genericDataCopy,
    genericRightsCopy,
    headerBeforeGenericCopy,
    headerBeforeExpositoryCopy,
    headerBeforePageCopy,
    headerBeforeLearningCopy,
    emailButtonCopy
  ]) {
    assert.equal(result.status, "not_policy");
    assert.equal(result.score, null);
    assert.equal(result.level, "unknown");
  }
});

test("requires substantive context for ambiguous data and terms language", () => {
  const ordinaryDataCopy = analyzePolicy("We use data to rank public search results.");
  const ordinaryDeveloperCopy = analyzePolicy(
    "This guide explains intellectual property concepts for application developers."
  );
  const ordinaryAcceptableUseCopy = analyzePolicy(
    "This article compares acceptable use approaches for online communities."
  );
  const contextualDataPolicy = analyzePolicy(
    "Privacy Policy. Introduction. We process information when you create an account."
  );
  const headingFreeDataPolicy = analyzePolicy(
    "We collect information about you when you create an account."
  );
  const contextualTerms = analyzePolicy(
    "Terms of Service. Acceptable use rules prohibit abuse. Intellectual property rights remain with their respective owners."
  );
  const ambiguousShortTerms = analyzePolicy(
    "Terms of Service. By using the service, you agree to these terms and agree to be bound."
  );
  const ambiguousKoreanTerms = analyzePolicy(
    "이용약관. 서비스를 이용하면 이 약관에 동의합니다."
  );

  assert.equal(ordinaryDataCopy.status, "not_policy");
  assert.equal(ordinaryDeveloperCopy.status, "not_policy");
  assert.equal(ordinaryAcceptableUseCopy.status, "not_policy");
  assert.equal(contextualDataPolicy.status, "analyzed");
  assert.equal(headingFreeDataPolicy.status, "analyzed");
  assert.equal(contextualTerms.status, "analyzed");
  assert.equal(ambiguousShortTerms.status, "not_policy");
  assert.equal(ambiguousKoreanTerms.status, "not_policy");
});

test("recognizes privacy-specific rights without accepting ordinary access language", () => {
  const privacyRights = analyzePolicy(
    "Privacy Policy. You have the right to access your personal information."
  );
  const ordinaryAccess = analyzePolicy(
    "Privacy Policy Terms of Use. Visitors have the right to access public articles."
  );

  assert.equal(privacyRights.status, "analyzed");
  assert.equal(ordinaryAccess.status, "not_policy");
});

test("recognizes named-company, reduced-passive, and Korean list-style policies", () => {
  const namedCompany = analyzePolicy(
    "Privacy Policy. Acme collects personal information when you register an account."
  );
  const namedCorporation = analyzePolicy(
    "Privacy Policy. Example Corporation processes personal data to provide the service."
  );
  const reducedPassive = analyzePolicy(
    "Privacy Policy. Personal data collected from you includes your email address."
  );
  const namedCompanyUse = analyzePolicy(
    "Privacy Policy. Acme uses personal information to provide its products."
  );
  const passiveUse = analyzePolicy(
    "Privacy Policy. Your personal information may be used to provide the service."
  );
  const koreanHeading = analyzePolicy(
    "개인정보 처리방침. 개인정보 수집 및 이용. 수집 항목: 이름, 이메일, 전화번호."
  );
  const koreanList = analyzePolicy(
    "개인정보 처리방침. 개인정보 수집 항목: 이름, 이메일. 이용 목적: 회원 관리."
  );

  for (const result of [
    namedCompany,
    namedCorporation,
    reducedPassive,
    namedCompanyUse,
    passiveUse,
    koreanHeading,
    koreanList
  ]) {
    assert.equal(result.status, "analyzed");
  }
});

test("recognizes provider termination clauses with standard reservation language", () => {
  const namedProvider = analyzePolicy(
    "Terms of Service. Acme reserves the right to terminate your account for material violations."
  );
  const genericProvider = analyzePolicy(
    "Terms of Service. The company reserves the right to suspend your account for abuse."
  );
  const userClosureHelp = analyzePolicy(
    "Terms of Service Privacy Policy. You may close your account from Settings at any time."
  );

  assert.equal(namedProvider.status, "analyzed");
  assert.equal(genericProvider.status, "analyzed");
  assert.equal(userClosureHelp.status, "not_policy");
});

test("recognizes concrete data fields in passive privacy disclosures", () => {
  const disclosures = [
    "Privacy Policy. Your email address is collected when you create an account.",
    "Privacy Notice. Your name is stored while your account remains active.",
    "Privacy Policy. A phone number may be collected for account recovery.",
    "Cookie Policy. A cookie is stored on your device to remember your preferences.",
    "Privacy Policy. Location is collected to provide nearby results.",
    "Privacy Policy. Payment information is processed to complete purchases."
  ];

  for (const disclosure of disclosures) {
    assert.equal(analyzePolicy(disclosure).status, "analyzed", disclosure);
  }
});

test("recognizes request-style privacy rights and Korean liability disclaimers", () => {
  const deletionRight = analyzePolicy(
    "Privacy Policy. You may request deletion of your personal information at any time."
  );
  const combinedRights = analyzePolicy(
    "Privacy Policy. You can access, correct, or erase your personal information."
  );
  const koreanLiability = analyzePolicy(
    "이용약관. 회사는 간접 손해에 대한 책임을 지지 않습니다."
  );

  assert.equal(deletionRight.status, "analyzed");
  assert.equal(combinedRights.status, "analyzed");
  assert.ok(combinedRights.positives.some((item) => item.id === "rights_explained"));
  // Liability clauses are judged by the terms rules (separate model), not here.
  assert.equal(koreanLiability.status, "analyzed");
});

test("does not treat account-help imperatives as privacy rights or data practices", () => {
  const accessHelp = analyzePolicy(
    "Privacy Policy Terms of Service. Account settings. Access your account information from the profile menu. Update your avatar and contact support."
  );
  const correctionHelp = analyzePolicy(
    "Privacy Policy Terms of Service. Account settings. Correct your account information in the profile editor."
  );
  const deletionHelp = analyzePolicy(
    "Privacy Policy Terms of Service. Account settings. Delete your account information from Settings at any time."
  );
  const infinitiveHelp = analyzePolicy(
    "Privacy Policy Terms of Service. To delete your account information, open Settings and choose Delete."
  );
  const howToHelp = analyzePolicy(
    "Privacy Policy Terms of Service. How to delete your account information from the profile menu."
  );
  const gerundHelp = analyzePolicy(
    "Privacy Policy Terms of Service. Deleting your account information removes saved preferences."
  );
  const clickHelp = analyzePolicy(
    "Privacy Policy Terms of Service. Click Delete to remove your account information from this device."
  );
  const modalAccessHelp = analyzePolicy(
    "Privacy Policy Terms of Service. You can access your account information from the profile menu."
  );

  for (const result of [
    accessHelp,
    correctionHelp,
    deletionHelp,
    infinitiveHelp,
    howToHelp,
    gerundHelp,
    clickHelp,
    modalAccessHelp
  ]) {
    assert.equal(result.status, "not_policy");
    assert.equal(result.score, null);
  }
});

test("does not infer policy clauses from descriptive articles or user tools", () => {
  const publicDatasetArticle = analyzePolicy(
    "We collect information about public monuments from libraries and publish it for readers."
  );
  const userTool = analyzePolicy(
    "The service helps you collect data from public APIs and visualize it."
  );
  const publicMapTool = analyzePolicy(
    "We collect information when you create a public map from open geographic records."
  );
  const searchTool = analyzePolicy(
    "We process data when you submit a search query to public archives."
  );
  const termsArticle = analyzePolicy(
    "This article compares acceptable use and intellectual property concepts for developers."
  );
  const arbitrationArticle = analyzePolicy(
    "This article explains how binding arbitration affects consumers."
  );
  const prescriptiveArbitrationGuide = analyzePolicy(
    "This guide explains why users must understand binding arbitration before choosing a phone plan."
  );
  const classActionArticle = analyzePolicy(
    "This article explains why consumers may waive valuable class action remedies."
  );

  for (const result of [
    publicDatasetArticle,
    userTool,
    publicMapTool,
    searchTool,
    termsArticle,
    arbitrationArticle,
    prescriptiveArbitrationGuide,
    classActionArticle
  ]) {
    assert.equal(result.status, "not_policy");
    assert.equal(result.score, null);
  }
});

test("does not discard real privacy practices that mention reports or news", () => {
  const creditReport = analyzePolicy(
    "Privacy Policy. We collect personal information from a credit report to review your application."
  );
  const fraudReport = analyzePolicy(
    "Privacy Policy. We collect your account data for a report and review it for fraud."
  );
  const newsPreferences = analyzePolicy(
    "Privacy Policy. We collect personal information about news you read to show relevant stories."
  );

  assert.equal(creditReport.status, "analyzed");
  assert.equal(fraudReport.status, "analyzed");
  assert.equal(newsPreferences.status, "analyzed");
});

test("recognizes inflected data-practice verbs in policy text", () => {
  const result = analyzePolicy(
    "The company collects personal information including email and phone."
  );

  assert.equal(result.ok, true);
  assert.ok(result.dataCategories.some((category) => category.id === "contact"));
});

test("matches data categories on token boundaries", () => {
  const interfacePolicy = analyzePolicy(
    "Privacy Policy. We process interface configuration data to provide the service."
  );
  const ipPolicy = analyzePolicy(
    "Privacy Policy. We collect personal information such as an IP address for account security."
  );
  const cookiePolicy = analyzePolicy(
    "Privacy Policy. We collect personal information through cookies."
  );

  assert.equal(interfacePolicy.dataCategories.some((category) => category.id === "biometric"), false);
  assert.equal(ipPolicy.dataCategories.some((category) => category.id === "contact"), false);
  assert.equal(ipPolicy.dataCategories.some((category) => category.id === "device"), true);
  assert.equal(cookiePolicy.dataCategories.some((category) => category.id === "device"), true);
});

test("matches vendor rules on hostname boundaries instead of substrings", () => {
  assert.equal(classifyVendorHost("https://js.stripe.com/v3").vendor, "Stripe");
  assert.equal(classifyVendorHost("https://evilstripe.com.attacker.test/v3").vendor, "Unknown");
  assert.equal(classifyVendorHost("https://stripe.com.attacker.test/v3").vendor, "Unknown");
});

test("detects personalised advertising only when it is not negated", () => {
  const noTargetedAds = analyzePolicy(
    "Privacy Policy. We collect email. We do not use personalized ads or targeted advertising."
  );
  const targetedAds = analyzePolicy(
    "Privacy Policy. We collect email. We use personalized ads for marketing."
  );
  const koreanNoTargetedAds = analyzePolicy(
    "개인정보 처리방침. 회사는 이메일을 수집합니다. 회사는 맞춤형 광고를 위한 행태정보를 수집하지 않습니다."
  );
  const koreanTargetedAds = analyzePolicy(
    "개인정보 처리방침. 회사는 이메일을 수집합니다. 회사는 맞춤형 광고를 위해 행태정보를 수집합니다."
  );
  const optOutOnly = analyzePolicy(
    "Privacy Policy. We collect email. Your browser can send a signal to opt out of targeted advertising."
  );

  assert.equal(noTargetedAds.risks.some((risk) => risk.id === "behavioral_ads"), false);
  assert.equal(targetedAds.risks.some((risk) => risk.id === "behavioral_ads"), true);
  assert.equal(targetedAds.level, "medium");
  assert.equal(koreanNoTargetedAds.risks.some((risk) => risk.id === "behavioral_ads"), false);
  assert.equal(koreanTargetedAds.risks.some((risk) => risk.id === "behavioral_ads"), true);
  assert.equal(optOutOnly.risks.some((risk) => risk.id === "behavioral_ads"), false);
});

test("does not turn negated or concrete policy safeguards into risks", () => {
  const result = analyzePolicy(`
    Privacy Policy. We collect email to provide the service.
    We do not transfer personal information outside your country.
    We do not require binding arbitration or a class action waiver.
    We delete personal information after the purpose is fulfilled.
    We use appropriate safeguards including encryption and access control.
  `);
  const korean = analyzePolicy(`
    개인정보 처리방침. 회사는 서비스 제공을 위해 이메일을 수집합니다.
    개인정보는 목적 달성 후 지체 없이 파기하며 국외로 이전하지 않습니다.
    회사는 강제 중재를 요구하지 않습니다.
  `);

  assert.deepEqual(result.risks, []);
  assert.equal(result.level, "low");
  assert.deepEqual(korean.risks, []);
  assert.equal(korean.level, "low");
});

test("flags vague retention but not mandated transfer or security sections", () => {
  const vague = analyzePolicy(`
    Privacy Policy. We collect email and retain it as long as necessary.
    We use reasonable security measures.
    We may transfer personal information outside your country.
  `);
  const concreteElsewhere = analyzePolicy(`
    Privacy Policy. We collect email and retain it as long as necessary.
    Account data is deleted 30 days after you close your account.
  `);

  assert.deepEqual(vague.risks.map((risk) => risk.id), ["retention_vague"]);
  assert.equal(vague.level, "medium");
  assert.deepEqual(concreteElsewhere.risks, []);
  assert.ok(concreteElsewhere.positives.some((item) => item.id === "concrete_retention"));
});

test("bounds attacker-controlled policy text and avoids repeated-token regex denial of service", { timeout: 6_000 }, () => {
  const adversarialInputs = [
    `Privacy Policy. We collect personal data. ${"change ".repeat(150_000)}`,
    `Privacy Policy. We collect personal data. ${"delete ".repeat(35_000)}`,
    `개인정보 처리방침. 회사는 개인정보를 수집합니다. ${"계정 ".repeat(80_000)}`
  ];
  const startedAt = performance.now();

  for (const input of adversarialInputs) {
    const result = analyzePolicy(input);
    assert.ok(input.length >= 200_000);
    assert.equal(result.ok, true);
    assert.ok(result.wordCount <= MAX_POLICY_ANALYSIS_CHARS);
  }

  assert.ok(performance.now() - startedAt < 3_500, "adversarial policy analysis exceeded the bounded runtime budget");
});

test("keeps policy-change matching local while preserving normal clause detection", () => {
  const localClause = analyzePolicy(
    "Privacy Policy. We collect personal data. We may change this policy at any time without notice."
  );
  const distantTokens = analyzePolicy(
    `Privacy Policy. We collect personal data. We may change ${"unrelated filler ".repeat(30)} this policy without notice.`
  );
  const withNotice = analyzePolicy(
    "Privacy Policy. We collect personal data. We may change this policy after giving notice."
  );

  assert.equal(localClause.risks.some((risk) => risk.id === "change_without_notice"), true);
  assert.equal(distantTokens.risks.some((risk) => risk.id === "change_without_notice"), false);
  assert.equal(withNotice.risks.some((risk) => risk.id === "change_without_notice"), false);
});

// Ruling R1: notifications name a risk by its short localized title, never its id.
test("every privacy and terms risk id has a short title in both languages", () => {
  const ids = [
    "sells_data", "ad_partner_sharing", "biometric_or_keystroke", "indefinite_retention",
    "change_without_notice", "behavioral_ads", "affiliate_marketing_sharing", "retention_vague",
    "ai_training", "sensitive_health_location", "forced_arbitration", "company_seat_venue",
    "terms_change_without_notice", "termination_forfeiture", "short_notice_change",
    "broad_liability_exclusion", "perpetual_content_license", "terms_ai_training"
  ];
  for (const id of ids) {
    const ko = riskTitle(id, "ko");
    const en = riskTitle(id, "en");
    assert.ok(ko && en, id);
    assert.notEqual(ko, id);
    assert.match(ko, /[가-힣]/, `${id}: ${ko}`);
    assert.doesNotMatch(en, /[가-힣]|_/, `${id}: ${en}`);
    assert.ok(ko.length <= 30 && en.length <= 60, `${id} should be short: ${ko} / ${en}`);
  }
  assert.equal(riskTitle("behavioral_ads", "ko"), "맞춤형 광고");
  assert.match(riskTitle("behavioral_ads", "en"), /personalized/i);
  // Old rule ids from saved snapshots have no title; callers drop them.
  assert.equal(riskTitle("broad_data_sharing", "en"), "");
  assert.equal(riskTitle("children", "ko"), "");
  assert.equal(riskTitle("toString", "en"), "");
});

test("every policy section id has a plain name in both languages", () => {
  const ids = [
    "collected_data", "purpose", "legal_basis", "retention", "third_party", "processors",
    "overseas_transfer", "automated_decision", "cookies_tracking", "user_rights", "security",
    "children", "dispute_liability"
  ];
  for (const id of ids) {
    const ko = policySectionTitle(id, "ko");
    const en = policySectionTitle(id, "en");
    assert.match(ko, /[가-힣]/, id);
    assert.doesNotMatch(en, /[가-힣]|_/, id);
    assert.doesNotMatch(ko, /처리위탁|행태정보|국외 이전|법적 근거/, `${id}: ${ko}`);
  }
  assert.equal(policySectionTitle("not_a_section", "en"), "");
});

test("a saved baseline is described by a label key, not stored text", () => {
  const delta = analyzeObservationDelta({ labelKey: "snapshotLabelUser", label: "사용자 기준", createdAt: 1 }, [], []);
  assert.equal(delta.snapshotLabelKey, "snapshotLabelUser");
  assert.equal("snapshotLabel" in delta, false);
});

test("matches tracker indicators on domain and path-token boundaries", () => {
  const benignRequests = [
    { host: "collective.example", url: "https://collective.example/api", method: "GET", timeStamp: 2 },
    { host: "pixelcraft.example", url: "https://pixelcraft.example/gallery", method: "GET", timeStamp: 2 },
    { host: "api.example", url: "https://api.example/analyticsreport", method: "GET", timeStamp: 2 }
  ];
  const realRequests = [
    { host: "analytics.example", url: "https://analytics.example/v1/events", method: "GET", timeStamp: 2 },
    { host: "api.metrics.example", url: "https://api.metrics.example/v1/collect", method: "GET", timeStamp: 2 }
  ];
  const snapshot = { createdAt: 1 };

  assert.equal(analyzeObservationDelta(snapshot, benignRequests, []).trackingRequestDelta, 0);
  assert.equal(analyzeObservationDelta(snapshot, realRequests, []).trackingRequestDelta, 2);
});

test("an observation snapshot counts only later requests, read from a host or a bare address", () => {
  const snapshot = { createdAt: 1000, requestCount: 1, cookieCount: 0 };
  const requests = [
    { url: "https://analytics.example/v1/events", timeStamp: 2000 },
    { url: "https://analytics.example/v1/events", host: "  .Metrics.Example. ", timeStamp: 2000 },
    { url: "not an address", timeStamp: 2000 },
    { url: "https://analytics.example/v1/events", timeStamp: 500 }
  ];
  const delta = analyzeObservationDelta(snapshot, requests, []);

  assert.equal(delta.requestDelta, 3);
  assert.equal(analyzeObservationDelta(null, requests, []).hasSnapshot, false);
  assert.equal(delta.trackingRequestDelta >= 1, true);
});

test("only cookies set after the snapshot, with trusted timing, count as new tracking", () => {
  const snapshot = { createdAt: 1000, requestCount: 0, cookieCount: 0 };
  const site = "https://shop.example";
  const trusted = (extra) => ({
    name: "_ga",
    timingConfidence: "observed",
    partitionKey: { topLevelSite: site },
    ...extra
  });
  const cookies = [
    trusted({ firstSetObservedAt: "1970-01-01T00:00:03.000Z", lastSetObservedAt: 4000 }),
    trusted({ name: "_fbp", firstObservedAt: 3000, lastObservedAt: 3500 }),
    trusted({ name: "_old", removed: true, firstObservedAt: 3000, lastObservedAt: 3000, deletedAt: 3000 }),
    trusted({ name: "_gone", removed: true, firstObservedAt: 3000, lastObservedAt: 3000, deletedAt: 3000, lastSetObservedAt: 3500 }),
    { name: "_gid", timingConfidence: "observed", partitionKey: { topLevelSite: "ftp://shop.example" }, firstObservedAt: 3000 },
    { name: "_uet", timingConfidence: "guessed", partitionKey: { topLevelSite: site }, firstObservedAt: 3000 },
    trusted({ name: "_none" })
  ];
  const delta = analyzeObservationDelta(snapshot, [], cookies);

  assert.equal(delta.hasSnapshot, true);
  assert.ok(delta.trackingCookieDelta >= 2);
  assert.ok(delta.trackingCookieDelta <= 3);
});

// R38c (final review): the Korean summary takes 로 after a level word without
// a final consonant (주의, 판단 보류) and 으로 after one with it (낮음, 높음),
// and reads in 해요체 throughout.
test("the Korean summary picks 로/으로 by the level word and speaks in 해요체", async () => {
  await setLocalePreference("ko");
  try {
    const cases = [
      ["low", "개인정보 처리방침\n회사는 서비스 제공을 위해 이메일 주소를 수집합니다.\n회사는 회원 탈퇴 후 30일 동안 보관한 뒤 파기합니다.\n이용자는 언제든지 개인정보 열람, 정정, 삭제를 요구할 수 있습니다.", "'낮음'으로 보여요"],
      ["medium", "개인정보 처리방침\n회사는 서비스 제공을 위해 이메일 주소를 수집합니다.\n회사는 이용자의 서비스 이용 기록을 분석하여 맞춤형 광고를 제공합니다.\n회사는 회원 탈퇴 후 30일 동안 보관한 뒤 파기합니다.", "'주의'로 보여요"],
      ["high", "개인정보 처리방침\n회사는 서비스 제공을 위해 이메일 주소를 수집합니다.\n회사는 이용자의 개인정보를 데이터 브로커에게 판매합니다.\n회사는 회원 탈퇴 후 30일 동안 보관한 뒤 파기합니다.", "'높음'으로 보여요"]
    ];
    for (const [level, text, intro] of cases) {
      const result = analyzePolicy(text, { title: "개인정보 처리방침" });
      assert.equal(result.level, level, text);
      assert.ok(result.summary.includes(intro), result.summary);
      assert.doesNotMatch(result.summary, /'주의'으로|'(?:낮음|높음)'로|니다[.]?/u, result.summary);
    }
    // Without data categories, and for text that is not a policy: 해요체 too.
    const noData = analyzePolicy(
      [
        "개인정보 처리방침",
        "회사는 이용자의 개인정보를 소중히 여기며 관련 법령을 지킵니다.",
        "이용자는 언제든지 개인정보 열람, 정정, 삭제, 처리정지를 요구할 수 있습니다.",
        "회사는 회원 탈퇴 후 30일 동안 보관한 뒤 지체 없이 파기합니다.",
        "개인정보 보호책임자에게 문의하실 수 있습니다."
      ].join("\n"),
      { title: "개인정보 처리방침" }
    );
    assert.equal(noData.ok, true);
    assert.deepEqual(noData.dataCategories, []);
    assert.match(noData.summary, /'낮음'으로 보여요/u);
    assert.doesNotMatch(noData.summary, /니다[.]?|확인해야/u, noData.summary);
    for (const message of [analyzePolicy("").message, analyzePolicy("안녕하세요. 오늘의 날씨는 맑아요.").message]) {
      assert.match(message, /요\.$/u, message);
    }
  } finally {
    await setLocalePreference("auto");
  }
});
