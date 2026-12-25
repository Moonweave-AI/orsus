/**
 * Fill the `SharedArrayBuffer` global on pages without cross-origin isolation. Node always has it, so published
 * packages read its prototype while they load. The browser withholds only the name: the constructor stays reachable
 * through shared WebAssembly memory, and posting such a buffer to another worker still fails.
 */

/** Install `SharedArrayBuffer` when the context withholds it. */
export function installSharedMemoryGlobal(): void {
  if (typeof globalThis.SharedArrayBuffer === 'function') return
  const { buffer } = new WebAssembly.Memory({ initial: 0, maximum: 0, shared: true })
  Object.defineProperty(globalThis, 'SharedArrayBuffer', {
    value: buffer.constructor,
    configurable: true,
    writable: true,
  })
}
