import { analyzerText } from "./analyzer.js";
import { sanitizeNetworkUrl } from "./backgroundSecurity.js";
import { formatDateTime, localeCode, t as translate } from "./i18n.js";
import { describeVerdict } from "./popupView.js";

// Saved results, in the language chosen when saving (design §6). The JSON
// keeps ids, levels and params for machines, with the shown words next to
// them; the Markdown is the same verdict for people.
export function buildReportPayload(input, { t = translate, tA = analyzerText, locale = localeCode() } = {}) {
  return {
    generatedAt: new Date().toISOString(),
    language: locale === "ko" ? "ko" : "en",
    source: normalizeReportSource(input.source),
    verdict: input.verdict ? sanitizeVerdictReport(describeVerdict(input.verdict, { t, tA })) : null,
    analysis: {
      policy: sanitizePolicyReport(input.policyAnalysis),
      network: sanitizeNetworkReport(input.networkAnalysis),
      form: sanitizeFormReport(input.formAnalysis),
      storage: sanitizeStorageReport(input.storageAnalysis),
      consent: sanitizeConsentReport(input.consentAnalysis),
      delta: input.deltaAnalysis || null,
      jurisdiction: input.jurisdictionAnalysis || null,
      alignment: input.alignmentAnalysis || null,
      policyChange: input.policyChangeAnalysis || null
    }
  };
}

export function buildJsonReport(payload) {
  return JSON.stringify(payload, null, 2);
}

// Headings and labels come from t(); everything taken from the page or the
// analysis goes through markdownInline.
export function buildMarkdownReport(payload, { t = translate, locale = payload?.language || localeCode() } = {}) {
  const source = payload.source || {};
  const lines = [
    `# ${t("reportTitle")}`,
    "",
    `- ${t("reportSavedAt")}: ${markdownInline(formatDateTime(payload.generatedAt, locale))}`,
    `- ${t("reportPage")}: ${markdownInline(source.title || t("notAvailable"))}`,
    ...(source.url ? [`- ${t("reportAddress")}: ${markdownInline(source.url)}`] : []),
    ""
  ];
  if (payload.verdict) lines.push(...markdownVerdict(payload.verdict, t));
  else if (payload.analysis?.policy) lines.push(...markdownPolicy(payload.analysis.policy, t));
  lines.push("---", "", markdownInline(t("reportNote")));
  return lines.join("\n");
}

export function buildReportFileName(source, extension, date = new Date()) {
  const host = safeFilePart(hostFromUrl(source?.url) || source?.title || "report");
  const datePart = date.toISOString().slice(0, 10);
  return `unveily-report-${host}-${datePart}.${extension}`;
}

