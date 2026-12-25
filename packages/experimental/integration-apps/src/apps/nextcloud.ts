/**
 * Nextcloud app definition: WebDAV files under `/remote.php/dav/files/{user}/`, OCS shares, and Activity API v2.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent, EventSource, LocalText, OperationDefinition, PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { webdavDrafts, webdavOperations, webdavResults, webdavScope, type WebdavResolver } from '../protocols/webdav.ts'

const OCS_HEADERS = { 'ocs-apirequest': 'true', accept: 'application/json' } as const
const LINK_PAGES: PageStyle = { kind: 'link' }

const OcsUser = z.object({
  ocs: z.object({
    data: z.object({
      id: z.string().min(1),
    }),
  }),
})

const OcsCapabilities = z.object({
  ocs: z.object({
    data: z.object({
      version: z.object({
        string: z.string(),
      }),
    }),
  }),
})

const ActivityItem = z.object({
  activity_id: z.number().int(),
  app: z.string(),
  type: z.string(),
  user: z.string().nullish(),
  subject: z.string(),
  message: z.string().nullish(),
  object_type: z.string().nullish(),
  object_id: z.union([z.number(), z.string()]).nullish(),
  object_name: z.string().nullish(),
  link: z.string().nullish(),
  datetime: z.string(),
})

const OcsActivity = z.object({
  ocs: z.object({
    data: z.array(ActivityItem),
  }),
})

const ShareItem = z.object({
  id: z.union([z.string(), z.number()]),
  share_type: z.number(),
  path: z.string(),
  share_with: z.string().nullish(),
  share_with_displayname: z.string().nullish(),
  url: z.string().nullish(),
  permissions: z.number().nullish(),
  stime: z.number().nullish(),
  expiration: z.string().nullish(),
})

const OcsShares = z.object({
  ocs: z.object({
    data: z.array(ShareItem),
  }),
})

function nextcloudUser(context: AppContext): string {
  const user = context.connection.account.trim() || context.secret('user')?.trim() || ''
  if (user === '') throw new IntegrationError('The Nextcloud user name is missing', 'INTEGRATION_INVALID_INPUT')
  return user
}

const resolveNextcloud: WebdavResolver = (context, relativePath) => {
  const user = nextcloudUser(context)
  return relativePath === ''
    ? { path: 'remote.php/dav/files/{user}/', params: { user } }
    : { path: 'remote.php/dav/files/{user}/{+path}', params: { user, path: relativePath } }
}

function topFolderOf(rawPath: string | null | undefined): string {
  const clean = (rawPath ?? '').replace(/^\/+|\/+$/gu, '')
  if (clean === '') return ''
  return clean.split('/')[0] ?? ''
}

function activityRow(item: z.infer<typeof ActivityItem>): Record<string, string | number> {
  // Other apps' object names are not paths, so only a file places a row in a folder.
  const folder = item.object_type === 'files' ? topFolderOf(item.object_name) : ''
  return {
    id: item.activity_id,
    app: item.app,
    type: item.type,
    subject: item.subject,
    ...folder === '' ? {} : { folder },
    ...item.message == null || item.message === '' ? {} : { message: clip(item.message, 500) },
    ...item.user == null || item.user === '' ? {} : { actor: item.user },
    ...item.object_type == null || item.object_type === '' ? {} : { objectType: item.object_type },
    ...item.object_name == null || item.object_name === '' ? {} : { objectName: item.object_name },
    ...item.link == null || item.link === '' ? {} : { url: item.link },
    at: item.datetime,
  }
}

function toAppEvent(item: z.infer<typeof ActivityItem>): AppEvent {
  const actor = item.user ?? ''
  const link = item.link ?? ''
  const objectName = item.object_name ?? ''
  const objectType = item.object_type ?? ''
  const parsedAt = Date.parse(item.datetime)
  return {
    id: `activity/${item.activity_id}`,
    trigger: 'activity.recorded',
    title: item.subject,
    subject: objectName !== '' ? objectName : item.subject,
    ...link === '' ? {} : { url: link },
    at: Number.isNaN(parsedAt) ? 0 : parsedAt,
    ...actor === '' ? {} : { actor },
    data: {
      app: item.app,
      type: item.type,
      subject: item.subject,
      objectType,
      objectName,
      actor,
      url: link,
    },
  }
}

const nextcloudOcsOperations: readonly OperationDefinition[] = [
  operation({
    id: 'activity.list',
    title: { en: 'List recent activity', zh: '列出近期动态' },
    description: 'List recent Nextcloud activity across files and apps, newest first. Returns activity id, app, type, subject, actor, target, and timestamp.',
    effect: 'read',
    input: z.strictObject({
      filter: z.string().regex(/^[\w-]+$/u).optional().describe('Optional activity filter such as files, self, or all'),
    }),
    async run({ http, maxItems }, input) {
      const read = (body: unknown): readonly z.infer<typeof ActivityItem>[] => (
        body === null ? [] : OcsActivity.parse(body).ocs.data
      )
      const request = input.filter === undefined
        ? { path: 'ocs/v2.php/apps/activity/api/v2/activity', query: { limit: 50 }, headers: OCS_HEADERS, accept: [304] as const }
        : {
          path: 'ocs/v2.php/apps/activity/api/v2/activity/{filter}',
          params: { filter: input.filter },
          query: { limit: 50 },
          headers: OCS_HEADERS,
          accept: [304] as const,
        }
      const { items, more } = await http.list(read, request, LINK_PAGES, maxItems)
      return { more, data: items.map(activityRow) }
    },
  }),
  operation({
    id: 'shares.list',
    title: { en: 'List shares', zh: '列出共享' },
    description: 'List existing Nextcloud file and folder shares, optionally filtered to one folder or path. Returns share id, path, target, link, and expiration.',
    effect: 'read',
    input: z.strictObject({
      folder: z.string().min(1).optional().describe('Optional folder scope to filter shares inside'),
      path: z.string().min(1).optional().describe('Optional file or folder path to inspect shares for'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.json(OcsShares, {
        path: 'ocs/v2.php/apps/files_sharing/api/v1/shares',
        query: { path: input.path },
        headers: OCS_HEADERS,
      })
      const cleanFolder = input.folder?.replace(/^\/+|\/+$/gu, '')
      const items = cleanFolder === undefined || cleanFolder === ''
        ? response.ocs.data
        : response.ocs.data.filter((share) => {
          const rel = share.path.replace(/^\/+|\/+$/gu, '')
          return rel === cleanFolder || rel.startsWith(`${cleanFolder}/`)
        })
      return {
        more: items.length > maxItems,
        data: items.slice(0, maxItems).map((share) => {
          const folder = cleanFolder === undefined || cleanFolder === '' ? topFolderOf(share.path) : cleanFolder
          return {
            id: String(share.id),
            shareType: share.share_type,
            path: share.path,
            ...folder === '' ? {} : { folder },
            ...share.share_with == null || share.share_with === '' ? {} : { shareWith: share.share_with },
            ...share.share_with_displayname == null || share.share_with_displayname === '' ? {} : { recipient: share.share_with_displayname },
            ...share.url == null || share.url === '' ? {} : { url: share.url },
            ...share.permissions == null ? {} : { permissions: share.permissions },
            ...share.stime == null ? {} : { created: new Date(share.stime * 1000).toISOString() },
            ...share.expiration == null || share.expiration === '' ? {} : { expiration: share.expiration },
          }
        }),
      }
    },
  }),
]

const ACTIVITY_FIELDS = {
  app: { en: 'App', zh: '应用' },
  type: { en: 'Type', zh: '类型' },
  subject: { en: 'Summary', zh: '摘要' },
  objectType: { en: 'Item kind', zh: '对象类型' },
  objectName: { en: 'Item', zh: '对象' },
  actor: { en: 'Person', zh: '操作者' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

function parseActivityJson(text: string, status: number): readonly z.infer<typeof ActivityItem>[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error: unknown) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: error, problem: 'bad-answer', status })
  }
  const parsed = OcsActivity.safeParse(raw)
  if (!parsed.success) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: parsed.error, problem: 'bad-answer', status })
  }
  return parsed.data.ocs.data
}

const nextcloudEvents: EventSource = {
  triggers: [
    { id: 'activity.recorded', title: { en: 'New activity is recorded', zh: '有新的动态记录' }, fields: ACTIVITY_FIELDS },
  ],
  async poll({ http }, cursor) {
    if (cursor === undefined) {
      const response = await http.send({
        path: 'ocs/v2.php/apps/activity/api/v2/activity',
        query: { limit: 1 },
        headers: OCS_HEADERS,
        accept: [304],
      })
      if (response.status === 304 || response.bytes.byteLength === 0) return { events: [], cursor: '0' }
      const items = parseActivityJson(response.text(), response.status)
      const latest = items[0]?.activity_id
      const headerId = response.headers['x-activity-last-given']
      const nextCursor = latest !== undefined ? String(latest) : (headerId !== undefined && /^\d+$/u.test(headerId) ? headerId : '0')
      return { events: [], cursor: nextCursor }
    }
    const since = Number(cursor)
    const response = await http.send({
      path: 'ocs/v2.php/apps/activity/api/v2/activity',
      query: { since: cursor, sort: 'asc', limit: 100 },
      headers: OCS_HEADERS,
      accept: [304],
    })
    if (response.status === 304 || response.bytes.byteLength === 0) return { events: [], cursor }
    const items = parseActivityJson(response.text(), response.status)
    const fresh = items
      .filter(item => Number.isNaN(since) || item.activity_id > since)
      .sort((left, right) => left.activity_id - right.activity_id)
    const last = fresh.at(-1)
    return {
      events: fresh.map(toAppEvent),
      cursor: last === undefined ? cursor : String(last.activity_id),
    }
  },
}

const nextcloudPresentation: AppPresentation = {
  accent: '#0082c9',
  views: [
    {
      id: 'files',
      title: { en: 'Files', zh: '文件' },
      operation: 'files.list',
      input: {},
      empty: { en: 'No files in the root folder', zh: '根目录中暂无文件' },
    },
    {
      id: 'shared',
      title: { en: 'Shared', zh: '共享' },
      operation: 'shares.list',
      input: {},
      empty: { en: 'Nothing shared yet', zh: '暂无共享内容' },
    },
    {
      id: 'activity',
      title: { en: 'Activity', zh: '动态' },
      operation: 'activity.list',
      input: {},
      empty: { en: 'No recent activity', zh: '暂无近期动态' },
    },
  ],
  results: {
    ...webdavResults,
    'activity.list': { kind: 'items', title: 'subject', details: ['app', 'objectName'], person: 'actor', at: 'at', url: 'url' },
    'shares.list': { kind: 'items', title: 'path', at: 'created', url: 'url' },
  },
  drafts: webdavDrafts,
  scope: webdavScope,
}

/** The Nextcloud app. */
export const nextcloud = defineApp({
  id: 'nextcloud',
  name: 'Nextcloud',
  summary: { en: 'Files, folders, shares, and activity on your own Nextcloud server', zh: '自有 Nextcloud 服务器上的文件、文件夹、共享与动态' },
  family: 'files',
  cost: 'free',
  mark: 'nextcloud',
  server: { kind: 'self-hosted', placeholder: 'https://cloud.example.com' },
  auth: [
    basicAuth({
      helpPath: 'settings/user/security',
      help: {
        en: 'Open Personal settings › Security, create an app password under Devices & sessions, and enter your user name and app password here.',
        zh: '打开「个人设置 › 安全」，在「设备与会话」下创建应用密码，并在此填写用户名和应用密码。',
      },
    }),
  ],
  operations: [...webdavOperations(resolveNextcloud), ...nextcloudOcsOperations],
  events: nextcloudEvents,
  presentation: nextcloudPresentation,
  examples: [
    { en: 'Find the newest contract in Documents and summarize the key dates', zh: '在 Documents 文件夹中找到最新的合同并总结关键日期' },
    { en: 'Check what changed in our shared Launch folder since yesterday', zh: '查看自昨天以来共享的 Launch 文件夹有哪些改动' },
    { en: 'Save these meeting notes into Notes/2026-12-24.md on Nextcloud', zh: '将这份会议纪要保存到 Nextcloud 的 Notes/2026-12-24.md' },
  ],
  tested: 'Nextcloud 35 WebDAV and OCS Activity API v2 (documentation of December 2026)',
  async check({ http }) {
    const user = await http.json(OcsUser, { path: 'ocs/v1.php/cloud/user', headers: OCS_HEADERS })
    const capabilities = await http.json(OcsCapabilities, { path: 'ocs/v1.php/cloud/capabilities', headers: OCS_HEADERS })
    return { account: user.ocs.data.id, version: capabilities.ocs.data.version.string }
  },
})
