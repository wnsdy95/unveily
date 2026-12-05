# Clear verdicts — follow-ups

Open items the task and final reviews judged minor and left for later. Each is small; none blocks 0.2.0. Fixed items are not listed.

## Judgments (src/analyzer.js, src/termsRules.js, src/policyText.js)

- "U.S." with periods is not read as a country, so "U.S.-based ad tech companies" misses ad sharing.
- `KEEP_SIGNAL` counts generic "your data/information" as keeping the biometric ("…log you in on your device, which helps keep your information safe" reads high).
- `BROWSER_WORD_AFTER`: a biometric fingerprint listed next to browser information ("We collect your name, fingerprints, browser type…") reads low.
- `DEVICE_SIGN_IN`: "use your fingerprint to unlock the Acme app" reads high (app named instead of "the app").
- Personalised-ads right-to-object reuse: "We may show you personalized ads unless you object to them." reads low.
- Korean joint negation list lacks 공개 / 양도 ("판매하고 공개하지 않습니다" reads high).
- Korean non-personal narrowing guards only 익명 ("…식별할 수 없는 형태로 가공하여 영구 보관합니다" reads high).
- `KO_CARVE_OUT` reads "천재지변 또는 고의·과실" as a carve-out regardless of whose fault.
- `USER_GIVES_NOTICE` deletes a fixed 60 characters after "notify us" and can swallow the company's own notice.
- `EN_WEEKS_OR_MONTHS`: "one month prior to its effective date" is not read as advance notice.
- Arbitration chooser: "Either you or we may elect … binding arbitration" reads high while "Either party may elect" reads low.
- Korean particles after vendor names: glued 등 / 입니다 / 이며 / 만 are not accepted ("카카오등", "카카오입니다").
- Vendors without alias entries (AceCounter, Beusable, FullStory, …) match on their full display name only.

## Behaviour and consent (src/behavior.js, src/content.js)

- Italian/Spanish "usa" ("uses") in a consent link reads as a refusal; the "only" override lets descriptions ("Only cookies that are strictly necessary are set") count as a refusal; `REJECT_PHRASES` substrings match descriptive links ("why only essential cookies are always on"). All err toward a missed `no_reject_option_optin`.
- Saved preferences with no captured toggles count as acceptance.
- Classifier cache keyed by host only (path-scoped custom rules).
- Unknown third-party `cm.` / `sync.` hosts count as cookie-sync ad vendors.
- Consent Mode v2 cookieless pings after a reject count as tracking after reject.
- A CMP that rewrites its consent cookie on every page view never reads as "choice made earlier".
- A flagged cookie record can be dropped by the 120-cookie cap and return unflagged.
- First-party self-hosted CMP iframes are not detected.

## Finding documents (src/documentLinks.js, content.js)

- With no `<footer>`, the second privacy slot can be a same-site news article.
- Pages with more than 20,000 elements after the footer miss the footer links.
- Wrapper classes such as `has-footer` mark every link as in-footer.

## UI (popup, options, welcome)

- Keyboard focus is lost when `#areas` re-renders; `#verdict` aria-live may announce repeatedly.
- `safeDocumentUrl` accepts http (links are already upgraded to https).
- Language-change storage failures are not caught on the welcome and options pages.
- No rendered XSS test with HTML metacharacters in vendor names, titles or URLs (escaping is covered by source checks).
- Colour tokens are duplicated in options.css and welcome.css; the welcome step 1–2 cards have empty space on desktop.

## Tests and tooling

- E2E: the settings-switch recovery reloads and passes with only a `↻` line; flag the run when it fires. The worker-restart recovery paths have not fired in Chrome yet.
- The accuracy ratchet compares exact counts only; removing a judgment entry would not trip it.
- The local corpus (eval-data/) is not available in CI, so the bar is enforced only locally.
