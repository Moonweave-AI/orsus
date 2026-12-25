/** Map tab: names and memories as circles, stored relations as arrows, with filters, search, a time strip and one detail panel. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, EmptyState, IconButton, SegmentedControl, hueStyle } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerFact } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import { formatMemoryDate } from '../page/data.ts'
import { MAP_KINDS, mapKindMeta, neighbourhood, viewOf, type MapGraph, type MapKind, type MapLink, type MapScope } from './graph.ts'
import { layoutMap, type MapLayout, type Point } from './layout.ts'
import { MapLinkPanel, MapNodePanel, MapOverview, type MapActions } from './MapPanel.tsx'
import { MapStage, type MapFocus } from './MapStage.tsx'
import css from './MemoryMap.module.css'

/** Above this many circles the memories start folded into their names. */
const FOLD_ABOVE = 70
const NAME_LIMIT = 120
const MEMORY_LIMIT = 80
/** Share of circles with a known place above which the others keep theirs. */
const KEEP_PLACES = 0.7
/** Number of circles above which a memory is drawn without its text. */
const DOTS_ABOVE = 30
const PLAY_MS = 350
const HOVER_MS = 120
const HOVER_END_MS = 60

/** Props of {@link MemoryMap}. */
export interface MemoryMapProps extends MapActions {
  readonly t: KnowledgeTranslate
  readonly graph: MapGraph
  readonly factById: ReadonlyMap<string, MemoryExplorerFact>
  /** Statement a memory replaced, when one is stored. */
  readonly replacedBy: (fact: MemoryExplorerFact) => string | undefined
  /** Node to select when the map opens, or again when `seq` grows. */
  readonly target?: { readonly id: string; readonly seq: number } | undefined
  /** Names an answer was built from; they stand out until cleared. */
  readonly answer?: ReadonlySet<string> | undefined
  readonly onClearAnswer: () => void
  readonly onAdd: () => void
}

type Selection = { readonly type: 'node' | 'link'; readonly id: string } | undefined
type StepCount = '1' | '2'

/**
 * Render the Memory map.
 * @param props - graph, stored memories and the changes the map offers.
 * @returns the map with its bar, stage, time strip and panel.
 */
