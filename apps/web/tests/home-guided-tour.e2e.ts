/** First-run onboarding in the assembled organization profile. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('opens the guided tour only from the Getting started checklist on first run', async () => {
  const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
  const host = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
    extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))],
  })
  onTestFinished(() => host.close())
  await host.ctx.spaceRegistry.ensureCleanPersonalSpace('First-run owner')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  await page.goto(host.authenticatedUrl, { waitUntil: 'load' })

  const entry = page.getByRole('button', { name: /^Getting started(?: · \d+ left)?$/ })
  const checklist = page.getByRole('region', { name: 'Getting started', exact: true })
  const tour = page.getByRole('dialog').filter({
    has: page.getByRole('button', { name: 'Close guided tour', exact: true }),
  })
  await page.getByRole('heading', { name: 'Make it yours', exact: true }).waitFor()
  await entry.waitFor()
  expect(await entry.count()).toBe(1)
  expect(await entry.getAttribute('aria-expanded')).toBe('false')
  expect(await checklist.count()).toBe(0)
  expect(await tour.count()).toBe(0)

  await entry.click()
  await checklist.waitFor()
  expect(await tour.count()).toBe(0)
  await checklist.getByRole('button', { name: 'Start guided tour', exact: true }).click()
  await tour.waitFor()
  await tour.getByRole('button', { name: 'Skip tour', exact: true }).click()
  await tour.waitFor({ state: 'hidden' })
  expect(tripwire.pageErrors).toEqual([])
})