export function downloadTextFile(content, fileName, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

const REPORT_LEVELS = new Set(["low", "medium", "high", "unknown"]);
const MAX_REPORT_TEXT = 2_000;

function levelLabel(level, t) {
  return t(`verdictLevel_${REPORT_LEVELS.has(level) ? level : "unknown"}`);
}

function markdownVerdict(verdict, t) {
  const overall = verdict.overall || {};
  const lines = [
    `## ${t("reportVerdictTitle")}`,
    "",
    `**${markdownInline(overall.levelLabel)}**${overall.headline ? ` · ${markdownInline(overall.headline)}` : ""}`,
    ""
  ];
  if (overall.note) lines.push(markdownInline(overall.note), "");
  for (const area of verdict.areas || []) {
    if (area.state === "ready") {
      lines.push(`## ${area.title} · ${area.levelLabel}`, "");
      if (area.summary) lines.push(markdownInline(area.summary), "");
      lines.push(...markdownFindings(area.findings, t));
      if (area.positives?.length) {
        lines.push(`**${t("positivesTitle")}**`, "", ...area.positives.map((item) => `- ${markdownInline(item.title)}`), "");
      }
      if (area.facts?.length) {
        lines.push(`**${t("factsTitle")}**`, "", ...area.facts.map((fact) => `- ${markdownInline(fact.text)}`), "");
      }
      lines.push(...markdownAddress(area.url, t));
    } else {
      lines.push(`## ${area.title}`, "", markdownInline(area.stateLabel), "");
      if (area.reason) lines.push(markdownInline(area.reason), "");
      lines.push(...markdownAddress(area.url, t));
    }
  }
  if (verdict.actions?.length) {
    lines.push(`## ${t("actionsTitle")}`, "", ...verdict.actions.map((action) => `- ${markdownInline(action.text)}`), "");
  }
  return lines;
}

// A document's address, reduced like the page address (no query, fragment
// or credentials) even when the payload was not built by buildReportPayload.
function markdownAddress(url, t) {
  const address = sanitizeReportUrl(url);
  return address ? [`${t("reportAddress")}: ${markdownInline(address)}`, ""] : [];
}

// A document analysed on its own (no verdict): its level, findings and good points.
function markdownPolicy(policy, t) {
  const area = t(policy.kind === "terms" ? "verdictArea_terms" : "verdictArea_policy");
  const findings = (Array.isArray(policy.risks) ? policy.risks : []).map((risk) => ({
    title: String(risk?.title || ""),
    severityLabel: levelLabel(risk?.severity, t),
    detail: String(risk?.detail || ""),
    advice: String(risk?.advice || ""),
    evidence: typeof risk?.evidence === "string" ? risk.evidence : "",
    hosts: []
  }));
  const positives = (Array.isArray(policy.positives) ? policy.positives : []).filter((item) => item?.title);
  return [
    `## ${area} · ${levelLabel(policy.level, t)}`,
    "",
    ...(policy.summary ? [markdownInline(policy.summary), ""] : []),
    ...markdownFindings(findings, t),
    ...(positives.length
      ? [`**${t("positivesTitle")}**`, "", ...positives.map((item) => `- ${markdownInline(item.title)}`), ""]
      : [])
  ];
}

function markdownFindings(findings, t) {
  if (!Array.isArray(findings) || findings.length === 0) return [];
  return [
    ...findings.map((finding) => {
      const lines = [`- **${markdownInline(finding.title)}** (${markdownInline(finding.severityLabel)})`];
      if (finding.evidence) lines.push(`  - ${t("evidenceLabel")}: ${markdownInline(finding.evidence)}`);
      else if (finding.hosts?.length) lines.push(`  - ${t("evidenceHostsLabel")}: ${markdownInline(finding.hosts.join(", "))}`);
      if (finding.detail) lines.push(`  - ${t("meaningLabel")}: ${markdownInline(finding.detail)}`);
      if (finding.advice) lines.push(`  - ${t("adviceLabel")}: ${markdownInline(finding.advice)}`);
      return lines.join("\n");
    }),
    ""
  ];
}

// Bounds what a saved verdict can carry; ids and levels stay machine-readable.
function sanitizeVerdictReport(described) {
  const text = (value, max = MAX_REPORT_TEXT) => String(value ?? "").slice(0, max);
  const overall = described.overall || {};
  return {
    overall: {
      level: text(overall.level, 40),
      levelLabel: text(overall.levelLabel, 120),
      headline: text(overall.headline),
      areaId: overall.areaId === null ? null : text(overall.areaId, 40),
      findingId: overall.findingId === null ? null : text(overall.findingId, 160),
      note: text(overall.note)
    },
    areas: (described.areas || []).slice(0, 3).map((area) => ({
      id: text(area.id, 40),
      title: text(area.title, 200),
      state: text(area.state, 40),
      stateLabel: text(area.stateLabel),
      reason: text(area.reason),
      level: text(area.level, 40),
      levelLabel: text(area.levelLabel, 120),
      summary: text(area.summary),
      ...withReportUrl(area),
      ...(area.code ? { code: text(area.code, 40) } : {}),
      findings: (area.findings || []).slice(0, 50).map((finding) => ({
        id: text(finding.id, 160),
        severity: text(finding.severity, 40),
        severityLabel: text(finding.severityLabel, 120),
        params: boundedParams(finding.params),
        title: text(finding.title),
        detail: text(finding.detail),
        advice: text(finding.advice),
        evidence: text(finding.evidence),
        hosts: boundedStrings(finding.hosts, 20, 255)
      })),
      positives: (area.positives || []).slice(0, 20).map((item) => ({ id: text(item.id, 160), title: text(item.title) })),
      facts: (area.facts || []).slice(0, 20).map((fact) => ({
        key: text(fact.key, 160),
        params: boundedParams(fact.params),
        text: text(fact.text)
      }))
    })),
    actions: (described.actions || []).slice(0, 20).map((action) => ({
      id: text(action.id, 160),
      params: boundedParams(action.params),
      text: text(action.text)
    }))
  };
}

// Params are ids, counts and short name lists; anything else is dropped.
function boundedParams(value, depth = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean" || value === null) return value;
  if (typeof value === "string") return value.slice(0, 300);
  if (depth >= 3) return null;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => boundedParams(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 20)
        .map(([key, item]) => [String(key).slice(0, 80), boundedParams(item, depth + 1)])
    );
  }
  return null;
}

function hostFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function safeFilePart(value) {
  const safeValue = String(value || "report")
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return safeValue || "report";
}

function normalizeReportSource(source = {}) {
  const url = sanitizeReportUrl(source?.url);
  return {
    title: url ? hostFromUrl(url) : String(source?.title || "").slice(0, 300),
    url
  };
}

// The analysed document as the analyzer returned it, with its address
// reduced the same way as the page address.
function sanitizePolicyReport(policy) {
  if (!policy || typeof policy !== "object") return null;
  const { url, ...rest } = policy;
  const address = sanitizeReportUrl(url);
  return address ? { ...rest, url: address } : rest;
}

function withReportUrl(area) {
  const url = sanitizeReportUrl(area.url);
  return url ? { url } : {};
}

function sanitizeReportUrl(url) {
  return sanitizeNetworkUrl(url, { maxSegments: 6, maxLength: 240 })?.url || "";
}

function sanitizeNetworkReport(analysis) {
  if (!analysis || typeof analysis !== "object") return null;
  return {
    requestCount: boundedCount(analysis.requestCount),
    thirdPartyHosts: boundedStrings(analysis.thirdPartyHosts, 100, 255),
    trackerHosts: boundedStrings(analysis.trackerHosts, 100, 255),
    vendorSummary: Array.isArray(analysis.vendorSummary)
      ? analysis.vendorSummary.slice(0, 100).map((vendor) => ({
          vendor: String(vendor?.vendor || "").slice(0, 160),
          host: String(vendor?.host || "").slice(0, 255),
          category: String(vendor?.category || "").slice(0, 80),
          risk: String(vendor?.risk || "").slice(0, 40),
          missingPolicySections: boundedStrings(vendor?.missingPolicySections, 40, 120)
        }))
      : [],
    sensitiveFieldCount: Array.isArray(analysis.sensitiveFields)
      ? Math.min(1_000, analysis.sensitiveFields.length)
      : boundedCount(analysis.sensitiveFieldCount),
    findings: sanitizeMetadataFindings(analysis.findings)
  };
}

function sanitizeFormReport(analysis) {
  if (!analysis || typeof analysis !== "object") return null;
  return {
    fieldCount: boundedCount(analysis.fieldCount),
    sensitiveFieldCount: boundedCount(analysis.sensitiveFieldCount),
    categories: Array.isArray(analysis.categories)
      ? analysis.categories.slice(0, 40).map((category) => {
          const fields = Array.isArray(category?.fields) ? category.fields.slice(0, 1_000) : [];
          return {
            id: String(category?.id || "").slice(0, 120),
            label: String(category?.label || "").slice(0, 160),
            fieldCount: fields.length,
            requiredCount: fields.filter((field) => field?.required).length
          };
        })
      : [],
    findings: sanitizeMetadataFindings(analysis.findings)
  };
}

function sanitizeStorageReport(analysis) {
  if (!analysis || typeof analysis !== "object") return null;
  return {
    localStorageKeyCount: boundedCount(analysis.localStorageKeyCount),
    sessionStorageKeyCount: boundedCount(analysis.sessionStorageKeyCount),
    cookieCount: boundedCount(analysis.cookieCount),
    thirdPartyCookieCount: boundedCount(analysis.thirdPartyCookieCount),
    classifiedStorage: Array.isArray(analysis.classifiedStorage)
      ? analysis.classifiedStorage.slice(0, 40).map((item) => ({
          category: String(item?.category || "").slice(0, 120),
          label: String(item?.label || "").slice(0, 160),
          keyCount: Array.isArray(item?.keys) ? Math.min(1_000, item.keys.length) : 0
        }))
      : [],
    findings: sanitizeMetadataFindings(analysis.findings)
  };
}

