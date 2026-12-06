# Chrome Web Store submission kit

Everything the Chrome Web Store dashboard asks for, ready to paste. The package itself is `dist/unveily-<version>.zip` from `npm run package:extension` (verify with `npm run test:package`).

unveily 0.1.0 passed review and is live at https://chromewebstore.google.com/detail/unveily/okjdaoihjkhhahcbbnmbbhneildnfbke (item ID `okjdaoihjkhhahcbbnmbbhneildnfbke`). Every later version is an **update to that item**: open it in the dashboard and upload a new package there. Never create a new item for a new version.

Steps that only the publisher can do are marked ☐.

## 1. Account and privacy policy URL

- The developer account is registered and 2-step verification is on. Uploads fail with only a generic "problem uploading the file" error if 2-step verification is ever turned off.
- Privacy policy URL: `https://wnsdy95.github.io/unveily/privacy.html`. The store rejected the github.com file view (`/blob/main/PRIVACY.md`) as "not reachable", so the same text is published as a plain page from the `gh-pages` branch. When `PRIVACY.md` changes, update `privacy.html` on `gh-pages` too (render it with `gh api markdown -f mode=gfm -f text="$(cat PRIVACY.md)"`).

## 2. Store listing

**Category:** Tools. **Languages:** Korean (default, matches `default_locale`) and English.

**Summary** (from `_locales/*/messages.json`, `appDescription`, ≤ 132 characters):

- ko: 웹사이트가 내 정보를 어떻게 다루는지 약관·개인정보처리방침과 실제 활동으로 보여 주고, 그 사이트의 쿠키 선택을 하거나 바꿀 수 있게 해 줘요.
- en: Shows how a website handles your data (its terms, privacy policy and what it does) and lets you make or change its cookie choices.

**Description (ko)**

```
unveily는 지금 보고 있는 웹사이트가 내 정보를 어떻게 다루는지 한눈에 알려 주는 확장 프로그램이에요. 사이트가 약관·개인정보처리방침에 적은 내용과 실제로 하는 일을 함께 봐요.

어떻게 쓰나요
• 사이트에서 unveily 아이콘을 누르면 바로 답이 나와요. 낮음, 주의, 높음, 판단 보류 중 하나이고 숫자는 보여 주지 않아요.
• 답은 세 가지를 살펴본 결과예요. 사이트가 실제로 하는 일(요청·쿠키·동의 선택), 개인정보처리방침, 이용약관. 항목을 열면 이유와 확인할 점이 나와요.
• 팝업을 열면 그 사이트의 개인정보처리방침과 이용약관 링크를 찾아서 한 번씩만 읽어 와요. 같은 사이트(또는 같은 회사의 알려진 자매 도메인)에 있는 문서만 읽고, 다른 사이트에 있는 문서는 직접 열 수 있게 안내만 해요. 쿠키 없이 https로만 읽고, 다른 곳으로 넘어가는 주소는 따라가지 않으며, 30분 동안 브라우저 메모리에만 두어요. 읽지 못한 문서는 읽지 못했다고 알려 주고 직접 열 수 있는 버튼을 보여 줘요.
• 페이지에 개인정보처리방침이나 이용약관 링크가 없으면, 같은 사이트의 홈페이지, 같은 회사의 대표 사이트, 흔히 쓰는 주소(예: /privacy, /terms)에서 문서를 찾아 보고, 어디서 찾았는지 알려 줘요. 읽는 규칙은 같아요.
• 사이트가 실제로 내놓는 쿠키 선택(모두 거절, 필수만, 모두 허용)을 팝업에서 보여 주고, 누른 것을 그 사이트에 적용한 뒤 추적이 멈췄는지 다시 확인해요. 동의 도구(OneTrust, Cookiebot, Didomi)는 그 도구의 공식 방법으로, 그 밖에는 사이트의 배너 버튼을 대신 눌러요. 설정에서 켜면 쿠키 배너의 분명한 거절을 자동으로 눌러요(기본은 꺼져 있고, 동의는 절대 누르지 않아요).
• 팝업의 버튼으로 그 사이트에서 관찰된 광고 회사의 쿠키를 그 사이트에서만 막을 수 있어요. 이때 Chrome이 권한을 물어보고, 요청 자체는 막지 않으며, 언제든 되돌릴 수 있어요. 설정에서 자동 차단도 켤 수 있어요(기본은 꺼져 있어요).
• 도구는 ⋯ 메뉴에 있어요. 글 붙여 넣어 분석, 결과 저장(Markdown·JSON), 문서가 바뀌면 알림 받기(저장한 문서는 주소마다 최대 6시간에 한 번 확인), 언어 바꾸기가 있어요.
• 툴바 아이콘은 unveily 캐릭터예요. 표정과 오른쪽 아래 표시로 답을 알려 줘요(초록 ✓, 노란 !, 빨간 !, 판단 보류는 회색 ?). 설정에서 켜면 캐릭터가 웹페이지 왼쪽 아래에 나오고(기본은 꺼짐), 툴바에는 unveily 로고와 OK, !, !!, ? 표시가 떠요.
• 처음 설치하면 사용법과 unveily가 보는 것을 알려 주는 안내 페이지가 열려요. 화면의 모든 글은 unveily에서 고른 언어를 따라요.

개인정보를 어떻게 다루나요
• 분석은 모두 내 브라우저 안에서 이뤄져요. 분석한 내용이나 방문 기록을 unveily 서버나 다른 분석 서비스로 보내지 않아요. 밖으로 나가는 요청은 지금 보는 사이트의 개인정보처리방침·이용약관을 읽어 오는 것(링크가 없으면 그 사이트의 홈페이지, 같은 회사의 대표 사이트, /privacy 같은 흔한 주소에서 찾아 보는 것 포함, 같은 규칙으로 사이트 주소당 최대 21번, 30분에 한 번까지)과, 내가 저장한 처리방침을 다시 확인하는 것뿐이에요.
• 요청 주소의 값, 쿠키 값, 폼 입력값, localStorage·sessionStorage 값은 저장하지 않아요. 호스트, 요청 종류, 시각, 쿠키 이름처럼 값이 없는 메타데이터만 제한된 양으로 기록해요. 동의 선택을 알아보려고 널리 쓰이는 동의 쿠키의 이름만 따로 기억해요(값은 보지 않아요).
• 쿠키 관련 설정과 차단한 사이트 목록은 이 브라우저에만 저장하고, 어디로도 보내지 않아요.
• 시크릿 모드에서는 동작하지 않아요. 설정에서 관찰을 끄거나 특정 사이트를 제외할 수 있어요.

알아 두실 점
unveily는 규칙과 키워드로 판단하는 기술적 점검 도구이며 법률 자문이 아니에요. 판단 보류는 안전하다는 뜻이 아니에요. 결과는 확인할 점을 짚어 주는 참고 자료로 써 주세요.

사이트를 운영하신다면
내 사이트의 처리방침과 실제로 보내는 데이터를 비교한 점검 리포트(PDF)를 받아 볼 수 있어요: https://unveily-audit-trial.onrender.com/

소스 코드: https://github.com/wnsdy95/unveily
```

