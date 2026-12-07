/** A scope-owned ECharts force network with persistent drag and roam state. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { ECharts, EChartsOption, ECElementEvent, GraphSeriesOption } from 'echarts'
import { Button, StateDot } from '@moonweaveai/cantilune-client-ui-primitives'
import type { ProjectMap } from './project-map.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { projectForceOption, type ProjectForceModel, type ProjectForcePalette } from './project-force-graph.ts'
import css from './SpaceProjectForceGraph.module.css'

type GraphProps = {
  readonly model: ProjectMap | ProjectForceModel
  readonly selected: string | null
  readonly t: SpaceTranslate
  readonly onSelect: (id: string) => void
  readonly onExpand?: (id: string) => void
}
type GraphController = {
  readonly update: () => void
  readonly select: () => void
  readonly zoom: (factor: number) => void
  readonly pan: (dx: number, dy: number) => void
  readonly fit: () => void
}
type GraphPoint = [number, number]

/**
 * Render the project's actual relationship network through ECharts' force simulation.
 * @param props - authorized project nodes, controlled selection, translations, and selection callback.
 * @returns a draggable, pannable SVG chart; the parent owns its keyboard-accessible item selector and selection commands.
 */
export function SpaceProjectForceGraph(props: GraphProps) {
  const { model, selected, t } = props
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const controller = useRef<GraphController | null>(null)
  const pinned = useRef(new Set<string>())
  const [fixed, setFixed] = useState<ReadonlySet<string>>(pinned.current)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [edgeLabels, setEdgeLabels] = useState(false)
  const labels = useRef(edgeLabels)
  labels.current = edgeLabels
  const hintId = useId()
  useEffect(() => {
    const element = host.current
    if (element === null) return
    const target = element
    const lifetime = new AbortController()
    let chart: ECharts | undefined
    let resize: ResizeObserver | undefined
    let theme: MutationObserver | undefined
    let pendingUpdate = true
    let initialFit = true
    const measurable = (): boolean => target.isConnected && target.clientWidth > 0 && target.clientHeight > 0
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const release = (): void => {
      controller.current = null
      resize?.disconnect(); theme?.disconnect(); motion.removeEventListener('change', update)
      chart?.dispose(); chart = undefined
    }
    const fail = (error: unknown): void => {
      if (lifetime.signal.aborted) return
      console.error('SpaceProjectForceGraph rendering failed', error)
      lifetime.abort(); release(); setStatus('error')
    }
    const select = (): void => {
      if (chart === undefined || lifetime.signal.aborted) return
      chart.dispatchAction({ type: 'downplay', seriesId: 'project-force' })
      const index = latest.current.model.nodes.findIndex(node => node.id === latest.current.selected)
      if (index >= 0) chart.dispatchAction({ type: 'highlight', seriesId: 'project-force', dataIndex: index })
    }
    function update(): boolean {
      pendingUpdate = true
      if (chart === undefined || lifetime.signal.aborted || !measurable()) return false
      try {
        const current = latest.current
        const option = projectForceOption(current.model, readPalette(target), motion.matches, current.t, pinned.current, labels.current)
        chart.setOption(option, { notMerge: false })
        if (initialFit) {
          initialFit = false
          if (!('unavailable' in current.model) && option.series[0]?.force?.layoutAnimation === false) fitGraph(chart)
        }
        select()
        pendingUpdate = false
        return true
      } catch (error) { fail(error); return false }
    }
    void import('echarts').then(({ init }) => {
      if (lifetime.signal.aborted) return
      const initializeOrResize = (): void => {
        if (lifetime.signal.aborted || !measurable()) return
        if (chart !== undefined) {
          chart.resize()
          if (pendingUpdate) update()
          else select()
          return
        }
        chart = init(element, undefined, { renderer: 'svg' })
        const instance = chart
        const click = (event: ECElementEvent): void => {
          if (event.componentType !== 'series' || event.seriesType !== 'graph' || event.dataType !== 'node') return
          const node = latest.current.model.nodes[event.dataIndex]
          if (node !== undefined) latest.current.onSelect(node.id)
        }
        let dragged: { readonly id: string; readonly pointer: GraphPoint; readonly position: GraphPoint } | undefined
        let moved = false
        instance.on('mousedown', (event) => {
          moved = false
          dragged = undefined
          if (event.componentType !== 'series' || event.seriesType !== 'graph' || event.dataType !== 'node' || event.event === undefined) return
          const id = latest.current.model.nodes[event.dataIndex]?.id
          const points = graphPositions(instance)
          if (id === undefined || points === null) return
          const position = graphPoint(Reflect.get(points, id))
          const pointer = graphPoint(instance.convertFromPixel({ seriesId: 'project-force' }, [event.event.offsetX, event.event.offsetY]))
          if (position !== null && pointer !== null) dragged = { id, position, pointer }
        })
        instance.getZr().on('drag', () => { moved = true })
        instance.getZr().on('dragend', (event) => {
          const start = dragged
          dragged = undefined
          if (start === undefined || !moved || lifetime.signal.aborted) return
          if (!latest.current.model.nodes.some(node => node.id === start.id)) return
          const points = graphPositions(instance)
          const pointer = graphPoint(instance.convertFromPixel({ seriesId: 'project-force' }, [event.offsetX, event.offsetY]))
          if (points === null || pointer === null) return
          // A settled force layout can reopen from its pre-drag coordinates when ECharts applies the fixed flag.
          Reflect.set(points, start.id, [
            start.position[0] + pointer[0] - start.pointer[0],
            start.position[1] + pointer[1] - start.pointer[1],
          ])
          pinned.current = new Set(pinned.current).add(start.id)
          setFixed(pinned.current)
          update()
        })
        instance.on('dblclick', (event) => {
          if (event.componentType !== 'series' || event.seriesType !== 'graph' || event.dataType !== 'node') return
          const node = latest.current.model.nodes[event.dataIndex]
          if (node !== undefined) latest.current.onExpand?.(node.id)
        })
        instance.on('click', click)
        instance.on('globalout', select)
        const pan = (dx: number, dy: number): void => { instance.dispatchAction({ type: 'graphRoam', seriesId: 'project-force', dx, dy }) }
        controller.current = { update, select, pan,
          zoom: (factor) => { instance.dispatchAction({ type: 'graphRoam', seriesId: 'project-force', zoom: factor,
            originX: instance.getWidth() / 2, originY: instance.getHeight() / 2 }) },
          fit: () => { fitGraph(instance) },
        }
        if (update()) setStatus('ready')
      }
      resize = new ResizeObserver(() => {
        try { initializeOrResize() } catch (error) { fail(error) }
      })
      resize.observe(element)
      theme = new MutationObserver(update)
      for (const target of [document.documentElement, document.body]) theme.observe(target,
        { attributes: true, attributeFilter: ['class', 'data-theme', 'data-ds-dark-theme', 'style'] })
      motion.addEventListener('change', update)
      initializeOrResize()
    }).catch(fail)
    return () => { lifetime.abort(); release() }
  }, [attempt])
  useEffect(() => { controller.current?.update() }, [model, t, edgeLabels])
  useEffect(() => { controller.current?.select() }, [selected])
  const fix = (id: string | null): void => {
    if (id === null) pinned.current = new Set()
    else {
      const next = new Set(pinned.current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      pinned.current = next
    }
    setFixed(pinned.current)
    controller.current?.update()
  }
  const relayout = (): void => {
    pinned.current = new Set()
    setFixed(pinned.current)
    setStatus('loading')
    setAttempt(value => value + 1)
  }
  const keyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    switch (event.key) {
      case 'ArrowLeft': controller.current?.pan(40, 0); break
      case 'ArrowRight': controller.current?.pan(-40, 0); break
      case 'ArrowUp': controller.current?.pan(0, 40); break
      case 'ArrowDown': controller.current?.pan(0, -40); break
      case '+': case '=': controller.current?.zoom(1.25); break
      case '-': controller.current?.zoom(0.8); break
      case 'Home': controller.current?.fit(); break
      default: return
    }
    event.preventDefault()
  }
  return <div className={css.root}>
    {'unavailable' in model ? <div className={css.legend}>
      <span><i />{t('workbench.projectMap.dependency')}</span>
      <span data-kind="phase"><i />{t('workbench.projectMap.phaseDependency')}</span>
      <span data-kind="milestone"><i />{t('workbench.projectMap.milestoneLink')}</span>
    </div> : null}
    <div className={css.viewport} role="region" aria-label={t('workbench.projectMap.graph')} aria-describedby={hintId}
      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home" tabIndex={0} onKeyDown={keyDown} aria-busy={status === 'loading'}>
      <div ref={host} className={css.canvas} role="img" aria-label={t('workbench.projectMap.graph')} />
      {status === 'loading' ? <div className={css.state}><StateDot state="ongoing" size={20} /></div> : null}
      {status === 'error' ? <div className={css.state} role="alert"><p>{t('diagram.failed')}</p>
        <Button size="sm" variant="ghost" onClick={() => { setStatus('loading'); setAttempt(value => value + 1) }}>{t('reference.retry')}</Button></div> : null}
    </div>
    <div className={css.toolbar}>
      <p id={hintId}>{t('workbench.projectMap.forceHint')}</p>
      <div className={css.zoom}>
        {selected === null || !model.nodes.some(node => node.id === selected) ? null : <Button size="sm" variant="ghost"
          disabled={status !== 'ready'} aria-pressed={fixed.has(selected)}
          onClick={() => { fix(selected) }}>{t(fixed.has(selected) ? 'work.graph.release' : 'work.graph.pin')}</Button>}
        {fixed.size === 0 ? null : <Button size="sm" variant="ghost" disabled={status !== 'ready'}
          onClick={() => { fix(null) }}>{t('work.graph.releaseAll')}</Button>}
        {!model.edges.some(edge => 'label' in edge) ? null : <Button size="sm" variant="ghost" disabled={status !== 'ready'}
          aria-pressed={edgeLabels} onClick={() => { setEdgeLabels(value => !value) }}>{t('projectGraph.edgeLabels')}</Button>}
        <Button size="sm" variant="ghost" disabled={status !== 'ready'} onClick={relayout}>{t('projectGraph.relayout')}</Button>
        <Button size="sm" variant="ghost" disabled={status !== 'ready'} onClick={() => { controller.current?.zoom(0.8) }}>{t('workbench.projectMap.zoomOut')}</Button>
        <Button size="sm" variant="ghost" disabled={status !== 'ready'} onClick={() => { controller.current?.fit() }}>{t('workbench.projectMap.fit')}</Button>
        <Button size="sm" variant="ghost" disabled={status !== 'ready'} onClick={() => { controller.current?.zoom(1.25) }}>{t('workbench.projectMap.zoomIn')}</Button>
      </div></div>
  </div>
}

