// @vitest-environment jsdom
/** The force-chart adapter preserves layout during selection and releases every owned browser resource. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ECElementEvent } from 'echarts'
import { SpaceProjectForceGraph } from '../src/client/SpaceProjectForceGraph.tsx'
import { projectForceOption, type ProjectForceModel, type ProjectForcePalette } from '../src/client/project-force-graph.ts'
import type { ProjectMap, ProjectMapNode } from '../src/client/project-map.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const echarts = vi.hoisted(() => ({ init: vi.fn() }))
vi.mock('echarts', () => ({ init: echarts.init }))
const BrowserMutationObserver = globalThis.MutationObserver

const palette: ProjectForcePalette = { foreground: '#18212d', secondary: '#6b7280', background: '#ffffff',
  border: '#d1d5db', accent: '#7c3aed', warning: '#f59e0b', phases: ['#7c3aed', '#059669'], fontFamily: 'sans-serif' }

function node(id: string, fields: Partial<ProjectMapNode> = {}): ProjectMapNode {
  return { id, taskId: id, title: id, phaseId: null, phaseTitle: null, tone: -1, completion: 0, stage: 0,
    cycle: false, attention: false, acceptance: [], acceptanceBasis: null, acceptanceRecordedAt: null,
    startedAt: null, activityAt: null, finishedAt: null, dueAt: null, ...fields, kind: 'task', state: 'draft' }
}
function model(): ProjectMap {
  return { nodes: [node('a', { tone: 0 }), { ...node('b'), kind: 'milestone', state: 'accepted', tone: 1, completion: 1, taskId: null }],
    edges: [{ id: 'a-b', source: 'a', target: 'b', kind: 'milestone' }], unavailable: 0, stages: 2, dates: null }
}
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}

const resizes: TestResizeObserver[] = []
const themes: TestMutationObserver[] = []
class TestResizeObserver {
  readonly observe = vi.fn()
  readonly unobserve = vi.fn()
  readonly disconnect = vi.fn()
  constructor(readonly callback: ResizeObserverCallback) { resizes.push(this) }
}
class TestMutationObserver {
  readonly observe = vi.fn()
  readonly disconnect = vi.fn()
  readonly takeRecords = vi.fn(() => [])
  constructor(readonly callback: MutationCallback) { themes.push(this) }
}
/** Fields of the ECharts option that these tests read. */
interface ChartOption { readonly series: readonly [{ readonly force?: unknown; readonly data: readonly [unknown, ...unknown[]] }] }