**Description (en)**

```
unveily gives you one clear answer about how the website you are on handles your information. It looks at what the site says in its privacy policy and terms and at what it actually does.

How it works
• Click the unveily icon on any site and the answer appears right away: Low, Caution, High or Not enough information. No numbers are shown.
• The answer rests on three things: what the site does (requests, cookies and the consent choice), its privacy policy, and its terms. Open one to see why and what to check.
• When you open the popup, unveily finds the site's own privacy policy and terms links and reads each page once, but only from the site's own domain or a listed sister domain (a link to another site is not read; you can open it yourself). It uses https only and sends no cookies, it does not follow redirects, and it keeps the text in the browser's memory for 30 minutes. A page it cannot read is marked as unread, with a button to open it yourself.
• If the page has no privacy policy or terms links, unveily looks for them on the site's home page, the company's main site and common addresses such as /privacy and /terms, and says where it found each one. The same rules apply: https only, no cookies, no redirects followed.
• The popup shows the cookie choices the site actually offers (reject all, necessary only, allow all), applies the one you press, and then checks whether tracking stops. For OneTrust, Cookiebot and Didomi it uses that tool's own documented method; otherwise it presses the site's banner button for you. In settings you can turn on automatic refusal, which presses a banner's clear refusal once per page load. It starts off and it never presses accept.
• A popup button blocks the cookies of the ad companies seen on that site, on that site only. Chrome asks for a permission when you press it, the requests themselves are not blocked, and you can undo it any time. Automatic blocking is a separate setting and starts off.
• Tools are in the ⋯ menu: analyze pasted text, save the result (Markdown or JSON), get told when a document changes (saved documents are checked at most once every 6 hours per URL), and change the language.
• The toolbar icon is the unveily character, whose face and the small mark in its corner show the answer (green ✓, yellow !, red !, and a grey ? for Not enough information). If you turn it on in settings, the character appears in the bottom-left corner of web pages instead (off by default) and the toolbar shows the unveily logo with OK, !, !! or ?.
• A welcome page opens on first install and explains how to use unveily and what it looks at. Everything on screen follows the language you choose in unveily.

How it handles your data
• All analysis happens inside your browser. Analyzed content and browsing observations are never sent to an unveily server or any other analysis service. The only requests it makes are reading the current site's own privacy policy and terms (when the page has no links to them, that includes looking at the site's home page, the same company's main site and common addresses such as /privacy, under the same limits and with up to 21 requests per site address, at most once per 30 minutes), and re-checking policies you saved.
• It does not keep request URL values, cookie values, form values, or localStorage and sessionStorage values. It records only bounded, value-free metadata such as hosts, request types, times and cookie names. It remembers the names (never the values) of widely used consent cookies so it can tell that you already made a choice.
• Your cookie settings and the list of sites where you blocked cookies stay in this browser and are never sent anywhere.
• It does not run in Incognito. You can turn observation off or exclude specific sites in the settings.

Please note
unveily is a rule- and keyword-based technical check, not legal advice. Not enough information does not mean a site is safe. Use the results as pointers for what to review.

Run a website?
Get a PDF audit report that compares your privacy policy with the data your site actually sends: https://unveily-audit-trial.onrender.com/?hl=en

Source code: https://github.com/wnsdy95/unveily
```

