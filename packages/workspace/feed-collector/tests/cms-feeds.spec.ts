/** CMS discovery keeps the selected publication and rejects unrelated or malformed documents. */
import { describe, expect, it, vi } from 'vitest'
import { cmsFeedInput } from '../src/routes/cms-feeds.ts'

const feed = '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Selected publication</title><item><guid>post-1</guid><title>Article</title><link>https://publication.test/author/writer/article/</link><content:encoded><![CDATA[<p>Public article body</p>]]></content:encoded></item></channel></rss>'

describe('selected CMS feeds', () => {
  it('discovers the selected author feed and retains its public body', async () => {
    const url = new URL('https://publication.test/author/writer')
    const get = vi.fn(async (target: URL) => target.pathname.endsWith('/rss/') ? feed : '<head><link rel="canonical" href="https://publication.test/author/writer/"><link rel="alternate" type="application/rss+xml" title="Comments" href="/comments/feed/"><link rel="alternate" type="application/rss+xml" title="Writer" href="rss/"></head>')
    expect(await cmsFeedInput.read?.(url, get)).toMatchObject([{ id: 'post-1', content: { text: '<p>Public article body</p>', format: 'html' } }])
    expect(get.mock.calls.map(([target]) => target.href)).toEqual([url.href, 'https://publication.test/author/writer/rss/'])
  })

  it('reads a direct feed without issuing a discovery request', async () => {
    const get = vi.fn(async () => feed)
    expect(await cmsFeedInput.read?.(new URL('https://publication.test/feed/'), get)).toHaveLength(1)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('rejects another host and a missing feed without collecting page links', async () => {
    for (const html of ['<head><link rel="alternate" type="application/rss+xml" href="https://other.test/rss/"></head>', '<html><a href="/article/">Unrelated article</a></html>']) {
      const get = vi.fn(async () => html)
      await expect(cmsFeedInput.read?.(new URL('https://publication.test/'), get)).rejects.toThrow('same-origin feed')
      expect(get).toHaveBeenCalledTimes(1)
    }
  })

  it('preserves a verified empty feed and rejects malformed syndication', async () => {
    const url = new URL('https://publication.test/feed/')
    await expect(cmsFeedInput.read?.(url, async () => '<rss version="2.0"><channel><title>Empty publication</title></channel></rss>')).resolves.toEqual([])
    await expect(cmsFeedInput.read?.(url, async () => '<rss><channel>')).rejects.toThrow()
  })

  it('accepts public site selectors and rejects credentials and unrelated flows', () => {
    expect(cmsFeedInput.resolve('https://publication.test/?feed=rss2', 'F2')?.href).toBe('https://publication.test/?feed=rss2')
    expect(cmsFeedInput.resolve('https://publication.test/author/writer/', 'F5')?.pathname).toBe('/author/writer/')
    expect(cmsFeedInput.resolve('https://user:secret@publication.test/', 'F2')).toBeUndefined()
    expect(cmsFeedInput.resolve('http://publication.test/', 'F2')).toBeUndefined()
    expect(cmsFeedInput.resolve('https://publication.test/', 'F4')).toBeUndefined()
  })
})
