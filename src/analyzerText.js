// The analyzer's own words in Korean and English, and the lookups that read
// them in the chosen language. Moved out of analyzer.js unchanged.

import { localeCode } from "./i18n.js";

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
    finding: {
      noPolicyText: "분석할 글이 없어요.",
      notPolicyText: "개인정보 처리방침이나 약관으로 보기 어려운 글이에요.",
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
      noDataFound: "문서에서 모으는 개인정보 항목을 뚜렷하게 찾지 못했어요.",
      summaryIntro: "위험도는 '$1'$2 보여요.",
      summaryDataFound: "문서에 따르면 $1 정보를 모을 수 있어요.",
      summaryFocusRisk: "가장 눈여겨볼 점: $1.",
      summaryPositive: "좋은 점: $1.",
      cookieDefaultEnabledSuffix: " 기본 켜짐.",
      cookieInferredSuffix: " 추정.",
      syntheticPreferencesLabel: "세부 설정",
      baselineLabel: "기준",
      notDetected: "없음"
    },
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

function policySectionLabel(id) {
  return tA(`policySectionLabels.${id}`) || id;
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

export {
  tA,
  riskLevelLabel,
  requestedLocale,
  dataCategoryLabel,
  positiveRuleLabel,
  riskRuleLabel,
  riskRuleAdvice,
  riskRuleDetail,
  policySectionLabel,
  sectionFindingTitle,
  sectionFindingAdvice
};
