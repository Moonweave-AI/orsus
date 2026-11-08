import { describe, expect, it } from 'vitest'
import { parseFeed } from '../src/parse.ts'

describe('parseFeed', () => {
  it('parses RSS items and resolves links', () => {
    expect(parseFeed('<rss><channel><item><guid>one</guid><title>News</title><link>/news</link><description>Details</description></item></channel></rss>', 'https://example.org/feed')).toEqual([
      { id: 'one', title: 'News', url: 'https://example.org/news', summary: 'Details' },
    ])
  })

  it('decodes entities in RSS titles and links', () => {
    expect(parseFeed('<rss><channel><item><guid>one</guid><title>News &amp; updates</title><link>https://example.org/?a=1&amp;b=2</link></item></channel></rss>', 'https://example.org/feed')).toEqual([
      { id: 'one', title: 'News & updates', url: 'https://example.org/?a=1&b=2' },
    ])
  })

  it('accepts publisher RSS descriptions with an HTML doctype in CDATA', () => {
    const description = '<!DOCTYPE html><p>Release details</p>'
    expect(parseFeed(`<rss><channel><item><guid>one</guid><title>Release</title><description><![CDATA[${description}]]></description></item></channel></rss>`, 'https://example.org/feed')).toEqual([
      { id: 'one', title: 'Release', summary: description },
    ])
  })

  it('parses RDF items in the declared channel sequence', () => {
    const feed = `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:s="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <s:channel><s:items><r:Seq><r:li r:resource="b"/><r:li r:resource="a"/></r:Seq></s:items></s:channel>
      <s:item r:about="a"><s:title>A</s:title><s:link>/a</s:link></s:item>
      <s:item r:about="b"><s:title>B</s:title><s:link>/b</s:link><dc:date>2026-01-01</dc:date></s:item>
    </r:RDF>`
    expect(parseFeed(feed, 'https://example.org/feed')).toEqual([
      { id: 'b', title: 'B', url: 'https://example.org/b', publishedAt: '2026-01-01' },
      { id: 'a', title: 'A', url: 'https://example.org/a' },
    ])
  })

  it('parses Atom alternate links', () => {
    expect(parseFeed('<feed><entry><id>entry</id><title>Title</title><link rel="alternate" href="/entry"/><published>2026-01-01</published></entry></feed>', 'https://example.org/feed')).toEqual([
      { id: 'entry', title: 'Title', url: 'https://example.org/entry', publishedAt: '2026-01-01' },
    ])
  })

  it('parses JSON Feed and omits unsafe links', () => {
    expect(parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', items: [{ id: 'a', title: 'A', url: 'javascript:alert(1)' }] }), 'https://example.org/feed')).toEqual([{ id: 'a', title: 'A' }])
  })

  it('rejects entity declarations and malformed XML', () => {
    expect(() => parseFeed('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss>&x;</rss>', 'https://example.org')).toThrow()
    expect(() => parseFeed('<!-- <![CDATA[ --> <!DOCTYPE rss><rss/> <!-- ]]> -->', 'https://example.org')).toThrow('XML declarations')
    expect(() => parseFeed('<rss><channel></rss>', 'https://example.org')).toThrow()
  })
})
