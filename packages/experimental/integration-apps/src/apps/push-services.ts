/** Owner-bound browser notifications and WebSub subscriber controls. */
import { defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, AuthField, AuthMethod } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const destination = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u)
const statusTitle = { en: 'Subscription status', zh: '订阅状态' }
const statusView = {
  id: 'subscription', operation: 'subscription.status', title: statusTitle, input: {},
  empty: { en: 'No subscription', zh: '暂无订阅' },
}
const uuid = z.uuid()

function credential(context: AppContext, key: string, schema: z.ZodType<string>): string {
  const result = schema.safeParse(context.secret(key))
  if (!result.success) throw new IntegrationError('Check the connection field ' + key + '.', 'INTEGRATION_INVALID_INPUT')
  return result.data
}

function secured(auth: AuthMethod, fields: AuthField[]): AuthMethod {
  return {
    ...auth, fields: [...auth.fields, ...fields],
    authorize(request, values) {
      if (new URL(request.url).protocol !== 'https:' || !values['token']?.trim()) {
        throw new IntegrationError('Enter an HTTPS address and token.', 'INTEGRATION_INVALID_INPUT')
      }
      return auth.authorize(request, values)
    },
  }
}

const pushAuth = secured(tokenAuth({
  prefix: 'Key ',
  help: {
    en: 'Enter the OneSignal App API key and IDs for a consenting browser subscription. Choose a public device label.',
    zh: '填写 OneSignal 应用 API 密钥和已同意接收通知的浏览器订阅标识。设备标签对使用者可见。',
  },
}), [
  { key: 'appId', kind: 'text', label: { en: 'App ID', zh: '应用 ID' } },
  { key: 'userId', kind: 'secret', label: { en: 'OneSignal ID', zh: 'OneSignal 用户 ID' } },
  { key: 'subscriptionId', kind: 'secret', label: { en: 'Subscription ID', zh: '订阅 ID' } },
  { key: 'device', kind: 'text', label: { en: 'Device label', zh: '设备标签' } },
])

async function browser(context: AppContext) {
  const app = credential(context, 'appId', uuid)
  const user = credential(context, 'userId', uuid)
  const subscription = credential(context, 'subscriptionId', uuid)
  const device = credential(context, 'device', destination)
  const result = await context.http.json(z.object({
    identity: z.object({ onesignal_id: z.literal(user) }),
    subscriptions: z.array(z.object({
      id: z.string(), app_id: z.string().optional(), type: z.string(), enabled: z.boolean(), notification_types: z.number().optional(),
    })),
  }), { path: 'apps/{app}/users/by/onesignal_id/{user}', params: { app, user } })
  const row = result.subscriptions.find(item => item.id === subscription)
  if (!row || (row.app_id !== undefined && row.app_id !== app)
    || !['ChromePush', 'FirefoxPush', 'SafariPush', 'SafariLegacyPush'].includes(row.type)) {
    throw new IntegrationError('Choose an existing browser subscription in this app.', 'INTEGRATION_NOT_ALLOWED')
  }
  return { device, type: row.type, enabled: row.enabled && (row.notification_types === undefined || row.notification_types > 0) }
}

const push = defineApp({
  id: 'web-push', name: 'Web Push', family: 'messages', cost: 'own-account',
  summary: { en: 'Browser notifications via OneSignal', zh: '通过 OneSignal 发送浏览器通知' },
  server: { kind: 'fixed', url: 'https://api.onesignal.com' }, auth: [pushAuth],
  async check(context) { return { account: (await browser(context)).device } },
  operations: [
    operation({
      id: 'subscription.status', title: statusTitle, effect: 'read', input: z.strictObject({}),
      description: 'Read the configured browser device label, browser push type and opt-in status.',
      async run(context) { return { data: [await browser(context)] } },
    }),
    operation({
      id: 'notifications.send', title: { en: 'Send web push', zh: '发送浏览器通知' }, effect: 'send',
      description: 'Notify the single configured browser. Use the exact device label from subscription.status. Requires approval.',
      input: z.strictObject({
        device: destination, title: z.string().trim().min(1).max(100), text: z.string().trim().min(1).max(500),
      }),
      preview: ({ device, title, text }) => 'Web Push · ' + device + '\n' + title + '\n\n' + text,
      async run(context, { device, title, text }) {
        if (device !== credential(context, 'device', destination) || !(await browser(context)).enabled) {
          throw new IntegrationError('Confirm the configured browser and its push permission.', 'INTEGRATION_NOT_ALLOWED')
        }
        const response = await context.http.send({
          method: 'POST', path: 'notifications', query: { c: 'push' },
          json: {
            app_id: credential(context, 'appId', uuid), include_subscription_ids: [credential(context, 'subscriptionId', uuid)],
            isAnyWeb: true, headings: { en: title }, contents: { en: text },
          },
        })
        const error = new IntegrationError('Check the OneSignal dashboard before retrying.', 'INTEGRATION_BAD_ANSWER', { uncertain: true })
        let body: unknown
        try {
          body = JSON.parse(response.text())
        } catch (_invalidJson) {
          throw error
        }
        const receipt = z.object({ id: uuid, errors: z.array(z.unknown()).max(0).nullish() }).safeParse(body)
        if (!receipt.success) throw error
        return { data: { device, accepted: true, notificationId: receipt.data.id } }
      },
    }),
  ],
  presentation: {
    accent: '#e34947', views: [statusView],
    results: { 'subscription.status': { kind: 'items', title: 'device', details: ['type', 'enabled'] } },
    drafts: { 'notifications.send': { kind: 'entry', place: 'device', title: 'title', text: 'text' } },
  },
  examples: [
    { en: 'Is my browser subscribed?', zh: '我的浏览器已订阅吗？' },
    { en: 'Draft a browser notification for the release', zh: '起草一条版本发布的浏览器通知' },
  ],
  tested: 'OneSignal HTTPS fixtures',
})

