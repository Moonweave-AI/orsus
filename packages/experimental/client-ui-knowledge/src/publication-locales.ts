/** Stored titles for tasks and the first reserved Inbox created by a knowledge write. */

type PublicationTitles = {
  readonly taskTitle: string
  readonly inboxTitle: string
}

/** Built-in publication titles for each supported client language. */
export const publicationTitles = {
  en: { taskTitle: 'Review knowledge references', inboxTitle: 'Inbox' },
  zh: { taskTitle: '核对知识引用', inboxTitle: '收集箱' },
} satisfies Record<string, PublicationTitles>

/** Language choices accepted by the knowledge task Remote. */
export type KnowledgePublicationLanguage = keyof typeof publicationTitles