function sanitizeConsentReport(analysis) {
  if (!analysis || typeof analysis !== "object") return null;
  const scalarKeys = [
    "detected",
    "bannerCount",
    "rejectAvailable",
    "acceptAvailable",
    "preferenceAvailable",
    "trackingRequestCount",
    "trackingCookieCount",
    "preChoiceTrackingRequestCount",
    "preChoiceTrackingCookieCount",
    "postChoiceTrackingRequestCount",
    "postChoiceTrackingCookieCount",
    "unclassifiedTrackingRequestCount",
    "unclassifiedTrackingCookieCount",
    "ignoredPreObservationTrackingRequestCount",
    "ignoredPreObservationTrackingCookieCount",
    "choiceKind",
    "disabledTrackingToggleCount"
  ];
  const result = Object.fromEntries(
    scalarKeys
      .filter((key) => ["boolean", "number", "string"].includes(typeof analysis[key]))
      .map((key) => [key, typeof analysis[key] === "number" ? boundedCount(analysis[key]) : analysis[key]])
  );
  result.consentCategories = Array.isArray(analysis.consentCategories)
    ? analysis.consentCategories.slice(0, 20).map(sanitizeConsentCategory)
    : [];
  result.choiceAnalyses = Array.isArray(analysis.choiceAnalyses)
    ? analysis.choiceAnalyses.slice(0, 20).map((choice) => ({
        type: String(choice?.type || "").slice(0, 80),
        riskLevel: String(choice?.riskLevel || "").slice(0, 40),
        safetyLabel: String(choice?.safetyLabel || "").slice(0, 160),
        allowedCategories: Array.isArray(choice?.allowedCategories)
          ? choice.allowedCategories.slice(0, 20).map(sanitizeConsentCategory)
          : [],
        concerns: boundedStrings(choice?.concerns, 20, 500),
        summary: String(choice?.summary || "").slice(0, 1_000)
      }))
    : [];
  result.timing = sanitizeConsentTiming(analysis.timing);
  result.findings = sanitizeMetadataFindings(analysis.findings);
  return result;
}

function sanitizeConsentCategory(category) {
  return {
    id: String(category?.id || "").slice(0, 120),
    label: String(category?.label || "").slice(0, 160),
    risk: String(category?.risk || "").slice(0, 40),
    reason: String(category?.reason || "").slice(0, 500),
    defaultEnabled: Boolean(category?.defaultEnabled)
  };
}

function sanitizeConsentTiming(timing) {
  if (!timing || typeof timing !== "object") return null;
  return Object.fromEntries(
    ["observationStartedAt", "snapshotAt", "choiceAt", "boundaryAt", "choiceKind", "boundarySource"]
      .filter((key) => ["number", "string"].includes(typeof timing[key]))
      .map((key) => [key, typeof timing[key] === "string" ? timing[key].slice(0, 120) : timing[key]])
  );
}

function sanitizeMetadataFindings(findings) {
  if (!Array.isArray(findings)) return [];
  return findings.slice(0, 100).map((finding) => ({
    id: String(finding?.id || "").slice(0, 160),
    severity: String(finding?.severity || "").slice(0, 40),
    confidence: String(finding?.confidence || "").slice(0, 40),
    title: String(finding?.title || "").slice(0, 500),
    advice: String(finding?.advice || "").slice(0, 1_000)
  }));
}

function boundedStrings(values, maxItems, maxLength) {
  return Array.isArray(values)
    ? values.slice(0, maxItems).map((value) => String(value || "").slice(0, maxLength)).filter(Boolean)
    : [];
}

function boundedCount(value) {
  return Number.isFinite(Number(value))
    ? Math.max(0, Math.min(1_000_000, Math.trunc(Number(value))))
    : 0;
}

function markdownInline(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/([`*_{}\[\]#+.!|-])/g, "\\$1")
    .trim();
}
