import assert from "node:assert/strict";
import test from "node:test";

import { rankDocumentLinks } from "../src/documentLinks.js";

const footer = (href, text) => ({ href, text, inFooter: true });
const body = (href, text) => ({ href, text, inFooter: false });

// Review Focus 2: a Korean footer with the main policy, location terms, a
// youth policy and a cookie policy picks the main privacy policy and terms.
test("a Korean footer with several policies yields the main privacy policy and terms", () => {
  const page = "https://www.example.co.kr/";
  const links = [
    footer("https://www.example.co.kr/policy/location", "위치기반서비스 이용약관"),
    footer("https://www.example.co.kr/policy/youth", "청소년보호정책"),
    footer("https://www.example.co.kr/policy/child-privacy", "아동 개인정보 보호"),
    footer("https://www.example.co.kr/policy/cookie", "쿠키 정책"),
    footer("https://www.example.co.kr/policy/privacy", "개인정보처리방침"),
    footer("https://www.example.co.kr/policy/marketing", "마케팅 정보 수신 동의"),
    footer("https://www.example.co.kr/policy/terms", "이용약관")
  ];
  assert.deepEqual(rankDocumentLinks(links, page), {
    privacy: ["https://www.example.co.kr/policy/privacy"],
    terms: ["https://www.example.co.kr/policy/terms"]
  });
});

test("the brief's Korean footer: privacy policy, location terms, youth policy, terms", () => {
  const links = [
    footer("https://www.example.kr/privacy", "개인정보처리방침"),
    footer("https://www.example.kr/location-terms", "위치기반서비스 이용약관"),
    footer("https://www.example.kr/youth", "청소년보호정책"),
    footer("https://www.example.kr/terms", "이용약관")
  ];
  assert.deepEqual(rankDocumentLinks(links, "https://www.example.kr/"), {
    privacy: ["https://www.example.kr/privacy"],
    terms: ["https://www.example.kr/terms"]
  });
});

test("an English footer puts the privacy policy first and leaves cookie and choice links out", () => {
  const links = [
    footer("https://shop.example.com/cookie-policy", "Cookie Policy"),
    footer("https://shop.example.com/privacy/cookies", "Cookie Policy"),
    footer("https://shop.example.com/privacy-choices", "Your Privacy Choices"),
    footer("https://shop.example.com/dnsmpi", "Do Not Sell or Share My Personal Information"),
    footer("https://shop.example.com/cookie-settings", "Cookie Settings"),
    footer("https://shop.example.com/privacy", "Privacy Policy"),
    footer("https://shop.example.com/terms", "Terms of Service")
  ];
  const ranked = rankDocumentLinks(links, "https://shop.example.com/products/1");
  assert.equal(ranked.privacy[0], "https://shop.example.com/privacy");
  assert.ok(!ranked.privacy.includes("https://shop.example.com/cookie-policy"));
  assert.ok(!ranked.privacy.includes("https://shop.example.com/privacy/cookies"));
  assert.ok(!ranked.privacy.includes("https://shop.example.com/privacy-choices"));
  assert.ok(!ranked.privacy.includes("https://shop.example.com/dnsmpi"));
  assert.deepEqual(ranked.terms, ["https://shop.example.com/terms"]);
});

test("a combined 'Privacy & Cookies' statement is still the main privacy document", () => {
  const ranked = rankDocumentLinks(
    [footer("https://www.example.com/privacystatement", "Privacy & Cookies")],
    "https://www.example.com/"
  );
  assert.deepEqual(ranked.privacy, ["https://www.example.com/privacystatement"]);
});

test("a policy subdomain counts as the same site and ranks above another site", () => {
  const links = [
    footer("https://privacy.partner.example.net/policy", "개인정보처리방침"),
    body("https://policy.naver.com/policy/privacy.html", "개인정보처리방침")
  ];
  const ranked = rankDocumentLinks(links, "https://www.naver.com/");
  assert.deepEqual(ranked.privacy, [
    "https://policy.naver.com/policy/privacy.html",
    "https://privacy.partner.example.net/policy"
  ]);
});

