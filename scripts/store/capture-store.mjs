// Makes the Chrome Web Store screenshots and promo tiles in docs/store/ from
// the real extension UI.
//
// How to run (from the repository root, after `npm install`):
//
//   node scripts/store/capture-store.mjs
//
// Needs Google Chrome 140+ (or set E2E_CHROME_PATH) and `openssl` on the PATH.
// A Chrome window opens twice (Korean, then English) for about a minute; leave
// it alone while it works. Options:
//
//   --out <dir>       where the finished PNGs go (default: docs/store)
//   --work <dir>      keep the raw captures and layouts here (default: a
//                     temporary folder that is removed afterwards)
//   --compose-only    skip Chrome capture and lay out again from the raw
//                     captures already in --work (for design tweaks)
//   --lang ko|en      capture or compose one language only
//   --headless        run Chrome headless (default: a visible window)
//
// What it does:
// 1. Serves a fictional shop, "Yesi Mall" (예시몰), at https://www.yesimall.example
//    from a local https server with a throwaway self-signed certificate. Chrome
//    maps that host and the ad and analytics hosts the shop loads (Meta Pixel,
//    Kakao Pixel, Criteo, Google Ads, Google Analytics, Naver Analytics) to the
//    local server with --host-resolver-rules, and every other host to
//    NOTFOUND, so nothing leaves the machine. Tracker requests get stubs.
// 2. Loads the unpacked extension into a fresh profile, picks the language on
//    the welcome page, opens the shop and then the real popup. The popup reads
//    the shop's own privacy policy and terms over https as on any site, so the
//    verdict, areas and findings are the extension's own analysis.
// 3. Captures the popup at its real size (420×600) at device scale 2 (in four
//    tiles, since a popup cannot be given another device scale), the shop
//    page and the welcome page.
// 4. Lays out each store image as an HTML page (headline on the left, the
//    captured UI in a browser frame on the right), renders it in Chrome at the
//    exact size and writes a 24-bit PNG without alpha.
//
// Outputs: store-{ko,en}-{1..4}.png (1280×800), promo-small-{ko,en}.png
// (440×280), promo-marquee-{ko,en}.png (1400×560).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import puppeteer from "puppeteer-core";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const SHOP_HOST = "www.yesimall.example";
const POPUP = { width: 420, height: 600 };
const SCALE = 2;
const SHOP_WIDTH = 1120;
const WELCOME_WIDTH = 940;
const LANGS = ["ko", "en"];

// ---------------------------------------------------------------------------
// Options

function parseArgs(argv) {
  const options = { out: join(ROOT, "docs", "store"), work: "", composeOnly: false, langs: LANGS, headless: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") options.out = resolve(argv[++i]);
    else if (arg === "--work") options.work = resolve(argv[++i]);
    else if (arg === "--compose-only") options.composeOnly = true;
    else if (arg === "--lang") options.langs = [argv[++i]];
    else if (arg === "--headless") options.headless = true;
    else throw new Error(`Unknown option ${arg}`);
  }
  assert.ok(options.langs.every((lang) => LANGS.includes(lang)), "--lang is ko or en");
  if (options.composeOnly) assert.ok(options.work, "--compose-only needs --work <dir> with earlier captures");
  return options;
}

