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
      { id: 'one', title: 'Release', summary: description, excerpt: 'Release details', mediaType: 'article' },
    ])
  })

  it('extracts rich video, image gallery, and article metadata across RSS, Atom, and JSON Feed', () => {
    const videoRss = `<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
      <channel>
        <title>Dev Talks</title>
        <item>
          <guid>vid-1</guid>
          <title>Building Fast Agents</title>
          <link>https://www.youtube.com/watch?v=dQw4w9WgXcQ</link>
          <dc:creator>Ada Lovelace</dc:creator>
          <itunes:duration>12:45</itunes:duration>
          <description><![CDATA[<p>Deep dive into deterministic agent loops and low-latency tooling.</p>]]></description>
          <media:thumbnail url="https://cdn.example.org/thumb.jpg" />
          <category>AI</category>
        </item>
      </channel>
    </rss>`
    const [video] = parseFeed(videoRss, 'https://example.org/rss.xml')
    expect(video).toMatchObject({
      id: 'vid-1',
      title: 'Building Fast Agents',
      mediaType: 'video',
      author: 'Ada Lovelace',
      sourceName: 'Dev Talks',
      coverUrl: 'https://cdn.example.org/thumb.jpg',
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      durationSeconds: 765,
      durationText: '12:45',
      excerpt: 'Deep dive into deterministic agent loops and low-latency tooling.',
      tags: ['AI'],
    })

    const youtubeAtom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <title>YouTube Channel</title>
      <entry>
        <id>yt:video:abcdefghijk</id>
        <yt:videoId>abcdefghijk</yt:videoId>
        <title>Live Demo</title>
        <author><name>Channel Host</name></author>
        <link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk" />
        <published>2026-12-01T10:00:00Z</published>
      </entry>
    </feed>`
    const [ytItem] = parseFeed(youtubeAtom, 'https://www.youtube.com/feeds/videos.xml')
    expect(ytItem).toMatchObject({
      mediaType: 'video',
      author: 'Channel Host',
      sourceName: 'YouTube Channel',
      coverUrl: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
      videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
    })

    const galleryJson = JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: 'Design Shots',
      items: [{
        id: 'shot-1',
        title: 'Obsidian Workspace Concept',
        url: 'https://shots.example.org/1',
        summary: 'Minimal visual refresh.',
        authors: [{ name: 'Mina' }],
        image: 'https://cdn.example.org/shot-1.png',
        attachments: [
          { url: 'https://cdn.example.org/shot-2.png', mime_type: 'image/png' },
          { url: 'https://cdn.example.org/shot-3.png', mime_type: 'image/png' },
        ],
      }],
    })
    const [gallery] = parseFeed(galleryJson, 'https://shots.example.org/feed.json')
    expect(gallery).toMatchObject({
      mediaType: 'image',
      author: 'Mina',
      sourceName: 'Design Shots',
      coverUrl: 'https://cdn.example.org/shot-1.png',
      images: [
        'https://cdn.example.org/shot-1.png',
        'https://cdn.example.org/shot-2.png',
        'https://cdn.example.org/shot-3.png',
      ],
    })

    const articleRss = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel>
        <title>Engineering Notes</title>
        <item>
          <guid>art-1</guid>
          <title>Modern Feed Indexing</title>
          <link>https://eng.example.org/indexing</link>
          <dc:creator>Grace Hopper</dc:creator>
          <description><![CDATA[<p>Clean <b>HTML</b> summary &amp; overview.</p><img src="https://eng.example.org/cover.webp" />]]></description>
          <content:encoded><![CDATA[<p>Full article paragraph one.</p><p>Full article paragraph two.</p>]]></content:encoded>
        </item>
      </channel>
    </rss>`
    const [article] = parseFeed(articleRss, 'https://eng.example.org/feed.xml')
    expect(article).toMatchObject({
      mediaType: 'article',
      author: 'Grace Hopper',
      sourceName: 'Engineering Notes',
      coverUrl: 'https://eng.example.org/cover.webp',
      excerpt: 'Clean HTML summary & overview.',
      bodyText: 'Full article paragraph one.\n\nFull article paragraph two.',
    })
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
