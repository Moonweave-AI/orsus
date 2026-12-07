/** Compare the loaded feed registries with the catalog and the original flow research. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { assertNever } from '../packages/util/values/src/index.ts'
import { commandsOf, loadOpenCliCommand, openCliFeedDescriptors } from '../apps/desktop/src/feed-adapters.ts'
import type { FeedCommand, OpenCliFeedDescriptor } from '../apps/desktop/src/feed-descriptor.ts'
import FeedController from '../packages/workspace/feed-collector/src/index.ts'
import { feedCatalog } from '../packages/workspace/feed-collector/src/catalog.ts'
import { heldFeedFlows } from '../packages/workspace/feed-collector/src/held-flows.ts'
import { getInputAdapter, inputSources } from '../packages/workspace/feed-collector/src/input-routes.ts'
import { issuerProviderForSource, issuerResource } from '../packages/workspace/feed-collector/src/issuer-providers.ts'
import { publicWebScope } from '../packages/workspace/feed-collector/src/public-web-sites.ts'
import { publisherSource } from '../packages/workspace/feed-collector/src/publisher-feeds.ts'
import { routes } from '../packages/workspace/feed-collector/src/routes.ts'
import { unverifiedFeedFlows } from '../packages/workspace/feed-collector/src/unverified-feed-flows.ts'
import type { FeedFlow } from '../packages/workspace/feed-collector/src/types.ts'
import { wechatMessageFlow } from '../packages/workspace/feed-collector/src/wechat-message-provider.ts'

const flows = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const
const flowName = { F1: '推荐', F2: '关注或订阅', F3: '话题或社区', F4: '热门或榜单', F5: '账号或创作者更新', F6: '收藏或历史' }
const researchSchema = z.object({
  scope: z.object({ sources: z.number(), flows: z.number() }),
  sources: z.array(z.object({
    name: z.string(),
    flows: z.array(z.object({
      id: z.string(), flow: z.enum(flows), solution_status: z.string(), target: z.string(),
      previous_failure: z.string(), research_file: z.string().optional(),
      primary_path: z.string().optional(), auth: z.string().optional(), limitations: z.string().optional(),
      citations: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
    })),
  })),
})
const findingsSchema = z.array(z.object({
  source: z.string(),
  flow: z.enum(flows),
  /** Compare the route identifier so a finding against a removed adapter expires. */
  matches: z.array(z.string()).min(1),
  replacementProbe: z.object({ input: z.string(), url: z.url() }).optional(),
  reason: z.string(),
  reasonCode: z.string().optional(),
  scopeNote: z.boolean().optional(),
  /** A loaded reader requires publisher-issued application access before use. */
  providerGate: z.literal(true).optional(),
  /** A tested reader is conditionally registered after publisher approval. */
  conditionalReader: z.literal(true).optional(),
  /** The reader needs an optional native runtime that is absent from the inventory process. */
  runtimeGate: z.literal(true).optional(),
  evidence: z.array(z.string()).min(1),
}))
const reasonByStatus: Readonly<Record<string, string>> = {
  paid: '需平台合作、付费权限或获准的 API 凭据，当前发行版缺少此授权链路。',
  scope: '现有候选数据集与目标范围不同，当前无符合原目标的适配器。',
  browser_capture_design: '授权页面、入口响应及目标流尚待核验，当前未接入读取命令。',
  oss_supported: '存在开源候选，当前缺少已接入且验证过目标语义的适配器。',
  unresolved: '缺少可确认的端点、目标数据集或授权路径，当前未接入。',
  official_supported: '研究找到官方候选，当前未接入对应的接口或授权方式。',
  publisher_or_paid_access_required: '上游需要发行方合作或付费权限，当前缺少读取链路。',
  scope_correction: '候选只覆盖替代数据集，当前缺少符合原目标的读取链路。',
}

type AdapterKind = 'host-fixed' | 'host-resource' | 'host-account' | 'host-publisher' | 'desktop-browser' | 'desktop-http'
interface Adapter {
  kind: AdapterKind
  key: string
  input?: string
  optionalInput?: true
  url?: string
  authorization?: string
  loadError?: string
  manualOnly?: true
  datasetMismatch?: true
  platform?: 'darwin'
  /** Application required for the normal account authorization UI. */
  runtime?: 'desktop'
}

function mapKey(name: string, flow: FeedFlow): string {
  return JSON.stringify([name, flow])
}

