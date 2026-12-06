# Cookie choices, ad-cookie blocking and document discovery — design

Date: 2026-12-06. Ships in 0.2.0, the update to the live 0.1.0 store item. Builds on the clear-verdicts design (`2026-12-05-clear-verdicts-design.md`) and the mascot branding (`2026-12-06-mascot-brand-design.md`).

## Why

QA of the 0.2.0 package found three gaps.

1. **Missing documents.** On app-style pages (for example `studio.tripo3d.ai/ko`, a single-page app with no footer and 15 links), the popup says it found no privacy policy and no terms. The documents exist, but only on the site's home page, on the company's main site or behind a menu. Today unveily reads only the current page's links.
2. **Hidden cookie choices.** Sites hide their cookie settings. The banner disappears after the first visit, or it offers "accept" prominently and hides refusal. The user's goal is the core of this design: *unveily brings the site's own cookie choices out into the popup* ("모두 거절", "필수만", "모두 허용", whichever the site offers). Pressing one applies it on the site.
3. **Advice nobody can act on.** "Block third-party cookies in your browser settings" asks the user to find a global setting that breaks logins everywhere. Where the site gives no choice at all (most Korean sites), unveily should block the ad companies' cookies on that site itself.

## Goals

- **G1 Document discovery.** When the current page carries no privacy-policy or terms link, the service worker finds the document automatically:
  - first the site's own home page,
  - then the company's main site,
  - then well-known addresses.
  It does this under the existing fetch rules. The popup says where it found the document.
- **G2 Cookie choices in the popup.** The popup shows the consent options this site actually offers, using the site's wording mapped to three kinds: `reject_all`, `necessary_only` and `accept_all`. It also shows the current choice. Pressing an option applies it on the site:
  - through the consent platform's own API when one is present (this works even when the banner is hidden);
  - by pressing the banner's own button when the banner is visible;
  - by opening the site's own "cookie settings" control when one exists.
  After applying, unveily re-checks whether tracking stops.
- **G3 Automatic refusal (opt-in, default off).** The setting "앞으로 쿠키 배너에서 자동으로 거절" presses the banner's refusal for the user on every site. It prefers `reject_all` and falls back to `necessary_only`. It acts only when the refusal is unambiguous.
- **G4 Ad-cookie blocking.**
  - The popup action "이 사이트의 광고 회사 쿠키 막기" blocks cookies of the ad companies observed on this site, on this site only. It uses Chrome content settings behind an *optional* permission that is requested at the click. The action can be undone.
  - The settings page lists the blocked sites, each with a remove button.
  - The setting "광고 회사 쿠키 자동 차단" (default off) applies the same block automatically after each page load.
- **G5 No-refusal note.** Where a missing refusal is not a violation (KR and other non-opt-in jurisdictions), a banner without a refusal option is shown as plain information. It does not raise the level. Opt-in jurisdictions (EU/EEA/UK/CH) keep the existing high finding `no_reject_option_optin`. Both "모두 거절" and "필수만 허용" count as a refusal option, as they do today.

## Non-goals and anti-goals

- **No request blocking.** Trackers' requests still go out; unveily is not an ad blocker. The UI says that cookie blocking does not stop the requests themselves.
- **No global browser setting changes.** Third-party cookies stay as the user set them.
- **No silent actions by default.** Every automatic behavior is opt-in and off by default.
- **Never press the wrong button.** When in doubt, unveily does nothing and shows the options. A wrong click is worse than no click. Specifically, never:
  - accept on the user's behalf in automatic mode;
  - press a refusal that leads to a paid subscription (a "cookie wall");
  - follow a link that navigates away.
- **No new required permission.** Existing users must update silently. `contentSettings` is optional and requested at the click.
- **No remote code.** Every script injected into a page world is a function packaged in the extension.

## Constraints (unchanged rulings that bind this work)

- **R24, R37.** Document fetches:
  - https only, no cookies or credentials, no redirects followed;
  - only the page's own registrable domain or a listed sister domain (`src/siteFamilies.js`);
  - bounded text, 30-minute memory cache.
