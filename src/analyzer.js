import { classifyVendorHost } from "./vendorRules.js";
import { isTrackingCookieName } from "./behavior.js";
import { localeCode } from "./i18n.js";
import { registrableDomain } from "./publicSuffixRules.js";
import {
  clauseAt,
  containsTerm,
  detectDocumentKind,
  hasConcreteRetentionPeriod,
  isHeadingLike,
  isNegatedMatch,
  splitSentences
} from "./policyText.js";

// Treat every policy body as attacker-controlled input. Keeping the analyzer's
// own ceiling means callers cannot accidentally re-introduce an expensive
// whole-document scan even if their UI or message validation changes later.
export const MAX_POLICY_ANALYSIS_CHARS = 120_000;
const MAX_ANALYSIS_SENTENCE_CHARS = 2_000;
const ANALYSIS_SENTENCE_OVERLAP_CHARS = 160;

const ANALYZER_TEXT = {
  ko: {
    riskLevels: {
      high: "높음",
      medium: "주의",
      low: "낮음",
      moderate: "보통",
      unknown: "판단 보류"
    },
    analysisTruncated: "문서가 길어 앞부분만 분석했어요",
    alignmentLevels: {
      aligned: "잘 일치",
      partial: "일부 일치",
      misaligned: "불일치"
    },
    dataCategoryLabels: {
      identity: "신원 정보",
      contact: "연락처",
      account: "계정 정보",
      payment: "결제 정보",
      device: "기기 및 접속 정보",
      location: "위치 정보",
      usage: "이용 행태",
      biometric: "민감/생체 정보"
    },
    positiveRuleTitles: {
      no_sale: "개인정보를 판매하지 않는다고 적혀 있어요",
      no_third_party_provision: "다른 회사에 개인정보를 넘기지 않는다고 적혀 있어요",
      concrete_retention: "언제까지 보관하는지 기간이 정해져 있어요",
      rights_explained: "내 정보를 보고, 고치고, 지우는 방법을 안내해요",
      privacy_contact: "개인정보 담당자 연락처가 있어요",
      consumer_domicile_court: "소송은 내가 사는 곳의 법원에서 할 수 있어요",
      advance_notice: "바뀌는 내용을 7일 이상 미리 알려 줘요",
      refund_rules: "환불·청약철회 기간과 방법이 정해져 있어요",
      statutory_liability_only: "회사가 책임을 지지 않는 경우가 천재지변·이용자 잘못 등으로 정해져 있어요"
    },
    riskRuleTexts: {
      sells_data: {
        title: "개인정보를 판매할 수 있다고 적혀 있어요",
        short: "개인정보 판매",
        detail: "내 정보를 데이터 브로커 같은 다른 회사에 팔 수 있다는 문장이 있어요. 내 정보가 내가 모르는 곳으로 퍼질 수 있어요.",
        advice: "이 사이트에 꼭 필요한 정보만 입력하고, 처리방침의 거부·삭제 방법을 확인해 두세요."
      },
      ad_partner_sharing: {
        title: "광고 회사에 내 정보를 넘긴다고 적혀 있어요",
        short: "광고 회사에 내 정보 제공",
        detail: "광고주나 광고 파트너가 내 정보를 자기 광고에 쓸 수 있어요. 다른 사이트에서도 나를 따라다니는 광고가 보일 수 있어요.",
        advice: "사이트에 광고 맞춤 설정이 있으면 끄고, '판매·공유 거부' 메뉴가 있으면 거부를 신청하세요. 브라우저의 추적 방지 기능도 도움이 돼요."
      },
      biometric_or_keystroke: {
        title: "얼굴·목소리·지문 같은 생체정보나 키 입력을 수집해요",
        short: "생체정보·키 입력 수집",
        detail: "생체정보는 비밀번호처럼 바꿀 수 없어서 한 번 새어 나가면 되돌리기 어려워요. 키보드 입력 습관도 나를 알아보는 데 쓰일 수 있어요.",
        advice: "얼굴·음성 인식이나 지문 기능은 꼭 필요할 때만 쓰고, 앱의 카메라·마이크 권한은 꺼 두세요."
      },
      indefinite_retention: {
        title: "내 정보를 기한 없이 보관한다고 적혀 있어요",
        short: "기한 없이 보관",
        detail: "탈퇴하거나 더 이상 쓰지 않아도 내 정보가 계속 남아 있을 수 있어요. 오래 남아 있을수록 유출될 위험도 커져요.",
        advice: "처음부터 꼭 필요한 정보만 입력하고, 탈퇴할 때 개인정보 삭제를 따로 요청하세요."
      },
      change_without_notice: {
        title: "알리지 않고 처리방침을 바꿀 수 있다고 적혀 있어요",
        short: "알리지 않고 처리방침 변경",
        detail: "내가 모르는 사이에 내 정보를 다루는 방식이 바뀔 수 있어요. 처음 동의한 내용과 달라져도 알아차리기 어려워요.",
        advice: "처리방침 페이지를 연 채로 unveily의 ⋯ 메뉴에서 '이 문서가 바뀌면 알림 받기'를 누르면 바뀌었을 때 알 수 있어요."
      },
      behavioral_ads: {
        title: "이용 기록으로 맞춤형 광고를 보여 줘요",
        short: "맞춤형 광고",
        detail: "무엇을 보고 검색했는지 같은 이용 기록을 모아 내 관심사에 맞춘 광고를 보여 줘요.",
        advice: "원하지 않으면 사이트나 앱 설정에서 맞춤형 광고를 끄고, 휴대폰의 광고 ID도 재설정하거나 꺼 두세요."
      },
      affiliate_marketing_sharing: {
        title: "제휴사에 마케팅 목적으로 정보를 넘길 수 있어요",
        short: "제휴사 마케팅에 정보 제공",
        detail: "계열사나 제휴사가 내 정보로 광고 문자·전화·이메일을 보낼 수 있어요.",
        advice: "가입할 때 마케팅 관련 선택 동의는 체크하지 않아도 돼요. 이미 동의했다면 설정에서 철회할 수 있어요."
      },
      retention_vague: {
        title: "언제까지 보관하는지 정해져 있지 않아요",
        short: "보관 기간이 정해지지 않음",
        detail: "'필요한 기간 동안'처럼만 적혀 있어서 내 정보가 언제 지워지는지 알 수 없어요.",
        advice: "더 이상 쓰지 않는 계정은 탈퇴하고, 개인정보 삭제를 직접 요청해 보세요."
      },
      ai_training: {
        title: "내 정보나 콘텐츠를 AI 학습에 쓸 수 있어요",
        short: "AI 학습에 내 정보 사용",
        detail: "내가 남긴 글·대화·이용 기록이 AI 모델을 학습시키는 데 쓰일 수 있어요. 한 번 학습에 쓰이면 되돌리기 어려워요.",
        advice: "민감한 내용은 올리지 말고, 설정에 AI 학습 거부 옵션이 있으면 켜 두세요."
      },
      sensitive_health_location: {
        title: "정확한 위치나 건강 정보를 광고 같은 다른 목적에 쓸 수 있어요",
        short: "위치·건강 정보를 다른 목적에 사용",
        detail: "내가 어디에 있는지, 건강 상태가 어떤지는 아주 민감한 정보예요. 서비스에 꼭 필요하지 않은 목적에도 쓰일 수 있어요.",
        advice: "앱의 위치 권한은 '앱 사용 중에만'이나 '허용 안 함'으로 두고, 건강 정보는 꼭 필요할 때만 입력하세요."
      },
      forced_arbitration: {
        title: "분쟁이 생기면 소송 대신 중재로만 해결해야 해요",
        short: "소송 대신 중재로만 해결",
        detail: "분쟁이 생겨도 법원 소송이나 집단소송 대신 회사가 정한 중재로만 해결해야 해요. 다른 피해자와 함께 소송을 낼 수 없어서 작은 피해는 다투기 어려워져요.",
        advice: "결제 내역과 회사와 주고받은 메일·메시지를 보관해 두세요. 문제가 생기면 먼저 고객센터에 글로 이의를 남겨 두는 게 좋아요.",
        adviceOptOut: "이 약관에는 중재를 거부할 수 있는 기간이 있어요. 기간이 지나기 전에 약관에 적힌 방법(보통 이메일이나 서면)으로 거부 의사를 보내면 법원에서 다툴 권리를 지킬 수 있어요."
      },
      company_seat_venue: {
        title: "소송은 약관이 정한 한 법원에서만 할 수 있다고 적혀 있어요",
        short: "약관이 정한 법원에서만 소송",
        detail: "분쟁이 생기면 내가 사는 곳이 아니라 약관이 정한 법원(보통 회사가 있는 곳)까지 가야 해요. 멀리 사는 이용자는 소송 비용과 시간이 크게 늘어요.",
        advice: "소비자에게 불리한 관할 조항은 약관규제법에 따라 효력이 없을 수 있어요. 분쟁이 생기면 소비자상담센터(1372)에 먼저 상담해 보세요."
      },
      terms_change_without_notice: {
        title: "알리지 않고 약관을 바꿀 수 있다고 적혀 있어요",
        short: "알리지 않고 약관 변경",
        detail: "약관이 바뀌어도 미리 알려 주지 않아서, 나도 모르는 사이에 더 불리한 조건으로 서비스를 쓰게 될 수 있어요.",
        advice: "약관 페이지를 연 채로 unveily의 ⋯ 메뉴에서 '이 문서가 바뀌면 알림 받기'를 누르면 바뀌었을 때 알 수 있어요."
      },
      termination_forfeiture: {
        title: "회사가 언제든 계정을 없애고 남은 금액이나 산 것을 돌려주지 않을 수 있어요",
        short: "계정을 없애고 남은 금액을 돌려주지 않음",
        detail: "회사가 특별한 이유 없이 언제든 계정을 정지하거나 해지할 수 있고, 그때 남은 잔액·포인트·구매한 콘텐츠를 잃을 수 있어요.",
        advice: "충전금이나 포인트는 많이 쌓아 두지 말고 필요한 만큼만 충전하세요. 결제 영수증도 보관해 두세요."
      },
      short_notice_change: {
        title: "약관을 언제든, 또는 짧은 예고만으로 바꿀 수 있어요",
        short: "짧은 예고만으로 약관 변경",
        detail: "약관이 미리 정한 예고 기간 없이, 또는 7일도 안 돼 바뀔 수 있어서, 마음에 들지 않아도 대응할 시간이 거의 없어요.",
        advice: "약관 페이지를 연 채로 unveily의 ⋯ 메뉴에서 '이 문서가 바뀌면 알림 받기'를 누르면 바뀌었을 때 바로 알 수 있어요. 바뀐 조건이 싫으면 탈퇴하거나 구독을 해지할 수 있어요."
      },
      broad_liability_exclusion: {
        title: "서비스로 생긴 손해를 거의 책임지지 않는다고 적혀 있어요",
        short: "손해를 거의 책임지지 않음",
        detail: "천재지변이나 내 잘못 같은 경우뿐 아니라 회사 잘못으로 생긴 손해까지 책임지지 않겠다고 해요. 문제가 생겨도 보상받기 어려울 수 있어요.",
        advice: "중요한 자료는 따로 백업해 두세요. 이런 조항은 법적으로 효력이 없을 수도 있으니, 피해가 생기면 소비자상담센터(1372)에 상담해 보세요."
      },
      perpetual_content_license: {
        title: "내가 올린 콘텐츠를 회사가 기한 없이 쓸 수 있어요",
        short: "내 콘텐츠를 기한 없이 사용",
        detail: "글·사진·영상 같은 내 콘텐츠를 서비스 운영을 넘어 광고나 판매 같은 목적에도 기한 없이 쓸 수 있고, 탈퇴해도 되돌릴 수 없어요.",
        advice: "광고에 쓰이거나 다른 곳에 팔리면 곤란한 사진이나 글은 올리지 마세요."
      },
      terms_ai_training: {
        title: "내가 올린 콘텐츠를 AI 학습에 쓸 수 있어요",
        short: "내 콘텐츠를 AI 학습에 사용",
        detail: "내가 올린 글·사진·대화가 AI 모델을 학습시키는 데 쓰일 수 있어요. 한 번 학습에 쓰이면 되돌리기 어려워요.",
        advice: "민감한 내용은 올리지 말고, 설정에 AI 학습 거부 옵션이 있으면 켜 두세요."
      }
    },
    consentCategoryLabels: {
      necessary: "필수/보안 쿠키",
      functional: "기능/환경설정 쿠키",
      personalization: "개인화 쿠키",
      analytics: "분석/성능 쿠키",
      advertising: "광고/마케팅 쿠키",
      social: "소셜/외부 연동 쿠키",
      third_party: "제3자 제공/외부 파트너",
      payment: "결제 처리",
      support: "고객 지원",
      error_monitoring: "오류 모니터링",
      hosting: "호스팅/인프라",
      authentication: "인증",
      security: "보안",
      cdn_security: "CDN/보안",
      unknown: "분류되지 않은 외부 서비스"
    },
    consentCategoryReasons: {
      necessary: "로그인, 보안, 세션 유지처럼 서비스 제공에 필요한 범위입니다.",
      functional: "언어, 지역, 화면 설정 같은 편의 기능을 저장할 수 있습니다.",
      personalization: "사용자 행동을 기반으로 콘텐츠나 추천을 조정할 수 있습니다.",
      analytics: "방문, 클릭, 체류 시간 같은 이용 행태를 측정할 수 있습니다.",
      advertising: "광고 식별, 맞춤형 광고, 외부 광고 네트워크 추적에 쓰일 수 있습니다.",
      social: "소셜 로그인, 공유 버튼, 외부 위젯이 사용자를 식별할 수 있습니다.",
      third_party: "외부 사업자에게 쿠키나 식별자가 전달될 수 있습니다.",
      payment: "결제 승인과 부정 결제 방지를 위해 결제 사업자에게 정보가 전달될 수 있습니다.",
      support: "고객 문의 처리 과정에서 지원 사업자가 일부 정보를 처리할 수 있습니다.",
      error_monitoring: "장애 진단을 위해 오류와 기기 정보가 처리될 수 있습니다.",
      hosting: "서비스 운영을 위해 호스팅 사업자가 데이터를 처리할 수 있습니다.",
      authentication: "로그인과 본인 확인을 위해 인증 사업자가 정보를 처리할 수 있습니다.",
      security: "보안 검증과 공격 방지를 위해 식별 정보가 처리될 수 있습니다.",
      cdn_security: "콘텐츠 전송과 보안 방어를 위해 접속 정보가 처리될 수 있습니다.",
      unknown: "외부 서비스의 실제 처리 목적을 직접 확인해야 합니다."
    },
    sensitiveFieldLabels: {
      contact: "연락처",
      identity: "신원 정보",
      account: "계정 정보",
      payment: "결제 정보",
      location: "위치 정보",
      device: "기기 및 접속 정보"
    },
    policySectionLabels: {
      collected_data: "모으는 정보",
      purpose: "정보를 쓰는 목적",
      legal_basis: "정보를 쓸 수 있는 근거",
      retention: "보관 기간",
      third_party: "다른 회사에 주는 정보",
      processors: "일을 맡긴 회사",
      overseas_transfer: "해외로 보내는 정보",
      automated_decision: "자동으로 내리는 결정",
      cookies_tracking: "쿠키와 광고 추적",
      user_rights: "내 정보에 대한 권리",
      security: "정보를 지키는 방법",
      children: "아동·청소년 정보",
      dispute_liability: "분쟁과 책임"
    },
    jurisdictionLabels: {
      KR: "한국",
      US: "미국",
      GDPR: "GDPR/EU",
      GENERAL: "일반"
    },
    jurisdictionBasis: {
      ip: "IP 국가 코드",
      krSignal: "브라우저 언어/타임존 또는 .kr 도메인",
      euSignal: "브라우저 언어/타임존 또는 EU/EEA 도메인",
      usSignal: "브라우저 언어/타임존 또는 .us 도메인",
      uncertain: "관할권 신호 부족"
    },
    finding: {
      noPolicyText: "분석할 텍스트가 없습니다.",
      notPolicyText: "현재 텍스트를 약관 또는 개인정보처리방침으로 신뢰하기 어렵습니다.",
      jurisdiction_uncertain_title: "관할권 자동 판정이 불확실함",
      jurisdiction_uncertain_detail: "브라우저 언어, 타임존, 사이트 도메인만으로 한국/미국/GDPR 기준을 확정하지 못했습니다.",
      jurisdiction_uncertain_advice: "설정 화면에서 적용 기준을 사용자가 직접 선택할 수 있게 하는 것이 안전합니다.",
      undisclosed_third_parties_title: "정책에 명확히 보이지 않는 제3자 요청",
      undisclosed_third_parties_advice: "개인정보처리방침의 제3자 제공, 처리위탁, 국외 이전 목록에 이 도메인들이 포함되어 있는지 확인하세요.",
      vendor_policy_section_gap_title: "벤더 목적별 정책 근거 부족",
      vendor_policy_section_gap_advice: "감지된 벤더의 실제 목적에 맞는 처리위탁, 쿠키/광고, 보안, 결제 목적 고지가 있는지 확인하세요.",
      tracker_without_disclosure_title: "광고/분석 요청 대비 고지 부족 가능성",
      tracker_without_disclosure_advice: "정책에 쿠키, 행태정보, 맞춤형 광고, 분석 도구 사용 목적과 거부 방법이 있는지 확인하세요.",
      sensitive_fields_without_category_title: "요청 필드와 수집 항목 고지 불일치 가능성",
      sensitive_fields_without_category_advice: "실제로 전송되는 필드가 정책의 수집 항목에 포함되는지 확인하세요. 이 확장은 값이 아니라 필드명만 봅니다.",
      third_party_post_title: "제3자 도메인으로 데이터 전송 요청",
      third_party_post_advice: "회원가입, 결제, 분석 SDK 요청인지 구분하고 정책의 처리위탁/제3자 제공 근거와 맞는지 확인하세요.",
      insecure_http_title: "암호화되지 않은 HTTP 요청",
      insecure_http_advice: "개인정보나 식별자가 HTTP로 전송되면 중간자 공격에 취약합니다. HTTPS 적용 여부를 확인하세요.",
      form_fields_without_policy_category_title: "회원가입 폼 수집 항목 고지 누락 가능성",
      form_fields_without_policy_category_advice: "페이지에서 요구하는 입력 항목이 개인정보처리방침의 수집 항목에 포함되는지 확인하세요.",
      many_required_sensitive_fields_title: "필수 개인정보 입력 항목이 많음",
      many_required_sensitive_fields_advice: "서비스 제공에 꼭 필요한 항목인지, 선택 동의 항목과 분리되어 있는지 확인하세요.",
      storage_without_disclosure_title: "브라우저 저장소 사용 고지 부족 가능성",
      storage_without_disclosure_advice: "정책에 localStorage/sessionStorage, 쿠키, 식별자 저장 목적과 보관 기간이 설명되어 있는지 확인하세요.",
      tracking_cookie_without_disclosure_title: "추적성 쿠키 고지 부족 가능성",
      tracking_cookie_without_disclosure_advice: "쿠키/행태정보/맞춤형 광고 고지와 거부 방법이 제공되는지 확인하세요.",
      third_party_cookie_without_disclosure_title: "제3자 쿠키 고지 부족 가능성",
      third_party_cookie_without_disclosure_advice: "정책의 제3자 제공, 처리위탁, 쿠키 제공 업체 목록과 일치하는지 확인하세요.",
      weak_cookie_security_title: "쿠키 보안 속성 확인 필요",
      weak_cookie_security_advice: "인증/식별 쿠키는 Secure, HttpOnly, 적절한 SameSite 설정이 필요합니다.",
      tracking_without_visible_consent_title: "동의 UI 감지 전 추적 동작",
      tracking_without_visible_consent_advice: "광고/분석 추적이 동의 전 실행되는지 확인하세요. 페이지 로드 직후 발생한 요청은 특히 주의가 필요합니다.",
      tracking_before_clear_choice_title: "동의 선택 전 추적 가능성",
      tracking_before_clear_choice_advice: "사용자가 허용/거부를 누르기 전 이미 분석·광고 SDK나 쿠키가 실행되는지 새 세션에서 재현 확인하세요.",
      consent_no_reject_option_title: "거부 또는 설정 선택지가 불명확함",
      consent_no_reject_option_advice: "선택 동의는 거부하거나 세부 설정할 수 있어야 합니다. UI가 수락만 유도하는지 확인하세요.",
      reject_hidden_in_preferences_title: "거부 선택지가 설정 안에 숨겨졌을 수 있음",
      reject_hidden_in_preferences_advice: "필수 쿠키만 허용하거나 선택 동의를 거부하는 경로가 설정 화면 안에만 있는지 확인하세요.",
      tracking_despite_disabled_toggle_title: "추적 항목 비활성 상태에서 추적 동작 감지",
      tracking_despite_disabled_toggle_advice: "사용자가 거부한 뒤에도 SDK가 로드되거나 쿠키가 생성되는지 재현 테스트가 필요합니다.",
      tracking_after_rejection_title: "거부 선택 이후 추적 동작 감지",
      tracking_after_rejection_advice: "거부 이후 발생한 요청·쿠키가 필수 기능인지 확인하고, 광고·분석 추적기는 선택 동의 전까지 차단해야 합니다.",
      tracking_after_snapshot_title: "기준 저장 이후 추적 동작 발생",
      tracking_after_snapshot_advice: "동의 거부 직후 저장한 기준이라면, 거부 이후에도 추적이 시작되는지 재현 확인이 필요합니다.",
      write_request_after_snapshot_title: "기준 저장 이후 데이터 전송 요청",
      write_request_after_snapshot_advice: "동의 선택 후 새로 전송되는 데이터가 정책과 동의 범위에 맞는지 확인하세요.",
      gdpr_missing_core_information_title: "GDPR 투명성 고지 핵심 항목 누락 가능성",
      gdpr_missing_core_information_advice: "GDPR 고지는 처리 목적, 개인정보 범주, 법적 근거, 보유 기간, 수령자, 권리, 철회권 등을 명확하고 쉬운 언어로 제공해야 합니다.",
      gdpr_tracking_without_specific_consent_notice_title: "추적/광고 동의 고지 부족 가능성",
      gdpr_tracking_without_specific_consent_notice_advice: "동의가 필요한 추적은 자유롭고, 구체적이며, 정보에 근거한 명확한 긍정 행위여야 하고 철회 방법이 설명되어야 합니다.",
      gdpr_transfer_without_safeguards_notice_title: "EEA 외 이전 보호조치 고지 부족 가능성",
      gdpr_transfer_without_safeguards_notice_advice: "적정성 결정, 표준계약조항, 기타 적절한 보호조치 또는 예외 근거가 설명되어 있는지 확인하세요.",
      gdpr_special_category_without_notice_title: "특별범주 개인정보 고지 부족 가능성",
      gdpr_special_category_without_notice_advice: "특별범주 데이터는 명시적 동의 등 별도 근거와 강화된 보호조치가 필요할 수 있습니다.",
      gdpr_profiling_without_notice_title: "프로파일링/자동화 의사결정 고지 부족 가능성",
      gdpr_profiling_without_notice_advice: "관련 로직, 의미, 예상 결과와 거부권 또는 인간 개입 요청권을 확인하세요.",
      kr_missing_core_policy_sections_title: "한국 기준 핵심 처리방침 항목 누락 가능성",
      kr_missing_core_policy_sections_advice: "수집 항목, 처리 목적, 보유 기간, 정보주체 권리, 안전성 확보조치가 명확히 구분되어 있는지 확인하세요.",
      kr_third_party_without_disclosure_title: "제3자/처리위탁 고지 부족 가능성",
      kr_third_party_without_disclosure_advice: "제공받는 자, 제공 목적, 제공 항목, 보유 및 이용 기간 또는 위탁업무와 수탁자를 확인하세요.",
      kr_tracking_without_cookie_section_title: "쿠키/행태정보 고지 부족 가능성",
      kr_tracking_without_cookie_section_advice: "맞춤형 광고, 행태정보 수집, 거부 방법이 처리방침이나 동의 UI에 설명되어 있는지 확인하세요.",
      kr_overseas_transfer_without_disclosure_title: "국외 이전 고지 부족 가능성",
      kr_overseas_transfer_without_disclosure_advice: "이전 국가, 이전받는 자, 이전 항목, 이전 목적, 보유 기간, 이전 근거가 공개되어 있는지 확인하세요.",
      us_missing_transparency_sections_title: "미국 기준 개인정보 고지 투명성 부족 가능성",
      us_missing_transparency_sections_advice: "수집 정보, 이용 목적, 공유 대상, 이용자 권리 설명이 명확한지 확인하세요.",
      us_tracking_without_optout_notice_title: "추적/공유 opt-out 고지 부족 가능성",
      us_tracking_without_optout_notice_advice: "미국 주 프라이버시 법 적용 가능성이 있는 경우 판매/공유 거부, 타겟 광고 거부, 민감정보 제한 권리가 제공되는지 확인하세요.",
      us_sensitive_data_without_notice_title: "민감정보 고지 부족 가능성",
      us_sensitive_data_without_notice_advice: "민감 개인정보의 수집 목적, 제한/거부권, 보안 조치가 별도로 설명되는지 확인하세요.",
      us_children_without_parental_consent_title: "아동 개인정보 보호 고지 부족 가능성",
      us_children_without_parental_consent_advice: "13세 미만 아동 대상 서비스라면 부모 통제와 검증 가능한 부모 동의 절차를 확인하세요.",
      alignment_missing_collect_title: "실제 수집 항목 정책 근거 부족",
      alignment_missing_tracking_title: "추적/광고 동작 정책 근거 부족",
      alignment_missing_third_party_title: "제3자/수탁자 통신 정책 근거 부족",
      alignment_missing_retention_title: "보유 기간 정책 근거 부족",
      alignment_missing_security_title: "보안 조치 정책 근거 부족",
      alignment_missing_overseas_transfer_title: "국외 이전 정책 근거 부족",
      alignment_generic_advice: "실제 관찰된 동작과 정책 근거 섹션이 일치하도록 정책 또는 구현을 확인하세요."
    },
    findingTemplates: {
      noPolicyText: "분석할 텍스트가 없습니다.",
      undisclosedThirdParties: "$1로 요청이 발생했습니다.",
      trackerWithoutDisclosure: "$1 같은 추적성 도메인이 감지됐습니다.",
      sensitiveFieldsWithoutCategory: "$1 필드명이 감지됐습니다.",
      insecureHttp: "$1 요청이 HTTP로 발생했습니다.",
      storageWithoutDisclosure: "$1 저장 키가 감지됐습니다.",
      trackingCookiesWithoutDisclosure: "$1 쿠키가 감지됐습니다.",
      thirdPartyCookiesWithoutDisclosure: "$1 쿠키가 감지됐습니다.",
      weakCookieSecurity: "$1 쿠키의 Secure 또는 SameSite 설정을 확인해야 합니다.",
      thirdPartyPost: "POST/PUT/PATCH 요청이 $1 도메인으로 전송되었습니다.",
      consentNoRejectOption: "동의 UI에서 수락 버튼은 보이지만 거부/설정 버튼은 감지되지 않았습니다.",
      consentRejectHidden: "동의 UI에서 수락 및 설정 버튼은 보이지만 즉시 거부 옵션은 감지되지 않았습니다.",
      trackingAfterSnapshot: "$1개 추적성 요청, $2개 추적성 쿠키가 기준 이후 관찰됐습니다.",
      writeRequestAfterSnapshot: "$1로 쓰기 요청이 발생했습니다.",
      trackingWithoutVisibleConsent: "$1개 추적성 요청, $2개 추적성 쿠키가 관찰됐지만 보이는 동의 UI는 감지되지 않았습니다.",
      trackingBeforeClearChoice: "동의 UI가 보이는 상태에서 $1개 추적성 요청, $2개 추적성 쿠키가 함께 관찰됐습니다.",
      trackingTimingUnknown: "$1개 추적성 요청, $2개 추적성 쿠키가 같은 관찰 구간에 있지만 선택 시각이 없어 동의 전 발생으로 단정할 수 없습니다.",
      trackingDespiteDisabledToggle: "$1개 광고/분석 토글이 꺼져 있지만 추적성 요청 또는 쿠키가 관찰됐습니다.",
      trackingDisabledTimingUnknown: "$1개 광고/분석 토글이 꺼진 상태와 추적 동작이 함께 관찰됐지만 선택 시각이 없어 거부 후 발생으로 단정할 수 없습니다.",
      trackingAfterRejection: "거부 선택 이후 $1개 추적성 요청과 $2개 추적성 쿠키가 관찰됐습니다.",
      trackingAfterRejectionTimingUnknown: "거부 선택과 $1개 추적성 요청, $2개 추적성 쿠키가 같은 관찰 구간에 있지만 발생 순서를 확정할 수 없습니다.",
      noDataFound: "명확히 감지된 개인정보 항목은 적지만, 원문에서 수집 항목 표를 직접 확인해야 합니다.",
      summaryIntro: "위험도는 '$1'으로 보입니다.",
      summaryDataFound: "문서에서 $1 수집 가능성이 확인됩니다.",
      summaryFocusRisk: "가장 눈여겨볼 점: $1.",
      summaryPositive: "좋은 점: $1.",
      cookieDefaultEnabledSuffix: " 기본 켜짐.",
      cookieInferredSuffix: " 추정.",
      syntheticPreferencesLabel: "세부 설정",
      baselineLabel: "기준",
      notDetected: "없음"
    },
    consentChoicePrefixes: {
      accept_all: "모든 선택 쿠키를 허용하는 선택입니다.",
      necessary_only: "필수 쿠키만 허용하거나 선택 쿠키를 거부하는 선택입니다.",
      preferences: "세부 설정으로 들어가 항목별로 켜고 끄는 선택입니다.",
      save_choices: "현재 선택된 항목을 저장하는 선택입니다.",
      unknown: "쿠키 선택지입니다."
    },
    consentChoiceDetails: {
      inferred: "추정 허용 범위: $1",
      explicit: "허용 범위: $1",
      riskSuffix: " 위험도는 $1입니다.",
      concernHighCategory: "$1가 포함됩니다.",
      concernMediumCategory: "$1는 이용 행태 분석이나 개인화에 쓰일 수 있습니다.",
      concernTracking: "동의 선택 전후를 구분하려면 거부 직후 기준 저장 후 다시 분석해야 합니다.",
      concernInferred: "배너에 세부 허용 항목이 명확히 표시되지 않아 일반적인 쿠키 범주로 추정했습니다.",
      concernNecessaryOnlyDefault: "일반적으로 서비스 제공에 필요한 최소 범위라 위험이 낮은 편입니다."
    },
    alignmentLabels: {
      collectedData: "실제 수집 항목",
      tracking: "추적/광고 동작",
      thirdParty: "제3자/수탁자 통신",
      retention: "보유 기간",
      security: "보안 조치",
      overseasTransfer: "국외 이전"
    },
    alignmentReasons: {
      collectedData: "폼/요청/저장소에서 개인정보성 항목이 감지되면 수집 항목 고지가 필요합니다.",
      tracking: "추적성 요청이나 쿠키가 있으면 쿠키, 행태정보, 광고/분석 목적과 거부 방법 고지가 필요합니다.",
      thirdParty: "제3자 도메인이나 제3자 쿠키가 있으면 제공/공유/처리위탁 근거가 필요합니다.",
      retention: "수집 또는 브라우저 저장이 관찰되면 보유 기간이나 삭제 기준이 설명되어야 합니다.",
      security: "민감/결제/인증성 데이터가 관찰되면 보호 조치 설명이 필요합니다.",
      overseasTransfer: "해외 제3자나 비지역 도메인 전송 가능성이 있으면 국외 이전 또는 국제 전송 근거가 필요합니다.",
      vendor: "${vendor} 도메인은 ${category} 용도로 분류되며 ${sections} 근거가 필요합니다."
    },
    alignmentLabelPattern: "${vendor} (${category})"
  },
  en: {
    riskLevels: {
      high: "High",
      medium: "Caution",
      low: "Low",
      moderate: "Moderate",
      unknown: "Not enough information"
    },
    analysisTruncated: "This document is long, so only the first part was analyzed.",
    alignmentLevels: {
      aligned: "Well aligned",
      partial: "Partly aligned",
      misaligned: "Not aligned"
    },
    dataCategoryLabels: {
      identity: "Identity",
      contact: "Contact",
      account: "Account Info",
      payment: "Payment Information",
      device: "Device/Access Info",
      location: "Location",
      usage: "Usage Behavior",
      biometric: "Sensitive/Biometric"
    },
    positiveRuleTitles: {
      no_sale: "Says it does not sell your personal data",
      no_third_party_provision: "Says it does not give your data to other companies",
      concrete_retention: "Says how long it keeps your data",
      rights_explained: "Explains how to see, correct or delete your data",
      privacy_contact: "Lists a contact for privacy questions",
      consumer_domicile_court: "Lets you go to court where you live",
      advance_notice: "Gives at least a week's notice before changes take effect",
      refund_rules: "Explains when and how you can get a refund",
      statutory_liability_only: "Only avoids liability for events beyond its control or your own fault"
    },
    riskRuleTexts: {
      sells_data: {
        title: "Says it may sell your personal data",
        short: "Selling your personal data",
        detail: "The policy says your information can be sold to other companies, such as data brokers, so it can spread to places you don't know about.",
        advice: "Enter only the information this site really needs, and note how the policy lets you opt out or ask for deletion."
      },
      ad_partner_sharing: {
        title: "Says it passes your data to advertisers",
        short: "Passing your data to advertisers",
        detail: "Advertisers or ad partners can use your information for their own ads, so ads may follow you around other sites.",
        advice: "Turn off ad personalization or use the site's 'do not sell or share' option if it has one. Your browser's tracking protection also helps."
      },
      biometric_or_keystroke: {
        title: "Collects face, voice or fingerprint data, or your keystrokes",
        short: "Collecting biometric data or keystrokes",
        detail: "Biometric data can't be changed like a password, so a leak is hard to undo. How you type can also be used to recognize you.",
        advice: "Use face, voice or fingerprint features only when you need them, and turn off the app's camera and microphone permissions."
      },
      indefinite_retention: {
        title: "Says it keeps your data with no end date",
        short: "Keeping your data with no end date",
        detail: "Your information may stay on file even after you close your account or stop using the service. The longer it is kept, the longer it can leak.",
        advice: "Give only the information the service really needs, and ask for your data to be deleted when you leave."
      },
      change_without_notice: {
        title: "Says it can change the policy without telling you",
        short: "Changing the policy without telling you",
        detail: "How your data is handled can change without you knowing, even if it no longer matches what you agreed to.",
        advice: "With the policy page open, choose “Tell me when this document changes” in unveily's ⋯ menu to find out when it changes."
      },
      behavioral_ads: {
        title: "Shows you ads based on your activity",
        short: "Personalized ads",
        detail: "It collects what you view and search for to show ads matched to your interests.",
        advice: "If you don't want this, turn off personalized ads in the site or app settings and reset or turn off your phone's advertising ID."
      },
      affiliate_marketing_sharing: {
        title: "May pass your data to partners for marketing",
        short: "Passing your data to partners for marketing",
        detail: "Affiliates or partners may use your information to send you marketing messages, calls or emails.",
        advice: "You can leave optional marketing consent boxes unticked when you sign up, and withdraw consent later in your settings."
      },
      retention_vague: {
        title: "Doesn't say how long it keeps your data",
        short: "No set time for deleting your data",
        detail: "It only says something like 'as long as necessary', so you can't tell when your information will be deleted.",
        advice: "Close accounts you no longer use and ask the company to delete your data."
      },
      ai_training: {
        title: "May use your data or content to train AI",
        short: "Using your data to train AI",
        detail: "What you post, say or do on the service may be used to train AI models, which is hard to undo.",
        advice: "Avoid posting sensitive content, and turn on the AI-training opt-out in the settings if there is one."
      },
      sensitive_health_location: {
        title: "May use your precise location or health data for other purposes such as ads",
        short: "Using location or health data for other purposes",
        detail: "Where you are and your health are very sensitive. Here they may be used for things the service doesn't need.",
        advice: "Set the app's location permission to 'while using' or 'never', and enter health details only when you must."
      },
      forced_arbitration: {
        title: "Disputes must go to arbitration instead of court",
        short: "Arbitration instead of court",
        detail: "If something goes wrong, you can't take the company to court or join a class action; you have to use the arbitration process the company chose. That makes small claims hard to pursue.",
        advice: "Keep receipts and copies of your messages with the company. If a problem comes up, raise it with customer support in writing first.",
        adviceOptOut: "These terms let you opt out of arbitration within a set window. Send the opt-out notice the terms describe (usually by email or letter) before the window closes to keep your right to go to court."
      },
      company_seat_venue: {
        title: "Lawsuits can only be brought in one court the terms pick",
        short: "Lawsuits only in a court the terms pick",
        detail: "If there's a dispute, you'd have to go to the court the terms name (usually where the company is based) rather than one near where you live, which makes it costly and slow.",
        advice: "Clauses like this are often unenforceable against consumers. If a dispute comes up, ask your local consumer protection agency first."
      },
      terms_change_without_notice: {
        title: "Says it can change these terms without telling you",
        short: "Changing the terms without telling you",
        detail: "The terms can change without warning, so you could end up using the service on worse conditions without knowing.",
        advice: "With the terms page open, choose “Tell me when this document changes” in unveily's ⋯ menu to find out when they change."
      },
      termination_forfeiture: {
        title: "Can close your account at will and keep what you paid for",
        short: "Closing your account and keeping what you paid",
        detail: "The company can suspend or close your account at any time for any reason, and you may lose remaining credit, balance or content you bought.",
        advice: "Don't keep large balances or credits on the account; top up only what you need, and keep your receipts."
      },
      short_notice_change: {
        title: "Can change these terms at any time or on short notice",
        short: "Changing the terms on short notice",
        detail: "Changes can take effect with no set notice period or in less than a week, leaving you little time to react if you don't agree.",
        advice: "With the terms page open, choose “Tell me when this document changes” in unveily's ⋯ menu to hear about changes right away. If you don't like the new terms, you can close your account or cancel your subscription."
      },
      broad_liability_exclusion: {
        title: "Says it takes almost no responsibility for harm the service causes",
        short: "Taking almost no responsibility for harm",
        detail: "It refuses liability even for harm the company itself causes, not just for events beyond its control or your own mistakes, so getting compensation may be hard.",
        advice: "Back up anything important yourself. Clauses like this are often unenforceable, so if you suffer a loss, ask a consumer protection agency."
      },
      perpetual_content_license: {
        title: "Gets a permanent license to the content you post",
        short: "A permanent license to your content",
        detail: "The company can use your posts, photos or videos beyond running the service, for example in marketing or by selling them, with no end date, even after you leave.",
        advice: "Don't upload photos or writing you wouldn't want used in ads or sold."
      },
      terms_ai_training: {
        title: "May use the content you post to train AI",
        short: "Using your content to train AI",
        detail: "Your posts, photos or conversations may be used to train AI models, which is hard to undo.",
        advice: "Avoid posting sensitive content, and turn on the AI-training opt-out in the settings if there is one."
      }
    },
    consentCategoryLabels: {
      necessary: "Necessary/security cookies",
      functional: "Functional/preferences cookies",
      personalization: "Personalization cookies",
      analytics: "Analytics/performance cookies",
      advertising: "Advertising/marketing cookies",
      social: "Social/third-party widgets",
      third_party: "Third-party sharing/partners",
      payment: "Payment processing",
      support: "Customer support",
      error_monitoring: "Error monitoring",
      hosting: "Hosting/infrastructure",
      authentication: "Authentication",
      security: "Security",
      cdn_security: "CDN/security",
      unknown: "Unclassified external service"
    },
    consentCategoryReasons: {
      necessary: "Usually limited to service operation needs such as login, security, and session maintenance.",
      functional: "Can store preferences like language, region, and UI settings.",
      personalization: "Can adjust content or recommendations using behavioral signals.",
      analytics: "Can measure visits, clicks, and dwell time.",
      advertising: "May be used for ad identification, personalized ads, and cross-site ad network tracking.",
      social: "Social login, share buttons, and external widgets may identify users.",
      third_party: "Identifiers can be passed to external partners or service providers.",
      payment: "Information may be sent to payment providers for authorization and fraud prevention.",
      support: "A support provider may process limited information while handling customer inquiries.",
      error_monitoring: "Error and device information may be processed for incident diagnosis.",
      hosting: "A hosting provider may process data to operate the service.",
      authentication: "An identity provider may process information for login and identity verification.",
      security: "Identifiers may be processed for security checks and abuse prevention.",
      cdn_security: "Connection information may be processed for content delivery and threat protection.",
      unknown: "Review the external service's actual processing purpose directly."
    },
    sensitiveFieldLabels: {
      contact: "Contact",
      identity: "Identity",
      account: "Account",
      payment: "Payment",
      location: "Location",
      device: "Device/Access"
    },
    policySectionLabels: {
      collected_data: "What it collects",
      purpose: "Why it uses your data",
      legal_basis: "What allows it to use your data",
      retention: "How long it keeps your data",
      third_party: "Sharing with other companies",
      processors: "Companies that handle your data for it",
      overseas_transfer: "Sending your data abroad",
      automated_decision: "Automated decisions",
      cookies_tracking: "Cookies and ad tracking",
      user_rights: "Your rights over your data",
      security: "How it protects your data",
      children: "Children's data",
      dispute_liability: "Disputes and liability"
    },
    jurisdictionLabels: {
      KR: "Korea",
      US: "United States",
      GDPR: "GDPR/EU",
      GENERAL: "General"
    },
    jurisdictionBasis: {
      ip: "IP country code",
      krSignal: "Browser language/timezone or .kr domain",
      euSignal: "Browser language/timezone or EU/EEA domain",
      usSignal: "Browser language/timezone or .us domain",
      uncertain: "Insufficient jurisdiction signals"
    },
    finding: {
      noPolicyText: "No text available to analyze.",
      notPolicyText: "This text cannot be identified reliably as terms or a privacy policy.",
      jurisdiction_uncertain_title: "Jurisdiction could not be determined reliably",
      jurisdiction_uncertain_detail: "Language, timezone, and domain are not sufficient to determine KR/US/GDPR baseline with high confidence.",
      jurisdiction_uncertain_advice: "Allow users to choose the applicable compliance basis manually when needed.",
      undisclosed_third_parties_title: "Third-party request not clearly disclosed in policy",
      undisclosed_third_parties_advice: "Check if this domain is listed under third-party disclosure, processor, or international transfer sections.",
      vendor_policy_section_gap_title: "Missing policy basis for vendor purpose",
      vendor_policy_section_gap_advice: "Check whether vendor purpose-specific policy disclosure exists for the detected vendor category.",
      tracker_without_disclosure_title: "Tracking/analytics request may be insufficiently disclosed",
      tracker_without_disclosure_advice: "Check whether cookie/tracking/analytics purpose and opt-out/deactivation methods are disclosed.",
      sensitive_fields_without_category_title: "Collected fields may not be fully disclosed",
      sensitive_fields_without_category_advice: "Confirm the transmitted fields are included in disclosed collection categories; this check inspects field names only.",
      third_party_post_title: "Data sent to third-party domain",
      third_party_post_advice: "Verify whether POST/PUT/PATCH requests match consent and processor/third-party policy basis.",
      insecure_http_title: "Unencrypted HTTP request detected",
      insecure_http_advice: "If identifiers or personal data are sent over HTTP, this can be intercepted. Confirm HTTPS is enforced.",
      form_fields_without_policy_category_title: "Signup form fields may not be disclosed in policy",
      form_fields_without_policy_category_advice: "Make sure form-required fields are covered by policy collection sections.",
      many_required_sensitive_fields_title: "Many required sensitive inputs detected",
      many_required_sensitive_fields_advice: "Confirm required items are truly necessary and separate optional/consented items.",
      storage_without_disclosure_title: "Storage usage may not be sufficiently disclosed",
      storage_without_disclosure_advice: "Check whether localStorage/sessionStorage, cookies, identifiers, and retention are described clearly.",
      tracking_cookie_without_disclosure_title: "Tracking cookie disclosure may be insufficient",
      tracking_cookie_without_disclosure_advice: "Check for cookie, behavioral data, targeted advertising, and explicit opt-out guidance.",
      third_party_cookie_without_disclosure_title: "Third-party cookie disclosure may be insufficient",
      third_party_cookie_without_disclosure_advice: "Verify third-party provider lists for cookies/analytics/advertising are disclosed.",
      weak_cookie_security_title: "Cookie security attributes should be verified",
      weak_cookie_security_advice: "Auth or identifier cookies should include secure defaults (Secure/HttpOnly/SameSite).",
      tracking_without_visible_consent_title: "Tracking observed before visible consent UI",
      tracking_without_visible_consent_advice: "Check whether tracking starts before consent UI appears. Requests very early after page load need close review.",
      tracking_before_clear_choice_title: "Tracking before consent choice",
      tracking_before_clear_choice_advice: "Verify whether analytics/ads SDK or cookies run before user explicitly accepts/declines.",
      consent_no_reject_option_title: "Reject or settings path is unclear",
      consent_no_reject_option_advice: "Consent should allow refusal and granular settings; confirm this is not accept-only flow.",
      reject_hidden_in_preferences_title: "Reject option may be hidden under settings",
      reject_hidden_in_preferences_advice: "Check whether a clear reject/opt-out path is reachable only through settings.",
      tracking_despite_disabled_toggle_title: "Tracking observed while related toggles are off",
      tracking_despite_disabled_toggle_advice: "Reproduce after rejecting to verify SDK/cookies do not continue loading.",
      tracking_after_rejection_title: "Tracking observed after rejection",
      tracking_after_rejection_advice: "Verify whether post-rejection requests and cookies are strictly necessary; analytics and advertising trackers should remain blocked until opted in.",
      tracking_after_snapshot_title: "Tracking observed after baseline",
      tracking_after_snapshot_advice: "If baseline was captured after opt-out, verify tracking does not restart.",
      write_request_after_snapshot_title: "Data write request after baseline",
      write_request_after_snapshot_advice: "Check whether new writes align with consent scope.",
      gdpr_missing_core_information_title: "Possible GDPR disclosure gaps",
      gdpr_missing_core_information_advice: "GDPR disclosures should include purpose, data categories, legal basis, retention, recipients, rights, and withdrawal.",
      gdpr_tracking_without_specific_consent_notice_title: "Tracking/ad tracking consent disclosure missing",
      gdpr_tracking_without_specific_consent_notice_advice: "Consent for tracking should be explicit, informed, specific, and support easy withdrawal.",
      gdpr_transfer_without_safeguards_notice_title: "Possible cross-border transfer safeguards gap",
      gdpr_transfer_without_safeguards_notice_advice: "Check transfer mechanism: adequacy, SCCs, or other lawful safeguards.",
      gdpr_special_category_without_notice_title: "Special-category data disclosure gap",
      gdpr_special_category_without_notice_advice: "Special-category data usually needs explicit consent and stronger safeguards.",
      gdpr_profiling_without_notice_title: "Profiling/automated decision disclosure gap",
      gdpr_profiling_without_notice_advice: "Confirm logic, meaning, expected effects, and right to human review are disclosed.",
      kr_missing_core_policy_sections_title: "Missing mandatory Korea policy sections",
      kr_missing_core_policy_sections_advice: "Check whether collection, purpose, retention, rights, and security sections are clearly separated.",
      kr_third_party_without_disclosure_title: "Third-party/processor disclosure gap",
      kr_third_party_without_disclosure_advice: "Check recipients, purpose, items, retention, and processor obligations.",
      kr_tracking_without_cookie_section_title: "Cookie/tracking disclosure gap",
      kr_tracking_without_cookie_section_advice: "Check whether ad targeting, behavioral tracking, and opt-out are described in policy/consent UI.",
      kr_overseas_transfer_without_disclosure_title: "International transfer disclosure gap",
      kr_overseas_transfer_without_disclosure_advice: "Check transfer countries, recipients, retained items, purpose, period, and legal basis.",
      us_missing_transparency_sections_title: "Missing transparency disclosures under US baseline",
      us_missing_transparency_sections_advice: "Verify collection, purpose, recipients, and rights disclosures are clear.",
      us_tracking_without_optout_notice_title: "Tracking/opt-out disclosure gap",
      us_tracking_without_optout_notice_advice: "If US state privacy laws may apply, confirm sale/sharing opt-out and targeted ad opt-out guidance.",
      us_sensitive_data_without_notice_title: "Sensitive data disclosure gap",
      us_sensitive_data_without_notice_advice: "Confirm sensitive/financial data collection purpose and revocation options are clearly described.",
      us_children_without_parental_consent_title: "Child privacy gap",
      us_children_without_parental_consent_advice: "If users under 13 are allowed, verify parental controls and verifiable parental consent.",
      alignment_missing_collect_title: "Possible data-collection policy gap",
      alignment_missing_tracking_title: "Possible tracking/advertising policy gap",
      alignment_missing_third_party_title: "Possible third-party processor policy gap",
      alignment_missing_retention_title: "Possible retention policy gap",
      alignment_missing_security_title: "Possible security measure policy gap",
      alignment_missing_overseas_transfer_title: "Possible cross-border transfer policy gap",
      alignment_generic_advice: "Align real behavior with policy sections for actual disclosure and implementation."
    },
    findingTemplates: {
      noPolicyText: "No text available to analyze.",
      undisclosedThirdParties: "$1 was requested.",
      trackerWithoutDisclosure: "Tracker domains were detected: $1.",
      sensitiveFieldsWithoutCategory: "Observed fields: $1.",
      insecureHttp: "Requests observed on HTTP: $1.",
      storageWithoutDisclosure: "Detected storage keys: $1.",
      trackingCookiesWithoutDisclosure: "Tracking cookies detected: $1.",
      thirdPartyCookiesWithoutDisclosure: "Third-party cookies detected: $1.",
      weakCookieSecurity: "Review Secure and SameSite attributes for: $1.",
      thirdPartyPost: "POST/PUT/PATCH requests were sent to: $1.",
      consentNoRejectOption: "An accept action is visible but no reject/settings option was detected in this consent banner.",
      consentRejectHidden: "Accept and settings controls are visible, but a direct reject option is not immediately detected.",
      trackingAfterSnapshot: "After baseline, $1 tracking requests and $2 tracking cookies were observed.",
      writeRequestAfterSnapshot: "Write request observed from: $1.",
      trackingWithoutVisibleConsent: "$1 tracking requests and $2 tracking cookies were observed before consent UI was visible.",
      trackingBeforeClearChoice: "Tracking was observed while consent UI was visible: $1 requests and $2 tracking cookies.",
      trackingTimingUnknown: "$1 tracking requests and $2 tracking cookies were in the same observation window, but no choice time was available to prove they occurred before consent.",
      trackingDespiteDisabledToggle: "Tracking request/cookie was observed even with $1 ad/analytics toggles disabled.",
      trackingDisabledTimingUnknown: "$1 disabled ad/analytics toggles and tracking were observed in the same window, but no choice time was available to prove tracking happened after rejection.",
      trackingAfterRejection: "After rejection, $1 tracking requests and $2 tracking cookies were observed.",
      trackingAfterRejectionTimingUnknown: "Rejection and $1 tracking requests and $2 tracking cookies were observed in the same window, but their order could not be established.",
      noDataFound: "No clear personal data category is detected; check a dedicated data collection table in policy text.",
      summaryIntro: "Risk level appears to be '$1'.",
      summaryDataFound: "The document suggests possible collection of: $1.",
      summaryFocusRisk: "Most important: $1.",
      summaryPositive: "Good signs: $1.",
      cookieDefaultEnabledSuffix: " default on.",
      cookieInferredSuffix: " inferred.",
      syntheticPreferencesLabel: "Preferences",
      baselineLabel: "Baseline",
      notDetected: "N/A"
    },
    consentChoicePrefixes: {
      accept_all: "This choice allows all cookies.",
      necessary_only: "This choice allows only necessary cookies.",
      preferences: "This choice opens detailed settings and allows per-item control.",
      save_choices: "This choice saves currently selected categories.",
      unknown: "Cookie choice."
    },
    consentChoiceDetails: {
      inferred: "Inferred allowed scope: $1",
      explicit: "Allowed scope: $1",
      riskSuffix: " The risk level is $1.",
      concernHighCategory: "Included: $1.",
      concernMediumCategory: "$1 may be used for behavior analysis or personalization.",
      concernTracking: "Compare before and after consent selection with a fresh observation baseline.",
      concernInferred: "Specific toggles were not fully visible in banner; categories were inferred from common patterns.",
      concernNecessaryOnlyDefault: "This usually looks like a minimum scope for service operation, so risk is generally lower."
    },
    alignmentLabels: {
      collectedData: "Collected Data",
      tracking: "Tracking/Advertising",
      thirdParty: "Third-party / Processor Communications",
      retention: "Retention",
      security: "Security Measures",
      overseasTransfer: "Overseas Transfer"
    },
    alignmentReasons: {
      collectedData: "If personal data is observed in forms/requests/storage, a collection disclosure is required.",
      tracking: "If tracking requests/cookies are present, cookie/tracking/ads purpose and opt-out must be disclosed.",
      thirdParty: "If third-party domains/cookies exist, provider/recipient basis is required.",
      retention: "If collection or storage is observed, retention and deletion criteria should be described.",
      security: "If sensitive/payment/auth data is observed, security protections should be described.",
      overseasTransfer: "If cross-border or non-local transfer is observed, transfer basis is required.",
      vendor: "${vendor} is classified as ${category}; required policy sections: ${sections}."
    },
    alignmentLabelPattern: "${vendor} (${category})"
  }
};

