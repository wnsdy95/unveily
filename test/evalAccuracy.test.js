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

// Merge bar (design §8): ≥ 75% exact on the rated policy/terms set, ≥ 10 of 13
// on the rated cookie set, never too low on the probes.
test("the policy bar holds at 75% exact and fails below it or on a missing rated document", async () => {
  const { policyBarFailures } = await import("../scripts/eval-accuracy.mjs");
  const agreement = (exact, total) => ({ total, exact, tooHigh: total - exact, tooLow: 0, unknown: 0 });
  assert.deepEqual(policyBarFailures({ agreement: agreement(3, 4), missing: [] }), []);
  assert.deepEqual(policyBarFailures({ agreement: agreement(38, 50), missing: [] }), []);
  assert.equal(policyBarFailures({ agreement: agreement(37, 50), missing: [] }).length, 1);
  assert.match(policyBarFailures({ agreement: agreement(37, 50), missing: [] })[0], /37\/50/);
  assert.equal(policyBarFailures({ agreement: agreement(0, 0), missing: [] }).length, 1);
  assert.match(policyBarFailures({ agreement: agreement(4, 4), missing: ["x-terms"] }).join(" "), /x-terms/);
});

test("the cookie bar holds at 10 of 13 and fails below it or on a missing rated site", async () => {
  const { cookieBarFailures } = await import("../scripts/eval-accuracy.mjs");
  const agreement = (exact, total) => ({ total, exact, tooHigh: 0, tooLow: total - exact, unknown: 0 });
  assert.deepEqual(cookieBarFailures({ agreement: agreement(10, 13), missing: [] }), []);
  assert.deepEqual(cookieBarFailures({ agreement: agreement(13, 13), missing: [] }), []);
  assert.match(cookieBarFailures({ agreement: agreement(9, 13), missing: [] }).join(" "), /9\/13/);
  assert.equal(cookieBarFailures({ agreement: agreement(0, 0), missing: [] }).length, 1);
  assert.match(cookieBarFailures({ agreement: agreement(12, 12), missing: ["bbc"] }).join(" "), /bbc/);
});

test("the probe bar fails when a hostile probe reads lower than its expected level", async () => {
  const { probeBarFailures } = await import("../scripts/eval-accuracy.mjs");
  assert.deepEqual(probeBarFailures({ "hostile-policy-en.txt": { want: "high", got: "high" }, "model-policy-ko.txt": { want: "low", got: "low" } }), []);
  assert.match(probeBarFailures({ "hostile-terms-en.txt": { want: "high", got: "medium" } }).join(" "), /hostile-terms-en\.txt/);
  assert.match(probeBarFailures({ "hostile-terms-en.txt": { want: "high", got: "unknown" } }).join(" "), /hostile-terms-en\.txt/);
});

test("the committed probes are never too low", async () => {
  const { evaluateProbes, probeBarFailures } = await import("../scripts/eval-accuracy.mjs");
  const probes = await evaluateProbes();
  assert.deepEqual(Object.keys(probes).sort(), ["hostile-policy-en.txt", "hostile-terms-en.txt", "model-policy-ko.txt", "model-terms-ko.txt"]);
  assert.deepEqual(probeBarFailures(probes), []);
});

// The corpus is third-party text and stays local (eval-data/ is gitignored),
// so CI skips these; locally `npm test` enforces the bar whenever it exists.
const evalDir = new URL("../eval-data/", import.meta.url);
const hasDir = async (name) => {
  const { stat } = await import("node:fs/promises");
  return stat(new URL(name, evalDir)).then((info) => info.isDirectory(), () => false);
};

test("the local policy corpus meets the accuracy bar", async (t) => {
  if (!(await hasDir("corpus/"))) {
    t.skip("eval-data/corpus is absent (local only): accuracy bar not checked");
    return;
  }
  const { runPolicyBar } = await import("../scripts/eval-accuracy.mjs");
  const { failures } = await runPolicyBar();
  assert.deepEqual(failures, []);
});

test("the local cookie corpus meets the accuracy bar", async (t) => {
  if (!(await hasDir("cookies/"))) {
    t.skip("eval-data/cookies is absent (local only): accuracy bar not checked");
    return;
  }
  const { runCookieBar } = await import("../scripts/eval-accuracy.mjs");
  const { failures } = await runCookieBar();
  assert.deepEqual(failures, []);
});
