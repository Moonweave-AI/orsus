/**
 * Shared Host HTTP route path constants for the Session right-sidebar workbench.
 * Host registrations use these exact leading-slash keys; browser requests strip the leading slash via `.slice(1)`.
 * @module @moonweaveai/dsh-experimental-client-ui-session-workbench/paths
 */

/** Authenticated file write, create, mkdir, and delete route. */
export const WORKBENCH_FILE_PATH = '/api/workbench.file'

/** Authenticated Git repository status and numstat route. */
export const WORKBENCH_GIT_STATUS_PATH = '/api/workbench.git.status'

/** Authenticated Git per-file unified diff route. */
export const WORKBENCH_GIT_DIFF_PATH = '/api/workbench.git.diff'

/** Authenticated Git stage, unstage, and discard route. */
export const WORKBENCH_GIT_ACT_PATH = '/api/workbench.git.act'

/** Authenticated HTML preview proxy route for Browser tab fallback. */
export const WORKBENCH_PROXY_PATH = '/api/workbench.proxy'
