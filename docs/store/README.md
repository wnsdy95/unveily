# Chrome Web Store submission kit

Everything the Chrome Web Store dashboard asks for, ready to paste. The package itself is `dist/unveily-<version>.zip` from `npm run package:extension` (verify with `npm run test:package`).

Steps that only the publisher can do are marked ☐.

## 1. Before the first submission

- ☐ Register a Chrome Web Store developer account at https://chrome.google.com/webstore/devconsole (one-time registration fee, paid by the publisher) and turn on 2-step verification for the Google account.
- ☐ Decide the publisher display name and contact email shown on the listing.
- Privacy policy URL: `https://wnsdy95.github.io/unveily/privacy.html`. The store rejected the github.com file view (`/blob/main/PRIVACY.md`) as "not reachable", so the same text is published as a plain page from the `gh-pages` branch. When `PRIVACY.md` changes, update `privacy.html` on `gh-pages` too (render it with `gh api markdown -f mode=gfm -f text="$(cat PRIVACY.md)"`).

## 2. Store listing

**Category:** Tools. **Languages:** Korean (default, matches `default_locale`) and English.

**Summary** (from `_locales/*/messages.json`, `appDescription`, ≤ 132 characters):

- ko: 기본적으로 모든 HTTP(S) 사이트에서 값 없는 요청·쿠키 메타데이터를 관찰하고 약관·개인정보 위험을 로컬에서 분석합니다.
- en: By default, observes value-free request and cookie metadata on all HTTP(S) sites and analyzes terms and privacy risks locally.

**Description (ko)**

```
unveily는 웹사이트의 약관·개인정보처리방침에 적힌 내용과, 그 사이트가 실제로 하는 일을 비교해 보여 주는 확장 프로그램입니다.

무엇을 하나요
• 현재 페이지 분석: 지금 보고 있는 약관이나 개인정보처리방침을 읽고 위험 단계(낮음·주의·높음)와 이유를 보여 줍니다. 수집 항목(신원·연락처·결제·기기 정보 등)과 먼저 확인할 조항을 정리합니다.
• 쿠키 분석: 동의 배너에서 고르기 전에 광고·분석 쿠키가 생기는지, 거부한 뒤에도 추적이 이어지는지 확인합니다.
• 위험도 배지: 최근 분석 결과를 페이지 왼쪽 아래 작은 배지로 보여 줍니다. 팝업에서 켜고 끌 수 있습니다.
• 처리방침 변경 감시: 저장한 처리방침이 바뀌면 알려 줍니다(URL별 최대 6시간에 한 번 확인).

개인정보를 어떻게 다루나요
• 모든 분석은 내 브라우저 안에서만 이뤄집니다. 분석한 내용이나 방문 기록을 unveily 서버나 다른 분석 서비스로 보내지 않습니다.
• 요청 주소의 값, 쿠키 값, 폼 입력값, localStorage·sessionStorage 값은 저장하지 않습니다. 호스트, 요청 종류, 시각, 쿠키 이름처럼 값이 없는 메타데이터만 제한된 양으로 기록합니다.
• 시크릿 모드에서는 동작하지 않습니다. 설정에서 관찰을 끄거나 특정 사이트를 제외할 수 있습니다.

알아 두실 점
unveily는 규칙과 키워드로 판단하는 기술적 점검 도구이며 법률 자문이 아닙니다. 분석 결과는 확인할 점을 짚어 주는 참고 자료로 써 주세요.

사이트를 운영하신다면
내 사이트의 처리방침과 실제로 보내는 데이터를 비교한 점검 리포트(PDF)를 받아 볼 수 있습니다: https://unveily-audit-trial.onrender.com/

소스 코드: https://github.com/wnsdy95/unveily
```

**Description (en)**

