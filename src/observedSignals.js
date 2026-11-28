// Derives the coarse behavior signals that policy-alignment analysis compares
// against a privacy policy. Shared by the popup and external audit runners.

const RELIABLE_COUNTRY_TLD_CODES = Object.freeze({
  kr: "KR",
  us: "US",
  uk: "GB",
  de: "DE",
  fr: "FR",
  jp: "JP",
  cn: "CN",
  ca: "CA",
  au: "AU",
  nz: "NZ",
  sg: "SG",
  in: "IN",
  br: "BR",
  mx: "MX",
  es: "ES",
  it: "IT",
  nl: "NL",
  be: "BE",
  se: "SE",
  no: "NO",
  dk: "DK",
  fi: "FI",
  pl: "PL",
  at: "AT",
  ch: "CH",
  cz: "CZ",
  pt: "PT",
  gr: "GR",
  ie: "IE"
});

function countryCodeFromHost(host) {
  const normalizedHost = String(host || "")
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  const topLevelLabel = normalizedHost.split(".").at(-1) || "";
  return RELIABLE_COUNTRY_TLD_CODES[topLevelLabel] || null;
}

function explicitSourceCountry(jurisdictionSignals, sourceUrl) {
  const explicitCountry = String(jurisdictionSignals?.countryCode || jurisdictionSignals?.ipCountryCode || "").toUpperCase();
  if (/^[A-Z]{2}$/.test(explicitCountry)) return explicitCountry;

  let sourceHost = jurisdictionSignals?.host || "";
  if (!sourceHost && sourceUrl) {
    try {
      sourceHost = new URL(sourceUrl).hostname;
    } catch {
      sourceHost = "";
    }
  }
  return countryCodeFromHost(sourceHost);
}

export function inferOverseasTransfer(thirdPartyHosts, jurisdictionSignals, sourceUrl) {
  const sourceCountry = explicitSourceCountry(jurisdictionSignals, sourceUrl);
  const hosts = Array.isArray(thirdPartyHosts) ? thirdPartyHosts : [];
  const hostCountries = hosts.map(countryCodeFromHost).filter(Boolean);

  if (!sourceCountry || hosts.length === 0 || hostCountries.length === 0) {
    return { detected: false, status: "unknown" };
  }
  if (hostCountries.some((country) => country !== sourceCountry)) {
    return { detected: true, status: "detected" };
  }
  if (hostCountries.length !== hosts.length) {
    return { detected: false, status: "unknown" };
  }
  return { detected: false, status: "not_detected" };
}

export function buildObservedSignals(
  networkAnalysis,
  formAnalysis,
  storageAnalysis,
  consentAnalysis,
  jurisdictionSignals = {},
  sourceUrl = ""
) {
  const sensitiveCategories = new Set([
    ...(formAnalysis?.categories || []).map((category) => category.id),
    ...(storageAnalysis?.classifiedStorage || []).map((category) => category.category)
  ]);
  const overseasTransfer = inferOverseasTransfer(
    networkAnalysis?.thirdPartyHosts,
    jurisdictionSignals,
    sourceUrl
  );

  return {
    hasThirdParty: Boolean(networkAnalysis?.thirdPartyHosts?.length || storageAnalysis?.thirdPartyCookieCount),
    hasTracking: Boolean(
      networkAnalysis?.trackerHosts?.length ||
        consentAnalysis?.trackingRequestCount ||
        consentAnalysis?.trackingCookieCount
    ),
    hasSensitiveData: ["payment", "biometric", "location"].some((category) => sensitiveCategories.has(category)),
    hasOverseasTransfer: overseasTransfer.detected,
    overseasTransferStatus: overseasTransfer.status,
    hasFormData: Boolean(formAnalysis?.sensitiveFieldCount),
    hasStorage: Boolean(storageAnalysis?.localStorageKeyCount || storageAnalysis?.sessionStorageKeyCount || storageAnalysis?.cookieCount),
    hasAuthStorage: Boolean(storageAnalysis?.classifiedStorage?.some((category) => category.category === "account")),
    hasProfiling: Boolean(networkAnalysis?.trackerHosts?.length || consentAnalysis?.trackingRequestCount),
    vendorSummary: networkAnalysis?.vendorSummary || []
  };
}
