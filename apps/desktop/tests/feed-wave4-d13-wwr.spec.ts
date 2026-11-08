import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedPublicVerificationRequiredError } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const source = openCliFeedDescriptors.find(descriptor => descriptor.sourceName === 'We Work Remotely')!
const origin = 'https://weworkremotely.com'
const url = `${origin}/remote-jobs/example-senior-engineer`

function fixture(html: string, redirect?: string) {
  const dom = new JSDOM(html, { url: origin, runScripts: 'outside-only' })
  const page = feedPageFixture({
    goto: (target: string) => { dom.reconfigure({ url: redirect ?? target }) },
    evaluate: (fn: (...args: never[]) => unknown, ...args: unknown[]) => {
      dom.window.Reflect.set(dom.window, 'fixtureArgs', args)
      return dom.window.eval(`(${fn.toString()})(...fixtureArgs)`)
    },
  })
  return { dom, page }
}

const card = (href: string, title: string) => `
  <li class="new-listing-container"><a href="${href}">
    <span class="new-listing__header__title__text">${title}</span>
    <span class="new-listing__company-name">Example</span>
    <span title="Boosted listing"></span>
  </a></li>
`

it('reads the official trending article in publisher order with attribution and boost labels', async () => {
  const { dom, page } = fixture(`
    <div id="job_list"><section class="jobs"><article>
      <h2>Top Trending Remote Jobs <span>Latest post</span></h2>
      <ul>${card('/remote-jobs/example-zebra', 'Zebra')}
        ${card(url, 'Senior Engineer')}${card(url, 'Duplicate')}
        ${card('https://foreign.example/remote-jobs/foreign', 'Foreign')}
      </ul>
    </article></section></div>
    <ul>${card('/remote-jobs/other', 'Other section')}</ul>
  `)
  try {
    const rows = await runFeedCommand(source, source.commands.F4!, page, 20, 10_000)
    expect(rows.map(({ id, title }) => ({ id, title }))).toEqual([
      { id: `${origin}/remote-jobs/example-zebra`, title: 'Zebra' }, { id: url, title: 'Senior Engineer' },
    ])
    expect(rows[0]?.summary).toBe('Example · Boosted listing · We Work Remotely')
  } finally {
    dom.window.close()
  }
})

it('keeps real empty searches distinct from unexpected pages or a different query', async () => {
  const empty = '<div id="search-results"><div class="advanced_no_results"><h1>There aren’t any jobs that match your search.</h1></div></div>'
  const command = source.search!.command
  const expected = fixture(empty)
  const redirected = fixture(empty, `${origin}/remote-jobs/search?term=other`)
  const unrelated = fixture('<title>Just a moment...</title>')
  const challenge = fixture('<title>Just a moment...</title>')
  challenge.dom.window.Reflect.set(challenge.dom.window, '_cf_chl_opt', {})
  try {
    await expect(runFeedCommand(source, command, expected.page, 20, 10_000, 'TypeScript & Node')).resolves.toEqual([])
    expect(expected.dom.window.location.search).toBe('?term=TypeScript+%26+Node')
    await expect(runFeedCommand(source, command, redirected.page, 20, 10_000, 'Engineer')).rejects.toThrow('requested job listings')
    await expect(runFeedCommand(source, source.commands.F4!, unrelated.page, 20, 10_000)).rejects.toThrow('requested job listings')
    await expect(runFeedCommand(source, source.commands.F4!, challenge.page, 20, 10_000)).rejects
      .toBeInstanceOf(FeedPublicVerificationRequiredError)
  } finally {
    for (const { dom } of [expected, redirected, unrelated, challenge]) dom.window.close()
  }
})

it('reads only the exact canonical posting body', async () => {
  const markup = (canonical: string) => `
    <link rel="canonical" href="${canonical}">
    <h1 class="lis-container__header__hero__company-info__title">Senior Engineer</h1>
    <div class="lis-container__job__content__description"><p>Provider job description</p></div>
  `
  const match = fixture(markup(url))
  const mismatch = fixture(markup(`${origin}/remote-jobs/different`))
  const command = source.detail!.command
  try {
    await expect(runFeedCommand(source, command, match.page, 1, 10_000, url)).resolves.toEqual([
      { id: url, url, title: 'Senior Engineer', summary: 'We Work Remotely', content: { format: 'html', text: '<p>Provider job description</p>' } },
    ])
    await expect(runFeedCommand(source, command, mismatch.page, 1, 10_000, url)).rejects.toThrow('requested job')
    await expect(runFeedCommand(source, command, match.page, 1, 10_000, 'https://evil.example/remote-jobs/senior')).rejects.toThrow('Invalid feed resource')
  } finally {
    match.dom.window.close()
    mismatch.dom.window.close()
  }
})
