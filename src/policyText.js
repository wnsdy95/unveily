// Pure text helpers for policy analysis. No imports: loaded by the service
// worker and by extension pages.

const SENTENCE_END = /(?<=[.?!。])\s+|(?<=[다요음함]\.)\s*|\n+/u;

export function splitSentences(text) {
  return String(text ?? "")
    .split(SENTENCE_END)
    .map((part) => part.trim())
    .filter(Boolean);
}

const SECTION_NUMBER = /^(?:제\s*\d+\s*(?:조|장|절)|\d+(?:\.\d+)*[.)]?\s|[①-⑳]|[-•·*]\s)/u;
const SENTENCE_ENDING = /(?:[.!?。]|[다요음함임]\.?)$/u;

export function isHeadingLike(line) {
  const text = String(line ?? "").trim();
  if (!text) return false;
  if (/^제\s*\d+\s*(?:조|장|절)\s*[(（]/u.test(text) && !/[.。]$/u.test(text)) return true;
  if (/^table of contents$/iu.test(text)) return true;
  if (/^\d+(?:\.\d+)*[.)]?\s+\S/u.test(text) && text.length <= 60 && !/[.。]$/u.test(text)) return true;
  if (SECTION_NUMBER.test(text) && text.length <= 60 && !/[.。]$/u.test(text)) return true;
  if (/[.!?。]$/u.test(text)) return false;
  // A Korean line ending in a verb ending (…습니다 / …다) is a sentence even without a period.
  if (/(?:습니다|합니다|입니다|니다|한다|된다|있다|없다)$/u.test(text)) return false;
  if (SENTENCE_ENDING.test(text) && /[가-힣]/u.test(text) && /(?:다|요)$/u.test(text)) return false;
  return text.length <= 40;
}

const NEGATION_PATTERNS = [
  /않습니다|않으며|않는다|않음|않고|않아/u,
  /하지\s*(?:아니|않)/u,
  /없습니다|없으며|없음|없으므로|없다/u,
  /일은\s*(?:결코\s*)?없/u,
  /금지/u,
  /결코/u,
  /\b(?:not|never|no|cannot|can't|don't|doesn't|won't|isn't|aren't|neither|nor)\b/iu,
  /\b(?:do|does|will|would|shall|may)\s+not\b/iu
];

// Negation is judged per clause, not per document. A sentence is cut at
// contrast words (but / however / 다만 / 그러나 / 하지만); the part before the
// contrast is the clause the verb belongs to, so "We do not sell X, but we
// share Y" is negated for the sell clause only when that clause is asked about
// first. Commas inside one clause (…없으므로, 안심하셔도…) do not split it.
export function isNegated(sentence) {
  const text = String(sentence ?? "").trim();
  if (!text) return false;
  const [clause] = text.split(/\s*(?:\bbut\b|\bhowever\b|다만|그러나|하지만)\s*/iu);
  return NEGATION_PATTERNS.some((pattern) => pattern.test(clause));
}

export function detectDocumentKind({ title = "", text = "" } = {}) {
  const heading = String(title ?? "");
  if (/개인정보|프라이버시|privacy/iu.test(heading)) return "privacy";
  if (/이용\s*약관|약관|terms|conditions/iu.test(heading)) return "terms";
  const body = String(text ?? "").slice(0, 4000);
  if (/제\s*1\s*조\s*[(（]\s*목적\s*[)）]/u.test(body) && /이\s*약관/u.test(body)) return "terms";
  if (/\bthese\s+terms\b/iu.test(body)) return "terms";
  if (/개인정보\s*처리\s*방침|this\s+privacy\s+policy|personal\s+information\s+we\s+collect/iu.test(body)) return "privacy";
  return "unknown";
}

export function hasConcreteRetentionPeriod(text) {
  return /\d+\s*(?:일|주|개월|달|년|시간)(?:\s*간)?|\b\d+\s*(?:day|week|month|year|hour)s?\b|\b(?:one|two|three|six|twelve)\s+(?:day|week|month|year)s?\b/iu.test(String(text ?? ""));
}

const HANGUL = /[가-힣]/u;
// Korean has no tokenizer here. A term matches when it is not glued to a
// preceding Hangul syllable (start, space, punctuation, Latin or digit before
// it), except after a short explicit list of prefixes that really form
// compounds we want (접속로그). So 열람청구 / 블로그 do not match 청구 / 로그.
const COMPOUND_PREFIXES = ["접속", "이용", "방문", "서비스", "위치"];

export function containsTerm(text, term) {
  const haystack = String(text ?? "");
  const needle = String(term ?? "");
  if (!needle) return false;
  if (!HANGUL.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(haystack);
  }
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) return false;
    const before = haystack[index - 1];
    if (!before || !HANGUL.test(before)) return true;
    if (COMPOUND_PREFIXES.some((prefix) => haystack.slice(0, index).endsWith(prefix))) return true;
    from = index + 1;
  }
}
