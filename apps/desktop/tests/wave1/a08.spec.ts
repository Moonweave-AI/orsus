import { describe, expect, it } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a08.ts'

function page(value: unknown): string {
  return `<div data-page="${JSON.stringify(value).replaceAll('"', '&quot;')}"></div>`
}

describe('wave 1 group a08 desktop readers', () => {
  it('reads Naver Blog directory posts and skips a csrf or incomplete document', async () => {
    const source = feeds.find(entry => entry.sourceName === 'Naver Blog')
    const command = source?.commands.F4
    if (!command || command.driver !== 'local') throw new Error('Missing Naver Blog reader')
    const publishedAt = new Date(1_793_846_014_934).toISOString()
    const body = `)]}',\n${JSON.stringify({ result: { postList: [
      { logNo: 224465750465, title: ' 효신각 ', postUrl: 'https://blog.naver.com/doongking/224465750465', addDate: 1_793_846_014_934 },
      { logNo: 1, title: '' },
    ] } })}`
    const fetch = async () => new Response(body, { status: 200 })
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([
      { id: '224465750465', title: '효신각', url: 'https://blog.naver.com/doongking/224465750465', publishedAt },
    ])
    await expect(command.read({ page: null, args: {}, fetch: async () => new Response('{"result":{"code":"csrf"}}', { status: 200 }) })).rejects.toThrow('Invalid Naver Blog directory')
    await expect(command.read({ page: null, args: {}, fetch: async () => new Response('', { status: 403 }) })).rejects.toThrow('Naver Blog directory returned HTTP 403')
  })

  it('reads the Y Combinator job index and skips a posting without a company', async () => {
    const source = feeds.find(entry => entry.sourceName === 'Y Combinator Jobs')
    const command = source?.commands.F5
    if (!command || command.driver !== 'local') throw new Error('Missing Y Combinator reader')
    const html = page({ props: { jobs: [
      { id: 25984, title: ' Full Stack Engineer ', companySlug: 'givecampus', companyLastActiveAt: '2026-11-01' },
      { id: 2, title: 'Missing company' },
    ] } })
    expect(await command.read({ page: null, args: {}, fetch: async () => new Response(html, { status: 200 }) })).toEqual([
      { id: '25984', title: 'Full Stack Engineer', url: 'https://www.ycombinator.com/companies/givecampus', publishedAt: '2026-11-01' },
    ])
    await expect(command.read({ page: null, args: {}, fetch: async () => new Response('<html></html>', { status: 200 }) })).rejects.toThrow('Invalid Y Combinator jobs index')
    await expect(command.read({ page: null, args: {}, fetch: async () => new Response('', { status: 406 }) })).rejects.toThrow('Y Combinator jobs returned HTTP 406')
  })
})
