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

// Ruling R34: --assert is also a ratchet against a committed baseline.
test("the ratchet fails when any group falls below its committed baseline", async () => {
  const { ratchetFailures } = await import("../scripts/eval-accuracy.mjs");
  const baseline = { overall: { exact: 48, total: 50 }, privacy: { exact: 25, total: 27 }, terms: { exact: 22, total: 22 } };
  const group = (exact, total) => ({ exact, total });
  assert.deepEqual(ratchetFailures("policy", { overall: group(48, 50), privacy: group(25, 27), terms: group(22, 22) }, baseline), []);
  assert.deepEqual(ratchetFailures("policy", { overall: group(49, 50), privacy: group(26, 27), terms: group(22, 22) }, baseline), []);
  const dropped = ratchetFailures("policy", { overall: group(47, 50), privacy: group(25, 27), terms: group(21, 22) }, baseline);
  assert.equal(dropped.length, 2);
  assert.match(dropped.join(" "), /overall 47\/50.*48/u);
  assert.match(dropped.join(" "), /terms 21\/22.*22/u);
  assert.match(ratchetFailures("policy", { overall: group(48, 50), privacy: group(25, 27) }, baseline).join(" "), /terms/u);
});

test("the probe ratchet fails when a probe leaves its baseline level in either direction", async () => {
  const { probeRatchetFailures } = await import("../scripts/eval-accuracy.mjs");
  const baseline = { "model-policy-ko.txt": "low", "hostile-policy-en.txt": "high" };
  assert.deepEqual(probeRatchetFailures({ "model-policy-ko.txt": { got: "low" }, "hostile-policy-en.txt": { got: "high" } }, baseline), []);
  assert.match(probeRatchetFailures({ "model-policy-ko.txt": { got: "medium" }, "hostile-policy-en.txt": { got: "high" } }, baseline).join(" "), /model-policy-ko/u);
  assert.match(probeRatchetFailures({ "model-policy-ko.txt": { got: "low" } }, baseline).join(" "), /hostile-policy-en/u);
});

test("the committed baseline covers every group and probe", async () => {
  const baseline = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("./fixtures/accuracy-baseline.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(baseline.policy).sort(), ["overall", "privacy", "terms"]);
  assert.deepEqual(Object.keys(baseline.cookies), ["overall"]);
  assert.deepEqual(Object.keys(baseline.probes).sort(), ["hostile-policy-en.txt", "hostile-terms-en.txt", "model-policy-ko.txt", "model-terms-ko.txt"]);
});

test("--assert with an explicit corpus directory that does not exist fails instead of skipping", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = new URL("../scripts/eval-accuracy.mjs", import.meta.url).pathname;
  for (const extra of [[], ["--cookies"]]) {
    const run = spawnSync(process.execPath, [script, "--assert", ...extra, "/nonexistent/unveily-corpus"], { encoding: "utf8" });
    assert.equal(run.status, 1, `${extra.join(" ")}: ${run.stdout}${run.stderr}`);
    assert.match(`${run.stdout}${run.stderr}`, /No corpus at/u);
  }
});
