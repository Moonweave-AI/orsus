import { describe, expect, it } from 'vitest'
import { federatedAppInputs } from '../src/routes/federated-apps.ts'

describe('federated app inputs', () => {
  it.each([
    ['PeerTube', 'F5', 'https://video.example/c/creator', 'https://video.example/feeds/videos.xml?videoChannelName=creator'],
    ['Lemmy', 'F2', 'https://forum.example/c/news', 'https://forum.example/feeds/c/news.xml?sort=Hot'],
    ['Lemmy', 'F5', 'https://forum.example/u/news', 'https://forum.example/feeds/u/news.xml'],
  ] as const)('resolves %s resources', (name, flow, input, expected) => {
    const adapter = federatedAppInputs.get(name)!
    expect(adapter.flows).toContain(flow)
    expect(adapter.resolve(input, flow)?.href).toBe(expected)
    for (const bad of ['http://example.org/c/name', 'https://u:p@example.org/c/name', 'https://example.org:444/c/name', 'https://example.org/c/name?x=1', 'https://example.org/c/a/b']) {
      expect(adapter.resolve(bad, flow)).toBeUndefined()
    }
  })
})