function analyzerLocale() {
  const locale = localeCode();
  return locale === "en" ? "en" : "ko";
}

function formatTemplate(template, params) {
  return params.reduce((text, value, index) => text.replaceAll(`$${index + 1}`, String(value)), template);
}

function tA(path, params = [], locale = analyzerLocale()) {
  const localeData = ANALYZER_TEXT[locale] || ANALYZER_TEXT.ko;
  const fallbackData = ANALYZER_TEXT.ko;
  const lookup = (data) =>
    path
      .split(".")
      .reduce((value, key) => (value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined), data);

  const found = lookup(localeData);
  const template = (typeof found === "string" ? found : undefined) || lookup(fallbackData) || "";
  return formatTemplate(String(template), params);
}

// Read-only access to the analyzer's own strings (e.g. "analysisTruncated")
// for renderers outside this module, in the current locale.
export function analyzerText(path, params = []) {
  return tA(String(path || ""), Array.isArray(params) ? params : []);
}

function riskLevelLabel(level) {
  return tA(`riskLevels.${level}`);
}

function requestedLocale(locale) {
  return locale === "ko" || locale === "en" ? locale : analyzerLocale();
}

// Built on first use: the rule tables are defined further down.
let riskRuleIds = null;
function riskRuleIdSet() {
  riskRuleIds ||= new Set([...PRIVACY_RISK_RULES, ...TERMS_RISK_RULES].map((rule) => rule.id));
  return riskRuleIds;
}

// Ruling R1: the short name of a privacy or terms risk ("맞춤형 광고" /
// "Personalized ads") in `locale` (default: the chosen language), for
// surfaces that list risks by id, such as saved-document notifications.
// Ids that are not rules of this version (older snapshots) have no name: "".
export function riskTitle(id, locale) {
  const key = String(id ?? "");
  if (!riskRuleIdSet().has(key)) return "";
  const language = requestedLocale(locale);
  return tA(`riskRuleTexts.${key}.short`, [], language) || tA(`riskRuleTexts.${key}.title`, [], language);
}

// The plain name of a policy section id in `locale` (default: the chosen
// language); "" for an id that is not a section.
export function policySectionTitle(id, locale) {
  const key = String(id ?? "");
  if (!POLICY_SECTION_RULES.some((rule) => rule.id === key)) return "";
  return tA(`policySectionLabels.${key}`, [], requestedLocale(locale));
}

function dataCategoryLabel(id) {
  return tA(`dataCategoryLabels.${id}`) || id;
}

function positiveRuleLabel(id) {
  return tA(`positiveRuleTitles.${id}`) || id;
}

function riskRuleLabel(id) {
  return tA(`riskRuleTexts.${id}.title`) || id;
}

function riskRuleAdvice(id) {
  return tA(`riskRuleTexts.${id}.advice`) || "";
}

function riskRuleDetail(id) {
  return tA(`riskRuleTexts.${id}.detail`) || "";
}

function consentCategoryLabel(id) {
  return tA(`consentCategoryLabels.${id}`) || id;
}

function consentCategoryReason(id) {
  return tA(`consentCategoryReasons.${id}`) || "";
}

function sensitiveFieldLabel(id) {
  return tA(`sensitiveFieldLabels.${id}`) || id;
}

function policySectionLabel(id) {
  return tA(`policySectionLabels.${id}`) || id;
}

function jurisdictionLabel(code) {
  return tA(`jurisdictionLabels.${code}`) || code;
}

function jurisdictionBasisLabel(key) {
  return tA(`jurisdictionBasis.${key}`) || key;
}

function consentChoicePrefix(type) {
  return tA(`consentChoicePrefixes.${type}`) || "";
}

function consentChoiceDetail(type, inferred, categories) {
  const labels = (categories || []).map((category) => category.label);
  const template = inferred ? tA("consentChoiceDetails.inferred") : tA("consentChoiceDetails.explicit");
  return template.replaceAll("$1", labels.length ? labels.join(", ") : tA("findingTemplates.notDetected"));
}

function sectionFindingsTitle(id) {
  return tA(`finding.${id}`) || id;
}

function sectionFindingTitle(id) {
  return sectionFindingsTitle(id);
}

function sectionFindingAdvice(id) {
  return tA(`finding.${id}_advice`) || "";
}

function sectionFindingDetail(id) {
  return tA(`finding.${id}_detail`) || sectionFindingAdvice(id);
}

function alignmentLabel(pattern) {
  return tA(`alignmentLabels.${pattern}`) || pattern;
}

function alignmentReason(key, params = []) {
  return tA(`alignmentReasons.${key}`, params);
}

// Data categories are listed as facts; they never change the level.
// Korean examples are matched with containsTerm (not glued to a preceding
// syllable), Latin ones on token boundaries with plurals.
const DATA_CATEGORIES = [
  { id: "identity", examples: ["이름", "성명", "name", "생년월일", "date of birth", "성별", "gender", "국적", "nationality"] },
  { id: "contact", examples: ["이메일", "email", "전화번호", "휴대전화", "휴대폰", "phone", "주소", "address", "연락처"] },
  { id: "account", examples: ["아이디", "username", "password", "비밀번호", "프로필", "profile", "계정"] },
  { id: "payment", examples: ["결제", "payment", "카드", "신용카드", "카드번호", "credit card", "청구", "billing", "계좌", "bank account"] },
  { id: "device", examples: ["ip address", "ip주소", "쿠키", "cookie", "device", "기기", "단말기", "browser", "브라우저", "로그", "접속기록", "log"] },
  { id: "location", examples: ["location", "위치", "gps", "geolocation", "주소록"] },
  { id: "usage", examples: ["usage", "이용기록", "행동", "analytics", "분석", "클릭", "방문", "검색 기록", "검색기록"] },
  { id: "biometric", examples: ["biometric", "생체", "얼굴", "face", "지문", "fingerprint", "건강", "health", "민감정보"] }
];
const SENSITIVE_DATA_CATEGORY_IDS = new Set(["biometric", "location"]);

const LEVEL_SCORES = { low: 15, medium: 50, high: 85, unknown: null };

