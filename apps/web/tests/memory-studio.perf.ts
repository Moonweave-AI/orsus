/** Manual Memory Studio diagnostics over synthetic persisted facts and the shipped Web composition. */
import { fileURLToPath } from 'node:url'
import { performance as nodePerformance } from 'node:perf_hooks'
import { chromium, type CDPSession, type Page, type Request } from 'playwright'
import { expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId, type SessionSeq } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-title'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-api-space-controller'
import { launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const workloads = [
  { facts: 1_000, entities: 12 }, { facts: 1_000, entities: 400 },
  { facts: 10_000, entities: 12 }, { facts: 10_000, entities: 400 },
] as const
const marker = 'Needle oldest synthetic decision'
const oldestPinned = 'Pinned oldest synthetic decision'
const missingSource = SessionId('99999999-2222-4333-8444-555555555555')
const sourceTitle = (index: number): string => `Synthetic memory source ${String(index + 1).padStart(2, '0')}`
const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)

interface Probe {
  start: number
  eventStart: number | null
  trusted: boolean
  eventType: 'click' | 'input' | 'wheel'
  lastFrame: number
  gaps: number[]
  longTasks: number[]
  eventDurations: number[]
  frame: number
  observer: PerformanceObserver
  events: (event: Event) => void
}
type ProbeWindow = Window & { memoryProbe?: Probe }

function fixture(index: number): { readonly text: string; readonly seq: SessionSeq } {
  const session = Session.create(SessionId(`memory-template-${index}`))
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: `Synthetic source message ${index + 1}.` }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('session/title', { title: sourceTitle(index), messageSeqs: [user.seq], source: { kind: 'fallback' } })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return { seq: user.seq, text: [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 1_791_244_800_000, cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }), ...session.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n') }
}

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const value = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(value.metrics.map(metric => [metric.name, metric.value]))
}

