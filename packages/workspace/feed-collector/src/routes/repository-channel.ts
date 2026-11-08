/** Public repository and channel feeds selected by the user. */
import { Innertube, YTNodes } from 'youtubei.js'
import type { FeedInputAdapter } from '../input-routes.ts'

function repository(input: string): string | undefined {
  const match = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/?$/.exec(input)
  const owner = match?.[1]
  const name = match?.[2]
  if (!owner || !name || owner.startsWith('-') || owner.endsWith('-') || name === '.' || name === '..') return undefined
  return `${owner}/${name}`
}

const releases: FeedInputAdapter = {
  input: 'repository', flows: ['F5'], format: 'xml',
  resolve(input, flow) {
    const repo = repository(input)
    return repo && flow === 'F5' ? new URL(`https://github.com/${repo}/releases.atom`) : undefined
  },
}

const git: FeedInputAdapter = {
  input: 'repository', flows: ['F2', 'F5'], format: 'xml',
  resolve(input, flow) {
    const repo = repository(input)
    if (!repo || (flow !== 'F2' && flow !== 'F5')) return undefined
    return new URL(`https://github.com/${repo}/${flow === 'F2' ? 'commits' : 'releases'}.atom`)
  },
}

const channel: FeedInputAdapter = {
  input: 'channel', flows: ['F2', 'F5'], format: 'xml', fixedOrigin: 'https://www.youtube.com',
  resolve(input, flow) {
    if (flow !== 'F2' && flow !== 'F5') return undefined
    const match = /^(?:https:\/\/(?:www\.)?youtube\.com\/channel\/)?(UC[A-Za-z0-9_-]{22})\/?$/.exec(input)
    return match ? new URL(`https://www.youtube.com/feeds/videos.xml?channel_id=${match[1]}`) : undefined
  },
}

const youtube: FeedInputAdapter = {
  ...channel, flows: ['F5'], format: 'json', maxRequests: 2,
  async readFixed(url, fetcher) {
    const channelId = url.searchParams.get('channel_id')
    if (!channelId) throw new Error('Missing YouTube channel ID')
    const client = await Innertube.create({
      retrieve_player: false, generate_session_locally: true, retrieve_innertube_config: false, fetch: fetcher,
    })
    const page = await (await client.getChannel(channelId)).getVideos()
    return page.videos.flatMap((video) => {
      if (!(video instanceof YTNodes.LockupView) || video.content_type !== 'VIDEO' || !video.content_id || !video.metadata?.title?.text) return []
      return [{
        id: video.content_id, title: video.metadata.title.text,
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(video.content_id)}`,
      }]
    })
  },
}

/** Input-dependent public repository and channel routes. */
export const repositoryChannelInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['GitHub Releases', releases],
  ['Git提交Release Atom', git],
  ['YouTube频道Atom', channel],
  ['YouTube', youtube],
])
