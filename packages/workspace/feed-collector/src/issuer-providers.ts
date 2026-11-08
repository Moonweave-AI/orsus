/** Public issuer application identities. Clients receive no provider secrets. */
import { feishuWorkspacePatterns } from './feishu-selection.ts'
import type { FeedFlow, FeedInputKind, IssuerProviderId } from './types.ts'

/** Resource the owner selects after connecting an issuer application. */
export interface IssuerResource {
  input: FeedInputKind
  flows: readonly FeedFlow[]
  patterns: Partial<Record<FeedFlow, RegExp>>
  /** Nonmatching selectors may use an existing public reader for this flow. */
  publicFallback?: true
}

/** Public OAuth client used to start consent. */
export interface IssuerProvider {
  id: IssuerProviderId
  sourceName: string
  sourceNames: readonly string[]
  clientId: string | undefined
  authorize: string
  scope: string
  /** Extra authorize query parameters required by this provider. */
  extra?: Readonly<Record<string, string>>
  /** Send the scope as Slack's user_scope parameter. */
  userScope?: boolean
  /** The broker stores a PKCE verifier before the browser opens. */
  pkce?: boolean
  /** The broker builds the authorization URL from the owner's handle. */
  brokerStart?: boolean
  /** The official client requires a local browser callback. */
  loopback?: true
  /** Value the owner must enter before consent can start. */
  hint?: 'handle'
  /** Supported HTTPS origins when the owner selects a server before consent. */
  sites?: readonly string[]
  /** Flows read for each catalog source after the owner connects. */
  flowsBySource: Readonly<Record<string, readonly FeedFlow[]>>
  /** Flows that also require a selected resource. */
  resourceBySource?: Readonly<Record<string, IssuerResource>>
}

const GUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const CONFLUENCE_CLOUD = new RegExp(`^${GUID}$`, 'i')
const CONFLUENCE_AUTHOR = new RegExp(`^${GUID}/[1-9][0-9]{0,19}/[A-Za-z0-9:_-]{8,128}$`, 'i')
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}$/
const DISCORD_CHANNEL = /^(?:https:\/\/discord\.com\/channels\/)?[1-9][0-9]{15,21}\/[1-9][0-9]{15,21}$/
const DISCORD_AUTHOR = /^(?:https:\/\/discord\.com\/channels\/)?[1-9][0-9]{15,21}\/[1-9][0-9]{15,21}\/author\/[1-9][0-9]{15,21}$/
const ROBOFLOW_PROJECT = new RegExp(
  String.raw`^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}|` +
  String.raw`https:\/\/universe\.roboflow\.com\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/` +
  String.raw`[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/?)$`,
)
const FEISHU_AUTHOR = /^https:\/\/[a-zA-Z0-9.-]+\.feishu\.cn\/(?:docx|doc|wiki)\/[A-Za-z0-9]{8,96}\/?\|ou_[A-Za-z0-9_-]{8,96}$/
const FEISHU_DOCX = /^https:\/\/[a-zA-Z0-9.-]+\.feishu\.cn\/docx\/[A-Za-z0-9]{8,96}\/?$/
const FEISHU_FOLLOW = new RegExp(`(?:${FEISHU_DOCX.source})|(?:${feishuWorkspacePatterns.F2.source})`)
const FEISHU_UPDATE = new RegExp(`(?:${FEISHU_AUTHOR.source})|(?:${feishuWorkspacePatterns.F5.source})`)
const CLICKUP_LIST = /^[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}$/
const CLICKUP_AUTHOR = /^[1-9][0-9]{0,19}\/[A-Za-z0-9_-]{1,64}\/[1-9][0-9]{0,19}$/
const CALENDAR_ID = /^(?=.*[A-Za-z0-9])[A-Za-z0-9_.@#+-]{1,512}$/
const DRIVE_ID = /^[A-Za-z0-9_-]{10,80}(?:\/folder)?$/
const DRIVE_ACTIVITY = /^[A-Za-z0-9_-]{10,80}(?:\/folder)?(?:\|people\/[A-Za-z0-9_-]{1,128})?$/
const NOTION_ID = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const JIRA_PROJECT = /^[A-Z][A-Z0-9]{1,10}$/
const JIRA_AUTHOR = /^[A-Z][A-Z0-9]{1,10}\/[A-Za-z0-9:_-]{8,128}$/
const LINEAR_PROJECT = new RegExp(`^(?:[A-Z][A-Z0-9]{1,9}|${GUID})$`)
const LINEAR_AUTHOR = new RegExp(`^${GUID}/${GUID}$`, 'i')
const ASANA_GID = /^[1-9][0-9]{0,19}$/
const ASANA_AUTHOR = /^[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}$/
const ALIEXPRESS_SELLER = /^(?:https:\/\/www\.aliexpress\.com\/store\/)?[1-9][0-9]{0,19}\/?$/
const EBAY_SELLER = /^[A-Za-z0-9_.-]{1,100}\/[1-9][0-9]{0,9}$/
const EVENTBRITE_ORGANIZER = /^[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}$/
const VK_PROFILE = /^(?:[A-Za-z][A-Za-z0-9_.]{1,63}|https:\/\/vk\.(?:com|ru)\/[A-Za-z][A-Za-z0-9_.]{1,63}\/?)$/
const NEXTDOOR_SELF = /^(?:self|neighbor:[A-Za-z0-9_-]{1,128})$/
const MEDIA_TAG = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]{0,79}$/u
const SLACK_CHANNEL = /^[CG][A-Z0-9]{8,14}$/
const SLACK_AUTHOR = /^[CG][A-Z0-9]{8,14}\/[UW][A-Z0-9]{8,14}$/
const CHANNEL_ID = '(?:19:[A-Za-z0-9_-]{8,128}@thread[.]tacv2|' + GUID + ')'
const TEAM_CHANNEL = new RegExp(`^${GUID}/${CHANNEL_ID}$`, 'i')
const TEAM_AUTHOR = new RegExp(`^${GUID}/${CHANNEL_ID}/${GUID}$`, 'i')

