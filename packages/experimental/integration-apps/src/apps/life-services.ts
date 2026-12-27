/** Read-only smart home state, MQTT subscriptions, weather forecasts, places and household budgets. */
import { basicAuth, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, LocalText, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

function life(
  app: Omit<AppDefinition, 'id' | 'presentation' | 'operations' | 'cost' | 'check'> & { id: string },
  accent: string,
  first: OperationDefinition,
  extra: OperationDefinition[] = [],
): AppDefinition {
  const operations = [first, ...extra]
  return defineApp({
    ...app, cost: 'free', operations,
    presentation: {
      accent,
      views: [{
        id: 'overview', operation: first.id, input: {}, title: first.title,
        empty: { en: 'No entries returned', zh: '没有返回记录' },
      }],
      results: Object.fromEntries(operations.map(op => [op.id, { kind: 'table' as const }])),
    },
    async check(context) {
      await first.run(context, first.input.parse({}))
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

const state = z.object({ entity_id: z.string(), state: z.string(), last_changed: z.string() })
const home = life({
  id: 'home-assistant', name: 'Home Assistant', family: 'automation', mark: 'homeassistant',
  summary: { en: 'Read entity states and their last change times.', zh: '查看实体状态和上次变化时间。' },
  server: { kind: 'self-hosted', placeholder: 'https://home.example.com' },
  auth: [tokenAuth({ help: {
    en: 'Use a long-lived access token from the Security tab of your Home Assistant profile.',
    zh: '在 Home Assistant 个人资料的安全选项卡创建长期访问令牌。',
  } })],
  examples: [
    { en: 'Which lights are on?', zh: '哪些灯还亮着？' },
    { en: 'When did the front door sensor last change?', zh: '前门传感器上次变化是什么时候？' },
  ],
  tested: 'Home Assistant REST /api/states',
}, '#18BCF2', operation({
  id: 'states.list', title: { en: 'Entity states', zh: '实体状态' },
  description: 'Read Home Assistant states, optionally filtering by domain such as light or sensor.',
  effect: 'read', input: z.strictObject({ domain: z.string().regex(/^[a-z0-9_]+$/u).optional() }),
  async run({ http, maxItems }, { domain }) {
    const rows = await http.json(z.array(state), { path: 'api/states' })
    const selected = domain ? rows.filter(row => row.entity_id.startsWith(domain + '.')) : rows
    return { data: selected.slice(0, maxItems), more: selected.length > maxItems }
  },
}), [operation({
  id: 'states.read', title: { en: 'Read entity', zh: '读取实体' }, effect: 'read',
  description: 'Read one known Home Assistant entity by domain and object ID, e.g. light.hall.',
  input: z.strictObject({ entity: z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/u) }),
  async run({ http }, params) { return { data: [await http.json(state, { path: 'api/states/{entity}', params })] } },
})])

const mqtt = life({
  id: 'emqx', name: 'EMQX', family: 'automation',
  summary: { en: 'Inspect MQTT topic subscriptions on an EMQX broker.', zh: '查看 EMQX 服务器上的 MQTT 主题订阅。' },
  server: { kind: 'self-hosted', placeholder: 'https://emqx.example.com:18083' },
  auth: [basicAuth({
    user: { key: 'user', label: { en: 'API key', zh: 'API 密钥标识' }, kind: 'text' },
    password: { key: 'password', label: { en: 'API secret', zh: 'API 密钥' }, kind: 'secret' },
    help: { en: 'Use a read-only EMQX Dashboard API key and secret.', zh: '使用 EMQX 控制台的只读 API 密钥标识和密钥。' },
  })],
  examples: [
    { en: 'List subscribed MQTT topics', zh: '列出已订阅的 MQTT 主题' },
    { en: 'Check the QoS for home/temperature', zh: '查看 home/temperature 的服务质量等级' },
  ],
  tested: 'EMQX REST v5',
}, '#00A884', operation({
  id: 'subscriptions.list', title: { en: 'MQTT subscriptions', zh: 'MQTT 订阅' }, effect: 'read',
  description: 'Read MQTT topic filters and QoS from EMQX. Optional topic matches an exact subscription.',
  input: z.strictObject({ topic: z.string().min(1).optional() }),
  async run({ http, maxItems }, { topic }) {
    const limit = Math.min(100, maxItems)
    const result = await http.json(z.object({
      data: z.array(z.object({ topic: z.string(), qos: z.number().int().min(0).max(2) })),
      meta: z.object({ hasnext: z.boolean().optional(), count: z.number().optional() }),
    }), { path: 'api/v5/subscriptions', query: { topic, limit, page: 1 } })
    return { data: result.data.slice(0, limit), more: result.meta.hasnext === true || (result.meta.count ?? result.data.length) > limit }
  },
}))

const coordinates = z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
const locationHelp: LocalText = {
  en: 'Enter default coordinates as decimal degrees. They are sent to the forecast service.',
  zh: '输入默认地点的十进制度数坐标。预报服务会收到这些坐标。',
}
function location(context: AppContext) {
  const latitude = context.secret('latitude')?.trim()
  const longitude = context.secret('longitude')?.trim()
  const parsed = coordinates.safeParse({ latitude: latitude ? Number(latitude) : null, longitude: longitude ? Number(longitude) : null })
  if (!parsed.success) throw new IntegrationError('Enter valid coordinates.', 'INTEGRATION_INVALID_INPUT', { local: locationHelp })
  return parsed.data
}

const weather = life({
  id: 'open-meteo', name: 'Open-Meteo', family: 'data',
  summary: {
    en: 'Daily temperatures and precipitation forecasts for non-commercial use.',
    zh: '查询每日气温与降水预测，限非商业用途。',
  },
  server: { kind: 'fixed', url: 'https://api.open-meteo.com', editable: true },
  auth: [{
    ...noAuth(), id: 'location', kind: 'fields', help: locationHelp, label: { en: 'Forecast location', zh: '预报地点' },
    fields: [
      { key: 'latitude', label: { en: 'Latitude', zh: '纬度' }, kind: 'text' },
      { key: 'longitude', label: { en: 'Longitude', zh: '经度' }, kind: 'text' },
    ],
  }],
  examples: [
    { en: 'What are the high and low temperatures tomorrow?', zh: '明天的最高温和最低温是多少？' },
    { en: 'Which days might be rainy this week?', zh: '本周哪几天可能会下雨？' },
  ],
  tested: 'Open-Meteo Forecast API v1',
}, '#147AC1', operation({
  id: 'forecasts.daily', title: { en: 'Daily forecast', zh: '每日预报' }, effect: 'read',
  description: 'Read local dates, daily low/high temperatures in Celsius and precipitation in mm. Defaults to the saved coordinates.',
  input: z.strictObject({ location: coordinates.optional(), days: z.number().int().min(1).max(16).default(7) }),
  async run(context, input) {
    const days = Math.min(input.days, context.maxItems)
    const values = z.array(z.number().nullable()).length(days)
    const { daily } = await context.http.json(z.object({ daily: z.object({
      time: z.array(z.string()).length(days), temperature_2m_min: values, temperature_2m_max: values, precipitation_sum: values,
    }) }), { path: 'v1/forecast', query: {
      ...(input.location ?? location(context)), timezone: 'auto', forecast_days: days,
      temperature_unit: 'celsius', precipitation_unit: 'mm',
      daily: 'temperature_2m_min,temperature_2m_max,precipitation_sum',
    } })
    return {
      data: daily.time.map((date, index) => ({
        date, lowC: daily.temperature_2m_min[index] ?? null, highC: daily.temperature_2m_max[index] ?? null,
        rainAndSnowMm: daily.precipitation_sum[index] ?? null, source: 'Open-Meteo',
      })),
      more: days < input.days, url: 'https://open-meteo.com/',
    }
  },
}))

const attribution = '© OpenStreetMap contributors'
const maps = life({
  id: 'openstreetmap', name: 'OpenStreetMap', family: 'search',
  summary: { en: 'Find places through your own Nominatim server.', zh: '通过自建 Nominatim 服务查找地点。' },
  server: { kind: 'self-hosted', placeholder: 'https://nominatim.example.com' }, auth: [noAuth()],
  examples: [
    { en: 'Find Kyoto Station on OpenStreetMap', zh: '在开放街图中查找京都站' },
    { en: 'Look up the coordinates of Lake Geneva', zh: '查询日内瓦湖的坐标' },
  ],
  tested: 'Nominatim 5 REST',
}, '#508A32', operation({
  id: 'database.status', title: { en: 'Map database', zh: '地图数据库' }, effect: 'read',
  description: 'Check the configured Nominatim database and report map attribution.', input: z.strictObject({}),
  async run({ http }) {
    const info = await http.json(z.object({ status: z.literal(0), message: z.string() }), { path: 'status', query: { format: 'json' } })
    return { data: [{ status: info.message, attribution }], url: 'https://www.openstreetmap.org/copyright' }
  },
}), [operation({
  id: 'places.search', title: { en: 'Search places', zh: '查找地点' }, effect: 'read',
  description: 'Search for a place by name or address on the configured OpenStreetMap Nominatim instance.',
  input: z.strictObject({ query: z.string().trim().min(1) }),
  async run({ http, maxItems }, input) {
    const limit = Math.min(40, maxItems)
    const rows = await http.json(z.array(z.object({ display_name: z.string(), lat: z.string(), lon: z.string() })), {
      path: 'search', query: { q: input.query, format: 'jsonv2', limit },
    })
    return { data: rows.slice(0, limit).map(row => ({ ...row, attribution })), url: 'https://www.openstreetmap.org/copyright' }
  },
})])

const budgetToken = tokenAuth({ header: 'x-api-key', help: {
  en: 'Enter the API key of your actual-http-api bridge and the sync ID of one budget.',
  zh: '输入自建 actual-http-api 服务的 API 密钥及单个账本的同步 ID。',
} })
const budget = life({
  id: 'actual-budget', name: 'Actual Budget', family: 'business',
  summary: { en: 'Read account balances through actual-http-api.', zh: '通过 actual-http-api 读取账户余额。' },
  server: { kind: 'self-hosted', placeholder: 'https://actual-api.example.com' },
  auth: [{ ...budgetToken, fields: [
    ...budgetToken.fields, { key: 'budget', kind: 'text', label: { en: 'Budget sync ID', zh: '账本同步 ID' } },
  ] }],
  examples: [
    { en: 'List my budget accounts', zh: '列出我的账本账户' },
    { en: 'Compare cleared and working balances', zh: '比较已结算余额与当前余额' },
  ],
  tested: 'actual-http-api v1',
}, '#7155D9', operation({
  id: 'accounts.list', title: { en: 'Account balances', zh: '账户余额' }, effect: 'read',
  description: 'Read account balances for the connected budget in Actual integer minor units, without transactions.',
  input: z.strictObject({}),
  async run(context) {
    const { data } = await context.http.json(z.object({ data: z.array(z.object({
      name: z.string(), clearedBalance: z.number().int(), workingBalance: z.number().int(),
    })) }), {
      path: 'v1/budgets/{budget}/accounts', params: { budget: context.secret('budget') ?? '' },
      query: { include_balances: true, exclude_closed: true },
    })
    return { data: data.slice(0, context.maxItems), more: data.length > context.maxItems }
  },
}))

/** Home, weather, map and personal finance services. */
export const lifeApps: AppDefinition[] = [home, mqtt, weather, maps, budget]
