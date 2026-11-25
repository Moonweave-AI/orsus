/** Question answers and the log-only record of authorized retrieval. */

import type { KnowledgePublicationLanguage } from './publication-locales.ts'

/** Deployment limits. Every field is a positive integer validated at load. */
export interface KnowledgeConfig {
  /** Maximum question length in UTF-16 code units, measured before trimming. */
  readonly maxQuestionChars: number
  /** Maximum page citations kept after the charter and read checks. */
  readonly maxPageHits: number
  /** Maximum Session citations kept after the binding check. */
  readonly maxSessionHits: number
  /** Maximum fact citations kept after the source-session check. */
  readonly maxFactHits: number
  /** Maximum excerpt length in UTF-16 code units. */
  readonly excerptChars: number
  /** Maximum number of retained evidence records in the Host. */
  readonly maxThreads: number
}

/** One source that passed the asker's current read checks. */
export type KnowledgeCitation =
  | { readonly kind: 'page'; readonly pageId: string; readonly revisionId: string; readonly title?: string; readonly excerpt: string }
  | { readonly kind: 'session'; readonly sessionId: string; readonly seq: number; readonly excerpt: string }
  | { readonly kind: 'fact'; readonly factId: string; readonly excerpt: string }

/** Request to answer one question. The Host rejects any other field. */
export interface KnowledgeAskRequest {
  readonly question: string
}

/** Request to save one thread. The Host rejects any other field. */
export interface KnowledgeThreadRequest {
  readonly threadId: string
}

/** Request to turn a thread into a draft task. The Host rejects other fields. */
export interface KnowledgeTaskRequest extends KnowledgeThreadRequest {
  /** Language for the task and any new Inbox project. Omit for English. */
  readonly language?: KnowledgePublicationLanguage
}

/** Extractive answer for one question. */
export interface KnowledgeAnswer {
  /** Space containing the verified asker and cited evidence. */
  readonly spaceId: import('@moonweaveai/dsh-experimental-space-peer-auth').VerifiedSpaceMember['spaceId']
  readonly threadId: string
  readonly question: string
  readonly answer: string
  readonly citations: readonly KnowledgeCitation[]
  /** Present when the profile opts out of indexing bound Sessions. */
  readonly sessionSearchDisabled?: true
}

/** Page created from a question thread. */
export interface KnowledgeWriteResult {
  readonly pageId: string
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No current verified Space member. */
    'knowledge/unauthenticated': {}
    /** The question is missing, blank, too long, or accompanied by extra fields. */
    'knowledge/bad-question': {}
    /** A save or task request has an invalid thread id, language, or field. */
    'knowledge/bad-request': {}
    /** No single safe knowledge assistant is available, or a source read failed. */
    'knowledge/unavailable': { readonly stage: 'assistant' | 'session-search' | 'memory-search' | 'evidence' | 'publication' }
    /** The asker cannot create a page in the Space. */
    'knowledge/forbidden': {}
    /** The thread is absent or belongs to another member. Both cases use this code. */
    'knowledge/not-found': {}
  }
}
