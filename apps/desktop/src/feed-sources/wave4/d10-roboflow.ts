/** Public Roboflow Universe project discovery in the isolated Desktop browser. */
import { parseRoboflowUniversePage, resolveRoboflowWorkspace } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, FeedPublicVerificationRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://universe.roboflow.com'
const HOME = `${ORIGIN}/`
const TRENDING = `${ORIGIN}/trending/`
const WORKSPACE_SLUG = '[A-Za-z0-9][A-Za-z0-9_-]{0,99}'
const WORKSPACE_INPUT = `(?:${WORKSPACE_SLUG}|https://universe\\.roboflow\\.com/${WORKSPACE_SLUG}/?)`
const PROJECT_SLUG = '[A-Za-z0-9][A-Za-z0-9_.-]{0,99}'
const PROJECT_PATH = `/${WORKSPACE_SLUG}/${PROJECT_SLUG}`
const PROJECT_INPUT = `https://universe\\.roboflow\\.com${PROJECT_PATH}/?`
const DATASET_INPUT = `https://universe\\.roboflow\\.com${PROJECT_PATH}/dataset/[1-9][0-9]{0,8}/?`

type FeedPage = NonNullable<Parameters<LocalFeedReader>[0]['page']>
type View = 'featured' | 'trending' | 'workspace'

async function capture(page: FeedPage, target: URL, view?: View): Promise<string> {
  let lastChallenge = false
  for (let observation = 0; observation < 4; observation++) {
    const result = await page.evaluate(({ expected, path, view }) => {
      const url = new URL(location.href)
      if (url.origin !== expected || url.pathname.replace(/\/$/, '') !== path) {
        throw new Error('Roboflow Universe opened another view')
      }
      const challenge = document.title.trim() === 'Just a moment...'
        && Boolean(document.querySelector('form#challenge-form, #challenge-running, script[src*="/cdn-cgi/challenge-platform/"]'))
      if (!challenge && (url.search || url.hash)) throw new Error('Roboflow Universe opened another view')
      const heading = document.querySelector('h1')?.textContent.trim()
      const section = view === 'featured' ? 'Featured Projects' : view === 'trending'
        ? 'Top Datasets and Models across Universe today' : view === 'workspace' ? `Projects by ${heading}` : null
      const ready = !challenge && Boolean(heading) && (!section || [...document.querySelectorAll('h2')]
        .some(node => node.textContent.trim() === section))
      return { challenge, ready, body: ready && view ? document.documentElement.outerHTML : '' }
    }, { expected: ORIGIN, path: target.pathname.replace(/\/$/, ''), view: view ?? null })
    if (result.ready) return result.body
    lastChallenge = result.challenge
    if (observation < 3) await page.wait(2.3)
  }
  if (lastChallenge) throw new FeedPublicVerificationRequiredError()
  throw new Error('Roboflow Universe project view is unavailable')
}

function publicProject(input: string): URL | undefined {
  if (new RegExp(`^${PROJECT_INPUT}$`).test(input)) return new URL(input.replace(/\/$/, ''))
}

async function datasetNavigation(page: FeedPage, project: URL) {
  return page.evaluate(({ target }) => {
    const project = new URL(target)
    const current = new URL(location.href)
    if (current.origin !== project.origin || current.pathname.replace(/\/$/, '') !== project.pathname || current.search || current.hash) {
      throw new Error('Roboflow Universe opened another project')
    }
    const title = document.querySelector('h1')?.textContent.trim()
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].flatMap((anchor) => {
      const label = /^(?:Dataset)\s*([1-9][0-9]{0,8})$/.exec((anchor.innerText || anchor.textContent || '').trim())
      const url = URL.parse(anchor.getAttribute('href') ?? '', project)
      const prefix = `${project.href}/dataset/`
      const version = url?.href.startsWith(prefix) ? url.href.slice(prefix.length).replace(/\/$/, '') : undefined
      if (!label || !version || !/^[1-9][0-9]{0,8}$/.test(version)) return []
      return [{ url: prefix + version, count: Number(label[1]) }]
    })
    const first = links[0]
    if (!title || !first || links.some(link => link.url !== first.url || link.count !== first.count)) {
      throw new Error('Roboflow Universe dataset navigation unavailable')
    }
    return { ...first, title }
  }, { target: project.href })
}

