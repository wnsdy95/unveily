#!/usr/bin/env node
// Accuracy evaluation harness: runs the analyzer over a local corpus of policy
// texts (or, with --cookies, the behavior judgment over recorded homepages) and
// compares its levels with a reviewer's ratings. Reports only.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePolicy } from "../src/analyzer.js";
import { analyzeBehavior } from "../src/behavior.js";

const LEVELS = ["low", "medium", "high"];
const RANK = { low: 0, medium: 1, high: 2 };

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

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const cookies = args.includes("--cookies");
  const [dirArg] = args.filter((arg) => !arg.startsWith("--"));
  if (cookies) {
    const cookieDir = path.resolve(dirArg || path.join(root, "eval-data", "cookies"));
    const judgments = JSON.parse(await readFile(path.join(root, "test", "fixtures", "cookie-judgments.json"), "utf8"));
    printCookieReport(await evaluateCookieCorpus(cookieDir, judgments), judgments);
    return;
  }
  const corpusDir = path.resolve(dirArg || path.join(root, "eval-data", "corpus"));
  const judgments = JSON.parse(await readFile(path.join(root, "test", "fixtures", "judgments.json"), "utf8"));
  printReport(await evaluatePolicyCorpus(corpusDir, judgments));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
