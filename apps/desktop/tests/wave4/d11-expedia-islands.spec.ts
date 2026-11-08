import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { expediaIslandFeeds } from '../../src/feed-sources/wave4/d11-expedia-islands.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const target = expediaIslandFeeds.publicVerificationUrl
const command = expediaIslandFeeds.commands.F4
if (!target || command?.driver !== 'local') throw new Error('Missing Expedia Island Hot List reader')

const challenge = `<title>Bot or Not?</title>
  <script id="datadome-script" src="https://www.expedia.com/dd/tags.js"></script>
  <link href="/cgp/simple/challenge.dynamic.styles" rel="stylesheet">
  <div class="datadome-container"><h2>Show us your human side...</h2><p>We can't tell if you're a human or a bot.</p></div>`

async function read(html: string, url = target) {
  if (command?.driver !== 'local') throw new Error('Missing Expedia browser command')
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  try {
    return await command.read({
      page: feedPageFixture({
        evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
          dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
      }),
      args: {}, fetch,
    })
  } finally {
    dom.window.close()
  }
}

it('requests manual verification only for the actual same-page Expedia challenge', async () => {
  await expect(read(challenge)).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  await expect(read(challenge.replace('/dd/tags.js', '/unknown.js'))).rejects.toThrow('Invalid Expedia')
  await expect(read(challenge, 'https://www.expedia.com/see/islandhotlist2026')).rejects.toThrow('another Island Hot List')
})

it('returns the exact provider ranking after verification clears', async () => {
  const rows = Array.from({ length: 10 }, (_, index) => `<li>Island ${index + 1} (+${100 - index}%) – Native description</li>`).join('')
  const report = `<link rel="canonical" href="${target}"><h2>Expedia’s 2026 Island Hot List</h2><ol>${rows}</ol>`
  await expect(read(report)).resolves.toHaveLength(10)
  await expect(read(report)).resolves.toMatchObject([
    { title: 'Island 1', summary: '#1 · +100% YoY flight searches · Native description' },
    ...Array.from({ length: 9 }, (_, index) => ({ title: `Island ${index + 2}` })),
  ])
})
