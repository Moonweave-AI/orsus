/**
 * Mattermost: teams, channels, threads, messages, and reactions through REST API v4.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation, secretMatches, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, EventSource, LocalText, OperationDefinition, WebhookDelivery,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { perPageStyle } from './shared.ts'

const PAGES = perPageStyle(60, 0)

const User = z.object({ id: z.string(), username: z.string() })
const Team = z.object({
  id: z.string(),
  name: z.string(),
  display_name: z.string(),
  description: z.string().nullish(),
})
const Channel = z.object({
  id: z.string(),
  team_id: z.string(),
  name: z.string(),
  display_name: z.string(),
  type: z.string(),
  header: z.string().nullish(),
  purpose: z.string().nullish(),
  last_post_at: z.number().nullish(),
  delete_at: z.number().default(0),
})
const Post = z.object({
  id: z.string(),
  channel_id: z.string(),
  user_id: z.string(),
  root_id: z.string().default(''),
  message: z.string(),
  file_ids: z.array(z.string()).optional(),
  create_at: z.number(),
  update_at: z.number().nullish(),
  delete_at: z.number().default(0),
})
const PostList = z.object({
  order: z.array(z.string()),
  posts: z.record(z.string(), Post),
})
const Reaction = z.object({
  user_id: z.string(),
  post_id: z.string(),
  emoji_name: z.string(),
})

const id = z.string().regex(/^[a-z0-9]{1,64}$/iu).describe('Mattermost object id')

function orderedPosts(body: z.infer<typeof PostList>): readonly z.infer<typeof Post>[] {
  const result: z.infer<typeof Post>[] = []
  for (const postId of body.order) {
    const post = body.posts[postId]
    if (post !== undefined) result.push(post)
  }
  return result
}

const formatPostMessage = (post: z.infer<typeof Post>): string => {
  const fileCount = post.file_ids?.length ?? 0
  const fileTag = fileCount > 0 ? `[附件×${String(fileCount)}]` : ''
  return clip([post.message.trim(), fileTag].filter(Boolean).join(' '))
}

const postRow = (post: z.infer<typeof Post>) => ({
  id: post.id,
  channelId: post.channel_id,
  userId: post.user_id,
  rootId: post.root_id,
  message: formatPostMessage(post),
  created: new Date(post.create_at).toISOString(),
})

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'teams.list',
    title: { en: 'List teams', zh: '列出团队' },
    description: 'List Mattermost teams the account belongs to. Returns team id, name, display name, and description.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const teams = await http.json(z.array(Team), { path: 'api/v4/users/me/teams' })
      return {
        more: teams.length > maxItems,
        data: teams.slice(0, maxItems).map(team => ({
          id: team.id,
          name: team.name,
          displayName: team.display_name,
          description: clip(team.description, 200),
        })),
      }
    },
  }),
  operation({
    id: 'channels.list',
    title: { en: 'List channels', zh: '列出频道' },
    description: 'List Mattermost channels the account belongs to in one team or across all teams. Returns channel id, name, type, header, and purpose.',
    effect: 'read',
    input: z.strictObject({ teamId: id.optional().describe('Team id from teams.list; omit to list channels across all teams') }),
    async run({ http, maxItems }, input) {
      const channels = await http.json(z.array(Channel), input.teamId === undefined
        ? { path: 'api/v4/users/me/channels' }
        : { path: 'api/v4/users/me/teams/{teamId}/channels', params: { teamId: input.teamId } })
      const active = channels.filter(channel => channel.delete_at === 0)
      return {
        more: active.length > maxItems,
        data: active.slice(0, maxItems).map(channel => ({
          id: channel.id,
          name: channel.name,
          displayName: channel.display_name,
          type: channel.type,
          header: clip(channel.header, 200),
          purpose: clip(channel.purpose, 200),
        })),
      }
    },
  }),
  operation({
    id: 'posts.recent',
    title: { en: 'Read recent messages', zh: '读取最近消息' },
    description: 'Read recent messages across the Mattermost channels the account belongs to, newest first, with channel names and authors.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const channels = await http.json(z.array(Channel), { path: 'api/v4/users/me/channels' })
      const active = channels
        .filter(channel => channel.delete_at === 0 && (channel.last_post_at ?? 0) > 0)
        .toSorted((left, right) => (right.last_post_at ?? 0) - (left.last_post_at ?? 0))
        .slice(0, 5)
      const channelNames = new Map(active.map(channel => [channel.id, channel.display_name || channel.name]))
      const postsById = new Map<string, z.infer<typeof Post>>()
      for (const channel of active) {
        const list = await http.json(PostList, {
          path: 'api/v4/channels/{channelId}/posts',
          params: { channelId: channel.id },
          query: { per_page: Math.min(maxItems, 20) },
        })
        for (const post of orderedPosts(list)) {
          if (post.delete_at === 0) postsById.set(post.id, post)
        }
      }
      const sorted = [...postsById.values()].toSorted((left, right) => right.create_at - left.create_at)
      const selected = sorted.slice(0, maxItems)
      const userIds = [...new Set(selected.map(post => post.user_id))]
      const names = new Map<string, string>()
      if (userIds.length > 0) {
        const users = await http.json(z.array(User), { method: 'POST', path: 'api/v4/users/ids', json: userIds })
        for (const user of users) names.set(user.id, user.username)
      }
      return {
        more: sorted.length > maxItems,
        data: selected.map(post => ({
          ...postRow(post),
          channel: channelNames.get(post.channel_id) ?? post.channel_id,
          author: names.get(post.user_id) ?? post.user_id,
        })),
      }
    },
  }),
  operation({
    id: 'posts.list',
    title: { en: 'List channel posts', zh: '列出频道消息' },
    description: 'List recent posts in a Mattermost channel across pages, newest first.',
    effect: 'read',
    input: z.strictObject({ channelId: id.describe('Channel id from channels.list') }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => orderedPosts(PostList.parse(body)),
        { path: 'api/v4/channels/{channelId}/posts', params: { channelId: input.channelId } },
        PAGES,
        maxItems,
      )
      return { more, data: items.map(postRow) }
    },
  }),
  operation({
    id: 'posts.thread',
    title: { en: 'Read a thread', zh: '阅读话题' },
    description: 'Read a Mattermost post and all replies in its thread in chronological order.',
    effect: 'read',
    input: z.strictObject({ postId: id.describe('Root or reply post id') }),
    async run({ http, maxItems }, input) {
      const list = await http.json(PostList, {
        path: 'api/v4/posts/{postId}/thread',
        params: { postId: input.postId },
      })
      const sorted = [...orderedPosts(list)].sort((left, right) => left.create_at - right.create_at)
      return {
        more: sorted.length > maxItems,
        data: sorted.slice(0, maxItems).map(postRow),
      }
    },
  }),
  operation({
    id: 'posts.search',
    title: { en: 'Search posts', zh: '搜索消息' },
    description: 'Search posts in a Mattermost team by keywords. Returns matching posts.',
    effect: 'read',
    input: z.strictObject({
      teamId: id.describe('Team id from teams.list'),
      query: z.string().min(1).describe('Search terms'),
    }),
    async run({ http, maxItems }, input) {
      const list = await http.json(PostList, {
        method: 'POST',
        path: 'api/v4/teams/{teamId}/posts/search',
        params: { teamId: input.teamId },
        json: { terms: input.query, is_or_search: false },
      })
      const posts = orderedPosts(list)
      return {
        more: posts.length > maxItems,
        data: posts.slice(0, maxItems).map(postRow),
      }
    },
  }),
  operation({
    id: 'posts.send',
    title: { en: 'Send a post', zh: '发送消息' },
    description: 'Send a message to a Mattermost channel, optionally replying inside an existing thread.',
    effect: 'send',
    input: z.strictObject({
      channelId: id.describe('Channel id from channels.list'),
      message: z.string().min(1),
      rootId: id.optional().describe('Root post id when replying in a thread'),
    }),
    preview: input => input.rootId === undefined
      ? `Post in Mattermost channel ${input.channelId}\n\n${input.message}`
      : `Reply in Mattermost channel ${input.channelId} (thread ${input.rootId})\n\n${input.message}`,
    // A reply joins the thread of `rootId`, so that post's channel counts as well.
    async locate({ http }, input) {
      if (input.rootId === undefined) return [input.channelId]
      const root = await http.json(Post, { path: 'api/v4/posts/{postId}', params: { postId: input.rootId } })
      return [input.channelId, root.channel_id]
    },
    async run({ http }, input) {
      const post = await http.json(Post, {
        method: 'POST',
        path: 'api/v4/posts',
        json: {
          channel_id: input.channelId,
          message: input.message,
          ...input.rootId === undefined ? {} : { root_id: input.rootId },
        },
      })
      return { data: postRow(post) }
    },
  }),
  operation({
    id: 'posts.edit',
    title: { en: 'Edit a post', zh: '编辑消息' },
    description: 'Replace the text of an existing Mattermost post.',
    effect: 'send',
    input: z.strictObject({
      postId: id.describe('Post id to edit'),
      message: z.string().min(1),
    }),
    preview: input => `Edit Mattermost post ${input.postId}\n\n${input.message}`,
    async run({ http }, input) {
      const post = await http.json(Post, {
        method: 'PUT',
        path: 'api/v4/posts/{postId}/patch',
        params: { postId: input.postId },
        json: { message: input.message },
      })
      return { data: postRow(post) }
    },
  }),
  operation({
    id: 'posts.delete',
    title: { en: 'Delete a post', zh: '删除消息' },
    description: 'Delete a Mattermost post permanently.',
    effect: 'delete',
    input: z.strictObject({ postId: id.describe('Post id to delete') }),
    preview: input => `Delete Mattermost post ${input.postId}`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/v4/posts/{postId}', params: { postId: input.postId } })
      return { data: { deleted: input.postId } }
    },
  }),
  operation({
    id: 'reactions.add',
    title: { en: 'Add a reaction', zh: '添加表情回应' },
    description: 'Add an emoji reaction to a Mattermost post using the current account.',
    effect: 'send',
    input: z.strictObject({
      postId: id.describe('Post id'),
      emojiName: z.string().regex(/^[\w+-]+$/u).describe('Emoji name without colons, such as thumbsup'),
    }),
    preview: input => `React with :${input.emojiName}: on Mattermost post ${input.postId}`,
    async run({ http }, input) {
      const me = await http.json(User, { path: 'api/v4/users/me' })
      const reaction = await http.json(Reaction, {
        method: 'POST',
        path: 'api/v4/reactions',
        json: { user_id: me.id, post_id: input.postId, emoji_name: input.emojiName },
      })
      return { data: { postId: reaction.post_id, emojiName: reaction.emoji_name } }
    },
  }),
]

const FIELDS = {
  id: { en: 'Post ID', zh: '消息 ID' },
  channelId: { en: 'Channel ID', zh: '频道 ID' },
  channel: { en: 'Channel', zh: '频道' },
  author: { en: 'Author', zh: '作者' },
  text: { en: 'Message', zh: '消息内容' },
} as const satisfies Record<string, LocalText>

const WebhookPayload = z.object({
  token: z.string().optional(),
  channel_id: z.string(),
  channel_name: z.string(),
  user_name: z.string(),
  post_id: z.string(),
  text: z.string(),
  timestamp: z.union([z.number(), z.string()]),
})

function parseWebhookBody(delivery: WebhookDelivery): unknown {
  const raw = new TextDecoder().decode(delivery.body)
  const contentType = delivery.headers['content-type'] ?? ''
  if (contentType.includes('application/x-www-form-urlencoded') || (!contentType.includes('json') && !raw.trimStart().startsWith('{'))) {
    return Object.fromEntries(new URLSearchParams(raw))
  }
  return JSON.parse(raw)
}

function postEvent(
  postId: string,
  channelId: string,
  channelName: string,
  author: string,
  text: string,
  at: number,
): AppEvent {
  return {
    id: `post.created/${postId}`,
    trigger: 'post.created',
    title: clip(text, 120),
    subject: channelName,
    at,
    ...author === '' ? {} : { actor: author },
    data: { id: postId, channelId, chat: channelId, channel: channelName, author, text: clip(text) },
  }
}

const events: EventSource = {
  triggers: [
    { id: 'post.created', title: { en: 'A message is posted', zh: '有新消息' }, fields: FIELDS },
  ],
  async poll(context: AppContext, cursor) {
    if (cursor === undefined) return { events: [], cursor: String(Date.now()) }
    const since = Number(cursor)
    const teams = await context.http.json(z.array(Team), { path: 'api/v4/users/me/teams' })
    const channelsById = new Map<string, z.infer<typeof Channel>>()
    for (const team of teams) {
      const channels = await context.http.json(z.array(Channel), {
        path: 'api/v4/users/me/teams/{teamId}/channels',
        params: { teamId: team.id },
      })
      for (const channel of channels) {
        if (channel.delete_at !== 0) continue
        if (channel.last_post_at != null && channel.last_post_at <= since) continue
        channelsById.set(channel.id, channel)
      }
    }
    const postsById = new Map<string, z.infer<typeof Post>>()
    for (const channelId of channelsById.keys()) {
      const list = await context.http.json(PostList, {
        path: 'api/v4/channels/{channelId}/posts',
        params: { channelId },
        query: { since },
      })
      for (const post of orderedPosts(list)) {
        if (post.delete_at === 0 && post.create_at > since) postsById.set(post.id, post)
      }
    }
    const sorted = [...postsById.values()].sort((left, right) => left.create_at - right.create_at)
    const userIds = [...new Set(sorted.map(post => post.user_id))]
    const names = new Map<string, string>()
    if (userIds.length > 0) {
      const users = await context.http.json(z.array(User), { method: 'POST', path: 'api/v4/users/ids', json: userIds })
      for (const user of users) names.set(user.id, user.username)
    }
    const found = sorted.map(post => postEvent(
      post.id,
      post.channel_id,
      channelsById.get(post.channel_id)?.name ?? post.channel_id,
      names.get(post.user_id) ?? '',
      formatPostMessage(post),
      post.create_at,
    ))
    const latest = found.at(-1)?.at
    return { events: found, cursor: latest === undefined ? cursor : String(latest) }
  },
  webhook: {
    setup: {
      en: 'In Mattermost open Integrations › Outgoing Webhooks, add the URL, pick JSON or form encoding, and copy the token as the secret.',
      zh: '在 Mattermost 中打开「集成 › 传出 Webhook」，添加指向此地址的 Webhook，选择 JSON 或表单格式，并将生成的令牌填作密钥。',
    },
    verify(delivery, secret) {
      try {
        const parsed = z.object({ token: z.string() }).safeParse(parseWebhookBody(delivery))
        return parsed.success && secretMatches(secret, parsed.data.token)
      } catch (_error: unknown) {
        // Malformed delivery bodies cannot carry a valid token.
        return false
      }
    },
    read(delivery) {
      let payload: z.infer<typeof WebhookPayload>
      try {
        payload = WebhookPayload.parse(parseWebhookBody(delivery))
      } catch (error: unknown) {
        throw new IntegrationError('The delivery is not in the expected format', 'INTEGRATION_BAD_ANSWER', { cause: error, problem: 'bad-answer' })
      }
      const rawTime = Number(payload.timestamp)
      const at = Number.isNaN(rawTime) ? Date.now() : rawTime >= 1_000_000_000_000 ? rawTime : rawTime * 1_000
      return [postEvent(payload.post_id, payload.channel_id, payload.channel_name, payload.user_name, payload.text, at)]
    },
  },
}

const presentation: AppPresentation = {
  accent: '#0058cc',
  views: [
    {
      id: 'recent',
      title: { en: 'Recent messages', zh: '最近消息' },
      operation: 'posts.recent',
      input: {},
      empty: { en: 'No recent messages', zh: '暂无最近消息' },
    },
    {
      id: 'channels',
      title: { en: 'Channels', zh: '频道' },
      operation: 'channels.list',
      input: {},
      empty: { en: 'No channels', zh: '暂无频道' },
    },
    {
      id: 'teams',
      title: { en: 'Teams', zh: '团队' },
      operation: 'teams.list',
      input: {},
      empty: { en: 'No teams', zh: '暂无团队' },
    },
  ],
  results: {
    'teams.list': { kind: 'items', title: 'displayName', details: ['name', 'description'] },
    'channels.list': { kind: 'items', title: 'displayName', details: ['name', 'purpose'] },
    'posts.recent': { kind: 'messages', author: 'author', text: 'message', at: 'created', place: 'channel' },
    'posts.list': { kind: 'messages', author: 'userId', text: 'message', at: 'created', place: 'channelId' },
    'posts.thread': { kind: 'messages', author: 'userId', text: 'message', at: 'created', place: 'channelId' },
    'posts.search': { kind: 'messages', author: 'userId', text: 'message', at: 'created', place: 'channelId' },
  },
  drafts: {
    'posts.send': { kind: 'message', to: ['channelId'], text: 'message' },
    'posts.edit': { kind: 'message', to: ['postId'], text: 'message' },
    'reactions.add': { kind: 'message', to: ['postId'], text: 'emojiName' },
  },
  scope: {
    title: { en: 'Channels', zh: '频道' },
    operation: 'channels.list',
    input: {},
    value: 'id',
    label: 'displayName',
    parameter: 'channelId',
  },
}

/** The Mattermost app. */
export const mattermost = defineApp({
  id: 'mattermost',
  name: 'Mattermost',
  summary: { en: 'Teams, channels, threads, and messages on your Mattermost server', zh: 'Mattermost 服务器上的团队、频道、话题与消息' },
  family: 'messages',
  cost: 'free',
  mark: 'mattermost',
  server: { kind: 'self-hosted', placeholder: 'https://chat.example.com' },
  auth: [tokenAuth({
    help: {
      en: 'In Mattermost open Profile › Security › Personal Access Tokens (or use a bot account token), create a token, and paste it here.',
      zh: '在 Mattermost 中打开「个人资料 › 安全 › 个人访问令牌」（或使用机器人令牌），创建令牌并粘贴到这里。',
    },
  })],
  operations,
  events,
  presentation,
  examples: [
    { en: 'Catch me up on threads in Engineering since this morning', zh: '帮我梳理工程频道今天上午以来的话题讨论' },
    { en: 'Search our Mattermost team for the latest deploy checklist', zh: '在团队消息中搜索最新的部署检查清单' },
    { en: 'Draft a short reply to the last question in Town Square', zh: '为广场频道里的最后一个问题起草简短回复' },
  ],
  tested: 'API v4 (documentation of December 2026)',
  async check({ http }) {
    const response = await http.send({ path: 'api/v4/users/me' })
    let user: z.infer<typeof User>
    try {
      user = User.parse(JSON.parse(response.text()))
    } catch (error: unknown) {
      throw new IntegrationError(
        'The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: error, problem: 'bad-answer', status: response.status },
      )
    }
    const version = response.headers['x-version-id']
    return { account: user.username, ...version === undefined ? {} : { version } }
  },
})
