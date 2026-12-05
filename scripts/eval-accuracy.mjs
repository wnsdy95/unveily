#!/usr/bin/env node
// Accuracy evaluation harness: runs the analyzer over a local corpus of policy
// texts and compares its levels with a reviewer's ratings. Reports only.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePolicy } from "../src/analyzer.js";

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

function printReport({ results, agreement, ruleHits, skipped }) {
  const analysed = Object.keys(results).length;
  console.log(`Analysed ${analysed} documents; skipped ${skipped.length} with no text${skipped.length ? ` (${skipped.join(", ")})` : ""}.`);
  console.log(`Agreement: ${agreement.exact}/${agreement.total} exact, ${agreement.tooHigh} too high, ${agreement.tooLow} too low, ${agreement.unknown} unknown.`);
  console.log("Matrix (rows = reviewer, columns = analyzer):");
  const cols = [...LEVELS, "unknown"];
  console.log(`          ${cols.map((c) => c.padStart(8)).join("")}`);
  for (const row of LEVELS) {
    console.log(`${row.padEnd(10)}${cols.map((c) => String(agreement.matrix[row][c]).padStart(8)).join("")}`);
  }
  console.log("Rule hit rates (documents with at least one hit / analysed):");
  const entries = Object.entries(ruleHits).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [id, n] of entries) {
    console.log(`  ${id.padEnd(40)} ${n}/${analysed}`);
  }
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const corpusDir = path.resolve(process.argv[2] || path.join(root, "eval-data", "corpus"));
  const judgments = JSON.parse(await readFile(path.join(root, "test", "fixtures", "judgments.json"), "utf8"));
  printReport(await evaluatePolicyCorpus(corpusDir, judgments));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
