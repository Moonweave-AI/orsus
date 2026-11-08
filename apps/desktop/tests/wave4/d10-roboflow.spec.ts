// @vitest-environment jsdom
/** Roboflow public reads navigate in a guest browser and validate each provider view. */
import { afterEach, expect, it, vi } from 'vitest'
import { readOpenCliFeed, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const home = 'https://universe.roboflow.com/'
const ranking = home + 'trending/'
const profile = home + 'selected'
const source = openCliFeedDescriptors.find(value => value.sourceName === 'Roboflow Universe')!
const card = '<article><span>1</span><a href="/selected/project">Object Detection</a><a href="/selected/project">A project</a></article>'
const pages: Readonly<Record<string, string>> = {
  [home]: '<h1>Explore the Roboflow Universe</h1><h2>Featured Projects</h2>' + card,
  [ranking]: '<h1>Trending on Roboflow Universe</h1><h2>Top Datasets and Models across Universe today</h2>' + card,
  [profile]: '<h1>Selected creator</h1><span>@selected</span><h2>Projects by Selected creator</h2>' + card,
}

function fixture(change: (url: string) => string = url => url, responses = pages) {
  const goto = vi.fn(async (url: string) => {
    const reached = change(url)
    vi.stubGlobal('document', new DOMParser().parseFromString(responses[reached] ?? '', 'text/html'))
    vi.stubGlobal('location', new URL(reached))
  })
  const page = feedPageFixture({ goto, wait: async () => undefined, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  return { page, goto }
}

afterEach(() => vi.unstubAllGlobals())

it('uses anonymous Desktop navigation and returns exact editorial, ranked, or selected project scope', async () => {
  const cases = [
    { flow: 'F1', navigation: [[home]], summary: 'Roboflow Universe · editorial Featured Projects' },
    { flow: 'F4', navigation: [[home], [ranking]], summary: 'Roboflow Universe · daily trending #1' },
    { flow: 'F2', input: profile, navigation: [[home], [profile]], summary: 'Cantilune subscription · Roboflow Universe @selected public projects' },
  ] as const
  for (const entry of cases) {
    const browser = fixture()
    const input = 'input' in entry ? entry.input : undefined
    expect(source.commands[entry.flow]?.authentication).toBe('anonymous')
    await expect(readOpenCliFeed(source, entry.flow, browser.page, 30, 2097152, input)).resolves.toEqual([{
      id: '/selected/project', title: 'A project', url: profile + '/project', summary: entry.summary,
    }])
    expect(browser.goto.mock.calls).toEqual(entry.navigation)
  }
})

it('distinguishes a rendered challenge from a generic access denial', async () => {
  const challenge = fixture(undefined, { [home]: '<title>Just a moment...</title><form id="challenge-form"></form>' })
  await expect(readOpenCliFeed(source, 'F1', challenge.page, 30, 2097152)).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  const blocked = fixture(undefined, { [home]: '<title>Just a moment...</title><p>Access denied</p>' })
  await expect(readOpenCliFeed(source, 'F1', blocked.page, 30, 2097152)).rejects.toThrow('project view is unavailable')
  const monitored = fixture(undefined, { [home]: pages[home]! + '<script src="/cdn-cgi/challenge-platform/monitor.js"></script>' })
  await expect(readOpenCliFeed(source, 'F1', monitored.page, 30, 2097152)).resolves.toHaveLength(1)
})

it('rejects invalid selectors and a provider redirect out of the requested view', async () => {
  const browser = fixture(url => url === ranking ? home : url)
  await expect(readOpenCliFeed(source, 'F2', browser.page, 30, 2097152, profile + '?view=starred'))
    .rejects.toThrow('Invalid feed resource')
  expect(browser.goto).not.toHaveBeenCalled()
  await expect(readOpenCliFeed(source, 'F4', browser.page, 30, 2097152)).rejects.toThrow('opened another view')
})

it('collects a selected public project’s native versions and reads one exact version summary', async () => {
  const project = home + 'selected/project'
  const first = project + '/dataset/1'
  const second = project + '/dataset/2'
  const versionList = `<h1>Test Model</h1><a href="${first}">Dataset 2</a>
    <div>Versions</div><a href="${second}">v2 Updated images 42</a>
    <a href="${first}">v1 Initial dataset 12</a><a href="/other/project/dataset/3">v3 Foreign</a>`
  const responses = {
    ...pages,
    [project]: `<h1>Test Model</h1><a href="${first}">Dataset 2</a>`,
    [first]: versionList,
    [second]: `${versionList}<div>Dataset Version</div><span>v2</span> <h1>Updated images</h1>
      <p>Generated on Nov 25, 2025</p>`,
  }
  const { page, goto } = fixture(undefined, responses)
  const items = await readOpenCliFeed(source, 'F2', page, 30, 2097152, project)
  expect(items.map(item => [item.id, item.url])).toEqual([
    ['selected/project/2', second], ['selected/project/1', first],
  ])
  expect(goto.mock.calls).toEqual([[home], [project], [first]])
  const detail = source.detail?.command
  if (!detail) throw new Error('Missing Roboflow Universe dataset detail')
  const article = await runFeedCommand(source, detail, page, 30, 2097152, items[0]?.url)
  expect(article).toEqual([{
    id: items[0]?.id, url: second, title: 'Updated images',
    summary: 'Roboflow Universe · Dataset Version v2 · Updated images · Generated on Nov 25, 2025',
  }])
  const incomplete = fixture(undefined, { ...responses, [first]: versionList.replace(`href="${second}"`, 'href="/unrelated/project/dataset/2"') })
  await expect(readOpenCliFeed(source, 'F2', incomplete.page, 30, 2097152, project)).rejects.toThrow('version list was incomplete')
  const wrongVersion = fixture(url => url === second ? first : url, responses)
  await expect(runFeedCommand(source, detail, wrongVersion.page, 30, 2097152, second)).rejects.toThrow('opened another view')
})