const subscriberAuth = secured(tokenAuth({
  help: {
    en: 'Use a dedicated WebSub subscriber gateway token and its configured public feed label.',
    zh: '使用专用 WebSub 订阅网关令牌和网关配置的公开订阅源标签。',
  },
}), [{ key: 'feed', kind: 'text', label: { en: 'Feed label', zh: '订阅源标签' } }])

async function status(context: AppContext) {
  const feed = credential(context, 'feed', destination)
  return await context.http.json(z.object({
    feed: z.literal(feed), active: z.boolean(), pending: z.enum(['subscribe', 'unsubscribe']).nullable(),
    expiresAt: z.number().int().nullable(), deliveries: z.number().int().nonnegative(), lastDelivery: z.number().int().nullable(),
  }), { path: 'status' })
}

const subscription = operation({
  id: 'subscription.change', title: { en: 'Change subscription', zh: '更改订阅' }, effect: 'send',
  description: 'Request WebSub subscription, renewal or cancellation for the configured feed. Check status after hub verification.',
  input: z.strictObject({ feed: destination, mode: z.enum(['subscribe', 'unsubscribe']) }),
  preview: ({ feed, mode }) => 'WebSub · ' + mode + ' · ' + feed,
  async run(context, { feed, mode }) {
    if (feed !== credential(context, 'feed', destination)) {
      throw new IntegrationError('Use the configured feed label.', 'INTEGRATION_NOT_ALLOWED')
    }
    const response = await context.http.send({ method: 'POST', path: 'subscription', json: { feed, mode } })
    if (response.status !== 202) {
      throw new IntegrationError('Check subscriber status before retrying.', 'INTEGRATION_BAD_ANSWER', { uncertain: true })
    }
    return { data: { feed, mode, accepted: true, next: 'subscription.status' } }
  },
})

const websub = defineApp({
  id: 'websub', name: 'WebSub', family: 'feeds', cost: 'free',
  summary: { en: 'Verified hub subscriptions and delivery activity', zh: '已验证的中心订阅和投递动态' },
  server: { kind: 'self-hosted', placeholder: 'https://subscriber.example.org' }, auth: [subscriberAuth],
  async check(context) { return { account: (await status(context)).feed } },
  operations: [
    operation({
      id: 'subscription.status', title: statusTitle, effect: 'read', input: z.strictObject({}),
      description: 'Read the configured WebSub callback lease, pending verification and signed delivery count.',
      async run(context) { return { data: [await status(context)] } },
    }),
    subscription,
  ],
  presentation: {
    accent: '#297a54', views: [statusView],
    results: { 'subscription.status': { kind: 'items', title: 'feed', details: ['active', 'pending', 'deliveries'] } },
    drafts: { 'subscription.change': { kind: 'entry', title: 'mode', place: 'feed' } },
  },
  events: {
    triggers: [{
      id: 'feed.updated', title: { en: 'Signed feed update', zh: '已签名的订阅源更新' },
      fields: { feed: { en: 'Feed', zh: '订阅源' }, count: { en: 'Deliveries since last check', zh: '上次检查以来的投递数' } },
    }],
    async poll(context, cursor) {
      const { feed, deliveries, lastDelivery } = await status(context)
      const previous = Number(cursor)
      const events = lastDelivery !== null && deliveries > previous ? [{
        id: feed + '/' + String(lastDelivery) + '/' + String(deliveries), trigger: 'feed.updated',
        at: lastDelivery, title: feed, subject: feed, data: { feed, count: deliveries - previous },
      }] : []
      return { cursor: String(deliveries), events }
    },
  },
  examples: [
    { en: 'Check the WebSub lease', zh: '检查 WebSub 订阅有效期' },
    { en: 'Renew the configured feed subscription', zh: '续订已配置的订阅源' },
  ],
  tested: 'Signed subscriber callbacks and hub fixtures',
})

/** Browser and WebSub connections with a single owner-configured target. */
export const pushServiceApps: AppDefinition[] = [push, websub]
