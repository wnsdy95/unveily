import assert from "node:assert/strict";
import test from "node:test";
import { analyzeObservationDelta } from "../src/analyzer.js";
import { minimizePathname } from "../src/backgroundSecurity.js";
import { normalizeCustomVendorRule } from "../src/customRulesStorage.js";
import { classifyVendorHost, VENDOR_RULES } from "../src/vendorRules.js";


function observedRequest(url) {
  const parsed = new URL(url);
  return {
    url,
    host: parsed.hostname,
    path: parsed.pathname,
    scheme: parsed.protocol.replace(/:$/, ""),
    method: "GET",
    type: "image",
    timeStamp: 2,
    queryKeys: [],
    bodyKeys: []
  };
}

// The tracker check a later observation snapshot uses: a request made after
// the snapshot that the known-tracker rules flag.
function isReportedAsTracker(url) {
  const delta = analyzeObservationDelta({ createdAt: 1 }, [observedRequest(url)], []);
  return delta.trackingRequestDelta === 1;
}

// Request hosts confirmed from vendor documentation, the vendor's own published script, or a
// public tracker dataset (Ghostery TrackerDB, DuckDuckGo Tracker Radar). tracker: true means the
// host must be reported in trackerHosts; tracker: false means it is a classified third party that
// must not be reported as a tracker. URL paths avoid generic tracker tokens ("collect", "pixel",
// "analytics", ...) where possible so the tracker check exercises KNOWN_TRACKER_DOMAINS itself.
const VENDOR_HOST_CASES = [
  // Kakao Pixel: kp.js is loaded from //t1.daumcdn.net/kas/static/kp.js
  // (https://kakaoad.github.io/kakao-pixel/send-page-view-event.html); kakao-pixel-web 1.8.2 sends
  // events to https://bc.ds.kakao.com/bc and calls https://acid-api.ds.kakao.com/acid.
  // Source: https://t1.daumcdn.net/kas/static/kp.js
  { url: "https://bc.ds.kakao.com/bc", vendor: "Kakao Pixel", tracker: true },
  { url: "https://acid-api.ds.kakao.com/acid", vendor: "Kakao Pixel", tracker: true },

  // Kakao AdFit: ba.min.js is loaded from https://t1.daumcdn.net/kas/static/ba.min.js
  // (https://adpopcornssp.gitbook.io/ssp-sdk/undefined-2/web-adfit/ios2); ad-fit-web 4.41.5 requests
  // ads from https://serv.ds.kakao.com/sdk/banner (display.ad.daum.net/sdk/banner on daum.net pages).
  // Source: https://t1.daumcdn.net/kas/static/ba.min.js
  { url: "https://serv.ds.kakao.com/sdk/banner", vendor: "Kakao AdFit", tracker: true },
  // ad.daum.net is the Kakao ad cookie domain. Source: https://kakaoad.github.io/kakao-pixel/
  { url: "https://display.ad.daum.net/sdk/banner", vendor: "Kakao AdFit", tracker: true },

  // Kakao Tiara analytics. Source: https://www.netify.ai/resources/domains/kakao.com
  { url: "https://stat.tiara.kakao.com/", vendor: "Kakao Tiara", tracker: true },
  // Source: https://github.com/ghostery/trackerdb/blob/main/db/patterns/kakao_tiara.eno
  { url: "https://click.tiara.kakao.com/", vendor: "Kakao Tiara", tracker: true },
  { url: "https://stat.tiara.daum.net/", vendor: "Kakao Tiara", tracker: true },
  { url: "https://tiara.gl.kakao.com/", vendor: "Kakao Tiara", tracker: true },

  // Kakao Login / Kakao SDK: OAuth and REST API hosts (third party, not a tracker).
  // Source: https://developers.kakao.com/docs/en/kakaologin/rest-api
  { url: "https://kauth.kakao.com/oauth/token", vendor: "Kakao Login / Kakao SDK", tracker: false },
  { url: "https://kapi.kakao.com/v2/user/me", vendor: "Kakao Login / Kakao SDK", tracker: false },
  // KakaoTalk share host. Source: https://etip.exodus-privacy.eu.org/trackers/d6ad79f2-700e-4bc0-82d2-cc614f83ce3a
  { url: "https://sharer.kakao.com/", vendor: "Kakao Login / Kakao SDK", tracker: false },

  // Naver Analytics / Naver Ads conversion tracking (both use wcslog.js).
  // Source: https://naver.github.io/conversion-tracking/pages/01_script_guide_wcstrans/
  { url: "https://wcs.naver.net/wcslog.js", vendor: "Naver Analytics", tracker: true },
  // wcslog.js sends to https://wcs.naver.com/b and https://wcs.naver.com/m. Source: https://wcs.naver.net/wcslog.js
  { url: "https://wcs.naver.com/m", vendor: "Naver Analytics", tracker: true },

  // Naver Ads: wcslog.js loads the NAC ad-identifier synchronizer, which calls nam.veta.naver.com/nac/1.
  // Source: https://ssl.pstatic.net/melona/libs/gfp-nac-module/synchronizer.js
  { url: "https://nam.veta.naver.com/nac/1", vendor: "Naver Ads", tracker: true },
  // Source: https://github.com/ghostery/trackerdb/blob/main/db/patterns/naver.com.eno
  { url: "https://siape.veta.naver.com/", vendor: "Naver Ads", tracker: true },

  // AceCounter. Source: https://github.com/duckduckgo/tracker-radar/blob/main/domains/US/acecounter.com.json
  { url: "https://gtt20.acecounter.com/", vendor: "AceCounter", tracker: true },
  // Source: https://github.com/ghostery/trackerdb/blob/main/db/patterns/acecounter.eno
  { url: "https://cr.acecounter.com/", vendor: "AceCounter", tracker: true },

  // Mobon (Enliple, listed as "Inrifle Co., Ltd." with mobon.net and mediacategory.com).
  // Source: https://github.com/duckduckgo/tracker-radar/blob/main/entities/Inrifle%20Co.,%20Ltd..json
  // Source: https://github.com/duckduckgo/tracker-radar/blob/main/domains/US/mobon.net.json
  { url: "https://img.mobon.net/", vendor: "Mobon / Enliple", tracker: true },
  // Source: https://github.com/duckduckgo/tracker-radar/blob/main/domains/US/mediacategory.com.json
  { url: "https://tk.mediacategory.com/", vendor: "Mobon / Enliple", tracker: true },

  // Dable: the official Dable for WordPress plugin injects //static.dable.io/dist/plugin.min.js.
  // Source: https://github.com/WPPlugins/dable/blob/master/class.dable.php (mirror of https://wordpress.org/plugins/dable/)
  { url: "https://static.dable.io/dist/plugin.min.js", vendor: "Dable", tracker: true },
  // Source: https://github.com/duckduckgo/tracker-radar/blob/main/domains/US/dable.io.json
  { url: "https://api.dable.io/", vendor: "Dable", tracker: true },

  // Criteo OneTag loader. Source: https://developers.criteo.com/retailer-integration/docs/onetag-for-offsite
  { url: "https://dynamic.criteo.com/js/ld/ld.js", vendor: "Criteo", tracker: true },
  // Source: https://help.criteo.com/kb/guide/en/criteo-onetag-technical-notes-QZ3zlb5L6E/Steps/775728
  { url: "https://gum.criteo.com/syncframe", vendor: "Criteo", tracker: true },
  // Source: https://www.consentstack.io/vendors/criteo and https://github.com/ghostery/trackerdb/blob/main/db/patterns/criteo.eno
  { url: "https://static.criteo.net/js/ld/publishertag.prebid.js", vendor: "Criteo", tracker: true },

  // TikTok Pixel. Source: https://github.com/ghostery/trackerdb/blob/main/db/patterns/tiktok_analytics.eno
  // and https://c15t.com/docs/integrations/tiktok-pixel (loader https://analytics.tiktok.com/i18n/pixel/events.js)
  { url: "https://analytics.tiktok.com/i18n/pixel/events.js", vendor: "TikTok Pixel", tracker: true },

  // Microsoft Clarity: www.clarity.ms plus [a-z].clarity.ms.
  // Source: https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-csp
  { url: "https://www.clarity.ms/tag/abcdefghij", vendor: "Microsoft Clarity", tracker: true },
  { url: "https://k.clarity.ms/", vendor: "Microsoft Clarity", tracker: true },

  // Channel Talk: SDK loader (support widget script, not a tracker).
  // Source: https://github.com/channel-io/channel-web-sdk-loader/blob/main/src/index.ts
  { url: "https://cdn.channel.io/plugin/ch-plugin-web.js", vendor: "Channel Talk / Channel.io", tracker: false },
  // PageView events are "automatically tracked when Channel Talk is installed" and are posted to
  // api.channel.io/front/v8/channels/<id>/events.
  // Source: https://docs.channel.io/help/en/articles/Events-Customer-Actions-f6522c2f
  // Source: https://github.com/duckduckgo/tracker-radar/blob/main/domains/US/channel.io.json
  { url: "https://api.channel.io/front/v8/channels/1/events", vendor: "Channel Talk / Channel.io", tracker: true },

  // Beusable. Source: https://github.com/duckduckgo/tracker-radar/blob/main/domains/US/beusable.net.json
  { url: "https://rum.beusable.net/", vendor: "Beusable", tracker: true },

  // Airbridge Web SDK. Source: https://help.airbridge.io/en/developers/web-sdk
  { url: "https://static.airbridge.io/sdk/latest/airbridge.min.js", vendor: "Airbridge", tracker: true },
  // Source: https://github.com/ghostery/trackerdb/blob/main/db/patterns/airbridge.eno
  { url: "https://core.airbridge.io/", vendor: "Airbridge", tracker: true },
  // Tracking short links are built as "http://abr.ge/" + id. Source: https://static.airbridge.io/sdk/latest/airbridge.min.js
  { url: "https://abr.ge/", vendor: "Airbridge", tracker: true },

  // Braze Web SDK CDN. Source: https://braze.com/docs/developer_guide/platforms/web/sdk_integration
  { url: "https://js.appboycdn.com/", vendor: "Braze", tracker: true },
  // SDK endpoints. Source: https://www.braze.com/docs/user_guide/administrative/access_braze/sdk_endpoints/
  { url: "https://sdk.iad-01.braze.com/", vendor: "Braze", tracker: true },
  { url: "https://sdk.kr-01.braze.com/", vendor: "Braze", tracker: true },
  { url: "https://sdk.fra-01.braze.eu/", vendor: "Braze", tracker: true },

  // LinkedIn Insight Tag domains. Source: https://www.linkedin.com/help/lms/answer/a425696
  { url: "https://snap.licdn.com/", vendor: "LinkedIn Insight Tag", tracker: true },
  { url: "https://px.ads.linkedin.com/wa", vendor: "LinkedIn Insight Tag", tracker: true },
  { url: "https://dc.ads.linkedin.com/", vendor: "LinkedIn Insight Tag", tracker: true },
  { url: "https://p.adsymptotic.com/", vendor: "LinkedIn Insight Tag", tracker: true },
  { url: "https://cdn.linkedin.oribi.io/", vendor: "LinkedIn Insight Tag", tracker: true },
  { url: "https://sjs.bizographics.com/", vendor: "LinkedIn Insight Tag", tracker: true },

  // X (Twitter) pixel loader. Source: https://github.com/ghostery/trackerdb/blob/main/db/patterns/twitter_ads.eno
  { url: "https://static.ads-twitter.com/uwt.js", vendor: "X Pixel / Twitter Pixel", tracker: true },
  // uwt.js sends conversions to https://analytics.twitter.com/i/adsct. Source: https://static.ads-twitter.com/uwt.js
  { url: "https://analytics.twitter.com/i/adsct", vendor: "X Pixel / Twitter Pixel", tracker: true }
];

