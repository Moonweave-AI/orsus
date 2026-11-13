/** Capture light, dark, empty, and 390px screenshots of the organization chart preview. */
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const previewDir = join(root, 'screenshots')
const out = process.env.ORG_CHART_SHOTS ?? previewDir
const preview = pathToFileURL(join(previewDir, 'preview.html')).href
const { chromium } = createRequire(join(root, '../../../apps/web/package.json'))('playwright') as typeof import('playwright')

await mkdir(out, { recursive: true })
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.goto(preview)
  await page.waitForSelector('.focus')
  await page.screenshot({ path: join(out, 'light.png') })
  await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', '') })
  await page.screenshot({ path: join(out, 'dark.png') })
  await context.close()
  const emptyContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const emptyPage = await emptyContext.newPage()
  await emptyPage.goto(`${preview}?empty=1`)
  await emptyPage.waitForSelector('.empty')
  await emptyPage.screenshot({ path: join(out, 'empty.png') })
  await emptyContext.close()
  const narrow = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const mobile = await narrow.newPage()
  await mobile.goto(preview)
  await mobile.waitForSelector('.focus')
  await mobile.screenshot({ path: join(out, 'width-390.png') })
  await narrow.close()
} finally {
  await browser.close()
}
