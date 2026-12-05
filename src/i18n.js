import { ensureTrustedLocalStorage } from "./trustedLocalStorage.js";

const LOCALE_PREFERENCE_KEY = "uiLocaleOverride";
const LEGACY_LOCALE_PREFERENCE_KEYS = ["localePreference", "locale", "language", "uiLocale"];
const AUTO_LOCALE = "auto";
const SUPPORTED_LOCALES = new Set(["ko", "en"]);
let loadedLocalePreference = false;
let localeOverride = AUTO_LOCALE;
let effectiveLocale = null;

const FALLBACK_MESSAGES = {
  ko: {
    appName: "unveily",
    appDescription: "기본적으로 모든 HTTP(S) 사이트에서 값 없는 요청·쿠키 메타데이터를 관찰하고 약관·개인정보 위험을 로컬에서 분석합니다.",
    actionTitle: "unveily",
    languageLabel: "언어",
    languageAuto: "자동",
    languageKorean: "한국어",
    languageEnglish: "English",
    popupTitle: "unveily",
    popupSourceDefault: "현재 페이지 또는 붙여넣은 텍스트를 분석합니다.",
    menuCollapse: "메뉴 접기",
    menuExpand: "메뉴 열기",
    analysisMenuLabel: "분석 방식",
    analyzePage: "현재 페이지 분석",
    analyzeCookies: "쿠키 분석",
    analyzePaste: "붙여넣기 분석",
    enableCompanionOverlay: "컴패니언 오버레이 켜기",
    disableCompanionOverlay: "컴패니언 오버레이 끄기",
    companionOverlayDisclosure: "켜면 모든 지원 HTTP(S) 페이지의 웹사이트 DOM에 최근 분석 위험도 오버레이를 표시합니다. 사이트가 오버레이를 감지하거나 가릴 수 있으며, 알 수 없음은 안전 판정이 아닙니다.",
    saveSnapshot: "기준 저장",
    resetObservation: "관찰 초기화",
    exportMarkdown: "Markdown 저장",
    exportJson: "JSON 저장",
    savePolicy: "정책 변경 감시 시작",
    policyMonitoringDisclosure: "저장하면 지금 정책 호스트에 다시 접속합니다. 이후 자동 변경 확인은 URL별 최대 6시간에 한 번이며 브라우저 상태에 따라 늦어질 수 있습니다. 사용자가 ‘변경 확인’을 누르면 6시간 안에도 다시 접속합니다. 요청에는 쿠키·로그인 자격 증명이 포함되지 않지만 정책 호스트에 IP 주소, User-Agent, 요청 시각이 노출됩니다. 저장된 정책을 삭제하면 이 URL의 감시가 중지됩니다.",
    deletePolicy: "감시 중지 및 저장본 삭제",
    checkPolicies: "변경 확인",
    pasteLabel: "약관 또는 개인정보처리방침 원문",
    pastePlaceholder: "분석할 약관이나 개인정보처리방침을 붙여넣으세요.",
    disclaimer: "규칙 기반 1차 점검입니다. 법률 자문이나 보안 진단을 대체하지 않습니다.",
    severityHigh: "높음",
    severityMedium: "주의",
    severityLow: "낮음",
    statusAnalysisComplete: "분석 완료: 약 $1개 단어",
    statusAnalysisCompleteNoObservation: "문서 분석 완료: 약 $1개 단어. 이 사이트의 상시 관찰이 중지되어 네트워크·쿠키 비교는 비어 있습니다.",
    statusAnalyzingPage: "현재 페이지 텍스트와 네트워크 요청을 읽는 중입니다.",
    statusNoActiveTab: "활성화된 탭을 찾을 수 없습니다.",
    statusUnsupportedPageScheme: "현재 탭은 분석 대상이 아닙니다. 웹사이트(http/https) 탭에서 실행하세요.",
    statusPageScriptUnavailable: "현재 페이지에서 분석 스크립트를 찾지 못했습니다. 페이지 이동 직후거나 보안 제한 페이지일 수 있습니다. 새로고침 후 잠시 후 다시 시도하세요.",
    statusNoPagePayload: "현재 탭이 응답하지 않습니다. 페이지를 새로고침 후 다시 시도하세요.",
    statusPageChangedDuringAnalysis: "분석 중 페이지가 바뀌어 이전 페이지의 결과를 폐기했습니다. 현재 페이지에서 다시 실행하세요.",
    statusPageReadFailed: "현재 페이지를 읽지 못했습니다. 페이지를 새로고침한 뒤 다시 시도하거나 붙여넣기 분석을 사용하세요.",
    statusCookieAnalyzing: "쿠키 배너, 허용 선택지, 저장소 동작을 읽는 중입니다.",
    statusCookieComplete: "쿠키 분석 완료: 동의 UI $1, 쿠키 $2개",
    statusCookieObservationUnavailable: "이 사이트의 상시 관찰이 중지되어 누적 네트워크·쿠키 동작을 비교할 수 없습니다.",
    statusCookieFailed: "쿠키 분석을 실행하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.",
    statusPolicySaved: "정책 변경 감시를 시작했습니다. 지금 다시 불러온 기준을 로컬에 저장했으며 이 URL을 이후 최대 6시간에 한 번 확인합니다.",
    statusPolicyRefetchFailed: "정책 URL을 안전하게 다시 불러오지 못해 저장하지 않았습니다. 페이지가 공개된 HTTPS 정책 문서인지 확인한 뒤 다시 시도하세요.",
    statusPolicyRequiresUrl: "붙여넣은 텍스트는 URL이 없어 정책 스냅샷으로 저장할 수 없습니다.",
    statusPolicyRequiresHttps: "정책 변경 감시에는 자격 증명·fragment·알 수 없는 query parameter가 없는 안전한 HTTPS 정책 URL이 필요합니다. 현재 페이지 분석은 계속 사용할 수 있습니다.",
    statusNeedPolicyAnalysis: "정책 문서로 판정된 URL 페이지를 먼저 분석하세요.",
    statusNeedPageAnalysis: "먼저 현재 페이지 분석을 실행하세요.",
    statusPolicyDeleted: "저장된 정책을 삭제하고 이 URL의 변경 감시를 중지했습니다.",
    statusPolicyDeleteFailed: "삭제할 저장본의 사이트를 찾지 못했습니다.",
    statusCheckingPolicies: "저장된 정책 URL을 확인하는 중입니다.",
    statusPoliciesChecked: "정책 확인 완료: $1개 확인, $2개 변경, $3개 알림, $4개 실패",
    statusPoliciesCheckFailed: "저장된 정책 확인에 실패했습니다.",
    statusJsonSaved: "JSON 리포트를 저장했습니다.",
    statusMarkdownSaved: "Markdown 리포트를 저장했습니다.",
    statusObservationSaved: "현재 관찰 상태를 기준으로 저장했습니다. 동의 선택 후 다시 분석하세요.",
    statusObservationSaveFailed: "기준 저장에 실패했습니다.",
    statusObservationReset: "관찰 데이터를 초기화했습니다. 페이지를 새로고침하거나 동의 선택 후 다시 분석하세요.",
    statusObservationResetFailed: "관찰 초기화에 실패했습니다.",
    statusLanguageUpdated: "언어가 변경되어 즉시 적용됩니다. 보고서는 새로 분석하면 반영된 언어로 다시 표시됩니다.",
    statusCompanionOverlayEnabled: "모든 지원 웹페이지에서 컴패니언 오버레이를 켰습니다.",
    statusCompanionOverlayDisabled: "컴패니언 오버레이를 껐습니다.",
    statusCompanionOverlayUpdateFailed: "컴패니언 오버레이 설정을 변경하지 못했습니다. 팝업을 다시 열어 재시도하세요.",
    statusObservationSettingsOpenFailed: "상시 관찰 설정 화면을 열지 못했습니다. 확장 프로그램 세부정보에서 옵션을 열어주세요.",
    pastedTextSource: "붙여넣은 텍스트",
    currentPageSource: "현재 페이지",
    cookieAnalysisSource: "쿠키 분석",
    detected: "감지",
    notDetected: "없음",
    notAvailable: "사용 불가",
    exists: "있음",
    unclear: "불명확",
    noClearSignal: "명확한 위험 신호가 감지되지 않았습니다.",
    riskLevelTitle: "위험도",
    cookieRiskTitle: "쿠키 위험도",
    dataCategoriesTitle: "수집 가능 데이터",
    riskClausesTitle: "주의할 조항",
    protectionsTitle: "확인된 보호 장치",
    policyEvidenceTitle: "정책 근거 구조화",
    missingEvidenceTitle: "명확히 찾지 못한 항목",
    policyChangeTitle: "저장한 처리방침이 바뀌었어요",
    previousSavedAt: "전에 저장한 때",
    changeStatus: "변경 상태",
    changed: "변경됨",
    unchanged: "동일",
    sectionDiffsTitle: "섹션 변경 내용",
    before: "이전",
    after: "현재",
    behaviorAlignmentTitle: "실제 동작 정합도",
    alignmentScore: "정합도",
    level: "수준",
    jurisdictionTitle: "적용 기준",
    jurisdiction: "관할권",
    confidence: "판정 신뢰도",
    snapshotComparisonTitle: "스냅샷 비교",
    additionalRequests: "추가 요청",
    additionalCookies: "추가 쿠키",
    policyNotificationChangedSection: "바뀐 부분",
    policyNotificationNewRisk: "새로 생긴 내용",
    policyNotificationDefault: "중요한 내용이 바뀌었어요. 열어서 확인해 보세요",
    policyTextChangedTitle: "문서 내용이 바뀌었어요",
    policyTextChangedAdvice: "바뀐 부분과 새로 생긴 내용을 확인해 보세요",
    policySectionChangedTitle: "중요한 부분이 바뀌었어요",
    policySectionChangedAdvice: "다른 회사에 주는 정보, 쿠키, 해외로 보내는 정보, 보관 기간이 바뀌었는지 먼저 확인해 보세요",
    policyNewRiskTitle: "걱정할 내용이 새로 생겼어요",
    policyNewRiskAdvice: "저장할 때는 없던 내용이에요. 열어서 확인해 보세요",
    consentComparisonTitle: "동의 선택 비교",
    consentUi: "동의 UI",
    rejectOption: "거부 선택지",
    trackingActions: "추적성 동작",
    cookieDefaultEnabledSuffix: " 기본 켜짐.",
    cookieInferredSuffix: " 추정.",
    cookieChoicesTitle: "쿠키 허용 선택지",
    warningSignalsTitle: "주의 신호",
    allowedItemsTitle: "허용되는 항목",
    checkPointsTitle: "확인할 점",
    cookieStorageTitle: "쿠키/저장소 비교",
    cookieChanges: "쿠키 변경",
    storageKeys: "저장소 키",
    signupFormTitle: "회원가입 폼 비교",
    allFields: "전체 입력 필드",
    sensitiveFields: "개인정보성 필드",
    detectedFieldsTitle: "감지된 입력 항목",
    networkTitle: "네트워크 동작 비교",
    observedRequests: "관찰 요청",
    thirdPartyDomains: "제3자 도메인",
    vendorClassificationTitle: "벤더 분류",
    detectedThirdPartyDomainsTitle: "감지된 제3자 도메인",
    targetTitle: "분석 대상",
    page: "페이지",
    cookieChoicesCount: "동의 선택지",
    cookieBeforeChoiceSummaryHigh: "광고/분석 쿠키, 동의 전 추적, 또는 정책과 실제 동작 불일치 가능성이 있습니다. 모두 허용 전에 선택지별 허용 항목을 확인하세요.",
    cookieBeforeChoiceSummaryMedium: "일부 선택 쿠키나 설정 숨김 가능성이 있습니다. 필수 쿠키만 허용할 수 있는지 확인하는 것이 안전합니다.",
    cookieBeforeChoiceSummaryLowEmpty: "현재 관찰된 쿠키와 추적성 요청이 적어 위험 신호가 낮습니다.",
    cookieBeforeChoiceSummaryLow: "현재 관찰된 쿠키 선택지와 저장소 동작에서 큰 위험 신호는 감지되지 않았습니다.",
    noDetectedDataCategories: "명확히 감지된 항목이 없습니다. 수집 항목 표가 별도로 있는지 확인하세요.",
    noPolicyRisks: "주요 위험 패턴은 감지되지 않았습니다.",
    noPositiveSignals: "삭제권, 보안 조치, 보유 기간 같은 긍정 신호가 명확히 감지되지 않았습니다.",
    noSavedPolicySnapshot: "이 사이트의 저장된 정책 스냅샷이 없습니다. 현재 정책을 저장하면 다음 분석부터 변경을 감지합니다.",
    noPolicyChanges: "저장된 정책과 현재 정책의 주요 변경은 감지되지 않았습니다.",
    noAlignmentFindings: "관찰된 동작과 정책 근거의 정합성이 높습니다.",
    noJurisdictionFindings: "자동 적용된 기준에서 추가 경고는 감지되지 않았습니다.",
    noPolicyEvidence: "구조화 가능한 정책 근거를 찾지 못했습니다.",
    noSnapshot: "기준 저장 후 다시 분석하면 이후 발생한 추적 요청과 쿠키를 따로 비교합니다.",
    noDeltaTracking: "기준 저장 이후 새 추적 동작은 감지되지 않았습니다.",
    noConsentConflict: "동의 UI와 추적 동작 사이의 명확한 충돌은 감지되지 않았습니다.",
    noCookieChoiceClassified: "감지된 쿠키 선택지를 분류하지 못했습니다. 설정 버튼 안의 항목을 직접 확인하세요.",
    noAllowedItems: "명확히 분류된 허용 항목이 없습니다.",
    noExtraConcerns: "추가 위험 신호가 명확히 감지되지 않았습니다.",
    noStorageConflict: "쿠키와 브라우저 저장소에서 큰 충돌 신호는 감지되지 않았습니다.",
    noFormConflict: "폼 입력 항목은 정책의 수집 항목과 크게 충돌하지 않습니다.",
    noSensitiveFormFields: "민감한 폼 입력 항목이 감지되지 않았습니다.",
    noNetworkConflict: "현재까지 감지된 네트워크 동작은 정책과 크게 충돌하지 않습니다.",
    noThirdPartyDomain: "제3자 도메인이 감지되지 않았습니다.",
    noVendors: "분류된 벤더가 없습니다.",
    optionTitle: "unveily 설정",
    optionsHeading: "unveily 개인정보 및 로컬 설정",
    optionsDescription: "상시 관찰은 기본으로 켜져 있습니다. 모든 허용된 HTTP/HTTPS 사이트에서 값 없는 요청·쿠키 메타데이터를 처리하고, 사용자 입력·편집 영역을 제외한 제한된 표시 텍스트로 정책 가능성을 로컬에서 판정합니다. 관찰 기록은 이 브라우저에만 저장됩니다. 정책으로 보일 때만 제한된 발췌문이 서비스 워커로 전달되며 관찰 기록이나 원격 서버에는 저장·전송되지 않습니다. 이 자동 메타데이터 관찰과 텍스트 스캔은 아래에서 함께 끄거나 사이트별로 제외할 수 있습니다.",
    vendorName: "벤더명",
    vendorPlaceholder: "예: NICE 본인인증",
    domainPatterns: "도메인 패턴",
    domainPatternsPlaceholder: "예: niceid.co.kr, nice.co.kr",
    category: "카테고리",
    riskRole: "위험/역할",
    requiredPolicySections: "필요 정책 섹션",
    processors: "처리위탁",
    purpose: "수집 목적",
    security: "보안 조치",
    cookiesTracking: "쿠키/행태정보",
    thirdParty: "제3자 제공",
    overseasTransfer: "국외 이전",
    save: "저장",
    cancel: "취소",
    savedRules: "저장된 룰",
    savedSnapshots: "저장된 정책 변경 감시",
    noSavedRules: "저장된 사용자 룰이 없습니다.",
    noSavedSnapshots: "저장된 정책 변경 감시가 없습니다.",
    policyCheckNeverAttempted: "자동 변경 확인 기록이 없습니다.",
    policyCheckLastSucceeded: "마지막 자동 확인 성공: $1",
    policyCheckLastFailed: "마지막 자동 확인 실패: $1 · 연속 $2회 · 원인: $3",
    policyCheckErrorNetwork: "네트워크 연결",
    policyCheckErrorTimeout: "응답 시간 초과",
    policyCheckErrorHttpStatus: "서버 응답 상태",
    policyCheckErrorRedirect: "허용되지 않은 리디렉션",
    policyCheckErrorContentType: "지원하지 않는 문서 형식",
    policyCheckErrorResponseTooLarge: "문서 크기 제한 초과",
    policyCheckErrorInvalidUrl: "안전하지 않거나 유효하지 않은 URL",
    policyCheckErrorNotPolicy: "정책 문서로 확인되지 않음",
    policyCheckErrorUnknown: "분류되지 않은 오류",
    edit: "수정",
    delete: "삭제",
    statusRuleInvalid: "벤더명, 도메인 패턴, 필요 정책 섹션을 확인하세요.",
    statusRuleSaved: "로컬 사용자 룰을 저장했습니다.",
    statusRuleDeleted: "로컬 사용자 룰을 삭제했습니다.",
    statusRuleLoaded: "수정할 룰을 불러왔습니다.",
    statusSnapshotDeleted: "저장된 정책을 삭제하고 해당 URL의 변경 감시를 중지했습니다.",
    statusStorageFailed: "로컬 저장소 작업에 실패했습니다. 확장 프로그램을 다시 열고 시도하세요.",
    statusStorageIsolationUnavailable: "로컬 저장소를 신뢰 컨텍스트로 격리하지 못했습니다. 상시 관찰과 저장된 설정·정책 감시는 중지됩니다. 저장 데이터를 사용하지 않는 현재 페이지·쿠키·붙여넣기 분석과 결과 내보내기는 계속 사용할 수 있지만 누적 관찰 비교는 비어 있습니다.",
    confirmDeleteRule: "이 사용자 룰을 삭제할까요?",
    confirmDeleteSnapshot: "이 저장된 정책을 삭제하고 해당 URL의 변경 감시를 중지할까요?",
    observationControlsTitle: "상시 관찰 제어",
    observationControlsDescription: "관찰 기록은 값 없는 제한된 메타데이터이며 최상위 사이트 이동 시 분리됩니다. 관찰을 끄거나 정확한 origin을 제외하면 해당 세션 기록도 삭제됩니다.",
    observationEnabledLabel: "HTTP/HTTPS 사이트 상시 관찰 사용",
    excludedOriginsLabel: "관찰 제외 사이트",
    excludedOriginsPlaceholder: "예: https://bank.example.com (한 줄에 하나)",
    saveObservationSettings: "관찰 설정 저장",
    statusObservationOriginsTooMany: "관찰 제외 사이트는 최대 100개까지 저장할 수 있습니다. 항목을 줄인 뒤 다시 저장하세요.",
    statusObservationOriginInvalid: "유효하지 않은 제외 사이트가 있습니다. 각 줄에 경로 없이 HTTP(S) origin 또는 호스트를 입력하세요.",
    statusObservationSettingsSaved: "관찰 설정을 저장했습니다. 제외된 사이트의 기존 세션 데이터도 삭제됩니다.",
    behaviorFinding_tracking_after_reject_title: "거부했는데도 추적이 계속돼요",
    behaviorFinding_tracking_after_reject_detail: "쿠키를 거부한 뒤에도 광고·분석 회사 $1곳($2)에 방문 기록을 보냈어요",
    behaviorFinding_tracking_after_reject_detail_cookies: "쿠키를 거부한 뒤에도 추적용 쿠키 $1개가 새로 저장됐어요",
    behaviorFinding_tracking_after_reject_action: "이 사이트의 쿠키를 지우고, 브라우저 설정에서 서드파티 쿠키를 차단하세요",
    behaviorFinding_ads_before_choice_optin_title: "동의하기 전부터 광고 추적을 해요",
    behaviorFinding_ads_before_choice_optin_detail: "쿠키를 고르기도 전에 광고 회사 $1곳($2)에 방문 기록을 보냈어요. 이 지역에서는 먼저 동의를 받아야 해요",
    behaviorFinding_ads_before_choice_optin_action: "쿠키 배너에서 '거부'를 누르고, 브라우저 설정에서 서드파티 쿠키를 차단하세요",
    behaviorFinding_no_reject_option_optin_title: "쿠키 배너에 거부 버튼이 없어요",
    behaviorFinding_no_reject_option_optin_detail: "허용 버튼만 바로 보이고 거부 버튼은 없어요. 이 지역에서는 거부도 허용만큼 쉬워야 해요",
    behaviorFinding_no_reject_option_optin_action: "배너의 설정 화면에서 광고·분석 항목을 끄고 저장하세요",
    behaviorFinding_many_ad_vendors_title: "여러 광고 회사가 방문 기록을 받아 가요",
    behaviorFinding_many_ad_vendors_detail: "아무것도 고르기 전에 광고·기록 회사 $1곳($2)이 이 방문을 알게 됐어요",
    behaviorFinding_many_ad_vendors_action: "브라우저 설정에서 서드파티 쿠키를 차단하면 크게 줄일 수 있어요",
    behaviorFinding_ad_vendors_title: "광고 회사에 방문 기록을 보내요",
    behaviorFinding_ad_vendors_detail: "광고 회사 $1곳($2)에 방문 기록을 보내요",
    behaviorFinding_ad_vendors_action: "브라우저 설정에서 서드파티 쿠키를 차단하면 줄일 수 있어요",
    behaviorFinding_session_replay_title: "화면 사용을 기록하는 도구가 있어요",
    behaviorFinding_session_replay_detail: "기록 도구($2)가 이 페이지에서 누르고 스크롤하는 움직임을 기록해요. 입력한 내용까지 기록하는 경우도 있어요",
    behaviorFinding_session_replay_action: "카드 번호처럼 민감한 내용은 입력할 때 조심하세요. 콘텐츠 차단 확장 프로그램을 쓰면 막을 수 있어요",
    behaviorFact_adVendors: "광고 회사: $1",
    behaviorFact_analyticsVendors: "방문 통계 도구: $1",
    behaviorFact_replayVendors: "화면 기록 도구: $1",
    behaviorFact_otherHosts: "그 밖의 외부 서버 $1곳(이미지·글꼴·결제 등)",
    behaviorFact_firstPartyHosts: "이 사이트 자체 서버 $1곳",
    behaviorFact_firstPartyOnly: "이 사이트 자체 서버만 썼어요",
    behaviorFact_cookies: "쿠키 $1개 중 추적용 $2개",
    behaviorFact_noObservation: "아직 관찰한 내용이 없어요. 페이지를 새로고침한 뒤 다시 열어 보세요",
    behaviorJurisdiction_optin: "먼저 동의를 받아야 하는 지역(유럽·영국 등) 기준으로 봤어요",
    behaviorJurisdiction_kr: "한국 기준(알리고, 원하면 거부할 수 있게 하는 방식)으로 봤어요",
    behaviorJurisdiction_other: "쿠키 배너를 따로 요구하지 않는 지역 기준으로 봤어요",
    behaviorConsent_none: "쿠키 동의 배너는 보이지 않았어요",
    behaviorConsent_banner: "쿠키 동의 배너가 있어요",
    behaviorConsent_frame: "쿠키 동의 창($1)이 있지만 버튼은 읽지 못했어요",
    behaviorConsent_choice_none: "아직 쿠키 선택을 하지 않았어요",
    behaviorConsent_choice_accepted: "쿠키를 허용했어요",
    behaviorConsent_choice_rejected: "쿠키를 거부했어요",
    behaviorConsent_choice_earlier: "이전 방문에서 쿠키 선택을 이미 하셨어요",
    verdictArea_behavior: "이 사이트가 하는 일",
    verdictArea_policy: "개인정보 처리방침",
    verdictArea_terms: "이용약관",
    verdictState_not_found: "문서를 찾지 못했어요",
    verdictState_unreadable: "문서를 읽지 못했어요",
    verdictState_loading: "문서를 읽는 중이에요",
    verdictState_not_policy: "읽은 문서가 처리방침·약관처럼 보이지 않아요",
    verdictAction_reject_in_banner: "쿠키 배너에서 '거부'를 누르세요",
    verdictAction_block_third_party_cookies: "브라우저 설정에서 서드파티 쿠키를 차단하세요",
    verdictAction_turn_off_personalized_ads: "사이트 설정에서 맞춤형 광고를 끄세요",
    verdictAction_read_terms_clause: "약관에서 위험으로 표시된 조항을 읽어 보세요",
    verdictAction_nothing_needed: "따로 하실 일은 없어요",
    verdictFact_policyNamesVendors: "접속한 광고 회사 중 처리방침에 이름이 나온 곳 $1곳, 나오지 않은 곳 $2곳",
    verdictFinding_contacted_ad_vendor_unnamed_title: "처리방침에 없는 광고 회사에 정보를 보내요",
    verdictFinding_contacted_ad_vendor_unnamed_detail: "처리위탁 항목이 있는데도 이 광고 회사는 이름이 없어요: $1",
    verdictFinding_contacted_ad_vendor_unnamed_action: "사이트에 어떤 회사에 정보를 맡기는지 문의해 보세요",
    behaviorHygiene_title: "사이트 운영자 참고: 쿠키 보안 설정",
    behaviorHygiene_note: "이 항목은 판정에 반영하지 않아요",
    behaviorHygiene_cookie_not_secure: "Secure 속성이 없는 자체 쿠키 $1개: $2",
    behaviorHygiene_cookie_samesite_none: "SameSite=None으로 설정된 자체 쿠키 $1개: $2",
    verdictLevel_low: "낮음",
    verdictLevel_medium: "주의",
    verdictLevel_high: "높음",
    verdictLevel_unknown: "판단 보류",
    verdictLoading: "이 사이트를 살펴보는 중이에요…",
    verdictPending: "처리방침과 약관을 마저 읽는 중이에요",
    verdictPartial: "찾지 못했거나 읽지 못한 문서는 빼고 판단했어요",
    verdictHeadline_low: "특별히 걱정할 점을 찾지 못했어요",
    verdictHeadline_unknown: "판단할 만큼 정보를 찾지 못했어요",
    verdictHeadline_tracking_after_reject: "쿠키를 거부했는데도 추적이 계속돼요",
    verdictHeadline_ads_before_choice_optin: "동의하기 전부터 광고 회사 $1곳($2)에 방문 기록을 보내요",
    verdictHeadline_no_reject_option_optin: "쿠키 배너에 거부 버튼이 없어요",
    verdictHeadline_many_ad_vendors: "광고·기록 회사 $1곳($2)이 방문 기록을 받아 가요",
    verdictHeadline_ad_vendors: "광고 회사 $1곳($2)에 방문 기록을 보내요",
    verdictHeadline_session_replay: "화면 기록 도구($2)가 이 페이지 사용을 기록해요",
    verdictUnsupported_title: "이 페이지는 살펴볼 수 없어요",
    verdictUnsupported_detail: "웹사이트를 연 탭에서 다시 눌러 주세요. ⋯ 메뉴에서 글을 붙여 넣어 분석할 수도 있어요.",
    verdictReadFailed_title: "이 페이지를 읽지 못했어요",
    verdictPageChanged_title: "페이지가 바뀌었어요",
    verdictState_observation_off: "사이트 활동 살펴보기가 꺼져 있어요",
    verdictUnreadable_REDIRECTED: "다른 주소로 넘어가는 링크예요. 열어 둔 뒤 unveily 아이콘을 다시 눌러 주세요",
    verdictUnreadable_TOO_LITTLE_TEXT: "바로 읽을 수 있는 글이 거의 없어요. 열어 둔 뒤 unveily 아이콘을 다시 눌러 주세요",
    verdictUnreadable_NOT_POLICY: "링크된 페이지가 처리방침·약관처럼 보이지 않아요",
    verdictUnreadable_other: "지금은 불러오지 못했어요",
    verdictFact_dataCategories: "개인정보 $1가지를 다룬다고 적혀 있어요(민감한 정보 $2가지)",
    verdictFact_baselineDelta: "저장해 둔 뒤 요청 $1개, 쿠키 $2개가 새로 생겼어요",
    listMore: "외 $1곳",
    summaryAds: "광고 회사 $1곳",
    summaryAnalytics: "방문 통계 $1곳",
    summaryReplay: "화면 기록 $1곳",
    summaryNoTrackers: "광고·추적 회사로 가는 연결은 없었어요",
    summaryMoreConcerns: "외 $1가지",
    summaryNoConcerns: "특별히 걱정할 내용은 없어요",
    summaryGoodPoints: "좋은 점 $1가지",
    evidenceLabel: "이 문장 때문이에요",
    evidenceHostsLabel: "연결된 주소",
    meaningLabel: "무슨 뜻이냐면",
    adviceLabel: "할 수 있는 일",
    factsTitle: "참고",
    positivesTitle: "좋은 점",
    actionsTitle: "할 수 있는 일",
    openDocument: "원문 열기",
    openDocumentUnreadable: "열어서 보기",
    retryDocument: "다시 시도",
    popupSettings: "설정",
    popupMore: "도구 더 보기",
    popupFooter: "모든 분석은 내 브라우저 안에서만 해요 · 법률 자문이 아니에요",
    menuPaste: "글을 붙여 넣어 분석",
    menuExportMarkdown: "결과 저장 (Markdown)",
    menuExportJson: "결과 저장 (JSON)",
    menuWatchPolicy: "이 문서가 바뀌면 알림 받기",
    menuWatchPolicyHint: "약 6시간마다 쿠키 없이 이 주소를 다시 확인해요",
    menuWatchPolicyUnavailable: "처리방침·약관 페이지를 열었을 때 쓸 수 있어요",
    menuStopWatching: "이 문서 알림 그만 받기",
    menuCheckPolicies: "알림 받는 문서가 바뀌었는지 지금 확인",
    menuSaveBaseline: "지금 상태 저장해 두기",
    menuResetObservation: "이 페이지 기록 지우고 다시 보기",
    menuOverlay: "페이지에 위험도 배지 표시",
    menuOverlayOn: "켜짐",
    menuOverlayOff: "꺼짐",
    pasteBack: "이 사이트 결과로 돌아가기",
    pasteHint: "처리방침이나 약관을 붙여 넣으면 바로 분석해요",
    statusBaselineSaved: "지금 상태를 저장했어요. 다음에 열면 그 뒤에 새로 생긴 요청과 쿠키를 알려 줘요",
    statusRecordCleared: "이 페이지 기록을 지웠어요. 페이지를 새로 고치면 처음부터 다시 살펴봐요",
    verdictBehavior_noActivity: "아직 살펴본 활동이 없어요. 페이지를 새로 고친 뒤 unveily를 다시 눌러 주세요",
    popupError_noTab: "열린 탭을 찾지 못했어요. 웹사이트를 연 뒤 unveily를 다시 눌러 주세요",
    popupError_pageChanged: "살펴보는 사이에 페이지가 바뀌었어요. unveily를 다시 눌러 주세요",
    popupError_scriptUnavailable: "이 페이지를 읽을 준비가 안 됐어요. 페이지를 새로 고친 뒤 unveily를 다시 눌러 주세요",
    popupError_noResponse: "페이지가 대답하지 않았어요. 페이지를 새로 고친 뒤 unveily를 다시 눌러 주세요",
    popupError_readFailed: "이 페이지를 읽지 못했어요. 페이지를 새로 고친 뒤 다시 눌러 주세요. ⋯ 메뉴에서 글을 붙여 넣어 분석할 수도 있어요",
    popupStorageUnavailable: "설정을 안전하게 읽지 못해 저장이 필요한 기능은 꺼 두었어요. 이 페이지를 살펴보는 기능은 그대로 쓸 수 있어요",
    pasteFieldLabel: "처리방침이나 약관 글",
    pasteFieldPlaceholder: "여기에 붙여 넣어 주세요",
    statusPageBadgeOn: "이제 웹페이지에 위험도 배지를 표시해요",
    statusPageBadgeOff: "웹페이지에 위험도 배지를 표시하지 않아요",
    statusPageBadgeFailed: "배지 설정을 바꾸지 못했어요. unveily를 다시 열고 시도해 주세요",
    statusOpenFailed: "문서를 열지 못했어요",
    statusSettingsOpenFailed: "설정을 열지 못했어요. 확장 프로그램 관리 화면에서 unveily의 옵션을 열어 주세요",
    statusWatchNeedsUrl: "붙여 넣은 글은 주소가 없어서 알림을 받을 수 없어요",
    statusWatchNeedsHttps: "https로 열린 처리방침·약관 페이지만 알림을 받을 수 있어요",
    statusWatchStarted: "이 문서를 지켜보기 시작했어요. 약 6시간마다 확인하고 바뀌면 알려 드려요",
    statusWatchFailed: "이 문서를 다시 불러오지 못해 알림을 켜지 못했어요",
    statusSaveFailed: "저장하지 못했어요. unveily를 다시 열고 시도해 주세요",
    statusWatchStopped: "이 문서 알림을 끄고 저장해 둔 사본도 지웠어요",
    statusWatchStopFailed: "알림을 받고 있는 문서가 아니에요",
    statusCheckingWatched: "알림 받는 문서를 확인하는 중이에요…",
    statusWatchedChecked: "문서 $1개를 확인했어요. 바뀐 문서 $2개, 보낸 알림 $3개, 확인하지 못한 문서 $4개",
    statusWatchedCheckFailed: "알림 받는 문서를 확인하지 못했어요",
    statusNothingToSave: "저장할 결과가 아직 없어요",
    statusResultSaved: "결과를 파일로 저장했어요",
    statusBaselineSaveFailed: "지금 상태를 저장하지 못했어요",
    statusRecordClearFailed: "기록을 지우지 못했어요",
    // On-page badge (companionOverlay.js); the worker sends these words.
    overlayTitle: "unveily 위험도",
    overlayAriaReady: "unveily 위험도 $1, $2/100",
    overlayStatus_unknown: "아직 이 페이지의 결과가 없어요. 결과가 없다고 안전하다는 뜻은 아니에요",
    overlayStatus_analyzing: "이 페이지를 살펴보는 중이에요",
    overlayStatus_paused: "사이트 활동 살펴보기가 꺼져 있어요",
    overlayStatus_excluded: "이 사이트는 살펴보지 않도록 설정했어요",
    overlayStatus_unsupported: "이 페이지는 살펴볼 수 없어요",
    overlayStatus_unavailable: "지금은 결과를 불러올 수 없어요",
    policyChangeTitleTerms: "저장한 약관이 바뀌었어요",
    // A saved state is stored as one of these keys, never as text.
    snapshotLabelUser: "내가 저장한 상태",
    snapshotLabelBaseline: "저장한 상태",
    // Saved results (report.js).
    reportTitle: "unveily 결과",
    reportSavedAt: "저장한 때",
    reportPage: "페이지",
    reportAddress: "주소",
    reportVerdictTitle: "결론",
    reportNote: "규칙에 따라 자동으로 살펴본 결과예요. 법률 자문이나 보안 진단을 대신하지 않아요",
    // Kinds and roles of the companies a site contacts (vendorRules.js).
    vendorCategory_authentication: "로그인·본인 확인",
    vendorCategory_payment: "결제",
    vendorCategory_analytics: "방문 분석",
    vendorCategory_advertising: "광고",
    vendorCategory_support: "고객 상담",
    vendorCategory_error_monitoring: "오류 확인",
    vendorCategory_cdn_security: "콘텐츠 전송·보안",
    vendorCategory_hosting: "서버 운영",
    vendorCategory_security: "보안",
    vendorCategory_unknown: "분류되지 않음",
    vendorRole_processor: "사이트 대신 일하는 회사",
    vendorRole_tracking: "추적",
    vendorRole_infrastructure: "기반 서비스",
    vendorRole_unknown: "분류되지 않음"
  },
  en: {
    appName: "unveily",
    appDescription: "By default, observes value-free request and cookie metadata on all HTTP(S) sites and analyzes terms and privacy risks locally.",
    actionTitle: "unveily",
    languageLabel: "Language",
    languageAuto: "Auto",
    languageKorean: "Korean",
    languageEnglish: "English",
    popupTitle: "unveily",
    popupSourceDefault: "Analyze the current page or pasted text.",
    menuCollapse: "Hide menu",
    menuExpand: "Show menu",
    analysisMenuLabel: "Analysis section",
    analyzePage: "Analyze page",
    analyzeCookies: "Cookie analysis",
    analyzePaste: "Paste analysis",
    enableCompanionOverlay: "Turn on companion overlay",
    disableCompanionOverlay: "Turn off companion overlay",
    companionOverlayDisclosure: "When enabled, shows the latest analysis risk overlay in the website DOM on every supported HTTP(S) page. Sites can detect or cover it, and unknown does not mean safe.",
    saveSnapshot: "Save baseline",
    resetObservation: "Reset observation",
    exportMarkdown: "Save Markdown",
    exportJson: "Save JSON",
    savePolicy: "Start policy monitoring",
    policyMonitoringDisclosure: "Saving refetches this policy host now. Automatic change checks then contact each URL at most once every six hours (the browser may delay checks). Choosing ‘Check changes’ can contact it again within six hours. Requests omit cookies and login credentials, but reveal your IP address, User-Agent, and request time to the policy host. Deleting the saved policy stops monitoring that URL.",
    deletePolicy: "Stop monitoring & delete",
    checkPolicies: "Check changes",
    pasteLabel: "Terms or privacy policy text",
    pastePlaceholder: "Paste the terms or privacy policy text to analyze.",
    disclaimer: "This is a rule-based first-pass review. It is not legal advice or a security audit.",
    severityHigh: "High",
    severityMedium: "Caution",
    severityLow: "Low",
    statusAnalysisComplete: "Analysis complete: about $1 words",
    statusAnalysisCompleteNoObservation: "Document analysis complete: about $1 words. Passive observation is paused for this site, so network and cookie comparisons are empty.",
    statusAnalyzingPage: "Reading page text and network activity.",
    statusNoActiveTab: "Could not find the active tab.",
    statusUnsupportedPageScheme: "Current tab is not supported for analysis. Open an http/https page.",
    statusPageScriptUnavailable: "Could not locate analysis script in the current page. The page may be newly loaded or restricted. Refresh and retry after a moment.",
    statusNoPagePayload: "The current tab did not return page data. Refresh and retry.",
    statusPageChangedDuringAnalysis: "The page changed during analysis, so the stale result was discarded. Run it again on the current page.",
    statusPageReadFailed: "Could not read the current page. Refresh and retry, or use paste analysis.",
    statusCookieAnalyzing: "Reading cookie banner, consent choices, and storage activity.",
    statusCookieComplete: "Cookie analysis complete: consent UI $1, cookies $2",
    statusCookieObservationUnavailable: "Passive observation is paused for this site, so accumulated network and cookie behavior cannot be compared.",
    statusCookieFailed: "Could not run cookie analysis. Refresh the page and try again.",
    statusPolicySaved: "Policy monitoring started. A freshly fetched baseline was saved locally, and this URL will be checked at most once every six hours afterward.",
    statusPolicyRefetchFailed: "The policy URL could not be fetched safely, so no snapshot was saved. Confirm that it is a public HTTPS policy document and try again.",
    statusPolicyRequiresUrl: "Pasted text has no URL and cannot be saved as a monitored policy snapshot.",
    statusPolicyRequiresHttps: "Policy monitoring requires a safe HTTPS policy URL without credentials, fragments, or unknown query parameters. Current-page analysis remains available.",
    statusNeedPolicyAnalysis: "Analyze a URL page that is recognized as a policy document first.",
    statusNeedPageAnalysis: "Run current page analysis first.",
    statusPolicyDeleted: "Deleted the saved policy and stopped monitoring this URL.",
    statusPolicyDeleteFailed: "Could not find a saved snapshot for this site.",
    statusCheckingPolicies: "Checking saved policy URLs.",
    statusPoliciesChecked: "Policy check complete: $1 checked, $2 changed, $3 notified, $4 failed",
    statusPoliciesCheckFailed: "Failed to check saved policies.",
    statusJsonSaved: "Saved the JSON report.",
    statusMarkdownSaved: "Saved the Markdown report.",
    statusObservationSaved: "Saved the current observation as a baseline. Choose consent options, then analyze again.",
    statusObservationSaveFailed: "Failed to save the baseline.",
    statusObservationReset: "Cleared observation data. Refresh the page or choose consent options, then analyze again.",
    statusObservationResetFailed: "Failed to reset observation data.",
    statusLanguageUpdated: "Language setting has been applied. Re-run analysis to refresh report text in the selected language.",
    statusCompanionOverlayEnabled: "The companion overlay is on for all supported websites.",
    statusCompanionOverlayDisabled: "The companion overlay is off.",
    statusCompanionOverlayUpdateFailed: "Could not change the companion overlay setting. Reopen the popup and try again.",
    statusObservationSettingsOpenFailed: "Could not open observation settings. Open the extension options from Chrome's extension details.",
    pastedTextSource: "Pasted text",
    currentPageSource: "Current page",
    cookieAnalysisSource: "Cookie analysis",
    detected: "Detected",
    notDetected: "None",
    notAvailable: "Not available",
    exists: "Available",
    unclear: "Unclear",
    noClearSignal: "No clear risk signals detected.",
    riskLevelTitle: "Risk level",
    cookieRiskTitle: "Cookie risk",
    dataCategoriesTitle: "Possible collected data",
    riskClausesTitle: "Clauses to review",
    protectionsTitle: "Detected safeguards",
    policyEvidenceTitle: "Structured policy evidence",
    missingEvidenceTitle: "Not clearly found",
    policyChangeTitle: "A privacy policy you saved has changed",
    previousSavedAt: "Saved before",
    changeStatus: "Change status",
    changed: "Changed",
    unchanged: "Unchanged",
    sectionDiffsTitle: "Section diffs",
    before: "Before",
    after: "Current",
    behaviorAlignmentTitle: "Behavior-policy alignment",
    alignmentScore: "Alignment",
    level: "Level",
    jurisdictionTitle: "Applied standard",
    jurisdiction: "Jurisdiction",
    confidence: "Confidence",
    snapshotComparisonTitle: "Snapshot comparison",
    policyNotificationChangedSection: "Changed parts",
    policyNotificationNewRisk: "Newly added",
    policyNotificationDefault: "Something important changed. Open it to take a look.",
    policyTextChangedTitle: "The document's text changed",
    policyTextChangedAdvice: "Check what changed and what was added.",
    policySectionChangedTitle: "Important parts changed",
    policySectionChangedAdvice: "Check first whether sharing with other companies, cookies, sending data abroad or how long data is kept changed.",
    policyNewRiskTitle: "Something new to worry about",
    policyNewRiskAdvice: "It wasn't there when you saved it. Open it to take a look.",
    additionalRequests: "Additional requests",
    additionalCookies: "Additional cookies",
    cookieDefaultEnabledSuffix: " default-on.",
    cookieInferredSuffix: " inferred.",
    consentComparisonTitle: "Consent choice comparison",
    consentUi: "Consent UI",
    rejectOption: "Reject option",
    trackingActions: "Tracking activity",
    cookieChoicesTitle: "Cookie consent choices",
    warningSignalsTitle: "Warning signals",
    allowedItemsTitle: "Allowed items",
    checkPointsTitle: "Checkpoints",
    cookieStorageTitle: "Cookie/storage comparison",
    cookieChanges: "Cookie changes",
    storageKeys: "Storage keys",
    signupFormTitle: "Signup form comparison",
    allFields: "All input fields",
    sensitiveFields: "Personal-data fields",
    detectedFieldsTitle: "Detected fields",
    networkTitle: "Network behavior comparison",
    observedRequests: "Observed requests",
    thirdPartyDomains: "Third-party domains",
    vendorClassificationTitle: "Vendor classification",
    detectedThirdPartyDomainsTitle: "Detected third-party domains",
    targetTitle: "Analysis target",
    page: "Page",
    cookieChoicesCount: "Consent choices",
    cookieBeforeChoiceSummaryHigh: "Advertising/analytics cookies, pre-choice tracking, or policy-behavior mismatch may exist. Review each choice before accepting all.",
    cookieBeforeChoiceSummaryMedium: "Some optional cookies or hidden settings may exist. Check whether strictly necessary cookies only is available.",
    cookieBeforeChoiceSummaryLowEmpty: "Few cookies and tracking requests were observed, so risk signals are low.",
    cookieBeforeChoiceSummaryLow: "No major risk signals were detected in the observed cookie choices and storage behavior.",
    noDetectedDataCategories: "No clear data category was detected. Check whether there is a separate collected-data table.",
    noPolicyRisks: "No major risky policy patterns detected.",
    noPositiveSignals: "No clear signals for deletion rights, security controls, or retention periods were detected.",
    noSavedPolicySnapshot: "No saved policy snapshot exists for this site. Save the current policy to detect changes next time.",
    noPolicyChanges: "No major change was detected compared with the saved policy.",
    noAlignmentFindings: "Observed behavior appears well aligned with policy evidence.",
    noJurisdictionFindings: "No additional warning was detected under the applied standard.",
    noPolicyEvidence: "Could not find structured policy evidence.",
    noSnapshot: "Save a baseline, then analyze again to compare tracking requests and cookies after that point.",
    noDeltaTracking: "No new tracking activity was detected after the saved baseline.",
    noConsentConflict: "No clear conflict between consent UI and tracking behavior was detected.",
    noCookieChoiceClassified: "Could not classify detected cookie choices. Check the items inside settings manually.",
    noAllowedItems: "No clearly classified allowed items.",
    noExtraConcerns: "No additional clear risk signal detected.",
    noStorageConflict: "No major conflict was detected in cookies or browser storage.",
    noFormConflict: "Form fields do not strongly conflict with policy data categories.",
    noSensitiveFormFields: "No sensitive form fields detected.",
    noNetworkConflict: "Observed network behavior does not strongly conflict with the policy.",
    noThirdPartyDomain: "No third-party domain detected.",
    noVendors: "No classified vendors.",
    optionTitle: "unveily Settings",
    optionsHeading: "unveily privacy and local settings",
    optionsDescription: "Always-on observation is enabled by default. On every allowed HTTP/HTTPS site, it processes value-free request and cookie metadata and locally assesses policy likelihood from bounded visible text that excludes user-input and editable areas. Observation history is stored only in this browser. Only a bounded excerpt from policy-like pages is sent to the service worker; it is not stored in observation history or sent to a remote server. Pause this automatic metadata observation and text scan together, or exclude sites below.",
    vendorName: "Vendor name",
    vendorPlaceholder: "e.g. NICE identity verification",
    domainPatterns: "Domain patterns",
    domainPatternsPlaceholder: "e.g. niceid.co.kr, nice.co.kr",
    category: "Category",
    riskRole: "Risk/role",
    requiredPolicySections: "Required policy sections",
    processors: "Processors",
    purpose: "Purpose",
    security: "Security controls",
    cookiesTracking: "Cookies/tracking",
    thirdParty: "Third-party sharing",
    overseasTransfer: "International transfer",
    save: "Save",
    cancel: "Cancel",
    savedRules: "Saved rules",
    savedSnapshots: "Saved policy monitoring",
    noSavedRules: "No custom rules saved.",
    noSavedSnapshots: "No saved policy monitoring is active.",
    policyCheckNeverAttempted: "No automatic change check has been recorded.",
    policyCheckLastSucceeded: "Last automatic check succeeded: $1",
    policyCheckLastFailed: "Last automatic check failed: $1 · $2 consecutive failures · Cause: $3",
    policyCheckErrorNetwork: "Network connection",
    policyCheckErrorTimeout: "Response timeout",
    policyCheckErrorHttpStatus: "Server response status",
    policyCheckErrorRedirect: "Disallowed redirect",
    policyCheckErrorContentType: "Unsupported document type",
    policyCheckErrorResponseTooLarge: "Document size limit exceeded",
    policyCheckErrorInvalidUrl: "Unsafe or invalid URL",
    policyCheckErrorNotPolicy: "Document was not recognized as a policy",
    policyCheckErrorUnknown: "Unclassified error",
    edit: "Edit",
    delete: "Delete",
    statusRuleInvalid: "Check vendor name, domain patterns, and required policy sections.",
    statusRuleSaved: "Saved the local custom rule.",
    statusRuleDeleted: "Deleted the local custom rule.",
    statusRuleLoaded: "Loaded the rule for editing.",
    statusSnapshotDeleted: "Deleted the saved policy and stopped monitoring that URL.",
    statusStorageFailed: "The local storage operation failed. Reopen the extension and try again.",
    statusStorageIsolationUnavailable: "Local storage could not be restricted to trusted contexts. Always-on observation, saved settings, and policy monitoring are paused. Current-page, cookie, and pasted-text analysis plus report export remain available without saved local data, but accumulated observation comparisons are empty.",
    confirmDeleteRule: "Delete this custom rule?",
    confirmDeleteSnapshot: "Delete this saved policy and stop monitoring that URL?",
    observationControlsTitle: "Always-on observation controls",
    observationControlsDescription: "Observation records are bounded, value-free metadata isolated on top-level navigation. Pausing observation or excluding an exact origin also removes its session records.",
    observationEnabledLabel: "Observe HTTP/HTTPS sites while the extension is enabled",
    excludedOriginsLabel: "Excluded sites",
    excludedOriginsPlaceholder: "Example: https://bank.example.com (one per line)",
    saveObservationSettings: "Save observation settings",
    statusObservationOriginsTooMany: "You can save at most 100 excluded sites. Remove some entries and try again.",
    statusObservationOriginInvalid: "An excluded site is invalid. Enter an HTTP(S) origin or host without a path on each line.",
    statusObservationSettingsSaved: "Saved observation settings. Existing sessions for excluded sites are also removed.",
    behaviorFinding_tracking_after_reject_title: "Tracking went on after you said no",
    behaviorFinding_tracking_after_reject_detail: "After you rejected cookies, the site still sent your visit to ad or analytics companies: $2",
    behaviorFinding_tracking_after_reject_detail_cookies: "After you rejected cookies, tracking cookies were still saved ($1)",
    behaviorFinding_tracking_after_reject_action: "Clear this site's cookies and block third-party cookies in your browser settings.",
    behaviorFinding_ads_before_choice_optin_title: "Ad tracking starts before you agree",
    behaviorFinding_ads_before_choice_optin_detail: "Before you made any cookie choice, the site already sent your visit to ad companies: $2. Here, sites must ask first.",
    behaviorFinding_ads_before_choice_optin_action: "Choose “Reject” in the cookie banner and block third-party cookies in your browser settings.",
    behaviorFinding_no_reject_option_optin_title: "The cookie banner has no “Reject” button",
    behaviorFinding_no_reject_option_optin_detail: "Only “Accept” is offered up front. Here, saying no should be as easy as saying yes.",
    behaviorFinding_no_reject_option_optin_action: "Open the banner's settings, switch off advertising and analytics, and save.",
    behaviorFinding_many_ad_vendors_title: "Many ad companies get your visit",
    behaviorFinding_many_ad_vendors_detail: "Before any choice, $1 ad and recording companies learned about this visit: $2",
    behaviorFinding_many_ad_vendors_action: "Blocking third-party cookies in your browser settings cuts most of this.",
    behaviorFinding_ad_vendors_title: "Your visit is shared with ad companies",
    behaviorFinding_ad_vendors_detail: "Ad companies that get your visit: $2",
    behaviorFinding_ad_vendors_action: "Blocking third-party cookies in your browser settings reduces this.",
    behaviorFinding_session_replay_title: "A tool records how you use the page",
    behaviorFinding_session_replay_detail: "A recording tool ($2) captures your clicks and scrolling on this page, and sometimes what you type.",
    behaviorFinding_session_replay_action: "Take care typing sensitive details such as card numbers here. A content-blocking extension can stop these tools.",
    behaviorFact_adVendors: "Ad companies: $1",
    behaviorFact_analyticsVendors: "Visit statistics: $1",
    behaviorFact_replayVendors: "Screen recording tools: $1",
    behaviorFact_otherHosts: "Other outside servers: $1 (images, fonts, payments and the like)",
    behaviorFact_firstPartyHosts: "The site's own servers: $1",
    behaviorFact_firstPartyOnly: "Only the site's own servers were contacted",
    behaviorFact_cookies: "Cookies: $1, of which $2 for tracking",
    behaviorFact_noObservation: "Nothing has been observed yet. Reload the page and open unveily again.",
    behaviorJurisdiction_optin: "Judged by opt-in rules (EU, UK and similar): sites must ask before tracking.",
    behaviorJurisdiction_kr: "Judged by Korean rules: sites must tell you and let you opt out.",
    behaviorJurisdiction_other: "Judged by rules that don't require a cookie banner.",
    behaviorConsent_none: "No cookie banner was seen.",
    behaviorConsent_banner: "A cookie banner is shown.",
    behaviorConsent_frame: "A cookie consent window ($1) is present, but its buttons couldn't be read.",
    behaviorConsent_choice_none: "You haven't made a cookie choice yet.",
    behaviorConsent_choice_accepted: "You allowed cookies.",
    behaviorConsent_choice_rejected: "You rejected cookies.",
    behaviorConsent_choice_earlier: "You made a cookie choice on an earlier visit.",
    verdictArea_behavior: "What this site does",
    verdictArea_policy: "Privacy policy",
    verdictArea_terms: "Terms of service",
    verdictState_not_found: "No document was found.",
    verdictState_unreadable: "The document couldn't be read.",
    verdictState_loading: "Reading the document...",
    verdictState_not_policy: "The page that was read doesn't look like a policy or terms.",
    verdictAction_reject_in_banner: "Press 'Reject' in the cookie banner.",
    verdictAction_block_third_party_cookies: "Block third-party cookies in your browser settings.",
    verdictAction_turn_off_personalized_ads: "Turn off personalized ads in the site's settings.",
    verdictAction_read_terms_clause: "Read the clauses marked as risky in the terms.",
    verdictAction_nothing_needed: "Nothing you need to do.",
    verdictFact_policyNamesVendors: "Of the ad companies contacted, $1 are named in the policy and $2 are not.",
    verdictFinding_contacted_ad_vendor_unnamed_title: "Sends data to ad companies the policy doesn't name",
    verdictFinding_contacted_ad_vendor_unnamed_detail: "The policy lists processors, but not these ad companies: $1",
    verdictFinding_contacted_ad_vendor_unnamed_action: "Ask the site which companies it shares data with.",
    behaviorHygiene_title: "For site operators: cookie security settings",
    behaviorHygiene_note: "This does not affect the verdict.",
    behaviorHygiene_cookie_not_secure: "Own cookies without the Secure attribute: $1 ($2)",
    behaviorHygiene_cookie_samesite_none: "Own cookies set to SameSite=None: $1 ($2)",
    verdictLevel_low: "Low",
    verdictLevel_medium: "Caution",
    verdictLevel_high: "High",
    verdictLevel_unknown: "Not enough information",
    verdictLoading: "Checking this site…",
    verdictPending: "Still reading the privacy policy and terms",
    verdictPartial: "Documents that couldn't be found or read are left out of this verdict",
    verdictHeadline_low: "Nothing in particular to worry about was found",
    verdictHeadline_unknown: "There isn't enough information to judge this site yet",
    verdictHeadline_tracking_after_reject: "Tracking went on after you rejected cookies",
    verdictHeadline_ads_before_choice_optin: "Sends your visit to ad companies ($2) before you agree",
    verdictHeadline_no_reject_option_optin: "The cookie banner has no “Reject” button",
    verdictHeadline_many_ad_vendors: "$1 ad and recording companies get your visit ($2)",
    verdictHeadline_ad_vendors: "Sends your visit to ad companies ($2)",
    verdictHeadline_session_replay: "A recording tool ($2) records how you use this page",
    verdictUnsupported_title: "This page can't be checked",
    verdictUnsupported_detail: "Open unveily on a website tab. You can also paste text from the ⋯ menu.",
    verdictReadFailed_title: "Couldn't read this page",
    verdictPageChanged_title: "The page changed",
    verdictState_observation_off: "Watching site activity is turned off",
    verdictUnreadable_REDIRECTED: "The link goes on to another address. Open it, then click the unveily icon again.",
    verdictUnreadable_TOO_LITTLE_TEXT: "There was too little text to read directly. Open it, then click the unveily icon again.",
    verdictUnreadable_NOT_POLICY: "The linked page doesn't look like a policy or terms.",
    verdictUnreadable_other: "It couldn't be loaded just now.",
    verdictFact_dataCategories: "Says it handles $1 kinds of personal data ($2 sensitive)",
    verdictFact_baselineDelta: "Since you saved the state: $1 new requests and $2 new cookies",
    listMore: "and $1 more",
    summaryAds: "Ad companies: $1",
    summaryAnalytics: "Analytics: $1",
    summaryReplay: "Session recording: $1",
    summaryNoTrackers: "No ad or tracking companies were contacted",
    summaryMoreConcerns: "+$1 more",
    summaryNoConcerns: "Nothing in particular to worry about",
    summaryGoodPoints: "Good points: $1",
    evidenceLabel: "Because of this sentence",
    evidenceHostsLabel: "Addresses contacted",
    meaningLabel: "What it means",
    adviceLabel: "What you can do",
    factsTitle: "Also noted",
    positivesTitle: "Good points",
    actionsTitle: "What you can do",
    openDocument: "Open the document",
    openDocumentUnreadable: "Open it",
    retryDocument: "Try again",
    popupSettings: "Settings",
    popupMore: "More tools",
    popupFooter: "Everything is analyzed in your browser · Not legal advice",
    menuPaste: "Analyze pasted text",
    menuExportMarkdown: "Save the result (Markdown)",
    menuExportJson: "Save the result (JSON)",
    menuWatchPolicy: "Tell me when this document changes",
    menuWatchPolicyHint: "Checks this address again about every 6 hours, without cookies",
    menuWatchPolicyUnavailable: "Available when a privacy policy or terms page is open",
    menuStopWatching: "Stop watching this document",
    menuCheckPolicies: "Check watched documents now",
    menuSaveBaseline: "Save the current state to compare later",
    menuResetObservation: "Clear this page's record and look again",
    menuOverlay: "Show a risk badge on pages",
    menuOverlayOn: "On",
    menuOverlayOff: "Off",
    pasteBack: "Back to this site's result",
    pasteHint: "Paste a privacy policy or terms and it is analyzed right away",
    statusBaselineSaved: "Saved the current state. Next time, unveily tells you what was added since.",
    statusRecordCleared: "Cleared this page's record. Reload the page to start over.",
    verdictBehavior_noActivity: "No site activity seen yet. Reload the page, then click unveily again.",
    popupError_noTab: "No open tab was found. Open a website, then click unveily again.",
    popupError_pageChanged: "The page changed while unveily was checking it. Click unveily again.",
    popupError_scriptUnavailable: "This page wasn't ready to be read. Reload it, then click unveily again.",
    popupError_noResponse: "The page didn't answer. Reload it, then click unveily again.",
    popupError_readFailed: "This page couldn't be read. Reload it and click unveily again, or paste text from the ⋯ menu.",
    popupStorageUnavailable: "Settings couldn't be read safely, so features that store data are off. Checking this page still works.",
    pasteFieldLabel: "Privacy policy or terms text",
    pasteFieldPlaceholder: "Paste it here",
    statusPageBadgeOn: "Web pages now show a risk badge.",
    statusPageBadgeOff: "Web pages no longer show a risk badge.",
    statusPageBadgeFailed: "Couldn't change the badge setting. Open unveily again and retry.",
    statusOpenFailed: "Couldn't open the document.",
    statusSettingsOpenFailed: "Couldn't open settings. Open unveily's options from the extensions page.",
    statusWatchNeedsUrl: "Pasted text has no address, so it can't be watched.",
    statusWatchNeedsHttps: "Only a privacy policy or terms page opened over https can be watched.",
    statusWatchStarted: "Now watching this document. unveily checks it about every 6 hours and tells you when it changes.",
    statusWatchFailed: "Couldn't load this document again, so watching wasn't turned on.",
    statusSaveFailed: "Couldn't save. Open unveily again and retry.",
    statusWatchStopped: "Stopped watching this document and deleted the saved copy.",
    statusWatchStopFailed: "This document isn't being watched.",
    statusCheckingWatched: "Checking watched documents…",
    statusWatchedChecked: "Checked $1 documents: $2 changed, $3 notifications sent, $4 couldn't be checked.",
    statusWatchedCheckFailed: "Couldn't check the watched documents.",
    statusNothingToSave: "There's no result to save yet.",
    statusResultSaved: "Saved the result to a file.",
    statusBaselineSaveFailed: "Couldn't save the current state.",
    statusRecordClearFailed: "Couldn't clear the record.",
    overlayTitle: "unveily risk level",
    overlayAriaReady: "unveily risk level: $1, $2/100",
    overlayStatus_unknown: "No result for this page yet. No result doesn't mean it's safe.",
    overlayStatus_analyzing: "Checking this page...",
    overlayStatus_paused: "Watching site activity is turned off.",
    overlayStatus_excluded: "You set unveily not to check this site.",
    overlayStatus_unsupported: "This page can't be checked.",
    overlayStatus_unavailable: "The result can't be loaded right now.",
    policyChangeTitleTerms: "Terms you saved have changed",
    snapshotLabelUser: "The state you saved",
    snapshotLabelBaseline: "Saved state",
    reportTitle: "unveily result",
    reportSavedAt: "Saved",
    reportPage: "Page",
    reportAddress: "Address",
    reportVerdictTitle: "Verdict",
    reportNote: "This is an automatic, rule-based check. It isn't legal advice or a security audit.",
    vendorCategory_authentication: "Sign-in and identity checks",
    vendorCategory_payment: "Payments",
    vendorCategory_analytics: "Visit analytics",
    vendorCategory_advertising: "Advertising",
    vendorCategory_support: "Customer support",
    vendorCategory_error_monitoring: "Error reports",
    vendorCategory_cdn_security: "Content delivery and security",
    vendorCategory_hosting: "Hosting",
    vendorCategory_security: "Security",
    vendorCategory_unknown: "Not classified",
    vendorRole_processor: "Works for the site",
    vendorRole_tracking: "Tracking",
    vendorRole_infrastructure: "Infrastructure",
    vendorRole_unknown: "Not classified"
  }
};

