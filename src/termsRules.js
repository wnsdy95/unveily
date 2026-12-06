// The terms rules, moved out of analyzer.js unchanged. analyzer.js decides
// whether a document is judged by these or by the privacy-policy rules.

import { clauseAt } from "./policyText.js";
import {
  positiveRuleLabel,
  riskRuleAdvice,
  riskRuleDetail,
  riskRuleLabel,
  tA
} from "./analyzerText.js";
import {
  AI_TRAINING_MATCHER,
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

export {
  TERMS_RISK_RULES,
  termsRuleSentences,
  findTermsRisks,
  findTermsPositives
};
