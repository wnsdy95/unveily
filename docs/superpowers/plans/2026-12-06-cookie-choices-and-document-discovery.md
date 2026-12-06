# Cookie choices, ad-cookie blocking and document discovery — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In 0.2.0, the extension finds a site's privacy policy and terms automatically when the page has no links to them, brings the site's own cookie choices into the popup and applies them, can refuse automatically (opt-in), and can block the observed ad companies' cookies on a site (button, or opt-in automatic).

**Architecture:**
- **Document discovery** is a pure module, `src/documentDiscovery.js`, driven by a new service-worker message. It reuses the existing fetch path and the link ranking.
- **Cookie choices** span two layers:
  - The content script locates and presses banner controls.
  - Packaged page-world functions (`chrome.scripting.executeScript`, `world: "MAIN"`) talk to known consent platforms.
  - The popup renders the options and re-checks the outcome.
- **Ad-cookie blocking** is a background module, `src/cookieBlocks.js`, over `chrome.contentSettings.cookies`. It sits behind an optional permission and keeps its rule list in `chrome.storage.local`.

**Tech Stack:** Chrome MV3 extension, plain ES modules, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-06-cookie-choices-and-document-discovery-design.md`. Read it before starting a task. Section numbers below refer to it.

## Global Constraints

- **Permissions.** No new required permission. Add exactly `"optional_permissions": ["contentSettings"]` to `manifest.json`.
- **Document fetches** stay under rulings R24/R37:
  - https only, no cookies or credentials, `redirect: "manual"` (never followed);
  - only the page's registrable domain or a sister domain (`isSameSiteFamily`);
  - the existing `fetchPolicyDocument` and `createSiteDocumentFetcher` path.
- **Messages.** Every new popup→background type is registered in `ALLOWED_MESSAGE_TYPES` and `POPUP_MESSAGE_TYPES`. It is validated with `hasExactKeys` in `validateRuntimeMessage` (`src/backgroundSecurity.js`) and handled in `handleRuntimeMessage` (`src/background.js`). Settings-page types are allowed from `options.html` only.
- **Page-controlled text** (link text, button labels, HTML) is cut to fixed lengths before matching. No regular expression with nested or overlapping quantifiers (R17).
- **Page-world code** is only functions defined in packaged files and passed as `func`. No strings are evaluated, and no remote code is loaded.
- **UI copy** goes in `src/i18n.js`, in both `ko` and `en`, with key parity.
  - Korean is 해요체, matching the existing popup.
  - Nothing new goes in `_locales` except store strings.
- **Packaging.** Every new file goes into `EXTENSION_FILES` (sorted) in `scripts/package-extension.mjs`. `npm run package:extension && npm run test:package` must pass.
- **Default settings.** `consentAutoReject` false, `cookieBlockAuto` false.
- **Labels.** Option labels shown from a site are cut to 60 characters. The option kinds are exactly `reject_all`, `necessary_only`, `accept_all`.
- **Domain lists.** `PROTECTED_COOKIE_DOMAINS` is exactly the list in spec §4. At most 16 domains per site, and at most 300 sites in `cookieBlockRules`.
- **Discovery budget.** At most 3 home-page fetches and 4 address probes per missing kind. Results, including not-found, are cached per site family for 30 minutes.
- **No model names or ids** in any repo file. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Descriptive refusal text.** A banner whose refusal text is descriptive ("Only cookies that are strictly necessary are set") or whose refusal is an `<a>` to another page is never pressed automatically. Test in Task 4.
2. **Undo keeps other sites.** Undoing one site's block leaves every other site's rules in force. Test in Task 5.
3. **Redirecting home pages.** An apex home page that redirects (REDIRECTED) is still searched via `https://www.<domain>/`. Test in Task 1.
4. **Fake platform objects.** A page defining a fake `OneTrust` (methods that throw, or that are not functions) gives the popup a platform-free result, not an error. Test in Task 3.
5. **Excluded sites.** Excluded sites get neither automatic refusal nor automatic blocking. Tests in Tasks 4 and 6.

---

### Task 1: Document discovery (spec §1)