function browserLocale() {
  const localeHints = [
    globalThis.chrome?.i18n?.getUILanguage?.(),
    globalThis.navigator?.language,
    ...(globalThis.navigator?.languages || [])
  ].filter(Boolean);

  const hasKoreanSignal = localeHints.some((value) => String(value).toLowerCase().startsWith("ko"));
  if (hasKoreanSignal) return "ko";

  const hasEnglishSignal = localeHints.some((value) => String(value).toLowerCase().startsWith("en"));
  if (hasEnglishSignal) return "en";

  return "en";
}

function normalizeLocale(value) {
  if (typeof value !== "string") return AUTO_LOCALE;
  const normalized = value.toLowerCase().trim();
  if (normalized === "ko" || normalized === "ko-kr" || normalized === "korean" || normalized === "kr") return "ko";
  if (
    normalized === "en" ||
    normalized === "en-us" ||
    normalized === "en-gb" ||
    normalized === "english"
  ) {
    return "en";
  }
  if (normalized === AUTO_LOCALE || normalized === "auto") return AUTO_LOCALE;
  return AUTO_LOCALE;
}

function setLocaleState(overrideLocale) {
  localeOverride = normalizeLocale(overrideLocale);
  effectiveLocale = localeOverride === AUTO_LOCALE ? browserLocale() : localeOverride;
}

