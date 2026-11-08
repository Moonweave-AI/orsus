import { describe, expect, it } from 'vitest'
import { issuerProviders } from '../src/issuer-providers.ts'
import { inputSources } from '../src/input-routes.ts'
import { routes } from '../src/routes.ts'

/** Official flows with an issuer account or selected resource reader. */
const connected = [
  ['GitHub', 'F2'], ['GitHub', 'F6'],
  ['Codeberg', 'F2'],
  ['WordPress.com', 'F2'],
  ['Threads', 'F5'],
  ['Spotify', 'F2'], ['Spotify', 'F6'],
  ['Vimeo', 'F2'],
  ['Google Calendar更新', 'F2'],
  ['Google Drive变更流', 'F6'],
  ['Jira项目事件', 'F2'],
  ['Disqus公开讨论', 'F4'], ['Disqus公开讨论', 'F5'],
  ['Tumblr博客', 'F3'],
  ['Slack公开工作区公告', 'F3'], ['Slack公开工作区公告', 'F5'],
  ['Microsoft Teams频道公告', 'F3'], ['Microsoft Teams频道公告', 'F5'],
  ['Microsoft 365 Exchange Online', 'F5'], ['Microsoft 365 Exchange Online', 'F6'],
  ['Zoho Mail', 'F5'], ['Zoho Mail', 'F6'], ['Notion数据库更新', 'F5'],
  ['Google Drive变更流', 'F5'], ['Jira项目事件', 'F3'], ['Jira项目事件', 'F5'],
  ['Linear项目动态', 'F3'], ['Asana项目动态', 'F3'], ['Asana项目动态', 'F5'],
  ['Bluesky', 'F6'],
  ['SourceForge', 'F3'],
  ['GMX Mail', 'F5'], ['GMX Mail', 'F6'],
] as const

/** Official flows left unwired: skipped registration, or a selected resource that is not one fixed dataset. */
const unwired = [
  ['Twitch Clips', 'F2'], ['GitLab', 'F2'],
  ['SoundCloud', 'F2'], ['ClickUp动态', 'F2'], ['ClickUp动态', 'F3'], ['ClickUp动态', 'F5'],
  ['Apple Music', 'F6'], ['PeerTube', 'F2'], ['Pleroma Akkoma', 'F2'],
] as const

describe('official feed readers', () => {
  it('connects account reads and does not invent a fixed document for the rest', () => {
    expect(connected.length + unwired.length).toBe(42)
    for (const [name, flow] of connected) {
      const issuer = issuerProviders.find(provider => provider.flowsBySource[name]?.includes(flow))
      const input = inputSources.get(name)?.flows.includes(flow)
      const mailbox = name === 'GMX Mail' && (flow === 'F5' || flow === 'F6')
      expect(Boolean(issuer || input || mailbox), `${name} ${flow}`).toBe(true)
    }
    for (const [name, flow] of unwired) {
      expect(routes.some(route => route.sourceName === name && route.flow === flow), `${name} ${flow}`).toBe(false)
      expect(inputSources.get(name)?.flows.includes(flow) ?? false, `${name} ${flow}`).toBe(false)
    }
  })

  it('leaves ActivityPub home to the Mastodon-compatible account reader', () => {
    expect(routes.some(route => route.sourceName === 'ActivityPub实例' && route.flow === 'F2')).toBe(false)
    expect(inputSources.get('ActivityPub实例')?.flows).toEqual(['F5'])
  })
})
