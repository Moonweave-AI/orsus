/** The public recommendation reader and existing Tripadvisor discussion reader share one native detail operation. */
import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { tripadvisorForumFeeds } from '../../src/feed-sources/wave4/d11-tripadvisor-forums.ts'
import { globalCommerceFeeds } from '../../src/feed-sources/wave6/global-commerce.ts'
import { loadOpenCliCommand, openCliFeedDescriptors } from '../../src/feed-adapters.ts'

const home = 'https://www.tripadvisor.com/'
const url = home + 'Articles-laCWrxKhXLOc-Geothermal_wonders.html'
const doc = `<link rel="canonical" href="${home}"><div data-curated-shelf-id="12785"><h2>Inspiration to get you going</h2>
  <ul><li><a href="${url}">Geothermal wonders</a></li></ul></div>`
const article = `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({ '@type': 'Article',
  url, headline: 'Geothermal wonders', mainEntityOfPage: { '@id': url } })}</script>
  <article><h1>Geothermal wonders</h1><p>Complete introduction.</p><h2>Last destination</h2><p>Complete final section.</p></article>`

function browser(html: string, redirected?: string) {
  let dom: JSDOM | undefined
  const methods = {
    async goto(target: string) { dom?.window.close(); dom = new JSDOM(html, { url: redirected ?? target, runScripts: 'outside-only' }) },
    async evaluate(script: string | ((arg: unknown) => unknown), arg?: unknown) {
      if (!dom) throw new Error('No browser document')
      const result: unknown = dom.window.eval(typeof script === 'string' ? script : `(${script.toString()})(${JSON.stringify(arg)})`)
      return result
    },
  }
  const page = new Proxy({} as IPage, { get(_target, key) {
    if (!(key in methods)) throw new Error(`Unexpected browser operation: ${String(key)}`)
    const method: unknown = Reflect.get(methods, key)
    return method
  } })
  return { page, close: () => dom?.window.close() }
}

function recommendations() {
  const command = globalCommerceFeeds[0]?.commands.F1
  if (command?.driver !== 'local') throw new Error('Missing Tripadvisor homepage reader')
  return command
}

describe('public Tripadvisor homepage reader', () => {
  it('advertises public scope and retains the native editorial identity', async () => {
    const command = recommendations()
    expect(command.authentication).toBe('anonymous')
    expect(globalCommerceFeeds[0]?.publicVerificationUrl).toBe(home)
    const current = browser(doc)
    try {
      await expect(command.read({ page: current.page, args: {}, fetch })).resolves.toEqual([{
        id: 'article:aCWrxKhXLOc', url, title: 'Geothermal wonders', summary: 'Public homepage · Inspiration to get you going',
      }])
    } finally { current.close() }
  })

  it('uses the existing source detail operation for the complete same article', async () => {
    const command = tripadvisorForumFeeds.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing Tripadvisor native detail')
    expect(new RegExp(`^${command.input?.pattern}$`).test(url)).toBe(true)
    expect(new RegExp(`^${command.input?.pattern}$`).test(home + 'ShowTopic-g187147-i14-k15470000-Paris_transport-France.html')).toBe(true)
    const current = browser(article)
    try {
      const result = await command.read({ page: current.page, args: { url }, fetch })
      expect(result).toEqual([{ id: 'article:aCWrxKhXLOc', url, title: 'Geothermal wonders', publishedAt: undefined,
        content: 'Geothermal wonders\n\nComplete introduction.\n\nLast destination\n\nComplete final section.' }])
    } finally { current.close() }
  })

  it('classifies a provider verification page and rejects a redirect to another document', async () => {
    const challenge = browser('<title>tripadvisor.com</title><script src="https://ct.captcha-delivery.com/c.js"></script>')
    const redirected = browser(doc, home + 'Hotels')
    try {
      await expect(recommendations().read({ page: challenge.page, args: {}, fetch })).rejects
        .toBeInstanceOf(FeedPublicVerificationRequiredError)
      await expect(recommendations().read({ page: redirected.page, args: {}, fetch })).rejects.toThrow('another document')
    } finally { challenge.close(); redirected.close() }
  })
})

it('loads both registered recommendation commands through the normal Desktop adapter', async () => {
  for (const sourceName of ['Tripadvisor', 'Expedia']) {
    const source = openCliFeedDescriptors.find(source => source.sourceName === sourceName)
    const command = source?.commands.F1
    if (!command) throw new Error(`Missing registered recommendation command: ${sourceName}`)
    const loaded = await loadOpenCliCommand(command)
    expect(loaded.access).toBe('read')
    if (sourceName === 'Expedia') {
      expect(command.input?.argument).toBe('query')
      expect(loaded.args.some(arg => arg.name === 'query')).toBe(true)
    }
  }
})