```
unveily compares what a website's terms and privacy policy say with what the site actually does.

What it does
• Current-page analysis: reads the terms or privacy policy you are viewing and shows a risk level (low, caution, high) with the reasons. It groups the data the policy says it collects (identity, contact, payment, device and more) and points to the clauses to check first.
• Cookie analysis: checks whether ad and analytics cookies appear before you make a consent choice, and whether tracking continues after you reject.
• Risk badge: shows the latest result as a small badge in the bottom-left corner of the page. Turn it on or off from the popup.
• Policy change watch: tells you when a saved policy changes (checked at most once every 6 hours per URL).

How it handles your data
• All analysis happens inside your browser. Analyzed content and browsing observations are never sent to an unveily server or any other analysis service.
• It does not keep request URL values, cookie values, form values, or localStorage and sessionStorage values. It records only bounded, value-free metadata such as hosts, request types, times and cookie names.
• It does not run in Incognito. You can turn observation off or exclude specific sites in the settings.

Please note
unveily is a rule- and keyword-based technical check, not legal advice. Use the results as pointers for what to review.

Run a website?
Get a PDF audit report that compares your privacy policy with the data your site actually sends: https://unveily-audit-trial.onrender.com/?hl=en

Source code: https://github.com/wnsdy95/unveily
```

The last paragraph points site operators to the paid self-serve audit. It is the only promotion in the listing; the extension itself shows no ads. The address is the free Render trial, so update it here and in the dashboard if the site moves to its own domain.

**Graphics** (in this folder; the shop in the screenshots is a fictional demo site, served locally):

| Asset | Files |
| --- | --- |
| Store icon 128×128 | `../../icons/icon.png` |
| Screenshots 1280×800 | `store-ko-1.png` … `store-ko-4.png`, `store-en-1.png` … `store-en-4.png` |
| Small promo tile 440×280 | `promo-small-ko.png`, `promo-small-en.png` |

## 3. Privacy practices tab

**Single purpose**

> Compare a website's terms and privacy policy with the site's observed behavior (requests, cookies and consent choices) and show the user a local risk assessment.

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `activeTab` | Reads the visible policy text of the current tab when the user asks for a current-page analysis. |
| `scripting` | Injects the extension's own content script into the current tab when it is not yet present (for example right after install), so the user's analysis request can read the page. No remote code is injected. |
| `webRequest` | Observes value-free request metadata (host, redacted route shape, method, resource type, time) to compare the trackers a site contacts with what its policy names. It does not block or modify requests and does not request the request-body view. |
| `webNavigation` | Keeps observations separate for each top-level page navigation and handles back/forward cache restores, so activity from one site is never attributed to another. |
| `cookies` | Reads cookie names, domains, attributes and change times to compare consent choices with cookies actually set. Cookie values are discarded immediately and never stored. |
| `storage` | Stores settings, saved policy snapshots and short-lived observation state locally in the browser. |
| `alarms` | Schedules the periodic check (at most every 6 hours per URL) of policies the user saved, and expires stale observation state. |
| `notifications` | Tells the user when a saved policy has changed. |
| Host permissions `http://*/*`, `https://*/*` | Observation must work on whatever site the user visits, and saved policies are re-fetched from their own hosts (without cookies or credentials). |

**Remote code:** No, I am not using remote code. All JavaScript ships in the package.

**Data usage.** The extension sends nothing to the publisher or third parties; all processing is on the device. The dashboard's wording on whether purely on-device handling must be declared has changed over time, so the conservative choice that matches the permissions a reviewer will see is:

- Declare **Web history** and **Website content** (and nothing else).
- Certify all three statements: not sold or transferred to third parties, not used for purposes unrelated to the single purpose, not used for creditworthiness or lending.

If the current dashboard text says on-device-only handling is not "collection", declaring nothing is also accurate. Keep the choice consistent with `PRIVACY.md`.

## 4. Distribution and submit

- Visibility: start with **Unlisted** to check the review result and the installed build, then switch to Public.
- Regions: all regions.
- ☐ Upload `dist/unveily-<version>.zip`, fill sections 2 and 3, and submit for review. Reviews for extensions with broad host permissions usually take longer than a few days.