function chartFixture() {
  const events = new Map<string, (event: ECElementEvent) => void>()
  const points: Record<string, number[]> = { a: [10, 20] }
  const rect = { x: 100, y: 100, width: 400, height: 200,
    clone() { return this }, applyTransform() {} }
  const display = { ignore: false, invisible: false, getBoundingRect: () => rect, getComputedTransform: () => null }
  const flush = vi.fn()
  const dragEvents = new Map<string, (event?: { offsetX: number; offsetY: number }) => void>()
  const on = vi.fn((name: string, listener: (event?: { offsetX: number; offsetY: number }) => void) => { dragEvents.set(name, listener) })
  return { setOption: vi.fn<(option: ChartOption) => void>(),
    dispatchAction: vi.fn<(action: { type: string }) => void>(), resize: vi.fn(), dispose: vi.fn(),
    on: vi.fn((name: string, callback: (event: ECElementEvent) => void) => { events.set(name, callback) }),
    getWidth: () => 800, getHeight: () => 440, getOption: () => ({ series: [{ id: 'project-force', type: 'graph', zoom: 1 }] }),
    convertFromPixel: (_finder: unknown, point: number[]) => point,
    getModel: () => ({ getSeriesByIndex: () => ({ preservedPoints: points }) }), points,
    getZr: () => ({ flush, on, storage: { getDisplayList: () => [display] } }), events, dragEvents }
}
let width = 800
let height = 440
let chart: ReturnType<typeof chartFixture>
let motion: { matches: boolean; addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> }
beforeEach(() => {
  resizes.length = 0; themes.length = 0
  width = 800; height = 440
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height)
  chart = chartFixture(); echarts.init.mockReset(); echarts.init.mockReturnValue(chart)
  motion = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  vi.stubGlobal('ResizeObserver', TestResizeObserver)
  vi.stubGlobal('MutationObserver', TestMutationObserver)
  vi.stubGlobal('matchMedia', vi.fn(() => motion))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('uses actual force simulation and native roaming without assigning any node positions', () => {
  const option = projectForceOption(model(), palette, false, t)
  const graph = option.series[0]!
  expect(graph).toMatchObject({ type: 'graph', layout: 'force', roam: true, draggable: true,
    force: { layoutAnimation: true }, emphasis: { focus: 'adjacency' } })
  for (const item of graph.data ?? []) {
    expect(item).not.toHaveProperty('x')
    expect(item).not.toHaveProperty('y')
    expect(item).not.toHaveProperty('fixed')
  }
  expect(graph.data?.[0]).toMatchObject({ id: 'a', symbol: 'circle', itemStyle: { color: palette.phases[0], opacity: 0.35 } })
  expect(graph.data?.[1]).toMatchObject({ id: 'b', symbol: 'diamond', itemStyle: { color: palette.phases[1], opacity: 1 } })
  expect(option.tooltip).toMatchObject({ renderMode: 'richText', confine: true })
  expect(projectForceOption(model(), palette, true, t).series[0]?.force?.layoutAnimation).toBe(false)
})

it('does not initialize a chart after unmount wins the dynamic import race', async () => {
  const view = render(<SpaceProjectForceGraph model={model()} selected="a" t={t} onSelect={vi.fn()} />)
  view.unmount()
  await act(async () => { await vi.dynamicImportSettled() })
  expect(echarts.init).not.toHaveBeenCalled()
  expect(resizes).toHaveLength(0)
  expect(themes).toHaveLength(0)
})

it('changes selection and callbacks without recreating the chart or resetting force layout', async () => {
  const current = model(), firstSelect = vi.fn(), nextSelect = vi.fn()
  const view = render(<SpaceProjectForceGraph model={current} selected="a" t={t} onSelect={firstSelect} />)
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(1) })
  expect(echarts.init).toHaveBeenCalledWith(expect.any(HTMLElement), undefined, { renderer: 'svg' })
  expect(chart.setOption).toHaveBeenCalledTimes(1)
  view.rerender(<SpaceProjectForceGraph model={current} selected="b" t={t} onSelect={nextSelect} />)
  expect(echarts.init).toHaveBeenCalledTimes(1)
  expect(chart.setOption).toHaveBeenCalledTimes(1)
  expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'highlight', seriesId: 'project-force', dataIndex: 1 })
  act(() => { chart.events.get('click')?.({ componentType: 'series', seriesType: 'graph', dataType: 'node', dataIndex: 0 } as ECElementEvent) })
  expect(firstSelect).not.toHaveBeenCalled()
  expect(nextSelect).toHaveBeenCalledWith('a')
})

it('updates theme, data and size on the same instance and disconnects observers on removal', async () => {
  const current = model()
  const view = render(<SpaceProjectForceGraph model={current} selected="a" t={t} onSelect={vi.fn()} />)
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(1) })
  const theme = themes.find(observer => observer.observe.mock.calls.length === 2)!
  act(() => { theme.callback([], theme) })
  expect(chart.setOption).toHaveBeenCalledTimes(2)
  view.rerender(<SpaceProjectForceGraph model={{ ...current, nodes: [...current.nodes, node('c')] }} selected="a" t={t} onSelect={vi.fn()} />)
  expect(chart.setOption).toHaveBeenCalledTimes(3)
  act(() => { resizes[0]!.callback([], resizes[0]!) })
  expect(chart.resize).toHaveBeenCalledTimes(1)
  expect(echarts.init).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(chart.dispose).toHaveBeenCalledTimes(1)
  expect(resizes[0]?.disconnect).toHaveBeenCalledTimes(1)
  expect(theme.disconnect).toHaveBeenCalledTimes(1)
  expect(motion.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function))
  act(() => { resizes[0]!.callback([], resizes[0]!); theme.callback([], theme) })
  expect(chart.resize).toHaveBeenCalledTimes(1)
  expect(chart.setOption).toHaveBeenCalledTimes(3)
})

