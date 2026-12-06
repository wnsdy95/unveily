import assert from "node:assert/strict";
import test from "node:test";

import {
  DISCOVERY_DEADLINE_MS,
  SHARED_HOSTING_DOMAINS,
  createDocumentDiscovery,
  discoveryCandidates,
  extractLinkCandidatesFromHtml
} from "../src/documentDiscovery.js";

const PAGE = "https://studio.tripo3d.ai/ko";

function redirected() {
  return Object.assign(new Error("redirected"), { code: "REDIRECTED" });
}

test("link candidates carry the footer flag and a resolved, decoded address", () => {
  assert.deepEqual(
    extractLinkCandidatesFromHtml(
      '<footer><a href="/privacy">개인정보처리방침</a></footer><a href="/x">x</a>',
      "https://a.example/"
    ),
    [
      { href: "https://a.example/privacy", text: "개인정보처리방침", inFooter: true },
      { href: "https://a.example/x", text: "x", inFooter: false }
    ]
  );
  const [decoded] = extractLinkCandidatesFromHtml('<a href="/p?a=1&amp;b=2"><span>Privacy</span> Policy</a>', "https://a.example/");
  assert.deepEqual(decoded, { href: "https://a.example/p?a=1&b=2", text: "Privacy Policy", inFooter: false });
  // Scripts, comments and non-web links give nothing.
  assert.deepEqual(
    extractLinkCandidatesFromHtml(
      '<script>var a="<a href=\'/s\'>s</a>"</script><!-- <a href="/c">c</a> --><a href="javascript:void(0)">j</a><a href="mailto:a@b.c">m</a>',
      "https://a.example/"
    ),
    []
  );
});

test("unclosed anchors cannot stall the scanner or exceed the candidate cap", () => {
  const started = performance.now();
  assert.ok(extractLinkCandidatesFromHtml("<a ".repeat(5_000), "https://a.example/").length <= 200);
  assert.ok(extractLinkCandidatesFromHtml('<a href="/p">'.repeat(5_000), "https://a.example/").length <= 200);
  assert.ok(extractLinkCandidatesFromHtml('<a href="/p" x="'.repeat(5_000), "https://a.example/").length <= 200);
  assert.ok(performance.now() - started < 50 * 3);
});

test("candidate places: home pages, then well-known addresses with Korean builders first", () => {
  const ko = discoveryCandidates(PAGE, { language: "ko-KR" });
  assert.deepEqual(ko.homes, ["https://studio.tripo3d.ai/", "https://tripo3d.ai/", "https://www.tripo3d.ai/"]);
  assert.ok(
    ko.addresses.privacy.indexOf("https://studio.tripo3d.ai/member/privacy.html") <
      ko.addresses.privacy.indexOf("https://studio.tripo3d.ai/privacy")
  );
  assert.ok(
    ko.addresses.terms.indexOf("https://studio.tripo3d.ai/service/agreement.php") <
      ko.addresses.terms.indexOf("https://studio.tripo3d.ai/terms")
  );
  const en = discoveryCandidates(PAGE, { language: "en" });
  assert.equal(en.addresses.privacy[0], "https://studio.tripo3d.ai/privacy");
  assert.equal(en.addresses.privacy.length, 8);
  assert.equal(en.addresses.terms.length, 9);

  assert.deepEqual(discoveryCandidates("https://www.tripo3d.ai/", {}).homes, ["https://tripo3d.ai/"]);
  assert.deepEqual(discoveryCandidates("https://tripo3d.ai/?x=1", {}).homes, [
    "https://tripo3d.ai/",
    "https://www.tripo3d.ai/"
  ]);
  assert.deepEqual(discoveryCandidates("https://tripo3d.ai/app", {}).homes, [
    "https://tripo3d.ai/",
    "https://www.tripo3d.ai/"
  ]);
  assert.deepEqual(discoveryCandidates("chrome://extensions", {}).homes, []);
});

function stubs({ pages = {}, documents = {} } = {}) {
  const calls = { html: [], docs: [] };
  return {
    calls,
    fetchHtml: async (url) => {
      calls.html.push(url);
      if (!(url in pages)) throw new Error("offline");
      if (pages[url] instanceof Error) throw pages[url];
      return pages[url];
    },
    fetchDocument: async (url) => {
      calls.docs.push(url);
      return documents[url] || { ok: false, code: "FETCH_FAILED" };
    }
  };
}

