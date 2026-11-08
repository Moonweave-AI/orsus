import { describe, expect, it } from 'vitest'
import { repositoryChannelInputs } from '../src/routes/repository-channel.ts'

describe('repository and channel inputs', () => {
  it('selects the requested repository and flow', () => {
    const git = repositoryChannelInputs.get('Git提交Release Atom')!
    expect(git.resolve('nodejs/node', 'F2')?.href).toBe('https://github.com/nodejs/node/commits.atom')
    expect(git.resolve('https://github.com/nodejs/node', 'F5')?.href).toBe('https://github.com/nodejs/node/releases.atom')
    expect(git.resolve('https://evil.example/nodejs/node', 'F5')).toBeUndefined()
    expect(git.resolve('nodejs/../other', 'F5')).toBeUndefined()
    expect(repositoryChannelInputs.get('GitHub Releases')!.resolve('nodejs/node', 'F2')).toBeUndefined()
  })

  it('selects a YouTube channel by ID or canonical URL', () => {
    const channel = repositoryChannelInputs.get('YouTube频道Atom')!
    const id = 'UC_x5XG1OV2P6uZZ5FSM9Ttw'
    expect(channel.resolve(id, 'F5')?.href).toBe(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`)
    expect(channel.resolve(`https://www.youtube.com/channel/${id}`, 'F2')?.href).toContain(id)
    expect(channel.resolve('https://youtube.com/@someone', 'F5')).toBeUndefined()
    expect(channel.resolve('UC_x5XG1OV2P6uZZ5FSM9Ttw&x=1', 'F5')).toBeUndefined()
  })
})