function distinctMap<T>(entries: readonly (readonly [string, T])[]): Map<string, T> {
  const result = new Map<string, T>()
  for (const [key, item] of entries) {
    if (result.has(key)) throw new Error(`Duplicate feed inventory key: ${key}`)
    result.set(key, item)
  }
  return result
}

async function describeDesktopCommand(source: OpenCliFeedDescriptor, selected: FeedCommand): Promise<Adapter> {
  const input = selected.input?.kind
  const url = selected.origin ?? source.origin
  const key = selected.driver === 'local'
    ? `desktop-local:${url}`
    : `desktop-opencli:${selected.site}/${selected.name}`
  const identity = { key, url, ...(input && { input }), ...(selected.input?.optional && { optionalInput: true as const }) }
  try {
    const command = await loadOpenCliCommand(selected)
    const browser = command.browser !== false
    const authorization = selected.authentication === 'required' ? 'browser-login-required'
      : browser ? desktopAnonymous(selected) ? 'browser-public' : 'persistent-browser-session' : undefined
    const manualOnly = !desktopHostEligible(selected)
    return { ...identity, kind: browser ? 'desktop-browser' : 'desktop-http', ...(authorization && { authorization }), ...(manualOnly && { manualOnly: true }) }
  } catch (error) {
    return { ...identity, kind: 'desktop-browser', loadError: String(error) }
  }
}

function desktopAnonymous(command: FeedCommand): boolean {
  return command.authentication === 'anonymous' || command.driver === 'local' && !command.browser
}

function desktopHostEligible(command: FeedCommand): boolean {
  return desktopAnonymous(command) || command.authCookies !== undefined || command.authStorage !== undefined
    || command.instance !== undefined || command.authPage !== undefined
}

async function desktopAdapters() {
  const result = new Map<FeedCommand, Adapter>()
  for (const source of openCliFeedDescriptors) {
    for (const command of commandsOf(source)) result.set(command, await describeDesktopCommand(source, command))
  }
  return result
}

function hostCatalog() {
  const ctx = new Context()
  // The catalog only checks that the credentials service is present. No account is read or connected.
  ctx.provide('credentials', {})
  // The shipped Desktop Host supplies this trusted callback through its private shell channel.
  // Catalog projection checks only its presence; inventory must never request authorization.
  ctx.provide('desktopFeedProvider', {
    catalog: () => [],
    authorizeDouban: () => { throw new Error('Inventory cannot open native authorization') },
  })
  const owner = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } } } })
  return new FeedController(owner, FeedController.Config({})).catalog()
}

/** Classify the catalog's exact native provider/flow metadata without opening authorization. */
function nativeAuthorization(source: ReturnType<typeof hostCatalog>[number], flow: FeedFlow): string | undefined {
  switch (source.nativeAccount) {
    case undefined: return undefined
    case 'maimai': return source.nativeMaimaiFlows?.includes(flow) ? 'maimai-native' : undefined
    case 'bereal': return source.nativeBeRealFlows?.includes(flow) ? 'bereal-native' : undefined
    case 'yangshipin': return source.nativeYangshipinFlows?.includes(flow) ? 'yangshipin-native' : undefined
    case 'douban': return source.nativeDoubanFlows?.includes(flow) ? 'douban-native' : undefined
    case 'lizhi': return source.nativeLizhiFlows?.includes(flow) ? 'lizhi-native' : undefined
    case 'apple-news-local':
      if (source.nativeAppleNewsEditorialCacheFlows?.includes(flow)) return 'apple-news-editorial-cache'
      if (source.nativeAppleNewsFollowingCacheFlows?.includes(flow)) return 'apple-news-following-cache'
      if (source.nativeAppleNewsCacheFlows?.includes(flow)) return 'apple-news-channel-cache'
      if (flow === 'F6') return 'apple-news-local'
      throw new Error(`Unaccounted Apple News native flow: ${flow}`)
    default: return assertNever(source.nativeAccount)
  }
}

function cell(value: string): string {
  return value.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ')
}

