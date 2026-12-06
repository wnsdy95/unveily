# Clear verdicts: accuracy, language and first-use redesign

Status: approved for implementation (the publisher delegated design decisions).
Branch: `feat/clear-verdicts`, stacked on PR #9 (`feat/audit-hooks`) and PR #10 (`chore/web-store-kit`).

## Why

Three complaints from the publisher, all confirmed by measurement on 2026-12-05:

1. **Almost every site is "high risk".** On 51 real privacy policies and terms (17 Korean, 11 English sites), the extension said high for 37, medium for 13, low for 1. A reviewer rated 29 of them low; the extension agreed with the reviewer on 8 of 50 and was never too low. Cookie analysis said high on 13 of 14 homepages. The regulator's own policy (pipc.go.kr) is "high"; a deliberately hostile probe (sells to data brokers, faceprints, keystrokes, indefinite retention) is only "medium".
2. **Choosing English still shows Korean.** The select stores the preference correctly, but the results already on screen are never re-rendered, the on-page badge follows Chrome's language instead of the choice, and some labels are stored as text and replayed later.
3. **Nobody will know how to use it.** The popup (435×600) shows 12–14 equal-weight controls and ~600 characters of disclosure before any result; the result starts at y≈710, below the fold, and runs ~9 screens. Jargon ("컴패니언 오버레이", "상시 관찰 제어", "정합도", "origin") and auditor-style advice ("구체적인지 확인하세요") hand the work back to the user.

The extension is free and open source; its job in the business is to be trusted and to lead site operators to the paid audit. A tool that calls every site dangerous is not trusted.

## Root causes (measured)

- **Behavior is compared against the current page's text.** Page and cookie analysis pass the visible page text as "the policy", so every third-party host on an ordinary page, including the site's own CDN (pstatic.net, guim.co.uk, bbci.co.uk), is "undisclosed" → high.
- **Legally required sections score as risks.** PIPA and GDPR require a policy to describe third-party provision, children, change notices, retention and overseas transfer. `broad_data_sharing` fires on 75% of documents, `children` on 68% of Korean ones (on headings and protective sentences such as "법정대리인의 동의를 받습니다"), `policy_change` on 100% of terms. Any two highs make a document high, so two mandated headings are enough.
- **Listing collected data adds points** (average 21 of a 24-point cap) and Korean substring matching misfires (청구 in 열람청구 → payment, 로그 in 블로그 → device).
- **Negation and headings are not understood**; real hostility (sale, biometrics, "change at any time without notice") is not weighted.
- **The alignment level is inverted**: 100% alignment is labelled with the risk word "높음" (48 of 52 runs).
- **Cookie rules ignore jurisdiction and first-party context**: no banner on a Korean site is "high" although Korea uses notice plus opt-out; any non-Secure cookie is a finding; banners rendered in iframes (Sourcepoint) are invisible.

## Goals

- A first-time user gets a verdict and its reason in one sentence on the first screen, with no clicks.
- "High" means something concrete and user-hostile was found. Ordinary lawful sites are low or medium.
- Every surface follows the chosen language immediately, including results already on screen.
- Measured agreement with the reviewer set rises from 16% to at least 75%, with zero "too low" on the hostile probes.

Non-goals: legal advice; server-side analysis; changing what is observed or stored (still value-free, local only); a paid tier in the extension.

Anti-goals: a "safe" verdict on a site that tracks after rejection; ads or upsell inside results; numbers that look precise but aren't.

## Approaches considered

| | Approach | Trade-off | Decision |
| --- | --- | --- | --- |
| A | Retune weights and thresholds in place | Smallest diff, but the page-text-as-policy flaw and mandated-section rules stay; measurement shows the shortcut and boilerplate dominate | Rejected |
| B | Area-based verdict model: behavior, privacy policy and terms judged separately with their own rules, policy fetched from the site's own link, one overall verdict on top | Larger change to analyzer and popup; fixes the root causes and gives the UI a structure users understand | **Chosen** |
| C | Send pages to a server-side model | Better language understanding, but breaks the local-only promise and adds running cost | Rejected |

For the UI: collapsing the existing menu by default was considered (it moves the status line to y≈78) but keeps the 14 controls and the long report. Rejected for an answer-first layout.

## Design

### 1. Verdict model (`src/verdict.js`, pure)

`buildVerdict({ behavior, policy, terms })` returns

```
{
  overall: { level, areaId, findingId },          // worst known area; unknown if none
  areas: [
    { id: "behavior" | "policy" | "terms",
      level: "low" | "medium" | "high" | "unknown",
      facts: [{ key, params }],                    // neutral numbers: trackers, cookies, data items
      findings: [{ id, severity, params, evidence }],
      positives: [{ id }],
      state: "ready" | "not_found" | "unreadable" | "not_policy" }
  ],
  actions: [{ id, params }]                         // what the user can do
}
```