async function measure(
  page: Page, cdp: CDPSession, label: string, action: () => Promise<unknown>, ready: () => Promise<unknown>,
  eventType: 'click' | 'input' | 'wheel' = 'click',
): Promise<object> {
  const before = await metrics(cdp)
  await page.evaluate((eventType) => {
    const root: ProbeWindow = window
    const start = globalThis.performance.now()
    const observer = new PerformanceObserver((list) => {
      const probe = root.memoryProbe
      if (probe === undefined || probe.eventStart === null) return
      for (const entry of list.getEntries()) {
        if (entry.startTime + entry.duration < probe.eventStart) continue
        if (entry.entryType === 'longtask') probe.longTasks.push(entry.duration)
        if (entry.entryType === 'event') probe.eventDurations.push(entry.duration)
      }
    })
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) observer.observe({ type: 'longtask', buffered: false })
    const eventOptions: PerformanceObserverInit & { durationThreshold: number } = { type: 'event', buffered: false, durationThreshold: 16 }
    if (PerformanceObserver.supportedEntryTypes.includes('event')) observer.observe(eventOptions)
    const events = (event: Event): void => {
      const probe = root.memoryProbe
      if (probe !== undefined && probe.eventStart === null && event.isTrusted) {
        probe.eventStart = globalThis.performance.now()
        probe.lastFrame = probe.eventStart
        probe.trusted = true
      }
    }
    document.addEventListener(eventType, events, true)
    const probe: Probe = { start, eventStart: null, trusted: false, eventType, lastFrame: start,
      gaps: [], longTasks: [], eventDurations: [], frame: 0, observer, events }
    root.memoryProbe = probe
    const tick = (): void => {
      const now = globalThis.performance.now()
      if (probe.eventStart !== null) probe.gaps.push(now - probe.lastFrame)
      probe.lastFrame = now
      probe.frame = requestAnimationFrame(tick)
    }
    probe.frame = requestAnimationFrame(tick)
  }, eventType)
  const started = nodePerformance.now()
  await action()
  await ready()
  const observed = await page.evaluate(async () => {
    const root: ProbeWindow = window
    const probe = root.memoryProbe
    if (probe === undefined) throw new Error('Missing measurement probe')
    const readyAt = globalThis.performance.now()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() })))
    cancelAnimationFrame(probe.frame)
    probe.observer.disconnect()
    document.removeEventListener(probe.eventType, probe.events, true)
    delete root.memoryProbe
    if (probe.eventStart === null || probe.eventStart > readyAt) throw new Error('Readiness preceded the designated trusted input')
    return { eventType: probe.eventType, eventToReadyMs: readyAt - probe.eventStart,
      trusted: probe.trusted, renderingOpportunityMs: globalThis.performance.now() - (probe.eventStart ?? probe.start),
      frameGapsMs: probe.gaps, longTasksMs: probe.longTasks, inputEventDurationsMs: probe.eventDurations,
      domElements: document.querySelectorAll('*').length }
  })
  const after = await metrics(cdp)
  return { label, wallMs: nodePerformance.now() - started, ...observed,
    taskMs: ((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000,
    layoutMs: ((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000,
    nodes: after.Nodes, heapBytes: after.JSHeapUsedSize }
}

it.each(workloads.flatMap(workload => [1, 2, 3].map(sample => ({ ...workload, sample }))))('measures Memory Studio with $facts facts / $entities entity names / sample $sample', async (workload) => {
  const host = await launchWebScaffold({ extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)), extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))] })
  try {
    const { space } = await host.ctx.spaceRegistry.ensureCleanPersonalSpace('Synthetic memory reader', 'Synthetic memory benchmark')
    const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
    await host.ctx.spaceRegistry.setMount(space.id, workspace.id)
    const sources = []
    for (let index = 0; index < 8; index++) {
      const source = fixture(index)
      const session = await seedSession(host, source.text, `11111111-2222-4333-8444-${String(index + 1).padStart(12, '0')}`)
      await workspace.attachSession(session)
      sources.push({ session, seq: source.seq })
    }
    const catalog = await host.ctx.sessionController.list({}, new AbortController().signal)
    for (const source of sources) expect(catalog.items.some(item => item.sessionId === source.session)).toBe(true)
    const resident = ResidentId(`space:${space.id}`)
    for (let index = 0; index < workload.facts; index++) {
      const entity = `Synthetic entity ${String(index % workload.entities).padStart(4, '0')}`
      await host.ctx.memory.remember({ resident, scope: { layer: 'space', id: space.id },
        statement: index === 0 ? marker : index === 1 ? oldestPinned : `Synthetic memory ${String(index).padStart(5, '0')} concerns ${entity}.${index % 10 === 0 ? ' Long synthetic context.'.repeat(180) : ''}`,
        entities: ['Synthetic hub', entity], kind: index === 0 ? 'preference' : 'fact', pinned: index >= 1 && index <= 151,
        validFrom: new Date(1_791_244_800_000 + index * 1000), source: { session: index === workload.facts - 2 ? missingSource : sources[index % sources.length]!.session, seq: sources[index % sources.length]!.seq }, trust: index === 0 ? 'verified' : 'internal',
        relations: [{ sourceEntity: 'Synthetic hub', relation: 'includes', targetEntity: entity }],
      })
    }
    for (const [index, source] of sources.entries()) await host.ctx.memory.recordEpisode({ resident, scope: { layer: 'space', id: space.id }, session: source.session, fromSeq: source.seq, toSeq: source.seq, summary: `Synthetic source episode ${index + 1}`, commitments: [] })
    const isolated = await host.ctx.spaceController.createSpace({ title: 'Other synthetic Space' })
    await host.ctx.memory.remember({ resident: ResidentId(`space:${isolated.space.id}`), scope: { layer: 'space', id: isolated.space.id }, statement: 'Other Space private sentinel', entities: [], validFrom: new Date(), source: { session: sources[0]!.session, seq: sources[0]!.seq }, trust: 'internal' })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser, 900)
      const tripwire = watchConsole(page)
      const requests: { path: string; durationMs: number; bodyBytes: number }[] = []
      const pending: Promise<void>[] = []
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname
        if (!path.startsWith('/api/') || !(response.headers()['content-type'] ?? '').includes('application/json')) return
        pending.push((async () => {
          const body = await response.body().catch((_error: unknown) => Buffer.alloc(0))
          const timing = response.request().timing()
          requests.push({ path, durationMs: timing.responseEnd, bodyBytes: body.length })
        })())
      })
      await page.addInitScript((ids) => { for (const id of ids) localStorage.setItem(`orsus.guidedTour.seen.${id}`, '1') }, [space.id, isolated.space.id])
      await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
      const tour = page.getByRole('button', { name: 'Close guided tour', exact: true })
      if (await tour.isVisible()) await tour.click()
      await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
      await page.getByRole('menuitem').filter({ has: page.getByText(space.title, { exact: true }) }).click()
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Performance.enable')
      await cdp.send('HeapProfiler.collectGarbage')
      const retainedBeforeMemory = await metrics(cdp)
      const explorer = page.getByRole('region', { name: 'Memories', exact: true })
      const cards = explorer.locator('[data-memory-card]')
      const readyCount = (count: number): Promise<unknown> => page.waitForFunction((count) => {
        const region = [...document.querySelectorAll<HTMLElement>('[data-memory-explorer]')].find((node) => {
          const rect = node.getBoundingClientRect()
          const style = getComputedStyle(node)
          return rect.width > 0 && rect.height > 0 && style.visibility === 'visible' && style.display !== 'none'
        })
        return region !== undefined && region.getAttribute('aria-busy') === 'false'
          && region.querySelector('[role="alert"]') === null && region.querySelectorAll('[data-memory-card]').length === count
      }, count)
      const samples: object[] = []
      samples.push(await measure(page, cdp, 'first-memory-content', () => page.getByRole('button', { name: 'Memory', exact: true }).click(), () => readyCount(150)))
      expect(await explorer.innerText()).not.toContain(marker)
      expect(await explorer.innerText()).not.toContain('Other Space private sentinel')
      for (let index = 0; index < 8; index++) await explorer.getByText(sourceTitle(index), { exact: true }).first().waitFor()
      for (const id of [...sources.map(source => source.session), missingSource]) expect(await explorer.innerText()).not.toContain(id)
      expect(await explorer.innerText()).not.toContain(oldestPinned)
      await explorer.getByText('Untitled conversation', { exact: true }).first().waitFor()
      expect(await cards.first().innerText()).toContain(String(workload.facts - 1).padStart(5, '0'))
      for (let repeat = 0; repeat < 3; repeat++) {
        await page.getByRole('button', { name: 'Home', exact: true }).click()
        samples.push(await measure(page, cdp, `warm-memory-${repeat}`, () => page.getByRole('button', { name: 'Memory', exact: true }).click(), () => readyCount(150)))
      }
      await explorer.getByRole('button', { name: /Search or ask/ }).click()
      const input = page.getByRole('textbox', { name: 'Search & ask memory', exact: true })
      samples.push(await measure(page, cdp, 'search-oldest-result', () => input.fill('Needle'), () => page.getByRole('button', { name: marker, exact: true }).waitFor(), 'input'))
      await input.fill('')
      samples.push(await measure(page, cdp, 'typed-search-burst', () => input.pressSequentially('Needle'), () => page.getByRole('button', { name: marker, exact: true }).waitFor(), 'input'))
      await page.getByRole('button', { name: marker, exact: true }).click()
      await explorer.getByLabel('Memory details', { exact: true }).getByText(marker, { exact: true }).first().waitFor()
      await explorer.getByRole('button', { name: 'Close', exact: true }).click()
      let filteredResponse: ReturnType<Page['waitForResponse']> | undefined
      samples.push(await measure(page, cdp, 'pinned-before-pagination', async () => {
        filteredResponse = page.waitForResponse('**/api/knowledgePage/listMemories')
        await explorer.locator('[data-memory-nav="pinned"]').click()
      }, async () => { await filteredResponse; await readyCount(150) }))
      samples.push(await measure(page, cdp, 'pinned-next-page', () => explorer.getByRole('button', { name: 'Load more memories', exact: true }).click(), () => readyCount(151)))
      await explorer.getByText(oldestPinned, { exact: true }).waitFor()
      expect(await explorer.getByRole('button', { name: 'Load more memories', exact: true }).count()).toBe(0)
      await explorer.locator('[data-memory-nav="all"]').click()
      await readyCount(150)
      for (let pageIndex = 2; pageIndex <= 4; pageIndex++) samples.push(await measure(page, cdp, `page-${pageIndex}`, () => explorer.getByRole('button', { name: 'Load more memories', exact: true }).click(), () => readyCount(pageIndex * 150)))
      await explorer.getByText('Untitled conversation', { exact: true }).first().waitFor()
      const scroller = explorer.locator('[class*="listScroll"]')
      await scroller.evaluate((node) => { node.scrollTop = 0 })
      await cards.first().waitFor()
      const scrollBox = await scroller.boundingBox()
      if (scrollBox === null) throw new Error('Memory scroller is not visible')
      await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + scrollBox.height / 2)
      const scrollDistance = await scroller.evaluate(node => node.scrollHeight)
      samples.push(await measure(page, cdp, 'scroll-600th-row', () => page.mouse.wheel(0, scrollDistance), () => page.waitForFunction(() => {
        const last = [...document.querySelectorAll('[data-memory-card]')].at(-1)
        const rect = last?.getBoundingClientRect()
        return rect !== undefined && rect.top >= 0 && rect.bottom <= innerHeight
      }), 'wheel'))
      await cdp.send('HeapProfiler.collectGarbage')
      const retainedList = await metrics(cdp)
      const canvas = explorer.getByRole('img', { name: 'Knowledge graph', exact: true })
      const graphRequests: Request[] = []
      const collectGraphRequest = (request: Request) => {
        if (new URL(request.url()).pathname === '/api/knowledgePage/listMemories') graphRequests.push(request)
      }
      page.on('request', collectGraphRequest)
      try {
        samples.push(await measure(page, cdp, 'graph-first-frame',
          () => explorer.locator('[data-memory-view-tab="graph"]').click(),
          async () => {
            const ready = await page.waitForFunction(() => {
              const region = [...document.querySelectorAll<HTMLElement>('[data-memory-explorer]')].find(node =>
                node.checkVisibility({ visibilityProperty: true }) && node.getBoundingClientRect().width > 0)
              if (!region?.querySelector('[data-memory-view-tab="graph"][aria-selected="true"]')) return false
              if (region.querySelector('[role="alert"]') !== null) return 'error'
              const graph = region.querySelector<HTMLCanvasElement>('canvas[aria-label="Knowledge graph"]')
              return region.getAttribute('aria-busy') === 'false' && graph?.checkVisibility({ visibilityProperty: true })
                && Number(graph.dataset.perfNodes) > 0 && Number(graph.dataset.perfEdges) > 0
                && graph.dataset.perfRenderMs !== undefined
            })
            try {
              if (await ready.jsonValue() === 'error') throw new Error('The graph tab reported a failed memory read.')
            } finally {
              await ready.dispose()
            }
          }))
      } catch (error) {
        const state = await page.evaluate(() => [...document.querySelectorAll('[data-memory-explorer]')].map(node => ({
          visible: node.checkVisibility({ visibilityProperty: true }),
          busy: node.getAttribute('aria-busy'),
          view: node.querySelector('[data-memory-view-tab][aria-selected="true"]')?.getAttribute('data-memory-view-tab'),
          cards: node.querySelectorAll('[data-memory-card]').length,
          alert: node.querySelector('[role="alert"]')?.textContent,
          canvas: node.querySelector<HTMLCanvasElement>('canvas')?.dataset,
        })))
        const reads = graphRequests.map(request => ({ timing: request.timing(), failure: request.failure() }))
        throw new Error(`Graph first frame failed ${JSON.stringify({ state, reads, tripwire })}`, { cause: error })
      } finally {
        page.off('request', collectGraphRequest)
      }
      const graph = await canvas.evaluate(node => ({ nodes: node.getAttribute('data-perf-nodes'), edges: node.getAttribute('data-perf-edges'), overlaps: node.getAttribute('data-perf-overlaps'), sleeping: node.getAttribute('data-perf-sleeping'), renderMs: node.getAttribute('data-perf-render-ms') }))
      const toolbar = explorer.getByRole('toolbar', { name: 'Knowledge graph', exact: true })
      const beforeZoom = await toolbar.textContent()
      samples.push(await measure(page, cdp, 'graph-zoom', () => explorer.getByRole('button', { name: 'Zoom in', exact: true }).click(), () => page.waitForFunction(before => document.querySelector('[role="toolbar"][aria-label="Knowledge graph"]')?.textContent !== before, beforeZoom)))
      await explorer.locator('[data-memory-view-tab="list"]').click()
      await explorer.locator('[data-memory-nav="entities"]').click()
      await readyCount(0)
      samples.push(await measure(page, cdp, 'entity-selection', () => explorer.locator('div[role="button"][tabindex="0"]').filter({ hasText: 'Synthetic entity' }).first().click(), () => explorer.getByLabel('Memory details', { exact: true }).waitFor()))
      samples.push(await measure(page, cdp, 'selected-local-graph', () => explorer.getByRole('button', { name: 'Explore in local graph', exact: true }).click(), async () => {
        await canvas.waitFor()
        await explorer.getByRole('tab', { name: 'Local', exact: true, selected: true }).waitFor()
        await explorer.getByLabel('Memory details', { exact: true }).waitFor()
      }))
      await explorer.getByRole('button', { name: 'Close', exact: true }).click()
      await explorer.locator('[data-memory-view-tab="list"]').click()
      await explorer.locator('[data-memory-nav="all"]').click()
      await readyCount(600)
      await cards.first().click()
      samples.push(await measure(page, cdp, 'open-named-source', () => explorer.getByRole('button', { name: 'Open session', exact: true }).click(), () => page.getByText(/Synthetic source message [1-8]\./, { exact: true }).waitFor()))
      await page.getByRole('button', { name: 'Memory', exact: true }).click()
      await readyCount(150)
      let release: (() => void) | undefined
      let intercepted = false
      const held = new Promise<void>((resolve) => { release = resolve })
      let holdNext = true
      await page.route('**/api/knowledgePage/listMemories', async (route) => {
        if (!holdNext) { await route.continue(); return }
        holdNext = false
        intercepted = true
        await held
        await route.abort('failed')
      })
      try {
        await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
        await page.getByRole('menuitem').filter({ has: page.getByText(isolated.space.title, { exact: true }) }).click()
        await page.getByRole('button', { name: 'Memory', exact: true }).click()
        await expect.poll(() => intercepted, { timeout: 10_000 }).toBe(true)
        expect(await cards.count()).toBe(0)
        expect(await explorer.innerText()).not.toContain('Synthetic memory 00')
        release?.()
        await explorer.getByRole('alert').waitFor()
        expect(await cards.count()).toBe(0)
        expect(await explorer.innerText()).not.toContain(marker)
      } finally { release?.(); await page.unroute('**/api/knowledgePage/listMemories') }
      await explorer.getByRole('button', { name: 'Try again', exact: true }).click()
      await explorer.getByText('Other Space private sentinel', { exact: true }).waitFor()
      expect(await explorer.innerText()).not.toContain('Synthetic memory 00')
      await explorer.getByRole('button', { name: /Search or ask/ }).click()
      await input.fill('Needle')
      await page.getByText('No matching results', { exact: true }).waitFor()
      expect(await page.getByRole('button', { name: marker, exact: true }).count()).toBe(0)
      await page.keyboard.press('Escape')
      await cdp.send('HeapProfiler.collectGarbage')
      const retainedAfterSwitch = await metrics(cdp)
      await Promise.all(pending)
      expect(tripwire.pageErrors).toEqual([])
      console.info(`MEMORY_STUDIO_REPORT ${JSON.stringify({ clockRevision: 'designated-trusted-input-v2', entryPath: 'Built Client with shipped organization-system profile in the in-process Web test scaffold; not a standalone published Host process', runtime: { node: process.version, chromium: browser.version(), platform: process.platform, arch: process.arch, viewport: { width: 1680, height: 900 } }, workload, coldWorldSample: workload.sample, independentSamplesPerWorkload: 3, repeatedWarmSamples: 3, manuallySeededFacts: workload.facts, manuallySeededRelations: workload.facts, uniqueSeededEntityNames: workload.entities + 1, paginatedRows: 600, sourceSessions: 8, graph, retainedBeforeMemory, retainedList, retainedAfterSwitch, samples, requests, exclusions: ['external LLM extraction and retrieval generation', 'live Desktop', 'full-library graph: initial snapshot has at most 300 edges and 120 entity summaries', 'all-library row DOM: only 600 rows loaded', 'canvas pointer hit testing: selection uses entity directory and local-graph action', 'heap snapshots retain different visible panels and datasets; this is not a matched leak test', 'hardware presentation; two rAF callbacks are rendering opportunities', 'timing includes automation readiness observation overhead; raw event-to-ready is not physical presentation'] })}`)
    } finally { await browser.close() }
  } finally { await host.close() }
})