test("a redirected apex is skipped and www's footer link is found as main_site", async () => {
  const s = stubs({
    pages: {
      "https://studio.tripo3d.ai/": "<main>app</main>",
      "https://tripo3d.ai/": redirected(),
      "https://www.tripo3d.ai/": '<footer><a href="/legal/privacy">Privacy Policy</a></footer>'
    },
    documents: { "https://www.tripo3d.ai/legal/privacy": { ok: true, kind: "privacy" } }
  });
  const discovery = createDocumentDiscovery(s);
  assert.deepEqual(await discovery.discover(PAGE, ["privacy"], { language: "en" }), {
    found: { privacy: { url: "https://www.tripo3d.ai/legal/privacy", via: "main_site" } },
    complete: true
  });
  assert.deepEqual(s.calls.html, [
    "https://studio.tripo3d.ai/",
    "https://tripo3d.ai/",
    "https://www.tripo3d.ai/"
  ]);
});

test("the page's own home page names its links with via home; another site's link is not fetched", async () => {
  const s = stubs({
    pages: {
      "https://studio.tripo3d.ai/": '<a href="https://evil.example/privacy">Privacy</a><a href="/terms">Terms of Service</a>'
    },
    documents: { "https://studio.tripo3d.ai/terms": { ok: true, kind: "terms" } }
  });
  const { found } = await createDocumentDiscovery(s).discover(PAGE, ["privacy", "terms"], {});
  assert.deepEqual(found.terms, { url: "https://studio.tripo3d.ai/terms", via: "home" });
  assert.ok(!s.calls.docs.includes("https://evil.example/privacy"));
});

test("a well-known address is found as known_address, and stops the search", async () => {
  const s = stubs({ documents: { "https://studio.tripo3d.ai/member/privacy.html": { ok: true, kind: "privacy" } } });
  const { found } = await createDocumentDiscovery(s).discover(PAGE, ["privacy"], { language: "ko" });
  assert.deepEqual(found, { privacy: { url: "https://studio.tripo3d.ai/member/privacy.html", via: "known_address" } });
  assert.deepEqual(s.calls.docs, ["https://studio.tripo3d.ai/member/privacy.html"]);
});

test("the budget holds when nothing is found", async () => {
  const s = stubs();
  assert.deepEqual(await createDocumentDiscovery(s).discover(PAGE, ["privacy", "terms"], {}), { found: {}, complete: true });
  assert.ok(s.calls.html.length <= 3);
  for (const part of ["privacy", "terms", "agreement"]) {
    assert.ok(s.calls.docs.filter((url) => url.includes(part)).length <= 4, part);
  }
  assert.ok(s.calls.docs.length <= 8);
});

// Ruling R-FR2: one host's result is its own; another host of the same
// family (or of one hosting platform) may have other documents.
test("the result, a miss included, is remembered for 30 minutes per page host", async () => {
  let at = 1_000;
  const s = stubs({ documents: { "https://studio.tripo3d.ai/privacy": { ok: true, kind: "privacy" } } });
  const discovery = createDocumentDiscovery({ ...s, now: () => at });
  const first = await discovery.discover(PAGE, ["privacy", "terms"], {});
  assert.equal(first.complete, true);
  const calls = s.calls.html.length + s.calls.docs.length;
  assert.ok(calls > 0);
  at += 29 * 60 * 1000;
  assert.deepEqual(await discovery.discover("https://studio.tripo3d.ai/en/app", ["privacy", "terms"], {}), first);
  assert.equal(s.calls.html.length + s.calls.docs.length, calls);
  // Another host of the family searches for itself.
  await discovery.discover("https://www.tripo3d.ai/app", ["privacy", "terms"], {});
  const afterOtherHost = s.calls.html.length + s.calls.docs.length;
  assert.ok(afterOtherHost > calls);
  at += 2 * 60 * 1000;
  await discovery.discover(PAGE, ["privacy", "terms"], {});
  assert.ok(s.calls.html.length + s.calls.docs.length > afterOtherHost);
});

test("a document of the other kind is not accepted", async () => {
  const s = stubs({
    documents: Object.fromEntries(
      ["/terms", "/terms-of-service", "/terms-of-use", "/policies/terms-of-service", "/legal/terms"].map((path) => [
        `https://studio.tripo3d.ai${path}`,
        { ok: true, kind: "privacy" }
      ])
    )
  });
  const { found } = await createDocumentDiscovery(s).discover(PAGE, ["terms"], { language: "en" });
  assert.deepEqual(found, {});
});

test("a changed page ends the search and is not remembered", async () => {
  const s = stubs();
  s.fetchDocument = async (url) => {
    s.calls.docs.push(url);
    return { ok: false, code: "STALE_PAGE" };
  };
  const discovery = createDocumentDiscovery(s);
  assert.deepEqual(await discovery.discover(PAGE, ["privacy"], {}), { found: {}, complete: false });
  assert.equal(s.calls.docs.length, 1);
  await discovery.discover(PAGE, ["privacy"], {});
  assert.equal(s.calls.docs.length, 2);
});