async function datasetVersions(page: FeedPage, project: URL) {
  await page.goto(project.href)
  await capture(page, project)
  const selected = await datasetNavigation(page, project)
  const versionPage = new URL(selected.url)
  await page.goto(versionPage.href)
  await capture(page, versionPage)
  return page.evaluate(({ target, project, count, title }) => {
    const current = new URL(location.href)
    if (current.origin + current.pathname.replace(/\/$/, '') !== target || current.search || current.hash) {
      throw new Error('Roboflow Universe opened another dataset version')
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let heading: Node | null = walker.nextNode()
    while (heading && heading.textContent?.trim() !== 'Versions') heading = walker.nextNode()
    if (!heading) throw new Error('Roboflow Universe version list unavailable')

    const prefix = `${project}/dataset/`
    const idPrefix = new URL(project).pathname.slice(1)
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (!(heading.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
      const url = URL.parse(anchor.getAttribute('href') ?? '', project)
      const version = url?.href.startsWith(prefix) ? url.href.slice(prefix.length).replace(/\/$/, '') : undefined
      if (!version || !/^[1-9][0-9]{0,8}$/.test(version) || items.has(version)) continue
      const row = (anchor.innerText || anchor.textContent || '').replace(/\s+/g, ' ').trim()
      if (!new RegExp(`^v${version}(?:\\s|$)`, 'i').test(row)) continue
      items.set(version, { id: `${idPrefix}/${version}`, title: `${title.slice(0, 448)} · Version ${version}`, url: prefix + version,
        summary: `Roboflow Universe · published dataset version · ${row}`.slice(0, 1024) })
    }
    const versions = [...items.keys()].map(Number)
    if (items.size !== count || !items.has(target.slice(prefix.length))
      || versions.some((version, index) => index > 0 && version >= (versions[index - 1] ?? 0))) {
      throw new Error('Roboflow Universe version list was incomplete')
    }
    return [...items.values()]
  }, { target: versionPage.href, project: project.href, count: selected.count, title: selected.title })
}

const datasetVersionDetail: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.url !== 'string' || !new RegExp(`^${DATASET_INPUT}$`).test(args.url)) {
    throw new Error('Invalid Roboflow Universe version URL')
  }
  const target = new URL(args.url.replace(/\/$/, ''))
  await page.goto(target.href)
  await capture(page, target)
  return page.evaluate((expected) => {
    const current = new URL(location.href)
    if (current.origin + current.pathname.replace(/\/$/, '') !== expected || current.search || current.hash) {
      throw new Error('Roboflow Universe opened another dataset version')
    }
    const match = /^\/(.+)\/dataset\/([1-9][0-9]{0,8})$/.exec(current.pathname.replace(/\/$/, ''))
    if (!match) throw new Error('Invalid Roboflow Universe version')
    const [, project, version] = match
    const parts = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('script, style, [hidden], [aria-hidden="true"]')) parts.push(node.textContent?.trim())
    }
    const text = parts.join(' ').replace(/\s+/g, ' ')
    const generated = new RegExp(`\\bDataset Version\\s*v${version}\\s+(.{1,320}?)\\s+Generated on ([A-Za-z]{3,9} \\d{1,2}, \\d{4})\\b`, 'i').exec(text)
    if (!generated?.[1] || !generated[2]) throw new Error('Roboflow Universe version metadata unavailable')
    return [{ id: `${project}/${version}`, title: generated[1], url: expected,
      summary: `Roboflow Universe · Dataset Version v${version} · ${generated[1]} · Generated on ${generated[2]}` }]
  }, target.href)
}

function browserCommand(view: View): FeedCommand {
  const read: LocalFeedReader = async ({ page, args }) => {
    if (!page) throw new Error('Roboflow Universe requires the Desktop browser')
    const resource = view === 'workspace' && typeof args.workspace === 'string' ? args.workspace : undefined
    const project = resource && publicProject(resource)
    const workspace = resource && !project ? resolveRoboflowWorkspace(resource) : undefined
    if (view === 'workspace' && !workspace && !project) throw new Error('Select a Roboflow Universe workspace or project')
    const home = new URL(HOME)
    if (view === 'featured') return parseRoboflowUniversePage(await capture(page, home, view), view)
    await capture(page, home)
    if (project) return datasetVersions(page, project)
    const target = workspace ?? new URL(TRENDING)
    await page.goto(target.href)
    return parseRoboflowUniversePage(await capture(page, target, view), workspace ? { workspace: workspace.pathname.slice(1) } : 'trending')
  }
  return {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: HOME, read,
    ...(view === 'workspace' && {
      input: { kind: 'account', argument: 'workspace', pattern: `(?:${WORKSPACE_INPUT}|${PROJECT_INPUT})` },
      parameters: [{ name: 'workspace', required: true }],
    }),
  }
}

/** Editorial picks, selected public projects or versions, and the all-task daily rankings. */
export const roboflowUniverseFeeds = defineFeedSource('Roboflow Universe', ORIGIN, {
  F1: browserCommand('featured'),
  F2: browserCommand('workspace'),
  F4: browserCommand('trending'),
}, {
  publicVerificationUrl: HOME,
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'url', pattern: DATASET_INPUT },
    parameters: [{ name: 'url', required: true }], read: datasetVersionDetail,
  } },
})
