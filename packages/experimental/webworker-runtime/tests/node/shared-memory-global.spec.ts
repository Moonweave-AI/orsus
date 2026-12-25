/**
 * The `SharedArrayBuffer` global of the worker: absent on pages without cross-origin isolation, while Node packages
 * read its prototype as they load.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installSharedMemoryGlobal } from '../../src/node/globals/shared-memory.ts'

const platform = globalThis.SharedArrayBuffer

describe('installSharedMemoryGlobal', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('restores the platform constructor on a page that withholds it', () => {
    vi.stubGlobal('SharedArrayBuffer', undefined)
    installSharedMemoryGlobal()
    expect(globalThis.SharedArrayBuffer).toBe(platform)
    expect(Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')).toHaveProperty('get', expect.any(Function))
    expect(new SharedArrayBuffer(8).byteLength).toBe(8)
  })

  it('leaves a platform constructor untouched', () => {
    const own = vi.fn()
    vi.stubGlobal('SharedArrayBuffer', own)
    installSharedMemoryGlobal()
    expect(globalThis.SharedArrayBuffer).toBe(own)
  })
})