**Files:**
- Create: `src/documentDiscovery.js`, `test/documentDiscovery.test.js`
- Modify: `src/background.js` (handler), `src/backgroundSecurity.js` (gate), `src/popup.js` (call after page links come back empty), `src/popupView.js` (source line), `src/i18n.js`, `scripts/package-extension.mjs`
- Test: `test/documentDiscovery.test.js`, `test/backgroundSecurity.test.js`, `test/popupRuntime.test.js`

**Interfaces:**
- Consumes:
  - `rankDocumentLinks(links, pageUrl)` → `{ privacy: string[], terms: string[] }` (`src/documentLinks.js`);
  - `createSiteDocumentFetcher` / its `fetch(tabId, documentId, url)`;
  - `fetchPolicyDocument(url, { reportRedirects: true })`;
  - `isSameSiteFamily`, `registrableDomain`, `analyzePolicy`, `detectDocumentKind`.
- Produces:
  - `extractLinkCandidatesFromHtml(html: string, baseUrl: string) -> { href, text, inFooter }[]` (≤ 200);
  - `discoveryCandidates(pageUrl: string, { language }) -> { homes: string[], addresses: { privacy: string[], terms: string[] } }`;
  - `createDocumentDiscovery({ fetchHtml, fetchDocument, now }) -> { discover(pageUrl, kinds, { language }) -> Promise<{ privacy?: { url, via }, terms?: { url, via } }> }`, where `via ∈ "home"|"main_site"|"known_address"`;
  - message `DISCOVER_SITE_DOCUMENTS { tabId, documentId, kinds }` → `{ ok: true, found }` | `{ ok: false, code: "STALE_PAGE"|"INVALID" }`.

- [ ] **Step 1: Write failing tests** in `test/documentDiscovery.test.js`:
  - `extractLinkCandidatesFromHtml('<footer><a href="/privacy">개인정보처리방침</a></footer><a href="/x">x</a>', "https://a.example/")` gives `[{ href: "https://a.example/privacy", text: "개인정보처리방침", inFooter: true }, { href: "https://a.example/x", text: "x", inFooter: false }]`.
  - 5,000 unclosed `<a` tags complete in under 50 ms, with at most 200 results.
  - `discoveryCandidates("https://studio.tripo3d.ai/ko", { language: "ko" }).homes` deep-equals `["https://studio.tripo3d.ai/", "https://tripo3d.ai/", "https://www.tripo3d.ai/"]`. Korean shop-builder paths come before `/privacy` in `addresses.privacy`.
  - `discover` with a stub `fetchHtml`:
    - The home page has no links, the apex rejects with `REDIRECTED`, and `www` has a footer link to `/legal/privacy`. The result is `{ privacy: { url: "https://www.tripo3d.ai/legal/privacy", via: "main_site" } }`. **(Review Focus 3)**
  - Budget: when nothing is found, `fetchHtml` is called ≤ 3 times and `fetchDocument` ≤ 4 times per kind.
  - A second `discover` for the same family within 30 minutes makes no calls. Use the injected `now`.
  - A probe whose document is a privacy policy is not accepted for `terms`.
