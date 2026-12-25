/**
 * Shared Host HTTP route path constants for the Session right-sidebar workbench.
 * Host registrations use these exact leading-slash keys; browser requests strip the leading slash via `.slice(1)`.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench
 */

/** Authenticated file write, create, mkdir, and delete route. */
export const WORKBENCH_FILE_PATH = '/api/workbench.file'

/** Authenticated Git repository status and numstat route. */
export const WORKBENCH_GIT_STATUS_PATH = '/api/workbench.git.status'

/** Authenticated Git per-file unified diff route. */
export const WORKBENCH_GIT_DIFF_PATH = '/api/workbench.git.diff'

/** Authenticated Git stage, unstage, and discard route. */
export const WORKBENCH_GIT_ACT_PATH = '/api/workbench.git.act'

/** Authenticated route comparing the workspace files of a Session with one of its snapshots. */
export const WORKBENCH_SNAPSHOT_MATCH_PATH = '/api/workbench.snapshot.match'

/** Authenticated HTML preview proxy route for Browser tab fallback. */
export const WORKBENCH_PROXY_PATH = '/api/workbench.proxy'

/** Authenticated route naming the environment a Session's Agent is bound to. */
export const WORKBENCH_ENVIRONMENT_PATH = '/api/workbench.environment'

/** Authenticated directory listing route inside the bound environment's workspace. */
export const WORKBENCH_ENVIRONMENT_LIST_PATH = '/api/workbench.environment.list'

/** Authenticated UTF-8 file read route inside the bound environment's workspace. */
export const WORKBENCH_ENVIRONMENT_READ_PATH = '/api/workbench.environment.read'

/** Client settings of this package. */
export const WORKBENCH_CONFIG_PATH = '/api/workbench.config'

/** Owner-only route that reads and changes the worktree a Session works in. */
export const WORKBENCH_WORKTREE_PATH = '/api/workbench.worktree'
