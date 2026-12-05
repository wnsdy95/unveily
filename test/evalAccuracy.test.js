import assert from "node:assert/strict";
import test from "node:test";
import { scoreAgreement } from "../scripts/eval-accuracy.mjs";

test("scoreAgreement counts exact, too-high and too-low", () => {
  const out = scoreAgreement(
    { a: { level: "low" }, b: { level: "high" } },
    { a: { level: "low" }, b: { level: "medium" } }
  );
  assert.equal(out.total, 2);
  assert.equal(out.exact, 1);
  assert.equal(out.tooHigh, 1);
  assert.equal(out.tooLow, 0);
  assert.equal(out.matrix.medium.high, 1);
});

test("scoreAgreement skips ids missing from results and counts unknown separately", () => {
  const out = scoreAgreement(
    { a: { level: "unknown" } },
    { a: { level: "low" }, b: { level: "high" }, _rubric: "x" }
  );
  assert.equal(out.total, 1);
  assert.equal(out.exact, 0);
  assert.equal(out.unknown, 1);
  assert.equal(out.tooHigh, 0);
  assert.equal(out.tooLow, 0);
});

test("evaluateCookieCorpus runs the behavior judgment over recorded homepages", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { evaluateCookieCorpus } = await import("../scripts/eval-accuracy.mjs");
  const dir = await mkdtemp(path.join(tmpdir(), "unveily-cookies-"));
  const record = (id, url, lang, hosts) => ({
    id,
    lang,
    url,
    finalUrl: url,
    pageData: { consent: { detected: false, containers: [] } },
    network: {
      requests: hosts.map((host, index) => ({ url: `https://${host}/`, host, method: "GET", type: "script", timeStamp: 1000 + index })),
      cookies: []
    }
  });
  try {
    await writeFile(path.join(dir, "a.json"), JSON.stringify(record("a", "https://www.naver.com/", "ko", ["ssl.pstatic.net"])));
    await writeFile(path.join(dir, "b.json"), JSON.stringify(record("b", "https://shop.example.co.kr/", "ko", ["connect.facebook.net"])));
    await writeFile(path.join(dir, "c.json"), JSON.stringify({ id: "c", status: 403 }));
    const out = await evaluateCookieCorpus(dir, { a: { level: "low" }, b: { level: "high" }, c: { level: "n/a" } });
    assert.equal(out.results.a.level, "low");
    assert.equal(out.results.b.level, "medium");
    assert.deepEqual(out.results.b.findings, ["ad_vendors"]);
    assert.equal(out.agreement.total, 2);
    assert.equal(out.agreement.exact, 1);
    assert.equal(out.agreement.tooLow, 1);
    assert.equal(out.findingHits.ad_vendors, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