const { values } = parseArgs({ options: {
  research: { type: 'string' },
  findings: { type: 'string' },
  output: { type: 'string' },
} })
if (!values.research || !values.output) throw new Error('Required flags: --research all-flows.json --output directory')
const research = researchSchema.parse(JSON.parse(await readFile(values.research, 'utf8')))
const findings = values.findings ? findingsSchema.parse(JSON.parse(await readFile(values.findings, 'utf8'))) : []
const findingsByFlow = Map.groupBy(findings, row => mapKey(row.source, row.flow))
const researched = distinctMap(research.sources.flatMap(source => source.flows.map(row => [mapKey(source.name, row.flow), row] as const)))
if (research.sources.length !== research.scope.sources || researched.size !== research.scope.flows) {
  throw new Error('Research scope does not match its source and flow counts')
}
const held = distinctMap(heldFeedFlows.map(row => [mapKey(row.sourceName, row.flow), row]))
const unverified = distinctMap(unverifiedFeedFlows.map(row => [mapKey(row.sourceName, row.flow), row]))
const host = distinctMap(hostCatalog().map(row => [row.name, row]))
const fixed = distinctMap(routes.map(row => [mapKey(row.sourceName, row.flow), row]))
const desktopSources = distinctMap(openCliFeedDescriptors.map(source => [source.sourceName, source]))
const desktop = await desktopAdapters()
const allKeys = new Set(feedCatalog.flatMap(source => source.flows.map(flow => mapKey(source.name, flow))))
const addedFlowKeys = new Set([mapKey('集思录', 'F6')])
const presentAddedFlows = [...addedFlowKeys].filter(key => allKeys.has(key))
if (feedCatalog.length !== 485 || allKeys.size - presentAddedFlows.length !== 1760) {
  throw new Error(`Expected 485 sources and 1760 original flows, got ${feedCatalog.length} sources and ${allKeys.size} total flows`)
}
if (host.size !== feedCatalog.length || allKeys.size !== feedCatalog.reduce((count, row) => count + row.flows.length, 0)) {
  throw new Error('Host catalog does not match the source registry')
}
for (const [registry, keys] of [
  ['host-fixed', fixed.keys()], ['held', held.keys()],
  ['desktop', openCliFeedDescriptors.flatMap(source => flows.filter(flow => source.commands[flow]).map(flow => mapKey(source.sourceName, flow)))],
  ['unverified', unverified.keys()], ['research', researched.keys()],
  ['findings', findingsByFlow.keys()],
  ['host-resource', [...inputSources].flatMap(([name, row]) => row.flows.map(flow => mapKey(name, flow)))],
] as const) {
  for (const key of keys) {
    if (!allKeys.has(key)) throw new Error(`Unknown ${registry} catalog key: ${key}`)
  }
}

