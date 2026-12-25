/**
 * Uptime Kuma monitors from `/metrics`, public status pages, and push monitor heartbeats.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, AuthMethod, CheckResult, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

type MonitorState = 'down' | 'up' | 'pending' | 'maintenance' | 'unknown'

interface ParsedSample {
  readonly name: string
  readonly labels: Readonly<Record<string, string>>
  readonly value: number
}

interface MonitorSummary {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly url: string
  status: MonitorState
  responseTimeMs: number | null
  certDaysRemaining: number | null
  certValid: boolean | null
}

function statusName(code: number): MonitorState {
  if (code === 0) return 'down'
  if (code === 1) return 'up'
  if (code === 2) return 'pending'
  if (code === 3) return 'maintenance'
  return 'unknown'
}

function unescapeLabel(raw: string): string {
  return raw.replace(/\\(["\\n])/gu, (_match, char: string) => (char === 'n' ? '\n' : char))
}

function parseLabels(raw: string): Readonly<Record<string, string>> {
  const labels: Record<string, string> = {}
  const pattern = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/gu
  for (const match of raw.matchAll(pattern)) {
    const key = match[1]
    const value = match[2]
    if (key !== undefined && value !== undefined) labels[key] = unescapeLabel(value)
  }
  return labels
}

/** One sample line of the Prometheus text format: name, labels, and value. */
const METRIC_LINE
  = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|NaN|\+Inf|-Inf)(?:\s+\d+)?$/u

function parsePrometheusMetrics(text: string): { readonly valid: boolean; readonly samples: readonly ParsedSample[] } {
  const samples: ParsedSample[] = []
  let sawMeta = false
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('# HELP ') || line.startsWith('# TYPE ')) {
      sawMeta = true
      continue
    }
    if (line.startsWith('#')) continue
    const match = METRIC_LINE.exec(line)
    if (match === null) continue
    const name = match[1]
    const rawValue = match[3]
    if (name === undefined || rawValue === undefined) continue
    const value = Number(rawValue)
    if (Number.isNaN(value)) continue
    samples.push({ name, labels: match[2] === undefined ? {} : parseLabels(match[2]), value })
  }
  return { valid: sawMeta || samples.length > 0, samples }
}

function buildMonitors(samples: readonly ParsedSample[]): readonly MonitorSummary[] {
  const byKey = new Map<string, MonitorSummary>()
  for (const sample of samples) {
    if (
      sample.name !== 'monitor_status'
      && sample.name !== 'monitor_response_time'
      && sample.name !== 'monitor_cert_days_remaining'
      && sample.name !== 'monitor_cert_is_valid'
    ) continue
    const id = sample.labels['monitor_id'] ?? ''
    const name = sample.labels['monitor_name'] ?? ''
    const type = sample.labels['monitor_type'] ?? ''
    const url = sample.labels['monitor_url'] ?? ''
    const key = id !== '' ? id : `${name}|${type}|${url}`
    let entry = byKey.get(key)
    if (entry === undefined) {
      entry = { id, name, type, url, status: 'unknown', responseTimeMs: null, certDaysRemaining: null, certValid: null }
      byKey.set(key, entry)
    }
    if (sample.name === 'monitor_status') entry.status = statusName(sample.value)
    if (sample.name === 'monitor_response_time') entry.responseTimeMs = sample.value
    if (sample.name === 'monitor_cert_days_remaining') entry.certDaysRemaining = sample.value
    if (sample.name === 'monitor_cert_is_valid') entry.certValid = sample.value === 1
  }
  return [...byKey.values()]
}

async function fetchMonitors({ http }: AppContext): Promise<readonly MonitorSummary[]> {
  const response = await http.send({ path: 'metrics', headers: { accept: 'text/plain' } })
  const parsed = parsePrometheusMetrics(response.text())
  if (!parsed.valid) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
      problem: 'bad-answer', status: response.status,
    })
  }
  return buildMonitors(parsed.samples)
}

