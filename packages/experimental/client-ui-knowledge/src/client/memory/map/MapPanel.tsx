/** Panel beside the Memory map: an overview, or the selected name, memory or relation with its actions. */
import { useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { Button, IconButton, IconTile, QuietArea, hueStyle } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerFact } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import { formatMemoryDate } from '../page/data.ts'
import { mapKindMeta, type MapGraph, type MapLink, type MapNode } from './graph.ts'
import css from './MemoryMap.module.css'

/** Changes and jumps the map offers; every one runs on the memory service. */
export interface MapActions {
  readonly onCorrect: (factId: string, statement: string, tags: readonly string[]) => Promise<boolean>
  readonly onForget: (factId: string) => void
  readonly onEndRelation: (edgeId: string) => void
  readonly onAsk: (question: string) => void
  readonly onOpenFact: (factId: string) => void
  readonly onOpenName: (nodeId: string) => void
  readonly onOpenSource?: ((sessionId: string, seq: number) => void) | undefined
}

const MOST_LINKED = 6
const LISTED = 12

const dayOf = (t: KnowledgeTranslate, ms: number): string => formatMemoryDate(t, new Date(ms).toISOString())

function NodeRow({ node, before, after, onSelect }: {
  readonly node: MapNode
  readonly before?: string | undefined
  readonly after?: string | undefined
  readonly onSelect: (id: string) => void
}): ReactElement {
  return (
    <li>
      <button type="button" className={css.row} style={hueStyle(mapKindMeta(node.kind).hue)} onClick={() => { onSelect(node.id) }}>
        <span className={css.dot}><MemoryIcon name={node.icon} size={12} /></span>
        <span className={css.rowText}>
          {before !== undefined && <span className={css.quiet}>{before}</span>}
          <span className={css.rowTitle}>{node.title}</span>
        </span>
        {after !== undefined && <span className={css.quiet}>{after}</span>}
      </button>
    </li>
  )
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactElement {
  return (
    <section className={css.section}>
      <h4>{title}</h4>
      {children}
    </section>
  )
}

function Rows({ t, rows }: { readonly t: KnowledgeTranslate; readonly rows: readonly ReactElement[] }): ReactElement {
  const [all, setAll] = useState(false)
  return (
    <>
      <ul className={css.rows}>{all ? rows : rows.slice(0, LISTED)}</ul>
      {!all && rows.length > LISTED && (
        <Button size="sm" variant="ghost" onClick={() => { setAll(true) }}>
          {t('memory.map.moreRows', { count: rows.length - LISTED })}
        </Button>
      )}
    </>
  )
}

/**
 * What the map holds: relation words to highlight and the most linked names.
 * @param props - graph, highlighted relation and callbacks.
 * @returns panel content.
 */
export function MapOverview({ t, graph, relation, onRelation, onSelect }: {
  readonly t: KnowledgeTranslate
  readonly graph: MapGraph
  readonly relation: string | undefined
  readonly onRelation: (name: string | undefined) => void
  readonly onSelect: (id: string) => void
}): ReactElement {
  const [all, setAll] = useState(false)
  const relations = all ? graph.relations : graph.relations.slice(0, LISTED)
  const linked = graph.nodes.filter(node => node.kind !== 'memory' && node.degree > 0)
    .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title)).slice(0, MOST_LINKED)
  return (
    <aside className={css.panel} aria-label={t('memory.map.overview')} data-map-overview="">
      <Section title={t('memory.map.relations')}>
        {graph.relations.length === 0
          ? <p className={css.quiet}>{t('memory.map.noRelations')}</p>
          : (
            <div className={css.relations}>
              {relations.map(entry => (
                <button key={entry.name} type="button" className={css.relation} aria-pressed={relation === entry.name}
                  onClick={() => { onRelation(relation === entry.name ? undefined : entry.name) }}
                >
                  {entry.name}<span className={css.quiet}>{entry.count}</span>
                </button>
              ))}
              {relations.length < graph.relations.length && (
                <Button size="sm" variant="ghost" onClick={() => { setAll(true) }}>
                  {t('memory.map.moreRows', { count: graph.relations.length - relations.length })}
                </Button>
              )}
            </div>
          )}
      </Section>
      {linked.length > 0 && (
        <Section title={t('memory.map.mostLinked')}>
          <ul className={css.rows}>
            {linked.map(node => <NodeRow key={node.id} node={node} onSelect={onSelect} after={String(node.degree)} />)}
          </ul>
        </Section>
      )}
      <p className={css.hint}>{t('memory.map.hint')}</p>
    </aside>
  )
}