// Unrelated traffic on the same parent domains or shared CDNs must stay unclassified and must not
// become a tracker: the rules intentionally avoid whole naver.com, daum.net, kakao.com,
// kakaocdn.net, daumcdn.net, pstatic.net, twitter.com, tiktok.com, linkedin.com and licdn.com.
const UNRELATED_URLS = [
  "https://map.naver.com/p/search/coffee",
  "https://www.naver.com/",
  "https://ssl.pstatic.net/static/common/logo.png",
  "https://www.daum.net/",
  "https://t1.daumcdn.net/daumtop_chanel/op/logo.png",
  "https://www.kakao.com/",
  "https://dapi.kakao.com/v2/maps/sdk.js",
  "https://t1.kakaocdn.net/kakaocorp/logo.png",
  "https://www.tiktok.com/embed/v2/7000000000000000000",
  "https://platform.twitter.com/widgets.js",
  "https://t.co/AbCdEf1234",
  "https://www.linkedin.com/company/example",
  "https://static.licdn.com/",
  "https://wcs.naver.com.attacker.test/m",
  "https://dable.io.attacker.test/",
  "https://notcriteo.com/"
];

test("classifies documented Korean and global vendor hosts", () => {
  for (const { url, vendor } of VENDOR_HOST_CASES) {
    const host = new URL(url).hostname;
    assert.equal(classifyVendorHost(host).vendor, vendor, host);
    assert.equal(classifyVendorHost(url).vendor, vendor, url);
  }
});