it('fits actual rendered bounds and provides keyboard pan and zoom through native roam actions', async () => {
  render(<SpaceProjectForceGraph model={model()} selected="a" t={t} onSelect={vi.fn()} />)
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.zoomIn'] }))
  expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'graphRoam', seriesId: 'project-force', zoom: 1.25, originX: 400, originY: 220 })
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.fit'] }))
  expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'graphRoam', seriesId: 'project-force', dx: 100, dy: 20 })
  const graph = screen.getByRole('region', { name: en['workbench.projectMap.graph'] })
  fireEvent.keyDown(graph, { key: 'ArrowRight' })
  expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'graphRoam', seriesId: 'project-force', dx: -40, dy: 0 })
  expect(chart.setOption).toHaveBeenCalledTimes(1)
})

it('fits a small project graph on its first settled layout and preserves roaming on updates', async () => {
  const source: ProjectForceModel = { nodes: model().nodes.map(item => ({ ...item, description: item.title })), edges: model().edges }
  const view = render(<SpaceProjectForceGraph model={source} selected={null} t={t} onSelect={vi.fn()} />)
  await waitFor(() => { expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'graphRoam', seriesId: 'project-force', dx: 100, dy: 20 }) })
  expect(chart.setOption.mock.calls[0]?.[0].series[0].force).toMatchObject({
    initLayout: 'circular', layoutAnimation: false,
  })
  chart.dispatchAction.mockClear()
  view.rerender(<SpaceProjectForceGraph model={{ ...source }} selected="a" t={t} onSelect={vi.fn()} />)
  expect(chart.dispatchAction.mock.calls.some(([call]) => call.type === 'graphRoam')).toBe(false)
})

it('repaints when the document dark-theme attribute changes', async () => {
  vi.stubGlobal('MutationObserver', BrowserMutationObserver)
  const previous = document.body.getAttribute('data-ds-dark-theme')
  const view = render(<SpaceProjectForceGraph model={model()} selected="a" t={t} onSelect={vi.fn()} />)
  try {
    await waitFor(() => { expect(chart.setOption).toHaveBeenCalledTimes(1) })
    act(() => { document.body.setAttribute('data-ds-dark-theme', previous === 'dark' ? 'light' : 'dark') })
    await waitFor(() => { expect(chart.setOption).toHaveBeenCalledTimes(2) })
    expect(echarts.init).toHaveBeenCalledTimes(1)
  } finally {
    view.unmount()
    if (previous === null) document.body.removeAttribute('data-ds-dark-theme')
    else document.body.setAttribute('data-ds-dark-theme', previous)
  }
})

it('keeps chart failures local and retries initialization from an explicit user action', async () => {
  const failure = new Error('Renderer unavailable')
  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  echarts.init.mockImplementationOnce(() => { throw failure })
  render(<SpaceProjectForceGraph model={model()} selected="a" t={t} onSelect={vi.fn()} />)
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(report).toHaveBeenCalledWith('SpaceProjectForceGraph rendering failed', failure)
  fireEvent.click(screen.getByRole('button', { name: en['reference.retry'] }))
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(2) })
  expect(chart.setOption).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('alert')).toBeNull()
})


