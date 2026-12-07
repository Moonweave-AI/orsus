/**
 * Browser page for the Space view benchmark: mounts the shipped list and board renderers on the synthetic database
 * and samples animation-frame intervals. The Node orchestration bundles this module and drives it with trusted input.
 */

import { createRoot, type Root } from 'react-dom/client'
import { useState, type ReactNode } from 'react'
import type { SpaceViewOwnerProps } from '@moonweaveai/cantilune-client-ui-space/client'
import type {} from '../../packages/experimental/client-ui-space-views/src/board/mount.ts'
import type {} from '../../packages/experimental/client-ui-space-views/src/list/mount.ts'
import { BoardView } from '../../packages/experimental/client-ui-space-views/src/board/BoardView.tsx'
import { en as boardEn } from '../../packages/experimental/client-ui-space-views/src/board/locales.ts'
import { GanttView } from '../../packages/experimental/client-ui-space-views/src/gantt/GanttView.tsx'
import { en as ganttEn } from '../../packages/experimental/client-ui-space-views/src/gantt/locales.ts'
import type {} from '../../packages/experimental/client-ui-space-views/src/gantt/mount.ts'
import { parseDay } from '../../packages/experimental/client-ui-space-views/src/gantt/model.ts'
import { ListView } from '../../packages/experimental/client-ui-space-views/src/list/ListView.tsx'
import { en as listEn } from '../../packages/experimental/client-ui-space-views/src/list/locales.ts'
import { GANTT_PROPERTIES, STAGE_PROPERTY, syntheticData, syntheticGanttData, type SyntheticData } from './synthetic-records.client.ts'

type View = SpaceViewOwnerProps['view']

function translator(dictionary: Readonly<Record<string, string>>): (key: string, params?: Record<string, unknown>) => string {
  return (key: string, params?: Record<string, unknown>) => (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => name in (params ?? {}) ? String(params?.[name]) : match)
}

function makeView(kind: 'list' | 'board' | 'gantt'): View {
  return {
    id: `bench-${kind}`, spaceId: 's', databasePageId: 'db', name: kind, kind, config: kind === 'list' ? { expandSubtasks: true } : kind === 'gantt' ? { ...GANTT_PROPERTIES } : null,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: kind === 'board' ? STAGE_PROPERTY : null,
  } as View
}

/** One completed drop: wall time from the drop event to the second animation frame after it. */
interface DropRecord { readonly commitMs: number }

const drops: DropRecord[] = []
let frames: number[] = []
let frameHandle = 0
let last = 0
let root: Root | null = null

function Board({ data }: { readonly data: SyntheticData }): ReactNode {
  const [values, setValues] = useState(data.values)
  const t = translator(boardEn)
  return (
    <div style={{ height: '100vh' }}>
      <BoardView
        view={makeView('board')}
        properties={data.properties}
        rows={data.rows}
        values={values}
        onOpen={() => {}}
        t={t}
        onCell={(pageId, propertyId, text) => {
          const dropped = performance.now()
          requestAnimationFrame(() => { requestAnimationFrame(() => { drops.push({ commitMs: performance.now() - dropped }) }) })
          setValues(current => current.map(value => value.pageId === pageId && value.propertyId === propertyId ? { ...value, text } : value))
          return Promise.resolve(true)
        }}
      />
    </div>
  )
}

/** Fixed today marker, so the chart does not depend on the clock. */
const GANTT_TODAY = parseDay('2026-03-01') ?? 0

function Gantt({ data }: { readonly data: SyntheticData }): ReactNode {
  const [values, setValues] = useState(data.values)
  return (
    <div style={{ height: '100vh' }}>
      <GanttView
        view={makeView('gantt')}
        properties={data.properties}
        rows={data.rows}
        values={values}
        onOpen={() => {}}
        t={translator(ganttEn)}
        today={GANTT_TODAY}
        onCell={(pageId, propertyId, text) => {
          if (propertyId === GANTT_PROPERTIES.start) {
            const dropped = performance.now()
            requestAnimationFrame(() => { requestAnimationFrame(() => { drops.push({ commitMs: performance.now() - dropped }) }) })
          }
          setValues(current => current.map(value => value.pageId === pageId && value.propertyId === propertyId ? { ...value, text } : value))
          return Promise.resolve(true)
        }}
      />
    </div>
  )
}

function List({ data }: { readonly data: SyntheticData }): ReactNode {
  return (
    <div style={{ height: '100vh' }}>
      <ListView view={makeView('list')} properties={data.properties} rows={data.rows} values={data.values} onOpen={() => {}} t={translator(listEn)} />
    </div>
  )
}

function tick(now: number): void {
  frames.push(now - last)
  last = now
  frameHandle = requestAnimationFrame(tick)
}

/** Handle the Node orchestration calls through `page.evaluate`. */
export const harness = {
  /** Replace the page content with one renderer over the seeded database. */
  mount(kind: 'list' | 'board' | 'gantt'): void {
    root?.unmount()
    const host = document.getElementById('root') as HTMLElement
    root = createRoot(host)
    if (kind === 'gantt') {
      root.render(<Gantt data={syntheticGanttData()} />)
      return
    }
    const data = syntheticData()
    root.render(kind === 'list' ? <List data={data} /> : <Board data={data} />)
  },
  /** Begin recording animation-frame intervals; the first interval starts at this call. */
  startFrames(): void {
    frames = []
    drops.length = 0
    last = performance.now()
    frameHandle = requestAnimationFrame(tick)
  },
  /** Stop recording. @returns frame intervals in milliseconds and the drop commit times. */
  stopFrames(): { readonly frames: number[]; readonly drops: DropRecord[] } {
    cancelAnimationFrame(frameHandle)
    return { frames: [...frames], drops: [...drops] }
  },
}

Object.assign(window, { spaceViewsHarness: harness })
