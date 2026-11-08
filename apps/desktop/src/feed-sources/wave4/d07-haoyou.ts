/** Account follows exposed by the official Haoyou personal homepage. */
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://www.3839.com'
const API = `${ORIGIN}/app/hykb_web/api/api_user.php`

async function followPage(fetch: typeof globalThis.fetch, params: Record<string, string>): Promise<Record<string, unknown>> {
  const payload = await json(fetch, API, 'Haoyou following', {
    method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(params),
  })
  if (String(payload.code) === '0' && /登录错误|重新登录/.test(text(payload.msg))) throw new FeedAuthRequiredError()
  if (String(payload.code) !== '100') throw new Error('Haoyou rejected the account follows')
  return record(payload.result)
}

const following: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const [users, games, forums] = await Promise.all([
    followPage(sessionFetch, { ac: 'home_kifollowother2', vuid: '', page: '1' }),
    followPage(sessionFetch, { ac: 'gamesubscribe2', vuid: '', last: '0' }),
    followPage(sessionFetch, { ac: 'kisection_list2', view_uid: '', list_type: 'my_focus', last_id: '', cursor: '' }),
  ])
  const groups = [{
    type: 'author', rows: list(users.data, 'Haoyou followed authors'), idKey: 'uid', titleKey: 'nickname',
    prefix: `${ORIGIN}/zone/user/`, suffix: '', summary: '关注作者',
  }, {
    type: 'game', rows: list(record(games.data).list, 'Haoyou followed games'), idKey: 'gid', titleKey: 'appname',
    prefix: `${ORIGIN}/a/`, suffix: '.htm', summary: '关注游戏',
  }, {
    type: 'forum', rows: list(forums.data, 'Haoyou followed forums'), idKey: 'id', titleKey: 'title',
    prefix: 'https://bbs.3839.com/forum-', suffix: '.htm', summary: '关注论坛',
  }]
  const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (let index = 0; index < Math.max(...groups.map(group => group.rows.length)); index++) {
    for (const group of groups) {
      if (index >= group.rows.length) continue
      const entry = record(group.rows[index])
      const id = decimal(entry[group.idKey])
      const title = text(entry[group.titleKey])
      if (!id || !title) throw new Error('Haoyou returned an invalid followed resource')
      const resource = `${group.type}:${id}`
      if (!items.has(resource)) items.set(resource, { id: resource, title, url: `${group.prefix}${id}${group.suffix}`, summary: group.summary })
    }
  }
  return [...items.values()]
}

/** The current account's followed users, games and forums from the official first-page reads. */
export const haoyouFollowingCommand: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: ORIGIN,
  authCookies: { url: ORIGIN, names: ['Pauth', 'Uauth'] }, networkOrigins: [ORIGIN], maxRequests: 3,
  args: {}, fields: { summary: 'summary' }, read: following,
}