function chromePath() {
  const candidates = [
    process.env.E2E_CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium"
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error("Chrome was not found. Set E2E_CHROME_PATH to a Chrome 140+ executable.");
  return found;
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

const escapeHtml = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// ---------------------------------------------------------------------------
// The fictional shop. Product pictures are drawn inline; the policy and terms
// are written so the analyzer finds what a real shop's documents often say
// (personalized ads) next to good points (retention periods, rights,
// a privacy contact, refunds, advance notice, the user's own court).

const TRACKER_TAGS = `
    <script async src="https://connect.facebook.net/en_US/fbevents.js"></script>
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-YESI0000"></script>
    <script async src="https://static.criteo.net/js/ld/ld.js"></script>
    <script async src="https://wcs.naver.net/wcslog.js"></script>
    <script>
      new Image().src = "https://bc.ds.kakao.com/v1/pixel/0000000000/pageview";
      new Image().src = "https://googleads.g.doubleclick.net/pagead/viewthroughconversion/000000000/?guid=ON";
    </script>`;

// Stubs answered for the tracker hosts: what the real tags do to the page
// (first-party cookies, an image request), with dummy values.
const TRACKER_SCRIPTS = {
  "connect.facebook.net": `document.cookie = "_fbp=fb.1.0.0; path=/; max-age=7776000; SameSite=Lax; Secure";
new Image().src = "https://www.facebook.com/tr/?id=0000000000&ev=PageView&noscript=1";`,
  "www.googletagmanager.com": `document.cookie = "_ga=GA1.1.0.0; path=/; max-age=63072000; SameSite=Lax; Secure";
document.cookie = "_ga_YESI0000=GS1.1.0; path=/; max-age=63072000; SameSite=Lax; Secure";
document.cookie = "_gcl_au=1.1.0.0; path=/; max-age=7776000; SameSite=Lax; Secure";
new Image().src = "https://www.google-analytics.com/g/collect?v=2&tid=G-YESI0000&en=page_view";`,
  "static.criteo.net": `document.cookie = "cto_bundle=0; path=/; max-age=33696000; SameSite=Lax; Secure";
new Image().src = "https://sslwidget.criteo.com/event?a=00000&v=5.23.0";`,
  "wcs.naver.net": `document.cookie = "wcs_bt=s_0000:0; path=/; max-age=15552000; SameSite=Lax; Secure";
new Image().src = "https://wcs.naver.com/m?wa=s_0000000000&wt=1";`
};

// Cookies the tracker hosts set on their own domains (third-party cookies).
const TRACKER_COOKIES = {
  "www.facebook.com": "fr=0; Domain=.facebook.com; Path=/; Max-Age=7776000; Secure; SameSite=None",
  "googleads.g.doubleclick.net": "IDE=0; Domain=.doubleclick.net; Path=/; Max-Age=33696000; Secure; SameSite=None",
  "sslwidget.criteo.com": "uid=0; Domain=.criteo.com; Path=/; Max-Age=33696000; Secure; SameSite=None"
};

const TRACKER_HOSTS = [
  "connect.facebook.net",
  "www.facebook.com",
  "www.googletagmanager.com",
  "www.google-analytics.com",
  "googleads.g.doubleclick.net",
  "static.criteo.net",
  "sslwidget.criteo.com",
  "bc.ds.kakao.com",
  "wcs.naver.net",
  "wcs.naver.com"
];

const PRODUCT_ART = {
  scarf: `<svg viewBox="0 0 200 200"><rect width="200" height="200" fill="#f3e6dc"/><path d="M62 40h76v34c0 10-8 18-18 18H80c-10 0-18-8-18-18z" fill="#b5483a"/><path d="M78 88h26v78l-13 10-13-10z" fill="#c8594a"/><path d="M104 88h22v70l-11 9-11-9z" fill="#a43e32"/><path d="M62 52h76M62 64h76M78 120h26M104 120h22" stroke="#f3e6dc" stroke-width="4" opacity=".55"/></svg>`,
  mug: `<svg viewBox="0 0 200 200"><rect width="200" height="200" fill="#e3ecf2"/><rect x="48" y="70" width="64" height="82" rx="12" fill="#f8fbfd"/><rect x="48" y="70" width="64" height="18" rx="9" fill="#9cc0d6"/><path d="M112 92c22 0 22 38 0 38" fill="none" stroke="#f8fbfd" stroke-width="10"/><rect x="110" y="84" width="54" height="68" rx="11" fill="#2f5d7c"/><path d="M164 102c18 0 18 30 0 30" fill="none" stroke="#2f5d7c" stroke-width="9"/><ellipse cx="100" cy="158" rx="70" ry="6" fill="#c9d9e4"/></svg>`,
  tote: `<svg viewBox="0 0 200 200"><rect width="200" height="200" fill="#ece8df"/><path d="M78 72c0-30 44-30 44 0" fill="none" stroke="#6b5b45" stroke-width="7"/><path d="M52 72h96l-8 98H60z" fill="#d9cfb9"/><path d="M52 72h96l-2 20H54z" fill="#c9bea6"/><rect x="82" y="112" width="36" height="22" rx="4" fill="#6b5b45" opacity=".8"/></svg>`,
  beanie: `<svg viewBox="0 0 200 200"><rect width="200" height="200" fill="#e7eadf"/><circle cx="100" cy="46" r="16" fill="#e9e3d2"/><path d="M50 128c0-44 22-72 50-72s50 28 50 72z" fill="#5d7a52"/><path d="M68 70v58M84 60v68M100 56v72M116 60v68M132 70v58" stroke="#4d6744" stroke-width="5"/><rect x="44" y="124" width="112" height="30" rx="8" fill="#4d6744"/></svg>`
};

const SHOP_TEXT = {
  ko: {
    title: "예시몰 — 겨울 준비 기획전",
    search: "찾는 상품을 입력해 보세요",
    nav: ["신상품", "베스트", "리빙", "패션잡화", "기획전", "이벤트"],
    badge: "겨울 준비 기획전",
    heroTitle: "따뜻한 겨울 아이템<br>최대 30% 할인",
    heroText: "12월 31일까지 전 상품 무료 배송",
    heroButton: "기획전 보기",
    section: "이번 주 인기 상품",
    products: [
      ["scarf", "울 블렌드 머플러", "29,000원", "4.8 · 리뷰 1,204"],
      ["mug", "세라믹 머그 2종 세트", "18,900원", "4.7 · 리뷰 862"],
      ["tote", "데일리 캔버스 토트백", "24,500원", "4.9 · 리뷰 2,310"],
      ["beanie", "니트 비니", "12,900원", "4.6 · 리뷰 517"]
    ],
    footerLinks: ["회사소개", '<a href="/terms">이용약관</a>', '<a href="/privacy"><b>개인정보처리방침</b></a>', "고객센터"],
    footerNote: "(주)예시몰 · 이 쇼핑몰은 화면 예시를 위한 가상 사이트예요.",
    cookieText: "예시몰은 쿠키를 사용해 광고와 방문 통계를 제공해요. 아래에서 선택할 수 있어요.",
    cookieButtons: ["모두 거절", "필수만 허용", "모두 동의"]
  },
  en: {
    title: "Yesi Mall — Winter sale",
    search: "Search for products",
    nav: ["New in", "Best sellers", "Home", "Accessories", "Sale", "Events"],
    badge: "Winter sale",
    heroTitle: "Warm winter picks,<br>up to 30% off",
    heroText: "Free delivery on everything until December 31",
    heroButton: "Shop the sale",
    section: "Popular this week",
    products: [
      ["scarf", "Wool blend scarf", "$24.00", "4.8 · 1,204 reviews"],
      ["mug", "Ceramic mug, set of 2", "$15.50", "4.7 · 862 reviews"],
      ["tote", "Everyday canvas tote", "$19.90", "4.9 · 2,310 reviews"],
      ["beanie", "Knit beanie", "$10.50", "4.6 · 517 reviews"]
    ],
    footerLinks: ["About us", '<a href="/terms">Terms of Service</a>', '<a href="/privacy"><b>Privacy Policy</b></a>', "Help"],
    footerNote: "Yesi Mall · This shop is a fictional site made for demonstration.",
    cookieText: "Yesi Mall uses cookies for ads and visit statistics. You can choose below.",
    cookieButtons: ["Reject all", "Necessary only", "Accept all"]
  }
};

function shopHtml(lang) {
  const text = SHOP_TEXT[lang];
  const products = text.products
    .map(
      ([art, name, price, rating]) => `<li class="product">
          <div class="art">${PRODUCT_ART[art]}</div>
          <p class="name">${name}</p>
          <p class="price">${price}</p>
          <p class="rating">★ ${rating}</p>
        </li>`
    )
    .join("");
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${text.title}</title>${TRACKER_TAGS}
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Segoe UI", sans-serif; color: #222; background: #fff; }
      a { color: inherit; text-decoration: none; }
      .wrap { max-width: 1120px; margin: 0 auto; padding: 0 28px; }
      header .top { display: flex; align-items: center; gap: 28px; height: 74px; }
      .logo { display: flex; align-items: center; gap: 8px; font-weight: 800; font-size: 22px; letter-spacing: 0.06em; color: #1d3b2f; white-space: nowrap; }
      .logo i { display: block; width: 26px; height: 26px; border-radius: 8px; background: #2f6b4f; position: relative; }
      .logo i::after { content: ""; position: absolute; inset: 7px; border-radius: 50%; border: 3px solid #f4efe3; }
      .search { flex: 1; max-width: 460px; height: 42px; border: 2px solid #2f6b4f; border-radius: 21px; padding: 0 18px; display: flex; align-items: center; color: #8a8f8c; font-size: 14px; }
      .icons { margin-left: auto; display: flex; gap: 18px; color: #333; font-size: 13px; }
      nav { border-top: 1px solid #eee; border-bottom: 1px solid #eee; }
      nav ul { display: flex; gap: 30px; margin: 0; padding: 0; list-style: none; height: 46px; align-items: center; font-weight: 600; font-size: 15px; }
      nav li:first-child { color: #2f6b4f; }
      .hero { margin: 22px 0; border-radius: 18px; background: linear-gradient(120deg, #f4efe3 0%, #e6efe7 100%); padding: 40px 44px; display: flex; justify-content: space-between; align-items: center; }
      .hero .tag { display: inline-block; background: #2f6b4f; color: #fff; font-size: 13px; font-weight: 700; border-radius: 999px; padding: 4px 12px; }
      .hero h1 { margin: 14px 0 8px; font-size: 34px; line-height: 1.25; color: #1d3b2f; }
      .hero p { margin: 0 0 20px; color: #4d5a52; }
      .hero .button { display: inline-block; background: #1d3b2f; color: #fff; border-radius: 10px; padding: 10px 18px; font-weight: 700; font-size: 14px; }
      .hero .art { width: 260px; height: 170px; display: flex; gap: 14px; }
      .hero .art div { flex: 1; border-radius: 14px; overflow: hidden; }
      .hero svg, .product svg { display: block; width: 100%; height: 100%; }
      h2 { font-size: 20px; margin: 30px 0 14px; }
      .products { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; margin: 0; padding: 0; list-style: none; }
      .product .art { aspect-ratio: 1; border-radius: 14px; overflow: hidden; }
      .product p { margin: 0; }
      .product .name { margin-top: 10px; font-size: 14px; }
      .product .price { font-weight: 800; font-size: 16px; }
      .product .rating { color: #8a8f8c; font-size: 12px; }
      footer { margin-top: 48px; border-top: 1px solid #eee; padding: 22px 0 40px; color: #666; font-size: 13px; }
      footer .links { display: flex; gap: 18px; margin-bottom: 8px; color: #333; }
      #cookie-banner { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; background: #fff; border-top: 1px solid #ddd; box-shadow: 0 -4px 18px rgba(0,0,0,0.10); }
      #cookie-banner .inner { max-width: 1120px; margin: 0 auto; padding: 16px 28px; display: flex; align-items: center; gap: 24px; }
      #cookie-banner p { margin: 0; flex: 1; font-size: 14px; color: #333; }
      #cookie-banner .choices { display: flex; gap: 10px; }
      #cookie-banner button { font: inherit; font-size: 14px; font-weight: 700; border-radius: 8px; padding: 9px 16px; cursor: pointer; border: 1px solid #1d3b2f; background: #fff; color: #1d3b2f; }
      #cookie-banner button.accept { background: #1d3b2f; color: #fff; }
    </style>
  </head>
  <body>
    <header>
      <div class="wrap top">
        <a class="logo" href="/"><i></i>YESI MALL</a>
        <div class="search">${text.search}</div>
        <div class="icons"><span>♡</span><span>👤</span><span>🛒 2</span></div>
      </div>
      <nav><ul class="wrap">${text.nav.map((item) => `<li>${item}</li>`).join("")}</ul></nav>
    </header>
    <main class="wrap">
      <section class="hero">
        <div>
          <span class="tag">${text.badge}</span>
          <h1>${text.heroTitle}</h1>
          <p>${text.heroText}</p>
          <span class="button">${text.heroButton}</span>
        </div>
        <div class="art"><div>${PRODUCT_ART.scarf}</div><div>${PRODUCT_ART.beanie}</div></div>
      </section>
      <h2>${text.section}</h2>
      <ul class="products">${products}</ul>
    </main>
    <footer>
      <div class="wrap">
        <div class="links">${text.footerLinks.map((link) => `<span>${link}</span>`).join("")}</div>
        <p>${text.footerNote}</p>
      </div>
    </footer>
    <div id="cookie-banner" role="dialog" aria-label="Cookies">
      <div class="inner">
        <p>${text.cookieText}</p>
        <div class="choices">
          <button type="button" id="cookie-reject">${text.cookieButtons[0]}</button>
          <button type="button" id="cookie-necessary">${text.cookieButtons[1]}</button>
          <button type="button" id="cookie-accept" class="accept">${text.cookieButtons[2]}</button>
        </div>
      </div>
    </div>
  </body>
</html>`;
}

const DOCUMENTS = {
  ko: {
    privacy: {
      title: "개인정보처리방침 — 예시몰",
      body: `<h1>개인정보처리방침</h1>
<p>(주)예시몰(이하 "회사")은 「개인정보 보호법」에 따라 이용자의 개인정보를 보호하고 관련 고충을 원활하게 처리할 수 있도록 다음과 같이 개인정보처리방침을 둡니다.</p>
<h2>1. 수집하는 개인정보 항목</h2>
<ul>
<li>회원가입: 이름, 아이디, 비밀번호, 이메일, 휴대전화번호</li>
<li>주문·배송: 받는 분 이름, 연락처, 배송지 주소</li>
<li>결제: 결제 수단 종류, 결제 승인 기록(카드 번호는 저장하지 않습니다)</li>
<li>자동 수집: 접속 IP 주소, 쿠키, 기기 정보, 상품 조회·구매 기록</li>
</ul>
<h2>2. 개인정보의 이용 목적</h2>
<p>회사는 회원 관리, 주문 처리와 배송, 고객 상담, 부정 이용 방지를 위해 개인정보를 이용합니다.</p>
<p>회사는 이용자의 상품 조회·구매 기록 같은 행태정보를 분석해 이 사이트와 다른 사이트에서 맞춤형 광고를 보여 드립니다.</p>
<p>회사는 이용자의 개인정보를 판매하지 않습니다.</p>
<h2>3. 보유 및 이용 기간</h2>
<p>회원 정보는 회원 탈퇴 후 30일 이내에 파기합니다. 다만 전자상거래 등에서의 소비자보호에 관한 법률에 따라 계약·청약철회 및 대금 결제 기록은 5년, 소비자 불만 또는 분쟁 처리 기록은 3년 동안 보관합니다.</p>
<h2>4. 개인정보 처리의 위탁</h2>
<p>회사는 원활한 서비스 제공을 위해 다음과 같이 개인정보 처리업무를 위탁합니다. 배송: 예시택배(주), 결제 처리: 예시페이(주), 고객 상담: 예시콜(주).</p>
<h2>5. 행태정보의 수집·이용</h2>
<p>회사는 다음 사업자가 이 사이트에서 행태정보를 수집하도록 허용합니다: Meta Platforms(메타 픽셀), 카카오(카카오 픽셀), 크리테오(Criteo), Google(구글 애널리틱스, 구글 광고), 네이버(네이버 애널리틱스).</p>
<p>이용자는 웹 브라우저의 설정에서 쿠키 저장을 거부하거나 저장된 쿠키를 삭제할 수 있습니다.</p>
<h2>6. 이용자의 권리</h2>
<p>이용자는 언제든지 자신의 개인정보를 열람, 정정, 삭제하거나 처리 정지를 요청할 수 있으며, 회원 탈퇴로 동의를 철회할 수 있습니다.</p>
<h2>7. 개인정보 보호책임자</h2>
<p>개인정보 보호책임자: 개인정보보호팀장, 이메일 privacy@yesimall.example, 전화 02-0000-0000</p>
<h2>8. 개인정보처리방침의 변경</h2>
<p>이 개인정보처리방침을 바꿀 때에는 시행 7일 전부터 홈페이지 공지사항으로 알립니다.</p>
<p>시행일: 2026년 11월 1일</p>`
    },
    terms: {
      title: "이용약관 — 예시몰",
      body: `<h1>이용약관</h1>
<h2>제1조(목적)</h2>
<p>이 약관은 (주)예시몰(이하 "회사")이 운영하는 온라인 쇼핑몰 예시몰에서 제공하는 서비스를 이용하는 조건과 절차, 회사와 이용자의 권리와 의무를 정합니다.</p>
<h2>제2조(약관의 변경)</h2>
<p>회사가 약관을 변경할 때에는 적용일자와 변경 사유를 밝혀 적용일자 7일 전부터 쇼핑몰 공지사항으로 알립니다.</p>
<h2>제3조(회원가입)</h2>
<p>이용자는 회사가 정한 가입 양식에 따라 회원 정보를 기입한 뒤 이 약관에 동의한다는 의사를 표시해 회원가입을 신청합니다.</p>
<h2>제4조(구매 신청과 계약의 성립)</h2>
<p>이용자가 상품을 주문하면 회사는 수신 확인 통지를 보내며, 이 통지가 이용자에게 도달한 때에 구매 계약이 성립합니다.</p>
<h2>제5조(청약철회 등)</h2>
<p>이용자는 상품을 받은 날부터 7일 이내에 청약을 철회할 수 있으며, 회사는 반품된 상품을 받은 날부터 3영업일 이내에 대금을 환급합니다.</p>
<h2>제6조(면책)</h2>
<p>회사는 천재지변 또는 이에 준하는 불가항력으로 서비스를 제공할 수 없는 경우에는 서비스 제공에 관한 책임이 면제됩니다.</p>
<h2>제7조(관할법원)</h2>
<p>회사와 이용자 사이에 발생한 전자상거래 분쟁에 관한 소송은 제소 당시 이용자의 주소에 의하고, 주소가 없는 경우에는 거소를 관할하는 지방법원의 전속관할로 합니다.</p>
<p>부칙: 이 약관은 2026년 11월 1일부터 시행합니다.</p>`
    }
  },
  en: {
    privacy: {
      title: "Privacy Policy — Yesi Mall",
      body: `<h1>Privacy Policy</h1>
<p>Yesi Mall ("we", "us") runs the online store at www.yesimall.example. This privacy policy explains what personal information we collect, how we use it and the choices you have.</p>
<h2>1. Information we collect</h2>
<ul>
<li>Account: name, email address, password and phone number</li>
<li>Orders and delivery: recipient name, phone number and delivery address</li>
<li>Payment: payment method type and payment approval records (we do not store card numbers)</li>
<li>Collected automatically: IP address, cookies, device and browser information, and the products you view and buy</li>
</ul>
<h2>2. How we use it</h2>
<p>We use your information to manage your account, process and deliver orders, answer support requests and prevent fraud.</p>
<p>We use the products you view and buy to show you personalized ads on our site and on other websites.</p>
<p>We do not sell your personal information.</p>
<h2>3. How long we keep it</h2>
<p>We delete account information within 30 days after you close your account. Order and payment records are kept for 5 years, and records of complaints and disputes for 3 years, as consumer protection law requires.</p>
<h2>4. Service providers</h2>
<p>We use service providers to deliver orders (Yesi Delivery), process payments (Yesi Pay) and answer support requests (Yesi Call), under written contracts.</p>
<h2>5. Cookies and tags on our site</h2>
<p>We let these companies collect information about your visits on our site through cookies and tags: Meta Platforms (Meta Pixel), Kakao (Kakao Pixel), Criteo, Google (Google Analytics and Google Ads) and Naver (Naver Analytics).</p>
<p>You can refuse or delete cookies in your browser settings.</p>
<h2>6. Your rights</h2>
<p>You have the right to access, correct or delete your personal information, and you can withdraw your consent at any time by closing your account.</p>
<h2>7. Contact</h2>
<p>Privacy officer: Head of Privacy, privacy@yesimall.example</p>
<h2>8. Changes to this policy</h2>
<p>We will post a notice on our website at least 7 days before any change to this policy takes effect.</p>
<p>Effective date: November 1, 2026</p>`
    },
    terms: {
      title: "Terms of Service — Yesi Mall",
      body: `<h1>Terms of Service</h1>
<p>These terms of service apply when you use the Yesi Mall online store at www.yesimall.example. By creating an account or placing an order, you agree to these terms.</p>
<h2>1. Your account</h2>
<p>You are responsible for keeping your password safe and for the activity on your account.</p>
<h2>2. Orders and payment</h2>
<p>An order is placed when you receive our order confirmation email. Prices include taxes and are shown before you pay.</p>
<h2>3. Cancellations and refunds</h2>
<p>You can cancel an order and get a full refund within 7 days of delivery. We refund the payment within 3 business days after we receive the returned item.</p>
<h2>4. Changes to these terms</h2>
<p>When we change these terms, we will notify you on our website at least 7 days before the changes take effect.</p>
<h2>5. Limitation of liability</h2>
<p>We are not responsible for delays or failures caused by events beyond our reasonable control, such as natural disasters.</p>
<h2>6. Disputes</h2>
<p>These terms are governed by the laws of the Republic of Korea. You may bring a claim about an order in the courts where you live.</p>
<p>These terms take effect on November 1, 2026.</p>`
    }
  }
};

function documentHtml(lang, kind) {
  const doc = DOCUMENTS[lang][kind];
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${doc.title}</title>
    <style>body { margin: 0; font: 16px/1.7 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif; color: #222; } main { max-width: 820px; margin: 40px auto; padding: 0 28px; }</style>
  </head>
  <body><main>${doc.body}</main></body>
</html>`;
}

// ---------------------------------------------------------------------------
// The local https server for the shop and the tracker stubs.

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

async function startServer(workDir, state) {
  const keyPath = join(workDir, "key.pem");
  const certPath = join(workDir, "cert.pem");
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "2", "-subj", `/CN=${SHOP_HOST}`],
    { stdio: "ignore" }
  );
  const server = https.createServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, (request, response) => {
    const host = String(request.headers.host || "").replace(/:\d+$/, "");
    const path = new URL(request.url || "/", "https://x").pathname;
    if (host === SHOP_HOST) {
      const page = path === "/" ? shopHtml(state.lang) : path === "/privacy" ? documentHtml(state.lang, "privacy") : path === "/terms" ? documentHtml(state.lang, "terms") : null;
      if (!page) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("not found");
        return;
      }
      const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
      if (path === "/") headers["set-cookie"] = "YESI_SID=0; Path=/; Secure; HttpOnly; SameSite=Lax";
      response.writeHead(200, headers);
      response.end(page);
      return;
    }
    const script = TRACKER_SCRIPTS[host];
    if (script) {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end(script);
      return;
    }
    const headers = { "content-type": "image/gif", "cache-control": "no-store", "access-control-allow-origin": "*" };
    if (TRACKER_COOKIES[host]) headers["set-cookie"] = TRACKER_COOKIES[host];
    response.writeHead(200, headers);
    response.end(GIF);
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return { port: server.address().port, close: () => new Promise((done) => server.close(done)) };
}

// ---------------------------------------------------------------------------
// Capture in Chrome.

async function launchChrome({ port, profile, lang, headless }) {
  const mapped = [SHOP_HOST, ...TRACKER_HOSTS].map((host) => `MAP ${host} 127.0.0.1:${port}`);
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless,
    userDataDir: profile,
    enableExtensions: true,
    acceptInsecureCerts: true,
    defaultViewport: null,
    args: [
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-component-update",
      "--disable-sync",
      "--disable-features=Translate,MediaRouter,OptimizationHints",
      "--hide-scrollbars",
      "--ignore-certificate-errors",
      `--lang=${lang === "ko" ? "ko" : "en-US"}`,
      `--host-resolver-rules=${[...mapped, "MAP * ~NOTFOUND", "EXCLUDE localhost"].join(", ")}`,
      "--window-size=1320,960"
    ]
  });
  const extensionId = await browser.installExtension(ROOT);
  const extension = (await browser.extensions()).get(extensionId);
  assert.ok(extension?.enabled, "the unpacked extension must load");
  return { browser, extensionId, extension };
}

async function openPopup({ browser, extension, extensionId, page }) {
  const before = new Set(browser.targets());
  const pending = browser.waitForTarget(
    (target) => !before.has(target) && target.url() === `chrome-extension://${extensionId}/src/popup.html`,
    { timeout: 15_000 }
  );
  await page.bringToFront();
  await page.triggerExtensionAction(extension);
  const popup = await (await pending).asPage();
  await popup.waitForSelector("#verdict .verdict-card", { timeout: 15_000 });
  return popup;
}

// Waits until the verdict and every area have their answer (documents read).
async function waitSettled(popup) {
  await popup.waitForFunction(
    () => {
      const card = document.querySelector("#verdict .verdict-card");
      const areas = document.querySelectorAll("#areas [data-state]");
      return card && card.dataset.level !== "loading" && areas.length === 3 &&
        !document.querySelector('#areas [data-state="loading"]') && !document.querySelector(".verdict-pending");
    },
    { timeout: 45_000 }
  );
  await delay(1_800); // the mascot plays once (1 s) and holds its last frame
}

async function popupState(popup) {
  return popup.evaluate(() => ({
    host: document.querySelector("#siteHost")?.textContent,
    level: document.querySelector("#verdict .verdict-card")?.dataset.level,
    verdict: document.querySelector("#verdict")?.innerText.replace(/\s+/g, " "),
    areas: Array.from(document.querySelectorAll("#areas > li"), (li) => `${li.dataset.area}:${li.dataset.state}:${li.querySelector(".level-pill")?.textContent || ""}:${li.querySelector(".area-summary")?.textContent || ""}`),
    scrollHeight: document.documentElement.scrollHeight
  }));
}

async function expandArea(popup, area) {
  await popup.evaluate((id) => {
    for (const button of document.querySelectorAll('[data-action="toggle-area"][aria-expanded="true"]')) {
      if (button.dataset.area !== id) button.click();
    }
    const button = document.querySelector(`[data-action="toggle-area"][data-area="${id}"]`);
    if (button?.getAttribute("aria-expanded") !== "true") button?.click();
  }, area);
  await delay(400);
}

// Scrolls so the area's row sits just under the sticky header.
async function scrollToArea(popup, area) {
  await popup.evaluate((id) => {
    const row = document.querySelector(`#areas > li[data-area="${id}"]`);
    const header = document.querySelector(".topbar").getBoundingClientRect().height;
    scrollTo(0, Math.max(0, row.getBoundingClientRect().top + scrollY - header - 10));
  }, area);
  await delay(300);
}

// A popup cannot be resized or given another device scale, and Chrome wraps
// a scaled capture larger than the popup's own surface. So the visible
// 420×600 is captured as four 210×300 tiles at scale 2 (each 420×600 pixels,
// within the surface) and stitched into one 840×1200 image.
async function capturePopup(popup, session, path) {
  const scrollY = await popup.evaluate(() => scrollY);
  const tileWidth = POPUP.width / 2;
  const tileHeight = POPUP.height / 2;
  const target = { width: POPUP.width * SCALE, height: POPUP.height * SCALE, channels: 3 };
  target.data = Buffer.alloc(target.width * target.height * 3);
  for (const [col, row] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const clip = { x: col * tileWidth, y: scrollY + row * tileHeight, width: tileWidth, height: tileHeight, scale: SCALE };
    const { data } = await session.send("Page.captureScreenshot", { format: "png", clip });
    const tile = decodePng(Buffer.from(data, "base64"));
    assert.equal(tile.width, tileWidth * SCALE, "popup tile width");
    assert.equal(tile.height, tileHeight * SCALE, "popup tile height");
    for (let y = 0; y < tile.height; y += 1) {
      for (let x = 0; x < tile.width; x += 1) {
        const from = (y * tile.width + x) * tile.channels;
        const to = ((row * tile.height + y) * target.width + col * tile.width + x) * 3;
        tile.data.copy(target.data, to, from, from + 3);
      }
    }
  }
  await writeFile(path, encodeRgbPng(target));
}

// Opens the popup on the shop and waits for its full answer. A worker that
// has just started may miss the first page load's requests; then the page is
// loaded again.
async function openSettledPopup(context, page) {
  for (let attempt = 1; ; attempt += 1) {
    const popup = await openPopup({ ...context, page });
    await waitSettled(popup);
    const state = await popupState(popup);
    if (/^behavior:ready:/.test(state.areas[0] || "") && state.level === "high") return { popup, state };
    if (attempt === 3) return { popup, state };
    console.log(`  popup answer not complete yet (${state.areas[0]}); reloading the shop`);
    await popup.close().catch(() => {});
    await page.reload({ waitUntil: "load" });
    await delay(2_500);
  }
}

async function capture(options, lang, workDir, state) {
  state.lang = lang;
  const profile = await mkdtemp(join(tmpdir(), `unveily-store-${lang}-`));
  const context = await launchChrome({ ...state, profile, lang, headless: options.headless });
  const { browser, extensionId } = context;
  const out = (name) => join(workDir, `${lang}-${name}.png`);
  const report = { lang };
  try {
    // The welcome page opens on install; its language choice is the
    // extension's language everywhere. At 940 px its two cards (toolbar
    // legend, privacy) sit side by side.
    const welcomeTarget = await browser.waitForTarget(
      (target) => target.url() === `chrome-extension://${extensionId}/src/welcome.html`,
      { timeout: 15_000 }
    );
    const welcome = await welcomeTarget.asPage();
    await welcome.waitForFunction(() => document.querySelector("#uiLanguageSelect")?.disabled === false, { timeout: 15_000 });
    await welcome.select("#uiLanguageSelect", lang);
    await welcome.waitForFunction((code) => document.documentElement.lang === code, { timeout: 5_000 }, lang);
    await welcome.setViewport({ width: WELCOME_WIDTH, height: 1000, deviceScaleFactor: SCALE });
    await welcome.reload({ waitUntil: "load" });
    await welcome.waitForFunction((code) => document.documentElement.lang === code && !document.querySelector("#uiLanguageSelect").disabled, { timeout: 15_000 }, lang);
    await delay(800);
    report.welcome = await welcome.evaluate(() => {
      const box = (selector) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect ? { top: Math.round(rect.top + scrollY), height: Math.round(rect.height) } : null;
      };
      return {
        lang: document.documentElement.lang,
        steps: box("#steps"),
        columns: box(".columns"),
        height: document.documentElement.scrollHeight,
        background: getComputedStyle(document.body).backgroundColor
      };
    });
    await welcome.screenshot({ path: out("welcome"), fullPage: true });

    // The shop, then the popup on it.
    const page = await browser.newPage();
    await page.setViewport({ width: SHOP_WIDTH, height: 760, deviceScaleFactor: SCALE });
    await page.goto(`https://${SHOP_HOST}/`, { waitUntil: "load", timeout: 30_000 });
    await delay(2_500);
    await page.screenshot({ path: out("shop") });
    await welcome.close();

    const { popup, state: popupAnswer } = await openSettledPopup(context, page);
    report.popup = popupAnswer;
    const session = await popup.createCDPSession();
    await session.send("Emulation.setScrollbarsHidden", { hidden: true });
    await popup.evaluate(() => scrollTo(0, 0));
    await delay(300);
    await capturePopup(popup, session, out("popup-verdict"));

    await expandArea(popup, "behavior");
    await scrollToArea(popup, "behavior");
    report.behavior = await popup.$eval('#areas > li[data-area="behavior"] .area-details', (el) => el.innerText);
    await capturePopup(popup, session, out("popup-behavior"));

    await expandArea(popup, "policy");
    await scrollToArea(popup, "policy");
    report.policy = await popup.$eval('#areas > li[data-area="policy"] .area-details', (el) => el.innerText);
    await capturePopup(popup, session, out("popup-policy"));

    await expandArea(popup, "terms");
    report.terms = await popup.$eval('#areas > li[data-area="terms"] .area-details', (el) => el.innerText).catch(() => "");
    await popup.close().catch(() => {});
  } finally {
    await browser.close();
    await rm(profile, { recursive: true, force: true });
  }
  await writeFile(join(workDir, `${lang}-report.json`), JSON.stringify(report, null, 2));
  return report;
}

function checkReport(report) {
  const problems = [];
  if (report.popup?.host !== SHOP_HOST) problems.push(`popup host is ${report.popup?.host}`);
  if (!["medium", "high"].includes(report.popup?.level)) problems.push(`verdict level is ${report.popup?.level}`);
  if (!/^behavior:ready:/.test(report.popup?.areas?.[0] || "")) problems.push("no ad or analytics requests were observed");
  for (const area of report.popup?.areas || []) {
    if (!/:ready:/.test(area)) problems.push(`area not ready: ${area}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Layout. Each image is an HTML page rendered at its exact size.

const COPY = {
  ko: {
    shots: [
      { title: "열면 바로<br>답이 보여요", sub: "사이트가 하는 일, 개인정보 처리방침, 이용약관을 함께 보고 하나의 답으로 알려 줘요. 사이트의 쿠키 선택도 여기서 골라요." },
      { title: "어떤 회사로<br>방문 기록이 가는지", sub: "연결된 광고·통계 회사와, 내가 아무것도 고르기 전에 연결됐는지 보여 줘요." },
      { title: "처리방침의 눈여겨볼<br>조항을 쉬운 말로", sub: "눈여겨볼 문장과 그 뜻, 할 수 있는 일, 좋은 점까지 함께 보여 줘요." },
      { title: "모든 분석은<br>내 브라우저 안에서", sub: "살펴본 내용을 어디에도 보내지 않아요. 입력한 내용이나 쿠키 값은 보지 않아요." }
    ],
    fictional: "화면 속 쇼핑몰은 예시용 가상 사이트예요.",
    shopTab: "예시몰 — 겨울 준비 기획전",
    welcomeTab: "unveily 시작하기",
    promo: "이 사이트가 내 정보를<br>어떻게 다루는지 한눈에",
    marqueeTitle: "이 사이트가 내 정보를<br>어떻게 다루는지 한눈에",
    marqueeSub: "아이콘을 누르면 바로 답이 보여요",
    levels: ["낮음", "주의", "높음"]
  },
  en: {
    shots: [
      { title: "The answer,<br>the moment<br>you open it", sub: "unveily checks what the site does, its privacy policy and its terms, and sums them up in one answer. You can make the site's cookie choice from the same place." },
      { title: "Which companies<br>get your visit", sub: "See the ad and analytics companies a site contacts, and whether that happened before you chose anything." },
      { title: "The clauses<br>that matter,<br>in plain words", sub: "See the sentence itself, what it means and what you can do, along with the good points." },
      { title: "Everything stays<br>in your browser", sub: "What unveily sees isn't sent anywhere. It never looks at what you type or what's inside cookies." }
    ],
    fictional: "The shop shown is a fictional demo site.",
    shopTab: "Yesi Mall — Winter sale",
    welcomeTab: "Welcome to unveily",
    promo: "See how a site handles<br>your data, at a glance",
    marqueeTitle: "See how a site handles<br>your data, at a glance",
    marqueeSub: "Click the icon and the answer is right there",
    levels: ["Low", "Caution", "High"]
  }
};

const FONT = `-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Segoe UI", "Noto Sans KR", sans-serif`;

function baseCss(width, height) {
  return `* { box-sizing: border-box; margin: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; }
body { position: relative; font-family: ${FONT}; color: #1f212c; background: linear-gradient(150deg, #f4f1fe 0%, #ebe5fc 45%, #e2dafa 100%); -webkit-font-smoothing: antialiased; }
.glow { position: absolute; border-radius: 50%; filter: blur(60px); opacity: .55; }`;
}

async function dataUri(path, type = "image/png") {
  return `data:${type};base64,${(await readFile(path)).toString("base64")}`;
}

async function brandAssets() {
  const read = (path, type) => dataUri(join(ROOT, path), type);
  return {
    wordmark: await read("src/brand/logo-wordmark.svg", "image/svg+xml"),
    mark: await read("src/brand/logo-mark.svg", "image/svg+xml"),
    sprite: {
      low: await read("src/brand/popup/low.webp", "image/webp"),
      medium: await read("src/brand/popup/medium.webp", "image/webp"),
      high: await read("src/brand/popup/high.webp", "image/webp")
    },
    toolbar: {
      low: await read("src/brand/toolbar/low/09-32.png"),
      medium: await read("src/brand/toolbar/medium/09-32.png"),
      high: await read("src/brand/toolbar/high/09-32.png")
    },
    icon: await read("icons/icon-32.png")
  };
}

// The last frame of a 10-frame popup sprite, drawn at `size` px.
function mascot(sprite, size, extra = "") {
  return `<div class="mascot" style="width:${size}px;height:${size}px;background:url(${sprite}) 100% 0/auto ${size}px no-repeat;${extra}"></div>`;
}

// The browser window on the right of each screenshot (canvas pixels). The
// popup hangs under the toolbar button, right edges aligned, as in Chrome.
const BROWSER = { left: 452, top: 32, width: 804, toolbar: 84 };
const ACTION_RIGHT = BROWSER.left + BROWSER.width - 14 - 18 - 10;
const POPUP_SCALE = 1.1;

function browserFrame({ tab, url, favicon, actionIcon, content, pressed = true, background = "#fff", height = 0 }) {
  return `<div class="window" style="left:${BROWSER.left}px;top:${BROWSER.top}px;width:${BROWSER.width}px;${height ? `height:${height}px;` : ""}">
  <div class="tabs"><div class="tab">${favicon}<span>${escapeHtml(tab)}</span><b>×</b></div></div>
  <div class="bar">
    <svg width="76" height="18" viewBox="0 0 76 18" fill="none" stroke="#6b6878" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3 2 9l6 6M2 9h13"/><path d="M36 3l6 6-6 6M42 9H29" opacity=".45"/><path d="M71 6.5A7 7 0 1 0 72 11M72 2.5v4.5h-4.5"/></svg>
    <div class="url">${url}</div>
    <div class="actions"><span class="ext${pressed ? " pressed" : ""}"><img src="${actionIcon}" width="22" height="22"></span><svg width="18" height="18" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.8" fill="#6b6878"/><circle cx="12" cy="12" r="1.8" fill="#6b6878"/><circle cx="12" cy="19" r="1.8" fill="#6b6878"/></svg></div>
  </div>
  <div class="content" style="background:${background}">${content}</div>
</div>`;
}

const FRAME_CSS = `
.window { position: absolute; height: 820px; border-radius: 14px; background: #fff; overflow: hidden; box-shadow: 0 30px 70px rgba(62, 40, 150, .20), 0 3px 10px rgba(62, 40, 150, .10); }
.tabs { height: 40px; background: #e7e3f3; padding: 8px 12px 0; display: flex; }
.tab { display: flex; align-items: center; gap: 8px; width: 250px; height: 32px; padding: 0 12px; border-radius: 10px 10px 0 0; background: #f8f7fc; font-size: 12.5px; color: #3b3a46; white-space: nowrap; overflow: hidden; }
.tab span { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.tab b { font-weight: 400; color: #8c8999; }
.tab img, .tab i { flex: 0 0 auto; }
.fav { display: block; width: 16px; height: 16px; border-radius: 5px; background: #2f6b4f; position: relative; }
.fav::after { content: ""; position: absolute; inset: 4px; border-radius: 50%; border: 2px solid #f4efe3; }
.bar { height: 44px; background: #f8f7fc; border-bottom: 1px solid #e6e3ef; display: flex; align-items: center; gap: 14px; padding: 0 14px; }
.url { flex: 1; min-width: 0; height: 32px; border-radius: 16px; background: #ebe8f3; display: flex; align-items: center; gap: 8px; padding: 0 14px; font-size: 13.5px; color: #2d2c36; white-space: nowrap; overflow: hidden; }
.url .dim { color: #85828f; }
.actions { display: flex; align-items: center; gap: 10px; }
.ext { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; }
.ext.pressed { background: #dcd5f5; }
.content { position: relative; height: 736px; overflow: hidden; background: #fff; }
.content > img.page { display: block; }
.popup { position: absolute; top: ${BROWSER.top + BROWSER.toolbar + 4}px; left: ${ACTION_RIGHT - Math.round(POPUP.width * POPUP_SCALE)}px; width: ${Math.round(POPUP.width * POPUP_SCALE)}px; height: ${Math.round(POPUP.height * POPUP_SCALE)}px; border-radius: 10px; overflow: hidden; background: #fff; box-shadow: 0 24px 60px rgba(30, 20, 80, .28), 0 0 0 1px rgba(30, 20, 80, .10); }
.popup img { display: block; width: 100%; height: 100%; }
.copy { position: absolute; left: 64px; top: 0; bottom: 0; width: 352px; }
.copy .logo { position: absolute; top: 60px; height: 34px; }
.copy .text { position: absolute; top: 212px; }
.copy h1 { font-size: 44px; line-height: 1.22; font-weight: 800; letter-spacing: -0.02em; }
.copy p.sub { margin-top: 24px; font-size: 19px; line-height: 1.6; color: #4b4d5e; text-wrap: pretty; }
.copy .note { position: absolute; bottom: 40px; font-size: 13px; color: #6f6b84; }
.lang-ko .copy h1 { letter-spacing: -0.035em; }
.lang-ko .copy p.sub { word-break: keep-all; }
.lang-en .copy h1 { font-size: 42px; line-height: 1.18; }`;

const LOCK = `<svg width="12" height="14" viewBox="0 0 12 14"><rect x="1" y="6" width="10" height="7.5" rx="1.6" fill="#5d5a68"/><path d="M3.3 6V4.3a2.7 2.7 0 0 1 5.4 0V6" fill="none" stroke="#5d5a68" stroke-width="1.6"/></svg>`;

// One 1280×800 screenshot: the copy on the left, the browser on the right
// with either the shop and the popup, or the welcome page.
function storeShotHtml({ lang, index, assets, shopImage, popupImage, level, welcome }) {
  const copy = COPY[lang].shots[index];
  let frame;
  if (welcome) {
    const scale = BROWSER.width / WELCOME_WIDTH;
    frame = browserFrame({
      tab: COPY[lang].welcomeTab,
      url: `<img src="${assets.icon}" width="16" height="16"><span>unveily</span><span class="dim">chrome-extension://…/src/welcome.html</span>`,
      favicon: `<img src="${assets.mark}" width="14" height="15">`,
      actionIcon: assets.icon,
      pressed: false,
      content: `<img class="page" src="${welcome.image}" style="width:${BROWSER.width}px;margin-top:${-Math.round(welcome.top * scale)}px">`,
      background: welcome.background,
      // A page that ends above the canvas edge ends the window too.
      height: Math.min(820, BROWSER.toolbar + Math.round((welcome.height - welcome.top) * scale))
    });
  } else {
    frame = browserFrame({
      tab: COPY[lang].shopTab,
      url: `${LOCK}<span>${SHOP_HOST}</span>`,
      favicon: `<i class="fav"></i>`,
      actionIcon: assets.toolbar[level],
      content: `<img class="page" src="${shopImage}" style="width:${SHOP_WIDTH}px">`
    });
  }
  const popup = welcome ? "" : `<div class="popup"><img src="${popupImage}"></div>`;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>${baseCss(1280, 800)}${FRAME_CSS}</style></head>
<body class="lang-${lang}">
  <div class="glow" style="left:-120px;top:520px;width:420px;height:420px;background:#cfc2fb"></div>
  <div class="copy">
    <img class="logo" src="${assets.wordmark}">
    <div class="text"><h1>${copy.title}</h1><p class="sub">${escapeHtml(copy.sub)}</p></div>
    ${welcome ? "" : `<p class="note">${escapeHtml(COPY[lang].fictional)}</p>`}
  </div>
  ${frame}
  ${popup}
</body></html>`;
}

function promoSmallHtml({ lang, assets }) {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>${baseCss(440, 280)}
.logo { position: absolute; left: 30px; top: 46px; height: 34px; }
p { position: absolute; left: 32px; top: 112px; font-size: ${lang === "ko" ? 21 : 20}px; line-height: 1.45; font-weight: 700; letter-spacing: ${lang === "ko" ? "-0.03em" : "-0.01em"}; color: #2a2b38; }
.mascot { position: absolute; right: 8px; bottom: 6px; }
</style></head><body>
  <div class="glow" style="right:-30px;bottom:-40px;width:240px;height:240px;background:#c9bbfa"></div>
  <img class="logo" src="${assets.wordmark}">
  <p>${COPY[lang].promo}</p>
  ${mascot(assets.sprite.low, 168)}
</body></html>`;
}

function promoMarqueeHtml({ lang, assets }) {
  const pills = [
    ["low", "#ecf6f0", "#276843"],
    ["medium", "#fdf3e3", "#8a5100"],
    ["high", "#fbebea", "#ad2f26"]
  ];
  const cards = pills
    .map(([level, tint, ink], i) => `<div class="card">${mascot(assets.sprite[level], 168)}<span class="pill" style="background:${tint};color:${ink}">${COPY[lang].levels[i]}</span></div>`)
    .join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>${baseCss(1400, 560)}
.logo { position: absolute; left: 88px; top: 120px; height: 52px; }
h1 { position: absolute; left: 90px; top: 214px; font-size: ${lang === "ko" ? 46 : 44}px; line-height: 1.25; font-weight: 800; letter-spacing: ${lang === "ko" ? "-0.035em" : "-0.02em"}; }
p { position: absolute; left: 92px; top: 358px; font-size: 22px; color: #4b4d5e; }
.cards { position: absolute; right: 80px; top: 104px; display: flex; gap: 22px; }
.card { width: 196px; height: 300px; border-radius: 26px; background: rgba(255, 255, 255, .72); box-shadow: 0 18px 40px rgba(62, 40, 150, .14); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; }
.pill { font-size: 20px; font-weight: 800; border-radius: 999px; padding: 6px 20px; }
</style></head><body>
  <div class="glow" style="right:120px;top:40px;width:520px;height:420px;background:#d3c7fb"></div>
  <img class="logo" src="${assets.wordmark}">
  <h1>${COPY[lang].marqueeTitle}</h1>
  <p>${escapeHtml(COPY[lang].marqueeSub)}</p>
  <div class="cards">${cards}</div>
</body></html>`;
}

// ---------------------------------------------------------------------------
// PNG: the store wants 24-bit images without alpha. Chrome's screenshots of
// an opaque page are RGB already; anything else is flattened on white. The
// decoder reads Chrome's own output only: 8-bit RGB or RGBA, not interlaced.

function pngInfo(buffer) {
  assert.equal(buffer.subarray(1, 4).toString("latin1"), "PNG");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bitDepth: buffer[24], colorType: buffer[25], interlace: buffer[28] };
}

function decodePng(buffer) {
  const { width, height, bitDepth, colorType, interlace } = pngInfo(buffer);
  assert.ok(bitDepth === 8 && (colorType === 2 || colorType === 6) && interlace === 0, `unsupported PNG ${colorType}/${bitDepth}/${interlace}`);
  const channels = colorType === 6 ? 4 : 3;
  const idat = [];
  for (let at = 8; at < buffer.length; ) {
    const length = buffer.readUInt32BE(at);
    if (buffer.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(buffer.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? data[y * stride + x - channels] : 0;
      const up = y > 0 ? data[(y - 1) * stride + x] : 0;
      const upLeft = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
      let value = raw[line + x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      data[y * stride + x] = value & 255;
    }
  }
  return { width, height, channels, data };
}

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

// 8-bit RGB, each row with the "up" filter (good enough for UI pictures).
function encodeRgbPng({ width, height, data }) {
  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rows[y * (stride + 1)] = 2;
    for (let x = 0; x < stride; x += 1) {
      rows[y * (stride + 1) + 1 + x] = (data[y * stride + x] - (y > 0 ? data[(y - 1) * stride + x] : 0)) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(rows, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function flattenPng(buffer) {
  const info = pngInfo(buffer);
  if (info.colorType === 2 && info.bitDepth === 8) return buffer;
  const image = decodePng(buffer);
  const rgb = Buffer.alloc(image.width * image.height * 3);
  for (let i = 0; i < image.width * image.height; i += 1) {
    const alpha = image.data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c += 1) rgb[i * 3 + c] = Math.round(image.data[i * 4 + c] * alpha + 255 * (1 - alpha));
  }
  return encodeRgbPng({ width: image.width, height: image.height, data: rgb });
}

async function render(browser, html, width, height, path, workDir) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  if (workDir) await writeFile(path.replace(/\.png$/, ".html").replace(dirname(path), workDir), html);
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  const shot = Buffer.from(await page.screenshot({ type: "png" }));
  await page.close();
  const png = flattenPng(shot);
  const info = pngInfo(png);
  assert.equal(info.width, width);
  assert.equal(info.height, height);
  assert.equal(info.colorType, 2, "24-bit RGB");
  await writeFile(path, png);
  return path;
}

async function compose(options, workDir) {
  const assets = await brandAssets();
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--hide-scrollbars"] });
  const written = [];
  try {
    for (const lang of options.langs) {
      const report = JSON.parse(await readFile(join(workDir, `${lang}-report.json`), "utf8"));
      const level = ["low", "medium", "high"].includes(report.popup?.level) ? report.popup.level : "medium";
      const shop = await dataUri(join(workDir, `${lang}-shop.png`));
      const shots = [
        { popup: "popup-verdict" },
        { popup: "popup-behavior" },
        { popup: "popup-policy" },
        { welcome: true }
      ];
      // Shot 4 starts just below the welcome page's step cards, so the
      // toolbar legend and the privacy card are what shows.
      const steps = report.welcome?.steps;
      const welcome = {
        image: await dataUri(join(workDir, `${lang}-welcome.png`)),
        top: steps ? steps.top + steps.height + 2 : Math.max(0, (report.welcome?.columns?.top || 0) - 12),
        background: report.welcome?.background || "#f5f7fa",
        height: report.welcome?.height || 10_000
      };
      for (const [index, shot] of shots.entries()) {
        const html = storeShotHtml({
          lang,
          index,
          assets,
          level,
          shopImage: shop,
          popupImage: shot.popup ? await dataUri(join(workDir, `${lang}-${shot.popup}.png`)) : "",
          welcome: shot.welcome ? welcome : null
        });
        written.push(await render(browser, html, 1280, 800, join(options.out, `store-${lang}-${index + 1}.png`), workDir));
      }
      written.push(await render(browser, promoSmallHtml({ lang, assets }), 440, 280, join(options.out, `promo-small-${lang}.png`), workDir));
      written.push(await render(browser, promoMarqueeHtml({ lang, assets }), 1400, 560, join(options.out, `promo-marquee-${lang}.png`), workDir));
    }
  } finally {
    await browser.close();
  }
  return written;
}

// ---------------------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const workDir = options.work || (await mkdtemp(join(tmpdir(), "unveily-store-work-")));
  await mkdir(workDir, { recursive: true });
  await mkdir(options.out, { recursive: true });
  try {
    if (!options.composeOnly) {
      const state = { lang: "ko" };
      const server = await startServer(workDir, state);
      state.port = server.port;
      try {
        for (const lang of options.langs) {
          const report = await capture(options, lang, workDir, state);
          const problems = checkReport(report);
          console.log(`${lang}: ${report.popup?.level} — ${report.popup?.verdict}`);
          for (const area of report.popup?.areas || []) console.log(`  ${area}`);
          if (problems.length) throw new Error(`${lang} capture is not usable: ${problems.join("; ")}`);
        }
      } finally {
        await server.close();
      }
    }
    for (const path of await compose(options, workDir)) console.log(`wrote ${path}`);
  } finally {
    if (!options.work) await rm(workDir, { recursive: true, force: true });
  }
}

await main();