const sources = feedCatalog.map((source) => {
  const projected = host.get(source.name)
  if (!projected || projected.id !== source.id || projected.flows.join() !== source.flows.join()) {
    throw new Error(`Host projection differs from the catalog: ${source.name}`)
  }
  const issuer = issuerProviderForSource(source.name)
  const desktopSource = desktopSources.get(source.name)
  const entries = source.flows.map((flow) => {
    const key = mapKey(source.name, flow)
    const target = researched.get(key)
    const heldFlow = held.get(key)
    const unverifiedFlow = unverified.get(key)
    const mask = heldFlow?.reason ?? unverifiedFlow?.status
    const partialReason = heldFlow?.partialReason ?? unverifiedFlow?.partialReason
    const adapters: Adapter[] = []
    const route = fixed.get(key)
    if (route) adapters.push({ key: `host-fixed:${route.url}`, kind: 'host-fixed', url: route.url })
    const inputAdapter = getInputAdapter(source.name, flow)
    if (inputAdapter) {
      const input = inputAdapter.inputByFlow?.[flow] ?? inputAdapter.input
      adapters.push({
        key: `host-resource:${inputAdapter.fixedOrigin ?? input}`, kind: 'host-resource', input,
        ...(inputAdapter.fixedOrigin && { url: inputAdapter.fixedOrigin }),
      })
    }
    if (projected.available.includes(flow) !== (adapters.length > 0)) throw new Error(`Unaccounted Host public read: ${key}`)
    if (projected.accountFlows?.includes(flow)) {
      const authorization = nativeAuthorization(projected, flow) ?? (projected.mailbox ? 'gmx-app-password'
        : issuer?.id === 'kugou' ? 'host-native-qr:kugou'
          : issuer ? `issuer-broker:${issuer.id}` : 'mastodon-instance-oauth')
      const input = issuer ? issuerResource(issuer, source.name, flow)?.input
        : projected.mailbox && flow === 'F5' ? 'account'
          : projected.inputFlows?.includes(flow) ? projected.inputByFlow?.[flow] ?? projected.input : undefined
      adapters.push({ key: `host-account:${authorization}`, kind: 'host-account', authorization, ...(input && { input }),
        ...(projected.nativeAccount === 'apple-news-local' && { platform: 'darwin' as const }),
        ...((['yangshipin-native', 'douban-native', 'bereal-native'].includes(authorization)) && { runtime: 'desktop' as const }) })
    }
    const publisher = publisherSource(source.name, flow)
    if (publisher) adapters.push({ key: `host-publisher:${publisher}`, kind: 'host-publisher', authorization: 'publisher-seat', input: 'account', manualOnly: true })
    const desktopCommand = desktopSource?.commands[flow]
    const desktopReader = desktopCommand && desktop.get(desktopCommand)
    if (desktopReader) adapters.push(desktopReader)
    const loaded = adapters.filter(adapter => !adapter.loadError)
    const allReviews = findingsByFlow.get(key) ?? []
    const applicableReviews = allReviews.filter(row => row.matches.some(match => loaded.some(adapter => adapter.key === match))
      && (!row.replacementProbe || inputAdapter?.resolve(row.replacementProbe.input, flow)?.href !== row.replacementProbe.url))
    const reviews = applicableReviews.filter(row => !row.scopeNote && !row.providerGate)
    const providerGates = allReviews.filter(row => row.providerGate
      && (row.conditionalReader || applicableReviews.includes(row)))
    const runtimeGates = allReviews.filter(row => row.runtimeGate)
    const scopeNote = applicableReviews.filter(row => row.scopeNote).map(row => row.reason).join(' ')
    const matching = loaded.filter(adapter => reviews.every(review => !review.matches.includes(adapter.key)))
    const conditionalWechat = wechatMessageFlow(source.name, flow)
      && projected.unavailableReasons?.[flow] === 'local-source-unavailable' && loaded.length === 0
    const status = providerGates.length > 0 ? 'provider-gated'
      : runtimeGates.length > 0 || conditionalWechat ? 'runtime-gated'
        : partialReason && matching.length > 0 ? 'partial'
          : loaded.length === 0 && adapters.length > 0 ? 'load-failed'
            : mask ? loaded.length > 0 ? 'mask-conflict' : 'unwired'
              : matching.length > 0 ? 'registered-unverified'
                : loaded.length > 0 ? 'dataset-mismatch'
                  : 'unwired'
    const ownerVerification = matching.length > 0 && matching.every(adapter =>
      adapter.kind === 'host-account' || adapter.authorization === 'browser-login-required' || adapter.authorization === 'persistent-browser-session')
    const acceptanceStatus = status === 'registered-unverified' || status === 'partial'
      ? ownerVerification ? 'requires-owner-verification' : 'requires-online-verification' : undefined
    const reason = status === 'provider-gated' ? providerGates.map(row => row.reason).join(' ')
      : status === 'runtime-gated' ? conditionalWechat
        ? '已有可选的原生微信文章读取路径，但消息组件默认关闭；需启用消息运行时、配置并授权本地微信来源，当前默认组合不可采集。'
        : runtimeGates.map(row => row.reason).join(' ')
        : status === 'partial' ? partialReason
          : mask && loaded.length > 0 ? `适配器已加载，仍带保留标记（${mask}），需核对目标和授权。`
            : status === 'registered-unverified' ? '存在已加载的读取路径，在线行为及数据范围待验收。'
              : status === 'dataset-mismatch' ? reviews.map(review => review.reason).join(' ')
                : status === 'load-failed' ? '已登记的 Desktop 读取命令未能加载。'
                  : allReviews.some(review => !review.scopeNote) ? allReviews.filter(review => !review.scopeNote).map(review => review.reason).join(' ')
                    : reasonByStatus[mask ?? target?.solution_status ?? ''] ?? '当前 Host 和 Desktop 均无该流的读取路径。'
    return {
      flow, label: flowName[flow], status, reason,
      adapters: adapters.map(adapter => loaded.includes(adapter) && !matching.includes(adapter)
        ? { ...adapter, datasetMismatch: true as const } : adapter),
      ...(mask && { mask }), ...(acceptanceStatus && { acceptanceStatus }),
      ...(addedFlowKeys.has(key) && { addedSinceBaseline: true }),
      ...(scopeNote && { scopeNote }),
      ...(conditionalWechat && { conditionalNative: { provider: 'wechatMessageFeedProvider', platform: 'darwin',
        bundle: '@moonweaveai/cantilune-experimental-messages-profile', codeImplemented: true, defaultMounted: false,
        authorization: 'configured-local-source-and-native-grants', realAccountAcceptance: 'pending' } }),
      ...(target && { research: target }), ...(allReviews.length > 0 && { findings: allReviews }),
    }
  })
  const desktopLoginWindow = desktopSource !== undefined && (desktopSource.loginUrl !== undefined
    || commandsOf(desktopSource).some(command => !desktopAnonymous(command)))
  const desktopSearch = desktopSource?.search && desktop.get(desktopSource.search.command)
  const desktopDetail = desktopSource?.detail && desktop.get(desktopSource.detail.command)
  const desktopOperations = [desktopSearch, desktopDetail, ...entries.flatMap(entry => entry.adapters)]
  const publicWebSearch = publicWebScope(source.name)
  return {
    id: source.id, name: source.name, category: source.category,
    capabilities: {
      catalogNameFilter: true,
      ...(publicWebSearch && { publicWebSearch }),
      ...(projected.indexSearch && { indexedSearch: projected.indexSearch }),
      ...(projected.indexRead && { indexedRead: projected.indexRead }),
      hostNativeSearch: projected.capabilities?.nativeSearch ?? false,
      hostNativeSearchFlows: projected.nativeSearchFlows ?? [],
      ...(projected.nativeSearchInputByFlow && { hostNativeSearchInputByFlow: projected.nativeSearchInputByFlow }),
      hostCollectedSearch: projected.capabilities?.collectedSearch ?? false,
      hostCollectedRead: projected.capabilities?.collectedRead ?? false,
      hostNativeDetail: projected.capabilities?.nativeRead ?? false,
      hostPublicArticleSummary: projected.capabilities?.publicArticleRead ?? false,
      desktopLoginWindow,
      ...(desktopLoginWindow && { desktopLoginPage: desktopSource.loginUrl ?? desktopSource.origin }),
      persistentBrowserReader: desktopOperations.some(adapter =>
        adapter?.authorization === 'persistent-browser-session' || adapter?.authorization === 'browser-login-required'),
      desktopLoginFlows: entries.filter(entry => entry.adapters.some(adapter =>
        adapter.authorization === 'browser-login-required')).map(entry => entry.flow),
      desktopNativeSearch: desktopSearch !== undefined && !desktopSearch.loadError && !desktopSearch.manualOnly,
      desktopNativeDetail: desktopDetail !== undefined && !desktopDetail.loadError && !desktopDetail.manualOnly,
      desktopHostNativeSearch: Boolean(desktopSource?.search && desktopSearch && !desktopSearch.loadError
        && desktopHostEligible(desktopSource.search.command)),
      desktopHostNativeDetail: Boolean(desktopSource?.detail && desktopDetail && !desktopDetail.loadError
        && desktopHostEligible(desktopSource.detail.command)),
      ...(desktopSearch && { desktopSearch }),
      ...(desktopSource?.search && { desktopNativeSearchFlow: desktopSource.search.flow }),
      ...(desktopDetail && { desktopDetail }),
      desktopCollectedSearch: desktopOperations.some(adapter => adapter?.kind.startsWith('desktop-') && !adapter.loadError && !adapter.manualOnly),
      desktopCollectedRead: desktopOperations.some(adapter => adapter?.kind.startsWith('desktop-') && !adapter.loadError && !adapter.manualOnly),
      hostAccountFlows: projected.accountFlows ?? [],
      hostAutomaticCollectionFlows: entries.filter(entry =>
        entry.adapters.some(adapter => adapter.kind.startsWith('host-') && !adapter.manualOnly && !adapter.datasetMismatch)).map(entry => entry.flow),
      desktopAutomaticCollectionFlows: source.flows.filter((flow) => {
        const command = desktopSource?.commands[flow]
        if (!command || desktop.get(command)?.loadError) return false
        if (projected.accountFlows?.includes(flow)) {
          const selected = issuer && issuerResource(issuer, source.name, flow)
          if (!issuer || (command.input ? selected !== undefined && !selected.publicFallback : selected === undefined)) return false
        }
        const key = mapKey(source.name, flow)
        if (command.input ? getInputAdapter(source.name, flow) : fixed.has(key)) return false
        return desktopHostEligible(command) && !entries.find(entry => entry.flow === flow)?.adapters
          .some(adapter => adapter.kind.startsWith('desktop-') && adapter.datasetMismatch)
      }),
    },
    flows: entries,
  }
})

