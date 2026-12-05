import assert from "node:assert/strict";
import test from "node:test";
import {
  clauseAt,
  containsTerm,
  detectDocumentKind,
  hasConcreteRetentionPeriod,
  isHeadingLike,
  isNegated,
  isNegatedMatch,
  splitSentences
} from "../src/policyText.js";

test("splitSentences keeps Korean endings with their sentence", () => {
  const parts = splitSentences("회사는 정보를 수집합니다. We collect data. Do you agree?\n제5조(목적)");
  assert.deepEqual(parts, ["회사는 정보를 수집합니다.", "We collect data.", "Do you agree?", "제5조(목적)"]);
});

test("isNegated detects negated clauses only", () => {
  for (const s of [
    "회사는 이용자의 개인정보를 제3자에게 제공하지 않습니다.",
    "회사가 이용자의 개인정보를 제3자에게 제공하는 일은 결코 없으므로, 안심하셔도 좋습니다.",
    "We do not sell your personal information.",
    "We never share your data with advertisers."
  ]) assert.equal(isNegated(s), true, s);
  for (const s of [
    "회사는 이용자의 동의를 받아 제3자에게 제공합니다.",
    "We may share data with partners."
  ]) assert.equal(isNegated(s), false, s);
});

test("isHeadingLike", () => {
  for (const s of ["14세 미만 아동의 개인정보 처리에 관한 사항", "11 행태정보의 처리", "제7조(개인정보의 제3자 제공)", "Children's Privacy"]) {
    assert.equal(isHeadingLike(s), true, s);
  }
  assert.equal(isHeadingLike("회사는 만 14세 미만 아동의 개인정보를 수집하지 않습니다."), false);
});

test("detectDocumentKind", () => {
  assert.equal(detectDocumentKind({ title: "개인정보처리방침" }), "privacy");
  assert.equal(detectDocumentKind({ title: "서비스 이용약관" }), "terms");
  assert.equal(detectDocumentKind({ title: "Terms of Service" }), "terms");
  assert.equal(detectDocumentKind({ title: "", text: "제1조(목적) 이 약관은 …" }), "terms");
  assert.equal(detectDocumentKind({ title: "Privacy Policy" }), "privacy");
  assert.equal(detectDocumentKind({ title: "", text: "This Privacy Policy explains" }), "privacy");
  assert.equal(detectDocumentKind({ title: "", text: "hello" }), "unknown");
});

test("detectDocumentKind prefers the document's own name over a site section in the title", () => {
  // "Privacy & Terms" is the name of a site section, not of the document.
  assert.equal(detectDocumentKind({ title: "Google Terms of Service – Privacy & Terms – Google" }), "terms");
  assert.equal(detectDocumentKind({ title: "Privacy Policy – Privacy & Terms – Google" }), "privacy");
  assert.equal(detectDocumentKind({ title: "이용약관 | 개인정보 보호 센터" }), "terms");
  // A page that names both documents keeps the earlier privacy-first rule.
  assert.equal(detectDocumentKind({ title: "Terms of Service & Privacy Policy" }), "privacy");
  // Article 1 without parentheses (제1조 목적), as many shop templates write it.
  assert.equal(detectDocumentKind({ title: "쇼핑몰", text: "이용약관\n제1조 목적 이 약관은 회사가 운영하는 몰의 이용 조건을 정합니다." }), "terms");
  assert.equal(detectDocumentKind({ title: "쇼핑몰", text: "제1조(개인정보의 처리 목적) 회사는 다음의 목적을 위하여 개인정보를 처리합니다." }), "unknown");
  assert.equal(detectDocumentKind({ title: "", text: "제 1 조 (목적) 본 약관은 회사가 제공하는 서비스의 이용 조건을 정합니다." }), "terms");
});

test("detectDocumentKind: a privacy policy naming itself wins over a passing \"these terms\"", () => {
  const privacy = "This Privacy Policy explains how we handle your data. By using the service you agree to these terms. We sell your personal information to data brokers.";
  assert.equal(detectDocumentKind({ title: "", text: privacy }), "privacy");
  assert.equal(detectDocumentKind({ title: "", text: "본 개인정보 처리방침은 회사가 수집하는 정보를 설명합니다. 이용자는 이용약관에 동의합니다." }), "privacy");
  // Real terms keep routing to terms, even when they point to the privacy policy.
  assert.equal(detectDocumentKind({ title: "", text: "By using the service you agree to these Terms. Please read our Privacy Policy to learn how we use your data." }), "terms");
  assert.equal(detectDocumentKind({ title: "", text: "Terms of Service\nThese Terms govern your use of the service. Our Privacy Policy explains how we use personal information." }), "terms");
});

test("hasConcreteRetentionPeriod", () => {
  for (const s of ["회원 탈퇴 후 30일", "5년간 보관", "for 3 years"]) assert.equal(hasConcreteRetentionPeriod(s), true, s);
  for (const s of ["필요한 기간 동안", "as long as necessary"]) assert.equal(hasConcreteRetentionPeriod(s), false, s);
});