- [ ] **Step 2: Run** `node --test test/documentDiscovery.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `src/documentDiscovery.js`.**
  - The scanner walks tags by index, like `scanPolicyHtml` in `src/policyMonitor.js`. It is not regex over the whole document. It tracks `<footer>` depth and decodes `&amp;` in hrefs.
  - `discover` stops once all requested kinds are found.
  - Home pages are ranked with `rankDocumentLinks(links, homeUrl)`. Each ranked URL must pass `isSameSiteFamily(pageUrl, url)` and is then confirmed with `fetchDocument`.
  - A found link is accepted only when the fetched document's kind is the requested kind (or empty).
- [ ] **Step 4: Wire the background.**
  - Gate: exact keys `type, tabId, documentId, kinds`. `kinds` is a non-empty subset of `["privacy","terms"]`.
  - Handler: resolve the tab's top document like `FETCH_SITE_DOCUMENT`, run `discover`, and re-check the document is unchanged.
  - Add gate tests next to the `FETCH_SITE_DOCUMENT` ones in `test/backgroundSecurity.test.js`.
- [ ] **Step 5: Wire the popup.**
  - When a kind is `not_found` after the page's links, set it to `{ state: "loading", discovering: true }` and send `DISCOVER_SITE_DOCUMENTS`.
  - For each found URL, call the existing `loadSiteDocument` path with `via` kept on the entry.
  - The area shows `t("documentFoundVia_<via>", { host })`.
  - Not found keeps `not_found` with the extra note key `documentNotFoundSearched`.
  - Add a popupRuntime test: a page with no links gets a found document from the stubbed message, and the area text names the host.
- [ ] **Step 6: Run** `npm test`. Expected: all pass.
- [ ] **Step 7: Commit** `git commit -m "Find a site's privacy policy and terms when the page has no links to them"`.

### Task 2: Consent options in the content script (spec §2, content side)

**Files:**
- Modify: `src/content.js`, `src/i18n.js` (none expected), `test/contentTextPrivacyRuntime.test.js` (or a new `test/contentConsentRuntime.test.js` using the same harness)

**Interfaces:**
- Consumes: `consentChoiceKind(control, context)` (content.js:938), `getConsentSnapshot`, `recordConsentChoice`'s `consentChoice` slot.
- Produces (content messages, accepted only from this extension, top frame):
  - `GET_CONSENT_OPTIONS {}` → `{ ok: true, source: "banner"|"settings_link"|"none", options: [{ id, kind, label }], settingsLink: { id, label } | null, current: "none"|"rejected"|"necessary_only"|"accepted"|"earlier"|"unknown", knownPlatformIds: string[] }`.
  - `APPLY_CONSENT_CHOICE { optionId, kind }` → `{ ok: true, kind }` | `{ ok: false, code: "STALE"|"NOT_FOUND" }`.
  - `OPEN_COOKIE_SETTINGS { linkId }` → `{ ok: true }` | `{ ok: false, code }`.
  - `RECORD_CONSENT_CHOICE { kind, via: "unveily" }` → `{ ok: true }`. Used by the popup after a platform call.
  - `consentChoiceKind` can now return `"necessary_only"` (필수만, 필수 쿠키만, necessary only, essential only, only necessary, accept necessary). `"reject_all"` keeps the rest. The popup fallback injector's copy of the classifier is updated the same way.

- [ ] **Step 1: Write failing tests**, using the content runtime harness with fixture DOMs:
  - A banner with "모두 거절", "필수만 허용" and "모두 동의" gives three options with kinds `reject_all`, `necessary_only`, `accept_all` and the site's labels.
  - A OneTrust banner (`#onetrust-reject-all-handler`, `#onetrust-accept-btn-handler`) gives two options, matched by id.
  - "설정" and "저장" buttons are never options.
  - No banner, plus a footer link "쿠키 설정" (`<button>` or `<a href="#">`), gives `source: "settings_link"`.
  - `APPLY_CONSENT_CHOICE` on a detached element gives `{ ok: false, code: "STALE" }`. On a live one it dispatches one click and sets `current` to `rejected`.
  - `OPEN_COOKIE_SETTINGS` on `<a href="https://other.example/cookies">` gives `{ ok: false, code: "NAVIGATES" }` and does not click.
- [ ] **Step 2: Run** the new test file. Expected: FAIL.
- [ ] **Step 3: Implement in `src/content.js`.**
  - An options locator keeps a `Map<id, WeakRef<Element>>` per page and rebuilds it on each `GET_CONSENT_OPTIONS`. Ids are `opt-<n>`.
  - Labels are cut to 60 characters.
  - Applying records `consentChoice = { kind, at: Date.now(), toggles: [], via: "unveily" }`, the same slot user clicks fill. `necessary_only` maps to `choice: "rejected"` in behavior through `REJECT_CHOICE_KINDS`.
  - Settings-link labels are the spec §2 list, compared compacted.
- [ ] **Step 4: Run** `npm test`. Expected: all pass. That includes `test/popupFallbackRuntime.test.js`, which pins the shared host lists.
- [ ] **Step 5: Commit** `git commit -m "Let the popup read and press a site's own cookie choices"`.

