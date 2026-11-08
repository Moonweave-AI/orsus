/** SSRN author updates stay inside the publisher's native author and paper scopes. */
import { expect, it, vi } from 'vitest'
import { ssrnAuthorUpdates } from '../../src/platform-batches/wave4/d10-ssrn.ts'

const url = new URL('https://api.ssrn.com/content/v1/authors/759326/papers/rss')
const rss = `<?xml version="1.0"?><rss version="2.0"><channel>
  <title>SSRN RSS for author with id 759326</title>
  <link>https://papers.ssrn.com/sol3/cf_dev/AbsByAuth.cfm?per_id=759326</link>
  <description>Newest 50 papers by author 759326 in RSS 2.0 format</description>
  <item><title>Paper 1</title><link>https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7596842</link><description>Paper abstract</description></item>
  <item><title>Paper 2</title><link>https://ssrn.com/abstract=7596841</link></item>
</channel></rss>`

it('accepts exact publisher author IDs, profiles and RSS links', () => {
  for (const input of [
    '759326', 'https://ssrn.com/author=759326',
    'https://papers.ssrn.com/sol3/cf_dev/AbsByAuth.cfm?per_id=759326',
    'https://papers.ssrn.com/content/v1/authors/759326/papers/rss',
  ]) expect(ssrnAuthorUpdates.resolve(input, 'F5')?.href).toBe(url.href)
  expect(ssrnAuthorUpdates.resolve('https://other.test/author=759326', 'F5')).toBeUndefined()
  expect(ssrnAuthorUpdates.resolve('759326', 'F4')).toBeUndefined()
})

it('requires the author channel title and canonical SSRN paper identities', async () => {
  const read = ssrnAuthorUpdates.readFixed
  if (!read) throw new Error('Missing SSRN author reader')
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(rss))
  await expect(read(url, fetcher)).resolves.toMatchObject([
    { id: '7596842', title: 'Paper 1', url: 'https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7596842', summary: 'Paper abstract' },
    { id: '7596841', title: 'Paper 2', url: 'https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7596841' },
  ])
  await expect(read(url, vi.fn<typeof fetch>().mockResolvedValue(new Response(rss.replace('id 759326', 'id 000001')))))
    .rejects.toThrow('Invalid SSRN author feed')
  await expect(read(url, vi.fn<typeof fetch>().mockResolvedValue(new Response(rss.replace('https://ssrn.com/abstract=', 'https://other.test/abstract=')))))
    .rejects.toThrow('Invalid SSRN author paper')
})