test("containsTerm is Korean-compound safe", () => {
  assert.equal(containsTerm("열람청구권", "청구"), false);
  assert.equal(containsTerm("요금 청구", "청구"), true);
  assert.equal(containsTerm("블로그 주소", "로그"), false);
  assert.equal(containsTerm("접속 로그", "로그"), true);
  assert.equal(containsTerm("접속로그를 저장", "로그"), true);
  assert.equal(containsTerm("We use cookies.", "cookie"), false);
  assert.equal(containsTerm("We use cookie data.", "cookie"), true);
});

const at = (sentence, word) => isNegatedMatch(sentence, sentence.indexOf(word));

test("isNegatedMatch does not hide real statements", () => {
  assert.equal(at("We sell data to brokers, no questions asked.", "sell"), false);
  assert.equal(at("We sell data to brokers and do not offer opt-out.", "sell"), false);
  assert.equal(at("회사는 개인정보를 수집하지 않고 제3자에게 제공합니다.", "제공합니다"), false);
  assert.equal(at("We share information with our partners; there is no charge.", "share"), false);
  assert.equal(at("Opt-out is not required; we sell data to brokers.", "sell"), false);
  assert.equal(at("회사는 이용자의 동의 없이 제3자에게 제공합니다.", "제공"), false);
});

test("isNegatedMatch keeps true negations and splits on contrast", () => {
  assert.equal(at("We do not sell your personal information.", "sell"), true);
  assert.equal(at("회사는 이용자의 개인정보를 제3자에게 제공하지 않습니다.", "제공"), true);
  assert.equal(at("No personal information is sold.", "sold"), true);
  assert.equal(at("We sell no data.", "sell"), true);
  const s = "We do not sell your data, but we share it with partners.";
  assert.equal(at(s, "sell"), true);
  assert.equal(at(s, "share"), false);
  assert.equal(isNegated(s), true);
});

test("isHeadingLike rejects short sentences", () => {
  assert.equal(isHeadingLike("We sell your data to third parties"), false);
  assert.equal(isHeadingLike("We collect your email address"), false);
  assert.equal(isHeadingLike("Children's Privacy"), true);
  assert.equal(isHeadingLike("Contact us"), true);
});

test("isHeadingLike keeps Title Case section titles", () => {
  for (const h of [
    "Information We Collect", "How We Share Your Information", "How We Use Your Information",
    "Your Rights", "Your Privacy Rights", "Your Choices", "Our Commitment", "Use of Information",
    "Data We Collect", "Information You Provide", "Information We Share"
  ]) assert.equal(isHeadingLike(h), true, h);
  // An all-caps or Title Case statement is not a heading (R6): see below.
  assert.equal(isHeadingLike("WE SELL YOUR DATA"), false);
  assert.equal(isHeadingLike("We sell your data to third parties"), false);
  assert.equal(isHeadingLike("We collect your email address"), false);
  assert.equal(isHeadingLike("Children's Privacy"), true);
  assert.equal(isHeadingLike("Contact us"), true);
});

test("isHeadingLike does not let capitalised statements pass as headings", () => {
  for (const h of [
    "Information We Collect", "How We Share Your Information", "How We Use Your Information",
    "Your Rights", "Data We Collect", "Information You Provide", "Children's Privacy", "Contact us",
    "YOUR RIGHTS", "HOW WE USE YOUR INFORMATION"
  ]) assert.equal(isHeadingLike(h), true, h);
  for (const s of [
    "WE SELL YOUR DATA", "We Sell Your Data To Meta", "WE SHARE YOUR INFORMATION WITH ADVERTISERS",
    "We May Sell Your Data", "Our Company Shares Your Data", "You Agree To Share Your Data",
    "3. We Sell Your Data", "1. 회사는 개인정보를 판매함"
  ]) assert.equal(isHeadingLike(s), false, s);
});

test("isNegatedMatch splits Korean affirmative connectives (…하며, …되며, …있으며)", () => {
  const toss = "토스는 필요한 최소한의 행태정보만 처리하며, 민감한 정보는 포함되지 않아요.";
  assert.equal(at(toss, "처리"), false);
  assert.equal(at(toss, "포함"), true);
  const model = "회사는 로그인 유지를 위한 필수 쿠키만 사용하며 맞춤형 광고를 위한 행태정보를 수집하지 않습니다.";
  assert.equal(at(model, "사용"), false);
  assert.equal(at(model, "맞춤형"), true);
  const both = "회사는 개인정보를 수집하고 있으며, 제3자에게 제공하지 아니하며 판매하지 않습니다.";
  assert.equal(at(both, "수집"), false);
  assert.equal(at(both, "제공"), true);
  assert.equal(at(both, "판매"), true);
});

test("isNegatedMatch: a comma after 않으며/않고 ends the negated clause", () => {
  const s = "회사는 이용자의 행태정보를 수집하지 않으며, 개인정보를 데이터 브로커에게 판매합니다.";
  assert.equal(at(s, "수집"), true);
  assert.equal(at(s, "판매"), false);
  assert.equal(at("회사는 개인정보를 제3자에게 제공하지 않고, 맞춤형 광고를 제공합니다.", "맞춤형"), false);
});

