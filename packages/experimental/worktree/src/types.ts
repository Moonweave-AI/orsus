/** Public requests and results for creating, inspecting, merging, and disposing Git worktrees. */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { SandboxExecutionPolicy } from '@moonweaveai/orsus-sandbox'

/** A new checkout from a locally available Git commit, branch, or tag. */
export interface CreateWorktreeRequest {
  /** New branch name, also used as the relative checkout directory; omission generates a name. */
  readonly name?: string | undefined
  /** Local revision to resolve before creation; omission selects HEAD. */
  readonly from?: string | undefined
}

/** Target checkout coordinates for detached worktree operations without changing any Session directory. */
export interface WorktreeTarget {
  /** Source checkout directory inside a Git repository. */
  readonly cwd: string
  /** Optional calling Agent supplying session sandbox policy. */
  readonly agent?: Agent | undefined
  /** Optional explicit sandbox policy override when no Agent is supplied. */
  readonly policy?: SandboxExecutionPolicy | undefined
}

/** Committed Git baseline and resulting isolated checkout directory. */
export interface CreatedWorktree {
  /** Canonical absolute checkout directory in the filesystem provider's execution world. */
  readonly path: string
  /** Newly created branch name. */
  readonly branch: string
  /** Resolved commit object name; repository-local replacement refs can change its checked-out content. */
  readonly baseCommit: string
  /** Canonical root of the source checkout. */
  readonly repositoryRoot: string
}

/** Options controlling structured diff capture inside a worktree checkout. */
export interface WorktreeDiffOptions {
  /** Base commit SHA or ref to diff against (defaults to `HEAD`). */
  readonly baseCommit?: string | undefined
  /** Worktree branch name attached to the returned summary. */
  readonly branch?: string | undefined
  /** Optional calling Agent supplying session sandbox policy. */
  readonly agent?: Agent | undefined
}

/** One changed or untracked file captured from an isolated worktree. */
export interface WorktreeDiffFile {
  /** Repository-relative path. */
  readonly path: string
  /** Inserted line count. */
  readonly insertions: number
  /** Deleted line count. */
  readonly deletions: number
  /** Git change status. */
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'
}

/** Structured Git diff summary captured from an isolated worktree checkout. */
export interface WorktreeDiffSummary {
  /** Count of changed and untracked files. */
  readonly filesChanged: number
  /** Total inserted lines across all files. */
  readonly insertions: number
  /** Total deleted lines across all files. */
  readonly deletions: number
  /** Per-file change statistics. */
  readonly files: readonly WorktreeDiffFile[]
  /** Unified diff patch text (bounded to prevent memory pressure). */
  readonly patch: string
  /** Branch name of the inspected worktree, when known. */
  readonly branch?: string | undefined
  /** Base commit SHA used for diff comparison, when known. */
  readonly baseCommit?: string | undefined
  /** Absolute path to the inspected worktree directory. */
  readonly worktreePath: string
  /** True when no tracked or untracked changes exist. */
  readonly clean: boolean
}

/** Request to cleanly merge an isolated worktree branch back into its source repository. */
export interface WorktreeMergeRequest {
  /** Root directory of the target Git repository receiving the merge. */
  readonly repositoryRoot: string
  /** Absolute directory of the isolated worktree checkout. */
  readonly worktreePath: string
  /** Worktree branch name to merge. */
  readonly branch: string
  /** Optional commit message when auto-committing uncommitted worktree edits. */
  readonly commitMessage?: string | undefined
  /** Automatically stage and commit pending changes on the worktree branch before merge (default `true`). */
  readonly autoCommit?: boolean | undefined
  /** Optional calling Agent supplying session sandbox policy. */
  readonly agent?: Agent | undefined
}

/** Result returned after merging a winning worktree branch. */
export interface WorktreeMergeResult {
  /** Name of the branch merged into the repository HEAD. */
  readonly mergedBranch: string
  /** Resulting HEAD commit SHA after the merge. */
  readonly mergeCommit: string
}

/** Options controlling safe removal of an isolated worktree checkout. */
export interface WorktreeRemoveOptions {
  /** Source Git repository root (auto-resolved from the worktree when omitted). */
  readonly repositoryRoot?: string | undefined
  /** Worktree branch name to optionally delete after checkout removal. */
  readonly branch?: string | undefined
  /** Delete `branch` after removing the worktree checkout (default `true`). */
  readonly deleteBranch?: boolean | undefined
  /** Optional calling Agent supplying session sandbox policy. */
  readonly agent?: Agent | undefined
}

/** Entry parsed from `git worktree list --porcelain`. */
export interface WorktreeListEntry {
  /** Absolute checkout path. */
  readonly path: string
  /** Checked-out commit SHA, when present. */
  readonly head?: string | undefined
  /** Short branch name when not detached. */
  readonly branch?: string | undefined
  /** True when checked out in detached HEAD state. */
  readonly detached: boolean
  /** True when the entry is a bare repository. */
  readonly bare: boolean
}
