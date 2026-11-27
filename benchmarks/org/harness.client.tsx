/**
 * Browser page for the organization view benchmark: mounts the shipped Inbox page and organization chart on
 * synthetic data behind in-memory ports and samples animation-frame intervals. The Node orchestration bundles this
 * module and drives it with trusted keyboard and pointer input.
 */

import { createRoot, type Root } from 'react-dom/client'
import type { ReactNode } from 'react'
import { Inbox } from '../../packages/experimental/client-ui-home-inbox/src/inbox/Inbox.tsx'
import { en as inboxEn } from '../../packages/experimental/client-ui-home-inbox/src/inbox/locales.ts'
import { createPendingDecisions } from '../../packages/experimental/client-ui-home-inbox/src/inbox/pending-decisions.ts'
import type { InboxPort } from '../../packages/experimental/client-ui-home-inbox/src/inbox/port.ts'
import type { InboxRow } from '../../packages/experimental/client-ui-home-inbox/src/inbox/types.ts'
import { OrgChart } from '../../packages/experimental/client-ui-org/src/chart/OrgChart.tsx'
import { en as chartEn } from '../../packages/experimental/client-ui-org/src/chart/locales.ts'
import type { OrgChartPort } from '../../packages/experimental/client-ui-org/src/chart/port.ts'
import { GENERATED_AT, syntheticChart, syntheticInbox } from './synthetic-views.client.ts'

function translator(dictionary: Readonly<Record<string, string>>): (key: string, params?: Record<string, unknown>) => string {
  return (key: string, params?: Record<string, unknown>) =>
    (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => name in (params ?? {}) ? String(params?.[name]) : match)
}

/**
 * One completed batch decision: wall time from the decide call to the second animation frame after the list reload,
 * and the ids the controller sent to the port.
 */
interface DecideRecord { readonly commitMs: number; readonly ids: readonly string[] }

const decisions: DecideRecord[] = []
let frames: number[] = []
let frameHandle = 0
let last = 0
let root: Root | null = null

/** In-memory Inbox port: `decide` removes the settled rows, and the next `list` call reports the commit time. */
function inboxPort(initial: readonly InboxRow[]): InboxPort {
  let rows = [...initial]
  let decidedAt: number | undefined
  let decidedIds: readonly string[] = []
  return {
    list: () => {
      const view = { generatedAt: GENERATED_AT, viewer: { spaceId: 'bench-space', principalId: 'bench-member' }, items: rows, truncated: false }
      const started = decidedAt
      const ids = decidedIds
      decidedAt = undefined
      if (started !== undefined) {
        // The list answers before React commits; two frames later the reloaded rows are on screen.
        requestAnimationFrame(() => { requestAnimationFrame(() => { decisions.push({ commitMs: performance.now() - started, ids }) }) })
      }
      return Promise.resolve({ ok: true, value: view })
    },
    decide: (request) => {
      decidedAt = performance.now()
      decidedIds = request.ids
      const settled = new Set(request.ids)
      rows = rows.filter(row => !settled.has(row.id))
      return Promise.resolve({ ok: true, value: { settled: request.ids, failed: [] } })
    },
  }
}

/** The Inbox page with the owner its registration gives it. */
function inboxPage(): ReactNode {
  const port = inboxPort(syntheticInbox())
  const access = { signal: new AbortController().signal }
  const pending = createPendingDecisions({
    send: (request, signal) => port.decide(request, signal),
    memberAccess: { getSnapshot: () => access, subscribe: () => () => {} },
    onSettled: () => {},
    page: window,
  })
  return <Inbox port={port} decisions={pending} t={translator(inboxEn)} />
}

function chartPort(): OrgChartPort {
  const view = syntheticChart()
  return { getChart: () => Promise.resolve({ ok: true, value: view }) }
}

function tick(now: number): void {
  frames.push(now - last)
  last = now
  frameHandle = requestAnimationFrame(tick)
}

/** Handle the Node orchestration calls through `page.evaluate`. */
export const harness = {
  /** Replace the page content with one shipped page over the seeded data. */
  mount(kind: 'inbox' | 'org-chart'): void {
    root?.unmount()
    root = createRoot(document.getElementById('root') as HTMLElement)
    const page: ReactNode = kind === 'inbox'
      ? inboxPage()
      : <OrgChart port={chartPort()} t={translator(chartEn)} renderSlot={() => null} />
    root.render(<div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>{page}</div>)
  },
  /** Begin recording animation-frame intervals; the first interval starts at this call. */
  startFrames(): void {
    frames = []
    decisions.length = 0
    last = performance.now()
    frameHandle = requestAnimationFrame(tick)
  },
  /** Read-only completion probe. @returns how many batch decisions have reached their post-reload frame. */
  decisionCount(): number {
    return decisions.length
  },
  /** Stop recording. @returns frame intervals in milliseconds and the batch decision commit times. */
  stopFrames(): { readonly frames: number[]; readonly decisions: DecideRecord[] } {
    cancelAnimationFrame(frameHandle)
    return { frames: [...frames], decisions: [...decisions] }
  },
}

Object.assign(window, { orgViewsHarness: harness })