- **R33.** Messages are gated in `src/backgroundSecurity.js` (`ALLOWED_MESSAGE_TYPES`, `POPUP_MESSAGE_TYPES`, `validateRuntimeMessage`) with exact keys. Popup types come from the extension's own pages.
- **R17.** Page-controlled text is cut to fixed lengths before matching. No regular expression with nested or overlapping quantifiers.
- **Language.** All UI copy goes in `src/i18n.js` (ko and en, parity-tested).
  - Korean copy is friendly 해요체.
  - `_locales` holds only store and badge keys. Its English must avoid the words banned by `test/i18n.test.js:438`.
- **Packaging.** Every new file goes into `EXTENSION_FILES` (sorted) in `scripts/package-extension.mjs`.
- **Docs.** Every manifest permission appears in backticks in `docs/store/README.md` (`test/documentation.test.js:108`).

## Design

### 1. Document discovery (G1)

New pure module `src/documentDiscovery.js`, plus a background message.

- **Link extraction from HTML.** The service worker has no DOM, so it gets a bounded scanner `extractLinkCandidatesFromHtml(html, baseUrl)` → `[{ href, text, inFooter }]`.
  - It reads at most `MAX_POLICY_HTML_CHARS`, keeps at most 200 candidates, and tracks `<footer>` nesting.
  - It feeds `rankDocumentLinks` (`src/documentLinks.js`) unchanged, so the in-page and fetched rankings are the same.
- **Steps, stopping as soon as both kinds are found** (a kind already found on the page is never searched):
  1. The origin's home page `https://<host>/`, skipped when the page is the home page.
  2. The company's main site home `https://<registrable domain>/` and `https://www.<registrable domain>/`, when different from step 1. Both are tried because redirects are not followed.
  3. Well-known addresses on the page's origin, per missing kind. Korean shop-builder paths come first when the page language is Korean.
     - Privacy: `/privacy`, `/privacy-policy`, `/policies/privacy-policy`, `/legal/privacy`, `/member/privacy.html`, `/service/private.php`, `/privacy.html`, `/policy/privacy`.
     - Terms: `/terms`, `/terms-of-service`, `/terms-of-use`, `/policies/terms-of-service`, `/legal/terms`, `/member/agreement.html`, `/service/agreement.php`, `/terms.html`, `/policy/terms`.
  - Amended (live QA, studio.tripo3d.ai/ko, whose documents live at www.tripo3d.ai/ko/privacy):
    - **Locale.** When the page path starts with a locale segment (`/xx` or `/xx-yy`, letters only), the locale's home `https://<host>/<locale>/` is read where the plain home redirected, on the page origin and on the main-site host, never the page itself.
    - **Main-site probes.** The well-known addresses are probed on the main-site host as well: `www.<registrable domain>`, or the apex only when `www` gave no answer at all (a network error). None on shared hosting platforms. Order per kind: Korean shop-builder paths on the origin (Korean pages), main-site `/<locale>/privacy`, main-site `/privacy`, origin `/privacy`, then the other paths, the origin's before the main site's. A main-site probe is found with `via: "main_site"` ("같은 회사 사이트에서 찾았어요").
- **Budget.** At most 3 home-page fetches and 4 address probes per missing kind, so at most 11 requests per site. Requests run one at a time.
  - Amended (ruling R-T1a): plus up to 2 confirmations of ranked home-page links per kind, so at most 15 requests. Amended (final review): a search stops asking after about 20 seconds and answers what it found.
  - Amended (live QA): plus up to 2 locale home pages, and 6 address probes per missing kind, so at most 3 + 2 + 2×2 + 6×2 = 21 requests per site address, at most once per 30 minutes.
  - The result, including "not found", is cached per page host for 30 minutes (ruling R-FR2; it was per site family). A search cut short (page changed, deadline passed) is not cached, and the answer says it did not run to its end (`complete: false`), so the popup does not add "also checked".
  - Ruling R-FR2: the main-site step is skipped on hosting platforms the public suffix list does not split (cafe24.com, imweb.me, tistory.com, modoo.at).
  - A probe counts as found only when `analyzePolicy(...).ok` holds and `detectDocumentKind` names the requested kind (or no kind, for a page whose link named the kind).
