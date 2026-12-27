/** Entity types of the `file`, `tab`, and `notice` kinds as `workspace-knowledge` serves them. */

import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'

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
  /** Agent whose running turn wrote the file. */
  readonly writing?: string
  /** The Host lets the signed-in member stop that turn. */
  readonly stoppable?: boolean
  /** Agent write of a finished turn, with the text the file had before it. */
  readonly written?: { readonly by: string; readonly before?: string }
  /** A dependency or build folder, or a row inside one: the Host reads such a folder only when asked. */
  readonly unwalked?: true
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

/** What the signed-in member may do with the Space's files. */
export interface FileAccessEntity {
  readonly role: 'owner' | 'viewer'
  /** Files a viewer was given edit access to. */
  readonly writable?: readonly string[]
  /** Files a viewer asked to edit and is still waiting for. */
  readonly requested?: readonly string[]
}

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Files and folders of the Space directory. */
    file: FileEntity
    /** Open file tabs of the signed-in member. */
    tab: TabEntity
    /** File-closed notices of the signed-in member. */
    notice: NoticeEntity
    /** The signed-in member's own file access. */
    file_access: FileAccessEntity
  }
}
