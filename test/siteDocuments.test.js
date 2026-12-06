import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SITE_DOCUMENT_CACHE_ENTRIES,
  SITE_DOCUMENT_CACHE_TTL_MS,
  createSiteDocumentFetcher
} from "../src/siteDocuments.js";

const PRIVACY_TEXT =
  "We collect your name, email address, and IP address to provide the service. " +
  "We may share data with service providers who process it on our behalf. " +
  "We retain personal information for 30 days after you close your account. " +
  "You may request access, correction, and deletion of your personal data at any time. " +
  "We use cookies to keep you signed in and to measure how the service is used. " +
  "Contact privacy@example.com with any question about this policy.";

const TERMS_TEXT =
  "제1조(목적) 이 약관은 주식회사 예시(이하 \"회사\")가 제공하는 서비스의 이용과 관련하여 회사와 회원의 권리, 의무 및 책임사항을 규정함을 목적으로 합니다. " +
  "제2조(약관의 효력 및 변경) 회사는 이 약관의 내용을 회원이 쉽게 알 수 있도록 서비스 초기 화면에 게시합니다. " +
  "회사는 관련 법령을 위배하지 않는 범위에서 이 약관을 개정할 수 있으며, 개정 시 적용일자 7일 전부터 공지합니다. " +
  "제3조(회원의 의무) 회원은 관계 법령과 이 약관의 규정을 준수하여야 합니다. " +
  "제4조(서비스의 중단) 회사는 설비 점검 등의 사유로 서비스를 일시 중단할 수 있습니다. " +
  "제5조(책임의 제한) 회사는 천재지변으로 인한 손해에 대하여 책임을 지지 않습니다. " +
  "제6조(분쟁의 해결) 이 약관과 관련한 분쟁은 민사소송법에 따른 관할 법원에서 해결합니다.";

const html = (body, title = "Privacy Policy") => `<title>${title}</title><main>${body}</main>`;

function harness() {
  const state = {
    documentId: "document-one",
    tabUrl: "https://www.example.com/",
    clock: 1_000_000,
    fetches: [],
    respond: () => assert.fail("unexpected fetch")
  };
  const fetcher = createSiteDocumentFetcher({
    currentTopDocument: async () =>
      state.documentId ? { tab: { url: state.tabUrl }, documentId: state.documentId } : null,
    fetchDocument: async (url) => {
      state.fetches.push(url);
      return state.respond(url);
    },
    now: () => state.clock
  });
  const request = (url, documentId = "document-one") => fetcher.fetch(7, documentId, url);
  return { state, request };
}

const htmlDocument = (url, body, title) => ({ url, text: html(body, title), contentType: "text/html; charset=utf-8" });

test("the fetcher needs a way to read the tab's current document", () => {
  assert.throws(() => createSiteDocumentFetcher(), /currentTopDocument/);
});

test("unsafe addresses and changed pages are refused before any fetch", async () => {
  const { state, request } = harness();
  for (const url of [
    "http://www.example.com/privacy",
    "https://localhost/privacy",
    "https://www.example.com/privacy?token=abc",
    "https://user:pass@www.example.com/privacy",
    "javascript:alert(1)",
    "/privacy",
    ""
  ]) {
    assert.deepEqual(await request(url), { ok: false, code: "INVALID_URL" }, url);
  }
  assert.deepEqual(await request("https://www.example.com/privacy", "document-zero"), {
    ok: false,
    code: "STALE_PAGE"
  });
  state.documentId = "";
  assert.deepEqual(await request("https://www.example.com/privacy"), { ok: false, code: "STALE_PAGE" });
  state.documentId = "document-one";
  state.tabUrl = "chrome://settings/";
  assert.deepEqual(await request("https://www.example.com/privacy"), { ok: false, code: "STALE_PAGE" });
  assert.equal(state.fetches.length, 0);
});

test("a fetched privacy policy comes back bounded, named and kinded", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, `<h1>Privacy Policy</h1>${PRIVACY_TEXT}`, "Privacy Policy &amp; Cookies | Example");
  const result = await request("https://example.com/privacy#rights");
  assert.deepEqual(result, {
    ok: true,
    url: "https://example.com/privacy",
    finalUrl: "https://example.com/privacy",
    title: "Privacy Policy & Cookies | Example",
    text: `Privacy Policy ${PRIVACY_TEXT}`,
    truncated: false,
    kind: "privacy"
  });
  assert.deepEqual(state.fetches, ["https://example.com/privacy"]);
});