/** Registered issuer applications that Cantilune can ask the owner to connect. */
export const issuerProviders: readonly IssuerProvider[] = [
  provider('github', ['GitHub'], 'Ov23liQce4KnGc47bxjh', 'https://github.com/login/oauth/authorize', 'read:user', { GitHub: ['F2', 'F6'] }, undefined, undefined, { pkce: true }),
  provider('codeberg', ['Codeberg'], 'ae96452e-6911-4189-a198-ed96f2549de2', 'https://codeberg.org/login/oauth/authorize', 'read:user read:activity', { Codeberg: ['F2'] }, undefined, undefined, { pkce: true }),
  provider('spotify', ['Spotify'], '9749904088b94c768d0c21436914e5e1', 'https://accounts.spotify.com/authorize', 'user-follow-read user-library-read user-read-recently-played', { Spotify: ['F2', 'F6'] }),
  provider('vimeo', ['Vimeo'], '3b7c69dad63f17e4fb8d9534398803eb6ab43097', 'https://api.vimeo.com/oauth/authorize', 'public private', { Vimeo: ['F2'] }),
  provider('google', ['Google Calendar更新', 'Google Drive变更流'], '706785536815-2dsraklk78535a0qbntspgt9bo0o4igs.apps.googleusercontent.com', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/drive.activity.readonly', {
    'Google Calendar更新': ['F2', 'F6'],
    'Google Drive变更流': ['F2', 'F5', 'F6'],
  }, { access_type: 'offline', prompt: 'consent' }, {
    'Google Calendar更新': { input: 'channel', flows: ['F6'], patterns: { F6: CALENDAR_ID } },
    'Google Drive变更流': { input: 'channel', flows: ['F2', 'F5'], patterns: { F2: DRIVE_ID, F5: DRIVE_ACTIVITY } },
  }),
  provider('jira', ['Jira项目事件'], 'kMdYaXd15xTfjHH2UMyYNsPSAsrbVUmE', 'https://auth.atlassian.com/authorize', 'read:jira-work read:me offline_access', {
    'Jira项目事件': ['F2', 'F3', 'F5'],
  }, { audience: 'api.atlassian.com', prompt: 'consent' }, {
    'Jira项目事件': { input: 'query', flows: ['F3', 'F5'], patterns: { F3: JIRA_PROJECT, F5: JIRA_AUTHOR } },
  }),
  provider('slack', ['Slack公开工作区公告'], '12510813683139.12501712840695', 'https://slack.com/oauth/v2/authorize', 'channels:read,channels:history', {
    'Slack公开工作区公告': ['F2', 'F3', 'F5'],
  }, undefined, {
    'Slack公开工作区公告': { input: 'channel', flows: ['F2', 'F3', 'F5'], patterns: { F2: SLACK_CHANNEL, F3: SLACK_CHANNEL, F5: SLACK_AUTHOR } },
  }, { userScope: true }),
  provider('microsoft', ['Microsoft Teams频道公告', 'Microsoft 365 Exchange Online'], 'e1774cea-6556-4bf8-8a74-d95aa7dabb26', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/ChannelMessage.Read.All https://graph.microsoft.com/Mail.Read', {
    'Microsoft Teams频道公告': ['F2', 'F3', 'F5'],
    'Microsoft 365 Exchange Online': ['F2', 'F5', 'F6'],
  }, { prompt: 'select_account' }, {
    'Microsoft Teams频道公告': { input: 'channel', flows: ['F2', 'F3', 'F5'], patterns: { F2: TEAM_CHANNEL, F3: TEAM_CHANNEL, F5: TEAM_AUTHOR } },
    'Microsoft 365 Exchange Online': { input: 'account', flows: ['F2', 'F5'], patterns: { F2: EMAIL, F5: EMAIL } },
  }, { pkce: true }),
  provider('outlook', ['Outlook.com'], undefined, 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize', 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read', {
    'Outlook.com': ['F2', 'F5', 'F6'],
  }, { prompt: 'select_account' }, {
    'Outlook.com': { input: 'account', flows: ['F2', 'F5'], patterns: { F2: EMAIL, F5: EMAIL } },
  }, { pkce: true }),
  provider('zoho', ['Zoho Mail'], '1000.IN1I1TU8BJQC93F0EC2KT12YXKWGXX', 'https://accounts.zoho.com/oauth/v2/auth', 'ZohoMail.messages.READ,ZohoMail.accounts.READ', {
    'Zoho Mail': ['F2', 'F5', 'F6'],
  }, { access_type: 'offline', prompt: 'consent' }, {
    'Zoho Mail': { input: 'account', flows: ['F2', 'F5'], patterns: { F2: EMAIL, F5: EMAIL } },
  }),
  provider('notion', ['Notion数据库更新'], '40fd872b-594c-8103-959f-0037370e9cc4', 'https://api.notion.com/v1/oauth/authorize', '', {
    'Notion数据库更新': ['F2', 'F5'],
  }, { owner: 'user' }, {
    'Notion数据库更新': { input: 'channel', flows: ['F2', 'F5'], patterns: { F2: NOTION_ID, F5: NOTION_ID } },
  }),
  provider('linear', ['Linear项目动态'], 'a490d67c09e3fa7ac5f33ae6b6353cf1', 'https://linear.app/oauth/authorize', 'read', {
    'Linear项目动态': ['F2', 'F3', 'F5'],
  }, { prompt: 'consent' }, {
    'Linear项目动态': { input: 'query', flows: ['F3', 'F5'], patterns: { F3: LINEAR_PROJECT, F5: LINEAR_AUTHOR } },
  }),
  provider('asana', ['Asana项目动态'], '1220256253271323', 'https://app.asana.com/-/oauth_authorize', '', {
    'Asana项目动态': ['F2', 'F3', 'F5'],
  }, undefined, {
    'Asana项目动态': { input: 'query', flows: ['F2', 'F3', 'F5'], patterns: { F2: ASANA_GID, F3: ASANA_GID, F5: ASANA_AUTHOR } },
  }),
  provider('tumblr', ['Tumblr博客', 'Tumblr'], undefined, 'https://www.tumblr.com/oauth2/authorize', 'basic offline_access', {
    Tumblr: ['F2', 'F6'], 'Tumblr博客': ['F2'],
  }),
  provider('disqus', ['Disqus公开讨论'], undefined, 'https://disqus.com/api/oauth/2.0/authorize/', 'read', {
    // These flows have public routes. A connected account is optional.
    'Disqus公开讨论': [],
  }),
  provider('stocktwits', ['Stocktwits'], undefined, 'https://mcp.stocktwits.com/authorize', 'read', {
    Stocktwits: ['F4'],
  }, undefined, undefined, { brokerStart: true }),
  provider('discord', ['Discord公开公告频道'], undefined, 'https://discord.com/oauth2/authorize', 'identify guilds.members.read', {
    'Discord公开公告频道': ['F2', 'F3', 'F5'],
  }, undefined, {
    'Discord公开公告频道': { input: 'channel', flows: ['F2', 'F3', 'F5'], patterns: { F2: DISCORD_CHANNEL, F3: DISCORD_CHANNEL, F5: DISCORD_AUTHOR }, publicFallback: true },
  }, { pkce: true }),
  provider('aliexpress', ['AliExpress'], undefined, 'https://api-sg.aliexpress.com/oauth/authorize', '', {
    AliExpress: ['F5'],
  }, undefined, {
    AliExpress: { input: 'account', flows: ['F5'], patterns: { F5: ALIEXPRESS_SELLER } },
  }, { brokerStart: true }),
  provider('vk', ['VK'], undefined, 'https://id.vk.ru/authorize', 'wall friends', {
    VK: ['F1', 'F2', 'F3', 'F5', 'F6'],
  }, undefined, {
    VK: { input: 'account', flows: ['F3', 'F5'], patterns: { F3: VK_PROFILE, F5: VK_PROFILE } },
  }, { brokerStart: true }),
  provider('nextdoor', ['Nextdoor'], undefined, 'https://www.nextdoor.com/v3/authorize/', 'openid post:read profile:read', {
    Nextdoor: ['F5'],
  }, undefined, {
    Nextdoor: { input: 'account', flows: ['F5'], patterns: { F5: NEXTDOOR_SELF }, publicFallback: true },
  }, { brokerStart: true }),
  provider('soundcloud', ['SoundCloud'], undefined, 'https://secure.soundcloud.com/authorize', '', {
    SoundCloud: ['F2', 'F3'],
  }, undefined, {
    SoundCloud: { input: 'query', flows: ['F3'], patterns: { F3: MEDIA_TAG } },
  }, { brokerStart: true }),
  provider('myanimelist', ['MyAnimeList'], undefined, 'https://myanimelist.net/v1/oauth2/authorize', '', {
    MyAnimeList: ['F1'],
  }, undefined, undefined, { brokerStart: true }),
  provider('deviantart', ['DeviantArt'], undefined, 'https://www.deviantart.com/oauth2/authorize', 'basic browse user', {
    DeviantArt: ['F2', 'F3'],
  }, undefined, {
    DeviantArt: { input: 'query', flows: ['F3'], patterns: { F3: MEDIA_TAG } },
  }, { brokerStart: true }),
  provider('nexusmods', ['Nexus Mods'], undefined, 'https://users.nexusmods.com/oauth/authorize', 'openid profile', {
    'Nexus Mods': ['F2'],
  }, undefined, undefined, { brokerStart: true }),
  provider('producthunt', ['Product Hunt'], undefined, 'https://api.producthunt.com/v2/oauth/authorize', 'public private', {
    'Product Hunt': ['F2'],
  }, undefined, undefined, { pkce: true }),
  provider('confluence', ['Confluence页面动态'], undefined, 'https://auth.atlassian.com/authorize', 'read:confluence:agent-interface search:confluence:agent-interface offline_access', {
    'Confluence页面动态': ['F2', 'F5'],
  }, undefined, {
    'Confluence页面动态': { input: 'channel', flows: ['F2', 'F5'], patterns: { F2: CONFLUENCE_CLOUD, F5: CONFLUENCE_AUTHOR } },
  }, { brokerStart: true }),
  provider('ebay', ['Ebay'], undefined, 'https://auth.ebay.com/oauth2/authorize', '', {
    Ebay: ['F2', 'F5', 'F6'],
  }, undefined, {
    Ebay: { input: 'account', flows: ['F5'], patterns: { F5: EBAY_SELLER }, publicFallback: true },
  }, { brokerStart: true }),
  provider('wordpress', ['WordPress.com'], undefined, 'https://public-api.wordpress.com/oauth2/authorize', 'read,users', {
    'WordPress.com': ['F2'],
  }, undefined, {
    'WordPress.com': { input: 'account', flows: ['F2'], patterns: { F2: /^reader$/ }, publicFallback: true },
  }),
  provider('eventbrite', ['Eventbrite'], undefined, 'https://www.eventbrite.com/oauth/authorize', '', {
    Eventbrite: ['F5'],
  }, undefined, {
    Eventbrite: { input: 'account', flows: ['F5'], patterns: { F5: EVENTBRITE_ORGANIZER }, publicFallback: true },
  }),
  provider('plurk', ['Plurk'], undefined, 'https://www.plurk.com/OAuth/authorize', '', {
    Plurk: ['F2'],
  }, undefined, undefined, { brokerStart: true }),
  provider('kugou', ['酷狗音乐'], undefined, 'https://h5.kugou.com/apps/loginQRCode/html/index.html', '', {
    '酷狗音乐': ['F2', 'F6'],
  }, undefined, {
    '酷狗音乐': { input: 'channel', flows: ['F6'], patterns: { F6: /^history$/ }, publicFallback: true },
  }),
  provider('feishu', ['飞书文档与多维表格更新'], undefined, 'https://accounts.feishu.cn/oauth/v2/mcp/authorize', 'mcp-tool:docs:get-comments mcp-tool:docs:fetch-doc offline_access', {
    '飞书文档与多维表格更新': ['F2', 'F5'],
  }, undefined, {
    '飞书文档与多维表格更新': { input: 'channel', flows: ['F2', 'F5'], patterns: { F2: FEISHU_FOLLOW, F5: FEISHU_UPDATE } },
  }, { brokerStart: true, loopback: true }),
  provider('clickup', ['ClickUp动态'], undefined, 'https://mcp.clickup.com/oauth/authorize', 'read', {
    'ClickUp动态': ['F2', 'F3', 'F5'],
  }, undefined, {
    'ClickUp动态': { input: 'channel', flows: ['F2', 'F3', 'F5'], patterns: { F2: CLICKUP_LIST, F3: CLICKUP_LIST, F5: CLICKUP_AUTHOR } },
  }, { brokerStart: true }),
  provider('roboflow', ['Roboflow Universe'], undefined, 'https://app.roboflow.com/oauth/authorize', 'project:read', {
    'Roboflow Universe': ['F2', 'F5'],
  }, undefined, {
    'Roboflow Universe': { input: 'channel', flows: ['F2', 'F5'], patterns: { F2: ROBOFLOW_PROJECT, F5: ROBOFLOW_PROJECT }, publicFallback: true },
  }, { brokerStart: true }),
  provider('blockworks', ['Messari'], undefined, 'https://mcp.blockworks.com/oauth/authorize', '', {
    Messari: [],
  }, undefined, undefined, { brokerStart: true }),
  provider('bluesky', ['Bluesky'], 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json', 'https://bsky.social', '', {
    Bluesky: ['F2', 'F6'],
  }, undefined, undefined, { brokerStart: true, hint: 'handle' }),
  provider('pleroma', ['Pleroma Akkoma'], undefined, 'https://pleroma.soykaf.com/oauth/authorize', '', {
    'Pleroma Akkoma': ['F2'],
  }, undefined, undefined, { brokerStart: true, sites: ['https://pleroma.soykaf.com', 'https://akko.wtf'] }),
]

