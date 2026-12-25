/** Text a member has typed into one review and not yet sent. */
import type { CommentTarget } from './diff-layout.ts'

/** The reply being written under one thread. */
export interface ReplyDraft {
  /** Whether the reply field is shown; the text stays when it is closed. */
  readonly open: boolean
  readonly body: string
}

/** Unsent input of one review. */
export interface ReviewDrafts {
  /** Lines the new line comment is about. */
  readonly target: CommentTarget | undefined
  /** Text of the new line comment. */
  readonly line: string
  /** Replies by thread id. */
  readonly replies: ReadonlyMap<string, ReplyDraft>
  /** Text of the comment on the whole review. */
  readonly comment: string
  /** Text sent with the verdict. */
  readonly verdict: string
  /** Text of the request to an agent. */
  readonly ask: string
}

/** Change the drafts of one review, starting from their latest value. */
export type UpdateDrafts = (change: (drafts: ReviewDrafts) => ReviewDrafts) => void

/** A review nothing has been typed into. */
export const NO_DRAFTS: ReviewDrafts = { target: undefined, line: '', replies: new Map(), comment: '', verdict: '', ask: '' }
