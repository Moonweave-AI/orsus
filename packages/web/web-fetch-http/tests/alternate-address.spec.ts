/** Alternate-family requests reuse the public resolver and pinned HTTPS transport. */
import { afterEach, expect, it, vi } from 'vitest'
import { Response as UndiciResponse } from 'undici'
import { publicHttpNetwork, requestAlternatePublicGet } from '../src/network.ts'

const signal = new AbortController().signal
const target = new URL('https://example.com/feed')
const ipv4 = { address: '8.8.8.8', family: 4 } as const
const ipv6 = { address: '2001:4860:4860::8888', family: 6 } as const

afterEach(() => vi.restoreAllMocks())

it('keeps the HTTPS host and passes only the alternate validated family to the pinned transport', async () => {
  vi.spyOn(publicHttpNetwork, 'resolve').mockResolvedValue([ipv6, ipv4])
  const close = vi.fn(async () => {})
  const transport = vi.spyOn(publicHttpNetwork, 'request').mockResolvedValue({
    response: new UndiciResponse('metadata'), close,
  })
  const pending = await requestAlternatePublicGet(target, { accept: 'application/json' }, signal)
  expect(transport).toHaveBeenCalledWith(target, [ipv4], { accept: 'application/json' }, signal)
  expect(await pending?.response.text()).toBe('metadata')
  await pending?.close()
  expect(close).toHaveBeenCalledOnce()
})

it('keeps single-family destinations on the original transport', async () => {
  vi.spyOn(publicHttpNetwork, 'resolve').mockResolvedValue([ipv4])
  const transport = vi.spyOn(publicHttpNetwork, 'request')
  await expect(requestAlternatePublicGet(target, {}, signal)).resolves.toBeUndefined()
  expect(transport).not.toHaveBeenCalled()
})

it('rejects private addresses and invalid HTTPS URLs before issuing an alternate request', async () => {
  const transport = vi.spyOn(publicHttpNetwork, 'request')
  await expect(requestAlternatePublicGet(new URL('https://127.0.0.1/feed'), {}, signal))
    .rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
  await expect(requestAlternatePublicGet(new URL('https://example.com:8443/feed'), {}, signal))
    .rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
  expect(transport).not.toHaveBeenCalled()
})