function provider(
  id: IssuerProviderId,
  sourceNames: readonly string[],
  clientId: string | undefined,
  authorize: string,
  scope: string,
  flowsBySource: Readonly<Record<string, readonly FeedFlow[]>>,
  extra?: Readonly<Record<string, string>>,
  resourceBySource?: Readonly<Record<string, IssuerResource>>,
  flags?: { userScope?: boolean; pkce?: boolean; brokerStart?: boolean; loopback?: true; hint?: 'handle'; sites?: readonly string[] },
): IssuerProvider {
  const sourceName = sourceNames[0]
  if (!sourceName) throw new Error('Issuer provider needs a source')
  return {
    id, sourceName, sourceNames, clientId, authorize, scope, flowsBySource,
    ...(extra && { extra }),
    ...(resourceBySource && { resourceBySource }),
    ...(flags?.userScope && { userScope: true }),
    ...(flags?.pkce && { pkce: true }),
    ...(flags?.brokerStart && { brokerStart: true }),
    ...(flags?.loopback && { loopback: true }),
    ...(flags?.hint && { hint: flags.hint }),
    ...(flags?.sites && { sites: flags.sites }),
  }
}

/** Find an issuer application by catalog source name.
 * @param sourceName - Catalog source name.
 * @returns The public client, when this source uses the issuer broker.
 */