test("reports advertising and analytics vendor hosts as trackers, but not login or support widget hosts", () => {
  for (const { url, tracker } of VENDOR_HOST_CASES) {
    const host = new URL(url).hostname;
    assert.equal(isReportedAsTracker(url), tracker, url);
  }
});

test("does not classify or flag unrelated Naver, Daum, Kakao, or shared CDN traffic", () => {
  for (const url of UNRELATED_URLS) {
    assert.equal(classifyVendorHost(url).vendor, "Unknown", url);
    assert.equal(isReportedAsTracker(url), false, url);
  }
});

test("built-in vendor rules only use categories, risks, and policy sections the custom-rule editor accepts", () => {
  for (const rule of VENDOR_RULES) {
    const normalized = normalizeCustomVendorRule(rule);
    assert.equal(normalized.category, rule.category, rule.vendor);
    assert.equal(normalized.risk, rule.risk, rule.vendor);
    assert.deepEqual(normalized.expectedPolicySections, rule.expectedPolicySections, rule.vendor);
  }
});

test("path-scoped built-in vendor patterns survive background URL path minimization", () => {
  // Observed request URLs are path-minimized before analysis, so a path pattern whose segments are
  // rewritten (for example "/kas/static/kp.js" becomes "/:segment/static/:file.js") would never match.
  for (const rule of VENDOR_RULES) {
    for (const pattern of rule.patterns) {
      const slash = pattern.indexOf("/");
      if (slash === -1) continue;
      const path = pattern.slice(slash);
      assert.equal(minimizePathname(path), path, `${rule.vendor}: ${pattern}`);
    }
  }
});

