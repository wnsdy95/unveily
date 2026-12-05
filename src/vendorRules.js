export const VENDOR_RULES = [
  {
    vendor: "Google Analytics",
    patterns: ["google-analytics.com", "analytics.google.com", "googletagmanager.com"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party", "processors"]
  },
  {
    vendor: "Google Ads / DoubleClick",
    patterns: ["doubleclick.net", "googleadservices.com", "googlesyndication.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Meta Pixel",
    patterns: ["connect.facebook.net", "facebook.com", "facebook.net"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Hotjar",
    patterns: ["hotjar.com", "hotjar.io"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Segment",
    patterns: ["segment.com", "segment.io"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Amplitude",
    patterns: ["amplitude.com"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Kakao Pixel",
    patterns: ["bc.ds.kakao.com", "acid-api.ds.kakao.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Kakao AdFit",
    patterns: ["serv.ds.kakao.com", "ad.daum.net"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Kakao Tiara",
    patterns: ["tiara.kakao.com", "tiara.daum.net", "tiara.gl.kakao.com"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party", "processors"]
  },
  {
    vendor: "Naver Analytics",
    patterns: ["wcs.naver.net", "wcs.naver.com"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party", "processors"]
  },
  {
    vendor: "Naver Ads",
    patterns: ["veta.naver.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "AceCounter",
    patterns: ["acecounter.com"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Mobon / Enliple",
    patterns: ["mobon.net", "mediacategory.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Dable",
    patterns: ["dable.io"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Criteo",
    patterns: ["criteo.com", "criteo.net"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "TikTok Pixel",
    patterns: ["analytics.tiktok.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "LinkedIn Insight Tag",
    patterns: ["snap.licdn.com", "ads.linkedin.com", "p.adsymptotic.com", "linkedin.oribi.io", "sjs.bizographics.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "X Pixel / Twitter Pixel",
    patterns: ["ads-twitter.com", "analytics.twitter.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Microsoft Clarity",
    patterns: ["clarity.ms"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Beusable",
    patterns: ["beusable.net"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Airbridge",
    patterns: ["airbridge.io", "abr.ge"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Braze",
    patterns: ["braze.com", "braze.eu", "appboycdn.com"],
    category: "analytics",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  // Session-replay and heatmap recorders: they capture each visitor's clicks,
  // scrolling and (unless masked) typing. Their category stays "analytics" for
  // the custom-rule editor; sessionReplay marks them for behavior judgment.
  {
    vendor: "FullStory",
    patterns: ["fullstory.com"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "LogRocket",
    patterns: ["logrocket.io", "logrocket.com", "lr-ingest.io", "lr-ingest.com", "lr-in.com", "lr-in-prod.com"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Smartlook",
    patterns: ["smartlook.com", "smartlook.cloud"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Mouseflow",
    patterns: ["mouseflow.com"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  {
    vendor: "Contentsquare",
    patterns: ["contentsquare.net"],
    category: "analytics",
    sessionReplay: true,
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "processors"]
  },
  // Ad exchanges, identity sync and retargeting pixels: each one learns about
  // the visit for advertising.
  {
    vendor: "Amazon Ads",
    patterns: ["amazon-adsystem.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Xandr",
    patterns: ["adnxs.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Magnite",
    patterns: ["rubiconproject.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "PubMatic",
    patterns: ["pubmatic.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Index Exchange",
    patterns: ["casalemedia.com", "indexww.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "The Trade Desk",
    patterns: ["adsrvr.org"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "RTB House",
    patterns: ["creativecdn.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Taboola",
    patterns: ["taboola.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Outbrain",
    patterns: ["outbrain.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "ID5",
    patterns: ["id5-sync.com", "eu-1-id5-sync.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Permutive",
    patterns: ["permutive.app", "permutive.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Moloco",
    patterns: ["moloco.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Pinterest Tag",
    patterns: ["ct.pinterest.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Microsoft Advertising",
    patterns: ["bat.bing.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Karrot Pixel",
    patterns: ["karrot-pixel.business.daangn.com", "karrot-dsp-conversion-event.daangn.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "WiderPlanet",
    patterns: ["widerplanet.com"],
    category: "advertising",
    risk: "tracking",
    expectedPolicySections: ["cookies_tracking", "third_party"]
  },
  {
    vendor: "Stripe",
    patterns: ["stripe.com", "stripe.network"],
    category: "payment",
    risk: "processor",
    expectedPolicySections: ["processors", "purpose", "security"]
  },
  {
    vendor: "PayPal",
    patterns: ["paypal.com", "paypalobjects.com"],
    category: "payment",
    risk: "processor",
    expectedPolicySections: ["processors", "purpose", "security"]
  },
  {
    vendor: "Intercom",
    patterns: ["intercom.io", "intercomcdn.com"],
    category: "support",
    risk: "processor",
    expectedPolicySections: ["processors", "purpose"]
  },
  {
    vendor: "Zendesk",
    patterns: ["zendesk.com", "zdassets.com"],
    category: "support",
    risk: "processor",
    expectedPolicySections: ["processors", "purpose"]
  },
  {
    vendor: "Channel Talk / Channel.io",
    patterns: ["channel.io"],
    category: "support",
    risk: "processor",
    expectedPolicySections: ["processors", "purpose", "cookies_tracking"]
  },
  {
    vendor: "Sentry",
    patterns: ["sentry.io", "ingest.sentry.io"],
    category: "error_monitoring",
    risk: "processor",
    expectedPolicySections: ["processors", "security"]
  },
  {
    vendor: "Cloudflare",
    patterns: ["cloudflare.com", "cloudflareinsights.com"],
    category: "cdn_security",
    risk: "infrastructure",
    expectedPolicySections: ["security"]
  },
  {
    vendor: "Amazon Web Services",
    patterns: ["amazonaws.com", "cloudfront.net"],
    category: "hosting",
    risk: "processor",
    expectedPolicySections: ["processors", "security"]
  },
  {
    vendor: "Auth0",
    patterns: ["auth0.com"],
    category: "authentication",
    risk: "processor",
    expectedPolicySections: ["processors", "security", "purpose"]
  },
  {
    vendor: "Kakao Login / Kakao SDK",
    patterns: ["kauth.kakao.com", "kapi.kakao.com", "sharer.kakao.com"],
    category: "authentication",
    risk: "processor",
    expectedPolicySections: ["third_party", "purpose"]
  },
  {
    vendor: "reCAPTCHA",
    patterns: ["recaptcha.net", "www.google.com/recaptcha", "gstatic.com/recaptcha"],
    category: "security",
    risk: "processor",
    expectedPolicySections: ["processors", "security"]
  }
];

// Categories and roles are enums; people see them through these i18n keys
// (vendorCategory_* / vendorRole_*), never as the raw value.
const VENDOR_CATEGORIES = new Set([
  "authentication",
  "payment",
  "analytics",
  "advertising",
  "support",
  "error_monitoring",
  "cdn_security",
  "hosting",
  "security",
  "unknown"
]);
const VENDOR_ROLES = new Set(["processor", "tracking", "infrastructure", "unknown"]);

export function vendorCategoryLabelKey(category) {
  return `vendorCategory_${VENDOR_CATEGORIES.has(category) ? category : "unknown"}`;
}

export function vendorRoleLabelKey(role) {
  return `vendorRole_${VENDOR_ROLES.has(role) ? role : "unknown"}`;
}

export function classifyVendorHost(hostOrUrl, customRules = []) {
  const value = String(hostOrUrl || "").trim().toLowerCase();
  const target = parseHostPattern(value);
  const rules = [...customRules, ...VENDOR_RULES];
  const match = rules.find((rule) =>
    (Array.isArray(rule.patterns) ? rule.patterns : []).some((pattern) => matchesHostPattern(target, pattern))
  );

  if (!match) {
    return {
      vendor: "Unknown",
      category: "unknown",
      risk: "unknown",
      expectedPolicySections: ["third_party", "processors"],
      sessionReplay: false
    };
  }

  return {
    vendor: match.vendor,
    category: match.category,
    risk: match.risk,
    expectedPolicySections: match.expectedPolicySections,
    sessionReplay: match.sessionReplay === true
  };
}

function parseHostPattern(input) {
  const value = String(input || "").trim().toLowerCase();
  if (!value) return { hostname: "", pathname: "/" };

  try {
    const parsed = new URL(value.includes("://") ? value : `https://${value.replace(/^\*\./, "")}`);
    return {
      hostname: parsed.hostname.replace(/^www\./, ""),
      pathname: parsed.pathname || "/"
    };
  } catch {
    const [host, ...pathParts] = value.replace(/^\*\./, "").split("/");
    return {
      hostname: host.replace(/^www\./, "").replace(/:\d+$/, ""),
      pathname: pathParts.length ? `/${pathParts.join("/")}` : "/"
    };
  }
}

function matchesHostPattern(target, pattern) {
  const expected = parseHostPattern(pattern);
  if (!target.hostname || !expected.hostname) return false;

  const hostMatches = target.hostname === expected.hostname || target.hostname.endsWith(`.${expected.hostname}`);
  if (!hostMatches) return false;

  const normalizedPattern = String(pattern || "").replace(/^https?:\/\//i, "").replace(/^\*\./, "");
  const hasPathConstraint = normalizedPattern.includes("/") && expected.pathname !== "/";
  return !hasPathConstraint || target.pathname === expected.pathname || target.pathname.startsWith(`${expected.pathname}/`);
}