export function issuerProviderForSource(sourceName: string): IssuerProvider | undefined {
  return issuerProviders.find(provider => provider.sourceNames.includes(sourceName))
}

/** Find an issuer application by its id.
 * @param id - Provider id.
 * @returns The public client.
 */
export function issuerProvider(id: string): IssuerProvider | undefined {
  return issuerProviders.find(provider => provider.id === id)
}

/** Whether this connected flow needs a selected resource.
 * @param spec - Issuer application.
 * @param sourceName - Catalog source name.
 * @param flow - Requested flow.
 * @returns The resource rule, when the flow is not readable from the account alone.
 */
export function issuerResource(spec: IssuerProvider, sourceName: string, flow: FeedFlow): IssuerResource | undefined {
  const resource = spec.resourceBySource?.[sourceName]
  return resource?.flows.includes(flow) ? resource : undefined
}

/** Native operations exposed for one catalog source and its exact broker route. */
export interface IssuerNativeSource {
  source: string
  searchFlow?: FeedFlow
  searchSelection?: { input: FeedInputKind; pattern: RegExp }
  detail?: 'full' | 'summary'
  detailFlows?: readonly FeedFlow[]
  detailSelection?: true
  /** Open public retained records under the current owner grant if public detail has no full body. */
  detailOnPublicCollection?: true
}