function resolveLocaleInternal() {
  if (!effectiveLocale) {
    setLocaleState(localeOverride);
  }
  return effectiveLocale;
}

async function loadLocalePreference() {
  if (loadedLocalePreference) return;
  loadedLocalePreference = true;

  try {
    const { storage } = await trustedLocaleStorage();
    if (!storage?.get) {
      setLocaleState(AUTO_LOCALE);
      return;
    }

    const result = await storage.get([LOCALE_PREFERENCE_KEY, ...LEGACY_LOCALE_PREFERENCE_KEYS]);
    const hasNewValue = Object.prototype.hasOwnProperty.call(result || {}, LOCALE_PREFERENCE_KEY);
    const legacyValue =
      result?.[LOCALE_PREFERENCE_KEY] ??
      LEGACY_LOCALE_PREFERENCE_KEYS.map((key) => result?.[key]).find((value) => value !== undefined);
    const nextLocale = normalizeLocale(legacyValue ?? AUTO_LOCALE);
    setLocaleState(nextLocale);
    if (!hasNewValue && nextLocale !== AUTO_LOCALE) {
      try {
        const { storage: migrationStorage, gateFailed } = await trustedLocaleStorage();
        if (gateFailed) {
          setLocaleState(AUTO_LOCALE);
          return;
        }
        await migrationStorage?.set?.({ [LOCALE_PREFERENCE_KEY]: nextLocale });
      } catch {
        // Best-effort migration to the latest key.
      }
    }
  } catch {
    setLocaleState(AUTO_LOCALE);
  }
}

