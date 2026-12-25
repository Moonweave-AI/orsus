/**
 * English word lists of the deterministic support and contradiction checks.
 * @module @moonweaveai/orsus-experimental-deep-research/lexicon
 */

/** Function words that carry no topic; both stopword sets start from them. */
export const FUNCTION_WORDS: readonly string[] = [
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'these', 'those', 'are', 'was', 'were',
  'been', 'being', 'have', 'has', 'had', 'does', 'did', 'will', 'would', 'could', 'should',
  'may', 'might', 'can', 'into', 'onto', 'over', 'under', 'about', 'above', 'below', 'between',
  'through', 'during', 'before', 'after', 'while', 'where', 'when', 'which', 'what', 'whose',
  'than', 'then', 'also', 'such', 'more', 'most', 'very', 'only', 'some', 'many', 'each',
  'both', 'their', 'there', 'they', 'them', 'its', 'our', 'your', 'his', 'her', 'she', 'him',
  'who', 'whom', 'how', 'why', 'all', 'any', 'but', 'per', 'via', 'using', 'used', 'based',
]

/** Words that negate the statement they appear in. */
export const NEGATION_WORDS: readonly string[] = [
  'no', 'not', 'never', 'none', 'neither', 'nor', 'cannot', "can't", "won't",
  "don't", "doesn't", "didn't", "isn't", "aren't", "wasn't", "weren't",
  "hasn't", "haven't", "hadn't", "wouldn't", "couldn't", "shouldn't",
  'without', 'lack', 'lacks', 'lacking', 'failed', 'fails', 'refute', 'refutes', 'refuted',
  'false', 'incorrect', 'unsupported', 'absent', 'disprove', 'disproves', 'disproved',
  'contrary', 'unlike',
]

/** Word pairs whose members contradict each other, in the order a conflict is reported. */
export const ANTONYM_PAIRS: readonly (readonly [string, string])[] = [
  ['increase', 'decrease'],
  ['increased', 'decreased'],
  ['increases', 'decreases'],
  ['higher', 'lower'],
  ['faster', 'slower'],
  ['larger', 'smaller'],
  ['greater', 'less'],
  ['improved', 'degraded'],
  ['improves', 'degrades'],
  ['enable', 'disable'],
  ['enabled', 'disabled'],
  ['supported', 'unsupported'],
  ['accepted', 'rejected'],
  ['allow', 'forbid'],
  ['allowed', 'forbidden'],
  ['include', 'exclude'],
  ['included', 'excluded'],
  ['present', 'absent'],
  ['true', 'false'],
  ['pass', 'fail'],
  ['passed', 'failed'],
  ['passes', 'fails'],
  ['outperform', 'underperform'],
  ['outperforms', 'underperforms'],
  ['outperformed', 'underperformed'],
  ['gain', 'loss'],
  ['rise', 'fall'],
  ['rose', 'fell'],
]