### Task 3: Consent platforms, popup "쿠키 선택" block, no-refusal note (spec §2, §5)

**Files:**
- Create: `src/consentPlatforms.js`, `test/consentPlatforms.test.js`
- Modify: `src/popup.js`, `src/popupView.js`, `src/popup.css`, `src/behavior.js` (`consent.noRefusalOption`), `src/i18n.js`, `scripts/package-extension.mjs`, `test/popupRuntime.test.js`, `test/popupView.test.js`, `test/behavior.test.js`

**Interfaces:**
- Consumes: Task 2's content messages; `chrome.scripting.executeScript`.
- Produces:
  - `probeConsentPlatforms() -> { platform: "onetrust"|"cookiebot"|"didomi"|"usercentrics"|null, canReject: boolean, canAccept: boolean, state: "accepted"|"rejected"|"none"|"unknown" }`. Self-contained, page world, never throws.
  - `applyConsentPlatformChoice(platform: string, kind: "reject_all"|"accept_all") -> { ok: boolean, code?: string }`. Self-contained, page world, never throws.
  - Both are exported so the popup can pass them as `func`.
  - The behavior result gains `consent.noRefusalOption: boolean`.
  - View: `renderConsentChoices(state, { t })` inside the behavior area. Action buttons carry `data-consent-option` / `data-consent-platform` / `data-cookie-settings`.

- [ ] **Step 1: Verify each platform call** against the vendor's public documentation (OneTrust, Cookiebot, Didomi, Usercentrics). Put the doc URL in a comment above each call. A call that cannot be confirmed is dropped from `applyConsentPlatformChoice`, and its banner ids from Task 2 remain the only path.
- [ ] **Step 2: Write failing tests:**
  - `probeConsentPlatforms` run against stub globals:
    - a real-shaped OneTrust gives `platform: "onetrust"`;
    - `window.OneTrust = { RejectAll: 1 }` gives `platform: null`;
    - a getter that throws gives `platform: null` **(Review Focus 4)**.
  - `applyConsentPlatformChoice("didomi","reject_all")` calls `setUserDisagreeToAll` once.
  - Behavior: KR jurisdiction, accept only, gives `noRefusalOption: true` and the level unchanged. Opt-in jurisdiction gives the existing `no_reject_option_optin` and `noRefusalOption: false`.
  - popupRuntime:
    - Options from a stubbed `GET_CONSENT_OPTIONS` render one button each, in the order 모두 거절, 필수만, 모두 허용.
    - Pressing one sends `APPLY_CONSENT_CHOICE`, shows the applied status, and re-runs the analysis after the delay. Use injected timers.
    - A platform present while the banner is hidden still shows options.
    - `source: "none"` with ad companies shows the "no choice screen" text and points to the block action.
- [ ] **Step 3: Run** the tests. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - The popup runs the probe with `world: "MAIN"` on `{ tabId, documentIds: [documentId] }`, in parallel with `GET_CONSENT_OPTIONS`.
  - A platform wins over banner buttons for applying. After a platform call, the popup sends `RECORD_CONSENT_CHOICE`.
  - The re-check runs 4 s after applying, through the existing analysis path.
  - Status keys: `consentApplied_<kind>`, `consentChecking`.
  - The note key is `behaviorFact_noRefusalOption`.
- [ ] **Step 5: Run** `npm test`. Expected: all pass.
- [ ] **Step 6: Commit** `git commit -m "Show the site's cookie choices in the popup and apply them"`.

### Task 4: Automatic refusal (spec §3)

**Files:**
- Modify: `src/content.js`, `src/options.html`, `src/options.js`, `src/welcome.html`, `src/welcome.js`, `src/i18n.js`, `test/options.test.js`, `test/welcome.test.js`, the content runtime test

**Interfaces:**
- Consumes: Task 2's locator; `observationSettings.excludedOrigins`.
- Produces:
  - storage key `consentAutoReject: boolean` (default false);
  - the content script records `{ kind, via: "auto" }`;
  - the popup shows `consentAppliedAuto` when `via === "auto"` (the content snapshot carries `via`).