const rows = sources.flatMap(source => source.flows)
const gaps = rows.filter(row => row.status !== 'registered-unverified')
const exactOriginal = sources.flatMap(source => source.flows
  .filter(row => !row.addedSinceBaseline && row.status === 'registered-unverified')
  .map(row => ({ row, canSchedule: source.capabilities.hostAutomaticCollectionFlows.includes(row.flow)
    || source.capabilities.desktopAutomaticCollectionFlows.includes(row.flow) })))
const counts = {
  sources: sources.length,
  requestedFlows: rows.length,
  originalRequestedFlows: rows.length - presentAddedFlows.length,
  addedFlows: presentAddedFlows.length,
  hostFlowRegistrations: rows.filter(row => row.adapters.some(adapter => adapter.kind.startsWith('host-'))).length,
  desktopLoadableFlows: rows.filter(row => row.adapters.some(adapter => adapter.kind.startsWith('desktop-') && !adapter.loadError)).length,
  registeredUnion: rows.filter(row => row.adapters.some(adapter => !adapter.loadError)).length,
  adapterLoadErrors: rows.reduce((sum, row) => sum + row.adapters.filter(adapter => adapter.loadError).length, 0),
  missingFlows: gaps.length,
  originalScheduledExact: exactOriginal.filter(entry => entry.canSchedule).length,
  originalManualOnlyExact: exactOriginal.filter(entry => !entry.canSchedule).length,
  incompleteSources: sources.filter(source => source.flows.some(row => row.status !== 'registered-unverified')).length,
  sourcesWithoutAnyRemainingPath: sources.filter(source => source.flows.every(row => row.status !== 'registered-unverified')).length,
  desktopLoginWindows: sources.filter(source => source.capabilities.desktopLoginWindow).length,
  persistentBrowserReaders: sources.filter(source => source.capabilities.persistentBrowserReader).length,
  hostAccountSources: sources.filter(source => source.capabilities.hostAccountFlows.length > 0).length,
  hostNativeSearchSources: sources.filter(source => source.capabilities.hostNativeSearch).length,
  desktopNativeSearchSources: sources.filter(source => source.capabilities.desktopNativeSearch).length,
  nativeSearchSources: sources.filter(source => source.capabilities.hostNativeSearch || source.capabilities.desktopNativeSearch).length,
  indexedSearchSources: sources.filter(source => source.capabilities.indexedSearch !== undefined).length,
  indexedReadSources: sources.filter(source => source.capabilities.indexedRead !== undefined).length,
  publicWebSearchSources: sources.filter(source => source.capabilities.publicWebSearch !== undefined).length,
  fixedPublicWebSearchSources: sources.filter(source => source.capabilities.publicWebSearch === 'fixed').length,
  selectedSitePublicWebSearchSources: sources.filter(source => source.capabilities.publicWebSearch === 'site').length,
  sourcesWithoutNativeOrPublicWebSearch: sources.filter(source => !source.capabilities.hostNativeSearch
    && !source.capabilities.desktopNativeSearch && !source.capabilities.publicWebSearch).length,
  sourcesWithoutIndependentSearch: sources.filter(source => !source.capabilities.hostNativeSearch
    && !source.capabilities.desktopNativeSearch && !source.capabilities.publicWebSearch && !source.capabilities.indexedSearch).length,
  hostNativeDetailSources: sources.filter(source => source.capabilities.hostNativeDetail).length,
  desktopNativeDetailSources: sources.filter(source => source.capabilities.desktopNativeDetail).length,
  nativeDetailSources: sources.filter(source => source.capabilities.hostNativeDetail || source.capabilities.desktopNativeDetail).length,
  publicArticleSummarySources: sources.filter(source => source.capabilities.hostPublicArticleSummary).length,
  ownerAgentNativeSearchEligibleSources: sources.filter(source => source.name !== 'Spotify'
    && (source.capabilities.hostNativeSearch || source.capabilities.desktopHostNativeSearch)).length,
  ownerAgentNativeDetailEligibleSources: sources.filter(source => source.name !== 'Spotify'
    && (source.capabilities.hostNativeDetail || source.capabilities.desktopHostNativeDetail)).length,
  collectedSearchSources: sources.filter(source =>
    source.capabilities.hostCollectedSearch || source.capabilities.desktopCollectedSearch).length,
  collectedReadSources: sources.filter(source => source.capabilities.hostCollectedRead || source.capabilities.desktopCollectedRead).length,
  sourcesWithoutNativeSearch: sources.filter(source =>
    !source.capabilities.hostNativeSearch && !source.capabilities.desktopNativeSearch).length,
  sourcesWithoutNativeDetail: sources.filter(source =>
    !source.capabilities.hostNativeDetail && !source.capabilities.desktopNativeDetail).length,
  knownDatasetMismatches: rows.filter(row => row.status === 'dataset-mismatch').length,
  requiresOwnerVerification: rows.filter(row => row.acceptanceStatus === 'requires-owner-verification').length,
  statusCounts: Object.fromEntries([...Map.groupBy(rows, row => row.status)].map(([status, entries]) => [status, entries.length])),
  missingByReason: Object.fromEntries([...Map.groupBy(gaps, row => row.status === 'unwired'
    ? row.findings?.find(finding => !finding.scopeNote)?.reasonCode
      ?? row.mask ?? (row.findings?.some(finding => !finding.scopeNote) ? 'legacy-dataset-mismatch' : row.research?.solution_status ?? 'no-registration')
    : row.status)].map(([reason, entries]) => [reason, entries.length])),
  missingByFlow: Object.fromEntries(flows.map(flow => [flow, gaps.filter(row => row.flow === flow).length])),
  fromResearch: researched.size,
  researchStillMissing: gaps.filter(row => row.research).length,
  researchNowRegistered: rows.filter(row => row.research && row.status === 'registered-unverified').length,
  missingOutsideResearch: gaps.filter(row => !row.research).length,
}
const generatedAt = new Date().toISOString()
const lines = [
  '# Cantilune 信息流实现与缺口清单', '',
  `源码盘点时间：${generatedAt}（UTC）。`, '',
  `当前源码目录覆盖 ${counts.sources} 个来源、${counts.requestedFlows} 个目标流。Host 注册 ${counts.hostFlowRegistrations} 条，Desktop 成功加载 ${counts.desktopLoadableFlows} 条，按来源和流去重后 ${counts.registeredUnion} 条。纳入保留标记及列明的数据范围差异后，${counts.incompleteSources} 个来源仍有 ${counts.missingFlows} 条缺口，其中 ${counts.sourcesWithoutAnyRemainingPath} 个来源没有可列为已接线的目标流。`, '',
  `原研究的 ${counts.fromResearch} 条中，${counts.researchStillMissing} 条仍有缺口，${counts.researchNowRegistered} 条已接线、待在线验收。研究清单之外识别到 ${counts.missingOutsideResearch} 条当前缺口。`, '',
  `所有来源均可按名称筛选。独立平台搜索入口覆盖 ${counts.nativeSearchSources} 个来源（Host ${counts.hostNativeSearchSources} 个，Desktop ${counts.desktopNativeSearchSources} 个）。原站详情入口覆盖 ${counts.nativeDetailSources} 个来源（Host ${counts.hostNativeDetailSources} 个，Desktop ${counts.desktopNativeDetailSources} 个）。可搜索已保留条目的来源 ${counts.collectedSearchSources} 个，可读取已保留条目的来源 ${counts.collectedReadSources} 个；实际结果取决于该流是否成功采集、调用者权限及原始响应是否含正文。原站详情也仅适用于适配器支持的条目类型。`, '',
  `限定站点的公开网页搜索入口覆盖 ${counts.publicWebSearchSources} 个来源，其中 ${counts.fixedPublicWebSearchSources} 个有固定站点，${counts.selectedSitePublicWebSearchSources} 个需指定公开站点。有 ${counts.sourcesWithoutNativeOrPublicWebSearch} 个来源缺少这两类搜索入口。公开网页搜索依赖 Host 配置与索引结果。`, '',
  `独立出版索引提供 ${counts.indexedSearchSources} 个来源的检索和 ${counts.indexedReadSources} 个来源的索引详情。有 ${counts.sourcesWithoutIndependentSearch} 个来源没有以上任一种独立搜索入口。`, '',
  '这些覆盖数描述用户界面已登记的读取入口，不代表在线验收通过；详情入口也不保证全文，实际范围以适配器支持的条目类型和正文或摘要声明为准。Agent 工具还受本机所有者对话、账号权限和内容使用政策约束，受保护数据需要本次批准。Spotify 仅提供所有者界面读取。', '',
  `Host 带连接入口的来源 ${counts.hostAccountSources} 个。Desktop 提供 ${counts.desktopLoginWindows} 个来源窗口，${counts.persistentBrowserReaders} 个来源的至少一个读取命令使用浏览器会话。打开页面或保留 Cookie 只说明会话机制存在。该盘点未登录、请求平台或执行在线验收。`, '',
  `缺口原因合计（按当前代码标记优先）为 ${Object.entries(counts.missingByReason).map(([reason, count]) =>
    `${reason} ${count} 条`).join('、')}。`, '',
  `各流缺口为 ${flows.map(flow => `${flow} ${flowName[flow]} ${counts.missingByFlow[flow]} 条`).join('、')}。`, '',
  `原始目录中，存在自动采集读取声明、仍待在线及数据范围验收的流有 ${counts.originalScheduledExact} 条，另有 ${counts.originalManualOnlyExact} 条仅有手动读取声明。`, '',
  'JSON 的 originalScheduledExact 和 originalManualOnlyExact 保留历史字段名，分别统计原始目录中状态为 registered-unverified 且具有自动采集或仅手动读取声明的流，不表示完整范围或验收通过。registeredUnion 统计至少一个适配器可加载的流，包含仍受保留标记或审校结论限制的流。平台原生搜索、公开网页或索引搜索、已采集项搜索分别计数，不能相互补足。', '',
  `“已接线”表示 Host 目录或 Desktop 命令加载验证存在可调用路径。有 ${counts.requiresOwnerVerification} 条已接线或部分接线的流仍需持有者授权及实际来源验收（含本机授权）。JSON 保留端点、命令、授权类型、研究编号、审校依据和缺口原因。`, '',
]
let category: string | undefined
for (const [index, source] of sources.entries()) {
  if (source.category !== category) {
    category = source.category
    lines.push(`## ${category}`, '', '| 来源 | 已接线，待在线验收 | 缺失流、原因与目标 | 内容搜索及详情 | 登录路径 |', '| --- | --- | --- | --- | --- |')
  }
  const remaining = source.flows.filter(row => row.status !== 'registered-unverified')
  const missing = remaining.map(row => cell(`**${row.flow} ${row.label}** · ${row.reason}${row.research ? `（${row.research.id}，${row.research.target}）` : ''}`)).join('<br>')
  const registered = source.flows.filter(row => row.status === 'registered-unverified')
    .map(row => row.scopeNote ? cell(`${row.flow}（${row.scopeNote}）`) : row.flow).join('、')
  const account = [...new Set(source.flows.flatMap(row => row.adapters
    .filter(adapter => adapter.kind === 'host-account').flatMap(adapter => adapter.authorization ?? [])))]
  const login = [source.capabilities.desktopLoginWindow ? 'Desktop 独立窗口' : '', ...account].filter(Boolean).join('、')
  const content = [
    source.capabilities.hostNativeSearch && 'Host 平台搜索',
    source.capabilities.hostNativeDetail && 'Host 平台详情',
    source.capabilities.desktopNativeSearch && 'Desktop 平台搜索',
    source.capabilities.desktopNativeDetail && 'Desktop 平台详情',
    source.capabilities.hostCollectedSearch && 'Host 搜索已采集项',
    source.capabilities.hostCollectedRead && 'Host 读已采集详情',
    source.capabilities.desktopCollectedSearch && 'Desktop 搜索已采集项',
    source.capabilities.desktopCollectedRead && 'Desktop 读已采集详情',
  ].filter(Boolean).join('、')
  lines.push(`| ${cell(source.name)} | ${registered || '—'} | ${missing || '—'} | ${content || '—'} | ${login || '—'} |`)
  if (sources[index + 1]?.category !== category) lines.push('')
}
await mkdir(values.output, { recursive: true })
await Promise.all([
  writeFile(join(values.output, 'current-feed-inventory.json'), `${JSON.stringify({ generatedAt, counts, sources }, null, 2)}\n`),
  writeFile(join(values.output, '当前信息流实现与缺口.md'), `${lines.join('\n').trimEnd()}\n`),
])
process.stdout.write(`${JSON.stringify(counts, null, 2)}\n`)