// Live QA (www.tripo3d.ai/privacy, a Nuxt page; Next.js pages have the same
// shape): the title names only the brand, the policy is server-rendered in
// <main>, and the framework's data scripts repeat it. The text comes from the
// markup; scripts are never read, so a page that only carries its policy in a
// data script has too little text.
test("a server-rendered app page gives its policy from the markup, never from its data scripts", async () => {
  const { state, request } = harness();
  const dataScripts =
    `<script id="__NUXT_DATA__" type="application/json">["Privacy Policy","<p>ONLY-IN-DATA</p></main></body>"]</script>` +
    `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"body":"ONLY-IN-DATA"}}}</script>` +
    `<script>self.__next_f.push([1,"ONLY-IN-DATA"])</script>`;
  state.respond = (url) => ({
    url,
    text:
      `<!DOCTYPE html><html><head><title>Tripo AI</title><script src="/_nuxt/entry.js"></script></head>` +
      `<body><div id="__nuxt"><header><nav><a href="/">Home</a></nav></header>` +
      `<main><div class="policy"><h1>Privacy Policy</h1><p>Effective Date: November 13, 2026</p><p>${PRIVACY_TEXT}</p></div></main>` +
      `</div>${dataScripts}</body></html>`,
    contentType: "text/html; charset=utf-8"
  });
  const result = await request("https://www.example.com/ko/privacy");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.kind, "privacy");
  assert.equal(result.title, "Privacy Policy");
  assert.match(result.text, /^Privacy Policy Effective Date: November 13, 2026 We collect your name/);
  assert.doesNotMatch(result.text, /ONLY-IN-DATA|Home/);

  state.respond = (url) => ({
    url,
    text: `<html><head><title>Tripo AI</title></head><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"body":${JSON.stringify(`Privacy Policy ${PRIVACY_TEXT}`)}}}}</script></body></html>`,
    contentType: "text/html; charset=utf-8"
  });
  assert.deepEqual(await request("https://www.example.com/privacy"), { ok: false, code: "TOO_LITTLE_TEXT" });
});

test("terms are recognised through their title and plain-text documents are read as text", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, `<h2>서비스 이용약관</h2>${TERMS_TEXT}`, "이용약관");
  const terms = await request("https://www.example.com/terms");
  assert.equal(terms.ok, true, JSON.stringify(terms));
  assert.equal(terms.kind, "terms");
  assert.equal(terms.title, "이용약관");

  state.respond = (url) => ({ url, text: `Privacy Policy\n\n${PRIVACY_TEXT} <not a tag>`, contentType: "text/plain" });
  const plain = await request("https://www.example.com/privacy.txt");
  assert.equal(plain.ok, true);
  assert.equal(plain.title, "");
  assert.match(plain.text, /<not a tag>$/);
});

test("too little text, a non-policy page and a failed fetch each have their own code", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, "Privacy Policy. We collect your email address.".padEnd(120, "."));
  assert.deepEqual(await request("https://www.example.com/a"), { ok: false, code: "TOO_LITTLE_TEXT" });
  state.respond = (url) => htmlDocument(url, "Slice the onions thinly and fry them slowly until golden brown. ".repeat(12), "Recipes");
  assert.deepEqual(await request("https://www.example.com/b"), { ok: false, code: "NOT_POLICY" });
  state.respond = () => {
    throw new TypeError("Failed to fetch");
  };
  assert.deepEqual(await request("https://www.example.com/c"), { ok: false, code: "FETCH_FAILED" });
  // Ruling R24: a redirect is reported as such, so the popup can offer to
  // open the document in a tab instead.
  state.respond = () => {
    throw Object.assign(new Error("Policy redirects are not allowed"), { code: "REDIRECTED" });
  };
  assert.deepEqual(await request("https://www.example.com/d"), { ok: false, code: "REDIRECTED" });

  // Failures are not cached: the same address is fetched again.
  state.respond = (url) => htmlDocument(url, PRIVACY_TEXT);
  assert.equal((await request("https://www.example.com/a")).ok, true);
  assert.deepEqual(state.fetches, [
    "https://www.example.com/a",
    "https://www.example.com/b",
    "https://www.example.com/c",
    "https://www.example.com/d",
    "https://www.example.com/a"
  ]);
});

test("text over the analysis limit is cut to it and marked truncated (ruling R9)", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, `${PRIVACY_TEXT} ${"We keep records of your orders. ".repeat(5_000)}`);
  const result = await request("https://www.example.com/long");
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.text.length, 120_000);
});

