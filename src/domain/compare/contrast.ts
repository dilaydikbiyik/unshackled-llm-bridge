import type { PlatformId } from '@domain/platforms';

/**
 * What the answers agree on, and where they part.
 *
 * Reading three answers side by side still leaves the work to the reader: the
 * useful question is not what each said but where they differ, because that is
 * where one of them is probably wrong. No provider will ever build this — it
 * means showing a competitor's answer next to your own and pointing at the
 * place yours stands alone.
 *
 * Done structurally, by comparing sentences, so it needs no model and no key.
 * It reports overlap, not truth: a point every answer makes is agreed, not
 * correct, and the wording stays the answers' own.
 */
export interface AnswerContrast {
  platform: PlatformId;
  /** Points this answer makes that no other answer makes. */
  unique: string[];
}

export interface ComparisonContrast {
  /** Points every answer makes. */
  agreed: string[];
  contrasts: AnswerContrast[];
  /** 0–1: how much of what was said is common ground. */
  agreement: number;
}

/** Two sentences count as the same point above this much shared vocabulary. */
export const SIMILARITY_THRESHOLD = 0.5;
/** Shorter than this, a sentence is a transition ("Sure.", "In short:") and says nothing. */
const MIN_CONTENT_WORDS = 4;

/** High-frequency glue words that create false overlap without shared meaning. */
const STOP_WORDS = new Set([
  'this', 'that', 'with', 'from', 'have', 'what', 'when', 'which', 'about', 'there',
  'their', 'then', 'than', 'they', 'them', 'your', 'yours', 'into', 'over', 'some',
  'more', 'most', 'other', 'because', 'here', 'also', 'only', 'very', 'much', 'just',
  'için', 'daha', 'gibi', 'olan', 'olarak', 'ancak', 'sonra', 'önce', 'kadar', 'bunu',
  'şunu', 'yani', 'veya',
]);

/** Explicit polarity negation in English and Turkish. */
const NEGATION =
  /\b(not|never|none|cannot|can't|don't|doesn't|didn't|won't|wouldn't|shouldn't|isn't|aren't|wasn't|weren't|avoid|without)\b|(?:^|[^\p{L}])(değil\p{L}*|yoktur|hayır|asla|olmaz|kullanma\p{L}*|önerilmez)/iu;

interface Point {
  text: string;
  words: Set<string>;
  negated: boolean;
  numbers: Set<string>;
}

export function contrastAnswers(
  answers: readonly { platform: PlatformId; content: string }[],
): ComparisonContrast {
  const present = answers.filter((answer) => answer.content.trim().length > 0);
  if (present.length < 2) {
    return { agreed: [], contrasts: present.map((a) => ({ platform: a.platform, unique: [] })), agreement: 0 };
  }

  const bySource = present.map((answer) => ({
    platform: answer.platform,
    points: sentences(answer.content).map(toPoint),
  }));

  const agreed: string[] = [];
  const agreedPoints: Point[] = [];
  const contrasts: AnswerContrast[] = [];
  let shared = 0;
  let total = 0;

  for (const source of bySource) {
    const unique: string[] = [];
    for (const point of source.points) {
      total += 1;
      const echoedBy = bySource.filter(
        (other) =>
          other.platform !== source.platform &&
          other.points.some((candidate) => samePoint(point, candidate)),
      );

      if (echoedBy.length === 0) {
        unique.push(point.text);
        continue;
      }
      shared += 1;
      // Every other answer makes this point too — and it is recorded once,
      // from whichever answer stated it first.
      if (echoedBy.length === bySource.length - 1 && !agreedPoints.some((seen) => samePoint(seen, point))) {
        agreed.push(point.text);
        agreedPoints.push(point);
      }
    }
    contrasts.push({ platform: source.platform, unique });
  }

  return { agreed, contrasts, agreement: total === 0 ? 0 : shared / total };
}

function toPoint(text: string): Point {
  return {
    text,
    words: contentWords(text),
    negated: NEGATION.test(text),
    numbers: extractNumbers(text),
  };
}

/**
 * Two sentences express the same point only when they share enough stemmed
 * vocabulary AND do not flip polarity or disagree on cited numbers.
 */
function samePoint(a: Point, b: Point): boolean {
  if (a.negated !== b.negated) return false;
  if (numbersDisagree(a.numbers, b.numbers)) return false;
  return similarity(a.words, b.words) >= SIMILARITY_THRESHOLD;
}

function extractNumbers(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(/\b\d+(?:[.,]\d+)?\b/g)) {
    out.add(match[0].replace(',', '.'));
  }
  return out;
}

/** True when both sentences cite concrete numbers and none of them match. */
function numbersDisagree(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const num of a) if (b.has(num)) return false;
  return true;
}

/** Sentence-ish split: chat answers also break on list items and newlines. */
function sentences(content: string): string[] {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((line) => line.replace(/^[\s*\-–•\d.)]+/, '').trim())
    .filter((line) => contentWords(line).size >= MIN_CONTENT_WORDS);
}

/**
 * Content word stems: folds Turkish dotted 'İ' cleanly, drops high-frequency
 * glue words, and takes the first 5 characters so inflected forms in
 * agglutinative languages ("yöntemi", "yöntemler") match as the same concept.
 */
function contentWords(text: string): Set<string> {
  const folded = text.toLowerCase().replace(/\u0307/g, '');
  const words = folded.match(/[\p{L}][\p{L}\p{N}+#._-]*/gu) ?? [];
  const out = new Set<string>();
  for (const word of words) {
    if (word.length <= 3 || STOP_WORDS.has(word)) continue;
    out.add(word.slice(0, 5));
  }
  return out;
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const word of a) if (b.has(word)) overlap += 1;
  return overlap / Math.min(a.size, b.size);
}
