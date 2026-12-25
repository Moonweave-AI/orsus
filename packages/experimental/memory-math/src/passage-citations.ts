/** Which retained passages of a withdrawn claim no current claim still cites, and the qualifiers that record a decision. */

/** Qualifier on a fact a person decided against; its value is the statement that was kept instead. */
export const LOST_TO_QUALIFIER = 'orsus_lost_to'

/** Qualifier on a disputed fact naming the current facts it was recorded as contradicting. */
export const CONTRADICTS_QUALIFIER = 'orsus_contradicts'

/** Character range of one retained passage inside its source observation. */
export interface CitablePassage {
  readonly passage_id: string
  readonly observation_id: string
  readonly start: number
  readonly end: number
}

/** One source reference of a current fact. */
export interface PassageCitation {
  readonly observationId: string
  readonly passageId?: string | undefined
  readonly start?: number | undefined
  readonly end?: number | undefined
}

/**
 * Select the passages no citation reaches. A citation reaches the passage it names, or else every passage of its
 * observation that overlaps its range; a citation without a range reaches the whole observation.
 * @param passages - candidate passages.
 * @param citations - source references of the facts that are still current.
 * @returns ids of the passages that no citation reaches.
 */
export function uncitedPassages(
  passages: readonly CitablePassage[], citations: readonly PassageCitation[],
): string[] {
  return passages.filter(passage => !citations.some(ref => ref.passageId === undefined
    ? ref.observationId === passage.observation_id
      && (ref.start ?? passage.start) < passage.end && (ref.end ?? passage.end) > passage.start
    : ref.passageId === passage.passage_id)).map(passage => passage.passage_id)
}