export async function getLocalePreference() {
  await loadLocalePreference();
  return localeOverride;
}

export async function setLocalePreference(value) {
  const nextLocale = normalizeLocale(value);
  setLocaleState(nextLocale);
  try {
    const { storage, gateFailed } = await trustedLocaleStorage();
    if (gateFailed) {
      setLocaleState(AUTO_LOCALE);
      return;
    }
    await storage?.set?.({ [LOCALE_PREFERENCE_KEY]: nextLocale });
  } catch {
    // Storage is optional in test and some runtime contexts.
  }
}

async function trustedLocaleStorage() {
  let storage;
  try {
    storage = globalThis.chrome?.storage?.local;
  } catch {
    return { storage: null, gateFailed: true };
  }
  if (!storage) return { storage: null, gateFailed: false };
  const trusted = await ensureTrustedLocalStorage(storage);
  return {
    storage: trusted ? storage : null,
    gateFailed: !trusted
  };
}

export async function initI18n(root = document) {
  await loadLocalePreference();
  await applyI18n(root);
}

export function localeCode() {
  const locale = resolveLocaleInternal();
  return SUPPORTED_LOCALES.has(locale) ? locale : "en";
}

// A date and time for people, in the language chosen in unveily (not
// Chrome's default locale, which `Intl.DateTimeFormat(undefined)` would use).
export function formatDateTime(value, locale = localeCode()) {
  if (value === null || value === undefined || value === "") return t("notAvailable");
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return t("notAvailable");
  const language = SUPPORTED_LOCALES.has(locale) ? locale : localeCode();
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toISOString();
  }
}

