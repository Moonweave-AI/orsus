/**
 * Prometheus PromQL queries, series and label discovery, alerts, rules, scrape targets, and reload over HTTP API v1.
 * @module
 */

import { createHash } from 'node:crypto'
import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, AppHttp, CheckResult, LocalText, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { parseSeenCursor } from './shared.ts'

function envelope<T extends z.ZodType>(data: T) {
  return z.object({
    status: z.enum(['success', 'error']),
    data: data.optional(),
    errorType: z.string().optional(),
    error: z.string().optional(),
    warnings: z.array(z.string()).optional(),
  })
}

function unwrap<T>(parsed: { readonly status: 'success' | 'error'; readonly data?: T | undefined }): NonNullable<T> {
  if (parsed.status !== 'success' || parsed.data === undefined || parsed.data === null) {
    throw new IntegrationError('Prometheus returned an error response', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  return parsed.data
}

const SamplePair = z.tuple([z.number(), z.string()])

const HistogramBucket = z.tuple([z.number(), z.string(), z.string(), z.string()])

const HistogramValue = z.object({
  count: z.string(),
  sum: z.string(),
  buckets: z.array(HistogramBucket).nullish(),
})

const HistogramPair = z.tuple([z.number(), HistogramValue])

const VectorItem = z.union([
  z.object({ metric: z.record(z.string(), z.string()), value: SamplePair }),
  z.object({ metric: z.record(z.string(), z.string()), histogram: HistogramPair }),
])

const MatrixItem = z.object({
  metric: z.record(z.string(), z.string()),
  values: z.array(SamplePair).optional(),
  histograms: z.array(HistogramPair).optional(),
}).refine(item => item.values !== undefined || item.histograms !== undefined, {
  message: 'Matrix item must contain values or histograms',
})

function formatHistogramSummary(hist: z.infer<typeof HistogramValue>): string {
  return `histogram(count=${hist.count}, sum=${hist.sum})`
}

function formatHistogramObject(hist: z.infer<typeof HistogramValue>): JsonValue {
  return {
    count: hist.count,
    sum: hist.sum,
    bucketCount: hist.buckets?.length ?? 0,
  }
}

function formatVectorItem(item: z.infer<typeof VectorItem>): JsonValue {
  if ('value' in item) {
    return {
      metric: item.metric,
      at: new Date(item.value[0] * 1000).toISOString(),
      value: item.value[1],
    }
  }
  const [ts, hist] = item.histogram
  return {
    metric: item.metric,
    at: new Date(ts * 1000).toISOString(),
    value: formatHistogramSummary(hist),
    histogram: formatHistogramObject(hist),
  }
}

interface MatrixSampleEntry {
  readonly ts: number
  readonly entry: JsonValue
}

function formatMatrixSamples(item: z.infer<typeof MatrixItem>, limit: number): JsonValue[] {
  const floatSamples: MatrixSampleEntry[] = (item.values ?? []).map(([ts, val]) => ({
    ts,
    entry: { at: new Date(ts * 1000).toISOString(), value: val },
  }))
  const histSamples: MatrixSampleEntry[] = (item.histograms ?? []).map(([ts, hist]) => ({
    ts,
    entry: {
      at: new Date(ts * 1000).toISOString(),
      value: formatHistogramSummary(hist),
      histogram: formatHistogramObject(hist),
    },
  }))
  const combined = histSamples.length === 0
    ? floatSamples
    : floatSamples.length === 0
      ? histSamples
      : [...floatSamples, ...histSamples].sort((left, right) => left.ts - right.ts)
  return combined.slice(-limit).map(sample => sample.entry)
}

const QueryData = z.discriminatedUnion('resultType', [
  z.object({ resultType: z.literal('vector'), result: z.array(VectorItem) }),
  z.object({ resultType: z.literal('matrix'), result: z.array(MatrixItem) }),
  z.object({ resultType: z.literal('scalar'), result: SamplePair }),
  z.object({ resultType: z.literal('string'), result: SamplePair }),
])

const RangeData = z.object({
  resultType: z.literal('matrix'),
  result: z.array(MatrixItem),
})

const PromAlert = z.object({
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()).nullish(),
  state: z.string(),
  activeAt: z.string().nullish(),
  value: z.string().nullish(),
})

const Rule = z.object({
  name: z.string(),
  query: z.string(),
  type: z.string(),
  state: z.string().nullish(),
  health: z.string().nullish(),
  lastEvaluation: z.string().nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
  annotations: z.record(z.string(), z.string()).nullish(),
  alerts: z.array(PromAlert).nullish(),
})

const RuleGroup = z.object({
  name: z.string(),
  file: z.string().nullish(),
  interval: z.number().nullish(),
  lastEvaluation: z.string().nullish(),
  rules: z.array(Rule),
})

const RulesEnvelope = envelope(z.object({
  groups: z.array(RuleGroup),
  groupNextToken: z.string().nullish(),
}))

const ActiveTarget = z.object({
  scrapePool: z.string(),
  scrapeUrl: z.string(),
  health: z.string(),
  lastError: z.string().nullish(),
  lastScrape: z.string().nullish(),
  lastScrapeDuration: z.number().nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
})

const DroppedTarget = z.object({
  discoveredLabels: z.record(z.string(), z.string()),
})

const TargetsData = z.object({
  activeTargets: z.array(ActiveTarget),
  droppedTargets: z.array(DroppedTarget).nullish(),
})

const BuildInfo = z.object({
  version: z.string(),
  revision: z.string().nullish(),
  branch: z.string().nullish(),
  goVersion: z.string().nullish(),
})

const RULES_PAGES: PageStyle = {
  kind: 'cursor',
  parameter: 'group_next_token',
  read: (body) => {
    const data = unwrap(RulesEnvelope.parse(body))
    return data.groupNextToken != null && data.groupNextToken !== '' ? data.groupNextToken : undefined
  },
}

const isoOrUnix = z.string().min(1).describe('RFC 3339 timestamp or Unix seconds')
const labelName = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/u).describe('Prometheus label name')

