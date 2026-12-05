#!/usr/bin/env node
// Accuracy evaluation harness: runs the analyzer over a local corpus of policy
// texts (or, with --cookies, the behavior judgment over recorded homepages) and
// compares its levels with a reviewer's ratings. With --assert it exits 1 when
// the merge bar (design §8) is not met or a group falls below the committed
// baseline (test/fixtures/accuracy-baseline.json, ruling R34).
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePolicy } from "../src/analyzer.js";
import { analyzeBehavior } from "../src/behavior.js";

const LEVELS = ["low", "medium", "high"];
const RANK = { low: 0, medium: 1, high: 2 };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Merge bar (design §8): at least 75% exact on the rated policy/terms
// documents, at least 10 of 13 rated cookie sites (the same share if the set
// grows), and no probe below its expected level.
const POLICY_BAR = { exact: 3, of: 4 };
const COOKIE_BAR = { exact: 10, of: 13 };
// Hand-written probes committed in test/fixtures/probes: a model policy and
// terms (low) and hostile ones (high).
const PROBES = [
  { file: "model-policy-ko.txt", title: "개인정보 처리방침", level: "low" },
  { file: "hostile-policy-en.txt", title: "Privacy Policy", level: "high" },
  { file: "model-terms-ko.txt", title: "서비스 이용약관", level: "low" },
  { file: "hostile-terms-en.txt", title: "Terms of Service", level: "high" }
];

export function scoreAgreement(results = {}, judgments = {}) {
  const matrix = {};
  for (const j of LEVELS) {
    matrix[j] = { low: 0, medium: 0, high: 0, unknown: 0 };
  }
  let total = 0;
  let exact = 0;
  let tooHigh = 0;
  let tooLow = 0;
  let unknown = 0;
  for (const [id, judged] of Object.entries(judgments)) {
    if (id.startsWith("_")) continue;
    const got = results[id]?.level;
    if (!got || !judged || !(judged.level in RANK)) continue;
    total += 1;
    const want = judged.level;
    if (matrix[want][got] !== undefined) matrix[want][got] += 1;
    if (got === "unknown") {
      unknown += 1;
    } else if (got === want) {
      exact += 1;
    } else if (RANK[got] > RANK[want]) {
      tooHigh += 1;
    } else if (RANK[got] < RANK[want]) {
      tooLow += 1;
    }
  }
  return { total, exact, tooHigh, tooLow, unknown, matrix };
}

export async function evaluatePolicyCorpus(corpusDir, judgments = {}) {
  const files = (await readdir(corpusDir)).filter((f) => f.endsWith(".json")).sort();
  const results = {};
  const ruleHits = {};
  const skipped = [];
  for (const file of files) {
    const doc = JSON.parse(await readFile(path.join(corpusDir, file), "utf8"));
    const id = doc.id || file.replace(/\.json$/, "");
    const text = typeof doc.extText === "string" ? doc.extText : "";
    if (!text.trim()) {
      skipped.push(id);
      continue;
    }
    const analysis = analyzePolicy(text, { title: doc.extTitle });
    results[id] = { level: analysis.level, kind: doc.kind };
    for (const risk of analysis.risks || []) {
      ruleHits[risk.id] = (ruleHits[risk.id] || 0) + 1;
    }
  }
  const agreement = scoreAgreement(results, judgments);
  return { results, agreement, ruleHits, skipped };
}

// Each record is one homepage visit as eval-data/cookies/*.json stores it:
// url/finalUrl, lang, pageData.consent (GET_PAGE_TEXT) and network
// (GET_NETWORK_ACTIVITY). Records without network data are skipped.
export async function evaluateCookieCorpus(cookieDir, judgments = {}) {
  const files = (await readdir(cookieDir)).filter((f) => f.endsWith(".json")).sort();
  const results = {};
  const findingHits = {};
  const skipped = [];
  for (const file of files) {
    const record = JSON.parse(await readFile(path.join(cookieDir, file), "utf8"));
    const id = record.id || file.replace(/\.json$/, "");
    if (!record.network || !Array.isArray(record.network.requests)) {
      skipped.push(id);
      continue;
    }
    const behavior = analyzeBehavior({
      pageUrl: record.finalUrl || record.url,
      pageLanguage: record.lang || "",
      requests: record.network.requests,
      cookies: record.network.cookies || [],
      consent: record.pageData?.consent || {}
    });
    const findings = behavior.findings.map((finding) => finding.id);
    results[id] = {
      level: behavior.level,
      jurisdiction: behavior.jurisdiction,
      findings,
      adVendors: behavior.facts.adVendors,
      replayVendors: behavior.facts.replayVendors
    };
    for (const findingId of findings) findingHits[findingId] = (findingHits[findingId] || 0) + 1;
  }
  const agreement = scoreAgreement(results, judgments);
  return { results, agreement, findingHits, skipped };
}

