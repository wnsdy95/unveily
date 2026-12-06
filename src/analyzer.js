import { isTrackingCookieName } from "./behavior.js";
import {
  clauseAt,
  containsTerm,
  detectDocumentKind,
  hasConcreteRetentionPeriod,
  isNegatedMatch
} from "./policyText.js";
import {
  dataCategoryLabel,
  policySectionLabel,
  positiveRuleLabel,
  requestedLocale,
  riskLevelLabel,
  riskRuleAdvice,
  riskRuleDetail,
  riskRuleLabel,
  sectionFindingAdvice,
  sectionFindingTitle,
  tA
} from "./analyzerText.js";
import {
  AGGREGATE_ONLY,
  AI_TRAINING_MATCHER,
  anyOf,
  chunkAnalysisSentence,
  evidenceSentence,
  findRuleMatch,
  KO_PREDICATE,
  KO_WORDS,
  matchClause,
  MAX_RULE_MATCHES_PER_PATTERN,
  negationIndex,
  policyRuleSentences,
  WITHOUT_NOTICE
} from "./ruleMatching.js";
import {
  findTermsPositives,
  findTermsRisks,
  TERMS_RISK_RULES,
  termsRuleSentences
} from "./termsRules.js";
export { analyzerText } from "./analyzerText.js";

// Treat every policy body as attacker-controlled input. Keeping the analyzer's
// own ceiling means callers cannot accidentally re-introduce an expensive
// whole-document scan even if their UI or message validation changes later.
export const MAX_POLICY_ANALYSIS_CHARS = 120_000;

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

// Every risk and section id today's rules can store in a saved document's
// snapshot, sorted. A test pins them next to POLICY_RULES_VERSION: renaming or
// removing one needs a version bump so old baselines are re-read silently.
export function policyRuleIds() {
  return {
    risks: [...riskRuleIdSet()].sort(),
    sections: POLICY_SECTION_RULES.map((rule) => rule.id).sort()
  };
}

// The plain name of a policy section id in `locale` (default: the chosen
// language); "" for an id that is not a section.
export function policySectionTitle(id, locale) {
  const key = String(id ?? "");
  if (!POLICY_SECTION_RULES.some((rule) => rule.id === key)) return "";
  return tA(`policySectionLabels.${key}`, [], requestedLocale(locale));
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

// Privacy-policy rules (design §3). How a rule matches a sentence is told in
// ruleMatching.js, shared with the terms rules (termsRules.js).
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
const AD_PURPOSE = /\badvertis\w*|\bads?\b|\bmarketing\b|광고|마케팅/giu;

function nearbyText(sentence, match, radius) {
  return sentence.slice(Math.max(0, match.index - radius), match.index + match[0].length + radius);
}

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

function boundedPolicyText(value) {
  return String(value || "").slice(0, MAX_POLICY_ANALYSIS_CHARS);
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

const DOCUMENT_KINDS = new Set(["privacy", "terms"]);

// A caller that already knows the kind (a watched document keeps the kind it
// was saved as, ruling R39) decides it; otherwise the title and text do, and
// when they name neither kind, the hint (the kind of link that led to the
// document) does.
function policyDocumentKind(title, text, knownKind = "", kindHint = "") {
  if (DOCUMENT_KINDS.has(knownKind)) return knownKind;
  const kind = detectDocumentKind({ title, text });
  if (kind === "unknown" && DOCUMENT_KINDS.has(kindHint)) return kindHint;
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
// `kind` ("privacy" | "terms") is the document's known kind, which decides
// the rules over the title and text; `kindHint` decides only when the title
// and text name neither kind.
export function analyzePolicy(
  inputText,
  { title = "", truncated: callerTruncated = false, kind: knownKind = "", kindHint = "" } = {}
) {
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

  const kind = policyDocumentKind(title, text, knownKind, kindHint);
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

// The Korean directional particle after `word`: 로 after a vowel or ㄹ, 으로
// after any other final consonant (낮음으로, 주의로).
function koDirectionalParticle(word) {
  const code = String(word || "").trim().slice(-1).charCodeAt(0);
  if (!(code >= 0xac00 && code <= 0xd7a3)) return "(으)로";
  const finalConsonant = (code - 0xac00) % 28;
  return finalConsonant === 0 || finalConsonant === 8 ? "로" : "으로";
}

function buildSummary(level, dataCategories, risks, positives, kind = "privacy") {
  const parts = [];
  const levelWord = riskLevelLabel(level);
  parts.push(tA("findingTemplates.summaryIntro", [levelWord, koDirectionalParticle(levelWord)]));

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

function riskRank(risk) {
  return { low: 1, medium: 2, high: 3 }[risk] || 0;
}