test("a kind-less probe is rejected, but a kind-less home link is accepted", async () => {
  const probe = stubs({ documents: { "https://studio.tripo3d.ai/privacy": { ok: true, kind: "" } } });
  assert.deepEqual((await createDocumentDiscovery(probe).discover(PAGE, ["privacy"], { language: "en" })).found, {});
  const link = stubs({
    pages: { "https://studio.tripo3d.ai/": '<a href="/p">Privacy Policy</a>' },
    documents: { "https://studio.tripo3d.ai/p": { ok: true, kind: "" } }
  });
  assert.deepEqual((await createDocumentDiscovery(link).discover(PAGE, ["privacy"], {})).found, {
    privacy: { url: "https://studio.tripo3d.ai/p", via: "home" }
  });
});

test("failed home-page links do not use up the address probes", async () => {
  const links = [1, 2, 3, 4, 5].map((n) => `<a href="/privacy-${n}">Privacy Policy ${n}</a>`).join("");
  const s = stubs({
    pages: { "https://studio.tripo3d.ai/": links, "https://tripo3d.ai/": links, "https://www.tripo3d.ai/": links },
    documents: { "https://studio.tripo3d.ai/legal/privacy": { ok: true, kind: "privacy" } }
  });
  const { found } = await createDocumentDiscovery(s).discover(PAGE, ["privacy"], { language: "en" });
  assert.deepEqual(found, { privacy: { url: "https://studio.tripo3d.ai/legal/privacy", via: "known_address" } });
  const confirmations = s.calls.docs.filter((url) => /privacy-\d$/.test(url));
  assert.ok(confirmations.length <= 2, String(confirmations.length));
  assert.ok(s.calls.docs.length - confirmations.length <= 4);
});

// Ruling R-FR2: a shop or blog on a hosting platform the public suffix list
// does not split is its own site; the platform's home page is not its main site.
test("on a shared hosting platform the platform's own home page is never the main site", () => {
  assert.deepEqual([...SHARED_HOSTING_DOMAINS], ["cafe24.com", "imweb.me", "tistory.com", "modoo.at"]);
  for (const page of ["https://myshop.cafe24.com/product/1", "https://shop.imweb.me/goods", "https://someone.tistory.com/12", "https://store.modoo.at/menu"]) {
    const { homes } = discoveryCandidates(page, {});
    assert.deepEqual(homes, [`${new URL(page).origin}/`], page);
  }
  // wixsite.com and blogspot.com are suffixes already: their sites' own
  // address is the registrable domain.
  assert.deepEqual(discoveryCandidates("https://someone.blogspot.com/post", {}).homes, ["https://someone.blogspot.com/", "https://www.someone.blogspot.com/"]);
});

test("a search past its deadline stops asking, answers what it found, and is not remembered", async () => {
  // The clock passes the deadline during the third request.
  let at = 0;
  const s = stubs({
    pages: { "https://studio.tripo3d.ai/": '<a href="/terms">Terms of Service</a>' },
    documents: { "https://studio.tripo3d.ai/terms": { ok: true, kind: "terms" } }
  });
  const fetchDocument = s.fetchDocument;
  s.fetchDocument = async (url) => {
    at += DISCOVERY_DEADLINE_MS / 2;
    return fetchDocument(url);
  };
  const discovery = createDocumentDiscovery({ ...s, now: () => at });
  const first = await discovery.discover(PAGE, ["privacy", "terms"], { language: "en" });
  assert.deepEqual(first, { found: { terms: { url: "https://studio.tripo3d.ai/terms", via: "home" } }, complete: false });
  assert.equal(s.calls.docs.length, 2, "no request after the deadline");
  // Nothing was remembered: the next search asks again.
  await discovery.discover(PAGE, ["privacy", "terms"], { language: "en" });
  assert.ok(s.calls.docs.length > 2);
});

test("a request that never answers cannot hold the search past its deadline", async () => {
  const timers = [];
  const s = stubs({ pages: { "https://studio.tripo3d.ai/": "<main>app</main>" } });
  s.fetchDocument = () => new Promise(() => {});
  const discovery = createDocumentDiscovery({
    ...s,
    setTimer: (callback, delay) => timers.push({ callback, delay }),
    clearTimer: () => {}
  });
  const pending = discovery.discover(PAGE, ["privacy"], {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(timers.map((timer) => timer.delay), [DISCOVERY_DEADLINE_MS]);
  timers[0].callback();
  assert.deepEqual(await pending, { found: {}, complete: false });
});
