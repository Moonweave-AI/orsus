/** First-party startup capture distinguishes verified identity from unavailable account evidence. */
import { expect, it, vi } from 'vitest'
import { prepareFeedActorStartup } from '../src/feed-actor-startup.ts'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const url = 'https://api.fishbowlapp.com/v4/user/newSession'
const capture = (actor: string) => ({ url, method: 'POST', captureComplete: true, responseStatus: 200,
  responseContentType: 'application/json', responseBodyTruncated: false, responsePreview: JSON.stringify(actor) })
const probe: FeedPageActor = {
  url: 'https://www.fishbowlapp.com/fb/me/posts',
  startup: { url, method: 'POST', verificationRequests: 2, actor: value => typeof value === 'string' ? value : null },
  verifyActor: async () => null,
}

async function startup(...batches: readonly unknown[][]) {
  const pending = [...batches]
  const read = vi.fn(async () => pending.shift() ?? [])
  const page = feedPageFixture({ startNetworkCapture: async () => true, readNetworkCapture: read, sleep: async () => {} })
  const account = await prepareFeedActorStartup(page, probe, new AbortController().signal)
  if (!account) throw new Error('Expected startup capture')
  return { account, read }
}

it('waits for a matching startup response already pending alongside a completed actor', async () => {
  const a = capture('actor-a')
  const b = capture('actor-b')
  const competing = await startup([a, { ...b, captureComplete: false }], [b])
  await expect(competing.account()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(competing.read).toHaveBeenCalledTimes(2)
  const repeated = await startup([a, { ...a, captureComplete: false }], [a])
  await expect(repeated.account()).resolves.toBe('actor-a')
  expect(repeated.read).toHaveBeenCalledTimes(2)
  const draining = await startup([a, { ...a, captureComplete: false }, { ...b, captureComplete: false }],
    [a, { ...b, captureComplete: false }], [b])
  await expect(draining.account()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(draining.read).toHaveBeenCalledTimes(3)
})

it('reports missing and transient startup responses as unavailable', async () => {
  const a = capture('actor-a')
  for (const batch of [[], [{ ...a, responseStatus: 503 }], [{ ...a, responseStatus: undefined }],
    [{ ...a, responseStatus: 429 }], [{ ...a, responsePreview: '{' }], [a, { ...a, captureComplete: false }]]) {
    const { account } = await startup(batch)
    await expect(account()).rejects.toBeInstanceOf(FeedUnavailableError)
  }
  const signedOut = await startup([{ ...a, responseStatus: 401 }])
  await expect(signedOut.account()).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