- **Message.** `DISCOVER_SITE_DOCUMENTS { tabId, documentId, kinds: ("privacy"|"terms")[] }` → `{ ok: true, found: { privacy?: { url, via }, terms?: { url, via } }, complete }`.
  - `via` is `"home" | "main_site" | "known_address"`.
  - It uses the same staleness check as `FETCH_SITE_DOCUMENT`: STALE_PAGE when the tab's top document changed.
  - The popup then loads each found URL with the existing `FETCH_SITE_DOCUMENT` (a cache hit).
- **Popup.**
  - While discovery runs, the area shows "찾는 중".
  - A found document's area shows the source and host, for example "같은 회사 사이트에서 찾았어요 · tripo3d.ai".
  - When nothing is found, the area keeps today's "찾지 못했어요" text. It adds the note that unveily also checked the home page and common addresses.

### 2. Cookie choices in the popup (G2)

**Data the popup needs** (new content message `GET_CONSENT_OPTIONS`, plus a page-world probe):

- `source`:
  - `"platform"`: a known consent platform API is present.
  - `"banner"`: a visible banner with classified buttons.
  - `"settings_link"`: no visible banner, but the page has a control that reopens the site's cookie settings.
  - `"none"`.
- `options`: `[{ id, kind: "reject_all"|"necessary_only"|"accept_all", label }]`. Only the kinds the site offers appear, with the site's own label, cut to 60 characters.
- `platform`: the platform name, when `source` is `"platform"`.
- `current`: `"none"|"rejected"|"necessary_only"|"accepted"|"earlier"|"unknown"`. "none" only while a banner asks; with no banner, after saved preferences, or with a consent tool's stored choice it is "unknown" (final review).

**Classification.**
- content.js gains a `necessary_only` kind, distinct from `reject_all`. Today its regex folds "필수만" and "necessary only" into `reject_all`.
- behavior.js already treats both as refusals (`REJECT_CHOICE_KINDS`).
- A "save preferences" or "settings" button is never an option.