const StatusPageMonitor = z.object({
  id: z.number(),
  name: z.string(),
  type: z.string().nullish(),
})

const StatusPageGroup = z.object({
  id: z.number(),
  name: z.string(),
  weight: z.number().nullish(),
  monitorList: z.array(StatusPageMonitor),
})

const StatusPageIncident = z.object({
  id: z.number().nullish(),
  title: z.string(),
  content: z.string().nullish(),
  style: z.string().nullish(),
  createdDate: z.string().nullish(),
  lastUpdatedDate: z.string().nullish(),
  pin: z.union([z.boolean(), z.number()]).nullish(),
})

const StatusPageResponse = z.object({
  config: z.object({
    slug: z.string(),
    title: z.string(),
    description: z.string().nullish(),
    published: z.boolean().nullish(),
  }),
  incident: StatusPageIncident.nullish(),
  publicGroupList: z.array(StatusPageGroup).default([]),
})

const Heartbeat = z.object({
  status: z.number(),
  time: z.string(),
  msg: z.string().nullish(),
  ping: z.number().nullish(),
})

const HeartbeatResponse = z.object({
  heartbeatList: z.record(z.string(), z.array(Heartbeat)),
  uptimeList: z.record(z.string(), z.number()).default({}),
})

const PushResponse = z.object({
  ok: z.boolean(),
  msg: z.string().nullish(),
})

const slug = z.string().regex(/^[\w-]+$/u).min(1).max(128).describe('Published status page slug, such as default')
const pushToken = z.string().regex(/^[\w-]+$/u).min(1).max(128).describe('Push monitor token from Uptime Kuma')

const apiKeyAuth: AuthMethod = {
  id: 'api-key',
  label: { en: 'API key', zh: 'API 密钥' },
  kind: 'fields',
  fields: [{ key: 'apiKey', label: { en: 'API key', zh: 'API 密钥' }, kind: 'secret', placeholder: 'uk2_...' }],
  helpPath: 'settings/api-keys',
  help: {
    en: 'Open Settings › API Keys in Uptime Kuma, add a key, and paste it here. Orsus sends it as the HTTP Basic password for /metrics.',
    zh: '在 Uptime Kuma 中打开「设置 › API 密钥」，新建密钥并粘贴到这里。Orsus 会将其作为 /metrics 的 HTTP Basic 密码发送。',
  },
  authorize: (request, values) => ({
    ...request,
    headers: {
      ...request.headers,
      authorization: `Basic ${Buffer.from(`:${values['apiKey'] ?? ''}`).toString('base64')}`,
    },
  }),
}

const CursorSchema = z.object({
  seq: z.number().int().nonnegative(),
  states: z.record(z.string(), z.string()),
})

function parseStateCursor(cursor: string): z.infer<typeof CursorSchema> {
  try {
    const parsed = CursorSchema.safeParse(JSON.parse(cursor))
    return parsed.success ? parsed.data : { seq: 0, states: {} }
  } catch (error: unknown) {
    // Fall back to empty state if the stored cursor is unreadable.
    void error
    return { seq: 0, states: {} }
  }
}

