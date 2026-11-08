import { feedPageFixture } from './feed-page-fixture.ts'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ read: vi.fn().mockResolvedValue([{ id: 'item', title: 'Title' }]), browserRead: vi.fn<import('../src/feed-descriptor.ts').LocalFeedReader>() }))
vi.mock('../src/feed-sources/index.ts', () => ({
  openCliFeedDescriptors: [{ id: 'local', sourceName: 'Local', origin: 'https://example.com', commands: {
    F5: { driver: 'local', browser: false, args: { limit: 2 }, parameters: [{ name: 'limit' }, { name: 'user', required: true }],
      input: { kind: 'account', argument: 'user', pattern: '[a-z]+' }, read: fixture.read },
    F2: { driver: 'local', browser: true, args: {}, origin: 'https://example.com/account', read: fixture.browserRead },
  } }],
}))
import { openCliFeedDescriptors, readOpenCliFeed, runFeedCommand } from '../src/feed-adapters.ts'

it('runs a static local reader with validated input and bounded arguments', async () => {
  const source = openCliFeedDescriptors[0]!
  await expect(readOpenCliFeed(source, 'F5', null, 10, 1024)).rejects.toThrow('Invalid feed resource')
  await expect(readOpenCliFeed(source, 'F5', null, 10, 1024, '../bad')).rejects.toThrow('Invalid feed resource')
  expect(fixture.read).not.toHaveBeenCalled()
  await expect(readOpenCliFeed(source, 'F5', null, 10, 1024, 'alice')).resolves.toEqual([{ id: 'item', title: 'Title' }])
  expect(fixture.read).toHaveBeenCalledWith({ page: null, args: { limit: 2, user: 'alice' }, fetch: globalThis.fetch, sessionFetch: null })
})

it('gives browser commands a bounded credentialed transport after navigation', async () => {
  const source = openCliFeedDescriptors[0]!
  const goto = vi.fn()
  const evaluate = vi.fn().mockResolvedValue({ status: 200, headers: [], bytes: [111, 107] })
  const page = feedPageFixture({ goto, evaluate })
  fixture.browserRead.mockImplementation(async ({ sessionFetch }) => {
    if (!sessionFetch) throw new Error('Expected browser session transport')
    const response = await sessionFetch('https://example.com/account/items')
    return [{ id: 'item', title: await response.text() }]
  })
  const timing = { signal: new AbortController().signal, timeoutMs: 500 }
  expect(await runFeedCommand(source, source.commands.F2!, page, 10, 1024, undefined, timing)).toEqual([{ id: 'item', title: 'ok' }])
  expect(goto).toHaveBeenCalledWith('https://example.com/account')
  expect(goto.mock.invocationCallOrder[0]).toBeLessThan(evaluate.mock.invocationCallOrder[0]!)
})
