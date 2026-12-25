/**
 * Virtual root of the worker host's in-memory filesystem. Kept
 * in one module so the process shim, the path/os shims, and the VFS image
 * collector cannot drift apart.
 */

/** Virtual filesystem root; `process.cwd()` and every absolute path start here. */
export const ORSUS_ROOT = '/orsus'

/** `$ORSUS_HOME`: durable-state directory inside the image. */
export const ORSUS_HOME = `${ORSUS_ROOT}/home`

/** Flat, symlink-free package tree resolved by the worker module loader. */
export const ORSUS_NODE_MODULES = `${ORSUS_ROOT}/node_modules`

/** Image configuration directory: the VFS manifest and the shipped agent presets. */
export const ORSUS_CONFIG = `${ORSUS_ROOT}/config`

/** Default (empty) workspace directory. */
export const ORSUS_WORKSPACE = `${ORSUS_ROOT}/workspace`

/** Temporary directory reported by `os.tmpdir()`. */
export const ORSUS_TMP = `${ORSUS_ROOT}/tmp`