const nativeBySource: Readonly<Record<string, IssuerNativeSource>> = {
  'Roboflow Universe': { source: 'roboflow', searchFlow: 'F1' },
  Messari: { source: 'blockworks', detail: 'full', detailFlows: ['F5'], detailSelection: true, detailOnPublicCollection: true },
  'Google Calendar更新': { source: 'google-calendar', searchFlow: 'F2', detail: 'full' },
  'Google Drive变更流': { source: 'google-drive', searchFlow: 'F6', detail: 'summary', detailFlows: ['F6'] },
  'Microsoft 365 Exchange Online': { source: 'exchange', searchFlow: 'F6', detail: 'full' },
  'Outlook.com': { source: 'outlook', searchFlow: 'F6', detail: 'full' },
  SoundCloud: { source: 'soundcloud', searchFlow: 'F2', detail: 'summary' },
  MyAnimeList: { source: 'myanimelist', searchFlow: 'F1', detail: 'summary' },
  DeviantArt: { source: 'deviantart', searchFlow: 'F2', detail: 'summary' },
  'Nexus Mods': { source: 'nexusmods', searchFlow: 'F2', detail: 'summary' },
  'Notion数据库更新': { source: 'notion', searchFlow: 'F5', detail: 'full' },
  'Zoho Mail': { source: 'zoho', searchFlow: 'F6', detail: 'full' },
  'Jira项目事件': { source: 'jira', searchFlow: 'F3', detail: 'full' },
  'Linear项目动态': { source: 'linear', searchFlow: 'F3', detail: 'full' },
  'Confluence页面动态': { source: 'confluence', searchFlow: 'F2', searchSelection: { input: 'channel', pattern: CONFLUENCE_CLOUD } },
  Eventbrite: { source: 'eventbrite', detail: 'full', detailFlows: ['F5'], detailSelection: true },
  Ebay: { source: 'ebay', detail: 'full', detailFlows: ['F5'], detailSelection: true },
}

