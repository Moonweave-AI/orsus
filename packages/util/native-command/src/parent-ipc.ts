/**
 * The Node IPC channel a forked Host shares with the process that started it, such as Electron main.
 * @module @moonweaveai/orsus-native-command/parent-ipc
 */

/** The part of a Node process IPC channel a bridge uses; tests inject their own. */
export interface ParentIpcChannel {
  send(message: unknown, callback?: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown) => void): void
  off(event: 'message', listener: (message: unknown) => void): void
}

/**
 * Adapt this process's IPC channel to its parent.
 * @returns the channel, or undefined when this process was not started with one.
 */
export function parentIpcChannel(): ParentIpcChannel | undefined {
  if (typeof process.send !== 'function') return undefined
  return {
    send: (message, callback) => process.send?.(message, undefined, undefined, callback) ?? false,
    on: (event, listener) => { process.on(event, listener) },
    off: (event, listener) => { process.off(event, listener) },
  }
}