The last paragraph points site operators to the paid self-serve audit. It is the only promotion in the listing; the extension itself shows no ads. The address is the free Render trial, so update it here and in the dashboard if the site moves to its own domain.

**Graphics** (in this folder, showing 0.2.0). `node scripts/store/capture-store.mjs` makes them all from the real extension UI: it serves a fictional shop ("Yesi Mall", `www.yesimall.example`) and its policy and terms from a local https server, with the ad and analytics hosts stubbed so nothing leaves the machine, captures the popup, the expanded areas and the welcome page in Korean and English, and lays them out at the exact sizes as 24-bit PNGs without alpha. How to run it is at the top of the script.

| Asset | Files |
| --- | --- |
| Store icon 128×128 | `../../icons/icon.png` |
| Screenshots 1280×800 | `store-ko-1.png` … `store-ko-4.png`, `store-en-1.png` … `store-en-4.png` |
| Small promo tile 440×280 | `promo-small-ko.png`, `promo-small-en.png` |
| Marquee promo tile 1400×560 (optional) | `promo-marquee-ko.png`, `promo-marquee-en.png` |

## 3. Privacy practices tab

**Single purpose**

> Show how a website handles the user's data (its terms, privacy policy and observed behavior) and let the user make or change the site's cookie choices

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `activeTab` | Reads the visible policy text and the privacy-policy and terms links of the current tab when the user opens the popup. |
| `scripting` | Injects the extension's own content script into the current tab when it is not yet present (for example right after install), so opening the popup can read the page. When the user opens the popup, or presses a cookie choice in it, it also runs functions packaged in the extension (never remote or string code) in the page's own context, because the consent tools OneTrust, Cookiebot and Didomi expose their documented API (for example `OneTrust.RejectAll()`) only there: the call reads which options the tool offers and applies the one the user pressed. Nothing is injected on other pages and nothing is sent anywhere. |
| `webRequest` | Observes value-free request metadata (host, redacted route shape, method, resource type, time) to judge what the site does and compare the trackers it contacts with what its policy names. It does not block or modify requests and does not request the request-body view. |
| `webNavigation` | Keeps observations separate for each top-level page navigation and handles back/forward cache restores, so activity from one site is never attributed to another. |
| `cookies` | Reads cookie names, domains, attributes and change times to compare consent choices with cookies actually set, and recognizes a few well-known consent cookies by name. Cookie values are discarded immediately and never stored. |
| `storage` | Stores settings, saved policy snapshots and short-lived observation state locally in the browser. |
| `alarms` | Schedules the periodic check (at most every 6 hours per URL) of policies the user saved, and expires stale observation state. |
| `notifications` | Tells the user when a saved policy has changed. |
| `contentSettings` (optional) | Optional. Requested only when the user presses "Block ad companies' cookies on this site" in the popup or turns on automatic blocking, never at install. It sets cookie-blocking rules for the ad-company domains observed on that site, scoped to that site only (for example cookies of `criteo.net` while on `shop.example`), and clears them when the user undoes the block. The settings page's "Release permission" button lifts every block and gives the permission back. It does not change any other site setting or the user's global cookie choice, and requests themselves are not blocked. |
| Host permissions `http://*/*`, `https://*/*` | Observation must work on whatever site the user visits. When the popup opens, the site's own privacy policy and terms pages (found on the page the user is viewing or, when the page has no such links, at the site's home page, the company's main site in the same site family, or a few well-known paths such as `/privacy` and `/terms` on the site or that main site) are fetched only from the page's own domain or a listed sister domain (for example pstatic.net for naver.com), and policies the user chose to watch are fetched from the address they saved; all over https and without cookies or credentials; the discovery requests are up to 21 requests per site address, at most once per 30 minutes, one at a time, and redirects are never followed. No other host is contacted automatically: a policy link to another site is only opened by the user. |