test("isNegatedMatch: Korean passive negation (되지 않…)", () => {
  assert.equal(at("이용자의 개인정보는 판매되지 않을 것입니다.", "판매"), true);
  assert.equal(at("회사는 이용자의 개인정보가 제3자에게 판매되지 않도록 관리하고 있습니다.", "판매"), true);
});

test("isNegatedMatch: 'and <verb> it' starts a new predicate", () => {
  const s = "We do not sell your data and share it with advertisers.";
  assert.equal(at(s, "sell"), true);
  assert.equal(at(s, "share"), false);
  assert.equal(at("We do not sell or share your data.", "share"), true);
  assert.equal(at("We do not sell and share personal information.", "share"), true);
});

test("isHeadingLike keeps short lines that state a practice or a retention value", () => {
  for (const line of [
    "보관기간: 영구", "보유 기간 : 5년", "Retention period: indefinite",
    "• 수집한 개인정보는 탈퇴 후에도 영구 보관됨", "- Your personal information may be sold to data brokers",
    "- 개인정보를 제휴사에 제공함"
  ]) assert.equal(isHeadingLike(line), false, line);
  for (const line of [
    "개인정보의 제3자 제공", "처리하는 개인정보의 항목", "14세 미만 아동의 개인정보 처리에 관한 사항",
    "- 상품∙서비스 판매 및 배송∙설치∙제공", "보유기간", "How Information Is Shared", "Information We Collect"
  ]) assert.equal(isHeadingLike(line), true, line);
});

test("isNegatedMatch: …되지 않도록 negates only its purpose clause", () => {
  const s = "회사는 개인정보가 유출되지 않도록 암호화하여 영구 보관합니다.";
  assert.equal(at(s, "유출"), true);
  assert.equal(at(s, "보관"), false);
  assert.equal(at("회사는 이용자의 개인정보가 제3자에게 판매되지 않도록 관리하고 있습니다.", "판매"), true);
});

test("isNegatedMatch: 'and <verb> it' splits only after a negated data-practice verb", () => {
  assert.equal(at("We will never take your data and sell it to advertisers.", "sell"), true);
  assert.equal(at("We do not sell your data and share it with advertisers.", "share"), false);
});

test("isNegatedMatch: 'and is never / cannot …' and ', where …' start their own predicate", () => {
  const sent = "Fingerprint data collected on your phone is sent to our servers and is never shared with third parties.";
  assert.equal(at(sent, "sent"), false);
  assert.equal(at(sent, "shared"), true);
  assert.equal(at("Biometric data is uploaded to our servers and cannot be deleted.", "uploaded"), false);
  const where = "Your biometric data is uploaded to our servers, where it is never deleted.";
  assert.equal(at(where, "uploaded"), false);
  assert.equal(at(where, "deleted"), true);
  assert.equal(at("We do not sell or share your data.", "share"), true);
});

test("isNegatedMatch: Korean …지만 and …하고/되고 end an affirmative clause, …하고 있지 않 does not", () => {
  const but = "지문 정보는 휴대폰에 저장되고 회사 서버로 전송되지만 제3자에게 제공되지 않습니다.";
  assert.equal(at(but, "전송"), false);
  assert.equal(at(but, "제공"), true);
  const and = "회사는 이를 서버로 전송하여 본인 확인에 이용하고 제3자에게는 제공하지 않습니다.";
  assert.equal(at(and, "전송"), false);
  assert.equal(at(and, "제공"), true);
  assert.equal(at("회사는 개인정보를 제3자에게 제공하고 있지 않습니다.", "제공"), true);
});

test("clauseAt returns the clause that holds an index", () => {
  const s = "In the event of a merger or acquisition, we may sell or transfer your personal information to the buyer.";
  assert.equal(clauseAt(s, s.indexOf("sell")), "we may sell or transfer your personal information to the buyer.");
  const k = "회사는 개인정보를 데이터 브로커에게 판매하며, 영업 양도 시 이전할 수 있습니다.";
  assert.equal(clauseAt(k, k.indexOf("판매")), "회사는 개인정보를 데이터 브로커에게 판매하며");
});

test("a bare predicate negated right after …하고 shares the negation, unless it undoes the first verb", () => {
  const joint = "회사는 지문 정보를 수집하고 저장하지 않습니다.";
  assert.equal(isNegatedMatch(joint, joint.indexOf("수집")), true);
  const sale = "회사는 개인정보를 광고주에게 판매하고 공유하지 않습니다.";
  assert.equal(isNegatedMatch(sale, sale.indexOf("판매")), true);
  const keeps = "회사는 개인정보를 영구 보관하고 파기하지 않습니다.";
  assert.equal(isNegatedMatch(keeps, keeps.indexOf("보관")), false);
  const ownObject = "회사는 정보를 수집하고 제3자에게 제공하지 않습니다.";
  assert.equal(isNegatedMatch(ownObject, ownObject.indexOf("수집")), false);
});