/** Props for {@link MapNodePanel}. */
export interface MapNodePanelProps extends MapActions {
  readonly t: KnowledgeTranslate
  readonly graph: MapGraph
  readonly node: MapNode
  readonly fact?: MemoryExplorerFact | undefined
  /** Earlier statement that the memory replaced. */
  readonly replaced?: string | undefined
  readonly focused: boolean
  readonly onFocusNode: (id: string) => void
  readonly onSelect: (id: string) => void
  readonly onClose: () => void
}

/**
 * A selected name with its relations and memories, or a selected memory with its source and actions.
 * @param props - the node, its memory, and callbacks.
 * @returns panel content.
 */
export function MapNodePanel(props: MapNodePanelProps): ReactElement {
  const { t, graph, node, fact, onSelect } = props
  const [draft, setDraft] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const meta = mapKindMeta(node.kind)
  const links = graph.linksOf.get(node.id) ?? []
  const other = (link: MapLink): MapNode | undefined => graph.nodeById.get(link.source === node.id ? link.target : link.source)
  const relationRows = (list: readonly MapLink[]): ReactElement[] => list.flatMap((link) => {
    const to = other(link)
    if (to === undefined || link.relation === undefined) return []
    return [<NodeRow key={link.id} node={to} onSelect={onSelect}
      before={link.source === node.id ? link.relation : `← ${link.relation}`}
      after={link.untilMs === undefined ? undefined : t('memory.map.until', { date: dayOf(t, link.untilMs) })}
    />]
  })
  const current = relationRows(links.filter(link => link.untilMs === undefined))
  const ended = relationRows(links.filter(link => link.untilMs !== undefined))
  // Also those the map reaches through a relation instead of a line of their own.
  const mentions = graph.nodes.filter(entry => node.factIds.includes(entry.id) || entry.factIds.includes(node.id))
    .sort((a, b) => b.changedMs - a.changedMs)

  const save = async (): Promise<void> => {
    if (fact === undefined || draft === undefined || draft.trim() === '') return
    setBusy(true)
    const stored = await props.onCorrect(fact.id, draft.trim(), fact.tags ?? [])
    setBusy(false)
    if (stored) props.onClose()
  }

  return (
    <aside className={css.panel} aria-label={node.title} data-map-detail="">
      <header className={css.head}>
        <IconTile icon={<MemoryIcon name={node.icon} size={20} />} hue={meta.hue} size={36} variant="tint" />
        <div className={css.headText}>
          {fact === undefined && <h3>{node.title}</h3>}
          <span className={css.quiet}>
            {t(meta.one)}{node.changedMs > 0 && ` · ${dayOf(t, node.changedMs)}`}
          </span>
        </div>
        {fact === undefined && (
          <IconButton icon={memoryGlyph('pencil')} label={t('memory.map.edit')} onClick={() => { props.onOpenName(node.id) }} />
        )}
        <IconButton icon={memoryGlyph('x')} label={t('memory.map.close')} onClick={props.onClose} />
      </header>

      {draft !== undefined
        ? <QuietArea label={t('memory.map.correct')} value={draft} onChange={setDraft} autoFocus />
        : node.text !== '' && <p className={css.statement} data-memory={fact === undefined ? undefined : ''}>{node.text}</p>}
      {props.replaced !== undefined && (
        <p className={css.replaced}><s>{props.replaced}</s></p>
      )}

      {fact !== undefined && (
        <ul className={css.rows}>
          {fact.sourceTitle !== undefined && (
            <li>
              <button type="button" className={css.row} disabled={props.onOpenSource === undefined}
                onClick={() => { props.onOpenSource?.(fact.sourceSessionId, fact.sourceSeq) }}
              >
                <MemoryIcon name="message-square" size={16} /><span className={css.rowTitle}>{fact.sourceTitle}</span>
              </button>
            </li>
          )}
          <li>
            <button type="button" className={css.row} onClick={() => { props.onOpenFact(fact.id) }}>
              <MemoryIcon name="history" size={16} /><span className={css.rowTitle}>{t('memory.map.details')}</span>
            </button>
          </li>
        </ul>
      )}

      {current.length > 0 && <Section title={t('memory.map.relations')}><Rows t={t} rows={current} /></Section>}
      {mentions.length > 0 && (
        <Section title={t(fact === undefined ? 'memory.map.kinds.memory' : 'memory.map.names')}>
          <Rows t={t} rows={mentions.map(entry => <NodeRow key={entry.id} node={entry} onSelect={onSelect} />)} />
        </Section>
      )}
      {ended.length > 0 && <Section title={t('memory.map.earlier')}><Rows t={t} rows={ended} /></Section>}

      <footer className={css.actions}>
        {fact === undefined ? (
          <>
            {!props.focused && (
              <Button size="sm" variant="primary" onClick={() => { props.onFocusNode(node.id) }}>{t('memory.map.onlyThis')}</Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => { props.onAsk(t('memory.map.askName', { name: node.title })) }}>
              {t('memory.map.askAboutIt')}
            </Button>
          </>
        ) : draft !== undefined ? (
          <>
            <Button size="sm" variant="primary" disabled={busy || draft.trim() === ''} onClick={() => { void save() }}>
              {t('memory.map.save')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setDraft(undefined) }}>{t('memory.page.cancel')}</Button>
          </>
        ) : confirming ? (
          <>
            <Button size="sm" variant="danger-solid" onClick={() => { props.onForget(fact.id); props.onClose() }}>
              {t('memory.map.confirmForget')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setConfirming(false) }}>{t('memory.page.cancel')}</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="primary" onClick={() => { setDraft(fact.statement) }}>{t('memory.map.correct')}</Button>
            <Button size="sm" variant="secondary" onClick={() => { props.onAsk(fact.statement) }}>{t('memory.map.askAboutIt')}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setConfirming(true) }}>{t('memory.map.forget')}</Button>
          </>
        )}
      </footer>
    </aside>
  )
}

