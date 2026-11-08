/** Public Youku page-state readers. */
import { describe, expect, it, vi } from 'vitest'
import { youkuCreatorInputs, youkuHomeRoutes } from '../../src/platform-batches/wave4/d01-youku.ts'

const video = 'XNjM3ODU3NDIxNg=='
const account = 'UNDg0NTA2OTY0'

function html(data: unknown): string {
  return '<script>window.__INITIAL_DATA__ = ' + JSON.stringify(data) + ';window.__ENV__="production";</script>'
}

describe('Youku public pages', () => {
  it('reads the home recommendation carousel and skips unrelated promotions', () => {
    const parse = youkuHomeRoutes[0]?.parse
    if (!parse) throw new Error('Missing recommendation reader')
    const card = { title: '包含 undefined 的标题', action: { type: 'JUMP_TO_VIDEO', value: video } }
    const module = { components: [
      { typeName: 'YK_AD_COMPONENT', itemList: [card] },
      { typeName: 'KU_FLIX_LUNBO_V2', itemList: [card, card, { title: '推广', action: { type: 'JUMP_TO_URL', value: 'https://external.test' } }] },
    ] }
    expect(parse(html({ pageMap: { nodeKey: 'WEBHOME' }, moduleList: [module], unused: '$sentinel' }).replace('"$sentinel"', 'undefined')))
      .toEqual([{ id: video, title: card.title, url: 'https://v.youku.com/v_show/id_' + video + '.html' }])
    expect(() => parse(html({ pageMap: { nodeKey: 'WEBMOVIE' }, moduleList: [module] }))).toThrow('home recommendations are unavailable')
    expect(() => parse('<html>Sign in</html>')).toThrow('page state is unavailable')
  })

  it('returns the selected creator’s uploads and rejects a page for a different creator', async () => {
    const reader = youkuCreatorInputs[0]?.[1]
    if (!reader?.readFixed) throw new Error('Missing creator reader')
    const url = reader.resolve(account, 'F5')
    if (!url) throw new Error('Missing creator URL')
    expect(url.href).toBe('https://www.youku.com/profile/index?uid=' + account)
    expect(reader.resolve('https://external.test', 'F5')).toBeUndefined()
    const item = { videoId: video, videoLink: '//v.youku.com/v_show/id_' + video + '.html?track=1', title: '作者作品', subTitle: '2024-2-27 14:31' }
    const componentList = [{ componentId: 'pc-profile-video', moduleList: [{ data: item }] }]
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(html({ data: { userIds: { uid: account }, componentList } })))
      .mockResolvedValueOnce(new Response(html({ data: { userIds: { uid: 'UNTg2NTU4MDQ4' }, componentList } })))
    await expect(reader.readFixed(url, fetcher)).resolves.toEqual([{
      id: video, title: item.title, url: 'https://v.youku.com/v_show/id_' + video + '.html', publishedAt: '2024-02-27T14:31:00+08:00',
    }])
    await expect(reader.readFixed(url, fetcher)).rejects.toThrow('did not match the selected account')
  })
})