**Consent platforms** (page world, through `chrome.scripting.executeScript({ world: "MAIN", func })` from the popup with the tab's `documentId`):
- Supported:
  - OneTrust: `OneTrust.RejectAll()`, `OneTrust.AllowAll()`.
  - Cookiebot: `Cookiebot.submitCustomConsent(false,false,false)` / `(true,true,true)`.
  - Didomi: `Didomi.setUserDisagreeToAll()`, `Didomi.setUserAgreeToAll()`.
  - Usercentrics: `UC_UI.denyAllConsents()`, `UC_UI.acceptAllConsents()`. Not confirmed by its documentation, so it is not probed (final review); its banner buttons are the only path.
- **The builder verifies each call against the vendor's public documentation** and cites the page in a code comment. A platform whose calls cannot be verified falls back to its known button ids (below) and is not offered while its banner is hidden.
- For a platform, the refusal is offered as `reject_all`. Platforms keep strictly necessary cookies on, so the label says "모두 거절(필수 제외)".
- The probe is read-only. It reports which globals exist and, where the API exposes it, the current state.

**Banner buttons.**
- Known ids are tried first:
  - OneTrust `#onetrust-reject-all-handler` / `#onetrust-accept-btn-handler`;
  - Cookiebot `#CybotCookiebotDialogBodyButtonDecline` / `#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll`;
  - Didomi `#didomi-notice-disagree-button` / `#didomi-notice-agree-button`.
- Then the existing classifier runs on visible controls inside the detected consent container.
- Ruling R-FR5: the container needs cookie evidence (a cookie word, a consent tool's marker, or a known platform button id); "동의" or "consent" alone is not enough. The same holds for automatic refusal (§3).
- The content script remembers the located elements for the current page in a map keyed by option id, rebuilt on each `GET_CONSENT_OPTIONS`.
- `APPLY_CONSENT_CHOICE { optionId, kind }` presses that element, after re-checking that it is still connected and visible. It answers `{ ok, kind }` or `{ ok: false, code: "STALE"|"NOT_FOUND" }`.
  - Ruling R-FR4: it answers once the pressed control or its banner is gone, within about 2 s; otherwise `{ ok: false, code: "NOT_CONFIRMED" }`, and nothing is recorded.

**Settings link.**
- A visible or footer control whose compact label names cookie settings counts: 쿠키 설정, 쿠키 설정 변경, 쿠키 관리, 개인정보 선택, cookie settings, cookie preferences, manage cookies, privacy choices, your privacy choices, do not sell or share.
- The popup shows "사이트의 쿠키 설정 열기". Pressing it presses that control (never following an `<a>` to another page), then re-reads the options after 800 ms. If the site's banner or preference center appears, the three choices follow.

**Applying.**
- Banner or settings link → content message. Amended (live QA, cookiebot.com): when the visible banner offers the chosen kind, its own button is pressed (`APPLY_CONSENT_CHOICE { optionId, kind }`), even with a platform present, because a platform call such as `Cookiebot.submitCustomConsent` can store the choice and leave the banner open; the press closes it and ruling R-FR4 confirms it. Platform → page-world call only for a kind no visible banner option offers, as when the banner is hidden.
- Afterwards the content script records the choice as `{ kind, at, via: "unveily" }` in `consentChoice`, the same slot `recordConsentChoice` fills, so the existing before/after timeline and `tracking_after_reject` apply. Ruling R-FR4: a banner press is recorded only once confirmed (above), with the time of the press; a platform call stays trusted.
- The popup shows "모두 거절을 적용했어요. 이후 요청을 확인하고 있어요". After 4 seconds it re-runs the analysis, and the verdict reflects the outcome.

**Popup placement.**
- A "쿠키 선택" block sits inside the "이 사이트가 하는 일" area, opened by default when it has options. It shows the current choice and one button per offered option, in the order 모두 거절, 필수만, 모두 허용.
- With `source: "none"` it says "이 사이트에는 쿠키 선택 화면이 없어요" and points to the ad-cookie block (§4) when ad companies were seen.

### 3. Automatic refusal (G3)

- **Setting.** `consentAutoReject` (boolean, default false) in `chrome.storage.local`. The content script reads it at start and on change.
- **Conditions.** All must hold:
  - the site is not in the excluded list;
  - a consent container is visible;
  - it contains an `accept_all` control (or a known platform id) **and** a `reject_all` control, or else a `necessary_only` control;
  - the refusal element is a button, `role="button"`, or an `<a>` whose href is empty, `#…` or `javascript:`;
  - the container has no cookie-wall words: 구독, 결제, 유료, subscribe, subscription, abo, pay, "ad-free" and "광고 없이" next to a price.
- **Action.**
  - Press once per page load, 600 ms after the banner is first seen.
  - Record `{ kind, via: "auto" }`, only once the banner is seen to go within about 2 s (ruling R-FR4); an ignored press records nothing and the popup says nothing about refusing.
  - The popup shows "unveily가 자동으로 거절했어요".
  - Never re-press after a later accept by the user.
- **Where it is set.** The settings page and the welcome page (a toggle in the "what you can turn on" step).

### 4. Ad-cookie blocking (G4)

- **Manifest.** `"optional_permissions": ["contentSettings"]`. Required permissions are unchanged.
- **Which domains.** New pure export from behavior.js, `adCookieDomains({ pageUrl, requests, customVendorRules })` → string[]: the registrable domains of hosts classified as ad vendors.
  - Excluded: the page's site family, and `PROTECTED_COOKIE_DOMAINS` (logins, payments, captchas, CDNs): google.com, gstatic.com, recaptcha.net, hcaptcha.com, apple.com, microsoft.com, live.com, kakao.com, daum.net, daumcdn.net, kakaocdn.net, naver.com, kakaopay.com, payco.com, paypal.com, stripe.com, tosspayments.com, inicis.com, nicepay.co.kr, kcp.co.kr, cloudflare.com (daum.net, daumcdn.net and kakaocdn.net added by ruling R-FR1). On these, only a dedicated ad host is blocked (ruling R-T5a).
  - At most 16 domains.
  - The background uses its own observed requests for the tab (the data behind `GET_NETWORK_ACTIVITY`), so the popup sends no domain list.
- **Rules.** For each domain, `chrome.contentSettings.cookies.set({ primaryPattern: "*://*.<domain>/*", secondaryPattern: "*://*.<site>/*", setting: "block" })`, where `<site>` is the page's registrable domain.
  - The primary URL is the cookie's request URL and the secondary is the top-level page (Chrome contentSettings docs).
  - Stored in `cookieBlockRules` = `{ sites: { [site]: { domains, at, via: "button"|"auto" } } }`, capped at 300 sites.
  - **Undo.** The API cannot remove a single rule, so undo deletes the site from storage, calls `chrome.contentSettings.cookies.clear({})`, and re-applies the remaining sites.
  - When the permission is removed, `cookieBlockRules` is cleared.
- **Messages** (popup → background, R33-gated):
  - `BLOCK_AD_COOKIES { tabId, documentId }` → `{ ok, site, domains }`, or `{ ok: false, code: "NO_PERMISSION"|"NO_AD_COMPANIES"|"STALE_PAGE" }`.
  - `UNBLOCK_AD_COOKIES { site }` → `{ ok }`.
  - `GET_COOKIE_BLOCK_STATE { tabId, documentId }` → `{ ok, site, domains, via, permission }`.
  - The settings page uses `LIST_COOKIE_BLOCKS` and `UNBLOCK_AD_COOKIES`.
- **Popup.**
  - The action `block_ad_cookies` replaces `block_third_party_cookies` whenever ad companies were seen. It is a button: the click requests the optional permission, then sends `BLOCK_AD_COOKIES`.
  - When blocked, the action shows "광고 회사 N곳의 쿠키를 이 사이트에서 막고 있어요 (요청 자체는 막지 않아요) · 되돌리기".
  - `actionsEl` gets a click listener. `ACTION_IDS` (popupView.js) and `buildActions` (verdict.js) gain the id.
- **Automatic.** `cookieBlockAuto` (boolean, default false). When on and the permission is granted, the background computes and merges the domains for the site after each top-level `webNavigation.onCompleted`, 5 s later, and on the popup's request. `via: "auto"`.
- **Settings page.** A "쿠키 선택과 차단" section holds:
  - the two toggles (§3, §4);
  - the list of blocked sites with domain counts, a remove button per site, and "모두 해제";
  - a "권한 해제" control, shown only while the permission is granted, that lifts every block (`UNBLOCK_ALL_AD_COOKIES`) and then gives the permission back with `chrome.permissions.remove({ permissions: ["contentSettings"] })` (ruling R-FR3; Chrome's own pages may offer no way to take an optional permission back).

### 5. No-refusal note (G5)

- **behavior.js.** `consent.noRefusalOption = true` when the banner's choice buttons are visible, accept is available, refusal is not, and the jurisdiction is not `"optin"`.
- **Popup.** A fact line in the behavior area: "쿠키 배너에 거절 버튼이 없어요. 이 사이트의 지역 기준으로는 위반은 아니에요". The level does not change.

### 6. Store, privacy and onboarding

- **PRIVACY.md and gh-pages `privacy.html`:**
  - the discovery requests (same rules as the document reads);
  - the consent choices applied on request or automatically when the user turns that on;
  - the content-settings rules and their local list.
- **`docs/store/README.md`:**
  - descriptions (ko/en) mention bringing out the site's cookie choices, the ad-cookie block and the automatic document search;
  - the single purpose becomes "Show how a website handles the user's data (its terms, privacy policy and observed behavior) and let the user make or change the site's cookie choices";
  - justifications for `contentSettings` (optional) and the page-world consent calls under `scripting`;
  - the release checklist and the dashboard table gain the optional permission.
- **Welcome page.** A step on cookie choices, with the two opt-in toggles.
- **Store screenshots** are regenerated with `scripts/store/capture-store.mjs` once the popup changes (the demo shop gains a banner).

## Review focus

1. A banner whose "refusal" wording is descriptive or a link to another page must never be pressed in automatic mode.
2. Undoing one site must keep every other site's rules: clear plus re-apply.
3. A redirecting home page (apex → www) must still be found through the alternate host, never by following the redirect.
4. A page-world probe on a page that defines a fake `OneTrust` or `Cookiebot` object must not break the popup. Results are re-checked against observed requests.
5. Excluded sites get no automatic refusal and no automatic block.

## What is left to the builder

Exact copy beyond the strings named here (match the existing popup tone), layout details inside the existing area styles, and test fixtures. Each consent-platform call stays in only if the vendor documentation confirms it.