// R38a (final review): a sister domain (ruling R37: fetched like the site's
// own) ranks with the site's own links, above other sites, even when the
// other site's link comes first or sits in the footer.
test("a sister-domain link ranks with the site's own links, above another site", () => {
  const links = [
    footer("https://www.partner.example.net/privacy", "Privacy Policy"),
    body("https://policies.google.com/privacy", "Privacy Policy"),
    footer("https://www.partner.example.net/terms", "Terms of Service"),
    body("https://www.google.com/intl/en/policies/terms/", "Terms of Service")
  ];
  const ranked = rankDocumentLinks(links, "https://www.youtube.com/watch");
  assert.deepEqual(ranked.privacy, ["https://policies.google.com/privacy", "https://www.partner.example.net/privacy"]);
  assert.deepEqual(ranked.terms, ["https://www.google.com/intl/en/policies/terms/", "https://www.partner.example.net/terms"]);
  // The site's own domain and its sister domain are ranked by the rest of the tuple.
  const own = rankDocumentLinks(
    [body("https://www.naver.com/privacy", "개인정보처리방침"), footer("https://policy.pstatic.net/privacy", "개인정보처리방침")],
    "https://www.naver.com/"
  );
  assert.deepEqual(own.privacy, ["https://policy.pstatic.net/privacy", "https://www.naver.com/privacy"]);
});

// Ruling R25: an http link is read over https (same host, path and query)
// instead of being dropped; the fetch rules are unchanged.
test("http links are upgraded to https, not dropped", () => {
  const links = [
    footer("http://www.naver.com/privacy?lang=ko#top", "개인정보처리방침"),
    footer("http://www.naver.com/terms", "이용약관"),
    footer("https://www.naver.com/terms", "Terms of Service"),
    footer("http://localhost/privacy", "Privacy Policy"),
    footer("http://192.168.0.1/terms", "Terms")
  ];
  assert.deepEqual(rankDocumentLinks(links, "http://www.naver.com/"), {
    privacy: ["https://www.naver.com/privacy?lang=ko"],
    terms: ["https://www.naver.com/terms"]
  });
});

test("a link to the previous version ranks below the current one", () => {
  const links = [
    footer("https://www.example.com/privacy/old", "이전 개인정보처리방침 보기"),
    footer("https://www.example.com/privacy/2019", "개인정보처리방침 (이전 버전)"),
    footer("https://www.example.com/privacy", "개인정보처리방침"),
    footer("https://www.example.com/privacy-archive", "Previous Privacy Policy")
  ];
  const ranked = rankDocumentLinks(links, "https://www.example.com/");
  assert.equal(ranked.privacy[0], "https://www.example.com/privacy");
  for (const archived of [
    "https://www.example.com/privacy/old",
    "https://www.example.com/privacy/2019",
    "https://www.example.com/privacy-archive"
  ]) {
    const index = ranked.privacy.indexOf(archived);
    assert.ok(index === -1 || index > 0, `${archived} must not outrank the current policy`);
  }
});

test("the plain document name outranks a sub-agreement and a footer link outranks a body link", () => {
  const links = [
    footer("https://www.example.com/terms/payments", "전자금융거래 이용약관"),
    footer("https://www.example.com/terms/seller", "판매자 이용약관"),
    body("https://www.example.com/terms/body", "서비스 이용약관"),
    footer("https://www.example.com/terms", "서비스 이용약관")
  ];
  const ranked = rankDocumentLinks(links, "https://www.example.com/");
  assert.deepEqual(ranked.terms, ["https://www.example.com/terms", "https://www.example.com/terms/body"]);
});

test("at most two links per kind, duplicates and fragments folded into one", () => {
  const links = [
    footer("https://www.example.com/privacy#top", "Privacy"),
    footer("https://www.example.com/privacy", "Privacy Policy"),
    footer("https://www.example.com/privacy-notice", "Privacy Notice"),
    footer("https://www.example.com/legal/privacy", "Privacy Statement"),
    footer("https://www.example.com/tos", "Terms"),
    footer("https://www.example.com/terms-of-use", "Terms of Use"),
    footer("https://www.example.com/conditions", "Terms & Conditions")
  ];
  const ranked = rankDocumentLinks(links, "https://www.example.com/");
  assert.equal(ranked.privacy.length, 2);
  assert.equal(ranked.privacy[0], "https://www.example.com/privacy");
  assert.equal(new Set(ranked.privacy).size, 2);
  assert.equal(ranked.terms.length, 2);
});

test("a link with no document name in its text is classified by its address, below named links", () => {
  const links = [
    footer("https://www.example.com/legal/privacy-policy", "Legal"),
    footer("https://www.example.com/help", "Help"),
    footer("https://www.example.com/p", "Privacy Policy")
  ];
  const ranked = rankDocumentLinks(links, "https://www.example.com/");
  assert.deepEqual(ranked.privacy, ["https://www.example.com/p", "https://www.example.com/legal/privacy-policy"]);
  assert.deepEqual(ranked.terms, []);
});