function alertFingerprint(labels: Readonly<Record<string, string>>): string {
  const canonical = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n')
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

function alertCursorKey(alert: z.infer<typeof PromAlert>): string {
  return `${alertFingerprint(alert.labels)}@${alert.activeAt ?? ''}`
}

const ALERT_FIELDS = {
  name: { en: 'Alert name', zh: '告警名称' },
  state: { en: 'State', zh: '状态' },
  instance: { en: 'Instance', zh: '实例' },
  summary: { en: 'Summary', zh: '摘要' },
  value: { en: 'Value', zh: '当前值' },
  activeAt: { en: 'Active since', zh: '触发时间' },
} as const satisfies Record<string, LocalText>

function toAlertEvent(alert: z.infer<typeof PromAlert>): AppEvent {
  const name = alert.labels['alertname'] ?? 'alert'
  const instance = alert.labels['instance'] ?? alert.labels['job'] ?? ''
  const summary = clip(alert.annotations?.['summary'] ?? alert.annotations?.['description'], 500)
  const activeAt = alert.activeAt ?? ''
  const parsed = Date.parse(activeAt)
  const at = Number.isNaN(parsed) ? Date.now() : parsed
  const fingerprint = alertFingerprint(alert.labels)
  return {
    id: `alert.firing/${name}/${fingerprint}/${activeAt}`,
    trigger: 'alert.firing',
    title: summary !== '' ? `${name}: ${summary}` : name,
    subject: instance !== '' ? `${name} (${instance})` : name,
    at,
    data: {
      name,
      state: alert.state,
      instance,
      summary,
      value: alert.value ?? '',
      activeAt,
    },
  }
}

const labelSelectorFields = {
  match: z.array(z.string().min(1)).optional().describe('Optional series selectors'),
  start: isoOrUnix.optional().describe('Start timestamp'),
  end: isoOrUnix.optional().describe('End timestamp'),
}

async function listPrometheusStrings(
  http: AppHttp,
  path: string,
  params: Readonly<Record<string, string>> | undefined,
  input: { readonly match?: readonly string[] | undefined; readonly start?: string | undefined; readonly end?: string | undefined },
) {
  const response = await http.json(envelope(z.array(z.string())), {
    path,
    ...params === undefined ? {} : { params },
    query: { 'match[]': input.match, start: input.start, end: input.end },
  })
  return unwrap(response)
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'metrics.query',
    title: { en: 'Run an instant query', zh: '执行即时查询' },
    description: 'Evaluate a PromQL expression at a single point in time. Returns the result type and matching series values.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('PromQL expression, such as up or rate(http_requests_total[5m])'),
      time: isoOrUnix.optional().describe('Evaluation timestamp; defaults to now'),
      timeout: z.string().min(1).optional().describe('Evaluation timeout duration, such as 10s'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.json(envelope(QueryData), {
        path: 'api/v1/query',
        query: { query: input.query, time: input.time, timeout: input.timeout },
      })
      const data = unwrap(response)
      if (data.resultType === 'vector') {
        const items = data.result.slice(0, maxItems).map(formatVectorItem)
        return { more: data.result.length > maxItems, data: { resultType: 'vector', result: items } }
      }
      if (data.resultType === 'matrix') {
        const items = data.result.slice(0, maxItems).map(item => ({
          metric: item.metric,
          samples: formatMatrixSamples(item, 100),
        }))
        return { more: data.result.length > maxItems, data: { resultType: 'matrix', result: items } }
      }
      const pair: JsonValue = { at: new Date(data.result[0] * 1000).toISOString(), value: data.result[1] }
      return { data: { resultType: data.resultType, result: pair } }
    },
  }),
  operation({
    id: 'metrics.range',
    title: { en: 'Run a range query', zh: '执行区间查询' },
    description: 'Evaluate a PromQL expression over a time range with a fixed step. Returns matrix series with timestamped sample values.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('PromQL expression'),
      start: isoOrUnix.describe('Inclusive start timestamp'),
      end: isoOrUnix.describe('Inclusive end timestamp'),
      step: z.string().min(1).describe('Query resolution step, such as 60s or 5m'),
      timeout: z.string().min(1).optional().describe('Evaluation timeout duration'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.json(envelope(RangeData), {
        path: 'api/v1/query_range',
        query: { query: input.query, start: input.start, end: input.end, step: input.step, timeout: input.timeout },
      })
      const data = unwrap(response)
      return {
        more: data.result.length > maxItems,
        data: {
          resultType: data.resultType,
          series: data.result.slice(0, maxItems).map(item => ({
            metric: item.metric,
            samples: formatMatrixSamples(item, 200),
          })),
        },
      }
    },
  }),
  operation({
    id: 'series.find',
    title: { en: 'Find time series', zh: '查找时间序列' },
    description: 'List time series label sets matching one or more PromQL series selectors.',
    effect: 'read',
    input: z.strictObject({
      match: z.array(z.string().min(1)).min(1).describe('PromQL series selectors, such as up{job="api"}'),
      start: isoOrUnix.optional().describe('Start timestamp of the lookup window'),
      end: isoOrUnix.optional().describe('End timestamp of the lookup window'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.json(envelope(z.array(z.record(z.string(), z.string()))), {
        path: 'api/v1/series',
        query: { 'match[]': input.match, start: input.start, end: input.end },
      })
      const series = unwrap(response)
      return { more: series.length > maxItems, data: series.slice(0, maxItems) }
    },
  }),
  operation({
    id: 'labels.list',
    title: { en: 'List label names', zh: '列出标签名称' },
    description: 'List available Prometheus label names, optionally restricted by series selectors and time window.',
    effect: 'read',
    input: z.strictObject(labelSelectorFields),
    async run({ http, maxItems }, input) {
      const labels = await listPrometheusStrings(http, 'api/v1/labels', undefined, input)
      return { more: labels.length > maxItems, data: labels.slice(0, maxItems) }
    },
  }),
  operation({
    id: 'labels.values',
    title: { en: 'List label values', zh: '列出标签取值' },
    description: 'List distinct values for one Prometheus label name, such as __name__ for metric names or job for scrape jobs.',
    effect: 'read',
    input: z.strictObject({
      name: labelName,
      ...labelSelectorFields,
    }),
    async run({ http, maxItems }, input) {
      const values = await listPrometheusStrings(http, 'api/v1/label/{name}/values', { name: input.name }, input)
      return { more: values.length > maxItems, data: values.slice(0, maxItems) }
    },
  }),
  operation({
    id: 'alerts.list',
    title: { en: 'List alerts', zh: '列出告警' },
    description: 'List active Prometheus alerts with their state, labels, annotations, value, and activation time.',
    effect: 'read',
    input: z.strictObject({
      state: z.enum(['all', 'firing', 'pending']).default('all').describe('Filter alerts by state'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.json(envelope(z.object({ alerts: z.array(PromAlert) })), { path: 'api/v1/alerts' })
      const all = unwrap(response).alerts
      const filtered = input.state === 'all' ? all : all.filter(item => item.state === input.state)
      return {
        more: filtered.length > maxItems,
        data: filtered.slice(0, maxItems).map(alert => ({
          name: alert.labels['alertname'] ?? '',
          state: alert.state,
          activeAt: alert.activeAt ?? '',
          value: alert.value ?? '',
          summary: clip(alert.annotations?.['summary'] ?? alert.annotations?.['description'], 500),
          labels: alert.labels,
        })),
      }
    },
  }),
  operation({
    id: 'rules.list',
    title: { en: 'List rule groups', zh: '列出规则组' },
    description: 'List Prometheus alerting and recording rule groups across pages with their rules, queries, and health.',
    effect: 'read',
    input: z.strictObject({
      type: z.enum(['alert', 'record']).optional().describe('Restrict to alerting or recording rules'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => unwrap(RulesEnvelope.parse(body)).groups,
        { path: 'api/v1/rules', query: { group_limit: 20, type: input.type } },
        RULES_PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(group => ({
          name: group.name,
          file: group.file ?? '',
          interval: group.interval ?? null,
          lastEvaluation: group.lastEvaluation ?? '',
          rules: group.rules.map(rule => ({
            name: rule.name,
            type: rule.type,
            state: rule.state ?? '',
            health: rule.health ?? '',
            query: clip(rule.query, 500),
            activeAlerts: rule.alerts?.length ?? 0,
          })),
        })),
      }
    },
  }),
  operation({
    id: 'targets.list',
    title: { en: 'List scrape targets', zh: '列出采集目标' },
    description: 'List Prometheus scrape targets with pool, address, health, last scrape time, and error message.',
    effect: 'read',
    input: z.strictObject({
      state: z.enum(['active', 'dropped', 'any']).default('active').describe('Which targets to return'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.json(envelope(TargetsData), {
        path: 'api/v1/targets',
        query: { state: input.state },
      })
      const data = unwrap(response)
      const active = data.activeTargets.slice(0, maxItems).map(target => ({
        pool: target.scrapePool,
        url: target.scrapeUrl,
        health: target.health,
        lastScrape: target.lastScrape ?? '',
        lastError: clip(target.lastError, 500),
        labels: target.labels ?? {},
      }))
      const dropped = (data.droppedTargets ?? []).slice(0, maxItems).map(target => target.discoveredLabels)
      return {
        more: data.activeTargets.length > maxItems || (data.droppedTargets?.length ?? 0) > maxItems,
        data: { active, dropped },
      }
    },
  }),
  operation({
    id: 'config.reload',
    title: { en: 'Reload configuration', zh: '重载配置' },
    description: 'Trigger a live reload of the Prometheus configuration file. Requires the server to run with --web.enable-lifecycle.',
    effect: 'write',
    input: z.strictObject({}),
    preview: () => 'Reload Prometheus configuration on the connected server',
    async run({ http }) {
      await http.send({ method: 'POST', path: '-/reload' })
      return { data: { reloaded: true } }
    },
  }),
]

async function checkPrometheus({ http, connection }: AppContext): Promise<CheckResult> {
  const response = await http.json(envelope(BuildInfo), { path: 'api/v1/status/buildinfo' })
  const info = unwrap(response)
  return {
    account: new URL(connection.baseUrl).host,
    version: info.version,
  }
}

const PROM_ALERT_STATE: StateField = {
  field: 'state',
  values: {
    firing: { label: { en: 'Firing', zh: '触发中' }, tone: 'bad' },
    pending: { label: { en: 'Pending', zh: '待定' }, tone: 'warning' },
    inactive: { label: { en: 'Inactive', zh: '未触发' }, tone: 'good' },
  },
}

const TARGET_STATE: StateField = {
  field: 'health',
  values: {
    up: { label: { en: 'Up', zh: '在线' }, tone: 'good' },
    down: { label: { en: 'Down', zh: '离线' }, tone: 'bad' },
    unknown: { label: { en: 'Unknown', zh: '未知' }, tone: 'warning' },
  },
}

const presentation: AppPresentation = {
  accent: '#e6522c',
  views: [
    {
      id: 'alerts',
      title: { en: 'Alerts', zh: '告警' },
      operation: 'alerts.list',
      input: { state: 'firing' },
      empty: { en: 'No firing alerts', zh: '没有触发中的告警' },
    },
    {
      id: 'targets',
      title: { en: 'Targets', zh: '采集目标' },
      operation: 'targets.list',
      input: { state: 'active' },
      empty: { en: 'No active scrape targets', zh: '没有活跃的采集目标' },
    },
    {
      id: 'rules',
      title: { en: 'Rules', zh: '规则组' },
      operation: 'rules.list',
      input: {},
      empty: { en: 'No rule groups', zh: '暂无规则组' },
    },
  ],
  results: {
    'metrics.query': {
      kind: 'table',
      rows: 'result',
      columns: [
        { field: 'metric', label: { en: 'Metric', zh: '指标标签' } },
        { field: 'value', label: { en: 'Value', zh: '当前值' } },
        { field: 'at', label: { en: 'Time', zh: '时间' } },
      ],
    },
    'metrics.range': {
      kind: 'table',
      rows: 'series',
      columns: [
        { field: 'metric', label: { en: 'Metric', zh: '指标标签' } },
        { field: 'samples', label: { en: 'Samples', zh: '采样序列' } },
      ],
    },
    'series.find': { kind: 'table' },
    'labels.list': { kind: 'table' },
    'labels.values': { kind: 'table' },
    'alerts.list': { kind: 'items', title: 'name', details: ['summary', 'value'], state: PROM_ALERT_STATE, at: 'activeAt' },
    'rules.list': { kind: 'items', title: 'name', details: ['file', 'interval'], at: 'lastEvaluation' },
    'targets.list': { kind: 'items', rows: 'active', title: 'url', details: ['pool', 'lastError'], state: TARGET_STATE, at: 'lastScrape', group: 'pool' },
  },
}

/** The Prometheus app. */
export const prometheus = defineApp({
  id: 'prometheus',
  name: 'Prometheus',
  summary: { en: 'Time-series metrics, PromQL queries, scrape targets, and alerts', zh: '时序指标、PromQL 查询、采集目标与告警' },
  family: 'monitoring',
  cost: 'free',
  mark: 'prometheus',
  server: { kind: 'self-hosted', placeholder: 'https://prometheus.example.com', defaultUrl: 'http://localhost:9090' },
  auth: [
    basicAuth({
      password: { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
      help: {
        en: 'Enter a user name and password configured under basic_auth_users in your Prometheus web configuration file.',
        zh: '输入在 Prometheus Web 配置文件 basic_auth_users 中设置的用户名和密码。',
      },
    }),
    tokenAuth({
      help: {
        en: 'Paste a bearer token accepted by your Prometheus server or its authenticating proxy.',
        zh: '粘贴 Prometheus 服务器或其认证代理接受的访问令牌。',
      },
    }),
    noAuth(),
  ],
  operations,
  presentation,
  events: {
    triggers: [{
      id: 'alert.firing',
      title: { en: 'An alert is firing', zh: '有告警触发' },
      fields: ALERT_FIELDS,
    }],
    async poll({ http }, cursor) {
      const response = await http.json(envelope(z.object({ alerts: z.array(PromAlert) })), { path: 'api/v1/alerts' })
      const firing = unwrap(response).alerts.filter(alert => alert.state === 'firing')
      const keys = firing.map(alertCursorKey).sort()
      if (cursor === undefined) return { events: [], cursor: JSON.stringify(keys) }
      const seen = parseSeenCursor(cursor)
      const events = firing
        .filter(alert => !seen.has(alertCursorKey(alert)))
        .map(toAlertEvent)
        .sort((left, right) => left.at - right.at)
      return { events, cursor: JSON.stringify(keys) }
    },
  },
  examples: [
    { en: 'Show all scrape targets that are currently down', zh: '列出当前状态异常的所有采集目标' },
    { en: 'Check the 95th percentile request latency over the last hour', zh: '查看过去一小时的 95 分位请求延迟' },
    { en: 'Notify me when a new Prometheus alert starts firing', zh: '有新的 Prometheus 告警触发时通知我' },
  ],
  tested: 'Prometheus 3.17.0',
  check: checkPrometheus,
})