const selectedReadSources: Readonly<Record<string, string>> = {
  'Outlook.com': 'outlook',
  'Google Calendar更新': 'google-calendar',
  'Google Drive变更流': 'google-drive',
  'Microsoft 365 Exchange Online': 'exchange',
  'Microsoft Teams频道公告': 'teams',
  'Slack公开工作区公告': 'slack',
}

/** Look up the native operations allowed for one source on the connected issuer.
 * @param spec - Issuer account definition.
 * @param sourceName - Exact catalog source.
 * @returns Native operations available for that source, when present.
 */
export function issuerNativeSource(spec: IssuerProvider, sourceName: string): IssuerNativeSource | undefined {
  return spec.sourceNames.includes(sourceName) ? nativeBySource[sourceName] : undefined
}

/**
 * Validate the selector for one issuer native search.
 * @param native - Catalog source's issuer search registration.
 * @param resource - Exact selection from the search request.
 * @returns The selected resource, undefined for unscoped search, or null for a mismatch.
 */
export function issuerSearchResource(native: IssuerNativeSource, resource: string | undefined): string | null | undefined {
  if (!native.searchSelection) return resource === undefined ? undefined : null
  const value = resource?.trim()
  return value && native.searchSelection.pattern.test(value) ? value : null
}

/** Select the broker route for a regular read on a shared issuer.
 * @param sourceName - Exact catalog source.
 * @returns Broker selector when the issuer distinguishes sources.
 */
export function issuerReadSource(sourceName: string): string | undefined {
  return selectedReadSources[sourceName]
}
