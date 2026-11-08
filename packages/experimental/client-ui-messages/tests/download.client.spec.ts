// @vitest-environment jsdom
/** Download cancellation and incomplete-stream failures do not produce partial archives. */
import { afterEach, expect, it, vi } from 'vitest'
import { downloads } from '../src/client/download.ts'
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('waits for a complete stream before creating a download and revokes object URLs on close', async () => {
  const create = vi.fn(() => 'blob:synthetic'); const revoke = vi.fn()
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const owner = downloads(async function* () { yield '{"records":1}\n'; yield '{"text":"synthetic"}\n' })
  await owner.run('a', 'epoch')
  expect(create).toHaveBeenCalledOnce(); expect(click).toHaveBeenCalledOnce()
  await owner.close()
  expect(revoke).toHaveBeenCalledWith('blob:synthetic')
  await expect(owner.run('a', 'epoch')).rejects.toThrow('closed')
})
it('does not download an interrupted stream and awaits cancellation before cleanup completes', async () => {
  const create = vi.fn()
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: vi.fn() })
  const failing = downloads(async function* () { yield 'incomplete'; throw new Error('synthetic transport failed') })
  await expect(failing.run('a', 'epoch')).rejects.toThrow('transport failed')
  await failing.close()
  expect(create).not.toHaveBeenCalled()
  let joined = false
  const owner = downloads(async function* (_account, _epoch, signal) {
    try {
      yield 'incomplete'
      await new Promise<void>((_resolve, reject) => {
        if (signal.aborted) { reject(new Error('synthetic_download_cancelled')); return }
        signal.addEventListener('abort', () => { reject(new Error('synthetic_download_cancelled')) }, { once: true })
      })
    } finally { joined = true }
  })
  const pending = owner.run('a', 'epoch').catch(() => {})
  await owner.close(); await pending
  expect(joined).toBe(true); expect(create).not.toHaveBeenCalled()
})
