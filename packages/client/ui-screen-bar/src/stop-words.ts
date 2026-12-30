/**
 * Whole-utterance stop-word matching for immediate voice pause in the docked screen bar.
 * Safe to import from both Host and browser programs.
 * @module @moonweaveai/orsus-client-ui-screen-bar/stop-words
 */

/** Default Chinese and English whole-utterance pause words recognized from partial and final transcripts. */
export const DEFAULT_STOP_WORDS = [
  '停',
  '停下',
  '停一下',
  '停止',
  '暂停',
  '等等',
  '等一下',
  '等一等',
  'stop',
  'wait',
  'pause',
  'hold on',
] as const

const OUTER_PUNCTUATION = /^[\s.,!?;:…~"'“”‘’「」『』（）()【】[\]—\-。，！？；：、]+|[\s.,!?;:…~"'“”‘’「」『』（）()【】[\]—\-。，！？；：、]+$/gu
const CJK_INTER_SPACE = /([\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu

/**
 * Normalize one transcript utterance for exact whole-utterance stop-word comparison.
 * Preserves internal negations and compound phrases (`"don't stop"`, `"别停"`, `"等价"`, `"Click Send, wait"`).
 * @param text - Raw partial or final transcript text.
 * @returns Normalized utterance string, or `''` when only whitespace or outer punctuation was present.
 */
export function normalizeStopCandidate(text: string): string {
  const stripped = text.replace(OUTER_PUNCTUATION, '').replace(/\s+/gu, ' ').trim().toLowerCase()
  if (stripped.length === 0) return ''
  // Loop handles runs of three or more spaced CJK characters such as "等 一 下".
  let prev = stripped
  for (;;) {
    const next = prev.replace(CJK_INTER_SPACE, '$1')
    if (next === prev) return next
    prev = next
  }
}

/**
 * Match a partial or final transcript against configured whole-utterance stop words.
 * Only an utterance whose entire normalized text equals a configured stop word matches;
 * substrings or negated forms (`"别停"`, `"不停"`, `"等价"`, `"don't stop"`) never match.
 * @param text - Partial or final transcript text.
 * @param stopWords - Configured stop-word list; defaults to {@link DEFAULT_STOP_WORDS}.
 * @returns The matched normalized stop phrase, or `undefined` when the utterance is not a whole stop command.
 */
export function matchStopUtterance(
  text: string,
  stopWords: readonly string[] = DEFAULT_STOP_WORDS,
): string | undefined {
  const candidate = normalizeStopCandidate(text)
  if (candidate.length === 0) return undefined
  for (const word of stopWords) {
    const normalized = normalizeStopCandidate(word)
    if (normalized.length > 0 && candidate === normalized) {
      return normalized
    }
  }
  return undefined
}

/**
 * Test whether a transcript consists solely of a configured stop phrase.
 * @param text - Partial or final transcript text.
 * @param stopWords - Configured stop-word list; defaults to {@link DEFAULT_STOP_WORDS}.
 * @returns `true` when {@link matchStopUtterance} matches.
 */
export function isWholeStopUtterance(
  text: string,
  stopWords: readonly string[] = DEFAULT_STOP_WORDS,
): boolean {
  return matchStopUtterance(text, stopWords) !== undefined
}
