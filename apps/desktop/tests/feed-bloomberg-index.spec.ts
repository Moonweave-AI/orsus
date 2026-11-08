/** Bloomberg's published net-worth order and exact profile identity. */
import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../src/feed-descriptor.ts'
import { bloombergBillionairesFeed } from '../src/feed-sources/wave4/d11-bloomberg-index.ts'

const index = 'https://www.bloomberg.com/billionaires/'
const profile = index + 'profiles/test-person/'
const label = 'Bloomberg Billionaires Index'
const indexTitle = label + ': World’s 500 Richest People'
const layout = (url: string, title: string, content: string) =>
  `<link rel="canonical" href="${url}"><meta property="og:url" content="${url}"><meta property="og:title" content="${title}">
    <main class="dvz-content"><h2 class="tagline">A daily ranking of the world’s richest people</h2><time>November 5, 2026</time>${content}</main>`
const list = `<section class="bottom-less"><bbi-list-head><div class="blh-block"><div class="flex-sect"><h2 class="sub-hed">The List</h2></div>
  <div id="select-sort"><div class="selected-item">Net worth</div></div></div></bbi-list-head><bbi-index-list><ol class="list-box">
    <a href="${profile}#bbi"><bbi-index-row><cell class="rank">1</cell><h3 class="name">Test<br>Person</h3>
    <p class="v-worth">$12B</p></bbi-index-row></a>
  </ol></bbi-index-list></section>`
const overview = `<bbi-profile><h2 class="name">Test<br>Person</h2>
  <cell class="rank-box"><p class="rank">#1</p></cell><p class="v-worth">$12B</p>
  <section class="copy-width"><h2 class="sub-hed">Overview</h2><p class="copy-width">Public profile overview.</p></section></bbi-profile>`

async function read(html: string, url: string, detail = false, documentUrl = url) {
  const dom = new JSDOM(html, { url: documentUrl, runScripts: 'outside-only' })
  try {
    dom.window.setTimeout = () => 0
    const document = dom.window.document
    Object.defineProperty(document, 'readyState', { value: 'complete' })
    Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
      get(this: HTMLElement) { return [...this.childNodes].map(node => node.nodeName === 'BR' ? ' ' : node.textContent).join('') },
    })
    Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] })
    const page = new Proxy({} as IPage, {
      get(_target, name) {
        if (name === 'evaluate') return (callback: (arg: never) => unknown, argument: unknown) =>
          dom.window.eval(`(${String(callback)})(${JSON.stringify(argument)})`)
        if (name === 'sleep') return async () => {}
        throw new Error(`Unexpected browser method ${String(name)}`)
      },
    })
    const reader = detail ? bloombergBillionairesFeed.detail?.command : bloombergBillionairesFeed.commands.F4
    if (reader?.driver !== 'local') throw new Error('Bloomberg Billionaires Index reader unavailable')
    return await reader.read({ page, args: detail ? { url } : {}, fetch })
  } finally {
    dom.window.close()
  }
}

it('reads the published rank and rejects a different order or profile link', async () => {
  await expect(read(layout(index, indexTitle, list), index)).resolves.toEqual([
    { id: profile, title: 'Test Person', url: profile, summary: `${label} · November 5, 2026 · #1 · Net worth $12B` },
  ])
  await expect(read(layout(index, indexTitle, list.replace('>1<', '>3<')), index)).rejects.toThrow('Invalid Bloomberg Billionaires Index row')
  await expect(read(layout(index, indexTitle, list.replace(profile, 'https://example.test/billionaires/profiles/test-person/')), index))
    .rejects.toThrow('Invalid Bloomberg Billionaires Index row')
})

it('reads the canonical profile and excludes invisible overview text', async () => {
  const title = `Test Person: ${label}`
  await expect(read(layout(profile, title, overview), profile, true)).resolves.toEqual([
    { id: profile, title: 'Test Person', url: profile, summary: `${label} · November 5, 2026 · #1 · Net worth $12B\nPublic profile overview.` },
  ])
  await expect(read(layout(profile, title, overview.replace('class="copy-width">Public', 'class="copy-width" style="visibility:hidden">Public')), profile, true))
    .resolves.toMatchObject([{ summary: `${label} · November 5, 2026 · #1 · Net worth $12B` }])
  await expect(read(layout(profile, `Someone Else: ${label}`, overview), profile, true))
    .rejects.toThrow('Bloomberg Billionaires Index page is unavailable')
})

it('hands off only the provider challenge for the retained profile', async () => {
  const challenge = new URL('/tosv.html', index)
  challenge.search = new URLSearchParams({ url: btoa(new URL(profile).pathname), uuid: '12345678-1234-1234-1234-123456789abc', vid: '' }).toString()
  const route = bloombergBillionairesFeed.publicVerificationRoute
  const original = route?.target('detail', profile)
  if (!route || !original) throw new Error('Missing Bloomberg public verification')
  expect(route.allowsNavigation(challenge, original, original)).toBe(true)
  expect(route.allowsNavigation(new URL(challenge.href.replace('www.bloomberg.com', 'example.test')), original, original)).toBe(false)
  expect(route.allowsNavigation(challenge, new URL(index), null)).toBe(false)
  const document = '<title>Bloomberg - Are you a robot?</title><script src="https://captcha.px-cloud.net/PX8FCGYgk4/captcha.js?a=c"></script>'
  await expect(read(document, profile, true, challenge.href)).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
})
