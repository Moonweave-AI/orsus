/** Manual measurements of loaded panel navigation and Space directory refresh; timing is not a CI assertion. */
import { fileURLToPath } from 'node:url'
import { performance as nodePerformance } from 'node:perf_hooks'
import { chromium, type Locator } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

interface NavigationSample {
  readonly trusted: boolean
  readonly feedbackMs: number
  readonly contentMs: number
  readonly opacityAtReady: string
  readonly runningAnimationsAtReady: number
}

/** The predicates name each empty, fully loaded destination in this fixed no-task workload. */
const destinations = [
  { name: 'Projects & tasks', readyText: 'No tasks yet' },
  { name: 'Calendar', readyText: 'Nothing on the calendar' },
  { name: 'Home', readyText: 'You are all caught up' },
] as const

async function navigate(button: Locator, readyText: string): Promise<NavigationSample> {
  await button.waitFor()
  const sample = button.evaluate((node, text) => new Promise<NavigationSample>((resolve, reject) => {
    let frame: number | undefined
    const deadline = setTimeout(() => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      node.removeAttribute('data-navigation-probe')
      reject(new Error(`Navigation did not present: ${text}`))
    }, 10_000)
    node.addEventListener('click', (event) => {
      const start = performance.now()
      let feedbackMs: number | undefined
      let contentMs: number | undefined
      const observe = (): void => {
        const main = document.querySelector<HTMLElement>('[data-slot="main"]')?.parentElement
        const selected = node.getAttribute('aria-current') === 'page'
        if (selected && feedbackMs === undefined) feedbackMs = performance.now() - start
        const ready = selected && main !== undefined && main !== null && main.innerText.includes(text)
          && main.querySelector('[aria-busy="true"], [role="alert"]') === null
        if (ready && contentMs === undefined) contentMs = performance.now() - start
        if (ready && feedbackMs !== undefined && contentMs !== undefined) {
          clearTimeout(deadline)
          node.removeAttribute('data-navigation-probe')
          resolve({ trusted: event.isTrusted, feedbackMs, contentMs, opacityAtReady: getComputedStyle(main).opacity,
            runningAnimationsAtReady: main.getAnimations().filter(animation => animation.playState === 'running').length })
        } else frame = requestAnimationFrame(observe)
      }
      frame = requestAnimationFrame(observe)
    }, { once: true })
    node.setAttribute('data-navigation-probe', 'armed')
  }), readyText)
  // Attach both handlers immediately: failed input must not leave an unobserved browser evaluation.
  const click = async (): Promise<void> => {
    await expect.poll(() => button.getAttribute('data-navigation-probe')).toBe('armed')
    await button.click()
  }
  const [measured] = await Promise.all([sample, click()])
  return measured
}