/**
 * A selected relation: both ends, since when it holds, the memory it came from, and a way to end it.
 * @param props - the relation and callbacks.
 * @returns panel content.
 */
export function MapLinkPanel({ t, graph, link, onSelect, onClose, onEndRelation }: Pick<MapActions, 'onEndRelation'> & {
  readonly t: KnowledgeTranslate
  readonly graph: MapGraph
  readonly link: MapLink
  readonly onSelect: (id: string) => void
  readonly onClose: () => void
}): ReactElement {
  const [confirming, setConfirming] = useState(false)
  const [from, to, learned] = [graph.nodeById.get(link.source), graph.nodeById.get(link.target),
    link.factId === undefined ? undefined : graph.nodeById.get(link.factId)]
  const edgeId = link.edgeId
  return (
    <aside className={css.panel} aria-label={link.relation} data-map-detail="">
      <header className={css.head}>
        <div className={css.headText}>
          <h3>{link.relation}</h3>
          {link.fromMs > 0 && <span className={css.quiet}>{t('memory.map.since', { date: dayOf(t, link.fromMs) })}</span>}
        </div>
        <IconButton icon={memoryGlyph('x')} label={t('memory.map.close')} onClick={onClose} />
      </header>
      <ul className={css.rows}>
        {from !== undefined && <NodeRow node={from} onSelect={onSelect} />}
        {to !== undefined && <NodeRow node={to} before="→" onSelect={onSelect} />}
      </ul>
      {learned !== undefined && (
        <Section title={t('memory.map.learnedFrom')}>
          <ul className={css.rows}><NodeRow node={learned} onSelect={onSelect} /></ul>
        </Section>
      )}
      {edgeId !== undefined && link.untilMs === undefined && (
        <footer className={css.actions}>
          {confirming ? (
            <>
              <Button size="sm" variant="danger-solid" onClick={() => { onEndRelation(edgeId); onClose() }}>
                {t('memory.map.confirmEnd')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setConfirming(false) }}>{t('memory.page.cancel')}</Button>
            </>
          ) : <Button size="sm" variant="secondary" onClick={() => { setConfirming(true) }}>{t('memory.map.endRelation')}</Button>}
        </footer>
      )}
    </aside>
  )
}