const MONITOR_FIELDS = {
  id: { en: 'Monitor ID', zh: '监控编号' },
  name: { en: 'Monitor name', zh: '监控名称' },
  type: { en: 'Type', zh: '类型' },
  url: { en: 'Target address', zh: '目标地址' },
  status: { en: 'Status', zh: '状态' },
  responseTimeMs: { en: 'Response time (ms)', zh: '响应时间（毫秒）' },
} as const satisfies Record<string, LocalText>

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'monitors.list',
    title: { en: 'List monitors', zh: '列出监控项' },
    description: 'Read all monitors exposed by Uptime Kuma /metrics with status, response time, and TLS certificate info.',
    effect: 'read',
    input: z.strictObject({
      status: z.enum(['all', 'up', 'down', 'pending', 'maintenance']).default('all').describe('Filter by monitor state'),
      query: z.string().optional().describe('Case-insensitive substring filter on monitor name, type, or target address'),
    }),
    async run(context, input) {
      const monitors = await fetchMonitors(context)
      const needle = input.query?.trim().toLowerCase() ?? ''
      const filtered = monitors.filter((monitor) => {
        if (input.status !== 'all' && monitor.status !== input.status) return false
        if (needle === '') return true
        return monitor.name.toLowerCase().includes(needle)
          || monitor.type.toLowerCase().includes(needle)
          || monitor.url.toLowerCase().includes(needle)
      })
      return {
        more: filtered.length > context.maxItems,
        data: filtered.slice(0, context.maxItems).map(monitor => ({
          id: monitor.id,
          name: monitor.name,
          type: monitor.type,
          url: monitor.url,
          status: monitor.status,
          responseTimeMs: monitor.responseTimeMs,
          certDaysRemaining: monitor.certDaysRemaining,
          certValid: monitor.certValid,
        })),
      }
    },
  }),
  operation({
    id: 'monitors.certificates',
    title: { en: 'Check TLS certificates', zh: '检查 TLS 证书' },
    description: 'List monitors with TLS certificate expiry metrics from /metrics, sorted soonest expiry first.',
    effect: 'read',
    input: z.strictObject({
      expiringWithinDays: z.number().int().nonnegative().optional().describe('Only show certificates expiring within this many days'),
    }),
    async run(context, input) {
      const monitors = await fetchMonitors(context)
      const withCert = monitors
        .filter(monitor => monitor.certDaysRemaining !== null || monitor.certValid !== null)
        .filter(monitor => input.expiringWithinDays === undefined
          || (monitor.certDaysRemaining !== null && monitor.certDaysRemaining <= input.expiringWithinDays))
        .sort((left, right) => (left.certDaysRemaining ?? Number.POSITIVE_INFINITY) - (right.certDaysRemaining ?? Number.POSITIVE_INFINITY))
      return {
        more: withCert.length > context.maxItems,
        data: withCert.slice(0, context.maxItems).map(monitor => ({
          id: monitor.id,
          name: monitor.name,
          url: monitor.url,
          certDaysRemaining: monitor.certDaysRemaining,
          certValid: monitor.certValid,
        })),
      }
    },
  }),
  operation({
    id: 'status-page.read',
    title: { en: 'Read a status page', zh: '读取状态页' },
    description: 'Read a published Uptime Kuma status page with its title, pinned incident, and public monitor groups.',
    effect: 'read',
    input: z.strictObject({ slug }),
    async run({ http, connection }, input) {
      const page = await http.json(StatusPageResponse, { path: 'api/status-page/{slug}', params: { slug: input.slug } })
      const url = `${connection.baseUrl}/status/${encodeURIComponent(page.config.slug)}`
      return {
        url,
        data: {
          slug: page.config.slug,
          title: page.config.title,
          description: clip(page.config.description, 1_000),
          published: page.config.published ?? true,
          incident: page.incident == null ? null : {
            title: page.incident.title,
            content: clip(page.incident.content, 2_000),
            style: page.incident.style ?? '',
            createdDate: page.incident.createdDate ?? '',
            lastUpdatedDate: page.incident.lastUpdatedDate ?? '',
          },
          groups: page.publicGroupList.map(group => ({
            id: group.id,
            name: group.name,
            monitors: group.monitorList.map(monitor => ({ id: monitor.id, name: monitor.name, type: monitor.type ?? '' })),
          })),
          url,
        },
      }
    },
  }),
  operation({
    id: 'status-page.heartbeats',
    title: { en: 'Read status page heartbeats', zh: '读取状态页心跳' },
    description: 'Read recent heartbeats and 24-hour uptime ratios for monitors on a published Uptime Kuma status page.',
    effect: 'read',
    input: z.strictObject({
      slug,
      monitorId: z.number().int().positive().optional().describe('Restrict output to one monitor ID'),
    }),
    async run({ http, maxItems }, input) {
      const data = await http.json(HeartbeatResponse, { path: 'api/status-page/heartbeat/{slug}', params: { slug: input.slug } })
      const entries = Object.entries(data.heartbeatList)
        .filter(([id]) => input.monitorId === undefined || id === String(input.monitorId))
      return {
        more: entries.length > maxItems,
        data: entries.slice(0, maxItems).map(([id, beats]) => {
          const latest = beats.at(-1)
          const uptime24h = data.uptimeList[`${id}_24`] ?? null
          return {
            monitorId: id,
            uptime24h,
            latestStatus: latest === undefined ? 'unknown' : statusName(latest.status),
            latestTime: latest?.time ?? '',
            latestPingMs: latest?.ping ?? null,
            latestMessage: clip(latest?.msg, 300),
            recent: beats.slice(-10).map(beat => ({
              status: statusName(beat.status),
              time: beat.time,
              pingMs: beat.ping ?? null,
              message: clip(beat.msg, 200),
            })),
          }
        }),
      }
    },
  }),
  operation({
    id: 'push.send',
    title: { en: 'Send a push heartbeat', zh: '发送推送心跳' },
    description: 'Report a heartbeat status, message, and optional ping duration to an Uptime Kuma push monitor.',
    effect: 'write',
    input: z.strictObject({
      token: pushToken,
      status: z.enum(['up', 'down']).default('up').describe('Heartbeat status to report'),
      message: z.string().max(250).default('OK').describe('Short status message'),
      pingMs: z.number().nonnegative().optional().describe('Response time or duration in milliseconds'),
    }),
    preview: input => [
      `Send Uptime Kuma push heartbeat to monitor ${input.token}`,
      `Status: ${input.status}`,
      `Message: ${input.message}`,
      ...input.pingMs === undefined ? [] : [`Ping: ${input.pingMs} ms`],
    ].join('\n'),
    async run({ http }, input) {
      const result = await http.json(PushResponse, {
        path: 'api/push/{token}',
        params: { token: input.token },
        query: { status: input.status, msg: input.message, ping: input.pingMs },
      })
      if (!result.ok) {
        throw new IntegrationError('Uptime Kuma rejected the push heartbeat', 'INTEGRATION_FAILED', { problem: 'rejected' })
      }
      return { data: { ok: true, status: input.status, message: input.message } }
    },
  }),
]

