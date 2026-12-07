/** Full documentation and release notes from four public package registries. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedItemBody, ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { FeedSourceOptions, LocalFeedReader } from '../../feed-descriptor.ts'

const npmRegistry = 'https://registry.npmjs.org'
const dockerHub = 'https://hub.docker.com'
const flathub = 'https://flathub.org'
const crates = 'https://crates.io'
const crateReadmes = 'https://static.crates.io'
const version = '[0-9]+\\.[0-9]+\\.[0-9]+(?:-[A-Za-z0-9.-]+)?(?:\\+[A-Za-z0-9.-]+)?'
const timestamp = '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(?:Z|[+-][0-9]{2}:[0-9]{2})'
const npmPart = '[a-z0-9_~-][a-z0-9._~-]{0,99}'
const npmId = new RegExp(`^((?:@${npmPart}/)?${npmPart})(?:@(${version})|#([0-9]+-[a-f0-9]+))?$`)
const dockerPart = '[a-z0-9]+(?:[._-][a-z0-9]+)*'
const dockerId = new RegExp(`^(${dockerPart})/(${dockerPart})(?::(${timestamp}))?$`)
const flatId = new RegExp(`^([A-Za-z0-9_][A-Za-z0-9_-]*(?:\\.[A-Za-z0-9_][A-Za-z0-9_-]*){2,})(?::(?:([A-Za-z0-9._+-]{1,64}):)?(${timestamp}))?$`)
const crateId = new RegExp(`^([A-Za-z0-9_-]{1,64})(?::(?:(${version})|${timestamp}))?$`)

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function body(value: unknown, format: FeedItemBody['format']): FeedItemBody | undefined {
  return typeof value === 'string' && value.trim() ? { text: value, format } : undefined
}

function document(id: string, title: string, url: string, content: FeedItemBody | undefined): readonly ParsedFeedItem[] {
  return content ? [{ id, title, url, content }] : []
}

async function request(fetcher: typeof fetch, url: string, accept: string): Promise<Response> {
  const response = await fetcher(url, { headers: { accept, 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Package detail returned HTTP ${response.status}`)
  return response
}

const readNpm: LocalFeedReader = async ({ args, fetch }) => {
  const id = String(args.id)
  const [, name, requestedVersion, revision] = npmId.exec(id) ?? []
  if (!name || name.includes('..')) return []
  const payload = object(await (await request(fetch, `${npmRegistry}/${encodeURIComponent(name)}`, 'application/json')).json())
  if (!payload || payload.name !== name || (revision && payload._rev !== revision)) return []
  const manifest = requestedVersion ? object(object(payload.versions)?.[requestedVersion]) : undefined
  if (requestedVersion && (manifest?.name !== name || manifest.version !== requestedVersion)) return []
  const latest = object(payload['dist-tags'])?.latest
  const readme = body(manifest?.readme, 'text') ?? ((!requestedVersion || requestedVersion === latest) ? body(payload.readme, 'text') : undefined)
  return document(id, name, `https://www.npmjs.com/package/${name}`, readme)
}

const readDocker: LocalFeedReader = async ({ args, fetch }) => {
  const id = String(args.id)
  const [, namespace, name] = dockerId.exec(id) ?? []
  if (!namespace || !name || namespace.length > 100 || name.length > 100) return []
  const repo = object(await (await request(fetch, `${dockerHub}/v2/repositories/${namespace}/${name}/`, 'application/json')).json())
  if (!repo || repo.name !== name || repo.namespace !== namespace || repo.is_private !== false) return []
  const url = namespace === 'library' ? `${dockerHub}/_/${name}` : `${dockerHub}/r/${namespace}/${name}`
  return document(id, name, url, body(repo.full_description, 'text'))
}

const readFlathub: LocalFeedReader = async ({ args, fetch }) => {
  const id = String(args.id)
  const [, appId, releaseVersion, publishedAt] = flatId.exec(id) ?? []
  if (!appId || appId.length > 200) return []
  const app = object(await (await request(fetch, `${flathub}/api/v2/appstream/${appId}`, 'application/json')).json())
  if (!app || app.id !== appId) return []
  const release = releaseVersion && Array.isArray(app.releases) ? app.releases.map(object).find(value =>
    value?.version === releaseVersion && Number(value.timestamp) * 1_000 === Date.parse(publishedAt ?? '')) : undefined
  const content = body(releaseVersion ? release?.description : app.description, 'html')
  return document(id, typeof app.name === 'string' ? app.name : appId, `${flathub}/apps/${appId}`, content)
}

const readCrate: LocalFeedReader = async ({ args, fetch }) => {
  const id = String(args.id)
  const [, name, requestedVersion] = crateId.exec(id) ?? []
  if (!name || requestedVersion?.includes('..')) return []
  let selected = requestedVersion
  if (!selected) {
    const payload = object(await (await request(fetch, `${crates}/api/v1/crates/${name}/versions?per_page=10`, 'application/json')).json())
    if (!Array.isArray(payload?.versions)) throw new Error('Invalid crates.io versions response')
    const versions = payload.versions.map(object).flatMap(value =>
      value?.crate === name && value.yanked === false && typeof value.num === 'string'
      && new RegExp(`^${version}$`).test(value.num) && !value.num.includes('..') ? [value.num] : [])
    selected = versions.find(value => !value.split('+', 1)[0]?.includes('-')) ?? versions[0]
  }
  if (!selected) return []
  const html = await (await request(fetch, `${crateReadmes}/readmes/${name}/${name}-${encodeURIComponent(selected)}.html`, 'text/html')).text()
  return document(id, name, `${crates}/crates/${name}/${selected}`, body(html, 'html'))
}

function detail(pattern: RegExp, origins: readonly string[], read: LocalFeedReader): NonNullable<FeedSourceOptions['detail']> {
  return { input: 'id', command: {
    driver: 'local', browser: false, args: {}, networkOrigins: origins, maxRequests: origins.length,
    input: { kind: 'account', argument: 'id', pattern: pattern.source },
    parameters: [{ name: 'id', required: true }], read,
  } }
}

/** Exact package detail operations for d15 registry entries. */
export const packageDetails = {
  npm: detail(npmId, [npmRegistry], readNpm),
  docker: detail(dockerId, [dockerHub], readDocker),
  flathub: detail(flatId, [flathub], readFlathub),
  crates: detail(crateId, [crates, crateReadmes], readCrate),
}