it('waits for visible dimensions and defers hidden theme updates until the graph returns', async () => {
  width = 0; height = 0
  render(<SpaceProjectForceGraph model={model()} selected="a" t={t} onSelect={vi.fn()} />)
  await act(async () => { await vi.dynamicImportSettled() })
  expect(echarts.init).not.toHaveBeenCalled()
  width = 800; height = 440
  act(() => { resizes[0]!.callback([], resizes[0]!) })
  expect(echarts.init).toHaveBeenCalledTimes(1)
  expect(chart.setOption).toHaveBeenCalledTimes(1)
  width = 0
  act(() => { resizes[0]!.callback([], resizes[0]!); themes[0]!.callback([], themes[0]!) })
  expect(chart.resize).not.toHaveBeenCalled()
  expect(chart.setOption).toHaveBeenCalledTimes(1)
  width = 800
  act(() => { resizes[0]!.callback([], resizes[0]!) })
  expect(chart.resize).toHaveBeenCalledTimes(1)
  expect(chart.setOption).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('fixes a dragged node until the user releases it', async () => {
  const current = model()
  render(<SpaceProjectForceGraph model={current} selected="a" t={t} onSelect={vi.fn()} />)
  await act(async () => { await vi.dynamicImportSettled() })
  expect(echarts.init).toHaveBeenCalledTimes(1)
  act(() => {
    chart.events.get('mousedown')?.({ componentType: 'series', seriesType: 'graph', dataType: 'node', dataIndex: 0,
      event: { offsetX: 100, offsetY: 100 } } as ECElementEvent)
    chart.dragEvents.get('drag')?.()
    chart.dragEvents.get('dragend')?.({ offsetX: 130, offsetY: 90 })
  })
  expect(chart.points.a).toEqual([40, 10])
  expect(chart.setOption.mock.lastCall?.[0].series[0].data[0]).toMatchObject({ id: 'a', fixed: true })
  fireEvent.click(screen.getByRole('button', { name: en['work.graph.release'] }))
  expect(chart.setOption.mock.lastCall?.[0].series[0].data[0]).not.toHaveProperty('fixed')
})

const nodeEvent = (dataIndex: number, extra: object = {}): ECElementEvent => ({ componentType: 'series', seriesType: 'graph',
  dataType: 'node', dataIndex, ...extra }) as object as ECElementEvent

it('pins, relabels, and relayouts the graph from its toolbar and every roam key', async () => {
  const onExpand = vi.fn()
  const source: ProjectForceModel = { nodes: model().nodes.map(item => ({ ...item, description: item.title })),
    edges: model().edges.map(edge => ({ ...edge, label: 'Depends on' })) }
  render(<SpaceProjectForceGraph model={source} selected="a" t={t} onSelect={vi.fn()} onExpand={onExpand} />)
  await waitFor(() => { expect(screen.getByRole('button', { name: en['projectGraph.relayout'] }).hasAttribute('disabled')).toBe(false) })
  act(() => { chart.events.get('dblclick')?.(nodeEvent(1)) })
  expect(onExpand.mock.calls).toEqual([['b']])
  act(() => {
    chart.events.get('dblclick')?.(nodeEvent(9))
    chart.events.get('dblclick')?.(nodeEvent(0, { dataType: 'edge' }))
    chart.events.get('click')?.(nodeEvent(0, { componentType: 'title' }))
    chart.events.get('click')?.(nodeEvent(9))
  })
  expect(onExpand).toHaveBeenCalledTimes(1)
  const fixed = (): unknown => chart.setOption.mock.lastCall?.[0].series[0].data[0]
  fireEvent.click(screen.getByRole('button', { name: en['work.graph.pin'] }))
  expect(fixed()).toMatchObject({ fixed: true })
  fireEvent.click(screen.getByRole('button', { name: en['work.graph.releaseAll'] }))
  expect(fixed()).not.toHaveProperty('fixed')
  const labels = screen.getByRole('button', { name: en['projectGraph.edgeLabels'] })
  fireEvent.click(labels)
  expect(labels.getAttribute('aria-pressed')).toBe('true')
  expect(chart.setOption.mock.lastCall?.[0]).toMatchObject({ series: [{ edgeLabel: { show: true } }] })
  const formatter = (Reflect.get((Reflect.get(chart.setOption.mock.lastCall![0], 'series') as readonly object[])[0]!, 'edgeLabel') as { formatter: (params: { dataIndex: number }) => string }).formatter
  expect(formatter({ dataIndex: 9999 })).toBe('')
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.zoomOut'] }))
  expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'graphRoam', seriesId: 'project-force', zoom: 0.8, originX: 400, originY: 220 })
  const region = screen.getByRole('region', { name: en['workbench.projectMap.graph'] })
  const roams: readonly [string, object][] = [['ArrowLeft', { dx: 40, dy: 0 }], ['ArrowUp', { dx: 0, dy: 40 }],
    ['ArrowDown', { dx: 0, dy: -40 }], ['+', { zoom: 1.25 }], ['=', { zoom: 1.25 }], ['-', { zoom: 0.8 }], ['Home', { dx: 100, dy: 20 }]]
  for (const [key, action] of roams) {
    expect(fireEvent.keyDown(region, { key })).toBe(false)
    expect(chart.dispatchAction).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'graphRoam', ...action }))
  }
  chart.dispatchAction.mockClear()
  expect(fireEvent.keyDown(region, { key: 'Tab' })).toBe(true)
  expect(chart.dispatchAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en['work.graph.pin'] }))
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.relayout'] }))
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(2) })
  expect(chart.dispose).toHaveBeenCalledTimes(1)
  expect(fixed()).not.toHaveProperty('fixed')
})