test("unsafe or unusable addresses are never offered", () => {
  const links = [
    footer("https://user:secret@www.example.com/privacy", "Privacy Policy"),
    footer("https://www.example.com/privacy?token=abc", "Privacy Policy"),
    footer("https://localhost/privacy", "Privacy Policy"),
    footer("https://192.168.0.1/privacy", "Privacy Policy"),
    footer("javascript:alert(1)", "Privacy Policy"),
    footer("mailto:privacy@example.com", "Privacy Policy"),
    footer(`https://www.example.com/${"a".repeat(2_100)}`, "Privacy Policy"),
    footer("not a url", "Terms of Service"),
    footer("", "Terms of Service"),
    null,
    "https://www.example.com/terms",
    { href: 42, text: "Terms" },
    { href: "https://www.example.com/terms", text: { toString: () => "Terms" } }
  ];
  assert.deepEqual(rankDocumentLinks(links, "https://www.example.com/"), { privacy: [], terms: [] });
  assert.deepEqual(rankDocumentLinks(null, "https://www.example.com/"), { privacy: [], terms: [] });
  assert.deepEqual(rankDocumentLinks(undefined), { privacy: [], terms: [] });
});

test("only absolute addresses count and a missing page URL only loses the same-site preference", () => {
  // The page readers send anchor.href, which the browser already resolved.
  const ranked = rankDocumentLinks([footer("/privacy", "Privacy Policy")], "https://www.example.com/a/b");
  assert.deepEqual(ranked.privacy, []);
  const noPage = rankDocumentLinks(
    [footer("https://other.example.net/privacy", "Privacy Policy"), footer("https://www.example.com/privacy", "Privacy")],
    ""
  );
  assert.equal(noPage.privacy.length, 2);
});

test("a link naming both documents is ranked after links naming one", () => {
  const links = [
    footer("https://www.example.com/legal", "Privacy & Terms"),
    footer("https://www.example.com/privacy", "Privacy Policy"),
    footer("https://www.example.com/terms", "Terms of Service")
  ];
  const ranked = rankDocumentLinks(links, "https://www.example.com/");
  assert.equal(ranked.privacy[0], "https://www.example.com/privacy");
  assert.equal(ranked.terms[0], "https://www.example.com/terms");
});

test("ranking stays fast and bounded on large adversarial link lists", () => {
  const nasty = [
    "개인정보".repeat(5_000),
    `${"privacy ".repeat(20_000)}x`,
    `${"a".repeat(50_000)}!`,
    `${" ".repeat(50_000)}terms`,
    "이전 ".repeat(20_000),
    `${"-".repeat(50_000)}`
  ];
  const links = Array.from({ length: 20_000 }, (_, index) => ({
    href: `https://www.example.com/${"privacy/".repeat(200)}${index}?${"v=1&".repeat(50)}`,
    text: nasty[index % nasty.length],
    inFooter: index % 2 === 0
  }));
  const started = performance.now();
  const ranked = rankDocumentLinks(links, "https://www.example.com/");
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1_000, `ranking took ${elapsed.toFixed(1)} ms`);
  assert.ok(ranked.privacy.length <= 2 && ranked.terms.length <= 2);
});

// Ruling R26: Korean sites write the document's name in several ways.
test("Korean privacy policy label variants are recognised as the plain document name", () => {
  for (const label of [
    "개인(신용)정보처리방침",
    "개인 정보 처리방침",
    "개인정보 처리 방침",
    "개인정보취급방침",
    "개인정보 취급방침",
    "신용정보처리방침"
  ]) {
    const ranked = rankDocumentLinks(
      [
        footer("https://www.example.co.kr/privacy/summary-of-changes", "개인정보 처리방침 안내 페이지"),
        footer("https://www.example.co.kr/cms/view.do?seq=1", label)
      ],
      "https://www.example.co.kr/"
    );
    assert.equal(ranked.privacy[0], "https://www.example.co.kr/cms/view.do?seq=1", label);
  }
  // A credit-information disclosure is not the privacy policy.
  assert.deepEqual(
    rankDocumentLinks([footer("https://www.example.co.kr/cms/view.do?seq=2", "신용정보활용체제")], "https://www.example.co.kr/"),
    { privacy: [], terms: [] }
  );
});