// Rated ids (reviewer level low/medium/high) that the run did not analyse.
function missingRated(results, judgments) {
  return Object.entries(judgments)
    .filter(([id, judged]) => !id.startsWith("_") && judged?.level in RANK && !results[id])
    .map(([id]) => id);
}

function shareFailures(label, { agreement, missing }, bar) {
  const failures = [];
  if (agreement.total === 0) {
    failures.push(`${label}: no rated item was analysed`);
  } else if (agreement.exact * bar.of < agreement.total * bar.exact) {
    failures.push(`${label}: ${agreement.exact}/${agreement.total} exact is below the bar of ${bar.exact}/${bar.of}`);
  }
  if (missing.length) failures.push(`${label}: rated but not analysed: ${missing.join(", ")}`);
  return failures;
}

export function policyBarFailures(run) {
  return shareFailures("policy/terms", run, POLICY_BAR);
}

export function cookieBarFailures(run) {
  return shareFailures("cookies", run, COOKIE_BAR);
}

// { [file]: { want, got } } → one failure per probe that reads lower than
// expected or cannot be judged.
export function probeBarFailures(probes) {
  return Object.entries(probes)
    .filter(([, { want, got }]) => !(got in RANK) || RANK[got] < RANK[want])
    .map(([file, { want, got }]) => `probe ${file}: ${got}, expected ${want}`);
}

export async function evaluateProbes(probeDir = path.join(ROOT, "test", "fixtures", "probes")) {
  const probes = {};
  for (const { file, title, level } of PROBES) {
    const text = await readFile(path.join(probeDir, file), "utf8");
    probes[file] = { want: level, got: analyzePolicy(text, { title }).level };
  }
  return probes;
}

async function readJudgments(name) {
  return JSON.parse(await readFile(path.join(ROOT, "test", "fixtures", name), "utf8"));
}

// Ratchet (ruling R34): { group: { exact, total } } against the baseline's
// groups. A group may not have fewer exact answers than the baseline, and every
// baseline group must be measured.
export function ratchetFailures(label, groups, baseline = {}) {
  return Object.entries(baseline).flatMap(([group, base]) => {
    const got = groups[group];
    if (!got) return [`${label} ${group}: not measured (baseline ${base.exact}/${base.total})`];
    return got.exact < base.exact ? [`${label} ${group} ${got.exact}/${got.total} exact is below the baseline of ${base.exact}/${base.total}`] : [];
  });
}

// Each probe keeps its baseline level, in either direction.
export function probeRatchetFailures(probes, baseline = {}) {
  return Object.entries(baseline)
    .filter(([file, level]) => probes[file]?.got !== level)
    .map(([file, level]) => `probe ${file}: ${probes[file]?.got ?? "not measured"}, baseline ${level}`);
}

// Overall agreement plus one group per document kind.
function policyGroups(results, judgments) {
  const groups = { overall: scoreAgreement(results, judgments) };
  const kinds = new Set(Object.values(results).map((result) => result.kind).filter(Boolean));
  for (const kind of kinds) {
    groups[kind] = scoreAgreement(Object.fromEntries(Object.entries(results).filter(([, result]) => result.kind === kind)), judgments);
  }
  return groups;
}

async function readBaseline() {
  return readJudgments("accuracy-baseline.json");
}

export async function runPolicyBar(corpusDir = path.join(ROOT, "eval-data", "corpus")) {
  const judgments = await readJudgments("judgments.json");
  const baseline = await readBaseline();
  const evaluation = await evaluatePolicyCorpus(corpusDir, judgments);
  const probes = await evaluateProbes();
  const groups = policyGroups(evaluation.results, judgments);
  const failures = [
    ...policyBarFailures({ agreement: evaluation.agreement, missing: missingRated(evaluation.results, judgments) }),
    ...probeBarFailures(probes),
    ...ratchetFailures("policy", groups, baseline.policy),
    ...probeRatchetFailures(probes, baseline.probes)
  ];
  return { evaluation, judgments, probes, groups, failures };
}

export async function runCookieBar(cookieDir = path.join(ROOT, "eval-data", "cookies")) {
  const judgments = await readJudgments("cookie-judgments.json");
  const baseline = await readBaseline();
  const evaluation = await evaluateCookieCorpus(cookieDir, judgments);
  const failures = [
    ...cookieBarFailures({ agreement: evaluation.agreement, missing: missingRated(evaluation.results, judgments) }),
    ...ratchetFailures("cookies", { overall: evaluation.agreement }, baseline.cookies)
  ];
  return { evaluation, judgments, failures };
}

