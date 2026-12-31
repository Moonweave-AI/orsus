/** Loading of the picture of a sign-in account. */
import { expect, it, vi } from 'vitest'
import { embeddedPicture } from '../src/account-picture.ts'

const answer = (type: string, bytes: number, status = 200) => new Response(new Uint8Array(bytes), { status, headers: { 'content-type': type } })

it('embeds a bitmap that was loaded without cookies', async () => {
  const load = vi.fn(async (_url: string, _init: RequestInit) => answer('image/PNG; charset=binary', 3))
  await expect(embeddedPicture('https://example.com/a', load)).resolves.toBe('data:image/png;base64,AAAA')
  expect(load).toHaveBeenCalledWith('https://example.com/a', expect.objectContaining({ credentials: 'omit' }))
})

it('has no picture for an unsafe address, another type, a refusal, a large file, or an unreachable service', async () => {
  const never = vi.fn()
  await expect(embeddedPicture('http://example.com/a', never)).resolves.toBeNull()
  expect(never).not.toHaveBeenCalled()
  for (const response of [answer('image/svg+xml', 3), answer('image/png', 3, 404), answer('image/png', 2_000_001)]) {
    await expect(embeddedPicture('https://example.com/a', async () => response)).resolves.toBeNull()
  }
  await expect(embeddedPicture('https://example.com/a', () => Promise.reject(new Error('offline')))).resolves.toBeNull()
})
