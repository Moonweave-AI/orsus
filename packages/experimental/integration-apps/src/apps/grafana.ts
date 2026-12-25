/**
 * Grafana dashboards, data sources, annotations, and Alertmanager alerts and silences over the HTTP API.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, hmacMatches, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, CheckResult, LocalText, OperationDefinition, PageStyle, WebhookDelivery,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { parseSeenCursor, parseWebhookJson } from './shared.ts'

const SEARCH_PAGES: PageStyle = { kind: 'page', page: 'page', size: 'limit', first: 1, perPage: 100 }

const Health = z.object({
  database: z.string().nullish(),
  version: z.string().nullish(),
})

const User = z.object({
  login: z.string().nullish(),
  name: z.string().nullish(),
  email: z.string().nullish(),
})

const SearchHit = z.object({
  id: z.number().nullish(),
  uid: z.string(),
  title: z.string(),
  url: z.string().nullish(),
  type: z.string(),
  tags: z.array(z.string()).nullish(),
  isStarred: z.boolean().nullish(),
  folderUid: z.string().nullish(),
  folderTitle: z.string().nullish(),
})

const Panel = z.object({
  id: z.number().nullish(),
  title: z.string().nullish(),
  type: z.string().nullish(),
})

const DashboardResponse = z.object({
  meta: z.object({
    url: z.string().nullish(),
    folderUid: z.string().nullish(),
    folderTitle: z.string().nullish(),
    version: z.number().nullish(),
    updated: z.string().nullish(),
    updatedBy: z.string().nullish(),
  }).nullish(),
  dashboard: z.object({
    id: z.number().nullish(),
    uid: z.string(),
    title: z.string(),
    tags: z.array(z.string()).nullish(),
    version: z.number().nullish(),
    panels: z.array(Panel).nullish(),
  }),
})

const DataSource = z.object({
  id: z.number(),
  uid: z.string().nullish(),
  name: z.string(),
  type: z.string(),
  access: z.string().nullish(),
  url: z.string().nullish(),
  isDefault: z.boolean().nullish(),
  readOnly: z.boolean().nullish(),
})

const Annotation = z.object({
  id: z.number(),
  dashboardId: z.number().nullish(),
  dashboardUID: z.string().nullish(),
  panelId: z.number().nullish(),
  login: z.string().nullish(),
  email: z.string().nullish(),
  userName: z.string().nullish(),
  time: z.number(),
  timeEnd: z.number().nullish(),
  text: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
})

const AnnotationCreated = z.object({
  id: z.number(),
  message: z.string().nullish(),
})

const AlertStatus = z.object({
  state: z.string(),
  silencedBy: z.array(z.string()).nullish(),
  inhibitedBy: z.array(z.string()).nullish(),
})

const Alert = z.object({
  fingerprint: z.string(),
  startsAt: z.string(),
  endsAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
  generatorURL: z.string().nullish(),
  status: AlertStatus,
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()).nullish(),
})

const Matcher = z.object({
  name: z.string(),
  value: z.string(),
  isRegex: z.boolean(),
  isEqual: z.boolean().optional(),
})

const Silence = z.object({
  id: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  createdBy: z.string(),
  comment: z.string(),
  status: z.object({ state: z.string() }),
  matchers: z.array(Matcher),
})

const SilenceCreated = z.object({
  silenceID: z.string(),
})

const WebhookAlert = z.object({
  status: z.string(),
  fingerprint: z.string().nullish(),
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()).nullish(),
  startsAt: z.string(),
  endsAt: z.string().nullish(),
  generatorURL: z.string().nullish(),
})

const WebhookPayload = z.object({
  status: z.string(),
  alerts: z.array(WebhookAlert),
})

const uid = z.string().regex(/^[\w-]+$/u).min(1).max(64).describe('Grafana UID')
const isoTime = z.string().min(1).describe('ISO 8601 timestamp, such as 2026-12-24T10:00:00Z')

function fullUrl(baseUrl: string, path: string | null | undefined): string | undefined {
  if (path == null || path === '') return undefined
  if (path.startsWith('http://') || path.startsWith('https://')) return path
  return `${baseUrl}/${path.replace(/^\/+/u, '')}`
}

function parseIsoMs(value: string, field: string): number {
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) throw new IntegrationError(`"${field}" must be a valid ISO timestamp`, 'INTEGRATION_INVALID_INPUT')
  return ms
}

function labelFingerprint(labels: Readonly<Record<string, string>>): string {
  return Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(',')
}

const ALERT_FIELDS = {
  fingerprint: { en: 'Alert fingerprint', zh: '告警指纹' },
  name: { en: 'Alert name', zh: '告警名称' },
  severity: { en: 'Severity', zh: '严重级别' },
  summary: { en: 'Summary', zh: '摘要' },
  startsAt: { en: 'Started at', zh: '开始时间' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

function alertEvent(
  trigger: 'alert.firing' | 'alert.resolved',
  alert: {
    readonly fingerprint: string
    readonly startsAt: string
    readonly endsAt?: string | null | undefined
    readonly generatorURL?: string | null | undefined
    readonly labels: Readonly<Record<string, string>>
    readonly annotations?: Readonly<Record<string, string>> | null | undefined
  },
): AppEvent {
  const name = alert.labels['alertname'] ?? alert.fingerprint
  const severity = alert.labels['severity'] ?? ''
  const summary = clip(alert.annotations?.['summary'] ?? alert.annotations?.['description'], 500)
  const timestamp = trigger === 'alert.resolved' && alert.endsAt != null && alert.endsAt !== '' ? alert.endsAt : alert.startsAt
  const parsed = Date.parse(timestamp)
  const at = Number.isNaN(parsed) ? Date.now() : parsed
  const url = alert.generatorURL ?? ''
  return {
    id: `${trigger}/${alert.fingerprint}/${timestamp}`,
    trigger,
    title: summary !== '' ? `${name}: ${summary}` : name,
    subject: name,
    ...url === '' ? {} : { url },
    at,
    data: {
      fingerprint: alert.fingerprint,
      name,
      severity,
      summary,
      startsAt: alert.startsAt,
      url,
    },
  }
}

function verifyWebhook(delivery: WebhookDelivery, secret: string): boolean {
  const signature = delivery.headers['x-grafana-alerting-signature']
  const timestamp = delivery.headers['x-grafana-timestamp']
  if (timestamp !== undefined && timestamp !== '') {
    const signed = Buffer.concat([Buffer.from(`${timestamp}:`, 'utf8'), delivery.body])
    return hmacMatches(signed, secret, signature)
  }
  return hmacMatches(delivery.body, secret, signature)
}

function readWebhook(delivery: WebhookDelivery): readonly AppEvent[] {
  const payload = parseWebhookJson(WebhookPayload, delivery)
  const events: AppEvent[] = []
  for (const alert of payload.alerts) {
    if (alert.status !== 'firing' && alert.status !== 'resolved') continue
    const key = alert.fingerprint != null && alert.fingerprint !== '' ? alert.fingerprint : labelFingerprint(alert.labels)
    events.push(alertEvent(alert.status === 'firing' ? 'alert.firing' : 'alert.resolved', {
      fingerprint: key,
      startsAt: alert.startsAt,
      endsAt: alert.endsAt ?? null,
      generatorURL: alert.generatorURL ?? null,
      labels: alert.labels,
      annotations: alert.annotations ?? null,
    }))
  }
  return events
}

const CreateAnnotationInput = z.strictObject({
  text: z.string().min(1).max(4_000).describe('Annotation text shown on graphs'),
  tags: z.array(z.string().min(1)).max(20).optional().describe('Tags to label this annotation'),
  dashboardUid: uid.optional().describe('Dashboard UID to attach the annotation to; omit for organization-wide'),
  panelId: z.number().int().positive().optional().describe('Panel ID within the dashboard'),
  time: isoTime.optional().describe('Start timestamp; defaults to now on the server'),
  timeEnd: isoTime.optional().describe('Optional end timestamp for a region annotation'),
})

const SilenceMatcherInput = z.strictObject({
  name: z.string().min(1).describe('Alert label name'),
  value: z.string().min(1).describe('Label value or regular expression'),
  isRegex: z.boolean().default(false).describe('True when value is a regular expression'),
  isEqual: z.boolean().default(true).describe('False for a negative match'),
})

const CreateSilenceInput = z.strictObject({
  matchers: z.array(SilenceMatcherInput).min(1).max(20).describe('Label matchers selecting alerts to mute'),
  startsAt: isoTime.describe('When the silence starts'),
  endsAt: isoTime.describe('When the silence expires'),
  createdBy: z.string().min(1).max(128).describe('Person or automation creating the silence'),
  comment: z.string().min(1).max(1_000).describe('Reason for muting matching alerts'),
})

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'dashboards.search',
    title: { en: 'Search dashboards', zh: '搜索仪表盘' },
    description: 'Search Grafana dashboards and folders by text, tags, or type. Returns UIDs, titles, folders, tags, and addresses.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().optional().describe('Text to match against titles'),
      tags: z.array(z.string().min(1)).optional().describe('Filter by one or more dashboard tags'),
      type: z.enum(['dash-db', 'dash-folder']).optional().describe('Restrict to dashboards (dash-db) or folders (dash-folder)'),
    }),
    async run({ http, connection, maxItems }, input) {
      const { items, more } = await http.list(
        body => z.array(SearchHit).parse(body),
        { path: 'api/search', query: { query: input.query, tag: input.tags, type: input.type } },
        SEARCH_PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(item => ({
          uid: item.uid,
          title: item.title,
          type: item.type,
          tags: item.tags ?? [],
          folderUid: item.folderUid ?? '',
          folderTitle: item.folderTitle ?? '',
          starred: item.isStarred ?? false,
          url: fullUrl(connection.baseUrl, item.url) ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'dashboards.read',
    title: { en: 'Read a dashboard', zh: '查看仪表盘' },
    description: 'Read one Grafana dashboard by UID with its folder, version, tags, and panel list.',
    effect: 'read',
    input: z.strictObject({ dashboardUid: uid.describe('Dashboard UID') }),
    async run({ http, connection }, input) {
      const result = await http.json(DashboardResponse, { path: 'api/dashboards/uid/{uid}', params: { uid: input.dashboardUid } })
      const url = fullUrl(connection.baseUrl, result.meta?.url)
      return {
        ...url === undefined ? {} : { url },
        data: {
          uid: result.dashboard.uid,
          title: result.dashboard.title,
          version: result.meta?.version ?? result.dashboard.version ?? 0,
          folderTitle: result.meta?.folderTitle ?? '',
          tags: result.dashboard.tags ?? [],
          updated: result.meta?.updated ?? '',
          updatedBy: result.meta?.updatedBy ?? '',
          panels: (result.dashboard.panels ?? []).map(panel => ({
            id: panel.id ?? 0,
            title: panel.title ?? '',
            type: panel.type ?? '',
          })),
          ...url === undefined ? {} : { url },
        },
      }
    },
  }),
  operation({
    id: 'datasources.list',
    title: { en: 'List data sources', zh: '列出数据源' },
    description: 'List configured data sources in the active Grafana organization. Returns IDs, UIDs, names, types, and default flags.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const sources = await http.json(z.array(DataSource), { path: 'api/datasources' })
      return {
        more: sources.length > maxItems,
        data: sources.slice(0, maxItems).map(source => ({
          id: source.id,
          uid: source.uid ?? '',
          name: source.name,
          type: source.type,
          access: source.access ?? '',
          isDefault: source.isDefault ?? false,
          readOnly: source.readOnly ?? false,
        })),
      }
    },
  }),
  operation({
    id: 'annotations.list',
    title: { en: 'List annotations', zh: '列出批注' },
    description: 'Query Grafana timeline annotations by time range, dashboard UID, or tags. Returns IDs, times, tags, authors, and text.',
    effect: 'read',
    input: z.strictObject({
      from: isoTime.optional().describe('Start of time window'),
      to: isoTime.optional().describe('End of time window'),
      dashboardUid: uid.optional().describe('Filter to annotations on one dashboard'),
      tags: z.array(z.string().min(1)).optional().describe('Filter to annotations carrying all given tags'),
    }),
    async run({ http, maxItems }, input) {
      const items = await http.json(z.array(Annotation), {
        path: 'api/annotations',
        query: {
          from: input.from === undefined ? undefined : parseIsoMs(input.from, 'from'),
          to: input.to === undefined ? undefined : parseIsoMs(input.to, 'to'),
          dashboardUID: input.dashboardUid,
          tags: input.tags,
          limit: maxItems + 1,
        },
      })
      return {
        more: items.length > maxItems,
        data: items.slice(0, maxItems).map(item => ({
          id: item.id,
          dashboardUid: item.dashboardUID ?? '',
          panelId: item.panelId ?? null,
          time: new Date(item.time).toISOString(),
          ...item.timeEnd != null && item.timeEnd > item.time ? { timeEnd: new Date(item.timeEnd).toISOString() } : {},
          text: clip(item.text, 2_000),
          tags: item.tags ?? [],
          author: item.login?.trim() || item.userName?.trim() || item.email?.trim() || '',
        })),
      }
    },
  }),
  operation({
    id: 'annotations.create',
    title: { en: 'Create an annotation', zh: '创建批注' },
    description: 'Add an event annotation to Grafana graphs, either organization-wide or on a specific dashboard and panel.',
    effect: 'write',
    input: CreateAnnotationInput,
    preview: input => [
      input.dashboardUid === undefined
        ? 'Create Grafana annotation (organization-wide)'
        : `Create Grafana annotation on dashboard ${input.dashboardUid}${input.panelId === undefined ? '' : ` panel #${input.panelId}`}`,
      ...input.time === undefined ? [] : [`Time: ${input.time}`],
      ...input.timeEnd === undefined ? [] : [`End: ${input.timeEnd}`],
      ...input.tags === undefined || input.tags.length === 0 ? [] : [`Tags: ${input.tags.join(', ')}`],
      '',
      input.text,
    ].join('\n'),
    async run({ http }, input) {
      const created = await http.json(AnnotationCreated, {
        method: 'POST',
        path: 'api/annotations',
        json: {
          text: input.text,
          ...input.tags === undefined ? {} : { tags: input.tags },
          ...input.dashboardUid === undefined ? {} : { dashboardUID: input.dashboardUid },
          ...input.panelId === undefined ? {} : { panelId: input.panelId },
          ...input.time === undefined ? {} : { time: parseIsoMs(input.time, 'time') },
          ...input.timeEnd === undefined ? {} : { timeEnd: parseIsoMs(input.timeEnd, 'timeEnd') },
        },
      })
      return { data: { id: created.id, message: created.message ?? 'Annotation added' } }
    },
  }),
  operation({
    id: 'annotations.delete',
    title: { en: 'Delete an annotation', zh: '删除批注' },
    description: 'Delete a Grafana annotation permanently by its numeric ID.',
    effect: 'delete',
    input: z.strictObject({ id: z.number().int().positive().describe('Numeric annotation ID') }),
    preview: input => `Delete Grafana annotation #${input.id}`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/annotations/{id}', params: { id: input.id } })
      return { data: { id: input.id, deleted: true } }
    },
  }),
  operation({
    id: 'alerts.list',
    title: { en: 'List alerts', zh: '列出告警' },
    description: 'List Alertmanager alerts managed by Grafana, optionally filtering by active, silenced, or inhibited state.',
    effect: 'read',
    input: z.strictObject({
      active: z.boolean().default(true).describe('Include active alerts'),
      silenced: z.boolean().default(false).describe('Include silenced alerts'),
      inhibited: z.boolean().default(false).describe('Include inhibited alerts'),
      filter: z.array(z.string().min(1)).optional().describe('Alertmanager label matcher expressions such as severity=critical'),
    }),
    async run({ http, maxItems }, input) {
      const alerts = await http.json(z.array(Alert), {
        path: 'api/alertmanager/grafana/api/v2/alerts',
        query: {
          active: input.active,
          silenced: input.silenced,
          inhibited: input.inhibited,
          filter: input.filter,
        },
      })
      return {
        more: alerts.length > maxItems,
        data: alerts.slice(0, maxItems).map(alert => ({
          fingerprint: alert.fingerprint,
          name: alert.labels['alertname'] ?? alert.fingerprint,
          state: alert.status.state,
          startsAt: alert.startsAt,
          endsAt: alert.endsAt ?? '',
          summary: clip(alert.annotations?.['summary'] ?? alert.annotations?.['description'], 500),
          labels: alert.labels,
          url: alert.generatorURL ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'silences.list',
    title: { en: 'List alert silences', zh: '列出告警静默' },
    description: 'List alert silences in Grafana Alertmanager with their state, matchers, authors, comments, and time windows.',
    effect: 'read',
    input: z.strictObject({
      state: z.enum(['active', 'pending', 'expired', 'all']).default('active').describe('Filter silences by state'),
    }),
    async run({ http, maxItems }, input) {
      const all = await http.json(z.array(Silence), { path: 'api/alertmanager/grafana/api/v2/silences' })
      const filtered = input.state === 'all' ? all : all.filter(item => item.status.state === input.state)
      return {
        more: filtered.length > maxItems,
        data: filtered.slice(0, maxItems).map(item => ({
          id: item.id,
          state: item.status.state,
          createdBy: item.createdBy,
          comment: clip(item.comment, 500),
          startsAt: item.startsAt,
          endsAt: item.endsAt,
          matchers: item.matchers.map(matcher => ({
            name: matcher.name,
            value: matcher.value,
            isRegex: matcher.isRegex,
            isEqual: matcher.isEqual ?? true,
          })),
        })),
      }
    },
  }),
  operation({
    id: 'silences.create',
    title: { en: 'Create an alert silence', zh: '创建告警静默' },
    description: 'Mute notifications for Grafana Alertmanager alerts matching the given label matchers during a time window.',
    effect: 'write',
    input: CreateSilenceInput,
    preview: input => [
      'Create Grafana alert silence',
      `Window: ${input.startsAt} to ${input.endsAt}`,
      `By: ${input.createdBy}`,
      `Matchers: ${input.matchers.map(m => `${m.name}${m.isEqual ? (m.isRegex ? '=~' : '=') : (m.isRegex ? '!~' : '!=')}${m.value}`).join(', ')}`,
      '',
      input.comment,
    ].join('\n'),
    async run({ http }, input) {
      const created = await http.json(SilenceCreated, {
        method: 'POST',
        path: 'api/alertmanager/grafana/api/v2/silences',
        json: {
          matchers: input.matchers,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          createdBy: input.createdBy,
          comment: input.comment,
        },
      })
      return { data: { silenceId: created.silenceID } }
    },
  }),
  operation({
    id: 'silences.delete',
    title: { en: 'Expire an alert silence', zh: '结束告警静默' },
    description: 'Expire an active Grafana Alertmanager silence immediately by its silence ID.',
    effect: 'delete',
    input: z.strictObject({ id: z.string().regex(/^[\w-]+$/u).min(1).describe('Silence ID (UUID)') }),
    preview: input => `Expire Grafana alert silence ${input.id}`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/alertmanager/grafana/api/v2/silence/{id}', params: { id: input.id } })
      return { data: { silenceId: input.id, expired: true } }
    },
  }),
]

async function checkGrafana({ http, connection }: AppContext): Promise<CheckResult> {
  const health = await http.json(Health, { path: 'api/health' })
  const user = await http.json(User, { path: 'api/user' })
  const account = user.login?.trim() || user.name?.trim() || user.email?.trim() || new URL(connection.baseUrl).host
  const version = health.version?.trim()
  return {
    account,
    ...version === undefined || version === '' ? {} : { version },
  }
}

const ALERT_STATE: StateField = {
  field: 'state',
  values: {
    active: { label: { en: 'Firing', zh: '触发中' }, tone: 'bad' },
    suppressed: { label: { en: 'Silenced', zh: '已静默' }, tone: 'warning' },
    unprocessed: { label: { en: 'Pending', zh: '待处理' }, tone: 'neutral' },
  },
}

const SILENCE_STATE: StateField = {
  field: 'state',
  values: {
    active: { label: { en: 'Active', zh: '生效中' }, tone: 'warning' },
    pending: { label: { en: 'Pending', zh: '待生效' }, tone: 'neutral' },
    expired: { label: { en: 'Expired', zh: '已过期' }, tone: 'neutral' },
  },
}

const presentation: AppPresentation = {
  accent: '#f46800',
  views: [
    {
      id: 'alerts',
      title: { en: 'Alerts', zh: '告警' },
      operation: 'alerts.list',
      input: { active: true },
      empty: { en: 'No active alerts', zh: '没有正在触发的告警' },
    },
    {
      id: 'dashboards',
      title: { en: 'Dashboards', zh: '仪表盘' },
      operation: 'dashboards.search',
      input: { type: 'dash-db' },
      empty: { en: 'No dashboards', zh: '暂无仪表盘' },
    },
    {
      id: 'silences',
      title: { en: 'Silences', zh: '静默规则' },
      operation: 'silences.list',
      input: { state: 'active' },
      empty: { en: 'No active silences', zh: '没有生效中的静默规则' },
    },
  ],
  results: {
    'dashboards.search': { kind: 'items', title: 'title', details: ['folderTitle', 'uid'], tags: 'tags', url: 'url' },
    'dashboards.read': { kind: 'items', rows: 'panels', title: 'title', details: ['type', 'id'] },
    'datasources.list': { kind: 'items', title: 'name', details: ['type', 'access'] },
    'annotations.list': { kind: 'items', title: 'text', details: ['dashboardUid'], person: 'author', at: 'time', tags: 'tags' },
    'alerts.list': { kind: 'items', title: 'name', details: ['summary'], state: ALERT_STATE, at: 'startsAt', url: 'url' },
    'silences.list': { kind: 'items', title: 'comment', details: ['endsAt'], state: SILENCE_STATE, person: 'createdBy', at: 'startsAt' },
  },
  drafts: {
    'annotations.create': { kind: 'entry', place: 'dashboardUid', title: 'text', details: ['time', 'tags'] },
    'silences.create': { kind: 'entry', title: 'comment', details: ['startsAt', 'endsAt', 'createdBy'] },
  },
  scope: {
    title: { en: 'Dashboards', zh: '仪表盘' },
    operation: 'dashboards.search',
    input: { type: 'dash-db' },
    value: 'uid',
    label: 'title',
    parameter: 'dashboardUid',
  },
}

/** The Grafana app. */
export const grafana = defineApp({
  id: 'grafana',
  name: 'Grafana',
  summary: { en: 'Dashboards, annotations, and alerts on your own Grafana server', zh: '自有 Grafana 服务器上的仪表盘、批注与告警' },
  family: 'monitoring',
  cost: 'free',
  mark: 'grafana',
  server: { kind: 'self-hosted', placeholder: 'https://grafana.example.com', defaultUrl: 'http://localhost:3000' },
  auth: [tokenAuth({
    helpPath: 'org/serviceaccounts',
    help: {
      en: 'Open Administration › Users and access › Service accounts, create a service account token, and paste it here.',
      zh: '在 Grafana 中打开「管理 › 用户与访问 › 服务账号」，创建服务账号令牌并粘贴到这里。',
    },
  })],
  operations,
  presentation,
  events: {
    triggers: [
      { id: 'alert.firing', title: { en: 'An alert is firing', zh: '有告警触发' }, fields: ALERT_FIELDS },
      { id: 'alert.resolved', title: { en: 'An alert is resolved', zh: '告警已恢复' }, fields: ALERT_FIELDS, deliveryOnly: true },
    ],
    async poll({ http }, cursor) {
      const alerts = await http.json(z.array(Alert), {
        path: 'api/alertmanager/grafana/api/v2/alerts',
        query: { active: true, silenced: false, inhibited: false },
      })
      const active = alerts.filter(alert => alert.status.state === 'active')
      const keys = active.map(alert => `${alert.fingerprint}@${alert.startsAt}`).sort()
      if (cursor === undefined) return { events: [], cursor: JSON.stringify(keys) }
      const seen = parseSeenCursor(cursor)
      const events = active
        .filter(alert => !seen.has(`${alert.fingerprint}@${alert.startsAt}`))
        .map(alert => alertEvent('alert.firing', alert))
        .sort((left, right) => left.at - right.at)
      return { events, cursor: JSON.stringify(keys) }
    },
    webhook: {
      setup: {
        en: 'Open Alerting › Contact points, add a Webhook contact point with the address, expand HMAC Signature, and enter the shared secret.',
        zh: '在 Grafana 中打开「告警 › 联系点」，添加 Webhook 联系点并填入地址，展开 HMAC 签名设置并填入共享密钥。',
      },
      verify: verifyWebhook,
      read: readWebhook,
    },
  },
  examples: [
    { en: 'Which alerts are firing right now?', zh: '现在有哪些正在触发的告警？' },
    { en: 'Search for latency dashboards and add a deploy annotation', zh: '查找延迟相关仪表盘并添加一条发布批注' },
    { en: 'Silence maintenance alerts for the next two hours', zh: '将维护期间的告警静默两小时' },
  ],
  tested: 'Grafana 13.4.1',
  check: checkGrafana,
})