// Behavior judgment (src/behavior.js) buckets vendors into advertising, analytics and session
// replay. Session-replay and heatmap recorders carry sessionReplay: true because their category
// stays "analytics" for the custom-rule editor. Ad-exchange and identity-sync hosts are
// advertising. Most exchange, sync and pixel hosts below were seen on the recorded homepages used
// for the cookie evaluation (eval-data/cookies, not committed); the rest are the named company's
// tag or sync hosts.
const BEHAVIOR_VENDOR_CASES = [
  { url: "https://static.hotjar.com/c/hotjar.js", vendor: "Hotjar", category: "analytics", sessionReplay: true },
  { url: "https://content.hotjar.io/", vendor: "Hotjar", category: "analytics", sessionReplay: true },
  { url: "https://www.clarity.ms/tag/abcdefghij", vendor: "Microsoft Clarity", category: "analytics", sessionReplay: true },
  // Beusable's UX heatmaps record each visitor's clicks, mouse movement and scrolling.
  { url: "https://rum.beusable.net/", vendor: "Beusable", category: "analytics", sessionReplay: true },
  { url: "https://edge.fullstory.com/s/fs.js", vendor: "FullStory", category: "analytics", sessionReplay: true },
  { url: "https://cdn.logrocket.io/LogRocket.min.js", vendor: "LogRocket", category: "analytics", sessionReplay: true },
  { url: "https://r.lr-ingest.io/i", vendor: "LogRocket", category: "analytics", sessionReplay: true },
  { url: "https://web-sdk.smartlook.com/recorder.js", vendor: "Smartlook", category: "analytics", sessionReplay: true },
  { url: "https://cdn.mouseflow.com/projects/x.js", vendor: "Mouseflow", category: "analytics", sessionReplay: true },
  { url: "https://t.contentsquare.net/uxa/x.js", vendor: "Contentsquare", category: "analytics", sessionReplay: true },
  { url: "https://www.google-analytics.com/g/collect", vendor: "Google Analytics", category: "analytics", sessionReplay: false },
  { url: "https://c.amazon-adsystem.com/aax2/apstag.js", vendor: "Amazon Ads", category: "advertising", sessionReplay: false },
  { url: "https://ib.adnxs.com/getuid", vendor: "Xandr", category: "advertising", sessionReplay: false },
  { url: "https://pixel.rubiconproject.com/exchange/sync.php", vendor: "Magnite", category: "advertising", sessionReplay: false },
  { url: "https://simage2.pubmatic.com/AdServer/Pug", vendor: "PubMatic", category: "advertising", sessionReplay: false },
  { url: "https://dsum-sec.casalemedia.com/rum", vendor: "Index Exchange", category: "advertising", sessionReplay: false },
  { url: "https://match.adsrvr.org/track/cmf/generic", vendor: "The Trade Desk", category: "advertising", sessionReplay: false },
  { url: "https://tags.creativecdn.com/x.js", vendor: "RTB House", category: "advertising", sessionReplay: false },
  { url: "https://sync.taboola.com/sg/x", vendor: "Taboola", category: "advertising", sessionReplay: false },
  { url: "https://widgets.outbrain.com/outbrain.js", vendor: "Outbrain", category: "advertising", sessionReplay: false },
  { url: "https://id5-sync.com/i/1/0.gif", vendor: "ID5", category: "advertising", sessionReplay: false },
  { url: "https://lb.eu-1-id5-sync.com/lb/v1", vendor: "ID5", category: "advertising", sessionReplay: false },
  { url: "https://cdn.permutive.app/x.js", vendor: "Permutive", category: "advertising", sessionReplay: false },
  { url: "https://pixelfnt-us.dsp-api.moloco.com/", vendor: "Moloco", category: "advertising", sessionReplay: false },
  { url: "https://ct.pinterest.com/v3/", vendor: "Pinterest Tag", category: "advertising", sessionReplay: false },
  { url: "https://bat.bing.com/bat.js", vendor: "Microsoft Advertising", category: "advertising", sessionReplay: false },
  { url: "https://karrot-pixel.business.daangn.com/0.4/karrot-pixel.umd.js", vendor: "Karrot Pixel", category: "advertising", sessionReplay: false },
  { url: "https://astg.widerplanet.com/delivery/wpc.php", vendor: "WiderPlanet", category: "advertising", sessionReplay: false }
];

