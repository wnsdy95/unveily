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

const TITLE_FUNCTION_WORDS = new Set(["of", "and", "the", "to", "for", "with", "a", "an", "in", "on", "or"]);

// Latin Title Case line of at most 8 words (function words may be lower case).
// Such a line is a section title even if it starts with Your/Our/We or holds a
// verb ("Information We Collect"). All-caps lines also count as Title Case.
function isTitleCase(text) {
  if (/[가-힣]/u.test(text) || !/[A-Za-z]/u.test(text)) return false;
  const words = text.split(/\s+/u);
  if (words.length > 8) return false;
  return words.every((word) =>
    TITLE_FUNCTION_WORDS.has(word.toLowerCase()) || !/^[A-Za-z]/u.test(word) || /^[A-Z]/u.test(word));
}

// A subject followed within two words by a data-practice verb reads as a
// statement ("WE SELL YOUR DATA", "We May Share Your Data"), however it is
// capitalised or numbered. Section titles put the verb after the object
// ("Information We Collect") or behind How/What ("How We Use Your Information").
const DATA_PRACTICE_VERB = String.raw`(?:sell|sells|sold|selling|share|shares|shared|sharing|disclose|discloses|disclosed|transfer|transfers|transferred|collect|collects|collected|use|uses|used|keep|keeps|kept|retain|retains|retained|store|stores|stored|process|processes|processed|provide|provides|provided|rent|rents|rented|trade|trades|traded)`;
const ENGLISH_STATEMENT = new RegExp(
  String.raw`^(?:we|our\s+company|the\s+company|you\s+agree)(?:\s+[\w'’-]+){0,2}?\s+${DATA_PRACTICE_VERB}\b`,
  "iu"
);
const KOREAN_STATEMENT = /^(?:회사는|당사는|회사가)\s.*(?:판매|공유|제공|수집|이용|보관|보유|이전|처리|임대)/u;
// A data-practice verb in predicate form (…보관됨, …제공합니다, …판매할 수),
// not the bare noun of a table header ("개인정보의 제3자 제공").
const KOREAN_PRACTICE_PREDICATE = /(?:판매|공유|제공|수집|이용|보관|보유|보존|저장|이전|처리|파기|삭제|활용|위탁|전송|임대)(?:합니다|함|됨|됩니다|하며|되며|하고|되고|한다|된다|할\s*수|될\s*수|하여|되어|해요|돼요)/u;
// "… may be sold", "… is shared": a passive or modal data-practice verb.
const ENGLISH_PRACTICE_PREDICATE = /\b(?:may|will|can|might|could|shall|would|is|are|was|were|be|been|being)\s+(?:[\w'’-]+\s+){0,2}?(?:sold|shared|disclosed|transferred|collected|used|kept|retained|stored|processed|provided|rented|traded|leased)\b/iu;
// A retention value in a table cell: "보관기간: 영구", "Retention period: 3 years".
const RETENTION_VALUE = /(?:보관|보유|보존|이용)\s*기간\s*[:：]?\s*(?:영구|무기한|\d)|\bretention(?:\s+period)?\s*[:：]\s*(?:indefinite|permanent|forever|\d)/iu;

function readsAsStatement(text) {
  const body = text.replace(/^(?:\d+(?:\.\d+)*[.)]?|[①-⑳]|[-•·*])\s*/u, "");
  if (ENGLISH_STATEMENT.test(body) || KOREAN_STATEMENT.test(body)) return true;
  if (KOREAN_PRACTICE_PREDICATE.test(body) || RETENTION_VALUE.test(body)) return true;
  return !isTitleCase(body) && ENGLISH_PRACTICE_PREDICATE.test(body);
}

export function isHeadingLike(line) {
  const text = String(line ?? "").trim();
  if (!text) return false;
  if (readsAsStatement(text)) return false;
  if (/^제\s*\d+\s*(?:조|장|절)\s*[(（]/u.test(text) && !/[.。]$/u.test(text)) return true;
  if (/^table of contents$/iu.test(text)) return true;
  if (/^\d+(?:\.\d+)*[.)]?\s+\S/u.test(text) && text.length <= 60 && !/[.。]$/u.test(text)) return true;
  if (SECTION_NUMBER.test(text) && text.length <= 60 && !/[.。]$/u.test(text)) return true;
  if (/[.!?。]$/u.test(text)) return false;
  // A Korean line ending in a verb ending (…습니다 / …다) is a sentence even without a period.
  if (/(?:습니다|합니다|입니다|니다|한다|된다|있다|없다)$/u.test(text)) return false;
  if (SENTENCE_ENDING.test(text) && /[가-힣]/u.test(text) && /(?:다|요)$/u.test(text)) return false;
  if (isTitleCase(text)) return true;
  if (/^(?:we|our|you|your|us)\b/iu.test(text) || /^(?:회사는|당사는|회사가)/u.test(text)) return false;
  if (/\b(?:sell|share|collect|use|disclose|transfer|keep|retain|store|process|provide)(?:s|es)?\b|\b(?:is|are|will|may|can)\b/iu.test(text)) return false;
  if (/(?:됩니다|합니다|한다)$/u.test(text)) return false;
  return text.length <= 40;
}

const NEGATION_PATTERNS = [
  /않습니다|않으며|않는다|않음|않고|않아|않지만|않으나/u,
  /(?:하|되)지\s*(?:아니|않)/u,
  /없습니다|없으며|없음|없으므로|없다/u,
  /일은\s*(?:결코\s*)?없/u,
  /금지/u,
  /결코/u,
  /\b(?:not|never|cannot|neither|nor)\b/iu,
  /\b(?:don|doesn|won|isn|aren|can|didn|wouldn)['\u2019]t\b/iu,
  // "no" only as a determiner of the subject ("no personal information is sold")
  // or of the object ("we sell no data"), never as in "no questions asked".
  /\bno\s+(?:[\w-]+\s+){0,3}?(?:is|are|will be|was|were|shall be|may be)\b/iu,
  /^\s*(?:we|you|they|it)\s+\w+\s+no\s+\w+/iu
];

// Clause boundaries: ; and :, a comma before a new subject or conjunction,
// and/but/however/while/whereas before a new subject or negation, Korean
// 다만/그러나/하지만/반면, Korean connective endings that close a negated
// clause (않고, 않으며, 않지만, 않으나), and the affirmative connectives
// …하며/…되며/…이며/…있으며 (so "처리하며, … 포함되지 않아요" keeps the first
// clause affirmative). A parallel data-practice verb negated right after
// …하고 shares the negation ("수집하고 저장하지 않습니다", "판매하고 공유하지
// 않습니다"); any other verb is its own clause ("보관하고 파기하지 않습니다"
// keeps it, "수집하고 암호화하지 않습니다" collects it, "판매하고 이를 공개하지
// 않습니다" sells it). "없이" is not a negator: "동의 없이 제공합니다" states
// that data is provided. "and share it" after a negated data-practice verb
// with its own object starts a new predicate ("We do not sell your data and
// share it"), but "never take your data and sell it" stays one predicate.
// "…되지 않도록" (so that … does not) negates only its own purpose clause.
// Coordinated predicates with their own auxiliary ("… is sent to our servers
// and is never shared"), relative clauses after a comma (", where it is never
// deleted"), and Korean …지만 / …하고·되고 (not "…하고 있지 않") end a clause.
const CLAUSE_BOUNDARY = new RegExp([
  "\\s*[;:]\\s*",
  ",\\s*(?=(?:we|you|our|they|it|the|this|these|those|and|but|however|while|whereas)\\b)",
  "\\s+(?:and|or)\\s+(?=(?:we|you|they|it|do|does|will|may|can|is|are|was|were|has|have|never|cannot|can['’]t|won['’]t|isn['’]t|aren['’]t)\\b)",
  ",\\s*(?=(?:where|which|who|whose)\\b)",
  "\\s+(?:and|but)\\s+(?<=\\b(?:sell|sells|share|shares|rent|rents|lease|leases|disclose|discloses|provide|provides|transfer|transfers|give|gives|trade|trades)\\b[^,;.]{0,60}\\s+(?:and|but)\\s+)(?=(?:also\\s+)?(?:share|shares|sell|sells|disclose|discloses|provide|provides|transfer|transfers|rent|rents|give|gives|send|sends|pass|passes|use|uses)\\s+(?:it|them)\\b)",
  "\\s*\\b(?:but|however|while|whereas)\\b\\s*",
  "\\s*(?:다만|그러나|하지만|반면)\\s*",
  "(?<=않고|않으며|않지만|않으나)(?:[,，]\\s*|\\s+)",
  "(?<=않도록|않게)(?:[,，]\\s*|\\s+)",
  "(?<=(?:하|되|이|있으)며)(?:[,，]\\s*|\\s+)",
  "(?<=(?:하|되|이|있|었|였)지만|(?:하|되)나|있으나)(?:[,，]\\s*|\\s+)",
  "(?<=(?:하|되)고)(?![,，]?\\s*있)(?![,，]?\\s*(?:수집|저장|보관|보유|이용|활용|제공|공유|판매|대여|전송|처리|기록)(?:하|되)지\\s*(?:않|아니|못))(?:[,，]\\s*|\\s+)"
].join("|"), "giu");

function splitClauses(text) {
  const clauses = [];
  let start = 0;
  for (const match of text.matchAll(CLAUSE_BOUNDARY)) {
    if (match[0].length === 0) continue;
    clauses.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  clauses.push({ start, end: text.length });
  return clauses.filter((c) => c.end > c.start);
}

function clauseNegated(text, clause) {
  const part = text.slice(clause.start, clause.end);
  return NEGATION_PATTERNS.some((pattern) => pattern.test(part));
}

function clauseHolding(clauses, matchIndex) {
  return clauses.find((c) => matchIndex >= c.start && matchIndex < c.end) ??
    clauses.find((c) => matchIndex < c.start) ?? clauses.at(-1);
}

// The text of the clause that holds matchIndex (trimmed, boundary removed).
export function clauseAt(sentence, matchIndex) {
  const text = String(sentence ?? "");
  const clause = clauseHolding(splitClauses(text), matchIndex);
  return clause ? text.slice(clause.start, clause.end).trim() : "";
}

// True when the clause containing matchIndex negates its own predicate.
// Negations in other clauses do not count.
export function isNegatedMatch(sentence, matchIndex) {
  const text = String(sentence ?? "");
  const clause = clauseHolding(splitClauses(text), matchIndex);
  return clause ? clauseNegated(text, clause) : false;
}

// True when the first clause of the sentence is negated.
export function isNegated(sentence) {
  const text = String(sentence ?? "");
  const [first] = splitClauses(text);
  return first ? clauseNegated(text, first) : false;
}

// The document's own name. A title can also carry a site section ("Privacy &
// Terms", "개인정보 보호 센터"), so a name decides before a loose word does;
// when both names appear, privacy wins as before.
const PRIVACY_DOCUMENT_NAME = /개인\s*정보\s*(?:처리|보호)\s*방침|privacy\s+(?:policy|notice|statement)/iu;
const TERMS_DOCUMENT_NAME = /이용\s*약관|서비스\s*약관|terms\s+(?:of\s+(?:service|use|sale)|and\s+conditions)|conditions\s+of\s+use|user\s+agreement/iu;

const PRIVACY_SELF_REFERENCE = /\b(?:this|the\s+following)\s+privacy\s+(?:policy|notice|statement)\b|(?:이|본)\s*(?:개인\s*정보\s*(?:처리|보호)\s*)?방침|\bpersonal\s+(?:information|data)\s+we\s+collect\b/iu;

export function detectDocumentKind({ title = "", text = "" } = {}) {
  const heading = String(title ?? "");
  if (PRIVACY_DOCUMENT_NAME.test(heading)) return "privacy";
  if (TERMS_DOCUMENT_NAME.test(heading)) return "terms";
  if (/개인정보|프라이버시|privacy/iu.test(heading)) return "privacy";
  if (/약관|terms|conditions/iu.test(heading)) return "terms";
  const body = String(text ?? "").slice(0, 4000);
  if (/제\s*1\s*조\s*[(（]?\s*목적\s*[)）]?/u.test(body) && /(?:이|본)\s*약관/u.test(body)) return "terms";
  // Ruling R16: a privacy policy that names itself ("This Privacy Policy",
  // "본 개인정보 처리방침", "personal information we collect") is not turned into
  // terms by a passing "you agree to these terms". "our Privacy Policy" or a
  // bare menu link is a reference to another document, so it does not count.
  if (PRIVACY_SELF_REFERENCE.test(body)) return "privacy";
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
