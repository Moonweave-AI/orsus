/**
 * Browser-safe wire payloads shared by the Session workbench Host routes and Client views.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/types
 */

/** Supported filesystem mutation operations confined to the Session workspace. */
export type WorkbenchFileOp = 'write' | 'create' | 'mkdir' | 'delete'

/** JSON request body for `POST /api/workbench.file`. */
export interface WorkbenchFileRequest {
  readonly sessionId: string
  readonly op: WorkbenchFileOp
  readonly path: string
  readonly content?: string
}

/** JSON response body for `POST /api/workbench.file`. */
export type WorkbenchFileResponse =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: string }

/** Facts about the environment a Session's Agent is bound to; no Host path appears in them. */
export interface WorkbenchEnvironment {
  /** Environment identity. */
  readonly environmentId: string
  /** Provider kind that runs the environment (for example `docker`). */
  readonly provider: string
  /** Operating system family reported by the environment. */
  readonly os: string
  /** Absolute workspace path inside the environment. */
  readonly workspacePath: string
  /** Where the Session's user terminals run: through the environment, or still on the Host. */
  readonly terminal: 'environment' | 'host'
  /** File operations the Files tab can perform inside the environment. */
  readonly capabilities: {
    readonly write: boolean
    readonly mkdir: boolean
    readonly delete: boolean
  }
}

/** JSON response body for `GET /api/workbench.environment`; `environment` is `null` for a Session in the Host world. */
export type WorkbenchEnvironmentResponse =
  | { readonly ok: true; readonly environment: WorkbenchEnvironment | null }
  | { readonly ok: false; readonly error: string; readonly code?: 'environment-not-running' }

/** One directory child returned by `GET /api/workbench.environment.list`. */
export interface WorkbenchEnvironmentEntry {
  /** Basename of the child. */
  readonly name: string
  /** Whether the child is a regular file, a directory, or something else. */
  readonly type: 'file' | 'directory' | 'other'
}

/** JSON response body for `GET /api/workbench.environment.list`. */
export type WorkbenchEnvironmentListResponse =
  | { readonly ok: true; readonly entries: readonly WorkbenchEnvironmentEntry[] }
  | { readonly ok: false; readonly error: string }

/** JSON response body for `GET /api/workbench.environment.read`. */
export type WorkbenchEnvironmentReadResponse =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string }

/** One changed or untracked file entry in a Git working tree. */
export interface WorkbenchGitFileEntry {
  readonly path: string
  readonly oldPath?: string
  readonly status: string
  readonly added: number
  readonly deleted: number
  readonly binary?: boolean
}

/** JSON response body for `GET /api/workbench.git.status`. */
export type WorkbenchGitStatusResponse =
  | {
    readonly ok: true
    readonly isRepo: boolean
    readonly branch: string | null
    readonly upstream: string | null
    readonly ahead: number
    readonly behind: number
    readonly staged: readonly WorkbenchGitFileEntry[]
    readonly unstaged: readonly WorkbenchGitFileEntry[]
    readonly untracked: readonly WorkbenchGitFileEntry[]
  }
  | { readonly ok: false; readonly error: string }

/** One rendered line inside a parsed unified diff hunk. */
export interface WorkbenchDiffLine {
  readonly type: 'ctx' | 'add' | 'del'
  readonly oldNo?: number
  readonly newNo?: number
  readonly text: string
}

/** One parsed unified diff hunk with original and updated line ranges. */
export interface WorkbenchDiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly header: string
  readonly lines: readonly WorkbenchDiffLine[]
}

/** JSON response body for `GET /api/workbench.git.diff`. */
export type WorkbenchGitDiffResponse =
  | {
    readonly ok: true
    readonly path: string
    readonly staged: boolean
    readonly raw: string
    readonly hunks: readonly WorkbenchDiffHunk[]
    readonly binary?: boolean
  }
  | { readonly ok: false; readonly error: string }

/** Supported Git staging and discard actions. */
export type WorkbenchGitAction = 'stage' | 'unstage' | 'stage-all' | 'unstage-all' | 'discard'

/** JSON request body for `POST /api/workbench.git.act`. */
export interface WorkbenchGitActRequest {
  readonly sessionId: string
  readonly action: WorkbenchGitAction
  readonly path?: string
}

/** JSON response body for `POST /api/workbench.git.act`. */
export type WorkbenchGitActResponse =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string }