it('reports a repaint or resize failure and releases the failed chart', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  render(<SpaceProjectForceGraph model={model()} selected={null} t={t} onSelect={vi.fn()} />)
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(1) })
  chart.resize.mockImplementationOnce(() => { throw new Error('Resize failed') })
  act(() => { resizes[0]!.callback([], resizes[0]!) })
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(chart.dispose).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: en['reference.retry'] }))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull(); expect(echarts.init).toHaveBeenCalledTimes(2) })
  chart.setOption.mockImplementationOnce(() => { throw new Error('Repaint failed') })
  act(() => { themes.findLast(observer => observer.observe.mock.calls.length === 2)!.callback([], themes[0]!) })
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(chart.dispose).toHaveBeenCalledTimes(2)
})

it('leaves node positions unchanged when a drag cannot be located', async () => {
  const current = model()
  render(<SpaceProjectForceGraph model={current} selected={null} t={t} onSelect={vi.fn()} />)
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(1) })
  const original = { getModel: chart.getModel, convertFromPixel: chart.convertFromPixel }
  const drag = (dataIndex = 0, extra: object = { event: { offsetX: 100, offsetY: 100 } }, end = true): void => {
    act(() => {
      chart.events.get('mousedown')?.(nodeEvent(dataIndex, extra))
      chart.dragEvents.get('drag')?.()
      if (end) chart.dragEvents.get('dragend')?.({ offsetX: 130, offsetY: 90 })
    })
  }
  drag(0, {})
  drag(9)
  const unreadable: readonly unknown[] = [undefined, () => null, () => ({}), () => ({ getSeriesByIndex: () => null }),
    () => ({ getSeriesByIndex: () => ({}) }), () => ({ getSeriesByIndex: () => ({ preservedPoints: null }) }),
    () => ({ getSeriesByIndex: () => ({ preservedPoints: { a: [Infinity, 0] } }) })]
  for (const getModel of unreadable) { Reflect.set(chart, 'getModel', getModel); drag() }
  Reflect.set(chart, 'getModel', original.getModel)
  chart.convertFromPixel = () => [Number.NaN, 0]
  drag()
  // The pointer converts on press but not on release.
  chart.convertFromPixel = original.convertFromPixel
  drag(0, undefined, false)
  chart.convertFromPixel = () => [Number.NaN, 0]
  act(() => { chart.dragEvents.get('dragend')?.({ offsetX: 1, offsetY: 1 }) })
  expect(chart.points.a).toEqual([10, 20])
  expect(chart.setOption).toHaveBeenCalledTimes(1)
})

it('skips unmeasurable shapes when fitting and keeps the view when none can be measured', async () => {
  render(<SpaceProjectForceGraph model={model()} selected={null} t={t} onSelect={vi.fn()} />)
  await waitFor(() => { expect(echarts.init).toHaveBeenCalledTimes(1) })
  const display = chart.getZr().storage.getDisplayList()[0]!
  chart.dispatchAction.mockClear()
  display.ignore = true
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.fit'] }))
  display.ignore = false
  const rect = display.getBoundingRect()
  rect.x = Number.NaN
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.fit'] }))
  expect(chart.dispatchAction.mock.calls.map(([action]) => action.type)).toEqual(['hideTip', 'hideTip'])
  rect.x = 100
  chart.getOption = () => ({}) as ReturnType<typeof chart.getOption>
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.fit'] }))
  expect(chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({ zoom: 1.8 }))
})