function graphPoint(value: unknown): GraphPoint | null {
  if (!Array.isArray(value) || typeof value[0] !== 'number' || typeof value[1] !== 'number'
    || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) return null
  return [value[0], value[1]]
}

// ECharts keeps force positions in the series model and does not project them through getOption.
function graphPositions(chart: ECharts): object | null {
  const readModel: unknown = Reflect.get(chart, 'getModel')
  if (typeof readModel !== 'function') return null
  const model: unknown = Reflect.apply(readModel, chart, [])
  if (model === null || typeof model !== 'object' || !('getSeriesByIndex' in model) || typeof model.getSeriesByIndex !== 'function') return null
  const series: unknown = Reflect.apply(model.getSeriesByIndex, model, [0])
  if (series === null || typeof series !== 'object' || !('preservedPoints' in series)) return null
  return series.preservedPoints !== null && typeof series.preservedPoints === 'object' ? series.preservedPoints : null
}

function readPalette(element: HTMLElement): ProjectForcePalette {
  const style = getComputedStyle(element)
  const value = (name: string): string => style.getPropertyValue(name).trim() || style.color
  return { foreground: value('--dsw-alias-label-primary'), secondary: value('--dsw-alias-label-secondary'),
    background: value('--dsw-alias-bg-base'), border: value('--dsw-alias-border-l2'), accent: value('--dsw-alias-brand-accent'),
    warning: value('--dsw-alias-state-warn-primary'), fontFamily: style.fontFamily,
    phases: ['--dsw-alias-brand-accent', '--dsw-alias-state-success-primary', '--dsw-alias-state-warn-primary',
      '--dsw-alias-state-error-primary', '--dsw-alias-state-info-secondary', '--dsw-alias-state-info-primary',
      '--dsw-alias-state-error-secondary', '--dsw-alias-state-success-secondary', '--dsw-alias-state-warn-secondary',
      '--dsw-alias-state-info-secondary', '--dsw-alias-label-secondary', '--dsw-alias-state-business-primary'].map(value) }
}