- [ ] **Step 1: Write failing tests** (content harness, setting on):
  - A banner with "모두 거절" and "모두 동의" gets one click on 모두 거절 after 600 ms (fake timers).
  - A banner with only "필수만 허용" and "동의" gets a click on 필수만.
  - Descriptive text "Only cookies that are strictly necessary are set" with an accept button gets no click **(Review Focus 1)**.
  - A refusal `<a href="https://other.example/reject">` gets no click **(Review Focus 1)**.
  - A container with "구독" or "subscribe" gets no click.
  - An excluded origin gets no click **(Review Focus 5)**.
  - The setting off gets no click.
  - After the user's own accept click, there is no further click.
  - Options page and welcome page: the toggle reads and writes `consentAutoReject`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The content script reads the key at start and on `chrome.storage.onChanged`.
  - It presses at most once per page load.
  - The cookie-wall words and the refusal-element rules are exactly spec §3.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Refuse cookie banners automatically when the user turns it on"`.

### Task 5: Ad-cookie blocking (spec §4, button path)

**Files:**
- Create: `src/cookieBlocks.js`, `test/cookieBlocks.test.js`
- Modify: `manifest.json` (`optional_permissions`), `src/behavior.js` (`adCookieDomains`, `PROTECTED_COOKIE_DOMAINS`), `src/background.js`, `src/backgroundSecurity.js`, `src/verdict.js` (`block_ad_cookies` replaces `block_third_party_cookies` when ad companies were seen), `src/popupView.js` (`ACTION_IDS`, button rendering), `src/popup.js` (click listener on `actionsEl`), `src/i18n.js`, `scripts/package-extension.mjs`, `test/manifest.test.js`, `test/verdict.test.js`, `test/behavior.test.js`, `test/backgroundSecurity.test.js`, `test/popupRuntime.test.js`

**Interfaces:**
- Consumes: the background's observed requests per tab (the source of `GET_NETWORK_ACTIVITY`), `registrableDomain`, `siteFamilyOf`.
- Produces:
  - `adCookieDomains({ pageUrl, requests, customVendorRules }) -> string[]` (behavior.js, pure);
  - `createCookieBlocks({ contentSettings, storage, permissions }) -> { block(site, domains, via), unblock(site), unblockAll(), list(), stateFor(site), reapplyAll() }`;
  - storage key `cookieBlockRules` (spec §4 shape);
  - messages `BLOCK_AD_COOKIES`, `UNBLOCK_AD_COOKIES`, `GET_COOKIE_BLOCK_STATE`, with shapes exactly as in spec §4.

- [ ] **Step 1: Write failing tests:**
  - `adCookieDomains` with requests to `connect.facebook.net`, `www.facebook.com/tr`, `static.criteo.net`, `www.google.com/pagead`, `stats.g.doubleclick.net` and the page's own CDN on `shop.example` gives `["facebook.net","facebook.com","criteo.net","doubleclick.net"]` in first-seen order. `google.com` is protected and the site family is excluded.
  - `block("shop.example", ["criteo.net"], "button")` calls `cookies.set` with `{ primaryPattern: "*://*.criteo.net/*", secondaryPattern: "*://*.shop.example/*", setting: "block" }`.
  - Two sites blocked, then `unblock("a.example")`: `clear({})` is called once, then a `set` for every b.example domain, and the stored rules hold only b.example **(Review Focus 2)**.
  - The 301st site evicts the oldest.
  - `permissions.onRemoved` with `contentSettings` clears `cookieBlockRules`.
  - The gate accepts `BLOCK_AD_COOKIES { type, tabId, documentId }` and rejects extra keys.
  - Manifest: `optional_permissions` deep-equals `["contentSettings"]`, and `permissions` is unchanged.
  - Verdict: with ad vendors, the actions include `block_ad_cookies` and not `block_third_party_cookies`.
  - popupRuntime:
    - Clicking the action calls `chrome.permissions.request({ permissions: ["contentSettings"] })`, then sends `BLOCK_AD_COOKIES`, and shows the blocked state with the 되돌리기 button.
    - A refused permission shows `cookieBlockNeedsPermission`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The popup asks `GET_COOKIE_BLOCK_STATE` on open.
  - The blocked copy states that requests themselves are not blocked: key `cookieBlockActive`.
  - Update `docs/store/README.md` permission text so that `contentSettings` appears in backticks (documentation test).