// Privacy-policy rules. A rule fires on one body sentence where one of its
// variants matches: every `requires` pattern matches the sentence, `skip` does
// not, a pattern matches, `accept` (if any) agrees and the match is not negated
// in its own clause (isNegatedMatch). A rejected match is retried from its next
// character, so one negated span cannot hide a later affirmative one. Patterns
// must be global; `requires` and `skip` must not be (they are used with
// .test()). Word runs are bounded so that attacker-controlled text cannot cause
// super-linear backtracking.
const KO_WORDS = (max) => String.raw`(?:[^\s.]{1,20}\s+){0,${max}}?`;
const KO_PREDICATE = String.raw`(?:하|합|할|해|함|됩|되|될|된)`;
const KO_PERSONAL_DATA = String.raw`(?:개인\s*정보|이용자\s*정보|회원\s*정보|고객\s*정보|개인\s*데이터)`;
// Data flows in only when the recipient itself is the object of "from" or
// "by" ("transferred from advertising networks", "shared by our partners",
// "광고주로부터 제공받"). How the data was obtained ("information we receive
// from you", "products you purchase from us") does not change the direction
// of "share … with advertisers". English recipients carry the NOT_FROM
// lookbehind; Korean recipients are directional (…에게 제공) and the span is
// checked for a source marked …로부터 제공받.
const NOT_FROM = String.raw`(?<!\b(?:from|by)\s+(?:(?:our|the|its|their|other|some|certain|selected|trusted|third-party|business)\s+){0,2})`;
const INBOUND_SPAN = /(?:으로|로)부터[^.]{0,30}?(?:제공\s*받|수집|수령|받)|에게서/u;
// "Our partners share information with us about … advertisers": the verb's
// own recipient is "us", so the data comes in. A "to us" inside a relative
// clause ("information you provide to us") does not count, and "US" / "US-based"
// (the United States) is not "us", so the pronoun is matched in lower case only.
const RECIPIENT_IS_US = /^[\w'’-]+\s+(?:(?![Yy]ou\b)[\w'’-]+\s+){0,4}?(?:with|With|WITH|to|To|TO)\s+us\b(?!-)/u;
const outbound = (sentence, match) => !INBOUND_SPAN.test(match[0]) && !RECIPIENT_IS_US.test(match[0]);
// Non-personal data. The Korean forms ("비(非) 개인 정보", "개인을 식별할 수
// 없는 정보") skip a sentence only when it does not also name personal data on
// its own ("…정보뿐 아니라 개인정보도 영구 보관합니다"). A tester with .test(),
// usable as a rule's skip; anyOf() combines testers.
const AGGREGATE_TERMS = /\baggregat|\bde-?identified|\banonymi[sz]|\bnon-?personal|\bpseudonymi[sz]|통계\s*(?:정보|자료|목적)|익명|가명\s*정보|비식별/iu;
const KO_NON_PERSONAL = /(?<![가-힣])비\s*개인\s*(?:정보|데이터)|개인을\s*식별할\s*수\s*없는/u;
const KO_PERSONAL_DATA_ITSELF = /(?<!비\s{0,2})개인\s*정보/u;
const AGGREGATE_ONLY = {
  test: (sentence) => AGGREGATE_TERMS.test(sentence) || (KO_NON_PERSONAL.test(sentence) && !KO_PERSONAL_DATA_ITSELF.test(sentence))
};
const anyOf = (...testers) => ({ test: (sentence) => testers.some((tester) => tester.test(sentence)) });
const CONSENT_ONLY = /\bwith\s+your\s+(?:prior\s+|explicit\s+|express\s+|separate\s+)?consent\b|\bif\s+you\s+(?:consent|agree|opt\s*in|choose\s+to)\b|\b(?:only\s+)?(?:when|where)\s+you\s+(?:consent|agree|opt\s*in)\b|\bopt(?:ed)?[- ]in\b|동의(?:한|하신|하는)\s*경우|동의를\s*(?:받아|받은|얻어|얻은)|동의\s*(?:하에|시에?)/iu;
const LAW_ONLY = /\b(?:required|permitted|authori[sz]ed|compelled)\s+by\s+(?:applicable\s+)?law\b|\bto\s+comply\s+with\s+(?:a\s+|the\s+|applicable\s+)?(?:law|legal)|법령(?:에\s*(?:따라|의해|의한|근거)|상)|법률(?:에\s*(?:특별한\s*규정|따라|의해|의한))|법에\s*따라/iu;
const OPT_OUT_BEFORE = /\b(?:opt(?:-|\s)?outs?\s+(?:of|from)|limit|object\s+to|turn\s+off|disable|refuse|reject)\s+(?:[\w'’-]+\s+){0,2}$/iu;
const PERSONAL_DATA_MENTION = /\b(?:data|information|identifiers?|profiles?|audiences?|personal|e-?mail\s+address(?:es)?)\b|정보/iu;

// After "sell" only a list of other verbs ("sell, rent, or lease") and then
// determiners/adjectives may come before the data, so "sellers who sell
// through our platform provide information" and "when you buy or sell, your
// personal information is shared" do not match.
const SALE_VERB_LIST = String.raw`(?:,?\s+(?:or|and|otherwise|rent|lease|trade|share|sharing|disclose|transfer|license|monetize|monetise)\b){0,5}`;
const SALE_OBJECT_WORD = String.raw`(?:your|our|their|its|the|any|all|such|this|that|these|those|some|of|personal|sensitive|user|users['’]?|customer|customers['’]?|member|members['’]?|consumer|consumers['’]?|subscriber|account|contact|usage|location|health|collected|other|name|names|email|e-?mail|address|addresses|phone|numbers?|and|or)`;
// The first object word follows a space (never a comma, so "when you buy or
// sell, your information …" does not match); later ones may be comma-listed
// ("your name, email address and other information").
const SALE_OBJECT_WORDS = String.raw`(?:\s+${SALE_OBJECT_WORD}(?:,?\s+${SALE_OBJECT_WORD}){0,7})?`;
const SALE_PATTERNS = [
  new RegExp(String.raw`\b(?:sell|sells|selling|sold|rent|rents|renting|rented|lease|leases|leasing|leased)\b["'”’]?${SALE_VERB_LIST}${SALE_OBJECT_WORDS},?\s+(?:data|information|details|e-?mail\s+address(?:es)?)\b`, "giu"),
  /\b(?:data|information)\s+(?:is|are|will\s+be|may\s+be|can\s+be|might\s+be|has\s+been|have\s+been)\s+["“]?(?:sold|rented|leased)\b/giu,
  /\b(?:to|with)\s+(?:third[- ]party\s+)?data\s+brokers?\b/giu,
  new RegExp(String.raw`${KO_PERSONAL_DATA}(?:를|을|는|은|가|이)?\s*${KO_WORDS(3)}(?:판매|매매|대여)${KO_PREDICATE}`, "gu"),
  /데이터\s*브로커(?:들)?(?:에게|에|와|측에)/gu
];

const THIRD_PARTY_PROVISION_PATTERNS = [
  new RegExp(String.raw`제\s*3\s*자(?:에게|에|와|과)?\s*${KO_WORDS(3)}(?:제공|공유)${KO_PREDICATE}`, "gu"),
  new RegExp(String.raw`\b(?:share|shares|disclose|discloses|provide|provides|transfer|transfers|give|gives)\b[^.;:]{0,60}?${NOT_FROM}\bthird[- ]parties\b`, "giu")
];

const AD_PARTNER_PATTERNS = [
  new RegExp(String.raw`\b(?:share|shares|shared|sharing|disclose|discloses|disclosed|provide|provides|provided|transfer|transfers|transferred|sell|sells)\b[^.;:]{0,100}?${NOT_FROM}\b(?:advertisers|advertising\s+(?:partners|networks|companies|providers)|ad\s+(?:networks|partners))\b`, "giu"),
  /\b(?:share|shares|shared|disclose|discloses|disclosed|provide|provides|provided)\b[^.;:]{0,120}?\bfor\s+their\s+own\s+(?:direct\s+)?(?:marketing|advertising)\b/giu,
  /\bwe\b(?:\s+[\w'’-]{1,30}){0,3}?\s+(?:share|sell|disclose)\b[^.;:]{0,100}?\bcross[- ]context\s+behaviou?ral\s+advertising\b/giu,
  new RegExp(String.raw`${KO_PERSONAL_DATA}[^.]{0,40}?광고주(?:에게|에|측에)\s*${KO_WORDS(2)}(?:제공|공유|판매)${KO_PREDICATE}`, "gu"),
  new RegExp(String.raw`광고주(?:에게|에|측에)\s*${KO_WORDS(3)}${KO_PERSONAL_DATA}(?:를|을)\s*${KO_WORDS(1)}(?:제공|공유|판매)${KO_PREDICATE}`, "gu")
];

const BUSINESS_TRANSFER = /\bto\s+(?:the|a|an|any|our|its)\s+(?:buyer|purchaser|acquirer|successor|acquiring\s+(?:company|entity|party))\b|\b(?:in\s+(?:connection\s+with|the\s+event\s+of)|as\s+(?:a\s+)?part\s+of|during)\s+(?:a\s+|an\s+|any\s+)?(?:merger|acquisition|bankruptcy|reorgani[sz]ation|sale\s+of\s+(?:all\s+or\s+)?(?:substantially\s+all\s+)?(?:our|the|its)\s+(?:assets|business|company)|business\s+transfer)|인수자|양수인|양수자|합병\s*시|영업\s*(?:의\s*)?(?:전부\s*또는\s*일부\s*)?양도\s*시/iu;
const OTHER_SALE_RECIPIENT = /\bto\s+(?:[\w'’-]+\s+){0,2}?(?:data\s+brokers?|third\s+parties|advertisers|partners|marketers|companies|anyone)\b|데이터\s*브로커|광고주|제\s*3\s*자/iu;
const RETENTION_CONTEXT = /\b(?:retain\w*|retention|keep|keeps|kept|store[sd]?|storing|delet\w*|eras\w*|destroy\w*)\b|보유|보관|보존|파기|삭제|이용\s*기간/iu;
const WITHOUT_NOTICE = /\bwithout\s+(?:any\s+)?(?:prior\s+|advance\s+|further\s+|additional\s+|separate\s+)?(?:notice|notification|notifying|informing|telling)\b|(?:사전\s*)?(?:공지|고지|통지|통보|안내|예고)\s*(?:없이|하지\s*않고)/iu;
const POLICY_OBJECT = /\b(?:policy|policies|statement|terms|agreement)\b|\b(?:privacy|this)\s+notice\b|방침|약관|정책/iu;
// Signing in with the phone's own fingerprint or face check keeps the
// biometric on the device, unless the sentence says it reaches the company.
// "on your device/phone" alone is not enough ("collected on your device"); it
// counts after a sign-in or matching word ("fingerprint login on your device",
// "verified on your device", "the fingerprint sensor on your phone"), but not
// as "… on our servers, not on your device" or "by your phone number". The
// phone's secure hardware or operating system ("stored in the Secure
// Enclave", "processed by your device's operating system") is the device too,
// and so is unlocking the app, phone or screen ("to unlock the app"), a
// fingerprint sensor or login, and signing in with a fingerprint ("We use your
// fingerprint to log you in", checked in the rule), as 잠금 해제 / 간편 로그인
// are in Korean. Unlocking features ("to unlock new lenses") and signing in
// with a voiceprint, face data or keystrokes are not the phone's own check.
const DEVICE_PLACE = String.raw`(?:your|the)\s+(?:own\s+)?(?:device|i?phone|smartphone|handset)(?:['’]s\s+(?:operating\s+system|OS|secure\s+(?:enclave|element)))?\b|(?:your|the)\s+(?:(?:device|phone)['’]s\s+)?(?:secure\s+(?:enclave|element)|trusted\s+execution\s+environment|operating\s+system)\b`;
const STAYS_ON_DEVICE = new RegExp(String.raw`\b(?:stays?|remains?|stored|kept|processed|saved|handled)\s+(?:only\s+)?(?:locally\b|(?:on|in|by|within)\s+(?:${DEVICE_PLACE}))|\bnever\s+leaves\s+your\s+(?:device|phone)\b`, "iu");
const FINGERPRINT_SIGN_IN = /\bto\s+(?:log|sign)\s*(?:you\s+)?in\b/iu;
const DEVICE_SIGN_IN = String.raw`\bto\s+unlock\s+(?:the|this|our|your)\s+(?:app|application|device|i?phone|smartphone|handset|screen)\b|\bfingerprint\s+(?:sensor|reader|scanner|log-?in|sign-?in|unlock)\b|\bsecure\s+(?:enclave|element)\b|\btrusted\s+execution\s+environment\b`;
const ON_DEVICE_BIOMETRIC = new RegExp(String.raw`\bTouch\s+ID\b|\bFace\s+ID\b|\bon-device\b|${DEVICE_SIGN_IN}|\b(?:log\s*in|login|sign\s*in|unlock\w*|authenticat\w*|verif\w*|sensor|registered|matched)\b[^.;:]{0,40}(?<!\b(?:not|than)\s+)\b(?:on|by)\s+your\s+(?:device|phone)\b(?!\s+(?:number|carrier|provider|bill|plan))|${STAYS_ON_DEVICE.source}|FIDO|생체\s*(?:정보\s*)?인증|인증\s*수단|간편\s*(?:인증|로그인)|잠금\s*해제|(?:스마트폰|휴대폰|휴대전화|단말기?|기기)\s*(?:내|에|의)`, "iu");
const REACHES_COMPANY = /\b(?:our|its|the\s+company['’]s)\s+(?:servers?|systems?|databases?|cloud|data\s*cent(?:er|re)s?|records)\b|\bshar(?:e|es|ed|ing)\b|\bupload\w*|\btransmit\w*|\bsen[dt]\s+(?:it|them)?\s*to\s+us\b|\b(?:collected|obtained|received|gathered|acquired|accessed|captured)\s+by\s+us\b|서버|데이터\s*베이스|전송|공유|제\s*3\s*자/giu;
// "we do not transmit it to our servers" / "서버로 전송되지 않습니다" deny the upload.
function reachesCompany(sentence) {
  return Array.from(sentence.matchAll(REACHES_COMPANY)).slice(0, MAX_RULE_MATCHES_PER_PATTERN)
    .some((reach) => !isNegatedMatch(sentence, reach.index));
}
// The company handling the biometric itself keeps the rule on, whatever
// on-device wording sits beside it. Each signal counts only in a clause that
// is not negated ("we do not store it", "회사는 이를 저장하지 않습니다"):
// - we / the company + collect, keep, retain, store, record, process, save,
//   upload … with the biometric as the object ("we record your fingerprint",
//   "We collect the fingerprints registered on your device"). No when/if
//   clause may sit between ("We only receive a token when your fingerprint
//   is verified"), and "we let you …" is the user's act;
// - after the biometric, "… and we keep it / retain a copy";
// - passive "is collected / retained / stored / kept / recorded / saved /
//   uploaded / processed";
// - Korean: the biometric as the object of 수집·보관·보유·저장·기록·처리·
//   업로드·전송하 ("지문 정보를/도 수집합니다", "지문 정보는 회사가
//   수집하여"), or "회사에 보관됩니다";
// - our servers / database / cloud, 서버, 데이터베이스 (REACHES_COMPANY).
// Keeping it on the device is not company handling: "is stored only on your
// device", "is collected and stored locally", "we keep your face data only on
// your device", "휴대폰에만 저장합니다". "use" is the vaguest verb: it does
// not count for a device feature ("use the fingerprint sensor / fingerprint
// login") or when the sentence also says the biometric stays on the device or
// that the company does not receive it ("…; it never leaves your device",
// "…; we never receive it", "… and do not store it").
const COMPANY_SUBJECT = String.raw`\b(?:we|the\s+company|our\s+company)\b(?:\s+(?!(?:you|users?)\b)[\w'’-]+){0,3}?\s+`;
const COMPANY_KEEPING_VERB = String.raw`(?:collect|obtain|receive|gather|acquire|capture|keep|retain|store|record|process|save|upload|hold)(?:s|es|ed|d)?|kept|held`;
const COMPANY_TAKES_BEFORE = new RegExp(String.raw`${COMPANY_SUBJECT}(${COMPANY_KEEPING_VERB}|(?:use|access)(?:s|es|ed|d)?|have\s+access\s+to)\b(?:\s+(?!(?:when|whenever|if|after|once|while|because|unless|until|so)\b)[\w'’-]+){0,5}?\s*$`, "iu");
const COMPANY_KEEPS_IT = new RegExp(String.raw`${COMPANY_SUBJECT}(${COMPANY_KEEPING_VERB})\s+(?:it|them|a\s+copy|copies)\b`, "giu");
const PASSIVE_HANDLING = /\b(?:is|are|was|were|be|been|being)\s+(?:(?:also|then|first|\w+ly)\s+)?(?:collected|retained|stored|kept|recorded|saved|uploaded|processed)\b/giu;
const DEVICE_KEEPING_VERB = /^(?:stor|keep|kept|retain|process|sav|hold|held|record)/iu;
const KEPT_ON_DEVICE = new RegExp(String.raw`^(?:\s+(?:data|templates?|information|scans?|images?|geometry|patterns?|it|them|a\s+copy|copies))?(?:,?\s+(?:and|or)\s+(?:\w+ly\s+)?\w+ed)*\s+(?:(?:only|solely|entirely|exclusively|securely|safely|encrypted|temporarily)\s+)*(?:locally\b|on-device\b|(?:on|in|within|inside|by)\s+(?:${DEVICE_PLACE}))`, "iu");
// Keeping or retaining the biometric itself beside "use" ("… and retain it for
// 2 years", "… and save it to your account"); keeping something else ("keep
// your account secure", "save time") is not.
const KEEP_SIGNAL = /\b(?:keep|keeps|kept|retain|retains|retained|store|stores|stored|storing|save|saves|saved|saving|hold|holds|held|upload|uploads|uploaded|uploading)\s+(?:it|them|a\s+copy|copies|(?:the|this|that|these|those|such|your)\s+(?:[\w-]+\s+){0,2}?(?:data|templates?|information|scans?|images?|geometry|prints?|fingerprints?|faceprints?|voiceprints?|biometrics?|recordings?))\b/giu;
const KO_HANDLING_AFTER = /^\s*(?:을|를|도|(?:은|는)\s*(?:회사|당사)(?:가|에서))\s*((?:[^\s.]{1,20}\s+){0,3}?)(수집|보관|보유|저장|기록|처리|업로드|전송)(?:하|합|할|한|해|했)/u;
const KO_DEVICE_PLACE = /(?:스마트폰|휴대폰|휴대전화|단말기?|기기)\s*(?:내|안)?\s*(?:에만|에서만|에|에서)\s*(?:[^\s.]{1,20}\s+)?$/u;
const KO_PASSIVE_COMPANY = /(?:회사|당사)\s*(?:의\s*)?(?:(?:서버|시스템|데이터\s*베이스|DB)\s*)?(?:에\s*의해|에게|에서|에|로|으로)\s*(?:[^\s.]{1,20}\s+){0,2}?(?:수집|보관|보유|저장|기록|전달|제공)(?:되|됩|된|돼)/gu;

function anyMatch(sentence, pattern, test) {
  return Array.from(sentence.matchAll(pattern)).slice(0, MAX_RULE_MATCHES_PER_PATTERN).some(test);
}

function companyHandlesBiometric(sentence, match) {
  const end = match.index + match[0].length;
  const unnegated = (index) => !isNegatedMatch(sentence, index);
  const before = sentence.slice(Math.max(0, match.index - 120), match.index);
  const taken = COMPANY_TAKES_BEFORE.exec(before);
  if (taken && unnegated(match.index - before.length + taken.index)) {
    const verb = taken[1];
    const after = sentence.slice(end, end + 80);
    const keptOnDevice = DEVICE_KEEPING_VERB.test(verb) && KEPT_ON_DEVICE.test(after);
    const weakUse = /^use/iu.test(verb) && !anyMatch(sentence, KEEP_SIGNAL, (found) => found.index >= end &&
      unnegated(found.index) && !KEPT_ON_DEVICE.test(sentence.slice(found.index + found[0].length, found.index + found[0].length + 80)));
    if (!keptOnDevice && !weakUse) return true;
  }
  if (anyMatch(sentence, COMPANY_KEEPS_IT, (found) => found.index >= end && unnegated(found.index) &&
    !(DEVICE_KEEPING_VERB.test(found[1]) && KEPT_ON_DEVICE.test(sentence.slice(found.index + found[0].length, found.index + found[0].length + 80))))) return true;
  if (anyMatch(sentence, PASSIVE_HANDLING, (found) => unnegated(found.index) &&
    !KEPT_ON_DEVICE.test(sentence.slice(found.index + found[0].length, found.index + found[0].length + 80)))) return true;
  const koHandled = KO_HANDLING_AFTER.exec(sentence.slice(end, end + 120));
  if (koHandled && unnegated(end + koHandled[0].length - 1) &&
    !(KO_DEVICE_PLACE.test(koHandled[1]) && !/수집|업로드|전송/u.test(koHandled[2]))) return true;
  return anyMatch(sentence, KO_PASSIVE_COMPANY, (found) => unnegated(negationIndex(found)));
}
// "device fingerprint", "fingerprint of your browser": the device word must
// modify the fingerprint itself, not just appear nearby ("a fingerprint
// template created on your device" is biometric). So does a fraud word right
// before it ("fraud-prevention fingerprints"), naming something else a
// fingerprint ("a device identifier, sometimes called a fingerprint"), or a
// browser, configuration or identifier word right after a fingerprint that is
// not the person's ("a fingerprint is generated from your browser
// configuration"). A fraud or security purpose alone is not enough: "We
// collect fingerprints to prevent fraud" is biometric.
const DEVICE_WORD_BEFORE = /\b(?:browser|device|digital|canvas|technical|computer|fraud(?:[- ](?:prevention|detection))?|anti-?fraud)\s*$/iu;
const NAMED_AS_FINGERPRINT = /\b(?:called|known\s+as|referred\s+to\s+as)\s+(?:a\s+|an\s+|the\s+)?["“'‘]?$/iu;
const DEVICE_WORD_AFTER = /^s?\s+(?:of|for|from|based\s+on)\s+(?:your\s+|the\s+|a\s+|this\s+)?(?:browser|device|computer|phone|system|connection)/iu;
const BROWSER_WORD_AFTER = /^[^.;:]{0,40}?\b(?:browser|configuration|identifier)\b/iu;
const PERSON_BEFORE = /\b(?:your|his|her|their|users?['’]?|customers?['’]?|members?['’]?|employees?['’]?|person['’]s)\s+$/iu;
const BIOMETRIC_NOUN_AFTER = /^s?\s+(?:scans?|images?|templates?|data|sensors?|readers?|scanners?|log-?in|sign-?in|unlock\w*|authentication|verification|recognition)\b/iu;
function deviceFingerprint(sentence, match) {
  const before = sentence.slice(Math.max(0, match.index - 30), match.index);
  const after = sentence.slice(match.index + match[0].length, match.index + match[0].length + 60);
  if (DEVICE_WORD_BEFORE.test(before) || NAMED_AS_FINGERPRINT.test(before) || DEVICE_WORD_AFTER.test(after)) return true;
  return !PERSON_BEFORE.test(before) && !BIOMETRIC_NOUN_AFTER.test(after) && BROWSER_WORD_AFTER.test(after);
}
const IRREVERSIBLE_HASH = /\b(?:cryptographic|one-way|irreversibl\w*)\s+hash|\bhash\w*\b[^.;:]{0,60}\bcannot\s+be\s+(?:reversed|deciphered|decrypted)/iu;
const RULE_BREAKERS_ONLY = /\bif\s+(?:you|your\s+account)\b[^.;:]{0,100}\b(?:breach|violat|abus|fraud)|(?:위반|부정\s*이용)[^.]{0,30}경우/iu;
const HUMAN_TRAINING_BEFORE = /\b(?:staff|employees?|personnel|people|team|workers?|agents?)\b(?:\s+[\w'’-]+){0,2}\s*$/iu;
const TRAINING_INPUT = /\b(?:your|user|users['’]?|customer|personal|data|information|content|posts?|messages?|conversations?|chats?|recordings?|activity|interactions?|uploads?|photos?|images?|voice|inputs?|prompts?)\b|개인\s*정보|이용자|회원|콘텐츠|게시물|대화|데이터|정보|기록|음성|이미지|사진|프롬프트|입력/iu;
const AD_PURPOSE = /\badvertis\w*|\bads?\b|\bmarketing\b|광고|마케팅/giu;
// What follows AI … 학습/훈련 when it means training a model, not studying
// ("AI 학습 진단", "AI 학습 코칭" are study services, and "AI 학습 목적 설문" is a
// survey of study goals): a use or purpose form (학습에 활용, 학습을 위해,
// 학습을 목적으로, 학습 목적으로, 학습 용도로, 학습 목적 및 …, 학습 목적:, 학습 데이터),
// "학습 등을/등에", or an enumeration that goes on to model work (학습 및 성능
// 향상, 학습과 개선, 학습·개선, 학습, 서비스 개선). The enumerator must follow
// 학습 itself: in "AI 학습 분석 및 맞춤형 학습 추천" it follows 분석.
const KO_MODEL_WORK = String.raw`(?:(?:서비스|성능|품질|모델|기능|기술|정확도|알고리즘|시스템|제품)(?:의)?\s*)?(?:개선|향상|고도화|개발|최적화)`;
const KO_TRAINING_TAIL = [
  String.raw`에\s*(?:이용|활용|사용)`,
  String.raw`용\s*(?:데이터|자료로)`,
  String.raw`(?:을|를)\s*(?:위(?:해|하여|한)|목적)`,
  String.raw`\s*(?:(?:목적|용도)(?:으로|로|에|을|의|상|\s*(?:및|등|·|,|/|[:：]))|데이터)`,
  String.raw`\s*등(?:을|를|에|의|으로|\s+${KO_MODEL_WORK})`,
  String.raw`(?:\s*(?:및|·|,|/)\s*|(?:과|와)\s+)${KO_MODEL_WORK}`,
  "시키|시켜"
].join("|");

function nearbyText(sentence, match, radius) {
  return sentence.slice(Math.max(0, match.index - radius), match.index + match[0].length + radius);
}

// The user's data or content used to train AI models. Shared by the privacy
// rule (ai_training) and the terms rule (terms_ai_training).
const AI_TRAINING_MATCHER = {
  patterns: [
    /\b(?:train|trains|trained|training)\b(?:(?!,\s*(?:(?:and|but)\s+)?(?:we|you|our|they)\b|,\s*but\b)[^.;:]){0,60}?\b(?:models?|AI|artificial\s+intelligence|machine[- ]learning|algorithms?|LLMs?|neural\s+networks?)\b/giu,
    /\b(?:AI|artificial\s+intelligence|machine[- ]learning|generative)\b(?:(?!,\s*(?:(?:and|but)\s+)?(?:we|you|our|they)\b|,\s*but\b)[^.;:]){0,60}?\b(?:train|trains|trained|training)\b/giu,
    new RegExp(String.raw`(?:AI|인공\s*지능|머신\s*러닝|기계\s*학습|딥\s*러닝|언어\s*모델|LLM|모델|알고리즘)\)?(?:\s*(?:모델|서비스|기술|시스템|알고리즘))?(?:\s*(?:개발|개선|고도화)\s*(?:및|과|와|·|,))?\s*(?:의|을|를)?\s*(?:학습|훈련)(?=${KO_TRAINING_TAIL})`, "gu"),
    // "모델 학습" is always model training, so any enumeration counts after it
    // ("AI 모델 학습 및 추천 서비스에"); "알고리즘 학습" can be coding study.
    /(?:모델|LLM)\s*의?\s*(?:학습|훈련)(?=\s*(?:및|·|,|\/|등(?:을|를|에|의|으로|\s))|(?:과|와)\s)/gu,
    // "AI 모델을 학습합니다": a model as the object of the verb ("인공지능을
    // 학습하는 강좌" and "알고리즘을 학습하는 강좌" are studying, so AI or
    // 알고리즘 alone does not count here).
    /(?:모델|LLM)\s*(?:을|를)\s*(?:학습|훈련)(?=하|합|할|한|해|했|시키|시킨|시킬|시켜|시킵)/gu
  ],
  // The training input must be the user's data or content.
  requires: [TRAINING_INPUT],
  // Korean hypotheticals ("만약 … 경우") describe a rule, not a practice, and
  // bans on users training AI with the site's content are not the site's use.
  skip: anyOf(AGGREGATE_ONLY, /^\s*(?:[①-⑳]\s*)?(?:만약|만일)|\bprohibit\w*|\bmay\s+not\b|\bmust\s+not\b|\bagree\s+not\s+to\b|행위/iu),
  // "Our staff are trained in privacy" is about people.
  accept: (sentence, match) => !HUMAN_TRAINING_BEFORE.test(sentence.slice(Math.max(0, match.index - 40), match.index))
};

const RIGHT_TO_OBJECT = /\bright\s+(?:not\s+)?to\s+(?:object|not\s+be\s+subject)\b|\bright\s+not\s+to\s+be\s+subject\b|\bobject\s+to\b|\bif\s+you\s+object\b|거부할\s*권리|거부권|이의\s*제기/iu;

const PRIVACY_RISK_RULES = [
  {
    id: "sells_data",
    severity: "high",
    patterns: SALE_PATTERNS,
    // Data passing to the buyer of the business is a business transfer, not
    // selling the user's data — judged on the sale's own clause, and only when
    // that clause names no other buyer of the data.
    accept: (sentence, match) => {
      const clause = clauseAt(sentence, negationIndex(match));
      return !(BUSINESS_TRANSFER.test(clause) && !OTHER_SALE_RECIPIENT.test(clause));
    }
  },
  {
    id: "ad_partner_sharing",
    severity: "high",
    patterns: AD_PARTNER_PATTERNS,
    requires: [PERSONAL_DATA_MENTION],
    // Ad sharing the user opted into is behavioural advertising (medium),
    // judged under behavioral_ads below.
    skip: anyOf(AGGREGATE_ONLY, CONSENT_ONLY),
    accept: outbound
  },
  {
    id: "biometric_or_keystroke",
    severity: "high",
    patterns: [
      /\b(?:faceprints?|voiceprints?|face\s+geometry|(?:face|facial)\s+(?:data|scans?|templates?|geometry|recognition\s+(?:data|templates?|information))|biometric\s+(?:data|information|identifiers?|templates?)|retinal?\s+scans?|iris\s+scans?|keystrokes|keystroke\s+(?:patterns?|dynamics|rhythms?|logging|data)|fingerprints?)\b/giu,
      /(?:생체\s*(?:인식\s*)?(?:정보|데이터|특징\s*정보)|얼굴\s*(?:인식|특징)\s*(?:정보|데이터)|안면\s*(?:인식\s*)?(?:정보|데이터)|지문\s*(?:인식\s*)?정보|홍채\s*(?:인식\s*)?정보|정맥\s*(?:인식\s*)?정보|성문\s*정보|키\s*입력\s*(?:패턴|정보|기록)|키스트로크)/gu
    ],
    accept: (sentence, match) => {
      const onDevice = ON_DEVICE_BIOMETRIC.test(sentence) || (/fingerprint/iu.test(match[0]) && FINGERPRINT_SIGN_IN.test(sentence));
      if (onDevice && !reachesCompany(sentence) && !companyHandlesBiometric(sentence, match)) return false;
      // A browser or device "fingerprint" is tracking, not biometrics.
      return !/fingerprint/iu.test(match[0]) || !deviceFingerprint(sentence, match);
    }
  },
  {
    id: "indefinite_retention",
    severity: "high",
    patterns: [
      /\b(?:retain|retains|retained|keep|keeps|kept|store|stores|stored|hold|holds|held|preserve|preserves|preserved|maintain|maintains|maintained|save|saves|saved)\b[^.;:]{0,80}?\b(?:indefinitely|permanently|forever|in\s+perpetuity)\b/giu,
      /\b(?:indefinitely|permanently)\s+(?:retain|keep|store|hold|preserve|save)\w*/giu,
      new RegExp(String.raw`(?:영구(?:히|적으로)?|무기한(?:으로)?|기한\s*(?:의\s*)?(?:제한\s*)?없이)\s*${KO_WORDS(2)}(?:보관|보존|보유|저장)`, "gu"),
      /(?:보관|보존|보유|저장|이용)\s*기간\s*(?:은|:)?\s*(?:영구|무기한)/gu
    ],
    // Keeping non-personal data or an irreversible hash, or keeping records
    // only if the user breaks the rules, is not keeping everyone's data
    // forever. "permanently delete" is the opposite.
    skip: anyOf(AGGREGATE_ONLY, IRREVERSIBLE_HASH, RULE_BREAKERS_ONLY),
    accept: (sentence, match) => !/^\s*(?:delet|remov|eras|destroy|wip|삭제|파기)/iu.test(sentence.slice(match.index + match[0].length, match.index + match[0].length + 20))
  },
  {
    id: "change_without_notice",
    severity: "high",
    patterns: [
      /\b(?:change|changes|changed|modify|modifies|modified|update|updates|updated|amend|amends|amended|revise|revises|revised|alter|alters|altered)\b/giu,
      new RegExp(String.raw`(?:변경|개정|수정)${KO_PREDICATE}`, "gu")
    ],
    requires: [WITHOUT_NOTICE, POLICY_OBJECT],
    skip: /\bminor\b|\bnon-?material\b|\bimmaterial\b|\beditorial\b|사소한|경미한|단순\s*(?:오탈자|문구)/iu,
    accept: (sentence, match) => {
      const near = nearbyText(sentence, match, 100);
      return WITHOUT_NOTICE.test(near) && POLICY_OBJECT.test(near);
    }
  },
  {
    id: "behavioral_ads",
    severity: "medium",
    variants: [
      {
        patterns: [
          /\b(?:personali[sz]ed|targeted|interest[- ]based|tailored|behaviou?ral)\s+(?:ads|advertising|advertisements|adverts)\b/giu,
          /\b(?:re-?targeting|re-?marketing)\b/giu,
          /\bads?\s+(?:that\s+are\s+)?(?:more\s+)?(?:relevant|tailored|personali[sz]ed)\s+to\s+(?:you|your\s+interests)\b/giu,
          /\bads?\s+based\s+on\s+(?:your\s+)?(?:interests?|activit(?:y|ies)|browsing|behaviou?r|history|preferences|profile)\b/giu,
          /\b(?:personali[sz]e|personali[sz]es|personali[sz]ing|tailor|tailors|tailoring|target|targets|targeting)\s+(?:the\s+|your\s+)?(?:ads|advertising|advertisements)\b/giu,
          /\b(?:more\s+)?relevant\s+(?:ads|advertising|advertisements)\b/giu,
          /(?:개인\s*)?맞춤(?:형)?\s*광고|(?:관심\s*(?:사\s*)?|행동\s*|행태\s*)기반\s*광고|타(?:겟|깃)(?:팅)?\s*광고|리타(?:겟|깃)팅/gu,
          new RegExp(String.raw`행태\s*정보(?:를|을)?\s*${KO_WORDS(2)}(?:수집|이용|활용|제공|처리)${KO_PREDICATE}`, "gu")
        ],
        // "opt out of targeted advertising" alone, or a right to object in the
        // same clause ("맞춤형 광고를 위한 성향 분석에 대해 거부할 권리"), describes a
        // control, not a practice.
        accept: (sentence, match) => !OPT_OUT_BEFORE.test(sentence.slice(Math.max(0, match.index - 60), match.index)) &&
          !RIGHT_TO_OBJECT.test(matchClause(sentence, match))
      },
      {
        // Profiling: the company ("we") or its ad partners building interest or
        // advertising profiles of the user. Not "create a profile" (an account).
        patterns: [
          /\b(?:interest|behaviou?ral|advertising|ad|audience)[- ]profil(?:es?|ing)\b/giu,
          /\b(?:we|our\s+(?:[\w-]+\s+)?partners|advertisers|advertising\s+partners|third[- ]party\s+advertisers)\b(?:\s+[\w'’-]{1,30}){0,6}?\s+(?:build|builds|building|create|creates|creating|develop|develops|developing|compile|compiles|compiling)\b[^.;:,]{0,30}?\bprofiles?\s+(?:of|about|on|based\s+on)\s+(?:you|your|users?|our\s+users)\b[^.;:]{0,60}?\b(?:advertis\w*|ads|marketing|targeting)\b/giu,
          /\bwe\b(?:\s+[\w'’-]{1,30}){0,3}?\s+(?:use|uses|process|processes|carry\s+out|conduct|perform|engage\s+in)\s+(?:[\w'’-]+\s+){0,4}?profiling\b[^.;:]{0,60}?\b(?:advertis\w*|ads|marketing|targeting)\b/giu,
          /(?:프로파일링|성향\s*(?:을|를)?\s*분석)[^.]{0,40}?광고|광고[^.]{0,40}?(?:프로파일링|성향\s*(?:을|를)?\s*분석)/gu
        ],
        // A statement of the user's right to object is not a practice; an
        // opt-out offered next to profiling still leaves it medium (design §3).
        // Judged in the clause of the match: "You have the right to object to
        // profiling, and we build advertising profiles about you" states both.
        accept: (sentence, match) => !RIGHT_TO_OBJECT.test(matchClause(sentence, match))
      },
      {
        // Sharing with advertisers that the user consented to.
        patterns: AD_PARTNER_PATTERNS,
        requires: [PERSONAL_DATA_MENTION, CONSENT_ONLY],
        skip: AGGREGATE_ONLY,
        accept: outbound
      }
    ]
  },
  {
    id: "affiliate_marketing_sharing",
    severity: "medium",
    patterns: [
      new RegExp(String.raw`\b(?:share|shares|shared|sharing|disclose|discloses|disclosed|provide|provides|provided|transfer|transfers|transferred)\b[^.;:]{0,100}?${NOT_FROM}\b(?:affiliates|partners|business\s+partners|third\s+parties|group\s+companies|companies\s+in\s+our\s+(?:group|family))\b[^.;:]{0,80}?\b(?:marketing|promotional|promotions?|advertising)\b`, "giu"),
      new RegExp(String.raw`(?:제휴사|협력사|제휴\s*업체|파트너사|계열사|그룹사|제\s*3\s*자|제삼자)(?:에게|에|와|과|의)?[^.]{0,40}?(?:마케팅|홍보|판촉|광고성\s*정보)[^.]{0,40}?(?:제공|공유)${KO_PREDICATE}`, "gu"),
      new RegExp(String.raw`(?:마케팅|홍보|판촉)[^.]{0,30}?(?:제휴사|협력사|제휴\s*업체|파트너사|계열사|그룹사|제\s*3\s*자|제삼자)(?:에게|에)\s*${KO_WORDS(2)}(?:제공|공유)${KO_PREDICATE}`, "gu")
    ],
    skip: anyOf(CONSENT_ONLY, LAW_ONLY, AGGREGATE_ONLY),
    accept: outbound
  },
  {
    id: "retention_vague",
    severity: "medium",
    patterns: [
      /\bas\s+long\s+as\s+(?:is\s+|it\s+is\s+|we\s+(?:deem|consider)\s+|reasonably\s+)?(?:necessary|needed|required|appropriate)\b/giu,
      /필요한\s*(?:최소한의\s*)?(?:기간|동안)|상당한\s*기간/gu
    ],
    requires: [RETENTION_CONTEXT],
    // Only when no sentence about retention anywhere names a concrete period.
    documentGuard: (bodySentences) => !bodySentences.some((sentence) => RETENTION_CONTEXT.test(sentence) && hasConcreteRetentionPeriod(sentence))
  },
  { id: "ai_training", severity: "medium", ...AI_TRAINING_MATCHER },
  {
    id: "sensitive_health_location",
    severity: "medium",
    patterns: [
      /\b(?:precise|exact|GPS|real[- ]time)\s+(?:geo-?)?location\b|\bGPS\b|\b(?:health|medical)\s+(?:data|information|conditions?|records?|history)\b/giu,
      /(?:정밀|정확한|실시간|GPS)\s*위치|건강\s*(?:정보|상태|데이터)|의료\s*정보|병력|진료\s*(?:정보|기록)/gu
    ],
    requires: [/\badvertis\w*|\bads?\b|\bmarketing\b|광고|마케팅/iu],
    // Non-essential use: the sentence ties it to ads or marketing in a clause
    // that is not negated ("… and do not use it for ads" does not count).
    accept: (sentence) => Array.from(sentence.matchAll(AD_PURPOSE)).slice(0, MAX_RULE_MATCHES_PER_PATTERN)
      .some((purpose) => !isNegatedMatch(sentence, purpose.index))
  }
];

const PRIVACY_OFFICER = /개인\s*정보\s*보호\s*(?:책임자|담당)|privacy\s+(?:officer|team|office)|data\s+protection\s+officer|\bDPO\b|개인\s*정보\s*(?:관련\s*)?(?:문의|고충)/iu;
const CONTACT_DETAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}|\b\d{2,4}[-.)\s]\d{3,4}[-.\s]\d{4}\b|\b1\d{3}-\d{4}\b/u;
const KO_RIGHTS = [/열람/u, /정정/u, /삭제/u, /처리\s*정지/u, /철회/u, /탈퇴/u];
const EN_RIGHTS = [/\baccess\b/iu, /\b(?:correct\w*|rectif\w*)\b/iu, /\b(?:delet\w*|eras\w*)\b/iu, /\bwithdraw\w*/iu, /\bportab\w*/iu];

// A "Do Not Sell My Personal Information" link or a right to tell a company
// "not to sell" is an opt-out, not a promise.
const OPT_OUT_OF_SALE = /\bdo\s+not\s+sell\s+(?:or\s+share\s+)?my\b|\bnot\s+to\s+["“]?(?:sell|share)\b/iu;

// Ruling R35: a no-sale or no-provision statement is not credited in a policy
// that also says it sells data or shares it with advertisers; the two would
// contradict each other for the user.
const OUTBOUND_HIGH_RISKS = ["sells_data", "ad_partner_sharing"];
const PRIVACY_POSITIVE_RULES = [
  {
    id: "no_sale",
    suppressedBy: OUTBOUND_HIGH_RISKS,
    test: ({ body }) => Boolean(findRuleMatch({ patterns: SALE_PATTERNS, skip: OPT_OUT_OF_SALE, accept: outbound }, body, true))
  },
  {
    id: "no_third_party_provision",
    suppressedBy: OUTBOUND_HIGH_RISKS,
    test: ({ body }) => Boolean(findRuleMatch({ patterns: THIRD_PARTY_PROVISION_PATTERNS, accept: outbound }, body, true))
  },
  {
    id: "concrete_retention",
    test: ({ sentences }) => sentences.some((sentence) => RETENTION_CONTEXT.test(sentence) && hasConcreteRetentionPeriod(sentence))
  },
  {
    id: "rights_explained",
    test: ({ sentences }) => sentences.some((sentence) =>
      KO_RIGHTS.filter((pattern) => pattern.test(sentence)).length >= 2 ||
      /\bright\s+to\s+(?:access|know|correct|rectif\w*|delete|deletion|erasure|erase|withdraw|object|data\s+portability)\b/iu.test(sentence) ||
      (EN_RIGHTS.filter((pattern) => pattern.test(sentence)).length >= 2 && /\b(?:data|information|account)\b/iu.test(sentence))
    )
  },
  { id: "privacy_contact", test: ({ text }) => PRIVACY_OFFICER.test(text) && CONTACT_DETAIL.test(text) }
];

// Terms-of-service rules (design §4). Same engine as the privacy rules; every
// exception reads the clause that holds the match (clauseAt), not the whole
// sentence, unless noted.
const TERMS_OBJECT = /\b(?:terms|agreement|conditions|eula)\b|약관|이용\s*조건/iu;
const CHANGE_WORD = /\b(?:chang|modif|amend|revis|updat|alter)\w*|변경|개정|수정/iu;
const NOTICE_WORD = /\bnotif\w*|\bnotices?\b|\binform\w*|\bpost(?:s|ed|ing)?\b|\be-?mail\b|\bannounc\w*|\btake\s+effect\b|\beffective\b|공지|고지|통지|통보|알리|알려|안내|게시|효력|시행|적용/iu;
const TERMS_WITHOUT_NOTICE = new RegExp(`${WITHOUT_NOTICE.source}|알리지\\s*(?:않고|아니하고)`, "iu");
const MINOR_CHANGE = /\bminor\b|\bnon-?material\b|\bimmaterial\b|\beditorial\b|\btypo|사소한|경미한|단순\s*(?:오탈자|문구)/iu;
// Unilateral timing for a terms change: at any time, whenever the company
// wants, at its sole discretion, 언제든지, 임의로.
const UNILATERAL_TIMING = /\bat\s+any\s+time\b|\bwhenever\s+(?:we|it|the\s+company)\s+(?:wants?|wish(?:es)?|chooses?|likes?|sees?\s+fit|deems?)\b|\b(?:in|at)\s+(?:our|its|the\s+company['’]s)\s+(?:sole\s+|absolute\s+|own\s+)?discretion\b|언제든(?:지)?|임의로/iu;
const EN_DAY_COUNT_LONG = String.raw`(?:[7-9]|[1-9]\d{1,2}|seven|ten|fourteen|fifteen|twenty|thirty|forty[- ]five|sixty|ninety)(?:\s*\(\d+\))?`;
const EN_DAY_COUNT_SHORT = String.raw`(?:[1-6]|one|two|three|four|five|six)(?:\s*\(\d\))?`;
const enNoticePeriod = (count) => String.raw`\b${count}\s+(?:calendar\s+|business\s+|working\s+)?days?['’]?\s+(?:(?:advance|prior|written)\s+)*notice\b|\b${count}\s+(?:calendar\s+|business\s+|working\s+)?days?\s+(?:before|prior\s+to|in\s+advance|ahead|after\s+(?:(?:(?:they|it|the\s+\w+)\s+(?:are|is|have\s+been|has\s+been)\s+)?(?:posted|published|announced|sent|e-?mailed|notified)|(?:being\s+)?(?:posting|publication|notification)))\b`;
// Weeks and months are always at least seven days ("two weeks' notice", "one
// month's notice", "notify you a week before", "a month before the changes
// take effect"); a bare "two weeks before" may be about something else
// ("orders placed two weeks before").
const EN_WEEKS_OR_MONTHS = String.raw`\b(?:notify|tell|inform|e-?mail|alert)\s+you\s+(?:at\s+least\s+)?(?:a|one|two|three|four|five|six|[1-9]\d?)\s+(?:weeks?|months?)\s+(?:before|in\s+advance|ahead)\b|\b(?:a|one|two|three|four|five|six|[1-9]\d?)\s+(?:weeks?|months?)(?:['’]s?)?\s+(?:(?:(?:advance|prior|written)\s+){0,3}notice\b|in\s+advance|ahead|(?:before|prior\s+to)\s+(?:(?:the|any|such|these|those)\s+)?(?:changes?|updates?|amendments?|revisions?|modifications?|new\s+terms|it|they)\s+(?:take|takes|become|becomes|go|goes|come|comes|apply|applies|are|is|will)\b|after\s+(?:(?:(?:they|it|the\s+\w+)\s+(?:are|is|have\s+been|has\s+been)\s+)?(?:posted|published|announced|sent|e-?mailed|notified)|(?:being\s+)?(?:posting|publication|notification))\b)`;
const koNoticePeriod = (count) => String.raw`(?<!\d)${count}\s*일\s*(?:이\s*)?전|(?<!\d)${count}\s*일\s*이상(?:의)?\s*(?:사전\s*)?(?:유예\s*)?(?:기간|예고)|(?<!\d)${count}\s*일\s*(?:이\s*)?(?:후|경과(?:한|된)?\s*(?:날|후|때))(?:부터|에)?\s*(?:효력|적용|시행)`;
// A notice period of at least seven days (design: 7–30 day advance notice).
const ADVANCE_PERIOD = new RegExp(`${enNoticePeriod(EN_DAY_COUNT_LONG)}|${EN_WEEKS_OR_MONTHS}|${koNoticePeriod(String.raw`(?:[7-9]|[1-9]\d{1,2})`)}`, "iu");
const SHORT_PERIOD = new RegExp(`${enNoticePeriod(EN_DAY_COUNT_SHORT)}|\\b(?:24|48|72)\\s+hours?['’]?\\s+(?:(?:advance|prior|written)\\s+)*notice\\b|${koNoticePeriod("[1-6]")}`, "giu");
const IMMEDIATE_EFFECT = /\b(?:take|takes|taking)\s+effect\s+(?:immediately|upon\s+posting|when\s+(?:they\s+are\s+|it\s+is\s+)?posted)\b|\b(?:effective|binding|apply|applies|become\s+effective|becomes\s+effective)\s+(?:immediately|upon\s+posting|as\s+soon\s+as\s+(?:they\s+are\s+|it\s+is\s+)?posted)\b|(?:공지|게시|고지|통지)(?:와|함과|하는\s*즉시|한\s*즉시)\s*(?:동시에\s*)?(?:바로\s*)?(?:효력|적용|시행)|(?:공지|게시|고지|통지)(?:한|된)\s*(?:날|때|시점)\s*(?:로)?부터\s*(?:바로\s*|즉시\s*)?(?:효력(?:이|을)?\s*(?:발생|생)|적용|시행)(?:합|됩|하며|한다|된다|되며)|즉시\s*(?:효력|적용|시행)/giu;

// The user's own notice to the company ("you must give us one month's
// notice if you want to cancel") is not the company's advance notice.
const USER_GIVES_NOTICE = /\byou\s+(?:must|shall|will|should|need\s+to|have\s+to|agree\s+to)\s+(?:give|provide|send)\s+(?:us\s+)?(?:with\s+)?[^.;]{0,40}?notice\b|\byou\s+(?:must|shall|should|need\s+to|have\s+to)\s+notify\s+us\b[^.;]{0,60}/giu;
const companyNoticeText = (sentence) => sentence.replace(USER_GIVES_NOTICE, " ");

// A change sentence that announces a notice period of at least seven days.
function givesAdvanceNotice(sentence) {
  const text = companyNoticeText(sentence);
  return CHANGE_WORD.test(text) && NOTICE_WORD.test(text) && ADVANCE_PERIOD.test(text);
}

const EN_CHANGE_VERB = String.raw`(?:change|changes|changed|modify|modifies|modified|amend|amends|amended|revise|revises|revised|update|updates|updated|alter|alters|altered|replace|replaces|replaced)`;
// The terms themselves are what changes: "modify this Agreement", "change, add
// or remove portions of these Terms", "these Terms may be updated", "약관을 개정할".
// "the terms of any promotion / of this offer" are another document's terms;
// "the terms of use / of the Service / of this agreement" are these.
const NOT_OTHER_TERMS = String.raw`(?!\s+(?:of|for)\s+(?:(?:any|a|an|each|every|that|such|the|this|those|these|our|specific|particular|individual|certain)\s+)?(?:promotions?|offers?|contests?|giveaways?|sweepstakes|coupons?|discounts?|campaigns?|events?|deals?|rewards?|loyalty)\b)`;
const TERMS_CHANGE_PATTERNS = [
  new RegExp(String.raw`\b${EN_CHANGE_VERB}\b(?:[\s,]+[\w'’-]+){0,6}?[\s,]+(?:these|this|the|our|such)\s+(?:terms|agreement|conditions|eula)\b${NOT_OTHER_TERMS}`, "giu"),
  new RegExp(String.raw`\b(?:terms|agreement|conditions)\b${NOT_OTHER_TERMS}(?:\s+[\w'’(),-]+){0,6}?\s+(?:may|can|will|shall|might|could|are|is)\s+(?:be\s+)?(?:\w+ly\s+)?(?:changed|modified|amended|revised|updated|altered|replaced)\b`, "giu"),
  new RegExp(String.raw`(?:약관|이용\s*조건)(?:을|를|의|은|는|이)?\s*${KO_WORDS(4)}(?:변경|개정|수정)${KO_PREDICATE}`, "gu")
];
// "변경된 약관은 …", "Changes to these Terms …", "Any updated Terms …".
const TERMS_CHANGE_NOUNS = /\b(?:changes|modifications|amendments|revisions|updates)\s+(?:to|of)\s+(?:these|this|the|our)\s+(?:terms|agreement|conditions)\b|\b(?:updated|revised|amended|modified|changed|new)\s+(?:terms|agreement)\b|(?:변경|개정|수정)(?:된|되는)?\s*(?:이용\s*)?약관|약관\s*(?:의\s*)?(?:변경|개정)/iu;
const KO_WITHOUT_NOTICE_CHANGE = new RegExp(String.raw`(?:(?:사전\s*)?(?:공지|고지|통지|통보|안내|예고)\s*(?:없이|하지\s*(?:않고|아니하고))|알리지\s*(?:않고|아니하고))\s*${KO_WORDS(4)}(?:변경|개정|수정)${KO_PREDICATE}`, "gu");

// The clause that holds the match's predicate (see negationIndex).
function matchClause(sentence, match) {
  return clauseAt(sentence, negationIndex(match));
}

// Arbitration (rulings R3, R11): mandatory arbitration together with a class
// waiver is high, also when the user may opt out within a window — the advice
// then explains the window. Arbitration alone is no risk. The two may sit in
// different sentences of the document. Arbitration the user merely may choose
// ("you may choose to …", "if both parties agree") is not mandatory.
// One bounded run of adjectives before "arbitration" ("binding, individual",
// "final and binding", "binding and final"). Ruling R17: a single run with no
// second repetition after it, so untrusted text cannot cause polynomial
// backtracking; whether the run says binding/mandatory is checked in code.
const ARBITRATION_ADJECTIVE = String.raw`(?:final|binding|individual|confidential|mandatory|compulsory)`;
const ARBITRATION_ADJECTIVES = String.raw`(?:${ARBITRATION_ADJECTIVE}(?:\s*,\s*|\s+and\s+|\s+)){0,6}`;
const MANDATORY_ADJECTIVE_RUN = new RegExp(String.raw`\b(?:${ARBITRATION_ADJECTIVE}(?:\s*,\s*|\s+and\s+|\s+)){1,6}arbitration\b`, "giu");
// The choice must be the user's or both sides' ("You may choose binding
// arbitration or court", "Either party may elect …"); "a location the company
// may choose" or "We may elect to resolve any dispute by binding arbitration"
// leaves arbitration mandatory for the user.
const OPTIONAL_ARBITRATION = /\b(?:you|either\s+(?:party|of\s+us)|each\s+party|both\s+(?:parties|of\s+us)|the\s+parties|you\s+and\s+(?:we|us|the\s+company)|we\s+and\s+you)\s+(?:may|can)\s+(?:choose|elect|opt|decide)\b|\bif\s+(?:you|both\s+(?:of\s+us|parties)|the\s+parties)\s+(?:choose|elect|agree|consent)\b|\b(?:optional|voluntary)\s+(?:\w+\s+)?arbitration\b|\barbitration\b[^.;]{0,40}?\b(?:is|are|shall\s+be|will\s+be|remains?)\s+(?:entirely\s+|completely\s+)?(?:optional|voluntary)\b|\bvoluntarily\b|할\s*수\s*있/iu;
// A small-claims or other carve-out ("…, except that either party may choose
// to bring a claim in small claims court") offers its own option, not one
// about the arbitration.
const ARBITRATION_CARVE_OUT = /\b(?:except|excluding|other\s+than|apart\s+from)\b[^.;]*/iu;
const NOTHING_IN_TERMS = /^\s*nothing\s+in\b/iu;
const notNothingClause = (sentence, match) => !NOTHING_IN_TERMS.test(clauseAt(sentence, match.index));
// Judged on the clause of the match: "If both parties agree, a dispute may be
// submitted to binding arbitration", "…중재로 해결할 수 있습니다".
// The clause splitter ends a clause before "… and we may choose …", so the
// few words before the clause come along ("You and we may choose …").
function notOptionalArbitration(sentence, match) {
  if (!notNothingClause(sentence, match)) return false;
  const clause = matchClause(sentence, match);
  const start = Math.max(0, sentence.lastIndexOf(clause, negationIndex(match)));
  const text = `${sentence.slice(Math.max(0, start - 12), start)}${clause}`.replace(ARBITRATION_CARVE_OUT, " ");
  return !OPTIONAL_ARBITRATION.test(text);
}
const MANDATORY_ARBITRATION = {
  variants: [
    {
      // "binding arbitration", "binding, individual arbitration", "final and
      // binding arbitration", "binding and final arbitration" — the run must
      // say binding, mandatory or compulsory ("individual arbitration" alone
      // is the class waiver's business).
      patterns: [MANDATORY_ADJECTIVE_RUN],
      accept: (sentence, match) => /\b(?:binding|mandatory|compulsory)\b/iu.test(match[0]) && notOptionalArbitration(sentence, match)
    },
    {
      patterns: [
        new RegExp(String.raw`\b(?:resolved|settled|decided|determined|heard)\s+(?:exclusively\s+|solely\s+|only\s+)?(?:by|through|in|via)\s+${ARBITRATION_ADJECTIVES}arbitration\b`, "giu"),
        /\b(?:must|shall|will)\s+be\s+arbitrated\b|\bagree(?:s|d)?\s+to\s+arbitrate\b/giu,
        /\brequires?\s+(?:the\s+use\s+of\s+)?arbitration\b/giu,
        // "submit claims you have against us to binding and final arbitration".
        new RegExp(String.raw`\bsubmit\w*\b[^.;]{0,60}?\bto\s+${ARBITRATION_ADJECTIVES}arbitration\b`, "giu"),
        /(?:구속력\s*(?:있는|이\s*있는)\s*)?중재(?:에\s*의하여|에\s*의해|로|를\s*통(?:해|하여))\s*(?:만\s*)?(?:최종\s*(?:적으로\s*)?)?(?:해결|처리|종결)/gu
      ],
      accept: notOptionalArbitration
    }
  ]
};
const CLASS_WAIVER = {
  variants: [
    {
      patterns: [
        /\bwaiv(?:e|es|ed|ing|er)\b[^.;]{0,80}?\bclass\b/giu,
        /\bclass[- ](?:action|arbitration)s?\b[^.;]{0,40}?\bwaive/giu,
        /\bgiv(?:e|ing)\s+up\b[^.;]{0,60}?\bclass\b/giu,
        /\b(?:on\s+an|in\s+(?:an?|your|their|its))\s+individual\s+(?:basis|capacity)\b/giu,
        /\bindividual\s+(?:\(not\s+class\)\s+)?arbitration\b/giu,
        /\b(?:rather\s+than|instead\s+of)\b[^.;]{0,60}?\bclass\s+(?:actions?|arbitrations?|proceedings?)\b/giu,
        /(?:집단|단체|공동)\s*소송[^.]{0,30}?포기/gu
      ],
      // A bare "Class Action Waiver" heading line is not the waiver itself.
      accept: (sentence, match) => notNothingClause(sentence, match) && sentence.split(/\s+/u).length > 6
    },
    {
      // Worded negatively by nature: "not in a class", "may not bring … class".
      patterns: [
        /\bnot\s+(?:as\s+(?:a\s+)?(?:plaintiff|class\s+member)[^.;]{0,40}?\s+)?in\s+(?:a|any)\s+(?:purported\s+)?class\b/giu,
        /\b(?:may|can|shall|will)\s+not\s+(?:bring|participate|proceed|join|be\s+(?:a\s+)?(?:party|member))\b[^.;]{0,80}?\bclass\b/giu,
        /\bneither\s+(?:party|you\s+nor\s+we|you\s+nor\s+the\s+company)\s+(?:may|shall|will)\b[^.;]{0,80}?\bclass\b/giu,
        /\bno\s+class\s+(?:actions?|arbitrations?|proceedings?)\b/giu,
        /\bclass\s+(?:actions?|arbitrations?|proceedings?|claims?)\b[^.;]{0,40}?\b(?:are|is|will\s+be|shall\s+be)\s+not\s+(?:permitted|allowed|available)\b/giu,
        /(?:집단|단체|공동)\s*소송[^.]{0,20}?(?:제기하지|참여하지|제기할\s*수\s*없|참여할\s*수\s*없)/gu
      ],
      ignoreNegation: true,
      accept: notNothingClause
    }
  ]
};
// An opt-out window for the arbitration agreement itself (not for a later
// change to it) only changes the advice (ruling R11). The user is the one who
// opts out ("You may opt out …", "Unless you opt out …", "이용자는 … 거부할
// 수"), not the company opting a case out; the sentence, or one of the two
// before it, is about arbitration; a period in days is in the sentence or the
// next one.
const ARBITRATION_TOPIC = /\barbitrat\w*|\bclass[- ](?:action|arbitration)|중재|집단\s*소송/iu;
const USER_OPTS_OUT = /\byou\b[^.;]{0,60}?\bopt(?:\s|-)?out\b|(?:이용자|회원|귀하)(?:은|는|가|이)?[^.]{0,60}?거부/iu;
const OPT_OUT_WINDOW = /\b(?:within|no\s+later\s+than)\s+(?:\w+\s+)?(?:\(\d+\)\s+)?(?:calendar\s+)?days\b|\d+\s*일\s*(?:이내|안에|내)/iu;
// Opt-outs of a later change, or inside a mass-arbitration or mediation stage,
// are not a window for the user's own agreement.
const NOT_OWN_AGREEMENT = /\bmass\b|\bbatch|\bmediation\b|\bbellwether\b/iu;
const ownAgreementContext = (sentence) => !CHANGE_WORD.test(sentence) && !NOT_OWN_AGREEMENT.test(sentence);
function hasArbitrationOptOutWindow(sentences) {
  return sentences.some((sentence, index) => {
    if (!USER_OPTS_OUT.test(sentence) || !ownAgreementContext(sentence)) return false;
    if (!sentences.slice(Math.max(0, index - 2), index + 1).some((nearby) => ARBITRATION_TOPIC.test(nearby))) return false;
    const next = sentences[index + 1] || "";
    return OPT_OUT_WINDOW.test(sentence) || (OPT_OUT_WINDOW.test(next) && ownAgreementContext(next));
  });
}

// Venue: the company's own seat as the court, unless the clause also offers
// the consumer's court or only covers foreign residents or business users.
const CONSUMER_COURT_ALTERNATIVE = /(?:이용자|회원|고객|소비자)(?:의)?\s*(?:주소|거소)|\byour\s+(?:usual\s+|habitual\s+)?(?:place\s+of\s+)?(?:residence|domicile)\b|\bwhere\s+you\s+(?:normally\s+|usually\s+)?(?:live|reside)\b/iu;
// A fallback court for when no court or address can be found ("관할법원이 없는
// 경우", "주소가 분명하지 아니한 경우") is not the venue itself.
const VENUE_LIMITED_SCOPE = /외국|해외|국외|분명하지|(?:관할\s*법원|주소|거소)[^.]{0,20}?(?:없는|없을|불분명한)\s*(?:경우|때)|\bbusiness\s+(?:users?|customers?)\b|\bnon-?consumers?\b|\bif\s+you\s+are\s+(?:a\s+)?business\b|\boutside\s+(?:of\s+)?(?:the\s+)?(?:EU|European|United|Korea)/iu;
const NON_EXCLUSIVE_VENUE = /\bnon-?exclusive\b|비\s*전속/iu;
const companySeatVenue = (exclusive) => (sentence, match) => {
  const clause = clauseAt(sentence, negationIndex(match));
  return exclusive.test(clause) && !NON_EXCLUSIVE_VENUE.test(clause) && !CONSUMER_COURT_ALTERNATIVE.test(clause) && !VENUE_LIMITED_SCOPE.test(clause);
};
const COMPANY_SEAT = String.raw`(?:registered\s+office|principal\s+place\s+of\s+business|headquarters|head\s+office|seat|principal\s+office)`;

// Termination at will (company, any time / any reason / sole discretion) with
// forfeiture of paid content, balance or credit, in the same sentence or in
// the next sentence when that one talks about the termination.
const AT_WILL = /\bat\s+any\s+time\b|\bfor\s+any\s+(?:or\s+no\s+)?reason\b|\bfor\s+no\s+reason\b|\bwith(?:out|\s+or\s+without)\s+(?:cause|reason)\b|\b(?:in|at)\s+(?:our|its|the\s+company['’]s)\s+(?:sole|absolute|own)\s+discretion\b|언제든(?:지)?|임의로|(?:특별한\s*|아무런\s*)?(?:사유|이유)\s*(?:없이|를\s*불문)/iu;
const STRONG_AT_WILL = /\bfor\s+any\s+(?:or\s+no\s+)?reason\b|\bfor\s+no\s+reason\b|\bwith(?:out|\s+or\s+without)\s+(?:cause|reason)\b|\bincluding\s+(?:but\s+not\s+limited\s+to\s+)?(?:if|when|where|for)\b|임의로|(?:사유|이유)\s*(?:없이|를\s*불문)/iu;
// "…if you violate", "if we believe you have breached", "users who have been
// found…", "위반한 경우": termination for cause.
const FOR_CAUSE = /\bif\s+(?:(?:we|the\s+company)\s+(?:reasonably\s+)?(?:believe|suspect|determine|find|conclude)s?\s+(?:that\s+)?)?(?:you|your\s+account)\b|\bwho\s+(?:have|has|are|were)\b|(?:위반|부정\s*이용|도용)[^.]{0,20}(?:경우|시)/iu;
const USER_ACTS = /\byou\s+(?:may|can|are\s+able\s+to|have\s+the\s+right\s+to)\b[^.;]{0,40}$|(?:회원|이용자)(?:은|는|이|가)\s*(?:[^\s.]{1,20}\s+){0,3}$/iu;
// Forfeiture, judged per match. Affirmative forms (forfeit, lose unused
// credits, non-refundable, 소멸, 몰수) count unless the forfeiture predicate
// itself is negated ("you will not forfeit …", "will not be forfeited",
// "소멸되지 않고 환불됩니다"). A negated modifier does not count: "credits you
// have not used will be forfeited", "사용하지 않은 포인트는 소멸됩니다". Forms
// that are negative by nature ("no refunds", "will not refund", "환불하지
// 않습니다") count as they stand.
const FORFEIT_AFFIRMATIVE = /\bforfeit\w*|\b(?:lose|lost|loses)\s+(?:access\s+to\s+)?(?:any\s+|all\s+|your\s+)?(?:unused|remaining|purchased|paid|prepaid|outstanding|accrued|virtual)\b|\bnon-?refundable\b|(?:잔액|포인트|적립금|캐시|충전금|이용권|사이버\s*머니|게임\s*머니|유료\s*(?:콘텐츠|서비스|아이템)|구매(?:한)?\s*(?:콘텐츠|아이템|상품))[^.]{0,40}?(?:소멸|몰수)/giu;
const FORFEIT_NEGATIVE = /\bno\s+refunds?\b|\bnot\s+(?:be\s+)?(?:entitled\s+to|eligible\s+for|receive|get)\s+(?:a\s+|any\s+)?refunds?\b|\bwithout\s+(?:a\s+|any\s+)?refunds?\b|\b(?:will|do|does|shall)\s+not\s+(?:refund|issue\s+(?:a\s+|any\s+)?refunds?|provide\s+(?:a\s+|any\s+)?refunds?)\b|(?:잔액|포인트|적립금|캐시|충전금|이용권|사이버\s*머니|게임\s*머니|유료\s*(?:콘텐츠|서비스|아이템)|구매(?:한)?\s*(?:콘텐츠|아이템|상품))[^.]{0,40}?(?:환불(?:하지|되지|받을\s*수\s*없|이\s*불가|\s*불가)|반환(?:하지|되지))/iu;
// "will not be forfeited", "cannot be forfeited", "are not subject to
// forfeiture", "will not expire or be forfeited", "소멸되지는 않습니다".
const EN_PREDICATE_NEGATED = /(?:\b(?:not|never|cannot)|n['’]t|\bno\s+longer)\s+(?:\w{1,20}\s+or\s+)?(?:(?:be|been|being|have|has)\s+){0,3}(?:subject\s+to\s+)?$/iu;
const KO_PREDICATE_NEGATED = /^\s*(?:되|돼|하|시키)?\s*지(?:는|도)?\s*(?:않|아니|못)/u;
function forfeiturePredicateNegated(sentence, match) {
  if (/[가-힣]/u.test(match[0])) {
    // Korean puts the negation right after the predicate the match ends on.
    const end = match.index + match[0].length;
    return KO_PREDICATE_NEGATED.test(sentence.slice(end, end + 12));
  }
  return EN_PREDICATE_NEGATED.test(sentence.slice(Math.max(0, match.index - 30), match.index));
}
function forfeits(sentence) {
  return FORFEIT_NEGATIVE.test(sentence) ||
    Array.from(sentence.matchAll(FORFEIT_AFFIRMATIVE)).slice(0, MAX_RULE_MATCHES_PER_PATTERN)
      .some((match) => !forfeiturePredicateNegated(sentence, match));
}
const PAID_VALUE = /\b(?:already\s+paid|prepaid|paid\s+(?:fees|amounts?|content|subscriptions?)|fees|unused|remaining|balances?|credits?|virtual\s+(?:currenc(?:y|ies)|items?|goods|coins?)|in-?game\s+(?:currenc(?:y|ies)|items?))\b|잔액|충전금|포인트|캐시|이용권|유료|사이버\s*머니|게임\s*머니/iu;
// Forfeiture in the termination sentence, or in the next sentence when that
// one is about the termination or about paid value. Memoised for the
// sentence pair: the rule asks once per termination match in the sentence.
let lastForfeiture = { sentence: null, next: null, value: false };
function forfeitureFollows(sentence, next) {
  if (lastForfeiture.sentence === sentence && lastForfeiture.next === next) return lastForfeiture.value;
  const value = forfeits(sentence) || ((ABOUT_TERMINATION.test(next) || PAID_VALUE.test(next)) && forfeits(next));
  lastForfeiture = { sentence, next, value };
  return value;
}
const ABOUT_TERMINATION = /\b(?:upon|on|after|following|in\s+the\s+event\s+of)\s+(?:such\s+|any\s+)?(?:termination|suspension|closure|cancell?ation)\b|\bif\s+(?:we|the\s+company)\s+(?:terminate|suspend|close|cancel)|\bwhen\s+(?:your\s+)?account\s+is\s+(?:terminated|closed|suspended)|(?:해지|정지|종료|삭제)\s*(?:시|되는\s*경우|된\s*경우|하는\s*경우)|이\s*경우/iu;

// Liability: a total exclusion beyond force majeure or user fault — any
// damages "whatsoever" / "of any kind", or arising from the user's use of (or
// access to) the service as a whole, not from one narrow cause such as "the
// unauthorized use of your account"; any direct damages with no liability cap
// anywhere; 어떠한·일체의 책임 for using the service.
const BROAD_SCOPE_AFTER = /^\s*(?:(?:or|and)\s+\w+\s+)?(?:of\s+any\s+(?:kind|nature)|whatsoever|howsoever)|^[^.;]{0,100}?\b(?:arising|resulting|caused|related|relating|in\s+connection|that\s+may\s+arise|incurred)\b[^.;]{0,30}?\b(?:your|the|any)\s+(?:use\s+(?:of|or\s+inability\s+to\s+use)|access\s+to|inability\s+to\s+use|reliance\s+on)\s+(?:(?:the|our|this|any)\s+)?(?:(?:of\s+)?(?:the|our)\s+)?(?:[\w-]+\s+)?(?:services?|site|website|platform|apps?|applications?|materials|content|software)\b/iu;
// Narrowed to one cause: harm from third parties or other users (dealings,
// disputes, content, claims, their use of the account) or from events beyond
// the company's control. Third parties named as the addressee ("liable to
// you or any third party", "to you, other users or third parties") are who is
// owed, not the cause, so that phrase is removed before the test.
const LIABILITY_SCOPED = /\bthird[- ]part(?:y|ies)\b|\bother\s+(?:users?|members?|customers?|buyers?|sellers?)\b|\banother\s+(?:user|member)\b|\badvertisers?\b|\bsellers?\b|\bmerchants?\b|\b(?:events?|circumstances?|causes?)\s+(?:beyond|outside)\b|\bforce\s+majeure\b/iu;
const LIABILITY_ADDRESSEE = /\bto\s+you\b(?:(?:\s*,\s*|\s+)(?:(?:or|and)\s+)?(?:to\s+)?(?:(?:any|all)\s+)?(?:other\s+)?(?:third[- ]part(?:y|ies)|users?|members?|persons?|part(?:y|ies))\b){0,4}/giu;
// The cause is what follows the liability word; a third party in the subject
// ("Neither we nor any third-party provider will be liable …", "We and our
// third-party licensors are not liable …") is one more party excluding its
// liability, and "caused by us or by third parties" still covers the company.
// Only a subject without the company ("Third-party providers are not liable
// …") is someone else's exclusion.
const OUR_OWN_CAUSE = /\b(?:by|from)\s+us\b|\bour\s+own\b/iu;
const INCLUDED_CAUSES = /\b(?:including|includes|such\s+as)\b[^.;]*/giu;
const COMPANY_PARTY = /\b(?:we|us|its)\b|\bthe\s+company\b/iu;
function narrowedLiability(sentence, match) {
  const end = match.index + match[0].length;
  const clause = clauseAt(sentence, end - 1);
  const clauseStart = Math.max(0, sentence.lastIndexOf(clause, end - 1));
  const word = /\b(?:liable|responsible|liability)\b/iu.exec(match[0]);
  const liabilityAt = Math.max(clauseStart, match.index + (word ? word.index : 0));
  const subject = sentence.slice(clauseStart, liabilityAt);
  // "…, including loss caused by advertisers" lists one more cause under an
  // exclusion that stays broad.
  const cause = sentence.slice(liabilityAt, clauseStart + clause.length).replace(LIABILITY_ADDRESSEE, " ").replace(INCLUDED_CAUSES, " ");
  return (LIABILITY_SCOPED.test(cause) && !OUR_OWN_CAUSE.test(cause)) ||
    (LIABILITY_SCOPED.test(subject) && !COMPANY_PARTY.test(subject));
}
// An English exclusion is negative by nature ("not liable", "in no event",
// "under no circumstances"), so instead of clause negation the last negator
// before the liability word must govern it: no affirmative turn ("…, but we
// are liable", "…, and we are liable") may lie between them. A list of
// parties or a "however" aside ("IN NO EVENT, HOWEVER, SHALL WE, OUR
// AFFILIATES, … BE LIABLE") does not interrupt it.
const LIABILITY_NEGATOR = /\b(?:not|never|no|cannot|neither|nor)\b|n['’]t\b/giu;
// "…, but we are liable", "…, and you are responsible", "Although …, we are
// liable", "…, but we're liable": a later affirmative subject and verb.
const AFFIRMATIVE_TURN = /(?:\b(?:but|however|although|though|whereas|yet|and|except\s+that)\b\s*,?|,)\s*(?:we|it|they|you|the\s+company|our\s+company|the\s+[\w-]+)(?:\s+(?:are|is|will|shall|may|would|can|remains?|accepts?|assumes?)\b|['’](?:re|ll)\b)/iu;
const LIABILITY_WORD_IN_MATCH = /\b(?:liable|responsible|liability)\b/giu;
function negatedLiability(sentence, match) {
  const words = Array.from(match[0].matchAll(LIABILITY_WORD_IN_MATCH));
  if (!words.length) return false;
  const liabilityIndex = match.index + words.at(-1).index;
  const before = sentence.slice(Math.max(0, liabilityIndex - 200), liabilityIndex).split(/[.;]/u).pop();
  const negators = Array.from(before.matchAll(LIABILITY_NEGATOR));
  if (!negators.length) return false;
  const last = negators.at(-1);
  // "In no event, the Company shall …", "Under no circumstances, we will …":
  // the comma closes the negator phrase itself and turns nothing.
  const tail = before.slice(last.index + last[0].length).replace(/^\s*(?:event|case|circumstances?)\s*,/iu, " ");
  return !AFFIRMATIVE_TURN.test(tail);
}
const LIABILITY_CAP = /\bliability\b[^.;]{0,120}?\b(?:exceed|exceeds|be\s+limited\s+to|is\s+limited\s+to|shall\s+not\s+be\s+more\s+than)\b[^.;]{0,120}?(?:[$€£₩]\s?\d|\d+\s*(?:dollars|USD|EUR|euros?|원)|\bamounts?\s+(?:that\s+)?(?:you\s+)?(?:have\s+)?paid|\bfees?\s+(?:that\s+)?(?:you\s+)?(?:have\s+)?paid|\bgreater\s+of|\blesser\s+of|\b(?:one|two|five)\s+(?:hundred|thousand))|(?:손해\s*배상|배상\s*책임)[^.]{0,40}(?:한도|상한|초과하지)/iu;
const KO_SERVICE_SCOPE = /서비스\s*(?:의\s*)?(?:이용|사용|제공)?\s*(?:과|와|에)?\s*(?:관련(?:하여|된|한)?|관하여|관한|따른|으로\s*(?:인하여|인한|인해서?|발생)|로\s*(?:인하여|인한|인해서?|발생))|서비스를\s*(?:이용|사용)(?:하여|하며|함으로써|하면서|하는\s*(?:과정|중))/u;
// "…경우를 제외하고(,) 회사는 … 어떠한 손해에 대해서도 책임을 지지 않습니다": the
// splitter ends a clause after …하고, but an exception clause that ends in
// "를/을 제외하고" right before the exclusion belongs to it. Only that clause is
// added; other earlier clauses ("무료 쿠폰을 제공하며, …") are not.
const KO_EXCEPTION_BEFORE = /([^.;:,，]{0,120}(?:을|를)\s*제외하고(?:는)?)\s*[,，]?\s*$/u;
function koExclusionClause(sentence, index) {
  const clause = clauseAt(sentence, index);
  const start = sentence.lastIndexOf(clause, index);
  if (start <= 0) return clause;
  const exception = KO_EXCEPTION_BEFORE.exec(sentence.slice(Math.max(0, start - 160), start));
  return exception ? `${exception[1]} ${clause}` : clause;
}
// 고의·(중대한) 과실 carve-outs keep the statutory liability (약관규제법 §7).
// "다만, 회사의 고의 또는 중대한 과실로 인한 경우에는 그러하지 아니합니다",
// "… 경우는 제외하고", "… 손해는 제외합니다": the statutory carve-out (§7).
// The fault phrase starts at its first word and is not the user's ("이용자의
// 고의 또는 과실로 인한 손해는 이용자가 부담합니다"), and "예외 없이" (without
// exception) is no exception.
const KO_CARVE_OUT = /(?<!(?:이용자|회원|고객)의?\s{0,2}(?:중대한\s{0,2})?)(?<!(?:또는|및|·)\s{0,2}(?:중대한\s{0,2})?)(?:고의|(?:중대한\s*)?과실|귀책\s*사유)[^.]{0,40}?(?:제외|예외(?!\s*없)|그러하지\s*(?:아니|않))/u;
const KO_LIABILITY_SCOPED = /천재지변|불가항력|귀책\s*사유|고의|과실|무료|제\s*3\s*자|타인|다른\s*(?:이용자|회원)|이용자\s*(?:상호|간)|회원\s*(?:상호|간)|판매자|통신\s*판매\s*중개|게시물|링크|연결|피연결|법령에\s*(?:특별한\s*)?(?:규정|정함)|관련\s*법(?:령)?에\s*특별한/u;
const DAMAGE_TYPE_EXCLUSION = /\b(?:indirect|consequential|incidental|special|punitive|exemplary)\b[^.;]{0,80}\bdamages\b|간접\s*손해|특별\s*손해|결과적\s*손해|징벌적\s*손해/iu;
const LIABILITY_WORD = /\bliab\w*|\bresponsib\w*|책임|면책|배상/iu;

// Content licence: perpetual or irrevocable, granted by the user, over the
// user's content, and not limited to running the service.
const USER_GRANTS = /\b(?:you|users?|members?)\b[^.;]{0,80}?\bgrant\w*\b|\bby\s+(?:posting|submitting|uploading|sharing)\b|(?:이용자|회원)(?:은|는|이|가)[^.]{0,80}?(?:부여|허락|허용|동의)/iu;
const USER_CONTENT = /\b(?:your|user|such)\s+(?:content|submissions?|materials?|posts?|photos?|videos?|works?)\b|\b(?:content|materials?|anything)\s+(?:that\s+)?you\s+(?:post|submit|upload|share|provide|create)\b|\bsubmissions?\b|\buser[- ]generated\b|게시물|콘텐츠|저작물|이용자가\s*(?:올린|작성한|게시한)/iu;
const SERVICE_ONLY_LICENCE = /\b(?:solely|only|exclusively)\s+(?:for\s+(?:the\s+(?:limited\s+)?purposes?\s+of\s+)?|to\s+|as\s+(?:needed|necessary)\s+to\s+)(?:operat|provid|run|host|deliver|maintain|improv|display|stor)|\bfor\s+the\s+(?:limited\s+|sole\s+)?purposes?\s+of\s+(?:operat|provid|run|host|deliver|maintain|display|stor)|서비스\s*(?:의\s*)?(?:운영|제공)[^.]{0,20}(?:한하여|한정|에만|범위\s*내)/iu;
const BROAD_LICENCE_USE = /\bsell\w*|\bsold\b|\bresell|\bmarketing\b|\badvertis\w*|\bcommercial\w*|\bany\s+(?:other\s+)?(?:purpose|manner|media)\b|\binternal\s+purposes\b|판매|광고|마케팅|상업/iu;

// Refunds and withdrawal with a concrete period.
const REFUND_WORD = /\brefund\w*|환불|환급|청약\s*철회/iu;

const TERMS_RISK_RULES = [
  {
    id: "forced_arbitration",
    severity: "high",
    find: ({ body }) => {
      if (!findRuleMatch(CLASS_WAIVER, body)) return null;
      // Evidence: prefer a full sentence over a title-like line such as
      // "Binding arbitration agreement and class action waiver".
      return findRuleMatch(MANDATORY_ARBITRATION, body.filter((sentence) => /[.!?。]$/u.test(sentence))) ||
        findRuleMatch(MANDATORY_ARBITRATION, body);
    },
    adviceVariant: ({ body }) => (hasArbitrationOptOutWindow(body) ? "adviceOptOut" : "advice")
  },
  {
    id: "company_seat_venue",
    severity: "high",
    variants: [
      {
        patterns: [/(?:회사|당사|본사)\s*(?:의\s*)?(?:본사|본점|주(?:된)?\s*사무소|사무소|영업소)?\s*(?:의\s*)?(?:소재지|주소지?)\s*(?:를|을)?\s*(?:관할\s*하는|관할)\s*(?:지방\s*)?법원/gu],
        accept: companySeatVenue(/전속\s*관할|관할\s*법원|관할법원|관할로|법원으로|법원에\s*(?:제기|제소)/u)
      },
      {
        // Ruling R12b: one fixed named court designated as the court
        // (서울중앙지방법원을 (제1심) (전속)관할법원으로 / …에 제기합니다) is, for a
        // consumer, the same as the company's seat (약관규제법 §14) — unless the
        // clause offers it next to the 민사소송법 courts or the consumer's own.
        patterns: [
          /(?<![가-힣])[가-힣]{2,8}지방\s*법원(?:\s*[가-힣]{1,8}지원)?\s*(?:을|를|으로|의|이)?\s*(?:제\s*1\s*심\s*)?(?:의\s*)?(?:(?:전속\s*(?:적\s*)?)?관할\s*(?:법원|로|권)|전속\s*(?:적\s*)?관할|에\s*(?:제기|제소))/gu,
          // "…의 관할법원은 서울중앙지방법원으로 합니다".
          /관할\s*법원\s*(?:은|는)\s*(?:제\s*1\s*심\s*)?(?<![가-힣])[가-힣]{2,8}지방\s*법원(?:\s*[가-힣]{1,8}지원)?\s*(?:으로|로)\s*(?:합|한다|하며|정)/gu
        ],
        // The 민사소송법 courts offered anywhere in the sentence ("… 민사소송법상
        // 관할법원에 제기하며, …") are the consumer's alternative, unless the
        // named court is 전속 or the 민사소송법 is set aside ("…에도 불구하고",
        // "…과 관계없이").
        accept: (sentence, match) => companySeatVenue(/관할|제기|제소/u)(sentence, match) &&
          (/전속/u.test(match[0]) || !/민사\s*소송법(?![^.]{0,16}(?:불구하고|관계없이|무관하게|상관없이))/u.test(sentence)) &&
          !/또는|혹은|중\s*(?:에서\s*)?(?:이용자|원고|회원)?\s*(?:가|이)?\s*선택/u.test(matchClause(sentence, match))
      },
      {
        patterns: [
          new RegExp(String.raw`\b(?:courts?|tribunals?)\b[^.;]{0,60}?\b(?:where|in\s+which)\s+(?:the\s+company|we|it)\s+(?:has|have|is|are)\s+(?:its\s+|our\s+)?(?:${COMPANY_SEAT}|domiciled|incorporated)\b`, "giu"),
          new RegExp(String.raw`\b(?:courts?|tribunals?)\b[^.;]{0,60}?\b(?:where|in\s+which)\s+(?:our|the\s+company['’]s|its)\s+${COMPANY_SEAT}\s+(?:is|are)\b`, "giu"),
          new RegExp(String.raw`\b(?:courts?|tribunals?)\s+(?:of|at|for|in)\s+(?:the\s+)?(?:place\s+of\s+|location\s+of\s+)?(?:our|the\s+company['’]s|its)\s+(?:${COMPANY_SEAT}|domicile)\b`, "giu")
        ],
        // "Any claim that is not subject to arbitration must be brought …":
        // the negation belongs to a relative clause, not to the venue.
        ignoreNegation: true,
        accept: companySeatVenue(/\bexclusive\w*|\bonly\b|\bsolely\b|\bmust\b|\bshall\b|\bwill\b/iu)
      }
    ]
  },
  {
    id: "terms_change_without_notice",
    severity: "high",
    variants: [
      {
        patterns: TERMS_CHANGE_PATTERNS,
        requires: [TERMS_WITHOUT_NOTICE],
        accept: (sentence, match) => {
          const clause = matchClause(sentence, match);
          return TERMS_WITHOUT_NOTICE.test(clause) && TERMS_OBJECT.test(`${clause} ${match[0]}`) && !MINOR_CHANGE.test(clause);
        }
      },
      {
        // "알리지 않고 약관을 개정할": the without-notice phrase ends its own clause.
        patterns: [KO_WITHOUT_NOTICE_CHANGE],
        accept: (sentence, match) => {
          const clause = matchClause(sentence, match);
          return TERMS_OBJECT.test(`${clause} ${match[0]}`) && !MINOR_CHANGE.test(clause);
        }
      }
    ]
  },
  {
    id: "termination_forfeiture",
    severity: "high",
    patterns: [
      /\b(?:terminate|terminates|suspend|suspends|close|closes|cancel|cancels|disable|disables|deactivate|deactivates|delete|deletes|ban|bans|revoke|revokes)\b(?:[\s,]+[\w'’/-]+){0,4}?[\s,]+(?:your\s+|the\s+|any\s+)?(?:accounts?|access|membership|subscription|use\s+of\s+the\s+service)\b/giu,
      /\b(?:your\s+)?(?:account|access|membership|subscription)\s+(?:may|can|will|could)\s+be\s+(?:\w+\s+(?:or|and)\s+)?(?:terminated|suspended|closed|cancell?ed|disabled|deleted|revoked)\b/giu,
      new RegExp(String.raw`(?:계정|이용\s*계약|회원\s*자격|서비스\s*이용|이용\s*자격)(?:을|를|의)?\s*${KO_WORDS(3)}(?:해지|정지|중단|삭제|박탈|상실|종료)(?:시키|시킬|시킵|하|할|합|해)`, "gu")
    ],
    accept: (sentence, match, { sentences, index }) => {
      const clause = matchClause(sentence, match);
      if (!AT_WILL.test(clause)) return false;
      if (FOR_CAUSE.test(clause) && !STRONG_AT_WILL.test(clause)) return false;
      if (USER_ACTS.test(sentence.slice(Math.max(0, match.index - 60), match.index))) return false;
      const next = sentences[index + 1] || "";
      return forfeitureFollows(sentence, next);
    }
  },
  {
    id: "short_notice_change",
    severity: "medium",
    variants: [
      {
        // "We may change these Terms at any time" (or whenever it wants) with no
        // notice period, when
        // the document promises no advance notice anywhere.
        patterns: TERMS_CHANGE_PATTERNS,
        skip: TERMS_WITHOUT_NOTICE,
        documentGuard: (sentences) => !sentences.some(givesAdvanceNotice),
        accept: (sentence, match) => {
          const clause = matchClause(sentence, match);
          return UNILATERAL_TIMING.test(clause) && !ADVANCE_PERIOD.test(companyNoticeText(sentence)) && !MINOR_CHANGE.test(clause);
        }
      },
      {
        // Changes that apply immediately on posting, or after less than 7 days.
        patterns: [IMMEDIATE_EFFECT, SHORT_PERIOD],
        accept: (sentence, match) => {
          const clause = matchClause(sentence, match);
          return TERMS_OBJECT.test(clause) && (CHANGE_WORD.test(clause) || TERMS_CHANGE_NOUNS.test(clause)) && !ADVANCE_PERIOD.test(clause);
        }
      }
    ]
  },
  {
    id: "broad_liability_exclusion",
    severity: "medium",
    variants: [
      {
        patterns: [
          /(?:\b(?:not|never|neither|no\s+event|no\s+case|no\s+circumstances?)\b|n['’]t\b)[^.;]{0,140}?\b(?:liable|responsible)\b[^.;]{0,40}?\bfor\s+any\s+(?:and\s+all\s+)?(?:loss(?:es)?|damages?|harm|injur(?:y|ies)|claims?)\b/giu,
          /\b(?:accept|accepts|assume|assumes|bear|bears|have|has)\s+no\s+(?:responsibility\s+(?:or|and)\s+)?liability\b[^.;]{0,40}?\bfor\s+any\s+(?:loss(?:es)?|damages?|harm|injur(?:y|ies)|claims?)\b/giu
        ],
        ignoreNegation: true,
        accept: (sentence, match) => {
          const end = match.index + match[0].length;
          return negatedLiability(sentence, match) &&
            BROAD_SCOPE_AFTER.test(sentence.slice(end, end + 160)) && !narrowedLiability(sentence, match);
        }
      },
      {
        // Direct damages excluded too ("IN NO EVENT … LIABLE FOR ANY DIRECT,
        // INDIRECT …"), and no liability cap anywhere.
        patterns: [/\b(?:liable|responsible)\b[^.;]{0,60}?\bfor\s+any\s+(?:\(\w+\)\s*)?direct\s*(?:,|\s+or\b|\s+and\b)/giu],
        ignoreNegation: true,
        accept: negatedLiability,
        documentGuard: (sentences) => !sentences.some((sentence) => LIABILITY_CAP.test(sentence))
      },
      {
        patterns: [
          /(?:어떠한|일체(?:의)?|모든)\s*(?:법적\s*)?(?:손해\s*)?(?:배상\s*)?책임(?:도|을|이)?\s*(?:지지|부담하지|없)/gu,
          // "어떠한 손해에 대해서도 책임을 지지 않습니다", "모든 손해 … 책임이 없습니다".
          /(?:어떠한|모든|일체(?:의)?)\s*손해[^.]{0,30}?책임(?:을|이|도)?\s*(?:지지|부담하지|없)/gu,
          // "어떠한 경우에도 … 손해를 배상할 책임이 없습니다".
          /(?:어떠한|어떤)\s*경우(?:에도|라도)[^.]{0,60}?책임(?:을|이|도)?\s*(?:지지|부담하지|없)/gu
        ],
        ignoreNegation: true,
        // The scope modifies 손해 and comes before it, possibly across a
        // "…이용하며" connective ("서비스를 이용하며 입은 손해에 대하여 일체 …");
        // carve-outs count only in the clause of the exclusion itself.
        accept: (sentence, match, { sentences, index }) => {
          const lead = sentence.slice(Math.max(0, match.index - 120), match.index + match[0].length);
          const next = sentences[index + 1] || "";
          return KO_SERVICE_SCOPE.test(lead) && !KO_LIABILITY_SCOPED.test(koExclusionClause(sentence, match.index)) &&
            !KO_CARVE_OUT.test(sentence) && !(/^\s*다만/u.test(next) && KO_CARVE_OUT.test(next));
        }
      }
    ]
  },
  {
    id: "perpetual_content_license",
    severity: "medium",
    patterns: [
      /\b(?:perpetual|irrevocable)\b[^.;]{0,160}?\b(?:licen[cs]es?|rights?)\b/giu,
      /(?:영구적|영구히|무기한|기간\s*(?:의\s*)?제한\s*없이|철회할\s*수\s*없|취소\s*불가능)[^.]{0,60}?(?:이용|사용|활용|라이선스|권리)/gu
    ],
    requires: [USER_GRANTS, USER_CONTENT],
    accept: (sentence) => !SERVICE_ONLY_LICENCE.test(sentence) || BROAD_LICENCE_USE.test(sentence)
  },
  { id: "terms_ai_training", severity: "medium", ...AI_TRAINING_MATCHER }
];

const TERMS_POSITIVE_RULES = [
  {
    id: "consumer_domicile_court",
    suppressedBy: ["company_seat_venue"],
    rule: {
      patterns: [
        /(?:이용자|회원|고객|소비자)(?:의)?\s*(?:주소|주소지|거소)\s*(?:에\s*의하고|에\s*의함|를\s*관할\s*하는|지?\s*관할)/gu,
        /\bcourts?\b[^.;]{0,60}?\b(?:where|in\s+which)\s+you\s+(?:normally\s+|usually\s+|habitually\s+)?(?:live|reside)\b|\bcourts?\s+of\s+your\s+(?:usual\s+|habitual\s+)?(?:place|country|state)\s+of\s+residence\b|\byour\s+local\s+courts?\b/giu
      ]
    }
  },
  {
    id: "advance_notice",
    suppressedBy: ["terms_change_without_notice"],
    test: ({ body }) => body.some(givesAdvanceNotice)
  },
  {
    id: "refund_rules",
    rule: {
      patterns: [
        /(?:청약\s*철회|환불|환급|반품)[^.]{0,80}?(?<!\d)\d+\s*(?:영업\s*)?일\s*(?:이내|내|안에|까지)|(?<!\d)\d+\s*(?:영업\s*)?일\s*(?:이내|내|안에)[^.]{0,80}?(?:청약\s*철회|환불|환급|반품)/gu,
        /\b(?:refund\w*|cancel\w*|withdraw\w*|return)\b[^.;]{0,80}?\bwithin\s+(?:\w+\s+)?(?:\(\d+\)\s+)?(?:business\s+|calendar\s+|working\s+)?days\b|\bwithin\s+(?:\w+\s+)?(?:\(\d+\)\s+)?(?:business\s+|calendar\s+|working\s+)?days\b[^.;]{0,80}?\brefund\w*/giu
      ],
      requires: [REFUND_WORD]
    }
  },
  {
    id: "statutory_liability_only",
    suppressedBy: ["broad_liability_exclusion"],
    // Untrue next to an exclusion of indirect or consequential damages.
    test: ({ body }) =>
      !body.some((sentence) => LIABILITY_WORD.test(sentence) && DAMAGE_TYPE_EXCLUSION.test(sentence)) &&
      Boolean(findRuleMatch({
        patterns: [
          /(?:천재지변|불가항력|(?:이용자|회원)(?:의)?\s*(?:고의|과실|귀책\s*사유))[^.]{0,80}?(?:책임(?:이|을)?\s*(?:면제|지지|부담하지|없)|면책)/gu,
          /\b(?:events?|circumstances?|causes?)\s+(?:beyond|outside)\s+(?:of\s+)?(?:our|its|the\s+company['’]s)\s+(?:reasonable\s+)?control\b|\bforce\s+majeure\b/giu
        ],
        requires: [LIABILITY_WORD],
        ignoreNegation: true
      }, body))
  }
];

// Terms text often hard-wraps ALL CAPS paragraphs ("… WILL NOT BE LIABLE FOR
// ANY\nDAMAGES OF ANY KIND …"). A line that ends in a function word cannot end
// a sentence or a heading, so it is joined with the next line.
const WRAPPED_ON_FUNCTION_WORD = /\b(an|the|any|all|of|to|for|and|or|nor|in|on|by|with|through|via|into|under|than|that|is|are|be|not|no|from|as|at|its|your|our|including|such|may|will|shall|must|would|should|whether)[ \t]*\r?\n[ \t]*(?=[A-Za-z(])/giu;

function termsRuleSentences(text) {
  return policyRuleSentences(text.replace(WRAPPED_ON_FUNCTION_WORD, "$1 "));
}

function findTermsRisks(ruleSentences) {
  return TERMS_RISK_RULES.flatMap((rule) => {
    const hit = rule.find ? rule.find(ruleSentences) : findRuleMatch(rule, ruleSentences.body);
    if (!hit) return [];
    const adviceKey = rule.adviceVariant ? rule.adviceVariant(ruleSentences) : "advice";
    return [{
      id: rule.id,
      severity: rule.severity,
      title: riskRuleLabel(rule.id),
      detail: riskRuleDetail(rule.id),
      advice: tA(`riskRuleTexts.${rule.id}.${adviceKey}`) || riskRuleAdvice(rule.id),
      evidence: evidenceSentence(hit.sentence, hit.match)
    }];
  });
}

function findTermsPositives(ruleSentences, risks) {
  const riskIds = new Set(risks.map((risk) => risk.id));
  return TERMS_POSITIVE_RULES
    .filter((rule) => !(rule.suppressedBy || []).some((id) => riskIds.has(id)))
    .filter((rule) => (rule.test ? rule.test(ruleSentences) : Boolean(findRuleMatch(rule.rule, ruleSentences.body))))
    .map((rule) => ({ id: rule.id, title: positiveRuleLabel(rule.id) }));
}

const KNOWN_TRACKER_DOMAINS = [
  "google-analytics.com",
  "analytics.google.com",
  "googletagmanager.com",
  "doubleclick.net",
  "googleadservices.com",
  "googlesyndication.com",
  "facebook.com",
  "facebook.net",
  "connect.facebook.net",
  "meta.com",
  "hotjar.com",
  "hotjar.io",
  "mixpanel.com",
  "segment.com",
  "segment.io",
  "amplitude.com",
  "fullstory.com",
  "bc.ds.kakao.com",
  "acid-api.ds.kakao.com",
  "serv.ds.kakao.com",
  "ad.daum.net",
  "tiara.kakao.com",
  "tiara.daum.net",
  "tiara.gl.kakao.com",
  "wcs.naver.net",
  "wcs.naver.com",
  "veta.naver.com",
  "acecounter.com",
  "mobon.net",
  "mediacategory.com",
  "dable.io",
  "criteo.com",
  "criteo.net",
  "analytics.tiktok.com",
  "snap.licdn.com",
  "ads.linkedin.com",
  "p.adsymptotic.com",
  "linkedin.oribi.io",
  "sjs.bizographics.com",
  "ads-twitter.com",
  "analytics.twitter.com",
  "clarity.ms",
  "beusable.net",
  "airbridge.io",
  "abr.ge",
  "braze.com",
  "braze.eu",
  "appboycdn.com",
  "api.channel.io"
];
const GENERIC_TRACKER_TOKENS = new Set(["adservice", "analytics", "tracking", "tracker", "pixel", "collect"]);

const CONSENT_BOUNDARY_AMBIGUITY_MS = 1000;

const CONSENT_CATEGORY_RULES = [
  {
    id: "necessary",
    label: "필수/보안 쿠키",
    risk: "low",
    patterns: [/necessary|essential|required|strictly necessary|security|session/i, /필수|보안|세션|로그인|인증/],
    reason: "로그인, 보안, 세션 유지처럼 서비스 제공에 필요한 범위입니다."
  },
  {
    id: "functional",
    label: "기능/환경설정 쿠키",
    risk: "low",
    patterns: [/functional|functionality|preference|preferences|remember/i, /기능|환경설정|선호|편의|저장/],
    reason: "언어, 지역, 화면 설정 같은 편의 기능을 저장할 수 있습니다."
  },
  {
    id: "personalization",
    label: "개인화 쿠키",
    risk: "medium",
    patterns: [/personalization|personalisation|personalized|recommend|profile/i, /개인화|맞춤|추천|프로필/],
    reason: "사용자 행동을 기반으로 콘텐츠나 추천을 조정할 수 있습니다."
  },
  {
    id: "analytics",
    label: "분석/성능 쿠키",
    risk: "medium",
    patterns: [/analytics|performance|statistics|measurement|metrics/i, /분석|통계|성능|측정|지표/],
    reason: "방문, 클릭, 체류 시간 같은 이용 행태를 측정할 수 있습니다."
  },
  {
    id: "advertising",
    label: "광고/마케팅 쿠키",
    risk: "high",
    patterns: [/advertising|ads?|marketing|targeting|retargeting|interest-based/i, /광고|마케팅|타겟|리타겟|행태정보/],
    reason: "광고 식별, 맞춤형 광고, 외부 광고 네트워크 추적에 쓰일 수 있습니다."
  },
  {
    id: "social",
    label: "소셜/외부 연동 쿠키",
    risk: "medium",
    patterns: [/social|facebook|instagram|twitter|x\.com|linkedin|share/i, /소셜|SNS|페이스북|인스타그램|공유/],
    reason: "소셜 로그인, 공유 버튼, 외부 위젯이 사용자를 식별할 수 있습니다."
  },
  {
    id: "third_party",
    label: "제3자 제공/외부 파트너",
    risk: "high",
    patterns: [/third part(y|ies)|partners?|vendors?|service providers?/i, /제3자|제삼자|파트너|제휴사|수탁|위탁|외부/],
    reason: "외부 사업자에게 쿠키나 식별자가 전달될 수 있습니다."
  }
];

const SENSITIVE_FIELD_RULES = [
  {
    category: "contact",
    patterns: [/\b(?:email|emailaddress|e mail|phone|phonenumber|telephone|tel|mobile|address)\b/i, /이메일|전화|주소/]
  },
  {
    category: "identity",
    patterns: [/\b(?:name|fullname|firstname|lastname|birth|dateofbirth|birthday|gender|age)\b/i, /이름|생년|성별|나이/]
  },
  {
    category: "account",
    patterns: [/\b(?:user|username|login|password|passwd|pwd|profile|account)\b(?!\s+number\b)/i, /아이디|비밀번호|계정|프로필/]
  },
  {
    category: "payment",
    patterns: [/\b(?:card|cardnumber|payment|billing|bank|account number|accountnumber)\b/i, /카드|결제|청구|계좌/]
  },
  {
    category: "location",
    patterns: [/\b(?:lat|latitude|lng|lon|longitude|location|geo|gps)\b/i, /위치|좌표/]
  },
  {
    category: "device",
    patterns: [/\b(?:ip|ipaddress|device|cookie|session|token|uuid|gaid|idfa)\b/i, /기기|쿠키|세션|토큰/]
  }
];

const POLICY_SECTION_RULES = [
  {
    id: "collected_data",
    label: "수집 항목",
    headingPatterns: [
      /collect(ed|ion)?|personal information we collect|information you provide/i,
      /수집.{0,100}항목|처리.{0,100}항목|개인정보.{0,100}수집|수집하는.{0,100}정보/
    ],
    contentPatterns: [/name|email|phone|address|payment|cookie|device|location/i, /이름|이메일|전화|주소|결제|쿠키|기기|위치/]
  },
  {
    id: "purpose",
    label: "수집 목적",
    headingPatterns: [/purpose|use of information|how we use/i, /수집.{0,100}목적|이용.{0,100}목적|처리.{0,100}목적/],
    contentPatterns: [/provide|service|account|support|advertis|analytics|marketing/i, /서비스|회원|본인확인|고객지원|광고|분석|마케팅/]
  },
  {
    id: "legal_basis",
    label: "처리 법적 근거",
    headingPatterns: [
      /legal basis|lawful basis|grounds for processing|basis for processing/i,
      /법적.{0,100}근거|처리.{0,100}근거|적법.{0,100}근거/
    ],
    contentPatterns: [
      /consent|contract|legal obligation|legitimate interest|public interest|vital interest/i,
      /동의|계약|법적 의무|정당한 이익|공익|생명.{0,100}이익/
    ]
  },
  {
    id: "retention",
    label: "보유 기간",
    headingPatterns: [/retention|retain|storage period|delete/i, /보유.{0,100}기간|이용.{0,100}기간|파기|삭제/],
    contentPatterns: [/retain|delete|erase|as long as|period|year|month/i, /보유|파기|삭제|기간|년|개월|목적.{0,100}달성/]
  },
  {
    id: "third_party",
    label: "제3자 제공",
    headingPatterns: [/third part(y|ies)|share|disclosure/i, /제3자|제삼자|제공|공유/],
    contentPatterns: [/third part(y|ies)|partner|affiliate|share|sell|transfer/i, /제3자|제삼자|제휴사|협력사|제공|공유|판매|이전/]
  },
  {
    id: "processors",
    label: "처리위탁",
    headingPatterns: [/processor|service provider|subprocessor|vendor/i, /처리위탁|수탁|위탁|수탁자/],
    contentPatterns: [/processor|provider|vendor|subprocessor|entrust/i, /처리위탁|수탁|위탁|대행|업체/]
  },
  {
    id: "overseas_transfer",
    label: "국외 이전",
    headingPatterns: [
      /international transfer|cross-border|outside/i,
      /국외.{0,100}이전|해외.{0,100}이전|국외.{0,100}보관|해외.{0,100}보관/
    ],
    contentPatterns: [/international|country|outside|cross-border/i, /국외|해외|이전.{0,100}국가|보관.{0,100}국가/]
  },
  {
    id: "automated_decision",
    label: "자동화 의사결정/프로파일링",
    headingPatterns: [/automated decision|profiling|profile/i, /자동화.{0,100}의사결정|프로파일링|프로파일/],
    contentPatterns: [/automated|profiling|logic involved|significant effect/i, /자동화|프로파일링|로직|중대한.{0,100}영향/]
  },
  {
    id: "cookies_tracking",
    label: "쿠키/행태정보",
    headingPatterns: [/cookie|tracking|advertis|analytics/i, /쿠키|행태정보|맞춤형.{0,100}광고|추적|광고|분석/],
    contentPatterns: [/cookie|tracking|pixel|advertis|analytics|opt out/i, /쿠키|행태정보|추적|광고|분석|거부|동의/]
  },
  {
    id: "user_rights",
    label: "이용자 권리",
    headingPatterns: [
      /your rights|access|deletion|withdraw|choice/i,
      /이용자.{0,100}권리|정보주체.{0,100}권리|열람|정정|삭제|동의.{0,100}철회|처리정지/
    ],
    contentPatterns: [/access|delete|correct|withdraw|opt out|request/i, /열람|정정|삭제|동의.{0,100}철회|처리정지|요청/]
  },
  {
    id: "security",
    label: "보안 조치",
    headingPatterns: [/security|safeguard|protect/i, /보안|보호.{0,100}조치|안전성.{0,100}확보|기술적.{0,100}관리적/],
    contentPatterns: [/encrypt|access control|security|breach|safeguard/i, /암호화|접근통제|보안|침해|보호조치/]
  },
  {
    id: "children",
    label: "아동/청소년",
    headingPatterns: [/children|minor|under 13|under 16/i, /아동|청소년|미성년자|만\s?14세/],
    contentPatterns: [/children|minor|parent|guardian|under/i, /아동|청소년|미성년자|법정대리인|보호자/]
  },
  {
    id: "dispute_liability",
    label: "분쟁/책임 제한",
    headingPatterns: [/dispute|arbitration|liability|disclaimer/i, /분쟁|중재|책임|면책|손해배상|관할/],
    contentPatterns: [/arbitration|liable|liability|dispute|class action/i, /중재|책임|면책|분쟁|손해|관할/]
  }
];

const JURISDICTIONS = {
  KR: {
    label: "한국",
    requiredSections: ["collected_data", "purpose", "retention", "third_party", "processors", "overseas_transfer", "user_rights", "security"]
  },
  US: {
    label: "미국",
    requiredSections: ["collected_data", "purpose", "retention", "third_party", "cookies_tracking", "user_rights", "security"]
  },
  GDPR: {
    label: "GDPR/EU",
    requiredSections: [
      "collected_data",
      "purpose",
      "legal_basis",
      "retention",
      "third_party",
      "overseas_transfer",
      "user_rights",
      "security"
    ]
  }
};

const EU_COUNTRY_CODES = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  "IS",
  "LI",
  "NO"
]);

const US_TIME_ZONES = new Set([
  "america/adak",
  "america/anchorage",
  "america/boise",
  "america/chicago",
  "america/denver",
  "america/detroit",
  "america/juneau",
  "america/los_angeles",
  "america/menominee",
  "america/metlakatla",
  "america/new_york",
  "america/nome",
  "america/phoenix",
  "america/sitka",
  "america/yakutat",
  "pacific/honolulu"
]);

const EU_EEA_TIME_ZONES = new Set([
  "asia/nicosia",
  "atlantic/reykjavik",
  "europe/amsterdam",
  "europe/athens",
  "europe/berlin",
  "europe/bratislava",
  "europe/brussels",
  "europe/bucharest",
  "europe/budapest",
  "europe/copenhagen",
  "europe/dublin",
  "europe/helsinki",
  "europe/lisbon",
  "europe/ljubljana",
  "europe/luxembourg",
  "europe/madrid",
  "europe/malta",
  "europe/mariehamn",
  "europe/oslo",
  "europe/paris",
  "europe/prague",
  "europe/riga",
  "europe/rome",
  "europe/sofia",
  "europe/stockholm",
  "europe/tallinn",
  "europe/vaduz",
  "europe/vienna",
  "europe/vilnius",
  "europe/warsaw",
  "europe/zagreb"
]);

function isUsTimeZone(timeZone) {
  return (
    US_TIME_ZONES.has(timeZone) ||
    timeZone.startsWith("america/indiana/") ||
    timeZone.startsWith("america/kentucky/") ||
    timeZone.startsWith("america/north_dakota/")
  );
}

function isEuEeaTimeZone(timeZone) {
  return EU_EEA_TIME_ZONES.has(timeZone);
}

function boundedPolicyText(value) {
  return String(value || "").slice(0, MAX_POLICY_ANALYSIS_CHARS);
}

function chunkAnalysisSentence(sentence) {
  if (sentence.length <= MAX_ANALYSIS_SENTENCE_CHARS) return [sentence];

  const chunks = [];
  const step = MAX_ANALYSIS_SENTENCE_CHARS - ANALYSIS_SENTENCE_OVERLAP_CHARS;
  for (let offset = 0; offset < sentence.length; offset += step) {
    chunks.push(sentence.slice(offset, offset + MAX_ANALYSIS_SENTENCE_CHARS));
    if (offset + MAX_ANALYSIS_SENTENCE_CHARS >= sentence.length) break;
  }
  return chunks;
}

function getSentences(text) {
  return boundedPolicyText(text)
    .replace(/\r/g, "")
    .split(/\n{2,}/)
    .flatMap((paragraph) =>
      paragraph
        .replace(/\n+/g, " ")
        .replace(/[ \t]+/g, " ")
        .split(/(?<=[.!?。！？])\s+|(?<=다\.)\s+|(?<=요\.)\s+/)
    )
    .map((sentence) => sentence.trim())
    .flatMap(chunkAnalysisSentence)
    .filter(Boolean);
}

function normalizedRequestHost(request) {
  const explicitHost = String(request?.host || "")
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  if (explicitHost) return explicitHost;

  try {
    return new URL(String(request?.url || "")).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

function requestPathTokens(request) {
  let path = "";
  try {
    path = new URL(String(request?.url || "")).pathname;
  } catch {
    path = String(request?.url || "");
  }
  return path
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isTrackerRequest(request) {
  const host = normalizedRequestHost(request);
  if (KNOWN_TRACKER_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return true;
  if (host.split(".").some((label) => GENERIC_TRACKER_TOKENS.has(label))) return true;
  return requestPathTokens(request).some((token) => GENERIC_TRACKER_TOKENS.has(token));
}

function normalizeMatchTokens(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function includesDataExample(normalizedText, example) {
  const normalizedExample = normalizeMatchTokens(example);
  if (!normalizedExample) return false;
  if (/[가-힣]/.test(normalizedExample)) return normalizedText.includes(normalizedExample);

  const searchableText = normalizedExample === "address"
    ? normalizedText.replace(/\bip address(?:es)?\b/g, "")
    : normalizedText;
  const words = normalizedExample.split(" ");
  const lastWord = words.at(-1);
  const pluralLastWord = /[^aeiou]y$/.test(lastWord)
    ? `${lastWord.slice(0, -1)}ies`
    : /(?:s|x|z|ch|sh)$/.test(lastWord)
      ? `${lastWord}es`
      : `${lastWord}s`;
  const pluralExample = [...words.slice(0, -1), pluralLastWord].join(" ");
  const paddedText = ` ${searchableText} `;
  return paddedText.includes(` ${normalizedExample} `) || paddedText.includes(` ${pluralExample} `);
}

function matchesSensitiveValue(value, patterns) {
  const normalized = normalizeMatchTokens(value);
  return Boolean(normalized && patterns.some((pattern) => pattern.test(normalized)));
}

const MAX_RULE_MATCHES_PER_PATTERN = 20;
const MAX_EVIDENCE_CHARS = 240;

// Hard-wrapped lines (a line that does not end a sentence followed by one that
// starts in lower case) belong to one sentence. Spaces are collapsed first so
// the join stays linear on long whitespace runs.
function policyRuleSentences(text) {
  const joined = text
    .replace(/\r/gu, "")
    .replace(/[ \t\u00a0]+/gu, " ")
    .replace(/([^.?!。:;\n]) ?\n ?(?=[a-z(])/gu, "$1 ");
  const all = splitSentences(joined).flatMap(chunkAnalysisSentence);
  return { all, body: all.filter((sentence) => !isHeadingLike(sentence)) };
}

// Korean puts the predicate last, English first: judge negation where the
// verb is, so "개인정보를 수집하지 않고 제3자에게 판매합니다" is not negated.
function negationIndex(match) {
  return /[가-힣]/u.test(match[0]) ? match.index + match[0].length - 1 : match.index;
}

// `accept(sentence, match, context)` gets { sentences, index } so a rule can
// look at the next sentence. A variant with `ignoreNegation` states something
// that is worded negatively by nature ("we are not liable for …", "not in a
// class action"), so clause negation does not reverse it. A variant's
// `documentGuard(sentences)` must hold for the variant to run at all.
function matchVariant(variant, sentence, negated, context) {
  if (variant.requires && !variant.requires.every((pattern) => pattern.test(sentence))) return null;
  if (variant.skip && variant.skip.test(sentence)) return null;
  for (const pattern of variant.patterns) {
    pattern.lastIndex = 0;
    for (let tries = 0; tries < MAX_RULE_MATCHES_PER_PATTERN; tries += 1) {
      const match = pattern.exec(sentence);
      if (!match) break;
      // Retry from the next character: a rejected (e.g. negated) match must not
      // swallow a later affirmative one that starts inside its span.
      pattern.lastIndex = match.index + 1;
      if (variant.accept && !variant.accept(sentence, match, context)) continue;
      if (!variant.ignoreNegation && isNegatedMatch(sentence, negationIndex(match)) !== negated) continue;
      return { sentence, match };
    }
  }
  return null;
}

function findRuleMatch(rule, sentences, negated = false) {
  const variants = (rule.variants || [rule])
    .filter((variant) => !variant.documentGuard || variant.documentGuard(sentences));
  for (let index = 0; index < sentences.length; index += 1) {
    for (const variant of variants) {
      const hit = matchVariant(variant, sentences[index], negated, { sentences, index });
      if (hit) return hit;
    }
  }
  return null;
}

function evidenceSentence(sentence, match) {
  if (sentence.length <= MAX_EVIDENCE_CHARS) return sentence;
  const start = Math.max(0, Math.min(match.index - 80, sentence.length - (MAX_EVIDENCE_CHARS - 1)));
  const end = Math.min(sentence.length, start + MAX_EVIDENCE_CHARS - 2);
  return `${start > 0 ? "…" : ""}${sentence.slice(start, end)}${end < sentence.length ? "…" : ""}`;
}

// A rule's documentGuard is applied by findRuleMatch.
function findPrivacyRisks({ body }) {
  return PRIVACY_RISK_RULES.flatMap((rule) => {
    const hit = findRuleMatch(rule, body);
    if (!hit) return [];
    return [{
      id: rule.id,
      severity: rule.severity,
      title: riskRuleLabel(rule.id),
      detail: riskRuleDetail(rule.id),
      advice: riskRuleAdvice(rule.id),
      evidence: evidenceSentence(hit.sentence, hit.match)
    }];
  });
}

function findPrivacyPositives(text, { all, body }, risks = []) {
  const riskIds = new Set(risks.map((risk) => risk.id));
  return PRIVACY_POSITIVE_RULES
    .filter((rule) => !(rule.suppressedBy || []).some((id) => riskIds.has(id)))
    .filter((rule) => rule.test({ text, sentences: all, body }))
    .map((rule) => ({ id: rule.id, title: positiveRuleLabel(rule.id) }));
}

function levelFromRisks(risks) {
  if (risks.some((risk) => risk.severity === "high")) return "high";
  if (risks.some((risk) => risk.severity === "medium")) return "medium";
  return "low";
}

const PRIVACY_DOCUMENT_MARKER_PATTERN = /privacy policy|privacy notice|cookie policy|data protection notice|개인정보\s*처리방침|개인정보\s*보호정책/i;
const TERMS_DOCUMENT_MARKER_PATTERN = /terms (?:of use|of service|and conditions)|user agreement|이용약관|서비스\s*약관/i;
const POLICY_DOCUMENT_MARKER_PATTERN = new RegExp(
  `${PRIVACY_DOCUMENT_MARKER_PATTERN.source}|${TERMS_DOCUMENT_MARKER_PATTERN.source}`,
  "i"
);
const POLICY_DOCUMENT_MARKER_GLOBAL_PATTERN = new RegExp(
  POLICY_DOCUMENT_MARKER_PATTERN.source,
  "gi"
);
const POLICY_CONTROLLER_SOURCE = String.raw`(?:we|the company|our company|the provider|service provider|our organization|the organization|the operator|data controller)`;
const POLICY_ACTION_MODIFIER_SOURCE = String.raw`(?:(?:may|might|can|could|will|would|shall|do|does|did|not|also|knowingly|automatically|generally|sometimes)\s+){0,5}`;
const POLICY_CORE_DATA_ACTION_SOURCE = String.raw`(?:collect(?:s|ed|ing)?|process(?:es|ed|ing)?|retain(?:s|ed|ing)?|store[sd]?|storing|delete[sd]?|deleting)`;
const POLICY_TRANSFER_DATA_ACTION_SOURCE = String.raw`(?:share[sd]?|sharing|sell(?:s|ing)?|sold)`;
const POLICY_USE_DATA_ACTION_SOURCE = String.raw`(?:use[sd]?|using)`;
const POLICY_PERSONAL_DATA_OBJECT_SOURCE = String.raw`(?:personal (?:data|information)|(?:your|user|customer|account) (?:data|information)|(?:data|information) (?:about|from|provided by) you|ip address|device identifier)`;
const POLICY_CONCRETE_DATA_OBJECT_SOURCE = String.raw`(?:your name|name|email(?: address)?|phone(?: number)?|cookies?|location|payment information)`;
const POLICY_SPECIFIC_DATA_OBJECT_SOURCE = `(?:${POLICY_PERSONAL_DATA_OBJECT_SOURCE}|${POLICY_CONCRETE_DATA_OBJECT_SOURCE})`;
const POLICY_GENERIC_DATA_OBJECT_SOURCE = String.raw`(?:information|data)`;
const POLICY_USER_NEXUS_PATTERN = /\b(?:(?:data|information) (?:about|from|provided by) you|when you (?:(?:create|register) (?:an? |your )?account|sign up|submit (?:a form|personal (?:data|information)|your (?:data|information)))|your account)\b/i;
const POLICY_EXPOSITORY_FRAME_PATTERN = /^\s*(?:(?:this|the|our|a|an)\s+(?:article|guide|overview|tutorial|report|study|page|news(?: story)?)\s+(?:(?:explains?|compares?|discusses?|describes?|shows?|teaches?|reviews?)\b|on how\b)|learn how\b)/i;
const POLICY_IMPERATIVE_DATA_ACTION_PATTERN = /^\s*(?:collect|process|retain|store|delete|share|sell|use)\b/i;
const POLICY_ACCOUNT_HELP_PATTERN = /^\s*(?:(?:to|how to)\s+(?:access|correct|delete|erase|remove|close|suspend|update)|(?:accessing|correcting|deleting|erasing|removing|closing|suspending|updating)\b|click\b.{0,60}\b(?:access|correct|delete|erase|remove|close|suspend|update)\b).{0,160}\b(?:your )?account (?:data|information)\b/i;
const POLICY_CONTROLLER_SPECIFIC_PRACTICE_PATTERN = new RegExp(
  String.raw`\b${POLICY_CONTROLLER_SOURCE}\b\s+${POLICY_ACTION_MODIFIER_SOURCE}(?:${POLICY_CORE_DATA_ACTION_SOURCE}|${POLICY_TRANSFER_DATA_ACTION_SOURCE}|${POLICY_USE_DATA_ACTION_SOURCE})\b.{0,120}\b${POLICY_SPECIFIC_DATA_OBJECT_SOURCE}\b|\b${POLICY_SPECIFIC_DATA_OBJECT_SOURCE}\b.{0,120}\b${POLICY_CONTROLLER_SOURCE}\b\s+${POLICY_ACTION_MODIFIER_SOURCE}(?:${POLICY_CORE_DATA_ACTION_SOURCE}|${POLICY_TRANSFER_DATA_ACTION_SOURCE}|${POLICY_USE_DATA_ACTION_SOURCE})\b`,
  "i"
);
const POLICY_CONTROLLER_GENERIC_PRACTICE_PATTERN = new RegExp(
  String.raw`\b${POLICY_CONTROLLER_SOURCE}\b\s+${POLICY_ACTION_MODIFIER_SOURCE}(?:${POLICY_CORE_DATA_ACTION_SOURCE}|${POLICY_TRANSFER_DATA_ACTION_SOURCE})\b.{0,120}\b${POLICY_GENERIC_DATA_OBJECT_SOURCE}\b|\b${POLICY_GENERIC_DATA_OBJECT_SOURCE}\b.{0,120}\b${POLICY_CONTROLLER_SOURCE}\b\s+${POLICY_ACTION_MODIFIER_SOURCE}(?:${POLICY_CORE_DATA_ACTION_SOURCE}|${POLICY_TRANSFER_DATA_ACTION_SOURCE})\b`,
  "i"
);
const POLICY_DIRECT_SPECIFIC_PRACTICE_PATTERN = new RegExp(
  String.raw`\b(?:${POLICY_CORE_DATA_ACTION_SOURCE}|${POLICY_TRANSFER_DATA_ACTION_SOURCE}|${POLICY_USE_DATA_ACTION_SOURCE})\b.{0,120}\b${POLICY_PERSONAL_DATA_OBJECT_SOURCE}\b|\b${POLICY_PERSONAL_DATA_OBJECT_SOURCE}\b.{0,120}\b(?:is|are|may be|might be|can be|will be)?\s*(?:collected|processed|used|shared|sold|retained|stored|deleted)\b`,
  "i"
);
const POLICY_DIRECT_CONCRETE_PRACTICE_PATTERN = new RegExp(
  String.raw`\b(?:${POLICY_CORE_DATA_ACTION_SOURCE}|${POLICY_TRANSFER_DATA_ACTION_SOURCE})\b.{0,120}\b${POLICY_CONCRETE_DATA_OBJECT_SOURCE}\b|\b${POLICY_CONCRETE_DATA_OBJECT_SOURCE}\b.{0,120}\b(?:is|are|may be|might be|can be|will be)?\s*(?:collected|processed|used|shared|sold|retained|stored|deleted)\b|\b${POLICY_USE_DATA_ACTION_SOURCE}\b.{0,80}\bcookies?\b`,
  "i"
);
const KOREAN_POLICY_DATA_ACTION_PATTERN = /(?:수집|처리|이용|사용|제공|공유|판매|보유|저장|파기|삭제)(?:하|합|됩|되|했|할|해)/;
const KOREAN_POLICY_BARE_DATA_ACTION_PATTERN = /(?:수집|처리|이용|사용|제공|공유|판매|보유|저장|파기|삭제)/;
const KOREAN_POLICY_DATA_OBJECT_PATTERN = /(?:개인정보|개인\s*정보|아동.{0,12}정보|이름|이메일|전화번호|쿠키|위치|결제\s*정보)/;
const KOREAN_POLICY_CONTROLLER_PATTERN = /(?:회사|당사|서비스\s*제공자|운영자|개인정보처리자)/;

function policyEvidenceText(sentence) {
  return String(sentence || "").replace(
    POLICY_DOCUMENT_MARKER_GLOBAL_PATTERN,
    (marker) => " ".repeat(marker.length)
  );
}

function hasLeadingDocumentMarker(text, markerPattern) {
  const markerMatch = markerPattern.exec(text);
  if (!markerMatch) return false;
  return markerMatch.index <= Math.min(2_000, Math.floor(text.length * 0.4));
}

// A fetched page often names itself only in its <title>, so a title that
// names the document counts as a leading marker. It still needs the body's
// own evidence (data practices, rights, terms clauses) to be a policy.
function assessPolicyText(text, sentences, title = "") {
  const normalized = text.toLowerCase();
  const heading = String(title ?? "").slice(0, 300);
  const explicitPolicyMarker = POLICY_DOCUMENT_MARKER_PATTERN.test(normalized) || POLICY_DOCUMENT_MARKER_PATTERN.test(heading);
  const leadingPrivacyMarker = hasLeadingDocumentMarker(text, PRIVACY_DOCUMENT_MARKER_PATTERN) || PRIVACY_DOCUMENT_MARKER_PATTERN.test(heading);
  const leadingTermsMarker = hasLeadingDocumentMarker(text, TERMS_DOCUMENT_MARKER_PATTERN) || TERMS_DOCUMENT_MARKER_PATTERN.test(heading);
  const dataPractice = sentences.some((sentence) => {
    const evidenceText = policyEvidenceText(sentence);
    if (
      POLICY_EXPOSITORY_FRAME_PATTERN.test(evidenceText) ||
      POLICY_ACCOUNT_HELP_PATTERN.test(evidenceText)
    ) {
      return false;
    }
    return (
      POLICY_CONTROLLER_SPECIFIC_PRACTICE_PATTERN.test(evidenceText) ||
      (POLICY_CONTROLLER_GENERIC_PRACTICE_PATTERN.test(evidenceText) &&
        (leadingPrivacyMarker || POLICY_USER_NEXUS_PATTERN.test(evidenceText))) ||
      (leadingPrivacyMarker &&
        !POLICY_IMPERATIVE_DATA_ACTION_PATTERN.test(evidenceText) &&
        (POLICY_DIRECT_SPECIFIC_PRACTICE_PATTERN.test(evidenceText) ||
          POLICY_DIRECT_CONCRETE_PRACTICE_PATTERN.test(evidenceText))) ||
      (KOREAN_POLICY_DATA_OBJECT_PATTERN.test(evidenceText) &&
        ((KOREAN_POLICY_DATA_ACTION_PATTERN.test(evidenceText) &&
          (leadingPrivacyMarker || KOREAN_POLICY_CONTROLLER_PATTERN.test(evidenceText))) ||
          (leadingPrivacyMarker && KOREAN_POLICY_BARE_DATA_ACTION_PATTERN.test(evidenceText))))
    );
  });
  const englishPrivacyRightsPattern = /\b(?:right to (?:access|delete|erasure)|withdraw consent|retention period|retain(?:ed)? for|request (?:access(?: to)?|correction(?: of)?|deletion(?: of)?|erasure(?: of)?)|you (?:may|can) (?:access|correct|delete|erase))\b.{0,120}\b(?:personal|your|user|customer) (?:data|information)\b|\bdata subject\b/i;
  const koreanPrivacyRightsPattern = /정보주체|(?:동의\s*철회|열람|정정|보유\s*기간|파기).{0,120}(?:개인정보|개인\s*정보)|(?:개인정보|개인\s*정보).{0,120}(?:동의\s*철회|열람|정정|보유\s*기간|파기)/;
  const rightsOrRetention = sentences.some((sentence) => {
    const evidenceText = policyEvidenceText(sentence);
    if (POLICY_EXPOSITORY_FRAME_PATTERN.test(evidenceText)) return false;
    return (
      leadingPrivacyMarker &&
      (englishPrivacyRightsPattern.test(evidenceText) || koreanPrivacyRightsPattern.test(evidenceText))
    );
  });
  const termsEvidenceSentences = sentences
    .map(policyEvidenceText)
    .filter((sentence) => !POLICY_EXPOSITORY_FRAME_PATTERN.test(sentence));
  const prescriptiveArbitrationClause = termsEvidenceSentences.some((sentence) =>
    /\b(?:dispute|claim|controversy|party|parties|you|user).{0,100}(?:subject to|resolved by|requires?|must|shall|will).{0,80}binding arbitration\b|\bbinding arbitration\b.{0,80}(?:is required|shall|required|must|waive)/i.test(sentence)
  );
  const prescriptiveClassActionClause = termsEvidenceSentences.some((sentence) =>
    /\b(?:waive|waiver|may not bring|no)\b.{0,80}\bclass action\b/i.test(sentence)
  );
  const contextualLiabilityClause =
    termsEvidenceSentences.some((sentence) =>
      /limitation of liability|\bnot liable\b|\bdisclaim(?:er|s|ed|ing)?\b|책임\s*제한|면책|손해.{0,120}책임(?:을|이)?\s*(?:지지\s*않|없)/i.test(sentence)
    );
  const providerTerminationClause =
    termsEvidenceSentences.some((sentence) =>
      /\b(?:we|the company|our company|the provider|service provider)\b\s+(?:(?:may|can|will|shall|also)\s+){0,4}(?:suspend|terminate|close)\b.{0,80}\b(?:your )?account\b|\breserves? the right to\s+(?:suspend|terminate|close)\b.{0,80}\b(?:your )?account\b|(?:회사|서비스\s*제공자).{0,80}계정.{0,80}(?:해지|정지)/i.test(sentence)
    );
  const normalizedTermsEvidence = termsEvidenceSentences.join(" ").toLowerCase();
  const weakTermsSignalCount = [
    /\b(?:these terms|this agreement)\b.{0,100}\b(?:governed by|construed under|governing law)\b|준거법|관할\s*법원/i,
    /acceptable use.{0,100}(?:prohibit|must|may not|rules?)|금지\s*행위/i,
    /intellectual property.{0,100}(?:rights?|ownership|licen[cs]e|remain|belong)|지식재산권/i,
    /agree to (?:these|the) terms|agree to be bound|약관에\s*동의/i
  ].filter((pattern) => pattern.test(normalizedTermsEvidence)).length;
  const termsClause =
    leadingTermsMarker &&
    (prescriptiveArbitrationClause ||
      prescriptiveClassActionClause ||
      contextualLiabilityClause ||
      providerTerminationClause ||
      weakTermsSignalCount >= 2);
  const score = Math.min(
    1,
    // A footer link or title alone is not enough evidence that the supplied
    // body is itself a policy document.
    (explicitPolicyMarker ? 0.35 : 0) + (dataPractice ? 0.5 : 0) + (rightsOrRetention ? 0.25 : 0) + (termsClause ? 0.5 : 0)
  );

  return {
    score,
    likely: score >= 0.5 && (dataPractice || rightsOrRetention || termsClause)
  };
}

function includesCategoryExample(normalizedText, example) {
  return /[가-힣]/u.test(example)
    ? containsTerm(normalizedText, normalizeMatchTokens(example))
    : includesDataExample(normalizedText, example);
}

function findDataCategories(text) {
  const normalized = normalizeMatchTokens(text);
  return DATA_CATEGORIES.map((category) => ({
    category,
    matched: category.examples.filter((example) => includesCategoryExample(normalized, example))
  }))
    .filter(({ matched }) => matched.length > 0)
    .map(({ category, matched }) => ({
      id: category.id,
      label: dataCategoryLabel(category.id),
      matched: matched.slice(0, 4),
      sensitive: SENSITIVE_DATA_CATEGORY_IDS.has(category.id)
    }));
}

function policyDocumentKind(title, text) {
  const kind = detectDocumentKind({ title, text });
  // Anything not clearly terms is judged as a privacy policy.
  return kind === "terms" ? "terms" : "privacy";
}

// Terms of service are judged on their own scale (design §4); privacy
// policies by user-hostile data practices (§3). Data categories are listed
// for privacy policies only.
function judgePolicyText(kind, text) {
  if (kind === "terms") {
    const ruleSentences = termsRuleSentences(text);
    const risks = findTermsRisks(ruleSentences);
    return { dataCategories: [], risks, positives: findTermsPositives(ruleSentences, risks) };
  }
  const ruleSentences = policyRuleSentences(text);
  const risks = findPrivacyRisks(ruleSentences);
  return {
    dataCategories: findDataCategories(text),
    risks,
    positives: findPrivacyPositives(text, ruleSentences, risks)
  };
}

// `truncated` lets a caller that already cut the text to the limit (page
// reader, policy fetch) say so; the analyzer also checks its own input length.
export function analyzePolicy(inputText, { title = "", truncated: callerTruncated = false } = {}) {
  const rawText = String(inputText || "");
  const truncated = callerTruncated === true || rawText.length > MAX_POLICY_ANALYSIS_CHARS;
  const text = boundedPolicyText(rawText).trim();
  if (!text) {
    return {
      ok: false,
      status: "empty",
      score: null,
      level: "unknown",
      truncated,
      message: tA("finding.noPolicyText")
    };
  }

  const kind = policyDocumentKind(title, text);
  const sentences = getSentences(text);
  const policyAssessment = assessPolicyText(text, sentences, title);
  if (!policyAssessment.likely) {
    const message = tA("finding.notPolicyText");
    return {
      ok: false,
      status: "not_policy",
      kind,
      truncated,
      message,
      wordCount: text.split(/\s+/).filter(Boolean).length,
      score: null,
      level: "unknown",
      levelLabel: riskLevelLabel("unknown"),
      policyConfidence: policyAssessment.score,
      dataCategories: [],
      risks: [],
      positives: [],
      policySections: [],
      summary: message
    };
  }

  const policySections = extractPolicySections(text);
  const judged = judgePolicyText(kind, text);
  const { dataCategories, positives } = judged;
  const risks = judged.risks.sort((a, b) => riskRank(b.severity) - riskRank(a.severity));
  const level = levelFromRisks(risks);

  return {
    ok: true,
    status: "analyzed",
    kind,
    truncated,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    score: LEVEL_SCORES[level],
    level,
    levelLabel: riskLevelLabel(level),
    policyConfidence: policyAssessment.score,
    overallSeverity: level,
    dataCategories,
    risks,
    positives,
    policySections,
    summary: buildSummary(level, dataCategories, risks, positives, kind)
  };
}

export function extractPolicySections(inputText) {
  const text = boundedPolicyText(inputText).trim();
  if (!text) return [];

  const blocks = splitPolicyBlocks(text);
  return POLICY_SECTION_RULES.map((rule) => {
    const matches = blocks
      .map((block, index) => ({
        index,
        title: inferBlockTitle(block),
        text: block,
        score: scorePolicyBlock(block, rule)
      }))
      .filter((block) => block.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((block) => ({
        title: block.title || policySectionLabel(rule.id),
        excerpt: truncateText(block.text, 260)
      }));

    return {
      id: rule.id,
      label: policySectionLabel(rule.id),
      found: matches.length > 0,
      evidence: matches
    };
  });
}

export function analyzeNetworkActivity(policyText, requests, pageUrl, customVendorRules = []) {
  const normalizedRequests = Array.isArray(requests) ? requests : [];
  const pageHost = hostFromUrl(pageUrl);
  const safePolicyText = boundedPolicyText(policyText);
  const policy = safePolicyText.toLowerCase();
  const policyDomains = extractPolicyDomains(safePolicyText);
  const policySections = extractPolicySections(safePolicyText);
  const disclosedCategories = findDataCategories(sectionText(policySections, ["collected_data"]) || safePolicyText).map((category) => category.id);

  const uniqueHosts = uniqueBy(normalizedRequests.filter((request) => request.host), (request) => request.host);
  const thirdPartyRequests = uniqueHosts.filter((request) => isThirdPartyHost(pageHost, request.host));
  const thirdPartyRequestDetails = normalizedRequests.filter(
    (request) => request.host && isThirdPartyHost(pageHost, request.host)
  );
  const vendorSummary = classifyVendorRequests(
    preferredVendorRequests(thirdPartyRequestDetails, customVendorRules),
    policySections,
    customVendorRules
  );
  const trackerRequests = uniqueBy(
    normalizedRequests.filter((request) => request.host && isTrackerRequest(request)),
    (request) => request.host
  );
  const postedRequests = normalizedRequests.filter((request) => request.method === "POST" || request.method === "PUT" || request.method === "PATCH");
  const insecureRequests = uniqueBy(
    normalizedRequests.filter((request) => request.host && String(request.url || "").startsWith("http://")),
    (request) => request.host
  );
  const sensitiveFields = detectSensitiveFields(normalizedRequests);

  const findings = [];
  const undisclosedThirdParties = thirdPartyRequests
    .filter((request) => !isHostDisclosed(request.host, policyDomains, policy, customVendorRules))
    .slice(0, 8);

  if (undisclosedThirdParties.length > 0) {
    findings.push({
      id: "undisclosed_third_parties",
      severity: "high",
      title: sectionFindingTitle("undisclosed_third_parties_title"),
      detail: tA("findingTemplates.undisclosedThirdParties", [undisclosedThirdParties.map((request) => request.host).join(", ")]),
      advice: sectionFindingAdvice("undisclosed_third_parties")
    });
  }

  const vendorPolicyGaps = vendorSummary.filter((vendor) => vendor.missingPolicySections.length > 0 && vendor.category !== "cdn_security");
  if (vendorPolicyGaps.length > 0) {
    findings.push({
      id: "vendor_policy_section_gap",
      severity: vendorPolicyGaps.some((vendor) => ["advertising", "analytics", "payment"].includes(vendor.category)) ? "high" : "medium",
      title: sectionFindingTitle("vendor_policy_section_gap_title"),
      detail: vendorPolicyGaps
        .slice(0, 6)
        .map((vendor) => `${vendor.vendor}(${consentCategoryLabel(vendor.category)}): ${vendor.missingPolicySections.map(policySectionLabel).join(", ")}`)
        .join(" / "),
      advice: sectionFindingAdvice("vendor_policy_section_gap")
    });
  }

  if (trackerRequests.length > 0 && !hasPolicySection(policySections, "cookies_tracking") && !mentionsAdvertisingOrAnalytics(policy)) {
    findings.push({
      id: "tracker_without_disclosure",
      severity: "high",
      title: sectionFindingTitle("tracker_without_disclosure_title"),
      detail: tA("findingTemplates.trackerWithoutDisclosure", [trackerRequests.slice(0, 8).map((request) => request.host).join(", ")]),
      advice: sectionFindingAdvice("tracker_without_disclosure")
    });
  }

  const undisclosedFields = sensitiveFields.filter((field) => !disclosedCategories.includes(field.category));
  if (undisclosedFields.length > 0) {
    findings.push({
      id: "sensitive_fields_without_category",
      severity: "medium",
      title: sectionFindingTitle("sensitive_fields_without_category_title"),
      detail: tA("findingTemplates.sensitiveFieldsWithoutCategory", [
        `${undisclosedFields.map((field) => `${field.label}: ${field.keys.join(", ")}`).join(" / ")}`
      ]),
      advice: sectionFindingAdvice("sensitive_fields_without_category")
    });
  }

  const thirdPartyPosts = postedRequests.filter((request) => isThirdPartyHost(pageHost, request.host));
  if (thirdPartyPosts.length > 0) {
    findings.push({
      id: "third_party_post",
      severity: "medium",
      title: sectionFindingTitle("third_party_post_title"),
      detail: tA("findingTemplates.thirdPartyPost", [
        uniqueBy(thirdPartyPosts.filter((request) => request.host), (request) => request.host)
          .slice(0, 8)
          .map((request) => request.host)
          .join(", ")
      ]),
      advice: sectionFindingAdvice("third_party_post")
    });
  }

  if (insecureRequests.length > 0) {
    findings.push({
      id: "insecure_http",
      severity: "high",
      title: sectionFindingTitle("insecure_http_title"),
      detail: tA("findingTemplates.insecureHttp", [`${insecureRequests.slice(0, 6).map((request) => request.host).join(", ")}`]),
      advice: sectionFindingAdvice("insecure_http")
    });
  }

  return {
    requestCount: normalizedRequests.length,
    thirdPartyHosts: thirdPartyRequests.map((request) => request.host),
    trackerHosts: trackerRequests.map((request) => request.host),
    vendorSummary,
    sensitiveFields,
    findings: findings.sort((a, b) => {
      const order = { high: 0, medium: 1, low: 2 };
      return order[a.severity] - order[b.severity];
    })
  };
}

export function analyzeFormFields(policyText, fields) {
  const normalizedFields = Array.isArray(fields) ? fields : [];
  const safePolicyText = boundedPolicyText(policyText);
  const policySections = extractPolicySections(safePolicyText);
  const disclosedCategories = findDataCategories(sectionText(policySections, ["collected_data"]) || safePolicyText).map((category) => category.id);
  const classifiedFields = normalizedFields
    .map((field) => ({
      ...field,
      descriptor: getFieldDescriptor(field),
      category: classifyField(field)
    }))
    .filter((field) => field.category);
  const categories = SENSITIVE_FIELD_RULES.map((rule) => {
    const matches = classifiedFields.filter((field) => field.category === rule.category);
    return {
      id: rule.category,
      label: sensitiveFieldLabel(rule.category),
      fields: matches.map((field) => ({
        name: field.name || field.id || field.autocomplete || field.placeholder || field.label || field.type,
        descriptor: field.descriptor,
        required: field.required
      }))
    };
  }).filter((category) => category.fields.length > 0);

  const undisclosed = categories.filter((category) => !disclosedCategories.includes(category.id));
  const findings = [];

  if (undisclosed.length > 0) {
    findings.push({
      id: "form_fields_without_policy_category",
      severity: "high",
      title: sectionFindingTitle("form_fields_without_policy_category_title"),
      detail: undisclosed
        .map((category) => `${category.label}: ${category.fields.slice(0, 5).map((field) => field.name).join(", ")}`)
        .join(" / "),
      advice: sectionFindingAdvice("form_fields_without_policy_category")
    });
  }

  const sensitiveRequired = categories
    .flatMap((category) => category.fields.map((field) => ({ ...field, label: category.label })))
    .filter((field) => field.required);
  if (sensitiveRequired.length >= 4) {
    findings.push({
      id: "many_required_sensitive_fields",
      severity: "medium",
      title: sectionFindingTitle("many_required_sensitive_fields_title"),
      detail: tA("findingTemplates.sensitiveFieldsWithoutCategory", [
        `${sensitiveRequired.slice(0, 8).map((field) => `${field.label}: ${field.name}`).join(", ")}`
      ]),
      advice: sectionFindingAdvice("many_required_sensitive_fields")
    });
  }

  return {
    fieldCount: normalizedFields.length,
    sensitiveFieldCount: classifiedFields.length,
    categories,
    findings
  };
}

export function analyzeClientStorage(policyText, storage = {}, cookies = [], pageUrl = "") {
  const safePolicyText = boundedPolicyText(policyText);
  const policy = safePolicyText.toLowerCase();
  const policySections = extractPolicySections(safePolicyText);
  const pageHost = hostFromUrl(pageUrl);
  const storageKeys = [...(storage.localStorageKeys || []), ...(storage.sessionStorageKeys || [])];
  const classifiedStorage = classifyKeys(storageKeys);
  const activeCookies = (Array.isArray(cookies) ? cookies : []).filter((cookie) => !cookie.removed);
  const thirdPartyCookies = activeCookies.filter((cookie) => {
    const domain = (cookie.domain || "").replace(/^\./, "");
    return pageHost && domain && isThirdPartyHost(pageHost, domain);
  });
  const trackingCookies = activeCookies.filter((cookie) => isTrackingCookieName(cookie.name));
  const weakCookies = activeCookies.filter((cookie) => !cookie.secure || cookie.sameSite === "no_restriction");
  const findings = [];

  if (classifiedStorage.length > 0 && !hasPolicySection(policySections, "cookies_tracking") && !mentionsClientStorage(policy)) {
    findings.push({
      id: "storage_without_disclosure",
      severity: "medium",
      title: sectionFindingTitle("storage_without_disclosure_title"),
      detail: tA("findingTemplates.storageWithoutDisclosure", [
        `${classifiedStorage.map((item) => `${item.label}: ${item.keys.join(", ")}`).join(" / ")}`
      ]),
      advice: sectionFindingAdvice("storage_without_disclosure")
    });
  }

  if (trackingCookies.length > 0 && !hasPolicySection(policySections, "cookies_tracking") && !mentionsAdvertisingOrAnalytics(policy)) {
    findings.push({
      id: "tracking_cookie_without_disclosure",
      severity: "high",
      title: sectionFindingTitle("tracking_cookie_without_disclosure_title"),
      detail: tA("findingTemplates.trackingCookiesWithoutDisclosure", [
        `${trackingCookies.slice(0, 8).map((cookie) => `${cookie.name} (${cookie.domain})`).join(", ")}`
      ]),
      advice: sectionFindingAdvice("tracking_cookie_without_disclosure")
    });
  }

  if (thirdPartyCookies.length > 0 && !/third parties?|제3자|처리위탁|수탁|광고|분석/.test(policy)) {
    findings.push({
      id: "third_party_cookie_without_disclosure",
      severity: "medium",
      title: sectionFindingTitle("third_party_cookie_without_disclosure_title"),
      detail: tA("findingTemplates.thirdPartyCookiesWithoutDisclosure", [
        `${thirdPartyCookies.slice(0, 8).map((cookie) => `${cookie.name} (${cookie.domain})`).join(", ")}`
      ]),
      advice: sectionFindingAdvice("third_party_cookie_without_disclosure")
    });
  }

  if (weakCookies.length > 0) {
    findings.push({
      id: "weak_cookie_security",
      severity: "medium",
      title: sectionFindingTitle("weak_cookie_security_title"),
      detail: tA("findingTemplates.weakCookieSecurity", [`${weakCookies.slice(0, 8).map((cookie) => cookie.name).join(", ")}`]),
      advice: sectionFindingAdvice("weak_cookie_security")
    });
  }

  return {
    localStorageKeyCount: storage.localStorageKeys?.length || 0,
    sessionStorageKeyCount: storage.sessionStorageKeys?.length || 0,
    cookieCount: activeCookies.length,
    thirdPartyCookieCount: thirdPartyCookies.length,
    classifiedStorage,
    findings: findings.sort((a, b) => {
      const order = { high: 0, medium: 1, low: 2 };
      return order[a.severity] - order[b.severity];
    })
  };
}

export function analyzeConsentCompliance(consent = {}, requests = [], cookies = []) {
  const containers = Array.isArray(consent.containers)
    ? consent.containers.slice(0, 8).filter((container) => container && typeof container === "object")
    : [];
  const consentDetected = Boolean(consent.detected || containers.length > 0 || consent.detectedAt);
  const visibleChoiceKinds = containers
    .flatMap((container) => (Array.isArray(container.buttons) ? container.buttons.slice(0, 32) : []))
    .map(classifyConsentChoice);
  const rejectAvailable = visibleChoiceKinds.includes("necessary_only");
  const acceptAvailable = visibleChoiceKinds.includes("accept_all");
  const preferenceAvailable = visibleChoiceKinds.some((kind) => ["preferences", "save_choices"].includes(kind));
  const trackingRequests = (Array.isArray(requests) ? requests : []).filter(isTrackerRequest);
  const trackingCookies = (Array.isArray(cookies) ? cookies : []).filter(
    (cookie) =>
      isTrackingCookieName(cookie.name) &&
      (!cookie.removed || Boolean(causallyTrustedCookieSetTimestamps(cookie)))
  );
  const timeline = resolveConsentTimeline(consent);
  const requestTiming = classifyEventsAroundBoundary(trackingRequests, timeline);
  const cookieTiming = classifyCookieEvidenceAroundBoundary(trackingCookies, timeline);
  const observedTrackingRequests = [...requestTiming.before, ...requestTiming.after, ...requestTiming.unknown];
  const observedTrackingCookies = cookieTiming.observed;
  const potentiallyPreChoiceRequests = timeline.boundaryAt
    ? requestTiming.before
    : observedTrackingRequests;
  const potentiallyPreChoiceCookies = timeline.boundaryAt
    ? cookieTiming.before
    : observedTrackingCookies;
  const consentCategories = detectConsentCategories(containers);
  const choiceAnalyses = buildConsentChoiceAnalyses(
    containers,
    consentCategories,
    potentiallyPreChoiceRequests,
    potentiallyPreChoiceCookies
  );
  const choiceToggles = Array.isArray(consent.choice?.toggles) ? consent.choice.toggles.slice(0, 40) : [];
  const disabledTrackingToggles = uniqueBy(
    [...containers.flatMap((container) => (Array.isArray(container.toggles) ? container.toggles.slice(0, 40) : [])), ...choiceToggles].filter((toggle) => {
      if (!toggle || typeof toggle !== "object") return false;
      const descriptor = `${toggle.label || ""} ${toggle.name || ""} ${toggle.id || ""}`.toLowerCase();
      return !toggle.checked && /analytics|advertising|ads|marketing|tracking|광고|분석|마케팅|추적/.test(descriptor);
    }),
    (toggle) => `${toggle.label || ""}:${toggle.name || ""}:${toggle.id || ""}`.toLowerCase()
  );
  const findings = [];

  if ((observedTrackingRequests.length > 0 || observedTrackingCookies.length > 0) && !consentDetected) {
    findings.push({
      id: "tracking_without_visible_consent",
      severity: timeline.observationStartedAt ? "high" : "medium",
      confidence: timeline.observationStartedAt ? "medium" : "low",
      title: sectionFindingTitle("tracking_without_visible_consent_title"),
      detail: tA("findingTemplates.trackingWithoutVisibleConsent", [observedTrackingRequests.length, observedTrackingCookies.length]),
      advice: sectionFindingAdvice("tracking_without_visible_consent")
    });
  }

  const definitePreChoiceCount = requestTiming.before.length + cookieTiming.before.length;
  const unknownTimingCount = requestTiming.unknown.length + cookieTiming.unknown.length;
  const trackingObserved = observedTrackingRequests.length > 0 || observedTrackingCookies.length > 0;

  if (consentDetected && timeline.boundaryAt && definitePreChoiceCount > 0) {
    findings.push({
      id: "tracking_before_clear_choice",
      severity: "high",
      title: sectionFindingTitle("tracking_before_clear_choice_title"),
      detail: tA("findingTemplates.trackingBeforeClearChoice", [requestTiming.before.length, cookieTiming.before.length]),
      advice: sectionFindingAdvice("tracking_before_clear_choice")
    });
  } else if (consentDetected && trackingObserved && (!timeline.boundaryAt || unknownTimingCount > 0)) {
    findings.push({
      id: "tracking_before_clear_choice",
      severity: "medium",
      confidence: "low",
      title: sectionFindingTitle("tracking_before_clear_choice_title"),
      detail: tA("findingTemplates.trackingTimingUnknown", [observedTrackingRequests.length, observedTrackingCookies.length]),
      advice: sectionFindingAdvice("tracking_before_clear_choice")
    });
  }

  if (consentDetected && acceptAvailable && !rejectAvailable && !preferenceAvailable) {
    findings.push({
      id: "consent_no_reject_option",
      severity: "medium",
      title: sectionFindingTitle("consent_no_reject_option_title"),
      detail: tA("findingTemplates.consentNoRejectOption"),
      advice: sectionFindingAdvice("consent_no_reject_option")
    });
  }

  if (consentDetected && acceptAvailable && !rejectAvailable && preferenceAvailable) {
    findings.push({
      id: "reject_hidden_in_preferences",
      severity: "medium",
      title: sectionFindingTitle("reject_hidden_in_preferences_title"),
      detail: tA("findingTemplates.consentRejectHidden"),
      advice: sectionFindingAdvice("reject_hidden_in_preferences")
    });
  }

  const definitePostChoiceCount = requestTiming.after.length + cookieTiming.after.length;
  const rejectedTracking = ["reject_all", "necessary_only"].includes(timeline.choiceKind);
  const acceptedAllTracking = timeline.choiceKind === "accept_all";
  if (rejectedTracking && timeline.boundaryAt && definitePostChoiceCount > 0) {
    findings.push({
      id: "tracking_after_rejection",
      severity: "high",
      confidence: "high",
      title: sectionFindingTitle("tracking_after_rejection_title"),
      detail: tA("findingTemplates.trackingAfterRejection", [requestTiming.after.length, cookieTiming.after.length]),
      advice: sectionFindingAdvice("tracking_after_rejection")
    });
  } else if (rejectedTracking && trackingObserved && unknownTimingCount > 0) {
    findings.push({
      id: "tracking_after_rejection",
      severity: "medium",
      confidence: "low",
      title: sectionFindingTitle("tracking_after_rejection_title"),
      detail: tA("findingTemplates.trackingAfterRejectionTimingUnknown", [requestTiming.unknown.length, cookieTiming.unknown.length]),
      advice: sectionFindingAdvice("tracking_after_rejection")
    });
  }

  if (!rejectedTracking && !acceptedAllTracking && disabledTrackingToggles.length > 0 && timeline.boundaryAt && definitePostChoiceCount > 0) {
    findings.push({
      id: "tracking_despite_disabled_toggle",
      severity: "high",
      title: sectionFindingTitle("tracking_despite_disabled_toggle_title"),
      detail: tA("findingTemplates.trackingDespiteDisabledToggle", [disabledTrackingToggles.length]),
      advice: sectionFindingAdvice("tracking_despite_disabled_toggle")
    });
  } else if (
    !rejectedTracking &&
    !acceptedAllTracking &&
    disabledTrackingToggles.length > 0 &&
    trackingObserved &&
    (!timeline.boundaryAt || unknownTimingCount > 0)
  ) {
    findings.push({
      id: "tracking_despite_disabled_toggle",
      severity: "medium",
      confidence: "low",
      title: sectionFindingTitle("tracking_despite_disabled_toggle_title"),
      detail: tA("findingTemplates.trackingDisabledTimingUnknown", [disabledTrackingToggles.length]),
      advice: sectionFindingAdvice("tracking_despite_disabled_toggle")
    });
  }

  return {
    detected: consentDetected,
    bannerCount: containers.length,
    rejectAvailable,
    acceptAvailable,
    preferenceAvailable,
    consentCategories,
    choiceAnalyses,
    trackingRequestCount: observedTrackingRequests.length,
    trackingCookieCount: observedTrackingCookies.length,
    preChoiceTrackingRequestCount: requestTiming.before.length,
    preChoiceTrackingCookieCount: cookieTiming.before.length,
    postChoiceTrackingRequestCount: requestTiming.after.length,
    postChoiceTrackingCookieCount: cookieTiming.after.length,
    unclassifiedTrackingRequestCount: requestTiming.unknown.length,
    unclassifiedTrackingCookieCount: cookieTiming.unknown.length,
    ignoredPreObservationTrackingRequestCount: requestTiming.outside.length,
    ignoredPreObservationTrackingCookieCount: cookieTiming.outside.length,
    timing: timeline,
    choiceKind: timeline.choiceKind,
    disabledTrackingToggleCount: disabledTrackingToggles.length,
    findings: findings.sort((a, b) => {
      const order = { high: 0, medium: 1, low: 2 };
      return order[a.severity] - order[b.severity];
    })
  };
}

function resolveConsentTimeline(consent) {
  const observationStartedAt = firstTimestamp(
    consent.observationStartedAt,
    consent.startedAt,
    consent.pageLoadedAt,
    consent.observation?.startedAt
  );
  const choiceAt = firstTimestamp(
    consent.choice?.at,
    consent.choice?.timeStamp,
    consent.choiceAt,
    consent.choiceTimestamp,
    consent.lastChoiceAt
  );
  const choiceKind = normalizeConsentChoiceKind(consent.choice?.kind) || normalizeConsentChoiceKind(consent.choiceKind);
  const snapshotAt = firstTimestamp(
    consent.snapshotAt,
    consent.snapshotCreatedAt,
    consent.baselineAt,
    consent.snapshot?.createdAt
  );
  const detectedAt = firstTimestamp(consent.detectedAt, consent.uiDetectedAt, consent.observation?.consentDetectedAt);
  // A user-created observation snapshot is useful for delta analysis, but it
  // does not prove that a consent choice happened at that time.
  const boundaryAt = choiceAt || null;

  return {
    observationStartedAt,
    detectedAt,
    choiceAt,
    choiceKind,
    snapshotAt,
    boundaryAt,
    boundaryType: choiceAt ? "choice" : "none",
    ambiguityWindowMs: CONSENT_BOUNDARY_AMBIGUITY_MS,
    confidence: boundaryAt ? "high" : "low"
  };
}

function normalizeConsentChoiceKind(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["reject_all", "necessary_only"].includes(normalized)) return normalized;
  if (normalized === "accept_all") return normalized;
  if (["save_preferences", "save_choices"].includes(normalized)) return "save_preferences";
  return null;
}

function firstTimestamp(...values) {
  for (const value of values) {
    if (Number.isFinite(value) && value > 0) return Number(value);
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function classifyEventsAroundBoundary(events, timeline, timestampReader = eventTimestamp) {
  const before = [];
  const after = [];
  const unknown = [];
  const outside = [];

  for (const event of events) {
    const timeStamp = timestampReader(event);
    const bucket = eventTimingBucket(timeStamp, timeline);
    ({ before, after, unknown, outside })[bucket].push(event);
  }

  return { before, after, unknown, outside };
}

function eventTimestamp(event) {
  return firstTimestamp(event?.timeStamp, event?.timestamp, event?.createdAt, event?.observedAt);
}

function eventTimingBucket(timeStamp, timeline) {
  if (!timeStamp) return "unknown";
  if (timeline.observationStartedAt && timeStamp < timeline.observationStartedAt) return "outside";
  if (!timeline.boundaryAt) return "unknown";
  if (Math.abs(timeStamp - timeline.boundaryAt) <= CONSENT_BOUNDARY_AMBIGUITY_MS) {
    return "unknown";
  }
  return timeStamp < timeline.boundaryAt ? "before" : "after";
}

function causallyTrustedCookieSetTimestamps(cookie) {
  if (cookie?.timingConfidence !== "observed") return null;
  const topLevelSite = cookie?.partitionKey?.topLevelSite;
  try {
    const parsed = new URL(String(topLevelSite || ""));
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== topLevelSite) return null;
  } catch {
    return null;
  }
  const explicitFirst = firstTimestamp(cookie?.firstSetObservedAt);
  const legacyFirst = firstTimestamp(
    cookie?.firstObservedAt,
    cookie?.timeStamp,
    cookie?.observedAt
  );
  const deletedAt = firstTimestamp(cookie?.deletedAt);
  if (!explicitFirst && cookie?.removed && legacyFirst && legacyFirst === deletedAt) {
    return null;
  }
  const first = explicitFirst || legacyFirst;
  if (!first) return null;
  const explicitLast = firstTimestamp(cookie?.lastSetObservedAt);
  const legacyLast = firstTimestamp(cookie?.lastObservedAt);
  // Legacy tombstones could have copied deletedAt into lastObservedAt. Only
  // explicit set/update evidence may prove post-choice tracking.
  const safeLegacyLast =
    !explicitLast &&
    legacyLast &&
    cookie?.removed &&
    deletedAt === legacyLast
      ? null
      : legacyLast;
  return {
    first,
    last: Math.max(first, explicitLast || safeLegacyLast || first)
  };
}

function classifyCookieEvidenceAroundBoundary(cookies, timeline) {
  const bucketIndexes = {
    before: new Set(),
    after: new Set(),
    unknown: new Set(),
    outside: new Set()
  };
  cookies.forEach((cookie, index) => {
    const evidence = causallyTrustedCookieSetTimestamps(cookie);
    const timestamps = evidence
      ? Array.from(new Set([evidence.first, evidence.last]))
      : [null];
    for (const timeStamp of timestamps) {
      bucketIndexes[eventTimingBucket(timeStamp, timeline)].add(index);
    }
  });
  const asCookies = (indexes) => Array.from(indexes, (index) => cookies[index]);
  const before = asCookies(bucketIndexes.before);
  const after = asCookies(bucketIndexes.after);
  const unknown = asCookies(bucketIndexes.unknown);
  const outside = asCookies(bucketIndexes.outside);
  const observedIndexes = new Set([
    ...bucketIndexes.before,
    ...bucketIndexes.after,
    ...bucketIndexes.unknown
  ]);
  return {
    before,
    after,
    unknown,
    outside,
    observed: asCookies(observedIndexes)
  };
}

function causallyTrustedCookieLatestSetTimestamp(cookie) {
  return causallyTrustedCookieSetTimestamps(cookie)?.last || null;
}

export function analyzeObservationDelta(snapshot = null, requests = [], cookies = []) {
  if (!snapshot?.createdAt) {
    return {
      hasSnapshot: false,
      findings: []
    };
  }

  const laterRequests = (Array.isArray(requests) ? requests : []).filter((request) => request.timeStamp > snapshot.createdAt);
  const laterCookies = (Array.isArray(cookies) ? cookies : []).filter(
    (cookie) => causallyTrustedCookieLatestSetTimestamp(cookie) > snapshot.createdAt
  );
  const newTrackingRequests = laterRequests.filter(isTrackerRequest);
  const newTrackingCookies = laterCookies.filter((cookie) => isTrackingCookieName(cookie.name));
  const newPosts = laterRequests.filter((request) => ["POST", "PUT", "PATCH"].includes(request.method) && request.host);
  const findings = [];

  if (newTrackingRequests.length > 0 || newTrackingCookies.length > 0) {
    findings.push({
      id: "tracking_after_snapshot",
      severity: "high",
      title: sectionFindingTitle("tracking_after_snapshot_title"),
      detail: tA("findingTemplates.trackingAfterSnapshot", [newTrackingRequests.length, newTrackingCookies.length]),
      advice: sectionFindingAdvice("tracking_after_snapshot")
    });
  }

  if (newPosts.length > 0) {
    findings.push({
      id: "write_request_after_snapshot",
      severity: "medium",
      title: sectionFindingTitle("write_request_after_snapshot_title"),
      detail: tA("findingTemplates.writeRequestAfterSnapshot", [newPosts.slice(0, 8).map((request) => request.host).join(", ")]),
      advice: sectionFindingAdvice("write_request_after_snapshot")
    });
  }

  return {
    hasSnapshot: true,
    // The renderer names the baseline with t(snapshotLabelKey); stored text
    // would replay the language it was saved in.
    snapshotLabelKey: typeof snapshot.labelKey === "string" ? snapshot.labelKey : "",
    snapshotCreatedAt: snapshot.createdAt,
    requestDelta: Math.max(0, (Array.isArray(requests) ? requests.length : 0) - (snapshot.requestCount || 0)),
    cookieDelta: Math.max(
      0,
      (Array.isArray(cookies) ? cookies.filter((cookie) => !cookie.removed).length : 0) -
        (snapshot.cookieCount || 0)
    ),
    trackingRequestDelta: newTrackingRequests.length,
    trackingCookieDelta: newTrackingCookies.length,
    findings
  };
}

export function detectJurisdiction(signals = {}) {
  const countryCode = (signals.countryCode || signals.ipCountryCode || "").toUpperCase();
  const languageSignals = [signals.language, ...(signals.languages || [])].filter(Boolean).map((value) => value.toLowerCase());
  const timeZone = (signals.timeZone || "").toLowerCase();
  const host = (signals.host || hostFromUrl(signals.url || "") || "").toLowerCase();

  if (EU_COUNTRY_CODES.has(countryCode)) {
    return {
      code: "GDPR",
      label: jurisdictionLabel("GDPR"),
      confidence: "medium",
      basis: jurisdictionBasisLabel("ip")
    };
  }

  if (countryCode === "KR") {
    return {
      code: "KR",
      label: jurisdictionLabel("KR"),
      confidence: "medium",
      basis: jurisdictionBasisLabel("ip")
    };
  }

  if (countryCode === "US") {
    return {
      code: "US",
      label: jurisdictionLabel("US"),
      confidence: "medium",
      basis: jurisdictionBasisLabel("ip")
    };
  }

  // A known non-KR/US/EU IP country is stronger than browser locale hints and
  // must not be silently reinterpreted as one of those jurisdictions.
  if (countryCode) return generalJurisdiction();

  const scores = { KR: 0, GDPR: 0, US: 0 };
  const hostSignals = {
    KR: host.endsWith(".kr"),
    GDPR: isEuSignal([], "", host),
    US: host.endsWith(".us")
  };
  const languageMatches = {
    KR: languageSignals.some((language) => language === "ko" || language.startsWith("ko-")),
    GDPR: isEuSignal(languageSignals, "", ""),
    US: languageSignals.some((language) => language === "en-us")
  };
  const timeZoneMatches = {
    KR: timeZone === "asia/seoul",
    GDPR: isEuEeaTimeZone(timeZone),
    US: isUsTimeZone(timeZone)
  };

  for (const code of Object.keys(scores)) {
    if (hostSignals[code]) scores[code] += 3;
    if (languageMatches[code]) scores[code] += 1;
    if (timeZoneMatches[code]) scores[code] += 1;
  }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [winner, winnerScore] = ranked[0];
  const runnerUpScore = ranked[1][1];
  if (winnerScore === 0 || winnerScore === runnerUpScore) return generalJurisdiction();

  const basisKey = winner === "KR" ? "krSignal" : winner === "GDPR" ? "euSignal" : "usSignal";
  return {
    code: winner,
    label: jurisdictionLabel(winner),
    confidence: winnerScore >= 3 ? "medium" : "low",
    basis: jurisdictionBasisLabel(basisKey)
  };

  function generalJurisdiction() {
    return {
      code: "GENERAL",
      label: jurisdictionLabel("GENERAL"),
      confidence: "low",
      basis: jurisdictionBasisLabel("uncertain")
    };
  }
}

export function analyzeJurisdictionCompliance(policyText, context = {}) {
  const jurisdiction = context.jurisdiction || detectJurisdiction(context.signals || {});
  const safePolicyText = boundedPolicyText(policyText);
  const policySections = extractPolicySections(safePolicyText);
  const observed = context.observed || {};
  const findings = [];

  if (jurisdiction.code === "KR") {
    findings.push(...analyzeKoreanPolicyRequirements(policySections, observed));
  } else if (jurisdiction.code === "US") {
    findings.push(...analyzeUsPolicyRequirements(policySections, observed, safePolicyText));
  } else if (jurisdiction.code === "GDPR") {
    findings.push(...analyzeGdprPolicyRequirements(policySections, observed, safePolicyText));
  } else {
    findings.push({
      id: "jurisdiction_uncertain",
      severity: "low",
      title: sectionFindingTitle("jurisdiction_uncertain_title"),
      detail: sectionFindingDetail("jurisdiction_uncertain"),
      advice: sectionFindingAdvice("jurisdiction_uncertain")
    });
  }

  return {
    jurisdiction,
    findings: findings.sort((a, b) => {
      const order = { high: 0, medium: 1, low: 2 };
      return order[a.severity] - order[b.severity];
    })
  };
}

export function analyzeBehaviorPolicyAlignment(policyText, observed = {}) {
  const policySections = extractPolicySections(boundedPolicyText(policyText));
  const vendorChecks = (observed.vendorSummary || [])
    .filter((vendor) => vendor.category !== "cdn_security")
    .map((vendor) => {
      const reasonsText = tA("alignmentReasons.vendor")
        .replace("${vendor}", vendor.vendor)
        .replace("${category}", consentCategoryLabel(vendor.category))
        .replace("${sections}", vendor.expectedPolicySections.map(sectionLabel).join(", "));
      return {
        id: `vendor_${vendor.category}_${vendor.host}`,
        label: `${vendor.vendor} (${consentCategoryLabel(vendor.category)})`,
        applicable: true,
        aligned: vendor.missingPolicySections.length === 0,
        reason: reasonsText
      };
    });
  const checks = [
    {
      id: "collected_data",
      label: alignmentLabel("collectedData"),
      applicable: observed.hasFormData || observed.hasSensitiveData,
      aligned: hasPolicySection(policySections, "collected_data"),
      reason: alignmentReason("collectedData")
    },
    {
      id: "tracking",
      label: alignmentLabel("tracking"),
      applicable: observed.hasTracking,
      aligned: hasPolicySection(policySections, "cookies_tracking"),
      reason: alignmentReason("tracking")
    },
    {
      id: "third_party",
      label: alignmentLabel("thirdParty"),
      applicable: observed.hasThirdParty,
      aligned: hasAnyPolicySection(policySections, ["third_party", "processors"]),
      reason: alignmentReason("thirdParty")
    },
    {
      id: "retention",
      label: alignmentLabel("retention"),
      applicable: observed.hasFormData || observed.hasStorage,
      aligned: hasPolicySection(policySections, "retention"),
      reason: alignmentReason("retention")
    },
    {
      id: "security",
      label: alignmentLabel("security"),
      applicable: observed.hasSensitiveData || observed.hasAuthStorage,
      aligned: hasPolicySection(policySections, "security"),
      reason: alignmentReason("security")
    },
    {
      id: "overseas_transfer",
      label: alignmentLabel("overseasTransfer"),
      applicable: observed.hasOverseasTransfer,
      aligned: hasPolicySection(policySections, "overseas_transfer"),
      reason: alignmentReason("overseasTransfer")
    },
    ...vendorChecks
  ];
  const applicableChecks = checks.filter((check) => check.applicable);
  const alignedCount = applicableChecks.filter((check) => check.aligned).length;
  const score = applicableChecks.length === 0 ? 100 : Math.round((alignedCount / applicableChecks.length) * 100);
  const findings = applicableChecks
    .filter((check) => !check.aligned)
    .map((check) => {
      const titleId = check.id.startsWith("vendor_")
        ? "vendor_policy_section_gap_title"
        : check.id === "collected_data"
          ? "alignment_missing_collect_title"
          : `alignment_missing_${check.id}_title`;
      return {
        id: `alignment_missing_${check.id}`,
        severity: check.id === "tracking" || check.id === "collected_data" ? "high" : "medium",
        title: sectionFindingTitle(titleId),
        detail: check.reason,
        advice: sectionFindingAdvice("alignment_generic")
      };
    });

  const level = score >= 80 ? "aligned" : score >= 50 ? "partial" : "misaligned";
  return {
    score,
    level,
    levelLabel: tA(`alignmentLevels.${level}`),
    checks: applicableChecks,
    findings
  };
}

function analyzeGdprPolicyRequirements(policySections, observed, policyText) {
  const findings = [];
  const policy = policyText.toLowerCase();
  const missingCore = ["collected_data", "purpose", "legal_basis", "retention", "user_rights", "security"].filter(
    (sectionId) => !hasPolicySection(policySections, sectionId)
  );

  if (missingCore.length > 0) {
    findings.push({
      id: "gdpr_missing_core_information",
      severity: "high",
      title: sectionFindingTitle("gdpr_missing_core_information_title"),
      detail: missingCore.map((sectionId) => sectionLabel(sectionId)).join(", "),
      advice: sectionFindingAdvice("gdpr_missing_core_information")
    });
  }

  if (observed.hasTracking && !hasPolicySection(policySections, "cookies_tracking")) {
    findings.push({
      id: "gdpr_tracking_without_specific_consent_notice",
      severity: "high",
      title: sectionFindingTitle("gdpr_tracking_without_specific_consent_notice_title"),
      detail: sectionFindingDetail("gdpr_tracking_without_specific_consent_notice"),
      advice: sectionFindingAdvice("gdpr_tracking_without_specific_consent_notice")
    });
  }

  if (observed.hasOverseasTransfer && !hasPolicySection(policySections, "overseas_transfer")) {
    findings.push({
      id: "gdpr_transfer_without_safeguards_notice",
      severity: "high",
      title: sectionFindingTitle("gdpr_transfer_without_safeguards_notice_title"),
      detail: sectionFindingDetail("gdpr_transfer_without_safeguards_notice"),
      advice: sectionFindingAdvice("gdpr_transfer_without_safeguards_notice")
    });
  }

  if (observed.hasSensitiveData && !/special categor|sensitive|biometric|genetic|health|racial|ethnic|political|religious|민감|생체|건강/.test(policy)) {
    findings.push({
      id: "gdpr_special_category_without_notice",
      severity: "high",
      title: sectionFindingTitle("gdpr_special_category_without_notice_title"),
      detail: sectionFindingDetail("gdpr_special_category_without_notice"),
      advice: sectionFindingAdvice("gdpr_special_category_without_notice")
    });
  }

  if (observed.hasProfiling && !hasPolicySection(policySections, "automated_decision")) {
    findings.push({
      id: "gdpr_profiling_without_notice",
      severity: "medium",
      title: sectionFindingTitle("gdpr_profiling_without_notice_title"),
      detail: sectionFindingDetail("gdpr_profiling_without_notice"),
      advice: sectionFindingAdvice("gdpr_profiling_without_notice")
    });
  }

  return findings;
}

function analyzeKoreanPolicyRequirements(policySections, observed) {
  const findings = [];
  const missingCore = ["collected_data", "purpose", "retention", "user_rights", "security"].filter(
    (sectionId) => !hasPolicySection(policySections, sectionId)
  );

  if (missingCore.length > 0) {
    findings.push({
      id: "kr_missing_core_policy_sections",
      severity: "high",
      title: sectionFindingTitle("kr_missing_core_policy_sections_title"),
      detail: sectionFindingDetail("kr_missing_core_policy_sections"),
      advice: sectionFindingAdvice("kr_missing_core_policy_sections")
    });
  }

  if (observed.hasThirdParty && !hasAnyPolicySection(policySections, ["third_party", "processors"])) {
    findings.push({
      id: "kr_third_party_without_disclosure",
      severity: "high",
      title: sectionFindingTitle("kr_third_party_without_disclosure_title"),
      detail: sectionFindingDetail("kr_third_party_without_disclosure"),
      advice: sectionFindingAdvice("kr_third_party_without_disclosure")
    });
  }

  if (observed.hasTracking && !hasPolicySection(policySections, "cookies_tracking")) {
    findings.push({
      id: "kr_tracking_without_cookie_section",
      severity: "medium",
      title: sectionFindingTitle("kr_tracking_without_cookie_section_title"),
      detail: sectionFindingDetail("kr_tracking_without_cookie_section"),
      advice: sectionFindingAdvice("kr_tracking_without_cookie_section")
    });
  }

  if (observed.hasOverseasTransfer && !hasPolicySection(policySections, "overseas_transfer")) {
    findings.push({
      id: "kr_overseas_transfer_without_disclosure",
      severity: "medium",
      title: sectionFindingTitle("kr_overseas_transfer_without_disclosure_title"),
      detail: sectionFindingDetail("kr_overseas_transfer_without_disclosure"),
      advice: sectionFindingAdvice("kr_overseas_transfer_without_disclosure")
    });
  }

  return findings;
}

function analyzeUsPolicyRequirements(policySections, observed, policyText) {
  const findings = [];
  const policy = policyText.toLowerCase();
  const missingTransparency = ["collected_data", "purpose", "third_party", "user_rights"].filter(
    (sectionId) => !hasPolicySection(policySections, sectionId)
  );

  if (missingTransparency.length > 0) {
    findings.push({
      id: "us_missing_transparency_sections",
      severity: "medium",
      title: sectionFindingTitle("us_missing_transparency_sections_title"),
      detail: missingTransparency.map((sectionId) => sectionLabel(sectionId)).join(", "),
      advice: sectionFindingAdvice("us_missing_transparency_sections")
    });
  }

  if (observed.hasTracking && !hasPolicySection(policySections, "cookies_tracking")) {
    findings.push({
      id: "us_tracking_without_optout_notice",
      severity: "high",
      title: sectionFindingTitle("us_tracking_without_optout_notice_title"),
      detail: sectionFindingDetail("us_tracking_without_optout_notice"),
      advice: sectionFindingAdvice("us_tracking_without_optout_notice")
    });
  }

  if (observed.hasSensitiveData && !/sensitive|precise geolocation|biometric|health|financial|민감|생체|건강|금융/.test(policy)) {
    findings.push({
      id: "us_sensitive_data_without_notice",
      severity: "high",
      title: sectionFindingTitle("us_sensitive_data_without_notice_title"),
      detail: sectionFindingDetail("us_sensitive_data_without_notice"),
      advice: sectionFindingAdvice("us_sensitive_data_without_notice")
    });
  }

  if (hasPolicySection(policySections, "children") && !/parent|guardian|verifiable parental consent|coppa|보호자|법정대리인/.test(policy)) {
    findings.push({
      id: "us_children_without_parental_consent",
      severity: "high",
      title: sectionFindingTitle("us_children_without_parental_consent_title"),
      detail: sectionFindingDetail("us_children_without_parental_consent"),
      advice: sectionFindingAdvice("us_children_without_parental_consent")
    });
  }

  return findings;
}

function buildSummary(level, dataCategories, risks, positives, kind = "privacy") {
  const parts = [];
  parts.push(tA("findingTemplates.summaryIntro", [riskLevelLabel(level)]));

  // Terms carry no data categories, so they say nothing about collected data.
  if (dataCategories.length > 0) {
    parts.push(tA("findingTemplates.summaryDataFound", [dataCategories.map((item) => item.label).join(", ")]));
  } else if (kind !== "terms") {
    parts.push(tA("findingTemplates.noDataFound"));
  }

  if (risks.length > 0) {
    parts.push(tA("findingTemplates.summaryFocusRisk", [risks[0].title]));
  }

  if (positives.length > 0) {
    parts.push(tA("findingTemplates.summaryPositive", [positives.slice(0, 2).map((item) => item.title).join(" · ")]));
  }

  return parts.join(" ");
}

function splitPolicyBlocks(text) {
  const normalized = text
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const headingSplit = normalized
    .split(/\n(?=(?:\d{1,2}[.)]\s*)?(?:[A-Z][A-Za-z ]{3,80}|[가-힣0-9][가-힣0-9\s·/()]{3,80})(?:\n|$))/)
    .map((block) => block.trim())
    .filter((block) => block.length > 30);

  if (headingSplit.length >= 3) return headingSplit.slice(0, 120);

  return getSentences(normalized)
    .reduce((blocks, sentence) => {
      const current = blocks.at(-1) || "";
      if (!current || current.length > 700) {
        blocks.push(sentence);
      } else {
        blocks[blocks.length - 1] = `${current} ${sentence}`;
      }
      return blocks;
    }, [])
    .filter((block) => block.length > 30)
    .slice(0, 120);
}

function inferBlockTitle(block) {
  const firstLine = block.split("\n").map((line) => line.trim()).find(Boolean) || "";
  if (firstLine.length <= 90) return firstLine.replace(/^\d{1,2}[.)]\s*/, "");
  const sentence = getSentences(block)[0] || "";
  return truncateText(sentence, 72);
}

function scorePolicyBlock(block, rule) {
  const title = inferBlockTitle(block);
  const headingScore = rule.headingPatterns.some((pattern) => pattern.test(title)) ? 6 : 0;
  const contentScore = rule.contentPatterns.reduce((score, pattern) => score + (pattern.test(block) ? 2 : 0), 0);
  const headingInBodyScore = rule.headingPatterns.reduce((score, pattern) => score + (pattern.test(block) ? 1 : 0), 0);
  return headingScore + contentScore + headingInBodyScore;
}

function truncateText(text, maxLength) {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 3)}...` : normalized;
}

function hostFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function isThirdPartyHost(pageHost, requestHost) {
  if (!pageHost || !requestHost) return false;
  return registrableDomain(pageHost) !== registrableDomain(requestHost);
}

function uniqueBy(items, getKey) {
  const seen = new Set();
  return items.filter((item) => {
    const key = getKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractPolicyDomains(text) {
  const domains = text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi) || [];
  return Array.from(new Set(domains.map((domain) => domain.toLowerCase().replace(/^www\./, ""))));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function policyMentionsVendorAlias(policy, alias) {
  const normalizedAlias = String(alias || "").trim().toLowerCase();
  const compactAlias = normalizedAlias.replace(/[^\p{L}\p{N}]/gu, "");
  if (compactAlias.length < 4) return false;

  const aliasPattern = escapeRegExp(normalizedAlias).replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${aliasPattern}(?=$|[^\\p{L}\\p{N}])`, "iu").test(policy);
}

function isHostDisclosed(host, policyDomains, policy, customVendorRules = []) {
  const lowerHost = host.toLowerCase().replace(/^www\./, "");
  const baseDomain = registrableDomain(lowerHost);
  const explicitlyMentioned = policyDomains.some((domain) => {
    const normalizedDomain = domain.toLowerCase().replace(/^www\./, "");
    return (
      lowerHost === normalizedDomain ||
      lowerHost.endsWith(`.${normalizedDomain}`) ||
      normalizedDomain.endsWith(`.${lowerHost}`) ||
      (baseDomain && baseDomain === registrableDomain(normalizedDomain))
    );
  });
  const vendor = classifyVendorHost(lowerHost, customVendorRules).vendor;
  const vendorMentioned =
    vendor !== "Unknown" &&
    vendor
      .toLowerCase()
      .split(/\s*\/\s*/)
      .some((alias) => policyMentionsVendorAlias(policy, alias));

  return explicitlyMentioned || vendorMentioned;
}

function hasPolicySection(policySections, sectionId) {
  return Boolean(policySections.find((section) => section.id === sectionId && section.found));
}

function hasAnyPolicySection(policySections, sectionIds) {
  return sectionIds.some((sectionId) => hasPolicySection(policySections, sectionId));
}

function sectionText(policySections, sectionIds) {
  return policySections
    .filter((section) => sectionIds.includes(section.id) && section.found)
    .flatMap((section) => section.evidence.map((item) => item.excerpt))
    .join(" ");
}

function sectionLabel(sectionId) {
  return policySectionLabel(sectionId);
}

function mentionsAdvertisingOrAnalytics(policy) {
  return /advertising|analytics|tracking|cookie|personalized ad|interest-based|광고|분석|추적|쿠키|행태정보|맞춤형/.test(policy);
}

function detectSensitiveFields(requests) {
  const keys = Array.from(
    new Set(requests.flatMap((request) => [...(request.queryKeys || []), ...(request.bodyKeys || [])]))
  );

  return SENSITIVE_FIELD_RULES.map((rule) => ({
    category: rule.category,
    label: sensitiveFieldLabel(rule.category),
    keys: keys.filter((key) => matchesSensitiveValue(key, rule.patterns)).slice(0, 8)
  })).filter((item) => item.keys.length > 0);
}

function classifyVendorRequests(requests, policySections, customVendorRules = []) {
  return requests.map((request) => {
    const classification = classifyVendorHost(request.url || request.host, customVendorRules);
    const missingPolicySections = classification.expectedPolicySections.filter(
      (sectionId) => !hasPolicySection(policySections, sectionId)
    );

    return {
      host: request.host,
      vendor: classification.vendor,
      category: classification.category,
      risk: classification.risk,
      expectedPolicySections: classification.expectedPolicySections,
      missingPolicySections
    };
  });
}

function preferredVendorRequests(requests, customVendorRules = []) {
  const byHost = new Map();
  for (const request of requests) {
    const current = byHost.get(request.host);
    if (!current) {
      byHost.set(request.host, request);
      continue;
    }
    const currentVendor = classifyVendorHost(current.url || current.host, customVendorRules).vendor;
    const nextVendor = classifyVendorHost(request.url || request.host, customVendorRules).vendor;
    if (currentVendor === "Unknown" && nextVendor !== "Unknown") byHost.set(request.host, request);
  }
  return Array.from(byHost.values());
}

function classifyKeys(keys) {
  return SENSITIVE_FIELD_RULES.map((rule) => ({
    category: rule.category,
    label: sensitiveFieldLabel(rule.category),
    keys: keys.filter((key) => matchesSensitiveValue(key, rule.patterns)).slice(0, 8)
  })).filter((item) => item.keys.length > 0);
}

function mentionsClientStorage(policy) {
  return /cookie|localstorage|sessionstorage|browser storage|device identifier|쿠키|브라우저 저장|로컬스토리지|세션스토리지|식별자|행태정보/.test(policy);
}

function detectConsentCategories(containers) {
  const categories = new Map();

  for (const container of containers) {
    addConsentCategories(categories, container.text || "", false);

    for (const button of container.buttons || []) {
      addConsentCategories(categories, button, false);
    }

    for (const toggle of container.toggles || []) {
      const descriptor = `${toggle.label || ""} ${toggle.name || ""} ${toggle.id || ""}`;
      addConsentCategories(categories, descriptor, Boolean(toggle.checked));
    }
  }

  return Array.from(categories.values()).sort((a, b) => riskRank(b.risk) - riskRank(a.risk));
}

function addConsentCategories(categories, text, defaultEnabled) {
  for (const rule of CONSENT_CATEGORY_RULES) {
    if (!rule.patterns.some((pattern) => pattern.test(text || ""))) continue;
    const existing = categories.get(rule.id);
    categories.set(rule.id, {
      id: rule.id,
      label: consentCategoryLabel(rule.id),
      risk: rule.risk,
      reason: consentCategoryReason(rule.id),
      defaultEnabled: Boolean(existing?.defaultEnabled || defaultEnabled)
    });
  }
}

function buildConsentChoiceAnalyses(containers, consentCategories, trackingRequests, trackingCookies) {
  const choices = uniqueBy(
    containers.flatMap((container) => (container.buttons || []).map((label) => buildConsentChoice(label, consentCategories, trackingRequests, trackingCookies))),
    (choice) => `${choice.type}:${choice.label.toLowerCase()}`
  ).filter((choice) => choice.type !== "unknown");

  const hasToggleSettings = containers.some((container) => (container.toggles || []).length > 0);
  if (hasToggleSettings && !choices.some((choice) => choice.type === "preferences")) {
    choices.push(
      buildConsentChoice(
        tA("findingTemplates.syntheticPreferencesLabel"),
        consentCategories,
        trackingRequests,
        trackingCookies,
        "preferences"
      )
    );
  }

  return choices;
}

function buildConsentChoice(label, consentCategories, trackingRequests, trackingCookies, forcedType = null) {
  const type = forcedType || classifyConsentChoice(label);
  const hasPreChoiceTracking = trackingRequests.length > 0 || trackingCookies.length > 0;
  const inferredCategories = type === "accept_all" && consentCategories.length === 0;
  const allowedCategories = allowedCategoriesForConsentChoice(type, consentCategories);
  const riskLevel = riskForConsentChoice(type, allowedCategories, hasPreChoiceTracking, inferredCategories);
  const concerns = concernsForConsentChoice(type, allowedCategories, hasPreChoiceTracking, inferredCategories);

  return {
    type,
    label,
    riskLevel,
    safetyLabel: safetyLabelForRisk(riskLevel),
    allowedCategories,
    concerns,
    summary: summaryForConsentChoice(type, riskLevel, allowedCategories, inferredCategories)
  };
}

function classifyConsentChoice(label) {
  const text = (label || "").toLowerCase();
  if (hasRejectSignal(text)) return "necessary_only";
  if (
    /\b(?:save|apply)\s+(?:my\s+)?(?:preferences|settings|choices?|selections?)\b|\bconfirm\s+(?:my\s+)?(?:preferences|settings|choices?|selections?)\b|(?:설정|선택)\s*(?:저장|적용)|선택\s*완료/.test(
      text
    )
  ) {
    return "save_choices";
  }
  if (/preference|settings|manage|customize|options|설정|관리|선택|맞춤|변경/.test(text)) return "preferences";
  if (hasAcceptSignal(text) || /accept all|allow all|agree all|전체 동의|모두 허용|모두 수락|전부 허용/.test(text)) return "accept_all";
  return "unknown";
}

function allowedCategoriesForConsentChoice(type, consentCategories) {
  if (type === "necessary_only") {
    const necessary = consentCategories.filter((category) => category.id === "necessary");
    return necessary.length ? necessary : [fallbackConsentCategory("necessary")];
  }

  if (type === "accept_all") {
    return consentCategories.length
      ? consentCategories
      : [
          fallbackConsentCategory("necessary"),
          fallbackConsentCategory("functional"),
          fallbackConsentCategory("analytics"),
          fallbackConsentCategory("advertising")
        ];
  }

  if (type === "preferences" || type === "save_choices") {
    if (type === "save_choices") {
      const enabled = consentCategories.filter((category) => category.defaultEnabled || category.id === "necessary");
      return enabled.length ? enabled : [fallbackConsentCategory("necessary")];
    }

    return consentCategories.length ? consentCategories : [fallbackConsentCategory("necessary")];
  }

  return [];
}

function fallbackConsentCategory(id) {
  const rule = CONSENT_CATEGORY_RULES.find((item) => item.id === id) || CONSENT_CATEGORY_RULES[0];
  return {
    id: rule.id,
    label: consentCategoryLabel(rule.id),
    risk: rule.risk,
    reason: consentCategoryReason(rule.id),
    defaultEnabled: false,
    inferred: true
  };
}

function riskForConsentChoice(type, allowedCategories, hasPreChoiceTracking, inferredCategories) {
  if (hasPreChoiceTracking && type === "necessary_only") return "medium";
  if (hasPreChoiceTracking && type === "accept_all") return "high";
  if (type === "preferences" || type === "save_choices") {
    const enabledRisk = allowedCategories.filter((category) => category.defaultEnabled).reduce((max, category) => Math.max(max, riskRank(category.risk)), 0);
    if (enabledRisk >= 3) return "high";
    if (enabledRisk >= 2 || inferredCategories) return "medium";
    if (type === "preferences") {
      const configurableRisk = allowedCategories.reduce((max, category) => Math.max(max, riskRank(category.risk)), 0);
      return configurableRisk >= 3 ? "medium" : "low";
    }
  }

  const maxRisk = allowedCategories.reduce((max, category) => Math.max(max, riskRank(category.risk)), 0);
  if (maxRisk >= 3) return "high";
  if (maxRisk >= 2 || inferredCategories) return "medium";
  return "low";
}

function concernsForConsentChoice(type, allowedCategories, hasPreChoiceTracking, inferredCategories) {
  const concerns = [];
  const highRiskCategories = allowedCategories.filter((category) => category.risk === "high");
  const mediumRiskCategories = allowedCategories.filter((category) => category.risk === "medium");

  if (highRiskCategories.length > 0) {
    concerns.push(
      tA("consentChoiceDetails.concernHighCategory", [highRiskCategories.map((category) => category.label).join(", ")])
    );
  }

  if (mediumRiskCategories.length > 0 && type !== "accept_all") {
    concerns.push(
      tA("consentChoiceDetails.concernMediumCategory", [mediumRiskCategories.map((category) => category.label).join(", ")])
    );
  }

  if (hasPreChoiceTracking) {
    concerns.push(tA("consentChoiceDetails.concernTracking"));
  }

  if (inferredCategories) {
    concerns.push(tA("consentChoiceDetails.concernInferred"));
  }

  if (type === "necessary_only" && concerns.length === 0) {
    concerns.push(tA("consentChoiceDetails.concernNecessaryOnlyDefault"));
  }

  return concerns;
}

function summaryForConsentChoice(type, riskLevel, allowedCategories, inferredCategories) {
  const categoryLabels = allowedCategories.map((category) => category.label).join(", ");
  const prefix = consentChoicePrefix(type);
  const detail = inferredCategories
    ? tA("consentChoiceDetails.inferred", [categoryLabels])
    : tA("consentChoiceDetails.explicit", [categoryLabels]);
  return `${prefix} ${detail} ${tA("consentChoiceDetails.riskSuffix", [safetyLabelForRisk(riskLevel)])}`;
}

function safetyLabelForRisk(risk) {
  return riskLevelLabel(risk);
}

function riskRank(risk) {
  return { low: 1, medium: 2, high: 3 }[risk] || 0;
}

function hasRejectSignal(text) {
  return /reject|decline|deny|refuse|do not sell|opt out|necessary only|거부|거절|동의하지 않|필수만|선택 해제|옵트아웃/.test(text);
}

function hasAcceptSignal(text) {
  return /accept|agree|allow|consent|동의|허용|수락/.test(text);
}

function isEuSignal(languageSignals, timeZone, host) {
  const euLanguagePrefixes = [
    "bg",
    "cs",
    "da",
    "de",
    "el",
    "es",
    "et",
    "fi",
    "fr",
    "ga",
    "hr",
    "hu",
    "is",
    "it",
    "lt",
    "lv",
    "mt",
    "nl",
    "no",
    "pl",
    "pt",
    "ro",
    "sk",
    "sl",
    "sv"
  ];
  const euTlds = [
    ".eu",
    ".at",
    ".be",
    ".bg",
    ".hr",
    ".cy",
    ".cz",
    ".dk",
    ".ee",
    ".fi",
    ".fr",
    ".de",
    ".gr",
    ".hu",
    ".ie",
    ".it",
    ".lv",
    ".lt",
    ".lu",
    ".mt",
    ".nl",
    ".pl",
    ".pt",
    ".ro",
    ".sk",
    ".si",
    ".es",
    ".se",
    ".is",
    ".li",
    ".no"
  ];

  return (
    isEuEeaTimeZone(timeZone) ||
    languageSignals.some((language) => euLanguagePrefixes.some((prefix) => language === prefix || language.startsWith(`${prefix}-`))) ||
    euTlds.some((tld) => host.endsWith(tld))
  );
}

function getFieldDescriptor(field) {
  return [
    field.name,
    field.id,
    field.autocomplete,
    field.placeholder,
    field.label,
    field.type
  ]
    .filter(Boolean)
    .join(" ");
}

function classifyField(field) {
  const descriptor = getFieldDescriptor(field);
  if (!descriptor) return "";
  const match = SENSITIVE_FIELD_RULES.find((rule) => matchesSensitiveValue(descriptor, rule.patterns));
  return match?.category || "";
}
