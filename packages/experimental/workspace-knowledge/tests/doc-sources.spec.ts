/** Automation source batches enter the same Space ledger and permission checks as direct page edits. */
import { afterEach, expect, it, vi } from 'vitest'
import { ok, setup, type Host } from './harness.ts'

let host: Host | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await host?.cleanup()
  host = undefined
})

async function page(text: string) {
  host = await setup()
  const { domain, owner, human, registry } = host
  const { id } = ok<{ id: string }>(await domain.act('createDoc', { title: 'News', text }, human(owner))).value
  const head = () => registry.listRevisions(id).find(rev => rev.id === registry.getPage(id)?.headRevisionId)
  return { ...host, id, head }
}

const one = { sourceUrl: 'https://example.org/new?id=1', text: 'First' }
const two = { sourceUrl: 'https://example.org/new?id=2', text: 'Second' }

it('appends new sources in order and leaves the exact body and revision unchanged on replay', async () => {
  const original = '# Notes\n\n[Old](https://example.org/old)  \n'
  const { id, domain, agent, head, registry } = await page(original)
  const items = [
    { text: 'Old item', sourceUrl: 'https://EXAMPLE.org:443/old?utm_source=rss' },
    one, { text: 'New label', sourceUrl: one.sourceUrl + '&fbclid=ref#fragment' }, two,
  ]
  const run = () => domain.act('appendDocSources', { id, items }, agent('full'))
  const before = registry.listRevisions(id).length
  expect(ok(await run()).value).toMatchObject({ id, added: 2, skipped: 2 })
  const written = head()
  expect(written?.text).toBe(original + '\n- [First](https://example.org/new?id=1)\n- [Second](https://example.org/new?id=2)')
  const replay = ok(await run())
  expect(replay.value).toEqual({ id, added: 0, skipped: 4, headRevisionId: written?.id })
  expect(replay.patches).toEqual([])
  expect(head()).toEqual(written)
  expect(registry.listRevisions(id)).toHaveLength(before + 1)
})

it('keeps existing block identity and serializes conflicting batches on the same page', async () => {
  const { id, domain, head, registry, human, owner } = await page('First')
  const prior = head()
  if (!prior) throw new Error('Missing head')
  const heading = { id: 'intro', type: 'heading' as const, level: 2 as const, text: 'Introduction' }
  await registry.editBlocks(id, prior.id, [heading], owner)
  const add = (items: typeof one[]) => domain.act('appendDocSources', { id, items }, human(owner))
  const results = await Promise.all([add([one]), add([one, two])])
  expect(results.map(result => ok<{ added: number }>(result).value.added).reduce((a, b) => a + b)).toBe(2)
  expect(head()?.blocks[0]).toEqual(heading)
  expect(head()?.text?.split(one.sourceUrl)).toHaveLength(2)
  expect(head()?.text?.split(two.sourceUrl)).toHaveLength(2)
})

it('refuses malformed batches and missing, inaccessible or trashed pages without creating content', async () => {
  const { id, domain, owner, human, guest, head } = await page('Original')
  const before = head()
  for (const items of [[], [one, { ...two, text: ' ' }], [one, { ...two, sourceUrl: 'file:///tmp/example' }],
    [{ ...one, sourceUrl: 'https://user@example.org' }]]) {
    expect((await domain.act('appendDocSources', { id, items }, human(owner))).ok).toBe(false)
  }
  const action = { id, items: [one] }
  expect((await domain.act('appendDocSources', { ...action, id: 'missing' }, human(owner))).ok).toBe(false)
  expect((await domain.act('appendDocSources', action, human(guest))).ok).toBe(false)
  ok(await domain.act('deleteDoc', { id }, human(owner)))
  expect((await domain.act('appendDocSources', action, human(owner))).ok).toBe(false)
  expect(head()).toEqual(before)
})

it('reopens an initially empty page and deduplicates links with punctuation and URL labels', async () => {
  const { id, domain, owner, human, head } = await page('')
  const items = [{ sourceUrl: 'https://example.org/(item)!', text: 'https://example.org/label' }]
  const submit = () => domain.act('appendDocSources', { id, items }, human(owner))
  expect(ok(await submit()).value).toMatchObject({ added: 1 })
  expect(head()?.text).toBe('- [https://example.org/label](https://example.org/%28item%29!)')
  expect(ok(await submit()).value).toMatchObject({ added: 0, skipped: 1 })
})
