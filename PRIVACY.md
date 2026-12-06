# Privacy

Last updated: 2026-12-06 (version 0.2.0).

unveily is a local-first browser extension. It does not send analyzed content or browsing observations to an unveily server or a third-party analysis service. There is no unveily account, server or analytics. The only requests the extension makes on its own are described under [Network behavior](#network-behavior): it reads a site's own privacy policy and terms pages (and, when a page has no links to them, looks for those pages at the site's other addresses), and the policy pages you chose to watch. It can also apply a cookie choice on a site when you ask it to, or when you turn that on.

## What you see

Opening the popup on a page shows one answer: low, caution, high or not enough information. It rests on three areas: what the site does (requests, cookies and the consent choice), the site's privacy policy, and the site's terms. Every part of the interface follows the language chosen in unveily, except Chrome's own extensions page, which follows Chrome's language. Nothing in this document is shown as a score; the answer is a level.

## Always-on observation

To compare what sites say with what they do, the extension observes HTTP and HTTPS pages while it is enabled. This requires host access across websites. Incognito access is disabled by the manifest.

The always-on observer is designed to retain only bounded metadata such as:

- Top-level site origin, a redacted route shape, a Chrome-issued document identifier, and a per-navigation session generation. A fixed-length route fingerprint is used transiently inside extension contexts to distinguish query- and fragment-specific SPA routes, but it is not written to session storage.
- Request host, redacted route shape, method, resource type, timestamp, and bounded query field-key metadata. Long numbers, UUIDs, hashes, and token-like portions of field keys are replaced with category placeholders before history is created.
- Cookie change metadata without cookie values when the change can be attributed safely. Each cookie record carries a boolean flag, `changedThisSession`, saying whether the cookie was set or changed during the current observation session; it is used to tell a choice made on an earlier visit from one made now. A small fixed list of known consent-cookie names (`euconsent-v2`, `OptanonAlertBoxClosed`, `CookieConsent`, `didomi_token`, `notice_preferences`, `notice_gdpr_prefs`) is kept by name, and only by name, never with its value, so that a consent choice made on an earlier visit can be recognized. Cookie paths are retained as redacted route shapes, and dynamic portions of cookie names are replaced with category placeholders; known analytics families retain only a static family marker so tracking classification still works. Exact name/path identity fingerprints used for in-memory reconciliation are never persisted. Records whose identity cannot be reconstructed without those fingerprints are discarded during worker recovery and rebuilt from the browser's current value-free cookie inventory. Partition top-level-site metadata is retained where Chrome provides it. Unpartitioned changes may update current cookie state, but their event receive time is not used as evidence that tracking happened before or after a consent choice. Only a uniquely top-site-attributed partitioned change can carry bounded first and last **set/update** times. Deletion time is stored separately and is never treated as post-choice tracking by itself; a deleted record retains genuine earlier set/update evidence. If one identity has set/update evidence on both sides of a choice boundary, it counts once in the total identity count and once in each applicable pre/post evidence count.
- Aggregated counts and local vendor classifications.

Full request URLs, query values, cookie values, form values, localStorage values, and sessionStorage values are not retained. Unknown path segments are replaced with route placeholders. Observation state is isolated by top-level document navigation so activity from one site is not reused for another site.

The extension does not ask Chrome for the `webRequest` request-body view. Request-body form values and raw upload bytes therefore are not delivered to the service worker, including while observation settings are loading or for paused and excluded sites. The analyzer still sees the request method and uses separately collected, value-free visible form metadata.

Chrome's cookies API supplies a cookie value as part of the browser object. unveily immediately constructs a value-free record and never adds that value to its in-memory history, startup queue, session storage, reports, or policy snapshots. Cookie attribution is evaluated against all matching HTTP(S) tabs before excluded sites are filtered, so an exclusion cannot make an ambiguous cookie appear uniquely attributable elsewhere.

During a Manifest V3 worker cold start, at most 500 already-redacted request events and 500 value-free cookie changes can be held briefly in memory while the saved observation setting is loaded. Request queues are capped at 50 events per tab and preserve main-frame boundaries ahead of subresources. Cookie changes are coalesced to their final set/delete state with identity/domain indexes while retaining the earliest and latest safely attributed non-removal time separately from the latest deletion time. Thus delete-then-set uses the set time as its first activity evidence, while set-then-delete preserves the earlier set evidence in a tombstone. The queue is capped at 50 identities per cookie domain and evicted fairly across domains. If observation is paused, or an origin is excluded, those pending events are discarded before being added to observation state or storage.

To prevent an enabled site from using unbounded request churn to consume extension CPU, subresource capture has a per-tab burst allowance of 300 events and then replenishes at 60 events per second. Excess subresource events are dropped before URL and field-key parsing; top-level main-frame boundaries are exempt from this sampling limit and start a fresh allowance for the new page. Redirect stages sharing Chrome's request identifier do not repeatedly refill that allowance. Raw network URLs longer than 16 KiB are rejected by request-metadata sanitization and document fingerprinting, including for main-frame events, so those oversized URLs do not create observation records. These abuse controls can omit some activity on unusually high-volume or oversized pages, but do not cause raw payloads to be retained.

## Page analysis

The extension may read:

- Visible text outside form controls and editable/user-input subtrees from a page that appears to contain a policy, to recognize a privacy policy or terms page on the current site.
- Links on the current page, to find the site's own privacy policy and terms pages (see [Network behavior](#network-behavior)).
- Visible page text outside those input/editing areas when you open the popup on a policy page.
- Terms or privacy text pasted by the user.
- Visible form metadata such as field name, label, type, placeholder, and required state.
- Browser storage key names.
- Visible cookie consent text, buttons, toggles, and the timing of classified consent choices.
- Which consent tool a page uses (OneTrust, Cookiebot or Didomi), by asking that tool's own page script for the options it offers. This happens on the page you have open, only when you open the popup there (and again when you press a choice), and the answer stays in the extension. Automatic refusal does not use this; it presses the site's own banner button.

Automatic scans sample a bounded amount of visible text locally for the policy-likelihood gate. Text under `input`, `textarea`, `select`, `option`, inherited `contenteditable`, editable ARIA roles, whole-document design mode, and detected read-write editing surfaces is excluded; the same exclusion applies to explicit current-page text extraction, while value-free form metadata remains available separately. For ordinary pages the scanner sends only a bounded length/confidence assessment and no text to the background worker. A larger bounded policy-text excerpt is sent only after that local gate passes. Dynamic-page rescans are throttled, run only while the document is visible, ignore mutation batches confined to excluded input/editing areas, and share hard per-scan limits for DOM-node visits, computed-style reads, and elapsed time. When a tab becomes hidden, the content script clears automatic scan/consent timers and disconnects its policy/consent DOM mutation observers; it reconnects them and queues a bounded scan when the tab becomes visible. A prerendered document does not initialize automatic DOM observation until Chrome activates it as the visible document. A document entering BFCache stops that work and, on trusted browser restoration, remains stopped until it reloads the current global pause and exact-origin exclusion decision; stale settings responses cannot override a newer settings push. Activity before prerender activation is not attributed to a user-visible visit. This DOM idling does not pause the separate bounded, value-free request/cookie metadata observation needed for behavior comparison on an active document. Visibility and completed subtree text are cached only for that synchronous scan; if its budget is exhausted, automatic policy classification fails closed without sending page text. Page text used for analysis is not added to the observation history or sent to a remote analysis service.

## Page badge

The on-page badge is off until the user turns it on in settings. While enabled, a top-level content script adds a display-only badge (the unveily mascot with a small corner mark) with a closed shadow root to eligible HTTP(S) website DOM. This makes the extension's enabled state observable to the website. A website can also remove, hide, cover, move, or imitate the badge host; a closed shadow root does not make that host an authenticated browser surface. The Chrome toolbar badge (or, while the page badge is off, the toolbar mascot) remains the authoritative signal. (The code and some security notes call this display-only surface the companion overlay.)

The badge shows the page's level as the mascot with a corner mark: a green tick for low, a yellow ! for caution, a red ! for high and no mark for not enough information. While it is on, the toolbar shows the unveily logo with the matching mark: OK for low, ! for caution, !! for high and ? for not enough information. To draw the mascot, the badge asks the service worker for one of five pictures packaged with the extension, by level name only; the worker answers with that picture as a `data:` URL. The request carries no page data, nothing is fetched from the network, and no extension file is exposed to websites as a web-accessible resource. The document-bound companion messaging path receives only a minimal state containing a coarse availability status, risk level, an allowlisted analysis source, update time, browser-session worker generation, and per-worker revision, plus level words made by the service worker in the language chosen in unveily. It does not receive the page URL, title, page or policy text, cookies, requests, observation records, document identifier, or route fingerprint. State is rendered inside the closed shadow root rather than copied into host attributes, and the badge performs no settings changes, navigation, saving, or export actions.

The mark is the result of the most recent analysis of that page, not a continuously recomputed whole-site security verdict. Pages without a result show the mascot with no mark (and ? on the toolbar where an analysis found too little); that does not mean the page is safe.

## Local storage

`chrome.storage.session` is used for best-effort recovery of short-lived observation state across a Manifest V3 worker restart. It also stores one small page-data-free companion worker-generation counter so an existing overlay can reject state from an older worker. Recovery accepts observation records only when Chrome's current top-level `documentId` still matches, so stale state is discarded instead of being attached to a replacement document. A small identity index and bounded per-tab shards avoid rewriting every tab's history when one tab changes. Combined observation state is limited to 50 tabs, a 4 MiB budget, bounded per-tab records, and a one-hour inactivity lifetime. That hour is a logical expiry: the worker schedules a one-shot alarm for the earliest expiry and also prunes expired state on the next access, then rewrites or removes the affected shard and index. Chrome can delay alarm delivery while the browser or device sleeps, so physical removal may occur after the one-hour boundary. Session data is cleared when the browser session ends and is rotated when the top-level document or SPA route changes. Browser shutdown or an interrupted worker suspension can still lose the latest not-yet-written records because asynchronous work started during suspension is not guaranteed to finish.

`chrome.storage.local` is used for explicit longer-lived features:

- User-defined vendor rules.
- Policy snapshots saved by the user, keyed by normalized policy URL.
- Policy-change notification deduplication.
- Bounded policy-check health metadata: last attempt/success times, consecutive failure count, and a coarse error category without response content.
- Passive-observation enablement and exact-origin exclusions.
- The explicit global page-badge enablement boolean (`companionOverlayEnabled`).
- UI language preference.
- Two off-by-default settings: automatic refusal on cookie banners (`consentAutoReject`) and automatic blocking of ad companies' cookies (`cookieBlockAuto`).
- The list of sites where you blocked ad companies' cookies (`cookieBlockRules`): for each site, the ad-company domains blocked there, when, and whether you or the automatic setting did it. Alongside it, `cookieBlockAutoSkip` lists sites where you undid a block, so the automatic setting leaves them alone, plus a small mark used to re-apply the rules after a restart. These hold hostnames only, never cookie values or page content.
- Whether the system asks for reduced motion (`prefersReducedMotion`, true or false). The popup, settings and welcome pages record it so the service worker, which cannot read that setting itself, can skip the toolbar icon's animation. It describes no website and is never sent anywhere.

`chrome.storage.local` belongs to the local browser profile; it is not end-to-end encrypted or an encrypted vault. A person or program with sufficient access to that profile or the extension's DevTools may be able to inspect these settings, saved policy URLs, and policy excerpts.

Every extension entry point that uses `chrome.storage.local`—the service worker, popup, and options page—first restricts it to Chrome's `TRUSTED_CONTEXTS`, before its first local read or write, so content scripts cannot access it. The access-level operation has a five-second upper bound and a later invocation can retry a failed decision. If the restriction fails or times out, the entry point fails closed: the service worker does not load local settings, discards startup queues and owned session-recovery shards, keeps observation paused, leaves the page badge off, and removes its policy-check alarm; the popup does not load or save badge enablement, saved rules, or other local-state and policy-monitoring controls, but still permits analysis that uses no saved local state; and the options page leaves all controls disabled without reading or writing local data.

Analysis of the current page and of pasted text remains usable when trusted local storage is unavailable; it simply uses no saved local state.

Only HTTPS policy URLs can be saved for automatic monitoring. Legacy HTTP snapshot entries are discarded during loading and must be re-saved from an HTTPS version if one exists. URLs containing credentials, fragments, campaign parameters, unknown query parameters, duplicated parameters, or unsafe parameter values are rejected so normalization cannot silently select a different document. Strictly validated locale keys (`hl`, `lang`, `locale`) and numeric version keys (`v`, `version`) are retained so policy variants do not collide. Because monitoring must fetch the same document again, the pathname of an explicitly saved policy URL is retained locally. At most 50 snapshots and 6 MiB of snapshot data are kept; each stored normalized-text excerpt is limited to 80,000 characters. Policy text/section integrity uses SHA-256 where Web Crypto is available. Users can delete rules and individual URL-keyed snapshots from the options page.

## Cookie choices and ad-cookie blocking

These features act on the page you have open and only on your request, or automatically if you turn that on in settings or on the welcome page. Both automatic settings start off.

**Cookie choices.** The popup shows the consent options the site's own banner or consent tool offers (reject all, necessary only, allow all) and applies the one you press. For OneTrust, Cookiebot and Didomi it calls the tool's documented page API in the page itself; otherwise it presses the site's own banner button or opens the site's cookie settings. It then re-checks whether tracking stops. If automatic refusal is on, it presses the site's own clear refusal (reject all, otherwise necessary only) once per page load. It never presses an accept button on its own, and it does not act on cookie walls or on sites you left out of watching. Nothing about the choice is sent anywhere.

**Ad-cookie blocking.** The popup's button blocks cookies of the ad companies observed on that site, on that site only, using Chrome's content-settings rules (`chrome.contentSettings.cookies`). This needs the optional `contentSettings` permission, which Chrome asks for when you press the button (or turn on the automatic setting); it is not requested at install, and adding it does not prompt people who already have the extension. Requests to those companies are not blocked. Domains used for login, payment and captchas are never blocked, and for Kakao and Naver only their dedicated ad hosts are. The rules and the list described under [Local storage](#local-storage) stay on the device; you can undo one site, or all of them, in the popup or in settings, and Chrome lets you withdraw the permission on its extensions page.

## Network behavior

The extension does not send observed page data, analysis results or browsing activity to any server. It makes two kinds of requests of its own. They go to the site you are on (or a listed sister domain) and to the hosts of policy pages you chose to watch, never to an unveily server.

**The site's own privacy policy and terms (when you open the popup).** When the popup opens on a web page, the extension looks for that site's own privacy policy and terms links on the page. The background worker then fetches each one once. These requests:

- are made only to the page's own registrable domain or a listed sister domain of the same site (for example youtube.com and google.com); a link to any other host is not requested, and the area offers to open the page in a tab, so that host is contacted only when you open it yourself;
- use https only; an http link is upgraded to https, and an address with credentials, a private or local host literal, or a non-web scheme is not fetched;
- carry no cookies and no credentials (`credentials: "omit"`) and use `cache: "no-store"`;
- do not follow redirects. A page that redirects is not read; the popup says it could not read it and offers a button to open the page in a tab yourself;
- are limited in time and size: a response timeout, a content-type check, one MiB of input, bounded extracted text and bounded parser depth;
- are cached in the worker's memory for 30 minutes (at most 50 entries, successes only), so reopening the popup does not fetch again. Nothing is written to disk, and a restarted worker simply fetches again;
- apply only to links found on the page you are viewing, and only after you opened the popup. Browsing alone does not trigger them.

**Document discovery (when the page has no such links).** If the page you are viewing has no privacy policy or terms links, the background worker looks for them at the same site's other addresses: the site's home page, the company's main site, and a short list of well-known paths such as `/privacy`, `/terms` and `/member/privacy.html`. The rules are the same as above: https only, no cookies or credentials, no redirects followed, the same registrable domain or listed sister domain only, bounded time and size, results cached in worker memory for 30 minutes. A request that fails or redirects simply finds nothing. The popup says where a found document came from. The site's server sees these requests as it would any visitor's, with your IP address and ordinary headers; nothing is sent to unveily or anyone else.

Omitting cookies does not make these requests anonymous: the site's server still receives the requested address and ordinary network metadata such as your IP address, user-agent headers and the request time. The extension cannot inspect DNS resolution, so a public hostname that resolves to a private address (for example through a wildcard DNS service such as nip.io) is not recognized by hostname checks alone; HTTPS certificate validation is an additional boundary, and redirects, which could reach such addresses, are never followed.

**Saved policies (policy-change monitoring).** Background monitoring directly fetches only normalized HTTPS policy URLs explicitly saved by the user. Saving and later checking use the same bounded background-fetch and HTML-extraction pipeline. Up to 50 saved URLs are eligible for automatic best-effort checks, with each URL contacted at most once every six hours based on its last attempt or, before its first check, its baseline capture time. The user-triggered “Check changes” action may contact a URL sooner. The worker verifies that the periodic alarm exists whenever it starts and recreates a missing alarm; Chrome can still delay delivery during browser/device sleep, and a Manifest V3 worker termination can interrupt a run.

Each saved-policy request uses `cache: "no-store"`, omits browser credentials, rejects redirects and private/local host literals, and applies response timeout, content-type, one-MiB input, bounded output, and parser-depth limits. A redirecting policy must be saved again using its final canonical URL.

## Limits

- The extension sees request metadata and field names, not payload values, so it can miss data that is encoded, bundled or sent through an opaque SDK.
- A result is a rule-based reading of text and observed behavior. It is not legal advice or a security audit, and "not enough information" never means safe.
- On unusually high-volume pages some activity is sampled out, and oversized URLs are ignored.
- The extension cannot read pages Chrome restricts (Chrome internal pages, the Chrome Web Store, other extensions' pages) and cannot see into closed shadow DOM.

## Reports

Markdown and JSON reports (the popup's ⋯ menu) are generated locally and downloaded by the browser. They contain the verdict, its three areas and their findings, in the language chosen in unveily. The page address and the addresses of its privacy policy and terms are reduced to a host and redacted route shape; credentials, query strings, fragments, and the raw page title are omitted. Form fields, storage keys, consent labels, and request-field identifiers are exported only as categories and counts. Reports can still include policy excerpts, observed hostnames, minimized cookie categories, and analysis findings, so users should review them before sharing.

## User controls

Users can pause passive observation globally, maintain a validated exact-origin exclusion list of up to 100 sites, and explicitly enable or disable the display-only page badge in settings. Settings also list the documents being watched, where users can stop watching any of them (which deletes its saved snapshot), and, under Advanced, add or remove custom vendor rules. The two cookie features above are controlled in the popup, in settings under "Cookie choices and blocking" (both automatic switches, the list of blocked sites, unblocking one site or all), and on the welcome page. From the popup's ⋯ menu they can reset the active observation session and stop watching the document that is open. Invalid or over-limit exclusion input is rejected rather than silently broadened or truncated. Analysis of the current page's policy text remains available when passive observation is paused because it is initiated by the user.

## Remote features

Any future AI or remote-analysis feature must require explicit opt-in, clearly identify the data sent and recipient, and preserve a fully local mode.
