/** Douban FM's native playlist ranking page, with descriptions for the exact ranked playlists. */
import { z } from 'zod'
import type { FeedRoute } from '../../routes.ts'

const api = 'https://u6.kuwo.cn/cgi-bin/musicu.fcg'
const id = z.number().int().positive()
const ranking = z.object({ code: z.literal(0), request: z.object({ code: z.literal(0), data: z.object({
  rankType: z.literal(2), hasMore: z.boolean(), nextCursor: z.number().int().nonnegative(),
  playLists: z.array(z.object({ header: z.object({ id, name: z.string().trim().min(1), status: z.literal(0),
    desc: z.string(), update_time: z.number().int().positive().max(9_999_999_999),
    user_info: z.object({ uin: z.string().regex(/^[1-9]\d*$/), nick: z.string() }) }) })),
}) }) })

/** Current native playlist ranking page. The publisher uses request type 1 and response resource type 2 for playlists. */
export const doubanNativePlaylistRanking: FeedRoute = {
  sourceName: '豆瓣FM', flow: 'F4', url: api,
  postJson: JSON.stringify({ comm: { format: 'json', ct: '11', cv: '70010201', tmeAppID: 'fm' },
    request: { module: 'fm.mooRank.MooRankServer', method: 'ListRankContent', param: { rankType: 1, rankMid: '', cursor: 0 } } }),
  parse(body) {
    const data = ranking.parse(JSON.parse(body)).request.data
    const seen = new Set<number>()
    return data.playLists.map(({ header }) => {
      if (seen.has(header.id)) throw new Error('Duplicate Douban FM ranked playlist')
      seen.add(header.id)
      return { id: String(header.id), title: header.name, url: `https://doubanfm.kuwo.cn/m/playlist.html?id=${header.id}`,
        summary: [new Date(header.update_time * 1000).toISOString(), header.desc.trim()].filter(Boolean).join('\n') }
    })
  },
}