it('reports cold and warm panel navigation and image-bearing directory refresh', async () => {
  const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
  const host = await launchWebScaffold({ extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
    extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))] })
  onTestFinished(() => host.close())
  const { space } = await host.ctx.spaceController.createSpace({ title: 'Navigation measurement' })
  const createDocument = (title: string) => host.ctx.spaceController.createPage({ spaceId: space.id, actorId: 'owner',
    title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Synthetic navigation content.' })
  for (let index = 0; index < 25; index += 1) await createDocument(`Measurement document ${index + 1}`)
  for (let index = 0; index < 12; index += 1) {
    const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><text y="20">${index}</text></svg>`).toString('base64')
    const blobId = await host.ctx.spaceRegistry.putBlob('image/svg+xml', data)
    await host.ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: `Measurement agent ${index}`, duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'image', blobId } })
  }
  const seeded = await host.ctx.spaceController.snapshot({ spaceId: space.id, actorId: 'owner' })
  expect(seeded.pages.filter(row => row.title.startsWith('Measurement document'))).toHaveLength(25)
  const pageCount = seeded.pages.filter(row => row.lifecycle === 'active' && row.kind !== 'task' && row.organizationRole !== 'folder').length
  const memberCount = seeded.members.filter(row => row.status === 'active').length
  const facts = (count: number): string => `${count} pages · ${memberCount} members`
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  // This workload measures returning users; onboarding is not part of its completion condition.
  // Mirrored from client-ui-home-inbox/src/home/tour.ts: TOUR_SEEN_PREFIX.
  await page.addInitScript((id) => { localStorage.setItem(`orsus.guidedTour.seen.${id}`, '1') }, space.id)
  const tripwire = watchConsole(page)
  const requests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/')) requests.push(path)
  })
  await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Close guided tour', exact: true }).click()
  await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
  const initialRequests = requests.length
  const initialStarted = nodePerformance.now()
  await page.getByRole('menuitem', { name: space.title, exact: true }).click()
  const directory = page.locator('[data-sidebar-section="navigation"]')
  await directory.getByText('Measurement document 25', { exact: true }).waitFor()
  const directoryMs = nodePerformance.now() - initialStarted
  await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
  // The Space switcher owns the shared snapshot. The separate document tree can be ready before portraits finish.
  await page.getByRole('menuitem').filter({ hasText: space.title }).getByText(facts(pageCount), { exact: true }).waitFor()
  const directoryOpen = { directoryMs, snapshotReadyMs: nodePerformance.now() - initialStarted, requests: requests.slice(initialRequests) }
  await page.keyboard.press('Escape')
  const navigation = page.getByRole('navigation', { name: 'Global panels', exact: true })
  const results: object[] = []
  for (let pass = 0; pass < 3; pass += 1) {
    for (const target of destinations) {
      const before = requests.length
      const sample = await navigate(navigation.getByRole('button', { name: target.name, exact: true }), target.readyText)
      expect(sample.trusted).toBe(true)
      results.push({ pass, name: target.name, ...sample, requests: requests.slice(before) })
    }
  }
  const refreshes: object[] = []
  await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
  for (let index = 0; index < 3; index += 1) {
    const title = `Refresh measurement ${index}`
    const before = requests.length
    const started = nodePerformance.now()
    await createDocument(title)
    await page.getByRole('menuitem').filter({ hasText: space.title }).getByText(facts(pageCount + index + 1), { exact: true }).waitFor()
    refreshes.push({ wallMs: nodePerformance.now() - started, requests: requests.slice(before) })
  }
  console.log('WINDOW_NAVIGATION', JSON.stringify({ pages: 25, portraits: 12, directoryOpen, samples: results, refreshes }))
  expect(tripwire.pageErrors).toEqual([])
})

it('inspects the remaining visible global panels and document entry', async () => {
  const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
  const host = await launchWebScaffold({ extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
    extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))] })
  onTestFinished(() => host.close())
  const { space } = await host.ctx.spaceRegistry.ensureCleanPersonalSpace('Window Reader', 'Window inspection')
  await host.ctx.spaceController.createPage({ spaceId: space.id, actorId: 'owner', title: 'Inspection document',
    kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'The document window has loaded its stored body.' })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.addInitScript((id) => { localStorage.setItem(`orsus.guidedTour.seen.${id}`, '1') }, space.id)
  const tripwire = watchConsole(page)
  const requests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/')) requests.push(path)
  })
  await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
  const navigation = page.getByRole('navigation', { name: 'Global panels', exact: true })
  await navigation.waitFor()
  const names = await navigation.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''))
  const main = page.locator('[data-slot="main"]')
  const ready: Readonly<Record<string, Locator>> = {
    Inbox: main.getByText('Inbox zero', { exact: true }),
    Messages: main.getByText('No conversations yet', { exact: true }),
    Goals: main.getByText('No goals yet', { exact: true }),
    'Org & agents': main.getByRole('region', { name: 'Owners', exact: true })
      .or(main.getByText('No teams or agents yet', { exact: true })),
    Automations: main.getByText('No automations yet', { exact: true }),
    Customize: main.locator('button[aria-label^="Collapse "]')
      .or(main.getByText('Nothing here yet', { exact: true })),
    Swarm: main.getByText('Human Owners', { exact: true })
      .or(main.getByText('No active swarm runs yet — showing your live workspace Org topology. Enable Swarm in any session composer to start.', { exact: true })),
    Memory: main.getByRole('list', { name: 'Memories', exact: true }),
  }
  const inspected: { name: string; outcome: string; clickToObservedMs: number; requests: string[] }[] = []
  const inspect = async (name: string, control: Locator, content: Locator): Promise<void> => {
    await control.evaluate((node) => {
      node.addEventListener('click', () => {
        document.documentElement.dataset.windowInspectionStart = String(performance.now())
      }, { once: true })
    })
    const before = requests.length
    await control.click()
    const failure = main.getByRole('alert')
    let outcome = 'ready'
    try {
      await content.or(failure).first().waitFor({ timeout: 5000 })
      if (await failure.count() > 0) outcome = 'error'
      else await expect.poll(() => main.locator('[aria-busy="true"]').count()).toBe(0)
    } catch (_error) {
      outcome = 'unsettled'
    }
    const clickToObservedMs = await page.evaluate(() => performance.now() - Number(document.documentElement.dataset.windowInspectionStart))
    inspected.push({ name, outcome, clickToObservedMs, requests: requests.slice(before) })
  }
  const alreadyMeasured = new Set<string>(destinations.map(target => target.name))
  const requested = process.env.ORSUS_WINDOW_PANELS?.split(',')
  if (requested !== undefined) expect(requested.filter(name => !names.includes(name) && name !== 'Docs')).toEqual([])
  const uncovered: string[] = []
  for (const name of names) {
    if (alreadyMeasured.has(name)) continue
    if (requested !== undefined && !requested.includes(name)) continue
    const content = ready[name]
    if (content === undefined) { uncovered.push(name); continue }
    await inspect(name, navigation.getByRole('button', { name, exact: true }), content)
  }
  if (requested === undefined || requested.includes('Docs')) {
    await inspect('Docs (document tree)', page.locator('[data-sidebar-section="navigation"]').getByText('Inspection document', { exact: true }),
      main.getByText('The document window has loaded its stored body.', { exact: true }))
  }
  console.log('WINDOW_BREADTH', JSON.stringify({ visible: names, previouslyMeasured: [...alreadyMeasured], requested, uncovered, inspected, pageErrors: tripwire.pageErrors }))
  expect(uncovered).toEqual([])
  expect(inspected.filter(row => row.outcome !== 'ready')).toEqual([])
  expect(tripwire.pageErrors).toEqual([])
})