function fitGraph(chart: ECharts): void {
  chart.dispatchAction({ type: 'hideTip' })
  chart.getZr().flush()
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const element of chart.getZr().storage.getDisplayList(true)) {
    if (element.ignore || element.invisible) continue
    const rect = element.getBoundingRect().clone()
    rect.applyTransform(element.getComputedTransform())
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue
    left = Math.min(left, rect.x); top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.width); bottom = Math.max(bottom, rect.y + rect.height)
  }
  if (!Number.isFinite(left)) return
  const option = chart.getOption() as EChartsOption
  const series = Array.isArray(option.series) ? option.series.find((item): item is GraphSeriesOption => item.type === 'graph') : undefined
  const currentZoom = series?.zoom ?? 1
  const centerX = (left + right) / 2, centerY = (top + bottom) / 2
  const factor = Math.min(1.85 / currentZoom,
    (chart.getWidth() - 80) / Math.max(1, right - left), (chart.getHeight() - 72) / Math.max(1, bottom - top))
  chart.dispatchAction({ type: 'graphRoam', seriesId: 'project-force', zoom: Math.max(0.05, factor), originX: centerX, originY: centerY })
  chart.dispatchAction({ type: 'graphRoam', seriesId: 'project-force', dx: chart.getWidth() / 2 - centerX, dy: chart.getHeight() / 2 - centerY })
}
