# Clear Verdicts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make unveily's verdicts accurate (separate behavior, privacy-policy and terms judgments; high only for concrete user-hostile findings), make every surface follow the chosen language, and replace the button-wall popup with an answer-first screen.

**Architecture:** Pure judgment modules (`policyText.js`, rewritten rule tables in `analyzer.js`, new `behavior.js`, new `verdict.js`) feed an answer-first popup. The popup finds the site's own privacy policy and terms through links on the page and a background fetch, keeps raw inputs, and re-runs analysis and rendering when the language changes.

**Tech Stack:** Chrome MV3 extension, plain ES modules, `node --test`, puppeteer-core E2E against system Chrome.

**Spec:** `docs/superpowers/specs/2026-12-05-clear-verdicts-design.md`

## Global Constraints

- Local only: nothing observed or analysed leaves the device except the user-triggered fetch of the site's own policy/terms pages (no cookies or credentials, https only).
- Observation stays value-free: no request query values, cookie values, form values or storage values are stored.
- User-facing levels are exactly `low` / `medium` / `high` / `unknown`; Korean words 낮음 / 주의 / 높음 / 판단 보류, English Low / Caution / High / Not enough information.
- Canonical scores where a number is still needed: low 15, medium 50, high 85, unknown null. No score is shown in the UI.
- Every string a user can see goes through `t()` (i18n.js) or `tA()` (analyzer.js) with both `ko` and `en` entries; the existing i18n tests' key-parity check must keep passing.
- Site-operator link: `https://unveily-audit-trial.onrender.com/` (ko) and `https://unveily-audit-trial.onrender.com/?hl=en` (en), settings page footer only, `target="_blank" rel="noopener noreferrer"`, no other parameters.
- Toolbar badge text: low `OK` (#039855), medium `!` (#dc6803), high `!!` (#d92d20), unknown `?` (#667085).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; no model ids in repo files.
- `npm test` and `npm run check` pass after every task; `npm run test:e2e:chrome` passes after Task 9 and at the end.
- Third-party policy texts are never committed. The local corpus lives in `eval-data/` (gitignored); tests use short hand-written sentences.

## Review Focus

1. **Language switch while an analysis or document fetch is still running** → the result that lands must render in the newly chosen language. Test in Task 9.
2. **A site whose footer links to several policies** (main privacy policy, 위치기반서비스 약관, youth policy, cookie policy) → the main privacy policy and the main terms are chosen. Test in Task 7.
3. **Policy link on another registrable domain or behind a redirect** (http→https, trailing slash, `kakao.com/policy/privacy` style) → an http link is read over https; redirects are not followed, same-site or cross-site (ruling R24: following would request every hop, private addresses included, before the final URL could be checked); the fetch reports `REDIRECTED` (and a link to a host outside the page's registrable domain and site family is never fetched: `OTHER_SITE`, ruling R37) and the area says "couldn't read" with an "open it" button. Tests in Task 7.
4. **Policy text longer than `MAX_POLICY_ANALYSIS_CHARS` (120,000)** → analysed up to the limit and the policy area shows a "only the first part was analysed" fact. Test in Task 3.
5. **Service worker restarted between popup open and document fetch** → the popup's fetch fails gracefully, the area shows "couldn't read" with retry, the rest of the verdict still renders. Test in Task 9.

---

### Task 1: Accuracy evaluation harness

**Files:**
- Create: `scripts/eval-accuracy.mjs`, `test/fixtures/probes/model-policy-ko.txt`, `test/fixtures/probes/hostile-policy-en.txt`, `test/fixtures/judgments.json`, `test/fixtures/cookie-judgments.json`, `test/evalAccuracy.test.js`
- Modify: `package.json` (script `"eval:accuracy": "node scripts/eval-accuracy.mjs"`)

**Interfaces:**
- Produces: `export function scoreAgreement(results, judgments) -> { total, exact, tooHigh, tooLow, matrix }` where `results` and `judgments` are `{ [id]: { level } }`; `export async function evaluatePolicyCorpus(corpusDir, judgments) -> { results, agreement, ruleHits }`. CLI: `node scripts/eval-accuracy.mjs [corpusDir=eval-data/corpus]` prints agreement, matrix and rule hit rates; exits 0 even when the bar is missed (it reports, Task 12 enforces).

- [ ] **Step 1:** Copy the two probes from `eval-data/probes/` into `test/fixtures/probes/` (both are hand-written, not third-party text). Copy `eval-data/judgments.json` and `eval-data/cookie-judgments.json` into `test/fixtures/` (ids, levels and one-line reasons only).
- [ ] **Step 2: Write failing tests** in `test/evalAccuracy.test.js`: `scoreAgreement` on `{a:{level:"low"},b:{level:"high"}}` vs judgments `{a:{level:"low"},b:{level:"medium"}}` returns `{ total: 2, exact: 1, tooHigh: 1, tooLow: 0 }` and `matrix.medium.high === 1`; ids missing from results are skipped, not counted.
- [ ] **Step 3:** Run `node --test test/evalAccuracy.test.js` → FAIL (module missing).
- [ ] **Step 4:** Implement. Corpus files are JSON with `id`, `kind`, `extText`, `extTitle` (see `eval-data/corpus/*.json`); call `analyzePolicy(extText, { title: extTitle })`.
- [ ] **Step 5:** Run the test → PASS. Run `npm run eval:accuracy` and record the baseline numbers (expected near 8/50 exact) in the commit message.
- [ ] **Step 6:** Commit `Add an accuracy evaluation harness for policy verdicts`.

### Task 2: Policy text utilities

**Files:**
- Create: `src/policyText.js`, `test/policyText.test.js`
- Modify: `scripts/package-extension.mjs` (`EXTENSION_FILES` gets `src/policyText.js`), `test/packageExtension.test.js` if it pins the count

**Interfaces:**
- Produces:
  - `splitSentences(text: string) -> string[]` (splits on . ? ! 。 다. 요. newlines; keeps Korean sentence endings with the sentence)
  - `isHeadingLike(line: string) -> boolean` (≤ 40 chars without a sentence ending, or numbered/bulleted section titles like `11 행태정보의 처리`, `제5조(개인정보의 제3자 제공)`, `Table of contents` entries)
  - `isNegated(sentence: string) -> boolean`
  - `detectDocumentKind({ title = "", text }) -> "privacy" | "terms" | "unknown"`
  - `hasConcreteRetentionPeriod(text: string) -> boolean`
  - `containsTerm(text: string, term: string) -> boolean` (Korean: the term is not preceded by a Hangul syllable that forms a longer known word, so `청구` does not match inside `열람청구`; Latin: word boundaries)

- [ ] **Step 1: Write failing tests** with these exact cases:
  - `isNegated`: true for `회사는 이용자의 개인정보를 제3자에게 제공하지 않습니다.`, `회사가 … 제3자에게 제공하는 일은 결코 없으므로, 안심하셔도 좋습니다.`, `We do not sell your personal information.`, `We never share your data with advertisers.`; false for `회사는 이용자의 동의를 받아 제3자에게 제공합니다.`, `We may share data with partners.`
  - `isHeadingLike`: true for `14세 미만 아동의 개인정보 처리에 관한 사항`, `11 행태정보의 처리`, `제7조(개인정보의 제3자 제공)`, `Children's Privacy`; false for `회사는 만 14세 미만 아동의 개인정보를 수집하지 않습니다.`
  - `detectDocumentKind`: `{title:"개인정보처리방침"}` → privacy; `{title:"서비스 이용약관"}` → terms; `{title:"Terms of Service"}` → terms; `{title:"", text:"제1조(목적) 이 약관은 …"}` → terms; `{title:"Privacy Policy"}` → privacy.
  - `hasConcreteRetentionPeriod`: true for `회원 탈퇴 후 30일`, `5년간 보관`, `for 3 years`; false for `필요한 기간 동안`, `as long as necessary`.
  - `containsTerm("열람청구권", "청구")` false; `containsTerm("요금 청구", "청구")` true; `containsTerm("블로그 주소", "로그")` false; `containsTerm("접속 로그", "로그")` true.
- [ ] **Step 2:** Run `node --test test/policyText.test.js` → FAIL.
- [ ] **Step 3:** Implement `src/policyText.js` (no imports from other modules; pure).
- [ ] **Step 4:** Run → PASS; `npm test` → all pass.
- [ ] **Step 5:** Commit `Add sentence, heading and negation helpers for policy analysis`.

### Task 3: Privacy-policy rules

**Files:**
- Modify: `src/analyzer.js` (`RISK_RULES`, `scoreRisks`, `riskLevel`, data categories, `analyzePolicy`, `ANALYZER_TEXT` ko/en, `analyzeBehaviorPolicyAlignment` level labels)
- Test: `test/analyzer.test.js` (replace assertions that pin old rule ids), new `test/privacyRules.test.js`

**Interfaces:**
- Consumes: Task 2 helpers.
- Produces: `analyzePolicy(text, { title = "" } = {})` returns the existing shape plus:
  - `kind: "privacy" | "terms"` (from `detectDocumentKind`; Task 4 adds the terms branch, until then terms use privacy rules)
  - `level` in `low|medium|high|unknown`, `score` = canonical 15/50/85/null
  - `risks: [{ id, severity, title, detail, advice, evidence }]` where `evidence` is the single triggering sentence (≤ 240 chars)
  - `positives: [{ id, title }]`
  - `dataCategories: [{ id, label, matched, sensitive: boolean }]` (no effect on level)
  - `truncated: boolean` (input longer than `MAX_POLICY_ANALYSIS_CHARS`)
  - Privacy risk ids: high `sells_data`, `ad_partner_sharing`, `biometric_or_keystroke`, `indefinite_retention`, `change_without_notice`; medium `behavioral_ads`, `affiliate_marketing_sharing`, `retention_vague`, `ai_training`, `sensitive_health_location`.
  - Positive ids: `no_sale`, `no_third_party_provision`, `concrete_retention`, `rights_explained`, `privacy_contact`.
  - `analyzeBehaviorPolicyAlignment` keeps `score` (alignment %) but returns `level: "aligned" | "partial" | "misaligned"` (≥80 / ≥50 / below) with labels 잘 일치 / 일부 일치 / 불일치 and Well aligned / Partly aligned / Not aligned.

- [ ] **Step 1: Write failing tests** in `test/privacyRules.test.js`:
  - `test/fixtures/probes/model-policy-ko.txt` → `level === "low"`, positives include `no_third_party_provision`.
  - `test/fixtures/probes/hostile-policy-en.txt` → `level === "high"`, risks include `sells_data`, `biometric_or_keystroke`, `indefinite_retention`, `change_without_notice`.
  - A Korean policy made of the mandated headings only (`개인정보의 제3자 제공`, `14세 미만 아동의 개인정보 처리에 관한 사항`, `개인정보 처리방침의 변경`, `개인정보의 국외 이전`) plus `회사는 법령에 따라 필요한 경우 수사기관에 개인정보를 제공할 수 있습니다.` → `level === "low"`.
  - `회사는 맞춤형 광고 제공을 위해 행태정보를 수집하며, 이용자는 설정에서 거부할 수 있습니다.` → `behavioral_ads`, level medium.
  - `We may change this policy at any time without notice.` → `change_without_notice`; `We will notify you 30 days before changes take effect.` → no change risk.
  - `We sell personal information to data brokers.` → `sells_data`; `We do not sell your personal information.` → no `sells_data`, positive `no_sale`.
  - `제3자로부터 제공받는 개인정보` heading plus `회사는 제휴사로부터 이용자의 정보를 제공받습니다.` → no sharing risk.
  - Data categories: `열람청구권을 행사할 수 있습니다` does not produce a payment category; `블로그 주소` does not produce a device category.
  - A 130,000-char text → `truncated === true`.
  - Alignment: `analyzeBehaviorPolicyAlignment` with all checks aligned → `level === "aligned"`, `levelLabel` is not the risk label `높음`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Rewrite the rule table and level computation: sentence-level matching with `splitSentences`, skip `isHeadingLike` and `isNegated` sentences, skip "received from" sentences and sharing limited to consent/law; level = high if any high risk, medium if any medium, else low; drop the two-high shortcut and data-category points. Write plain-language `title`/`detail`/`advice` in both languages: what it means for the user and what they can do (not "확인하세요").
- [ ] **Step 4:** Update `test/analyzer.test.js` cases that pin removed ids (`broad_data_sharing`, `children`, `arbitration`, `policy_change`, `liability_limit`, `account_termination`, `security_vague`) to the new behaviour; do not delete coverage of policy detection, section extraction or jurisdiction.
- [ ] **Step 5:** Run `npm test` → PASS. Run `npm run eval:accuracy` and record privacy-document agreement.
- [ ] **Step 6:** Commit `Judge privacy policies by user-hostile practices, not mandated sections`.

### Task 4: Terms rules

**Files:**
- Modify: `src/analyzer.js` (terms rule table, dispatch in `analyzePolicy` by `kind`)
- Test: new `test/termsRules.test.js`

**Interfaces:**
- Consumes: Task 3's `analyzePolicy` shape.
- Produces: for `kind === "terms"`, risk ids high `forced_arbitration`, `company_seat_venue`, `terms_change_without_notice`, `termination_forfeiture`; medium `short_notice_change`, `broad_liability_exclusion`, `perpetual_content_license`, `terms_ai_training`; positive ids `consumer_domicile_court`, `advance_notice`, `refund_rules`, `statutory_liability_only`. Data categories are not computed for terms (empty array).

- [ ] **Step 1: Write failing tests:**
  - `제소 당시의 이용자의 주소에 의하고, 주소가 없는 경우에는 거소를 관할하는 지방법원의 전속관할로 합니다.` → no venue risk, positive `consumer_domicile_court`.
  - `본 약관과 관련된 분쟁은 회사의 본사 소재지를 관할하는 법원을 전속관할로 합니다.` → `company_seat_venue` (high).
  - `You agree to resolve disputes through binding arbitration and waive any right to participate in a class action.` → `forced_arbitration` (high); arbitration without the class waiver → medium-free (no risk) only if it is optional ("you may opt out of arbitration within 30 days") → no high.
  - `회사는 약관을 개정할 경우 적용일자 7일 전부터 공지합니다.` → positive `advance_notice`, no change risk; `We may modify these Terms at any time without notice.` → `terms_change_without_notice`.
  - `회사는 천재지변 또는 이용자의 귀책사유로 인한 손해에 대하여 책임을 지지 않습니다.` → positive `statutory_liability_only`, no liability risk; `회사는 서비스 이용과 관련하여 어떠한 책임도 지지 않습니다.` → `broad_liability_exclusion`.
  - `You grant us a perpetual, irrevocable, worldwide license to use, modify and sell your content.` → `perpetual_content_license`.
  - `detectDocumentKind` routes a `서비스 이용약관` titled text to terms rules (no privacy risk ids in the result).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → PASS; `npm run eval:accuracy` → record terms agreement.
- [ ] **Step 5:** Commit `Judge terms of service on their own scale`.

### Task 5: Behavior judgment

**Files:**
- Create: `src/behavior.js`, `src/siteFamilies.js`, `test/behavior.test.js`
- Modify: `src/i18n.js` (ko/en strings for behavior findings, facts and actions), `scripts/package-extension.mjs`

**Interfaces:**
- Consumes: `classifyVendorHost(host, customRules)` from `vendorRules.js`, `registrableDomain(host)` from `publicSuffixRules.js`.
- Produces:
  - `siteFamilyOf(registrableDomain: string) -> string` (family id; unknown domains map to themselves). Families: naver (naver.com, naver.net, pstatic.net, navercorp.com), kakao (kakao.com, kakaocdn.net, daum.net, daumcdn.net, kakaopay.com), google (google.com, gstatic.com, googleusercontent.com, youtube.com, ytimg.com), guardian (theguardian.com, guim.co.uk), bbc (bbc.com, bbc.co.uk, bbci.co.uk), wikimedia (wikipedia.org, wikimedia.org, wikidata.org), coupang (coupang.com, coupangcdn.com), 11st (11st.co.kr, 011st.com), daangn (daangn.com, karrotmarket.com, kr.karrotmarket.com), musinsa (musinsa.com, msscdn.net), nytimes (nytimes.com, nyt.com), amazon (amazon.com, amazon.co.uk, media-amazon.com, ssl-images-amazon.com).
  - `isConsentFrameworkHost(host) -> string | null` returns the CMP name for hosts of Sourcepoint (`privacy-mgmt.com`, `sp-prod.net`), OneTrust (`cookielaw.org`, `onetrust.com`), Cookiebot (`cookiebot.com`), Didomi (`privacy-center.org`), Quantcast (`quantcast.mgr.consensu.org`), TrustArc (`trustarc.com`).
  - `siteJurisdiction({ pageUrl, pageLanguage, consentFrameworkPresent }) -> "optin" | "kr" | "other"`: `.kr` host or `ko` language → kr; EU/EEA/UK/CH country TLD or `.eu` → optin; any other host with a consent framework present → optin; else other.
  - `analyzeBehavior({ pageUrl, pageLanguage = "", requests = [], cookies = [], consent = {}, customVendorRules = [] }) -> { level, jurisdiction, facts, findings, consent, hygiene }` exactly as the spec's section 2, with finding ids `tracking_after_reject`, `ads_before_choice_optin`, `no_reject_option_optin`, `many_ad_vendors` (≥ 4 ad/sync/replay vendors before any choice), `ad_vendors` (1–3), `session_replay`; `facts = { adVendors, analyticsVendors, replayVendors, otherHosts, firstPartyHosts, cookieCount, trackingCookieCount }` (vendor display names, de-duplicated); `consent = { present, cmp, rejectAvailable, choice: "none" | "accepted" | "rejected" }`; `hygiene` lists Secure/SameSite issues and never changes `level`.

- [ ] **Step 1: Write failing tests** (requests/cookies shaped like `eval-data/cookies/*.json`, values absent):
  - naver.com page with requests to `ssl.pstatic.net`, `cologger.shopping.naver.com` only → level low, no findings, `firstPartyHosts` contains both.
  - Korean shop (`.co.kr`) with Meta Pixel and Kakao Pixel requests, no banner → level medium, finding `ad_vendors` with both names; no `ads_before_choice_optin`.
  - Same requests on a `.de` site with a OneTrust banner, no choice yet → level high, `ads_before_choice_optin`.
  - `.co.uk` site with a consent banner offering accept and settings only → `no_reject_option_optin`.
  - Any site where `consent.choice === "rejected"` and an ad request is timestamped after the choice → `tracking_after_reject`, level high.
  - Five distinct ad vendors before any choice on a `.com` site with no banner → `many_ad_vendors`, high.
  - Hotjar request → `session_replay`, medium.
  - A first-party non-Secure cookie only → level low, `hygiene` non-empty.
  - Requests to `cdn.privacy-mgmt.com` with no DOM banner → `consent.present === true`, `consent.cmp === "Sourcepoint"`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → PASS. Add a `--cookies` mode to `scripts/eval-accuracy.mjs` that runs `analyzeBehavior` over `eval-data/cookies/*.json` against `cookie-judgments.json` and record agreement.
- [ ] **Step 5:** Commit `Judge site behavior on its own, with first-party families and consent regimes`.

### Task 6: Consent frameworks in iframes

**Files:**
- Modify: `src/content.js` (consent detection), `src/popup.js` (`extractTextFallbackFromPage`, the injected fallback that mirrors content.js)
- Test: `test/contentTextPrivacyRuntime.test.js` or a new `test/consentFrames.test.js` using the existing JSDOM-free runtime harness pattern in `test/`

**Interfaces:**
- Produces: the `GET_PAGE_TEXT` response's `consent` gains `cmpFrames: string[]` (CMP names from iframe `src` hosts or ids such as `sp_message_iframe_*`), bounded to 4 entries; `consent.detected` is true when `cmpFrames` is non-empty.

- [ ] **Step 1:** Write a failing test: a document containing `<iframe id="sp_message_iframe_123" src="https://cdn.privacy-mgmt.com/index.html">` yields `consent.cmpFrames` = `["Sourcepoint"]` and `consent.detected === true` from both the content-script path and the popup fallback path.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement using `isConsentFrameworkHost` semantics (duplicate the host list in the injected fallback, since injected functions cannot import; a test asserts both lists are equal). **Step 4:** PASS.
- [ ] **Step 5:** Commit `Recognize consent banners rendered inside iframes`.

### Task 7: Finding and fetching the site's own documents

**Files:**
- Create: `src/documentLinks.js`, `test/documentLinks.test.js`
- Modify: `src/content.js` (`GET_PAGE_TEXT` response), `src/popup.js` (`extractTextFallbackFromPage`), `src/backgroundSecurity.js` (`fetchPolicyDocument` option), `src/background.js` (new message), `test/backgroundSecurity.test.js`, `test/backgroundRuntime.test.js`

**Interfaces:**
- Produces:
  - `rankDocumentLinks(links: {href, text, inFooter}[], pageUrl) -> { privacy: string[], terms: string[] }` (pure; at most 2 per kind; https only, an http link upgraded to https; main documents ranked above 위치기반서비스/location, youth/청소년/아동, cookie-only, marketing, archive/이전 버전 links; same registrable domain ranked above other domains).
  - `GET_PAGE_TEXT` response gains `documentLinks: { privacy: string[], terms: string[] }` and `lang: string` (`document.documentElement.lang`).
  - `fetchPolicyDocument(url, { reportRedirects: true })` never follows a redirect (ruling R24): it uses `redirect: "manual"`, so the browser stops at the first redirect, and rejects with an error whose `code` is `REDIRECTED`; policy monitoring keeps `redirect: "error"`.
  - Background message `{ type: "FETCH_SITE_DOCUMENT", tabId, documentId, url }` from extension pages only (same sender validation as `SAVE_POLICY_SNAPSHOT`) → `{ ok: true, url, finalUrl, title, text, truncated, kind }` or `{ ok: false, code }` with code in `INVALID_URL | STALE_PAGE | REDIRECTED | FETCH_FAILED | TOO_LITTLE_TEXT | NOT_POLICY`. Text is bounded by `boundedFetchedPolicyAnalysisText`; under 400 characters → `TOO_LITTLE_TEXT`. Successful results are cached in memory for 30 minutes keyed by URL.

- [ ] **Step 1: Write failing tests** for `rankDocumentLinks`:
  - Footer links `개인정보처리방침`, `위치기반서비스 이용약관`, `청소년보호정책`, `이용약관` → privacy `[개인정보처리방침 url]`, terms `[이용약관 url]` (location and youth excluded or ranked last).
  - English footer `Privacy Policy`, `Cookie Policy`, `Terms of Service` → privacy first is Privacy Policy; terms is Terms of Service.
  - `http://` links are upgraded to `https://` (ruling R25); a `policy.naver.com` link from `www.naver.com` counts as same site.
  - Links whose text is `이전 개인정보처리방침 보기` rank below the current one.
- [ ] **Step 2:** Tests for `fetchPolicyDocument` with `reportRedirects`: an opaque redirect, a 3xx, and a final URL of `https://www.example.com/privacy` (same site), `https://other.example.net/privacy` or `http://…` for a request to `https://example.com/privacy` all reject with code `REDIRECTED`, and `FETCH_SITE_DOCUMENT` answers `REDIRECTED`; policy monitoring still rejects any redirect with `redirect: "error"`.
- [ ] **Step 3:** Tests for the `FETCH_SITE_DOCUMENT` handler through the existing background runtime harness: non-extension sender → rejected; stale document → `STALE_PAGE`; 120-char body → `TOO_LITTLE_TEXT`; a second call within 30 minutes does not call fetch again.
- [ ] **Step 4:** Run → FAIL. **Step 5:** Implement (content.js collects anchors from `footer`, `[role=contentinfo]` and the last 40 anchors of the body; the popup fallback mirrors it). **Step 6:** `npm test` → PASS.
- [ ] **Step 7:** Commit `Find and fetch the site's own privacy policy and terms`.

### Task 8: Verdict model

**Files:**
- Create: `src/verdict.js`, `test/verdict.test.js`
- Modify: `src/i18n.js` (area names, state messages, action texts), `scripts/package-extension.mjs`

**Interfaces:**
- Consumes: `analyzeBehavior` result (Task 5); `analyzePolicy` results for privacy and terms (Tasks 3–4), or `{ state: "not_found" | "unreadable" | "loading", url? }`; `extractPolicySections` (analyzer.js); `VENDOR_RULES` display and company names (vendorRules.js).
- Produces: `buildVerdict({ behavior, policy, terms, policyText = "" }) -> { overall: { level, areaId, findingId }, areas: [{ id, level, state, facts, findings, positives }], actions: [{ id, params }] }`.
  - Area ids `behavior`, `policy`, `terms`, always in that order.
  - `overall.level` = worst level among areas in state `ready`; `unknown` when none is ready. Ties prefer behavior, then policy, then terms. `findingId` is the first high, else first medium finding of that area.
  - Action ids: `reject_in_banner` (consent present, choice none, any ad vendor), `block_third_party_cookies` (any ad vendor), `turn_off_personalized_ads` (policy risk `behavioral_ads`), `read_terms_clause` (any terms high), `nothing_needed` (overall low).
  - `levelScore(level) -> 15 | 50 | 85 | null`.
  - `buildVerdict` also takes `policyText` (the analysed privacy-policy text, or ""). When the policy area is ready, it adds the fact `{ key: "policyNamesVendors", params: { named, unnamed } }` from `vendorsNamedInPolicy(behavior.facts.adVendors, policyText)` (case-insensitive match on the vendor's display name and its company name from `vendorRules.js`), and a medium policy finding `contacted_ad_vendor_unnamed` only when the policy has a recipients/processors section (`extractPolicySections`) and at least one contacted ad vendor is unnamed.

- [ ] **Step 1: Write failing tests:** behavior with ad vendors `["Meta Pixel", "Kakao Pixel"]` and a policy text naming only `Meta` with a 처리위탁 section → fact `unnamed: ["Kakao Pixel"]` and finding `contacted_ad_vendor_unnamed`; the same policy without any recipients section → the fact but no finding; behavior medium + policy low + terms not_found → overall medium, areaId behavior; all three unknown/not_found → overall unknown; policy high + behavior medium → overall high, areaId policy, findingId the policy's first high; actions for a Korean shop with ad vendors and no banner = `["block_third_party_cookies"]`; overall low → `["nothing_needed"]`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Combine area judgments into one verdict`.

### Task 9: Answer-first popup

**Files:**
- Modify: `src/popup.html`, `src/popup.css`, `src/popup.js`, `src/background.js` (badge mapping at the `level === "low"` branch near line 2514), `scripts/e2e-companion.mjs`, `scripts/smoke-public-sites.mjs`
- Create: `src/popupView.js` (pure render functions), `test/popupView.test.js`
- Test: `test/popup.test.js` (rewrite source-shape assertions for the new structure)

**Interfaces:**
- Consumes: Tasks 5–8.
- Produces:
  - `popupView.js`: `renderVerdict(verdict, { t, tA? }) -> string` (HTML; every dynamic value escaped), `renderArea(area, { t, expanded }) -> string`, `renderMoreMenu({ t, canWatchPolicy, canExport }) -> string`.
  - `popup.html` ids: `siteHost`, `verdict`, `areas`, `actions`, `moreMenuButton`, `moreMenu`, `settingsButton`, `pastePanel`, `policyText`, `status`. Menu items carry `data-action` = `paste | export-markdown | export-json | watch-policy | stop-watching | check-policies | save-baseline | reset-observation | language`.
  - Popup flow on open: read page (`GET_PAGE_TEXT`) and network (`GET_NETWORK_ACTIVITY`); if the page is a policy/terms, use it for that area; otherwise `FETCH_SITE_DOCUMENT` for the first privacy and terms link in parallel (each area shows a loading state until it resolves); compute `analyzeBehavior`, `analyzePolicy` per document, `buildVerdict`; render; set the toolbar badge from `overall.level` via the existing `updateToolbarRiskIndicator` with `score: levelScore(level)`.
  - The popup keeps `lastInputs = { page, network, documents }`; the language select (in the `⋯` menu) calls `setLocalePreference`, then re-runs the analysis functions on `lastInputs` and re-renders. No result text is cached.
  - "Couldn't read" areas show a button that opens the document URL in a new tab.
  - Cookie-only mode, the old mode buttons, `menuToggleButton` and the persisted analysis-mode preference are removed (`analysisModePreference.js` stays only if background still needs it; otherwise delete it and its test).
  - Badge mapping: `low → OK`, `medium → !`, `high → !!`, `unknown → ?` with the Global Constraints colours.

- [ ] **Step 1: Write failing tests** in `test/popupView.test.js` with a stub `t` that returns `key|params`: verdict card shows the overall level key and the headline finding key; each area renders its level and state; a `not_found` area renders the not-found key and no level; `<script>` in a vendor name is escaped; an area marked `unreadable` with a URL renders an open-in-tab button carrying that URL in `data-url`.
- [ ] **Step 2:** Test (Review Focus 1): in `test/popupFallbackRuntime.test.js`'s harness or a new runtime test, switching the language while a `FETCH_SITE_DOCUMENT` promise is pending results in the final render using the new locale's strings.
- [ ] **Step 3:** Test (Review Focus 5): `FETCH_SITE_DOCUMENT` rejecting (worker gone) leaves that area `unreadable` and the verdict still renders from the other areas.
- [ ] **Step 4:** Run → FAIL. **Step 5:** Implement. Keep the existing safety plumbing (`requireCurrentPageContext`, `requestPageTextWithRetry`, generation checks, storage-isolation fallback) unchanged.
- [ ] **Step 6:** Rewrite `test/popup.test.js` assertions to the new ids and behaviour; update `scripts/e2e-companion.mjs` and `scripts/smoke-public-sites.mjs` to the new ids (badge `OK/!/!!/?`, analysis runs on open, tools via `data-action`).
- [ ] **Step 7:** Run `npm test`, `npm run check`, `npm run test:e2e:chrome` → PASS.
- [ ] **Step 8:** Commit `Show the verdict first and move tools into a menu`.

### Task 10: Language on every surface

**Files:**
- Modify: `src/companionOverlay.js`, `src/background.js` (overlay state payload, notifications), `src/policyMonitor.js`, `src/policySnapshots.js`, `src/options.js`, `src/report.js`, `src/vendorRules.js` (category labels via a map, not raw enums)
- Test: `test/companion.test.js`, `test/policyMonitor.test.js`, `test/report.test.js`, `test/options.test.js`, `test/i18n.test.js`

**Interfaces:**
- Produces:
  - Overlay state messages from the background carry `labels: { title, levelText, ariaLabel }` produced by the background's `t()`; `companionOverlay.js` uses them and falls back to its built-in text only when absent.
  - `buildPolicyChangeNotification(snapshot, changeAnalysis, { t, riskTitle })` names risks with `riskTitle(id)` (the analyzer's localized title), never raw ids; removed-section labels are recomputed from section ids at notify time.
  - Baseline snapshots store `labelKey: "snapshotLabelUser"` instead of the localized text; rendering maps the key.
  - `options.js` formats dates with `localeCode()` and maps levels through the level label map.
  - `buildMarkdownReport(payload, { t })` localizes headings and labels.

- [ ] **Step 1: Write failing tests:** with the override `en` and Chrome UI `ko`, the overlay's aria label is English; a notification for added risk `behavioral_ads` contains "personalized" (en) / "맞춤형" (ko) and never the string `behavioral_ads`; Markdown in `ko` has Korean headings; options date string for `en` contains no Hangul.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npm test` → PASS; `npm run test:e2e:chrome` → PASS.
- [ ] **Step 5:** Commit `Follow the chosen language on the badge, notifications, settings and exports`.

### Task 11: Welcome page and plain settings

**Files:**
- Create: `src/welcome.html`, `src/welcome.css`, `src/welcome.js`, `test/welcome.test.js`
- Modify: `src/options.html`, `src/options.css`, `src/options.js`, `src/i18n.js`, `src/background.js` (`chrome.runtime.onInstalled` opens `src/welcome.html` on `reason === "install"` instead of the options page), `scripts/package-extension.mjs`, `test/options.test.js`, `test/manifest.test.js` if it pins packaged files

**Interfaces:**
- Produces:
  - Welcome page: one-line purpose; three steps (pin the icon, click it on any site, read the verdict); badge legend (OK / ! / !! / ?); privacy promise (local only, value-free observation, how to turn it off, the one fetch of the site's own policy/terms pages); language select; button to settings.
  - Settings sections in order: language; 사이트 활동 살펴보기 / Watch site activity (observation toggle, excluded sites); 페이지에 위험도 배지 표시 / Show a risk badge on pages (overlay toggle, off by default, moved here from the popup); watched policies; 고급 / Advanced (custom vendor rules inside `<details>`, collapsed).
  - Footer link `#siteAuditLink` with the Global Constraints URLs, updated on language change.
  - Keep every privacy disclosure the existing tests require, rewritten in plain words; update the tests' expected strings accordingly, keeping their intent (default-on observation disclosed, value-free, local, can be turned off, per-site exclusion).

- [ ] **Step 1: Write failing tests:** onInstalled with `reason: "install"` creates a tab for `src/welcome.html`; `reason: "update"` opens nothing; options footer link `href` is the ko URL by default and `?hl=en` after switching to English, with `rel="noopener noreferrer"`; the overlay toggle exists on the options page and not in `popup.html`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npm test`, `npm run test:e2e:chrome` → PASS.
- [ ] **Step 5:** Commit `Add a welcome page and plain-language settings`.

### Task 12: Accuracy bar and live check

**Files:**
- Modify: `scripts/eval-accuracy.mjs` (add `--assert` that exits 1 below the bar), tuning in `src/analyzer.js` / `src/behavior.js` as needed

- [ ] **Step 1:** Run `npm run eval:accuracy -- --assert` and `npm run eval:accuracy -- --cookies --assert`. Bar: ≥ 75% exact on rated policy/terms documents, ≥ 10 of 13 rated cookie sites, zero too-low on the probes.
- [ ] **Step 2:** If below the bar, adjust rules with a unit test per adjustment (a short hand-written sentence reproducing the miss) until it passes. Do not add site-specific exceptions.
- [ ] **Step 3:** Run `npm run test:live-sites` (public smoke) and inspect three real sites end to end in Chrome (naver.com, a Korean shop, theguardian.com): verdict, areas, language switch both ways.
- [ ] **Step 4:** Commit `Calibrate verdicts against the reviewer set`.

### Task 13: Release 0.2.0

**Files:**
- Modify: `manifest.json` and `package.json` (version 0.2.0), `PRIVACY.md`, `README.md`, `docs/store/README.md` (listing text describes the new flow and the policy fetch; permissions unchanged), `docs/store/*.png` (regenerated 1280×800 screenshots ko/en and promo tiles), `gh-pages` branch `privacy.html`
- Test: `test/documentation.test.js` expectations, `npm run test:package`

- [ ] **Step 1:** Update PRIVACY.md: opening the popup may fetch the site's own privacy policy and terms pages once (no cookies, https, redirects not followed), cached in memory for 30 minutes. Update the listing description and the guide in `docs/store/README.md`.
- [ ] **Step 2:** Regenerate screenshots with the demo shop flow used for 0.1.0 (popup verdict, expanded behavior area, expanded policy area, welcome page).
- [ ] **Step 3:** `npm test`, `npm run check`, `npm run test:package`, `npm run package:extension` → `dist/unveily-0.2.0.zip`.
- [ ] **Step 4:** Commit `Release 0.2.0`; render PRIVACY.md to `gh-pages/privacy.html` with `gh api markdown` and push that branch.