- [ ] **Step 4: Run** `npm test`. Expected: all pass. Then run `npm run package:extension && npm run test:package`.
- [ ] **Step 5: Commit** `git commit -m "Block the observed ad companies' cookies on a site at the user's request"`.

### Task 6: Automatic blocking and the settings section (spec §4 automatic, settings page)

**Files:**
- Modify: `src/background.js`, `src/options.html`, `src/options.js`, `src/options.css`, `src/backgroundSecurity.js` (`LIST_COOKIE_BLOCKS`, options page only), `src/i18n.js`, `test/options.test.js`, `test/backgroundRuntime.test.js`

**Interfaces:**
- Consumes: Task 5's `createCookieBlocks`; `webNavigation.onCompleted`; `observationSettings.excludedOrigins`.
- Produces:
  - storage key `cookieBlockAuto: boolean` (default false);
  - message `LIST_COOKIE_BLOCKS {}` → `{ ok, sites: [{ site, count, via, at }] }`;
  - a settings section "쿠키 선택과 차단" with both toggles (the `consentAutoReject` toggle moves here from Task 4 if Task 4 placed it elsewhere), the blocked-site list, per-site remove and "모두 해제".

- [ ] **Step 1: Write failing tests:**
  - Background, fake timers:
    - With `cookieBlockAuto` on and the permission granted, a top-frame `onCompleted` for a tab with ad requests leads, 5 s later, to `block(site, domains, "auto")`.
    - The permission missing gives no call.
    - An excluded origin gives no call **(Review Focus 5)**.
    - The setting off gives no call.
  - Options: the list renders one row per site, remove sends `UNBLOCK_AD_COOKIES`, and "모두 해제" calls `unblockAll`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Merge each automatic block into the site's existing domains, keeping its `via` as "button" if the user set it.
- [ ] **Step 4: Run** `npm test`. Expected: all pass, including the background coverage floor (`scripts/check-background-coverage.mjs`).
- [ ] **Step 5: Commit** `git commit -m "Block ad cookies automatically when turned on, and list blocked sites in settings"`.

### Task 7: Privacy policy, store kit, welcome page, screenshots (spec §6)

**Files:**
- Modify: `PRIVACY.md`, `docs/store/README.md`, `src/welcome.html` / `src/welcome.js` / `src/i18n.js` (cookie-choices step), `scripts/store/capture-store.mjs` (demo shop banner, popup shots), `docs/store/*.png`, `test/documentation.test.js` if it pins text, `test/welcome.test.js`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - updated descriptions (ko/en);
  - the single purpose sentence exactly as in spec §6;
  - justifications for `contentSettings` (optional) and the page-world consent calls under `scripting`;
  - the privacy-practices data-usage note (unchanged categories);
  - regenerated screenshots, where shot 1 shows the cookie-choice block.

- [ ] **Step 1: Update `PRIVACY.md`** with the three spec §6 points, and bump its date.
- [ ] **Step 2: Update `docs/store/README.md`:**
  - descriptions;
  - single purpose;
  - permission table rows for `contentSettings` (optional) and the `scripting` justification;
  - the 0.2.0 dashboard table and release checklist: optional permission added, and existing users still update silently because optional permissions do not prompt.
- [ ] **Step 3: Update the welcome page:** a cookie-choices step with both toggles (default off). Add a welcome test for the toggles.
- [ ] **Step 4: Regenerate the screenshots.** Give the demo shop a banner with 모두 거절 / 필수만 / 모두 동의, then run `node scripts/store/capture-store.mjs`. Check sizes with `sips` (1280×800 and 440×280, no alpha).
- [ ] **Step 5: Run** `npm test`, then `npm run package:extension && npm run test:package`. Expected: all pass.
- [ ] **Step 6: Commit** `git commit -m "Describe cookie choices, ad-cookie blocking and document discovery in the privacy policy and store kit"`.