**Remote code:** No, I am not using remote code. All JavaScript ships in the package.

**Data usage.** The extension sends nothing to the publisher or third parties; all processing is on the device. The only network requests are the user-triggered reads of a site's own privacy policy and terms pages, which go only to the page's own domain or a listed sister domain (including, when the page has no policy or terms links, requests for the site's home page, main site and well-known paths such as `/privacy` and `/terms`, under the same limits: https only, no cookies, no redirects followed, up to 21 requests per site address, at most once per 30 minutes), and the checks of policies the user chose to watch, which go to the address they saved; none carry cookies or credentials. The dashboard's wording on whether purely on-device handling must be declared has changed over time, so the conservative choice that matches the permissions a reviewer will see is:

- Declare **Web history** and **Website content** (and nothing else).
- Certify all three statements: not sold or transferred to third parties, not used for purposes unrelated to the single purpose, not used for creditworthiness or lending.

If the current dashboard text says on-device-only handling is not "collection", declaring nothing is also accurate. Keep the choice consistent with `PRIVACY.md`.

## 4. Upload the update and submit

- ☐ In the dashboard open **unveily**, then **Package** → **Upload new package**, and choose `dist/unveily-<version>.zip`. The version in `manifest.json` must be higher than the live one, or the upload is refused. The name and summary update from the package.
- ☐ Paste the section 2 descriptions (ko and en), replace the icon, screenshots and promo tiles, and update the section 3 justifications that changed.
- ☐ Leave visibility and regions as they are, and **Submit for review**. The submit dialog asks whether to publish as soon as the review passes. If you choose not to, press **Publish** in the dashboard after approval.
- While the update is in review, the live version stays published. Reviews for extensions with broad host permissions can take a few days.
- Existing users update silently only while the required permissions and hosts stay the same. If a version adds a required permission or host, Chrome disables the extension for existing users until each of them accepts the new warning; call that out before submitting such a version. An optional permission (0.2.0's `contentSettings`) does not prompt on update.

## 5. Release checklist (0.2.0 update)

The text above is final for 0.2.0, including the mascot and logo branding (the store icon `icons/icon.png` is now the mascot). 0.2.0 keeps the 0.1.0 required permissions and host permissions exactly and adds one optional permission, `contentSettings`. Chrome does not prompt existing users for an optional permission when they update, so 0.1.0 users still update silently; it is asked only when they press the ad-cookie block or turn on automatic blocking. What changes on the live item:

| Dashboard field | 0.2.0 |
| --- | --- |
| Package | new zip |
| Descriptions (ko, en) | replaced (answer-first popup, mascot, the site's own policy and terms read when the popup opens, automatic document search, cookie choices, ad-cookie block) |
| Store icon, screenshots, small promo tile | replaced; marquee tile optional |
| Justifications for `activeTab`, `scripting`, `webRequest`, `cookies`, host permissions | replaced (the policy and terms fetch is new; `scripting` now also covers the page-world consent calls) |
| Justification for `contentSettings` (optional) | new row |
| Single purpose | replaced (now includes making or changing the site's cookie choices) |
| Category, languages, remote code, data usage, privacy policy URL, visibility, regions | unchanged |

- Done: the 1280×800 screenshots (ko/en: popup verdict with the mascot and the cookie-choice block, expanded behavior area, expanded policy area, welcome page), the 440×280 promo tiles and the 1400×560 marquee tiles, made with `scripts/store/capture-store.mjs`. Run it again if the popup or welcome page changes before release.
- Done: `npm run package:extension` and `npm run test:package` (`dist/unveily-0.2.0.zip`, 154 files). Rebuild if any packaged file changes.
- ☐ Publish `privacy.html` on `gh-pages` from the 0.2.0 `PRIVACY.md` (dated 2026-12-06) before submitting; the live page still shows the 0.1.0 text.
- ☐ Upload the zip to the existing item, fill sections 2 and 3 from this file, and submit for review (section 4).