Only ids and params are stored; all text is produced at render time by `t()`. Levels map to canonical scores (low 15, medium 50, high 85) only where existing consumers (toolbar badge colour, companion state) need a number; the UI shows no score.

Level words stay 낮음/주의/높음 (low/caution/high), as in the store listing, plus 판단 보류/not enough information for unknown.

### 2. Behavior rules (cookies, trackers, consent)

Inputs are the existing value-free observations: request hosts and types, cookie names and attributes, consent UI and choice timing, vendor classification (including the Korean vendor rules from PR #9).

- **First party** = same registrable domain, or a known sister domain of the site (a small family map: naver ↔ pstatic.net/naver.net, kakao ↔ kakaocdn.net/daumcdn.net, guardian ↔ guim.co.uk, bbc ↔ bbci.co.uk, wikipedia ↔ wikimedia.org, google ↔ gstatic.com, …). First-party logging is not tracking.
- **Unclassified third parties** (CDNs, fonts, images) are "other services", listed but neutral.
- **Jurisdiction** of the site: EU/UK (opt-in consent), KR (notice and opt-out), other. From the host's country TLD and the page language. A `.com` or other non-EU/UK site is treated as opt-in when, on this load, a banner offers an explicit refusal (reject all, necessary only, continue without accepting) next to accept, whether or not a consent framework is recognised, or a consent framework's iframe is shown. Accept plus settings without a refusal (the common US template, including "Do not sell" and "Opt out" links), notice-only banners ("OK", "Got it", "Accept cookies" alone) and a consent framework's network host alone do not make a site opt-in. So the "no reject option" rule can only fire on EU/UK hosts or consent-framework iframes.
- **Earlier choices**: when no banner shows on this load and the site has its own consent-record cookie that was not set or changed during this visit (OptanonAlertBoxClosed, euconsent-v2, CookieConsent, didomi_token, notice_gdpr_prefs, notice_preferences), the choice is "earlier". The background marks every cookie the site sets or changes during the visit with a value-free flag, so cookies written on this load do not count. The before-choice rules (ad tracking before a choice, no reject option, 4 or more vendors before a choice) do not apply, ad vendors are reported as the medium finding, and tracking after reject cannot be decided.
- **Consent frameworks in iframes**: detect known CMP frames and CMP network hosts (Sourcepoint, OneTrust/Cookielaw, Cookiebot, Didomi, Quantcast, TrustArc) as "consent UI present, buttons not visible".

| Severity | Finding |
| --- | --- |
| high | Ad or analytics tracking after the user chose reject |
| high | Opt-in site: ad tracking before any choice |
| high | Opt-in site: a banner with no reject option |
| high | 4 or more ad, cookie-sync or session-replay vendors before any choice |
| medium | 1–3 ad vendors contacted (named) |
| medium | Session replay (records clicks and typing) |
| low (fact) | Analytics only; first-party only |
| info only | Cookie hygiene (Secure/SameSite) — shown in details for site operators, never raises the verdict |

The behavior area never consults the current page's text. Whether the policy names a vendor is a policy-area fact, computed only against the real policy.

### 3. Privacy-policy rules

Preprocessing: split into sentences; drop headings, tables of contents and menu lines (short, verbless, numbered); detect negation per sentence (ko: 않습니다/않음/없습니다/없으며/일은 없/금지/결코; en: not/never/no … within the clause); ignore data received from others ("제3자로부터 제공받는") and sharing limited to consent or law.

| Severity | Finding |
| --- | --- |
| high | Sells personal data, or shares it with data brokers |
| high | Shares data with advertisers for their own cross-context advertising |
| high | Collects biometric data (faceprint, voiceprint, fingerprint) or keystrokes |
| high | Keeps data indefinitely / permanently |
| high | May change the policy at any time without notice |
| medium | Behavioural or personalised advertising / profiling (with or without opt-out) |
| medium | Broad sharing with affiliates or partners for marketing |
| medium | Retention described only as "as long as necessary", with no concrete period anywhere |
| medium | Uses personal data or content to train AI models |
| medium | Health data or precise location for non-essential purposes |

Positives (shown as "좋은 점"): no-sale statement; "no third-party provision" statement; concrete retention periods; rights explained (access, correction, deletion, withdrawal); a contact for the privacy officer.

Level: high if any high finding; medium if any medium; otherwise low. Data categories are listed as facts (with word-boundary matching for Korean) and never add to the level; sensitive categories are highlighted.

Behaviour–policy comparison moves here: "the policy names these ad vendors / doesn't mention these", shown as a fact, medium only when an ad vendor that was actually contacted is missing from a policy that otherwise lists recipients.

### 4. Terms rules (separate model)

Document kind (privacy vs terms) is decided from title and headings (개인정보처리방침/Privacy Policy vs 이용약관/서비스 약관/Terms of Service/Terms of Use).

| Severity | Finding |
| --- | --- |
| high | Mandatory binding arbitration together with a class-action waiver |
| high | Exclusive venue at the company's seat (not the consumer's domicile) |
| high | Terms may change without notice |
| high | Termination at will with forfeiture of paid content or balance |
| medium | Change with notice only (no consent or objection path) under 7 days |
| medium | Total liability exclusion beyond force majeure / user fault (약관규제법 제7조) |
| medium | Perpetual, irrevocable licence to user content beyond running the service |
| medium | User content used to train AI models |