test("successes are reused for 30 minutes, then fetched again", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, PRIVACY_TEXT);
  const first = await request("https://example.com/privacy");
  assert.equal(state.fetches.length, 1);

  state.clock += SITE_DOCUMENT_CACHE_TTL_MS - 1;
  assert.deepEqual(await request("https://example.com/privacy"), first);
  assert.deepEqual(await request("https://example.com/privacy#section-2"), first);
  assert.equal(state.fetches.length, 1);
  // The page context is still checked for a cached document.
  assert.deepEqual(await request("https://example.com/privacy", "document-two"), { ok: false, code: "STALE_PAGE" });

  state.clock += 1;
  assert.equal((await request("https://example.com/privacy")).ok, true);
  assert.equal(state.fetches.length, 2);
});

test("the cache keeps a bounded number of documents, dropping the oldest first", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, PRIVACY_TEXT);
  for (let index = 0; index <= MAX_SITE_DOCUMENT_CACHE_ENTRIES; index += 1) {
    assert.equal((await request(`https://www.example.com/policies/${index}`)).ok, true);
  }
  const fetched = state.fetches.length;
  assert.equal((await request(`https://www.example.com/policies/${MAX_SITE_DOCUMENT_CACHE_ENTRIES}`)).ok, true);
  assert.equal(state.fetches.length, fetched, "a recent entry is still cached");
  assert.equal((await request("https://www.example.com/policies/0")).ok, true);
  assert.equal(state.fetches.length, fetched + 1, "the oldest entry was dropped");
});

test("two requests for one document share a single fetch", async () => {
  const { state, request } = harness();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  state.respond = async (url) => {
    await gate;
    return htmlDocument(url, PRIVACY_TEXT);
  };
  const pending = [request("https://www.example.com/privacy"), request("https://www.example.com/privacy")];
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [first, second] = await Promise.all(pending);
  assert.equal(first.ok, true);
  assert.deepEqual(first, second);
  assert.equal(state.fetches.length, 1);
});

test("a navigation during the fetch makes the answer stale but keeps the document cached", async () => {
  const { state, request } = harness();
  state.respond = (url) => {
    state.documentId = "document-two";
    return htmlDocument(url, PRIVACY_TEXT);
  };
  assert.deepEqual(await request("https://www.example.com/privacy"), { ok: false, code: "STALE_PAGE" });
  state.respond = () => assert.fail("the document was cached");
  assert.equal((await request("https://www.example.com/privacy", "document-two")).ok, true);
  assert.equal(state.fetches.length, 1);
});

// Ruling R26: nothing thrown inside the fetcher escapes the code contract.
test("a throw while reading the document or the tab still answers with a code", async () => {
  const { state, request } = harness();
  state.respond = (url) => ({
    url,
    contentType: "text/html",
    get text() {
      throw new Error("unreadable body");
    }
  });
  assert.deepEqual(await request("https://www.example.com/privacy"), { ok: false, code: "FETCH_FAILED" });
  state.respond = (url) => htmlDocument(url, PRIVACY_TEXT);
  assert.equal((await request("https://www.example.com/privacy")).ok, true, "a failure is not cached");
  assert.equal(state.fetches.length, 2);

  const throwing = createSiteDocumentFetcher({
    currentTopDocument: async () => {
      throw new Error("tab gone");
    },
    fetchDocument: async () => assert.fail("must not fetch")
  });
  assert.deepEqual(await throwing.fetch(7, "document-one", "https://www.example.com/privacy"), {
    ok: false,
    code: "STALE_PAGE"
  });
});

test("only the page's own domain or a sister domain is fetched; any other host is OTHER_SITE without a request", async () => {
  const { state, request } = harness();
  state.respond = (url) => htmlDocument(url, PRIVACY_TEXT);
  for (const url of ["https://other.example.net/privacy", "https://example.com.evil.org/privacy", "https://evil.org/www.example.com"]) {
    assert.deepEqual(await request(url), { ok: false, code: "OTHER_SITE" }, url);
  }
  assert.deepEqual(state.fetches, []);

  assert.equal((await request("https://policies.example.com/privacy")).ok, true);

  state.tabUrl = "https://www.youtube.com/";
  assert.equal((await request("https://policies.google.com/privacy")).ok, true, "a listed sister domain");
  assert.deepEqual(await request("https://policies.example.com/terms"), { ok: false, code: "OTHER_SITE" });
  assert.equal(state.fetches.length, 2);
});
