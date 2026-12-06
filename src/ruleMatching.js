// The sentence and rule matching shared by the privacy-policy rules
// (analyzer.js) and the terms rules (termsRules.js), and the rule parts both
// use. Moved out of analyzer.js unchanged.

import {
  clauseAt,
  isHeadingLike,
  isNegatedMatch,
  splitSentences
} from "./policyText.js";

const MAX_ANALYSIS_SENTENCE_CHARS = 2_000;
const ANALYSIS_SENTENCE_OVERLAP_CHARS = 160;

// How a rule (privacy or terms) matches. A rule fires on one body sentence
// where one of its variants matches: every `requires` pattern matches the
// sentence, `skip` does not, a pattern matches, `accept` (if any) agrees and
// the match is not negated in its own clause (isNegatedMatch). A rejected match
// is retried from its next character, so one negated span cannot hide a later
// affirmative one. Patterns must be global; `requires` and `skip` must not be
// (they are used with .test()). Word runs are bounded so that attacker-
// controlled text cannot cause super-linear backtracking.
const KO_WORDS = (max) => String.raw`(?:[^\s.]{1,20}\s+){0,${max}}?`;
const KO_PREDICATE = String.raw`(?:하|합|할|해|함|됩|되|될|된)`;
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
const WITHOUT_NOTICE = /\bwithout\s+(?:any\s+)?(?:prior\s+|advance\s+|further\s+|additional\s+|separate\s+)?(?:notice|notification|notifying|informing|telling)\b|(?:사전\s*)?(?:공지|고지|통지|통보|안내|예고)\s*(?:없이|하지\s*않고)/iu;
const HUMAN_TRAINING_BEFORE = /\b(?:staff|employees?|personnel|people|team|workers?|agents?)\b(?:\s+[\w'’-]+){0,2}\s*$/iu;
const TRAINING_INPUT = /\b(?:your|user|users['’]?|customer|personal|data|information|content|posts?|messages?|conversations?|chats?|recordings?|activity|interactions?|uploads?|photos?|images?|voice|inputs?|prompts?)\b|개인\s*정보|이용자|회원|콘텐츠|게시물|대화|데이터|정보|기록|음성|이미지|사진|프롬프트|입력/iu;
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

// The clause that holds the match's predicate (see negationIndex).
function matchClause(sentence, match) {
  return clauseAt(sentence, negationIndex(match));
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

export {
  KO_WORDS,
  KO_PREDICATE,
  AGGREGATE_ONLY,
  anyOf,
  WITHOUT_NOTICE,
  AI_TRAINING_MATCHER,
  matchClause,
  chunkAnalysisSentence,
  MAX_RULE_MATCHES_PER_PATTERN,
  policyRuleSentences,
  negationIndex,
  findRuleMatch,
  evidenceSentence
};