async function checkUptimeKuma(context: AppContext): Promise<CheckResult> {
  const monitors = await fetchMonitors(context)
  return {
    account: new URL(context.connection.baseUrl).host,
    detail: { en: `${monitors.length} monitors`, zh: `${monitors.length} 个监控项` },
  }
}

const MONITOR_STATE: StateField = {
  field: 'status',
  values: {
    up: { label: { en: 'Up', zh: '在线' }, tone: 'good' },
    down: { label: { en: 'Down', zh: '离线' }, tone: 'bad' },
    pending: { label: { en: 'Pending', zh: '检测中' }, tone: 'warning' },
    maintenance: { label: { en: 'Maintenance', zh: '维护中' }, tone: 'neutral' },
    unknown: { label: { en: 'Unknown', zh: '未知' }, tone: 'neutral' },
  },
}

const HEARTBEAT_STATE: StateField = {
  ...MONITOR_STATE,
  field: 'latestStatus',
}

const presentation: AppPresentation = {
  accent: '#5cdd8b',
  views: [
    {
      id: 'monitors',
      title: { en: 'Monitors', zh: '监控项' },
      operation: 'monitors.list',
      input: { status: 'all' },
      empty: { en: 'No monitors', zh: '暂无监控项' },
    },
    {
      id: 'down',
      title: { en: 'Down', zh: '离线' },
      operation: 'monitors.list',
      input: { status: 'down' },
      empty: { en: 'All monitors are up', zh: '所有监控项均在线' },
    },
    {
      id: 'certificates',
      title: { en: 'Certificates', zh: 'TLS 证书' },
      operation: 'monitors.certificates',
      input: {},
      empty: { en: 'No TLS certificates tracked', zh: '没有监控 TLS 证书' },
    },
  ],
  results: {
    'monitors.list': { kind: 'items', title: 'name', details: ['type', 'responseTimeMs'], state: MONITOR_STATE, url: 'url' },
    'monitors.certificates': { kind: 'figures', name: 'name', value: 'certDaysRemaining' },
    'status-page.read': { kind: 'items', rows: 'groups', title: 'name', details: ['id'] },
    'status-page.heartbeats': { kind: 'items', title: 'monitorId', details: ['uptime24h', 'latestMessage'], state: HEARTBEAT_STATE, at: 'latestTime' },
  },
}