function fallbackMessage(locale, key) {
  return FALLBACK_MESSAGES[locale]?.[key] || FALLBACK_MESSAGES.ko[key] || key;
}

function applySubstitutions(message, substitutions) {
  return substitutions.reduce((text, value, index) => text.replaceAll(`$${index + 1}`, String(value)), message);
}

export function t(key, substitutions = []) {
  const locale = localeCode();

  if (localeOverride !== AUTO_LOCALE) {
    return applySubstitutions(fallbackMessage(locale, key), substitutions);
  }

  const chromeMessage = globalThis.chrome?.i18n?.getMessage?.(key, substitutions);
  if (chromeMessage) return chromeMessage;

  return applySubstitutions(fallbackMessage(locale, key), substitutions);
}

function applyResolvedI18n(root) {
  root.documentElement?.setAttribute("lang", localeCode());
  root.title = t(root.querySelector("title")?.dataset.i18n || "appName");

  root.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  root.querySelectorAll("[data-i18n-aria-label]").forEach((element) => {
    element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
  });

  root.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
    element.setAttribute("placeholder", t(element.dataset.i18nPlaceholder));
  });
}

export async function applyI18n(root = document) {
  await loadLocalePreference();
  applyResolvedI18n(root);
}

export function applyI18nWithoutStorage(root = document) {
  setLocaleState(AUTO_LOCALE);
  applyResolvedI18n(root);
}