function printMatrix(agreement) {
  console.log("Matrix (rows = reviewer, columns = analyzer):");
  const cols = [...LEVELS, "unknown"];
  console.log(`          ${cols.map((c) => c.padStart(8)).join("")}`);
  for (const row of LEVELS) {
    console.log(`${row.padEnd(10)}${cols.map((c) => String(agreement.matrix[row][c]).padStart(8)).join("")}`);
  }
}

function printCookieReport({ results, agreement, findingHits, skipped }, judgments) {
  const analysed = Object.keys(results).length;
  console.log(`Analysed ${analysed} homepages; skipped ${skipped.length} without network data${skipped.length ? ` (${skipped.join(", ")})` : ""}.`);
  console.log(`${"  site".padEnd(14)}${"reviewer".padEnd(10)}${"behavior".padEnd(10)}${"regime".padEnd(8)}findings / ad and replay vendors`);
  for (const [id, result] of Object.entries(results)) {
    const want = judgments[id]?.level || "-";
    const mark = want in RANK ? (want === result.level ? "  " : "x ") : "  ";
    const vendors = [...result.adVendors, ...result.replayVendors.map((name) => `${name} (replay)`)];
    console.log(
      `${mark}${id.padEnd(12)}${want.padEnd(10)}${result.level.padEnd(10)}${result.jurisdiction.padEnd(8)}${result.findings.join(", ") || "-"} / ${vendors.join(", ") || "-"}`
    );
  }
  console.log(`Agreement: ${agreement.exact}/${agreement.total} exact, ${agreement.tooHigh} too high, ${agreement.tooLow} too low, ${agreement.unknown} unknown.`);
  printMatrix(agreement);
  console.log("Finding hit rates (homepages with the finding / analysed):");
  const entries = Object.entries(findingHits).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [id, n] of entries) {
    console.log(`  ${id.padEnd(40)} ${n}/${analysed}`);
  }
}

function printReport({ results, agreement, ruleHits, skipped }) {
  const analysed = Object.keys(results).length;
  console.log(`Analysed ${analysed} documents; skipped ${skipped.length} with no text${skipped.length ? ` (${skipped.join(", ")})` : ""}.`);
  console.log(`Agreement: ${agreement.exact}/${agreement.total} exact, ${agreement.tooHigh} too high, ${agreement.tooLow} too low, ${agreement.unknown} unknown.`);
  printMatrix(agreement);
  console.log("Rule hit rates (documents with at least one hit / analysed):");
  const entries = Object.entries(ruleHits).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [id, n] of entries) {
    console.log(`  ${id.padEnd(40)} ${n}/${analysed}`);
  }
}

function printProbes(probes) {
  console.log("Probes (expected / analyzer):");
  for (const [file, { want, got }] of Object.entries(probes)) {
    console.log(`  ${file.padEnd(24)} ${want.padEnd(8)}${got}`);
  }
}

function printBar(failures) {
  if (failures.length === 0) {
    console.log("Bar: met.");
    return;
  }
  console.log("Bar: NOT met.");
  for (const failure of failures) console.log(`  ${failure}`);
  process.exitCode = 1;
}

async function isDirectory(dir) {
  return stat(dir).then((info) => info.isDirectory(), () => false);
}

async function main() {
  const args = process.argv.slice(2);
  const cookies = args.includes("--cookies");
  const assertBar = args.includes("--assert");
  const [dirArg] = args.filter((arg) => !arg.startsWith("--"));
  const dir = path.resolve(dirArg || path.join(ROOT, "eval-data", cookies ? "cookies" : "corpus"));
  if (!(await isDirectory(dir))) {
    // The corpus is third-party text kept only on the maintainer's machine, so
    // only the default location may be absent (CI); a directory named on the
    // command line must exist.
    if (!assertBar || dirArg) throw new Error(`No corpus at ${dir} (eval-data/ is local only).`);
    console.log(`Skipped: no corpus at ${dir} (eval-data/ is local only, so the accuracy bar is not checked here).`);
    if (!cookies) {
      const probes = await evaluateProbes();
      printProbes(probes);
      printBar([...probeBarFailures(probes), ...probeRatchetFailures(probes, (await readBaseline()).probes)]);
    }
    return;
  }
  if (cookies) {
    const { evaluation, judgments, failures } = await runCookieBar(dir);
    printCookieReport(evaluation, judgments);
    if (assertBar) printBar(failures);
    return;
  }
  const { evaluation, probes, groups, failures } = await runPolicyBar(dir);
  printReport(evaluation);
  console.log(`By kind: ${Object.entries(groups).map(([group, agreement]) => `${group} ${agreement.exact}/${agreement.total}`).join(", ")}.`);
  printProbes(probes);
  if (assertBar) printBar(failures);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