export function MemoryMap(props: MemoryMapProps): ReactElement {
  const { t, graph } = props
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<MapKind>>(() => new Set())
  const [search, setSearch] = useState('')
  const [relation, setRelation] = useState<string>()
  const [chosen, setChosen] = useState<Selection>()
  const [hovered, setHovered] = useState<string>()
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>()
  // Only a pointer that rests on a circle lights it up; passing over the map changes nothing.
  const onHover = (id: string | undefined): void => {
    clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => { setHovered(id) }, id === undefined ? HOVER_END_MS : HOVER_MS)
  }
  useEffect(() => () => { clearTimeout(hoverTimer.current) }, [])
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [around, setAround] = useState<{ readonly id: string; readonly steps: StepCount }>()
  const [moved, setMoved] = useState<ReadonlyMap<string, Point>>(() => new Map())
  const [reveal, setReveal] = useState<{ readonly id: string; readonly seq: number }>()
  const [listView, setListView] = useState(false)
  const [step, setStep] = useState<number>()
  const [playing, setPlaying] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const foldMemories = graph.nodes.length > FOLD_ABOVE
  const centre = around === undefined || !graph.nodeById.has(around.id) ? undefined : around
  const scope = useMemo((): MapScope => ({
    hiddenKinds: new Set(), foldMemories, opened, limit: NAME_LIMIT, memoryLimit: MEMORY_LIMIT,
    ...(centre === undefined ? {} : { around: { id: centre.id, steps: Number(centre.steps) } }),
  }), [foldMemories, opened, centre])
  // Places come from everything in scope, so that filters and the time strip hide circles without moving the others.
  const whole = useMemo(() => viewOf(graph, scope), [graph, scope])
  const placed = useRef<{ readonly layout: MapLayout; readonly dots: boolean }>()
  // With many circles a memory is a dot, and its text appears when it is pointed at or opened.
  const dots = (scope.around === undefined ? graph : whole).nodes.length > DOTS_ABOVE
  const base = useMemo(() => {
    const before = scope.around === undefined && placed.current?.dots === dots ? placed.current.layout : undefined
    const known = before === undefined ? 0 : whole.nodes.filter(node => before.at.has(node.id)).length
    return layoutMap(whole.nodes, whole.links, known > 0 && known >= whole.nodes.length * KEEP_PLACES ? before : undefined, dots)
  }, [whole, scope, dots])
  useEffect(() => { if (scope.around === undefined) placed.current = { layout: base, dots } }, [base, scope, dots])
  const layout = useMemo((): MapLayout => moved.size === 0 ? base : {
    ...base, at: new Map([...base.at].map(([id, at]) => [id, moved.get(id) ?? at])),
  }, [base, moved])

  const last = graph.steps.length - 1
  const atMs = step === undefined || step >= last ? undefined : graph.steps[step]?.endMs
  const view = useMemo(() => {
    if (hiddenKinds.size === 0 && atMs === undefined) return whole
    const shown = viewOf(graph, { ...scope, hiddenKinds, ...(atMs === undefined ? {} : { atMs }) })
    const nodes = shown.nodes.filter(node => base.at.has(node.id))
    const ids = new Set(nodes.map(node => node.id))
    return { ...shown, nodes, links: shown.links.filter(link => ids.has(link.source) && ids.has(link.target)) }
  }, [graph, scope, whole, base, hiddenKinds, atMs])
  const folded = useMemo(() => {
    const drawn = new Set(view.nodes.map(node => node.id))
    const out = new Map<string, number>()
    if (hiddenKinds.has('memory') || atMs !== undefined) return out
    for (const node of view.nodes) {
      if (node.kind === 'memory') continue
      const count = (graph.linksOf.get(node.id) ?? []).filter(link => link.relation === undefined && !drawn.has(link.source)).length
      if (count > 0) out.set(node.id, count)
    }
    return out
  }, [graph, view, hiddenKinds, atMs])

  const chosenNode = chosen?.type === 'node' ? graph.nodeById.get(chosen.id) : undefined
  const chosenLink = chosen?.type === 'link' ? graph.links.find(link => link.id === chosen.id) : undefined
  const needle = search.trim().toLowerCase()
  const found = useMemo(() => needle === '' ? [] : graph.nodes
    .filter(node => `${node.title}\n${node.text}`.toLowerCase().includes(needle))
    .sort((a, b) =>
      Number(b.title.toLowerCase().startsWith(needle)) - Number(a.title.toLowerCase().startsWith(needle)) || b.degree - a.degree),
  [graph, needle])

  const focus = useMemo((): MapFocus | undefined => {
    const ends = (links: readonly Pick<MapLink, 'id' | 'source' | 'target'>[], extra: readonly string[] = []): MapFocus => ({
      nodes: new Set([...extra, ...links.flatMap(link => [link.source, link.target])]), links: new Set(links.map(link => link.id)),
    })
    const node = hovered ?? chosenNode?.id
    if (node !== undefined) return ends(view.links.filter(link => link.source === node || link.target === node), [node])
    if (chosenLink !== undefined) return ends([chosenLink])
    if (needle !== '') {
      const ids = new Set(found.map(entry => entry.id))
      return { nodes: ids, links: new Set(view.links.filter(link => ids.has(link.source) && ids.has(link.target)).map(link => link.id)) }
    }
    if (relation !== undefined) return ends(view.links.filter(link => link.relation === relation))
    return props.answer === undefined ? undefined
      : {
        nodes: props.answer,
        links: new Set(view.links.flatMap(link => props.answer?.has(link.source) && props.answer.has(link.target) ? [link.id] : [])),
      }
  }, [view, hovered, chosenNode, chosenLink, needle, found, relation, props.answer])

  const select = (id: string | undefined): void => {
    if (id === undefined) { setChosen(undefined); return }
    setChosen({ type: 'node', id })
    // A name shows its folded memories; a memory or name outside the picture is added to it.
    if (!base.at.has(id) || folded.has(id)) setOpened(current => new Set([...current, id]))
    if (centre !== undefined && !neighbourhood(graph, centre.id, Number(centre.steps), () => true).has(id)) setAround(undefined)
    setReveal(current => ({ id, seq: (current?.seq ?? 0) + 1 }))
  }
  const focusNode = (id: string): void => {
    setAround({ id, steps: '1' })
    setChosen({ type: 'node', id })
    setMoved(new Map())
  }
  const showAll = (): void => { setAround(undefined); setMoved(new Map()) }
  const selectRef = useRef(select)
  selectRef.current = select
  useEffect(() => { if (props.target !== undefined) selectRef.current(props.target.id) }, [props.target])

  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setStep(current => Math.min(last, (current ?? -1) + 1))
    }, PLAY_MS)
    return () => { clearInterval(timer) }
  }, [playing, last])
  useEffect(() => { if (playing && step === last) setPlaying(false) }, [playing, step, last])

  const kinds = MAP_KINDS.filter(kind => graph.kindCounts[kind] > 0)
  const toggleKind = (kind: MapKind): void => {
    setHiddenKinds((current) => {
      const next = new Set(current)
      if (!next.delete(kind)) next.add(kind)
      return next
    })
  }
  const fact = chosenNode?.factId === undefined ? undefined : props.factById.get(chosenNode.factId)
  const activeStep = Math.min(step ?? last, last)
  const most = Math.max(1, graph.steps.at(-1)?.total ?? 0)
  const day = (ms: number | undefined): string => ms === undefined ? '' : formatMemoryDate(t, new Date(ms).toISOString())
  const memories = graph.steps[activeStep]?.total ?? graph.kindCounts.memory

  return (
    <div className={css.map} data-memory-map="">
      <div className={css.bar}>
        <div className={css.kinds} role="group" aria-label={t('memory.map.filters')}>
          {kinds.map((kind) => {
            const meta = mapKindMeta(kind)
            return (
              <button key={kind} type="button" className={css.kind} style={hueStyle(meta.hue)} aria-pressed={!hiddenKinds.has(kind)}
                onClick={() => { toggleKind(kind) }}
              >
                <span className={css.dot}><MemoryIcon name={meta.icon} size={12} /></span>
                {t(meta.many)}<span className={css.quiet}>{graph.kindCounts[kind]}</span>
              </button>
            )
          })}
        </div>
        <label className={css.search}>
          <MemoryIcon name="search" size={14} />
          <input
            ref={searchRef}
            type="search"
            aria-label={t('memory.map.searchPlaceholder')}
            placeholder={t('memory.map.searchPlaceholder')}
            value={search}
            onChange={(event) => { setSearch(event.target.value); setChosen(undefined) }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search !== '') {
                event.preventDefault()
                event.stopPropagation()
                setSearch('')
              } else if (event.key === 'Enter' && needle !== '') {
                const next = found[(found.findIndex(node => node.id === chosenNode?.id) + 1) % Math.max(1, found.length)]
                if (next === undefined) props.onAsk(search.trim())
                else select(next.id)
              }
            }}
          />
          {needle !== '' && (
            <span className={css.quiet} role="status">
              {found.length === 0 ? t('memory.map.noMatch') : t('memory.map.matches', { count: found.length })}
            </span>
          )}
        </label>
        <Button size="sm" variant="ghost" aria-pressed={listView} onClick={() => { setListView(on => !on) }}>
          {t(listView ? 'memory.map.canvasView' : 'memory.map.listView')}
        </Button>
      </div>
      <p className={css.srOnly}>
        {t('memory.map.srSummary', {
          names: graph.nodes.length - graph.kindCounts.memory, memories: graph.kindCounts.memory, links: view.links.length,
        })}
      </p>

      {graph.nodes.length === 0 ? (
        <div className={css.invite}>
          <EmptyState
            illustration="memory"
            title={t('memory.map.emptyTitle')}
            body={t('memory.map.emptyBody')}
            action={<Button size="md" variant="primary" onClick={props.onAdd}>{t('memory.map.add')}</Button>}
          />
        </div>
      ) : (
        <div className={css.body}>
          <div className={css.main}>
            {listView ? (
              <div className={css.list}>
                {kinds.filter(kind => !hiddenKinds.has(kind)).map((kind) => {
                  const entries = graph.nodes.filter(node => node.kind === kind && (needle === '' || found.includes(node))
                    && (atMs === undefined || node.fromMs <= atMs))
                  return entries.length === 0 ? null : (
                    <section key={kind} aria-label={t(mapKindMeta(kind).many)}>
                      <h3>{t(mapKindMeta(kind).many)}</h3>
                      <ul>
                        {entries.map(node => (
                          <li key={node.id}>
                            <button type="button" aria-pressed={node.id === chosenNode?.id} onClick={() => { select(node.id) }}>
                              {kind === 'memory' ? node.text : node.title}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )
                })}
              </div>
            ) : (
              <MapStage
                t={t}
                nodes={view.nodes}
                links={view.links}
                layout={layout}
                focus={focus}
                selectedId={chosenNode?.id}
                folded={folded}
                fitKey={centre === undefined ? 'all' : `${centre.id} ${centre.steps}`}
                reveal={reveal}
                onTidy={moved.size === 0 ? undefined : () => { setMoved(new Map()) }}
                onMove={(id, at) => { setMoved(current => new Map(current).set(id, at)) }}
                hoverId={hovered}
                onHover={onHover}
                onSelectNode={select}
                onSelectLink={(id) => { setChosen({ type: 'link', id }) }}
                onFocusNode={focusNode}
                onSearch={() => { searchRef.current?.focus() }}
              >
                {centre !== undefined && (
                  <div className={css.around} data-map-tools="">
                    <span className={css.rowTitle}>{t('memory.map.around', { name: graph.nodeById.get(centre.id)?.title ?? '' })}</span>
                    <SegmentedControl<StepCount>
                      id="memory-map-steps"
                      label={t('memory.map.reach')}
                      value={centre.steps}
                      options={[{ value: '1', label: t('memory.map.oneStep') }, { value: '2', label: t('memory.map.twoSteps') }]}
                      onChange={(steps) => { setAround({ id: centre.id, steps }); setMoved(new Map()) }}
                    />
                    <Button size="sm" variant="ghost" onClick={showAll}>{t('memory.map.showAll')}</Button>
                  </div>
                )}
                {centre === undefined && props.answer !== undefined && (
                  <div className={css.around} data-map-tools="" data-map-answer="">
                    <span className={css.rowTitle}>{t('memory.map.fromAnswer')}</span>
                    <Button size="sm" variant="ghost" onClick={props.onClearAnswer}>{t('memory.map.showAll')}</Button>
                  </div>
                )}
                {view.more > 0 && <p className={css.more}>{t('memory.map.notShown', { count: view.more })}</p>}
              </MapStage>
            )}

            {last >= 0 && (
              <div className={css.time} data-map-timeline="">
                <IconButton
                  icon={memoryGlyph(playing ? 'pause' : 'play')}
                  label={t(playing ? 'memory.map.pausePlay' : 'memory.map.play')}
                  onClick={() => {
                    if (!playing && activeStep === last) setStep(0)
                    setPlaying(on => !on)
                  }}
                />
                <span className={css.quiet} data-time-start="">{day(graph.steps[0]?.startMs)}</span>
                <div className={css.bars}>
                  {graph.steps.map((entry, index) => (
                    <span
                      key={entry.startMs}
                      data-on={index <= activeStep || undefined}
                      data-active={index === activeStep || undefined}
                      style={{ height: `${(entry.total / most * 100).toFixed(1)}%` }}
                    />
                  ))}
                  <input type="range" min={0} max={last} value={activeStep} aria-label={t('memory.map.timeScrubber')}
                    aria-valuetext={day(graph.steps[activeStep]?.endMs)}
                    onChange={(event) => { setPlaying(false); setStep(Number(event.target.value)) }}
                  />
                </div>
                <span className={css.quiet} data-time-end="">{day(graph.steps[activeStep]?.endMs)}</span>
                <strong className={css.total}>
                  {memories === 1 ? t('memory.summary.memoryOne') : t('memory.map.sinceMonth', { count: memories })}
                </strong>
              </div>
            )}
          </div>

          {chosenNode !== undefined ? (
            <MapNodePanel
              {...props}
              key={chosenNode.id}
              node={chosenNode}
              fact={fact}
              replaced={fact === undefined ? undefined : props.replacedBy(fact)}
              focused={centre?.id === chosenNode.id}
              onFocusNode={focusNode}
              onSelect={select}
              onClose={() => { setChosen(undefined) }}
            />
          ) : chosenLink !== undefined ? (
            <MapLinkPanel key={chosenLink.id} t={t} graph={graph} link={chosenLink} onSelect={select}
              onEndRelation={props.onEndRelation} onClose={() => { setChosen(undefined) }}
            />
          ) : <MapOverview t={t} graph={graph} relation={relation} onRelation={setRelation} onSelect={select} />}
        </div>
      )}
    </div>
  )
}
