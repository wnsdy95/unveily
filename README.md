# unveily

[![CI](https://github.com/wnsdy95/unveily/actions/workflows/ci.yml/badge.svg)](https://github.com/wnsdy95/unveily/actions/workflows/ci.yml)

Chrome extension that gives one clear answer about a website: low, caution, high or not enough information. The answer combines what the site does (requests, cookies and its consent choice), what its privacy policy says, and what its terms say.

## Why this exists

We live inside countless websites and online services through everyday web browsing.

Most users cannot realistically read every terms page, privacy policy, cookie banner, and data-processing notice before using a service. At the same time, many websites collect, infer, or share information in ways that are difficult to notice. In some cases, the actual behavior of a website does not match what its written terms or privacy policy appear to promise.

That mismatch matters. When a site sends data before meaningful consent, hides rejection options, or behaves differently from its own documents, users can unknowingly provide information they never clearly agreed to share.

unveily exists to make those risks visible. It is built for the rights and privacy of everyday internet users: to help people understand what a site says, what it appears to do, and where they should be careful.

## Development status

unveily is under active development. The current codebase is a working prototype, but not every behavior is smooth, complete, or production-ready yet. Some pages will analyze well; others may fail because of browser restrictions, dynamic rendering, consent-manager complexity, or extraction limits.

For user security and privacy, unveily is built as a local-only Chrome extension without an analysis backend. Analysis runs in the browser. The extension observes HTTP and HTTPS activity across enabled sites so it can compare policy claims with behavior, but observations are minimized, bounded, separated by top-level navigation, and not sent to a remote service. The one thing it fetches on its own is the site's own privacy policy and terms pages when you open the popup (see [PRIVACY.md](PRIVACY.md)).

Version 0.2.0 replaced the earlier page-or-cookie analysis modes and numeric risk scores with the verdict-first popup described below.

## What it does

**The popup opens straight to a verdict** (low, caution, high or not enough information) with three areas to open: what the site does, its privacy policy and its terms. No number is shown. Everything follows the language chosen in unveily (automatic, 한국어 or English), except Chrome's own extensions page. Tools (paste text, export, watch a policy, save a baseline, reset, language) sit in a ⋯ menu. Settings and a welcome page (opened once, on install) explain what unveily looks at and let you turn it off or leave sites out.

- **Finds the site's own documents.** When the popup opens on a page, unveily finds that site's privacy policy and terms links on the page and the background worker fetches each once, but only from the page's own domain or a listed sister domain (a link to any other host is shown as "this document is on another site" with a button to open it yourself): https only (http links are upgraded), no cookies or credentials, `cache: "no-store"`, redirects not followed (the area then offers to open the page in a tab), kept in memory for 30 minutes and bounded in time and size. Nothing else leaves the device. If the current page is itself the policy or terms, it is read directly.
- **Reads each document on its own scale.** The privacy-policy area is high when the policy sells personal data or shares it with data brokers, shares it with advertisers for their own ads, collects biometric data or keystrokes, keeps data indefinitely, or may change without notice; it is caution for personalized ads or profiling, marketing shared with affiliates or partners, retention described only as "as long as necessary", training AI on your data, or health or precise location data used for non-essential purposes. Sections the law requires a policy to have (sharing with other companies, children, retention, overseas transfer) are not counted as risks, and the kinds of data it collects are listed as facts. The terms area is judged on its own scale: high for binding arbitration with a class-action waiver, an exclusive court at the company's seat, changes without notice, or termination that forfeits paid content or balances; caution for changes with less than 7 days' notice, a blanket liability exclusion, a perpetual licence to your content beyond running the service, or training AI on your content. Good points (no sale of data, concrete retention periods, rights explained, a court where you live, advance notice of changes, refund rules) are shown too. Text longer than 120,000 characters is analyzed up to that limit and the area says so.
- **Judges what the site does.** Observes bounded request and cookie metadata across HTTP and HTTPS sites while the extension is enabled, classifies third-party companies with a bundled local vendor list and a pinned offline Public Suffix List, tells a site's own first-party companies apart, and compares requests and cookies with the visible consent banner and the choice made before and after it. Cookie records carry a boolean `changedThisSession` flag, and known consent-cookie names (`euconsent-v2`, `OptanonAlertBoxClosed`, `CookieConsent`, `didomi_token`, `notice_preferences`, `notice_gdpr_prefs`) are kept by name, never by value, so a choice made on an earlier visit is recognized.
- **Combines the three areas into one verdict.** When a document can't be read, its area says so and the verdict says it is based on less.
- **Applies jurisdiction signals.** Korea, US and GDPR/EU rules are chosen from the page's own language and domain.
- Applies a bounded per-tab burst/rate allowance before parsing subresource metadata, resets it for each distinct top-level request without repeatedly refilling redirect stages, and rejects raw network URLs over 16 KiB during request-metadata sanitization and document fingerprinting; main-frame boundaries remain exempt from rate sampling.
- Provides a global passive-observation pause and a validated exact-origin exclusion list of up to 100 sites in settings; invalid or over-limit input is rejected instead of silently broadened or truncated.
- Samples a bounded amount of visible text outside form controls and editable/user-input subtrees locally to identify policy-like pages; only then sends a larger bounded excerpt to the extension service worker. That text is not added to observation history or sent to a remote service. Reading the current page's policy uses the same input-area exclusion.
- Suspends automatic policy/consent DOM work when a tab becomes hidden by clearing its scan timers and disconnecting its mutation observers, then reconnects and rescans when the tab is visible again. Prerendered documents wait for trusted browser activation, and BFCache documents stop DOM work before freezing and reload the current pause/exclusion setting before resuming. Bounded value-free request/cookie metadata observation remains active in the background so behavior comparison is not broken; prerender activity before activation is not attributed to a user-visible visit.
- Supports pasted text when the current page cannot be read.
- Uses user-defined vendor rules stored only in `chrome.storage.local`, added in settings under Advanced.
- Exports the latest verdict, with its areas and findings, as local Markdown or JSON files after reducing the page and document addresses to a redacted route/host and aggregating form, storage, consent-label, and request-field identifiers.
- Saves explicitly selected HTTPS policy-URL snapshots in `chrome.storage.local` using the same bounded fetch/extraction pipeline used for later comparisons, and saves an observation baseline so activity after a consent choice can be compared separately.
- Best-effort automatically checks each saved HTTPS policy URL at most once every six hours in the background, records coarse per-URL check health, and sends deduplicated Chrome notifications for important changes. A user-triggered “Check changes” run may contact a URL sooner. The worker recreates a missing check alarm when it starts, but Chrome can delay an alarm while the browser or device sleeps.
- Shows the level on the Chrome toolbar, in one place at a time. By default the toolbar icon is the unveily mascot for the tab's level, with the level's own face and mark drawn in (a smile and green ✓ for low, a surprised face and yellow ! for caution, a flustered face and red ! for high, a grey ? for not enough information; no mark while a page is being read); it plays a one-second animation when the level changes on the tab in front, unless the system asks for reduced motion. While the on-page badge is on for a page, the toolbar instead shows the unveily logo with the badge mark OK (low), ! (caution), !! (high), ? (not enough information). A tab nobody has judged keeps the plain icon. The toolbar badge or mascot is the authoritative signal. An on-page badge, off by default and switched on in settings, shows the mascot with the same corner mark (none for not enough information) in a display-only element in eligible website DOM; its picture comes from the service worker as a data URL, so no extension file is exposed to websites (there are no web-accessible resources). Because that badge host belongs to the analyzed page's DOM, the page can detect, remove, hide, cover, or spoof it; users should verify any consequential reading against the toolbar badge.
- Links site operators from the settings footer to a self-serve audit of their own site (no tracking parameters).

unveily is rule-based by design. It is useful for fast triage, but it is not legal advice or a complete security audit.

## Not implemented or still incomplete

- Policy and terms discovery is link-based. It works best when the site links its own privacy policy and terms from the page (usually the footer); a site that hides them, serves them behind a redirect or needs a login is reported as "couldn't read" for that area, and the verdict says it rests on less.
- Add a guided consent test flow that walks the user through baseline capture, rejecting optional cookies, browsing, and comparing post-rejection tracking.
- Expand automated real-browser coverage beyond the current baseline. Permissions, privacy sentinels, consent/cookie behavior, alarms and sleep, policy monitoring, exports, and browser-frame accessibility still require the separate Chrome 140+ manual matrix.
- Add stronger vendor and tracker classification. The current bundled ruleset is intentionally small and local.
- Add clearer per-site history and comparison views beyond the current saved snapshot and change detection flow.
- Prepare the Chrome Web Store listing, review assets, and submission record. The repository creates a reproducible allowlisted ZIP and the listing text is in [docs/store/README.md](docs/store/README.md), but it is not yet a reviewed or published store release.

## Limitations

- Rule-based analysis can miss subtle legal language, unusual page structures, or context that requires legal interpretation.
- The extension is not legal advice, compliance certification, or a full security audit.
- The extension intentionally avoids reading form values, cookie values, localStorage values, and sessionStorage values. This protects users, but it also means analysis is based on metadata and visible text rather than full payload contents.
- Network analysis is limited by Chrome extension APIs, browser permissions, request visibility, and the page lifecycle.
- On unusually high-volume pages, subresource activity above the abuse-rate allowance is sampled out, and oversized network URLs are ignored, so the report is intentionally not a complete traffic log.
- The extension observes request metadata and field names, not full payload values. It may miss sensitive data that is encoded, bundled, encrypted, renamed, or sent through an opaque SDK.
- The extension does not request Chrome's `webRequest` request-body view. Form values and raw upload bytes therefore are not delivered to the service worker; POST/PUT/PATCH methods and value-free visible form metadata still support behavior comparison.
- Consent analysis can identify visible banners, buttons, toggles, and observed tracking behavior, but it cannot guarantee that every hidden consent path or third-party script behavior has been captured.
- The extension does not automatically click cookie rejection controls. Judging consent depends on the banner and cookies it can see, and on a choice you made earlier being recognized from known consent-cookie names.
- Jurisdiction detection is best-effort. The page's language and domain can be incomplete or misleading.
- The site's own privacy policy and terms are read only from the page's own domain or a listed sister domain (otherwise the area offers to open the page yourself), only over https, without cookies, and never through a redirect. A public hostname that resolves to a private address (for example via a wildcard DNS service such as nip.io) is not recognized by hostname checks alone; redirects are never followed and HTTPS certificate validation still applies. Policy-change monitoring only works for HTTPS policy URLs that have been saved and can be fetched by the extension. HTTP pages can still be observed and analyzed, but cannot become automatic remote-fetch targets.
- Dynamic pages, iframes, closed shadow DOM, anti-bot protections, or heavily scripted consent managers may reduce extraction quality.
- Restricted pages such as Chrome internal pages, extension pages, some browser-controlled pages, and pages with strict access limitations cannot be analyzed.
- The verdict reflects what unveily could read and observe when the popup opened: a document that could not be fetched (a redirect, a login wall, a blocked or script-rendered page) is not judged, and "not enough information" never means safe. The on-page badge is display-only and tamperable by the website, so only the toolbar badge is authoritative.
- Background policy checks can fail when a saved policy URL requires authentication, redirects instead of serving the final canonical URL, blocks extension fetches, uses heavy client-side rendering, or changes content based on region. The options page shows bounded last-attempt/success and categorical failure state rather than response bodies.
- Automatic policy checks are best-effort. They use a recreated six-hour Chrome alarm and enforce the interval independently from each URL's last attempt (or baseline capture when it has never been checked), but sleep, browser scheduling, network delays, or Manifest V3 worker termination can delay or interrupt a run. Explicit “Check changes” requests bypass that automatic interval.
- Each automatic policy request uses `cache: "no-store"` and no credentials. The destination server still receives the requested policy URL and ordinary connection metadata such as the user's IP address, user-agent headers, and request time. Up to 50 saved policy URLs are eligible for each run.
- Local-first storage keeps user data on the device, but it also means there is no server-side account sync, shared database, or managed policy corpus.
- `chrome.storage.local` is browser-profile storage, not an encrypted vault. Anyone with sufficient access to the profile or extension DevTools may be able to inspect saved settings, policy URLs, and policy excerpts.
- The one-hour observation inactivity limit is a logical expiry. A one-shot cleanup alarm and the next observation access both enforce it, but browser sleep can delay physical removal from `chrome.storage.session`.

## Privacy model

unveily is local-first. It does not send analyzed page text, policy text, cookies, storage keys, or browsing activity to a remote analysis service. The only requests it makes on its own go to the site you are looking at or its listed sister domains (its own privacy policy and terms pages, fetched once when you open the popup) and to policy pages you chose to watch; none carry cookies or credentials. Always-on observation is required for behavior comparison, so ordinary observation records are minimized to bounded metadata, omit URL credentials/query values/fragments, replace dynamic cookie-name and field-key identifiers with category placeholders, avoid retaining request or cookie values, rotate on document/SPA navigation, and disable incognito access. Known tracking-cookie families keep only a static family marker; their dynamic suffixes are removed. Unpartitioned cookie changes can update state but are not treated as causal pre/post-consent timing evidence. Safely attributed partitioned changes retain bounded first/last set-or-update evidence separately from deletion time: deletion alone is not post-consent tracking, while real updates on both sides of a consent choice can be reported in both evidence buckets without double-counting the cookie identity total. Document/query and exact cookie-name/path identity fingerprints are kept transient rather than persisted, and identities that cannot be reconstructed safely are rebuilt from current browser inventory after worker recovery. Explicitly saved HTTPS policy URLs retain their pathname and only validated locale/version query parameters; unknown semantic parameters fail closed instead of being silently removed. Those explicitly enabled monitoring requests contact the policy host directly on a best-effort automatic schedule of at most once per URL every six hours and are not anonymous, even though credentials and observed-page data are omitted; an explicit “Check changes” action may contact them sooner. See [PRIVACY.md](PRIVACY.md) for the full data handling model.

## Run locally

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Click Load unpacked.
4. Select this project folder.
5. The welcome page opens on first install. Open any website and click the extension icon to see its verdict.

Chrome 140 or newer is required. The extension relies on partitioned-cookie metadata and Chrome 140's ability to restrict `chrome.storage.local` to trusted extension contexts before any persisted state is read.

## Check locally

```bash
npm ci
npm test
npm run check
npm run package:extension
npm run test:package
npm run test:e2e:chrome
```

The syntax check covers both extension modules in `src/` and repository maintenance or CI scripts in `scripts/`. `npm run package:extension` creates `dist/unveily-<version>.zip` from an explicit runtime-file allowlist with fixed ZIP metadata; `npm run test:package` verifies its paths, checksums, content, manifest/import references, and byte-for-byte reproducibility. Dependencies, tests, repository scripts, reports, and local files are excluded.

`npm test` is the fast Node suite with Chrome API mocks. `npm run test:e2e:chrome` launches a real Chrome 140+ installation, loads the unpacked extension in a clean temporary profile, and uses controlled localhost fixtures to verify the companion-overlay path, including explicit enablement, hidden-tab DOM idling/resume while value-free request observation continues, the verdict-first popup against a controlled site (its three areas and ⋯ menu), the toolbar badge marks and the switch between the toolbar mascot (no badge text) and the logo (OK, !, !!, ?) when the page badge is turned on or off, the on-page mascot's level mark and its picture, worker restart and reconnection, stale-document rejection, and document isolation. Set `E2E_CHROME_PATH` when Chrome is installed outside the detected platform paths; CI runs the same command headlessly.

### Optional manual public-site smoke

`npm run test:live-sites -- --live --all` is a manual-only, opt-in smoke check against the repository's fixed list of public HTTPS pages. Both the explicit `--live` flag and exactly one scope (`--all` or `--only=<target-id,...>`) are required; otherwise the command fails closed. It also refuses to run when `CI` or `GITHUB_ACTIONS` is set, and it must never be added to CI, release gates, or the routine command block above. Public pages change independently of this project, so run the check sparingly, follow each site's terms, and treat blocked or changed pages as observations rather than deterministic product failures. Use `--headed` to watch the run or run `npm run test:live-sites -- --live --only=naver-privacy,example-ordinary` to limit it to named targets.

Run `npm run test:live-sites:safety` first. It contacts only a temporary `127.0.0.1` fixture and behaviorally checks the harness's GET interceptor plus its service-worker, worker, beacon, event-stream, WebSocket, scripted-form, new-target, and cleanup guards. A live run stops if that preflight fails.

The smoke check visits one unauthenticated page at a time and performs no public-site clicks, scrolling, text input, form submission, login, purchase, or consent choice. On the instrumented public page and its frames, non-GET and non-HTTPS HTTP requests, streaming transports, IP literals, single-label or common special-use/local hosts, and unexpected top-level origins are blocked. Downloads are denied; browser-level WebSocket/FTP/file URL blocking is also enabled. Before site script runs, the harness disables service-worker registration, dedicated/shared workers, WebSocket, EventSource, WebTransport, WebRTC, beacon, popups, scripted form submission, and scripted link/click activation. This deliberately reduced runtime can break hydration or other site behavior, which is reported as `inconclusive` rather than an extension failure. These controls are defense in depth around the Puppeteer-managed page, not an OS-level network sandbox: Chrome features outside that target boundary and public DNS names that resolve to private addresses are not independently proven safe. Normal HTTPS third-party GET subresources can still load, and servers can log requests or set cookies.

One clean temporary profile is shared by the selected targets to test navigation persistence, so cookies, cache, and third-party state can carry between targets inside that run. Cleanup is attempted after every run and every failure is recorded in `cleanupErrors`; if that array is non-empty, identify that run's `unveily-public-smoke-*` directory under the OS temporary directory before removing only that profile. Every target must retain an exact reviewed final-document fingerprint (origin, path, and query; fragments are ignored because they do not select a different HTTP document) and a target-specific in-memory content marker before extension assertions count; changed, redirected, bot-challenge, or partially rendered pages are `inconclusive`. The two-target-or-larger scope also verifies that the verdict follows the page in front of it, popup reopening, and worker restart.

The script writes only a coarse local report to `reports/public-site-smoke/*.local.json`, which Git ignores. It stores target IDs, origins, booleans, counters, and `pass`/`warn`/`inconclusive`/`fail` outcomes—not paths, query strings, raw page text, cookie values, or raw request URLs. Review the local report before sharing it and delete it locally when it is no longer needed.

Complete [MANUAL_TESTING.md](MANUAL_TESTING.md) before a release for the security, privacy, browser-frame, and lifecycle behaviors that are not automated by this focused E2E baseline.

## Contributing and security

- See [CONTRIBUTING.md](CONTRIBUTING.md) for local development and pull request expectations.
- See [SECURITY.md](SECURITY.md) for vulnerability reporting and security expectations.
- See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for contributor behavior standards.

## Project structure

- `manifest.json`: Chrome Manifest V3 config.
- `src/analyzer.js`: Rule-based policy analysis (privacy-policy risk rules, collected data, retention, sharing), the choice of rule set for a document, and the observation-snapshot comparison.
- `src/termsRules.js`: The terms-of-service rules and good points.
- `src/ruleMatching.js`: Sentence and rule matching shared by the privacy-policy and terms rules.
- `src/analyzerText.js`: The analyzer's Korean and English words.
- `src/policyText.js`: Sentence and clause splitting, negation, document-kind detection shared by the analyzer and the document fetch.
- `src/behavior.js`, `src/siteFamilies.js`: Judges what the site does from requests, cookies and the consent choice, with first-party company families and consent regimes.
- `src/verdict.js`: Combines the behavior, privacy policy and terms areas into one level.
- `src/documentLinks.js`: Ranks the page's links to pick the site's own privacy policy and terms.
- `src/siteDocuments.js`: Fetches those documents in the service worker (https only, no credentials, no redirects, 30-minute in-memory cache).
- `src/background.js`: Records bounded navigation-scoped network/cookie metadata, restores short-lived session state, runs hardened policy-change checks, opens the welcome page on install, publishes the toolbar icon (mascot, or logo with badge marks) and on-page badge state, and answers the on-page badge's picture requests.
- `src/toolbarIcon.js`: Pure toolbar-icon logic: the logo/mascot/default decision per tab, the frame paths, and the one-second frame player (active tab only, one timer per tab, cancelled on a new level, navigation or tab close).
- `src/mascotImages.js`: Reads the on-page badge's packaged mascot pictures once and hands them out as `data:image/webp` URLs.
- `src/motionPreference.js`: Lets the popup, settings and welcome pages record the system's reduced-motion setting for the service worker.
- `src/brand/`: The logo (SVG), the toolbar frames, the popup sprites and the page pictures; `scripts/brand/README.md` explains how they are made.
- `src/backgroundSecurity.js`: Minimizes request/cookie records, validates runtime messages and document-bound badge senders, verifies document identity, and enforces policy-fetch limits.
- `src/observationSettings.js`: Normalizes the global observation switch and exact-origin exclusions.
- `src/runtimeLimits.js`: Enforces bounded per-tab request bursts and indexed cookie-change queue limits before observation work expands.
- `src/domWorkLimits.js`: Provides per-scan node, computed-style, and elapsed-time budgets plus shared DOM caches for content-script traversal.
- `src/content.js`: Extracts readable page text, document links, visible form metadata, storage keys, consent UI controls, and language signals; the on-page badge is isolated in its own content-script module.
- `src/popup.html`, `src/popup.js`, `src/popupView.js`, `src/popup.css`: Verdict-first toolbar popup; `popupView.js` holds the pure render functions.
- `src/welcome.html`, `src/welcome.js`, `src/welcome.css`: The page opened once on install.
- `src/companionOverlay.js`, `src/companionOverlayRuntime.js`, `src/companionRuntime.js`, `src/companionSettings.js`: Opt-in display-only on-page badge (the "companion overlay"), bounded document-targeted delivery with restart-safe generations, and minimized state and preference normalization.
- `src/options.html`, `src/options.js`, `src/options.css`: Settings page: language, watching and exclusions, the on-page badge switch, watched documents, Advanced custom vendor rules, and the site-operator footer link.
- `src/vendorRules.js`: Local built-in vendor rules for analytics, ads, payment, support, infrastructure, auth, and security services.
- `src/customRulesStorage.js`: Local storage helpers for custom vendor rules.
- `src/report.js`: Local Markdown/JSON export of the verdict and its areas, with download helpers.
- `src/policySnapshots.js`: Per-policy-URL local snapshot creation, bounded storage, migration, comparison, and categorical check-health state.
- `src/policyMonitor.js`: Background policy fetch text extraction, notification filtering, and dedupe helpers.
- `src/publicSuffixRules.js`: Generated, pinned offline ICANN+PRIVATE Public Suffix List and registrable-domain resolver.
- `src/i18n.js` and `_locales/`: Popup/options/report UI localization.
- `test/`: Node test suite with Chrome API mocks for analyzer behavior, popup, welcome and settings wiring, reports, policy snapshots, notifications, i18n, and toolbar risk state.
- `scripts/e2e-companion.mjs`: Real Chrome 140+ popup, badge and worker-restart E2E using a clean temporary profile and controlled localhost fixtures.
- `MANUAL_TESTING.md`: Remaining Chrome 140+ human release checklist for permissions, observation, navigation, cookies, worker recovery, monitoring, browser-frame UI, and report redaction.

## Design constraints

- Keep analysis local-first and disclose that passive behavior observation covers HTTP/HTTPS sites while it is enabled.
- Keep captured network/cookie metadata bounded, value-free, short-lived, and isolated by top-level navigation.
- Never retain full request URLs, query values, cookie values, form values, browser-storage values, or persistent low-entropy URL/path fingerprints; do not request request-body data; only bounded route shapes, query keys, value-free page-form metadata, and storage key names are eligible analysis inputs.
- Require explicit consent and documentation before adding any remote analysis path.
- Treat new Chrome permissions as user-visible product and security changes.
- Keep the toolbar badge authoritative: the opt-in display-only overlay is hosted in website DOM, so a page can detect, remove, hide, cover, or spoof it.
- Show levels, never numbers: users see low, caution, high or not enough information, in the language chosen in unveily.
- The only requests the extension makes on its own are the site's own policy and terms (https, no credentials, no redirects, cached 30 minutes) and saved policy checks. Keep it that way, and keep third-party policy texts out of the repository (the local evaluation corpus lives in the ignored `eval-data/`).
- Update the pinned PSL deliberately with `npm run update:psl`, review its recorded version/commit, and keep its third-party notice.

## Permission rationale

| Permission | Purpose |
| --- | --- |
| `http://*/*`, `https://*/*` | Required for the product's all-site HTTP(S) behavior comparison and content script, and for fetching a site's own privacy policy and terms pages (without cookies or credentials) and saved policy URLs. |
| `webRequest` | Observes bounded request metadata without requesting Chrome's request-body view. |
| `webNavigation` | Separates records across committed documents, subframes, and SPA history changes. |
| `cookies` | Observes cookie metadata; values exposed by Chrome are discarded immediately. |
| `activeTab`, `scripting` | Supports user-invoked analysis and a bounded fallback extractor for the active page. |
| `storage` | Stores short-lived session state plus explicit settings, rules, and policy snapshots locally. |
| `alarms`, `notifications` | Best-effort runs six-hour checks for explicitly saved policy URLs, expires inactive observation shards, and reports important changes. |

## License

MIT. See [LICENSE](LICENSE).

Bundled third-party data is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
