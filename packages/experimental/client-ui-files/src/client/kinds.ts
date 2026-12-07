/** Entity types of the `file`, `tab`, and `notice` kinds as `workspace-knowledge` serves them. */

import type { I18nText } from '@moonweaveai/cantilune-experimental-workspace-domain/types'

/** File classes the Host assigns from the file name. */
export type FileKind = 'folder' | 'md' | 'html' | 'text' | 'image' | 'csv'

/** One file or folder of the Space directory. `body` is absent in lists and present only after a `get` of a text file. */
export interface FileEntity {
  readonly name: string
  readonly kind: FileKind
  /** Parent folder id; null at the directory root. */
  readonly parent: string | null
  readonly size: number
  /** Epoch milliseconds of the last change the Host saw. */
  readonly mod: number
  /** Agent that wrote the file last. */
  readonly by?: string
  readonly trashed?: true
  /** Root of the trashed subtree this row belongs to. */
  readonly trashedWith?: string
  readonly trashedAt?: number
  readonly trashedBy?: string
  readonly body?: string
}

/** One open file tab of the signed-in member. */
export interface TabEntity {
  readonly fileId: string
  readonly owner: string
  /** Current file name. */
  readonly title: string
}

/** A message about a closed file tab. */
export interface NoticeEntity {
  readonly at: number
  readonly kind: 'file-closed' | 'info'
  readonly text: I18nText
  /** File the notice is about. */
  readonly target?: string
}

declare module '@moonweaveai/cantilune-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Files and folders of the Space directory. */
    file: FileEntity
    /** Open file tabs of the signed-in member. */
    tab: TabEntity
    /** File-closed notices of the signed-in member. */
    notice: NoticeEntity
  }
}
