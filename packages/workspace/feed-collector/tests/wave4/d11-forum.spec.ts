import { describe, expect, it } from 'vitest'
import { tripadvisorForumInputs } from '../../src/platform-batches/wave4/d11.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const tokyo = 'https://www.tripadvisor.com/ShowForum-g298184-i861-Tokyo_Tokyo_Prefecture_Kanto.html'
const topic = '/ShowTopic-g298184-i861-k17000000-Hakone_day_trip_from_Tokyo-Tokyo_Tokyo_Prefecture_Kanto.html'
const otherTopic = '/ShowTopic-g294232-i525-k17000001-Japan-Japan.html'

function fixture(...topics: string[]) {
  return `<link rel="canonical" href="${tokyo}">
    <table><thead><tr><th>Forum</th><th>Topic</th><th>Replies</th><th>Last post</th></tr></thead>
    <tbody>${topics.map(href => `<tr><td>Tokyo</td><td><a href="${href}">Hakone day trip from Tokyo</a></td><td>4</td><td>Today</td></tr>`).join('')}</tbody></table>`
}

describe('Tripadvisor destination forum reader', () => {
  const adapter = tripadvisorForumInputs[0]?.[1]
  const target = adapter?.resolve(tokyo, 'F3')
  if (!target || !adapter?.readFixed) throw new Error('Missing Tripadvisor forum reader')
  const read = adapter.readFixed

  it('resolves only an exact destination forum for F3', () => {
    expect(target.href).toBe(tokyo)
    expect(adapter.resolve(tokyo, 'F5')).toBeUndefined()
    expect(adapter.resolve(tokyo.replace('www.tripadvisor.com', 'example.org'), 'F3')).toBeUndefined()
    expect(adapter.resolve(`https://www.tripadvisor.com${topic}`, 'F3')).toBeUndefined()
  })

  it('retains same-board topics once and rejects a different canonical forum', async () => {
    await expect(read(target, async (request) => {
      expect(requestUrl(request)).toBe(tokyo)
      return new Response(fixture(otherTopic, `${topic}?from=board`, topic))
    })).resolves.toEqual([{ id: '17000000', title: 'Hakone day trip from Tokyo', url: `https://www.tripadvisor.com${topic}` }])
    await expect(read(target, async () => new Response(fixture(topic).replace('i861-Tokyo', 'i862-Tokyo')))).rejects.toThrow('forum identity')
  })

  it('fails closed on provider denial or a non-forum response', async () => {
    await expect(read(target, async () => new Response('', { status: 403 }))).rejects.toThrow('HTTP 403')
    await expect(read(target, async () => new Response(`<link rel="canonical" href="${tokyo}"><h1>Tokyo Travel Forum</h1>`))).rejects.toThrow('table unavailable')
  })
})