Positives: consumer-domicile court clause (KFTC standard), 7–30 day advance notice, refund rules, liability excluded only for force majeure or user fault.

### 5. Finding the site's own documents

When the popup opens on any http(s) page:

1. If the page itself is a privacy policy or terms, use its text for that area.
2. Otherwise the content script lists candidate links (anchor text and href patterns in ko/en, footer first, same site preferred, https only; an http link is read over https, same host, path and query).
3. The background fetches each chosen URL once with the existing bounded policy-fetch pipeline (no cookies or credentials, size and content-type limits), extracts text, checks it is a policy, and returns bounded text to the popup. Results are cached in memory for 30 minutes per URL. Redirects are not followed, on the same site or not: a document behind a redirect is reported as such, and the area offers to open the document in a tab, where the popup reads it directly.
4. If the fetched page is script-rendered and yields too little text, the area shows "couldn't read" with a button that opens the document in a tab, where the popup analyses it directly.

This adds one network request per document to a site the user is already visiting, triggered by the user opening the popup. PRIVACY.md and the store listing say so.

### 6. Language

- The popup keeps the raw inputs of the last analysis and re-runs analysis and rendering when the language changes. No result text is cached.
- Stored items keep ids, not text (baseline snapshot label, removed policy sections).
- The on-page badge receives its localized labels from the background (which already follows the override) instead of calling `chrome.i18n` itself.
- Dates use the chosen locale; raw enums (confidence, vendor category, risk ids in notifications) go through label maps; the Markdown export is localized.
- `chrome://extensions` keeps Chrome's language (manifest strings cannot follow an in-extension choice).

### 7. Screens

**Popup, answer first.**

```
unveily                               ⚙  ⋯
naver.com
┌──────────────────────────────────────────┐
│ ● 주의                                    │
│ 광고 회사 2곳에 방문 기록을 보내요          │
└──────────────────────────────────────────┘
이 사이트가 하는 일        주의  ›
  광고 2곳 · 분석 1곳 · 기타 서비스 4곳
개인정보처리방침           주의  ›
  맞춤형 광고 · 좋은 점 3개
이용약관                   낮음  ›
  특별히 걱정할 조항 없음
할 수 있는 일
  • 광고 맞춤 설정 끄기 …
```

- Areas expand in place (accordion) to show findings in plain language, the one sentence of evidence that triggered each, and what it means.
- `⋯` holds the secondary tools: analyse pasted text, save results (Markdown/JSON), get notified when this policy changes, compare with a saved baseline.
- `⚙` opens settings. The language select moves to settings and to the `⋯` menu.
- Disclosures move to the welcome page and settings, where they are read once.

**Welcome page on install** (replaces opening the settings page): what unveily does in one line, how to use it in three steps (pin the icon, click it on any site, read the verdict), what the toolbar badge colours mean, and the privacy promise (local only, what is observed, how to turn it off).

**Settings, plain words.** Sections: language; "사이트 활동 살펴보기" (observation on/off, excluded sites); "페이지에 위험도 배지 표시" (the overlay, off by default); watched policies; advanced (custom vendor rules, collapsed). A small footer link for site operators to the self-serve audit (`https://unveily-audit-trial.onrender.com/`, `?hl=en` in English), opened with `rel="noopener noreferrer"` and no tracking parameters.

**Toolbar badge**: low "OK" (green), caution "!" (amber), high "!!" (red), unknown "?" (grey). Explained on the welcome page.

### 8. Measuring accuracy

- `scripts/eval-accuracy.mjs` runs the analyzer over a local corpus (`eval-data/`, gitignored: third-party texts are never committed) and prints agreement with the reviewer ratings, a confusion matrix and the rule hit rates.
- `test/fixtures/` holds short hand-written sentences for every rule, negation and heading case, and the two probes (a model Korean policy → low; a hostile policy → high).
- Bar for merging: ≥75% exact agreement on the rated policy/terms set, ≥10/13 on the rated cookie set, never too low on the probes.

The reviewer ratings are a single reviewer's, not legal opinions; they calibrate, they don't certify.

## Release

Version 0.2.0. Regenerate store screenshots, update the store listing text and PRIVACY.md (also on `gh-pages`), and repackage. The 0.1.0 package is not submitted.
