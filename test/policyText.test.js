import assert from "node:assert/strict";
import test from "node:test";
import {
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
  // All-caps lines are treated as Title Case, so this is a heading (pinned behaviour).
  assert.equal(isHeadingLike("WE SELL YOUR DATA"), true);
  assert.equal(isHeadingLike("We sell your data to third parties"), false);
  assert.equal(isHeadingLike("We collect your email address"), false);
  assert.equal(isHeadingLike("Children's Privacy"), true);
  assert.equal(isHeadingLike("Contact us"), true);
});