/** The Uptime Kuma app. */
export const uptimeKuma = defineApp({
  id: 'uptime-kuma',
  name: 'Uptime Kuma',
  summary: { en: 'Monitor availability, TLS certificates, status pages, and push heartbeats', zh: '网站在线状态监控、TLS 证书、状态页与推送心跳' },
  family: 'monitoring',
  cost: 'free',
  mark: 'uptimekuma',
  server: { kind: 'self-hosted', placeholder: 'https://status.example.com', defaultUrl: 'http://localhost:3001' },
  auth: [
    apiKeyAuth,
    basicAuth({
      password: { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
      help: {
        en: 'Enter your Uptime Kuma user name and password when API keys are not enabled.',
        zh: '未启用 API 密钥时，输入 Uptime Kuma 用户名和密码。',
      },
    }),
    noAuth(),
  ],
  operations,
  presentation,
  events: {
    triggers: [
      { id: 'monitor.down', title: { en: 'A monitor goes down', zh: '监控项离线' }, fields: MONITOR_FIELDS },
      { id: 'monitor.up', title: { en: 'A monitor recovers', zh: '监控项恢复在线' }, fields: MONITOR_FIELDS },
    ],
    async poll(context, cursor) {
      const monitors = await fetchMonitors(context)
      const nextStates: Record<string, string> = {}
      for (const monitor of monitors) {
        const key = monitor.id !== '' ? monitor.id : monitor.name
        nextStates[key] = monitor.status
      }
      if (cursor === undefined) {
        return { events: [], cursor: JSON.stringify({ seq: 0, states: nextStates }) }
      }
      const previous = parseStateCursor(cursor)
      let seq = previous.seq
      const events: AppEvent[] = []
      const now = Date.now()
      for (const monitor of monitors) {
        const key = monitor.id !== '' ? monitor.id : monitor.name
        const prev = previous.states[key]
        const wentDown = monitor.status === 'down' && prev !== 'down'
        const recovered = monitor.status === 'up' && prev === 'down'
        if (!wentDown && !recovered) continue
        seq += 1
        const trigger = wentDown ? 'monitor.down' : 'monitor.up'
        const label = monitor.name !== '' ? monitor.name : key
        events.push({
          id: `${trigger}/${key}/${seq}`,
          trigger,
          title: wentDown ? `${label} is down` : `${label} is up`,
          subject: label,
          ...monitor.url === '' ? {} : { url: monitor.url },
          at: now,
          data: {
            id: monitor.id,
            name: monitor.name,
            type: monitor.type,
            url: monitor.url,
            status: monitor.status,
            responseTimeMs: monitor.responseTimeMs,
          },
        })
      }
      return { events, cursor: JSON.stringify({ seq, states: nextStates }) }
    },
  },
  examples: [
    { en: 'Which monitors are down right now?', zh: '现在有哪些监控项处于离线状态？' },
    { en: 'List TLS certificates expiring in the next 14 days', zh: '列出 14 天内到期的 TLS 证书' },
    { en: 'Read the default public status page and its latest heartbeats', zh: '查看默认公开状态页和最近心跳' },
  ],
  tested: 'HTTP /metrics and Status Page API (documentation of December 2026)',
  check: checkUptimeKuma,
})