test("classifies session-replay, ad-exchange and identity-sync hosts for behavior judgment", () => {
  for (const { url, vendor, category, sessionReplay } of BEHAVIOR_VENDOR_CASES) {
    const host = new URL(url).hostname;
    for (const value of [host, url]) {
      const result = classifyVendorHost(value);
      assert.equal(result.vendor, vendor, value);
      assert.equal(result.category, category, value);
      assert.equal(result.sessionReplay, sessionReplay, value);
    }
  }
  assert.equal(classifyVendorHost("unrelated.example").sessionReplay, false);
  assert.equal(classifyVendorHost("www.bing.com").vendor, "Unknown");
  assert.equal(classifyVendorHost("www.pinterest.com").vendor, "Unknown");
  assert.equal(classifyVendorHost("www.daangn.com").vendor, "Unknown");
});

test("vendor categories and roles are shown through label keys, never as raw values", async () => {
  const { vendorCategoryLabelKey, vendorRoleLabelKey } = await import("../src/vendorRules.js");
  for (const rule of VENDOR_RULES) {
    assert.equal(vendorCategoryLabelKey(rule.category), `vendorCategory_${rule.category}`, rule.vendor);
    assert.equal(vendorRoleLabelKey(rule.risk), `vendorRole_${rule.risk}`, rule.vendor);
  }
  assert.equal(vendorCategoryLabelKey("Unknown"), "vendorCategory_unknown");
  assert.equal(vendorCategoryLabelKey("<img>"), "vendorCategory_unknown");
  assert.equal(vendorCategoryLabelKey(classifyVendorHost("unlisted.example").category), "vendorCategory_unknown");
  assert.equal(vendorRoleLabelKey(undefined), "vendorRole_unknown");

  const moduleUrl = new URL("../src/i18n.js", import.meta.url);
  moduleUrl.searchParams.set("vendor-labels", `${Math.random()}`);
  const { setLocalePreference, t } = await import(moduleUrl.href);
  for (const locale of ["ko", "en"]) {
    await setLocalePreference(locale);
    for (const rule of VENDOR_RULES) {
      for (const key of [vendorCategoryLabelKey(rule.category), vendorRoleLabelKey(rule.risk)]) {
        const label = t(key);
        assert.notEqual(label, key, `${locale}:${key}`);
        assert.doesNotMatch(label, /_/, `${locale}:${key}`);
        if (locale === "en") assert.doesNotMatch(label, /[가-힣]/);
        else assert.match(label, /[가-힣]/);
      }
    }
  }
  await setLocalePreference("auto");
});
