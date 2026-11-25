/** Presentation supplied by a domain opening a blank Conversation. */

/** One suggested draft in the language shown in the hero. */
export interface EmptyHeroSuggestion {
  /** Stable suggestion identity. */
  readonly id: string
  /** Short action label. */
  readonly label: string
  /** Supporting copy. */
  readonly description: string
  /** Editable text to place in the native composer. */
  readonly prompt: string
}

/** Localized heading and draft suggestions for a blank Conversation. */
export interface EmptyHeroCopy {
  /** Task heading. */
  readonly title: string
  /** Instructions for the task. */
  readonly description: string
  /** Optional draft starters, in display order. */
  readonly suggestions: readonly EmptyHeroSuggestion[]
}

/** Bilingual copy owned by the domain that opened this draft. */
export interface EmptyHeroPresentation {
  /** Default for English and unsupported locales. */
  readonly en: EmptyHeroCopy
  /** Copy for the Chinese locale. */
  readonly zh: EmptyHeroCopy
}
