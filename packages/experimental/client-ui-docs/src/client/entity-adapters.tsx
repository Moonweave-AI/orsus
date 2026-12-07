/**
 * Polymorphic Tier 1/2/3 entity adapters (`doc`, `db`, `db-row`) and SidePeek body
 * for the Docs plugin, backed by live `ctx.workspaceStore` snapshots.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/client/entity-adapters
 */

import { useSyncExternalStore, type ReactNode } from 'react'
import {
  EntityEmbedShell,
  EntityHoverFrame,
  EntityRichText,
  type EntityStatusTone,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  EntityRegistryService,
  EntityRenderProps,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { PeekOwnerProps } from '@moonweaveai/orsus-client-ui-layout/client'
import type { Source, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { DocsT } from './locales.ts'
import type { DbCellValue, DbPropertyEntity, DbRowEntity, DbRowStatus, DocEntity, Person } from './types.ts'
import css from './Docs.module.css'

const MAX_EMBED_ROWS = 5
const MAX_EMBED_EXTRA_COLS = 3
const MAX_HOVER_COLS = 6
const MAX_EXCERPT_CHARS = 180

/** Options passed to {@link registerDocsEntityAdapters}. */
export interface DocsEntityAdapterDeps {
  readonly entityRegistry: EntityRegistryService
  readonly store: WorkspaceStore
  readonly peopleSource: Source<readonly Person[]>
  readonly t: DocsT
  readonly openDoc: (id: string, mode: 'peek' | 'main') => void
}

interface MiniColumn {
  readonly id: string
  readonly name: string
  readonly kind: 'title' | 'status' | 'owner' | 'date' | 'risk' | 'custom'
  readonly prop?: DbPropertyEntity
}

function listDocs(store: WorkspaceStore): readonly DocEntity[] {
  const view = store.view('doc')
  return view.items
}

function findDoc(store: WorkspaceStore, id: string): DocEntity | undefined {
  const view = store.view('doc')
  return view.byId.get(id) ?? view.items.find(item => item.id === id)
}

function findDbRow(store: WorkspaceStore, id: string): { readonly dbDoc: DocEntity; readonly row: DbRowEntity } | undefined {
  const colon = id.indexOf(':')
  if (colon > 0) {
    const dbId = id.slice(0, colon)
    const rowId = id.slice(colon + 1)
    const dbDoc = findDoc(store, dbId)
    const row = dbDoc?.db?.rows.find(candidate => candidate.id === rowId)
    if (dbDoc !== undefined && row !== undefined) return { dbDoc, row }
  }
  for (const doc of listDocs(store)) {
    const row = doc.db?.rows.find(candidate => candidate.id === id)
    if (row !== undefined) return { dbDoc: doc, row }
  }
  return undefined
}

function stripMarkdownExcerpt(body: string | undefined): string | undefined {
  if (body === undefined) return undefined
  const entityTokens: string[] = []
  const stash = (token: string): string => {
    const idx = entityTokens.push(token) - 1
    return `\u0000ENT${idx}\u0000`
  }
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[[^\]]*\]\((?:orsus|cantilune|dsh):\/\/[^)\s]+\)/gu, match => stash(match))
    .replace(/(?:orsus|cantilune|dsh):\/\/[^\s)\]}"'`,;]+/gu, match => stash(match))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\u0000ENT(\d+)\u0000/g, (_m, i: string) => entityTokens[Number(i)] ?? '')
  if (plain === '') return undefined
  if (plain.length <= MAX_EXCERPT_CHARS) return plain
  const clipped = plain.slice(0, MAX_EXCERPT_CHARS - 1)
  const openBracket = clipped.lastIndexOf('[')
  const closeParen = clipped.lastIndexOf(')')
  if (openBracket > closeParen && plain.slice(openBracket).includes('orsus://')) {
    const safeEnd = clipped.slice(0, openBracket).trimEnd()
    if (safeEnd.length > 0) return `${safeEnd}…`
  }
  return `${clipped}…`
}

function docStatusTone(status: DocEntity['status']): EntityStatusTone | undefined {
  switch (status) {
    case 'done': return 'success'
    case 'progress':
    case 'active': return 'info'
    case 'draft': return 'warning'
    case 'todo':
    case 'archived': return 'neutral'
    case undefined: return undefined
  }
}

function docStatusLabel(t: DocsT, status: DocEntity['status']): string | undefined {
  switch (status) {
    case 'todo': return t('prop.status.todo')
    case 'progress': return t('prop.status.progress')
    case 'done': return t('prop.status.done')
    case 'draft': return t('prop.status.draft')
    case 'active': return t('prop.status.active')
    case 'archived': return t('prop.status.archived')
    case undefined: return undefined
  }
}

function rowStatusTone(status: DbRowStatus): EntityStatusTone {
  switch (status) {
    case 'done': return 'success'
    case 'progress': return 'info'
    case 'review': return 'warning'
    case 'blocked': return 'danger'
    case 'todo': return 'neutral'
  }
}

function rowStatusLabel(t: DocsT, status: DbRowStatus): string {
  switch (status) {
    case 'todo': return t('db.status.todo')
    case 'progress': return t('db.status.progress')
    case 'review': return t('db.status.review')
    case 'blocked': return t('db.status.blocked')
    case 'done': return t('db.status.done')
  }
}

function rowRiskLabel(t: DocsT, risk: DbRowEntity['risk']): string {
  switch (risk) {
    case 'low': return t('db.risk.low')
    case 'medium': return t('db.risk.medium')
    case 'high': return t('db.risk.high')
  }
}

function personNameOf(people: readonly Person[], id: string | undefined): string | undefined {
  if (id === undefined || id === '') return undefined
  return people.find(person => person.id === id)?.name ?? id
}

function resolveDbColumns(doc: DocEntity, t: DocsT): readonly MiniColumn[] {
  const schema = doc.db?.schema ?? []
  const visible = schema.filter(col => col.show)
  const extras: MiniColumn[] = []
  for (const col of visible) {
    if (col.id === 'title' || col.id === 'name') continue
    if (extras.length >= MAX_EMBED_EXTRA_COLS) break
    if (col.id === 'status' || col.type === 'status') {
      extras.push({ id: col.id, name: col.name, kind: 'status', prop: col })
    } else if (col.id === 'owner') {
      extras.push({ id: col.id, name: col.name, kind: 'owner', prop: col })
    } else if (col.id === 'date') {
      extras.push({ id: col.id, name: col.name, kind: 'date', prop: col })
    } else if (col.id === 'risk') {
      extras.push({ id: col.id, name: col.name, kind: 'risk', prop: col })
    } else {
      extras.push({ id: col.id, name: col.name, kind: 'custom', prop: col })
    }
  }
  if (extras.length === 0) {
    extras.push(
      { id: 'status', name: t('db.col.status'), kind: 'status' },
      { id: 'owner', name: t('db.col.owner'), kind: 'owner' },
      { id: 'date', name: t('db.col.date'), kind: 'date' },
    )
  }
  const titleProp = schema.find(col => col.id === 'title' || col.id === 'name')
  return [{ id: 'title', name: titleProp?.name ?? t('db.col.name'), kind: 'title' }, ...extras]
}

function formatCustomCell(value: DbCellValue | undefined, t: DocsT): string {
  if (value === undefined) return ''
  if (typeof value === 'boolean') return value ? t('db.checkboxTrue') : t('db.checkboxFalse')
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

function readDocData(data: unknown): DocEntity | undefined {
  if (data === null || typeof data !== 'object') return undefined
  if (!('id' in data) || !('title' in data) || !('kind' in data)) return undefined
  return data as DocEntity
}

function docIconName(doc: DocEntity): string {
  if (doc.kind === 'db') return 'db'
  if (doc.kind === 'folder') return 'folder'
  return 'doc'
}

function buildDocSnapshot(
  doc: DocEntity,
  docs: readonly DocEntity[],
  people: readonly Person[],
  t: DocsT,
): EntitySnapshot {
  const icon = docIconName(doc)
  const title = doc.title.trim() || t('title.untitled')
  if (doc.trashed === true) {
    return { status: 'deleted', kind: 'doc', id: doc.id, title, icon, data: doc }
  }
  const parent = doc.parent === null ? undefined : docs.find(item => item.id === doc.parent)
  const owner = personNameOf(people, doc.owner ?? doc.by)
  const subtitleParts = [parent?.title, owner].filter((part): part is string => part !== undefined && part !== '')
  const badge = doc.kind === 'db'
    ? t('db.rowCount', { count: doc.db?.rows.length ?? 0 })
    : docStatusLabel(t, doc.status)
  const statusTone = doc.kind === 'db' ? undefined : docStatusTone(doc.status)
  const excerpt = stripMarkdownExcerpt(doc.body)
  return {
    status: 'ready',
    kind: 'doc',
    id: doc.id,
    title,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(' · ') } : {}),
    ...(badge === undefined ? {} : { badge }),
    ...(statusTone === undefined ? {} : { statusTone }),
    ...(excerpt === undefined ? {} : { excerpt }),
    icon,
    data: doc,
  }
}

function buildDbSnapshot(doc: DocEntity, t: DocsT): EntitySnapshot {
  const title = doc.title.trim() || t('title.untitled')
  if (doc.trashed === true) {
    return { status: 'deleted', kind: 'db', id: doc.id, title, icon: 'db', data: doc }
  }
  const rows = doc.db?.rows ?? []
  const visibleCols = (doc.db?.schema ?? []).filter(col => col.show).map(col => col.name)
  const subtitle = visibleCols.length > 0 ? visibleCols.slice(0, 4).join(' · ') : undefined
  return {
    status: 'ready',
    kind: 'db',
    id: doc.id,
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    badge: t('db.rowCount', { count: rows.length }),
    icon: 'db',
    data: doc,
  }
}

function buildDbRowSnapshot(
  dbDoc: DocEntity,
  row: DbRowEntity,
  people: readonly Person[],
  id: string,
  t: DocsT,
): EntitySnapshot {
  const title = row.title.trim() || t('title.untitled')
  if (dbDoc.trashed === true) {
    return { status: 'deleted', kind: 'db-row', id, title, icon: 'db', data: { dbId: dbDoc.id, row } }
  }
  const owner = personNameOf(people, row.owner)
  const subtitleParts = [dbDoc.title.trim() || t('title.untitled'), owner, row.date].filter(
    (part): part is string => part !== undefined && part !== '',
  )
  return {
    status: 'ready',
    kind: 'db-row',
    id,
    title,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(' · ') } : {}),
    badge: rowStatusLabel(t, row.status),
    statusTone: rowStatusTone(row.status),
    ...(row.note !== undefined && row.note.trim() !== '' ? { excerpt: row.note.trim() } : {}),
    icon: 'db',
    data: { dbId: dbDoc.id, row },
  }
}

function renderDocHover(props: EntityRenderProps, t: DocsT): ReactNode {
  const { snapshot } = props
  return (
    <EntityHoverFrame
      kind={snapshot.icon ?? 'doc'}
      title={snapshot.title}
      subtitle={snapshot.subtitle}
      badge={snapshot.badge}
      statusTone={snapshot.status === 'deleted' ? undefined : snapshot.statusTone}
    >
      {snapshot.excerpt !== undefined && snapshot.excerpt !== ''
        ? <p className={css.entityExcerpt}><EntityRichText text={snapshot.excerpt} interactive={false} /></p>
        : <span className={css.entityMuted}>{t('embed.emptyDoc')}</span>}
    </EntityHoverFrame>
  )
}

function renderDbRowHover(props: EntityRenderProps): ReactNode {
  const { snapshot } = props
  return (
    <EntityHoverFrame
      kind={snapshot.icon ?? 'db'}
      title={snapshot.title}
      subtitle={snapshot.subtitle}
      badge={snapshot.badge}
      statusTone={snapshot.status === 'deleted' ? undefined : snapshot.statusTone}
    >
      {snapshot.excerpt !== undefined && snapshot.excerpt !== '' ? (
        <p className={css.entityExcerpt}><EntityRichText text={snapshot.excerpt} interactive={false} /></p>
      ) : null}
    </EntityHoverFrame>
  )
}

function renderDocEmbed(props: EntityRenderProps, t: DocsT): ReactNode {
  const { snapshot, open } = props
  const isDeleted = snapshot.status === 'deleted'
  return (
    <EntityEmbedShell
      kind={snapshot.icon ?? 'doc'}
      title={snapshot.title}
      subtitle={snapshot.subtitle}
      badge={snapshot.badge}
      statusTone={isDeleted ? undefined : snapshot.statusTone}
      deleted={isDeleted}
      actions={isDeleted ? undefined : (
        <button
          type="button"
          className={css.entityOpenBtn}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
          }}
        >
          {t('embed.openDoc')}
        </button>
      )}
      onOpen={(event) => {
        event.preventDefault()
        open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
      }}
    >
      {snapshot.excerpt !== undefined && snapshot.excerpt !== ''
        ? <p className={css.entityExcerpt}><EntityRichText text={snapshot.excerpt} interactive={false} /></p>
        : <span className={css.entityMuted}>{t('embed.emptyDoc')}</span>}
    </EntityEmbedShell>
  )
}

function renderDbHover(props: EntityRenderProps, t: DocsT): ReactNode {
  const { snapshot } = props
  const doc = readDocData(snapshot.data)
  const rows = doc?.db?.rows ?? []
  const columns = doc !== undefined ? resolveDbColumns(doc, t) : []
  const allVisible = (doc?.db?.schema ?? []).filter(col => col.show)
  const colNames = allVisible.length > 0
    ? allVisible.slice(0, MAX_HOVER_COLS).map(col => col.name)
    : columns.slice(0, MAX_HOVER_COLS).map(col => col.name)
  return (
    <EntityHoverFrame
      kind="db"
      title={snapshot.title}
      badge={t('db.rowCount', { count: rows.length })}
      subtitle={t('embed.columns')}
    >
      <div className={css.entityColPills}>
        {colNames.map(name => (
          <span key={name} className={css.entityColPill}>{name}</span>
        ))}
      </div>
    </EntityHoverFrame>
  )
}

function renderDbEmbed(
  props: EntityRenderProps,
  people: readonly Person[],
  t: DocsT,
  openDoc: (id: string, mode: 'peek' | 'main') => void,
): ReactNode {
  const { snapshot, open } = props
  const doc = readDocData(snapshot.data)
  const isDeleted = snapshot.status === 'deleted'
  const rows = doc?.db?.rows ?? []
  const cols = doc !== undefined ? resolveDbColumns(doc, t) : []
  const shown = rows.slice(0, MAX_EMBED_ROWS)
  const remaining = Math.max(0, rows.length - shown.length)
  const gridTemplateColumns = cols.length <= 1
    ? '1fr'
    : `1.5fr ${cols.slice(1).map(() => '1fr').join(' ')}`

  const renderCell = (row: DbRowEntity, col: MiniColumn): ReactNode => {
    switch (col.kind) {
      case 'title':
        return <span className={`${css.entityMiniCell} ${css.entityMiniTitle}`}>{row.title || t('title.untitled')}</span>
      case 'status': {
        const tone = rowStatusTone(row.status)
        return (
          <span className={`${css.entityMiniCell} ${css.entityMiniStatus}`}>
            <span className={`${css.entityMiniDot} ${css[`entityMiniDot_${tone}`]}`} aria-hidden="true" />
            <span>{rowStatusLabel(t, row.status)}</span>
          </span>
        )
      }
      case 'owner':
        return <span className={css.entityMiniCell}>{personNameOf(people, row.owner) ?? ''}</span>
      case 'date':
        return <span className={css.entityMiniCell}>{row.date}</span>
      case 'risk':
        return <span className={css.entityMiniCell}>{rowRiskLabel(t, row.risk)}</span>
      case 'custom':
        return <span className={css.entityMiniCell}>{formatCustomCell(row.values?.[col.id], t)}</span>
    }
  }

  return (
    <EntityEmbedShell
      kind="db"
      title={snapshot.title}
      badge={t('db.rowCount', { count: rows.length })}
      deleted={isDeleted}
      actions={isDeleted ? undefined : (
        <button
          type="button"
          className={css.entityOpenBtn}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
          }}
        >
          {t('embed.openDoc')}
        </button>
      )}
      onOpen={(event) => {
        event.preventDefault()
        open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
      }}
    >
      {shown.length === 0 ? (
        <span className={css.entityMuted}>{t('db.noRowsTitle')}</span>
      ) : (
        <div className={css.entityMiniTable} role="table" aria-label={snapshot.title}>
          <div className={css.entityMiniHead} role="row" style={{ gridTemplateColumns }}>
            {cols.map(col => (
              <span key={col.id} role="columnheader" className={css.entityMiniCell}>{col.name}</span>
            ))}
          </div>
          {shown.map(row => (
            <button
              key={row.id}
              type="button"
              role="row"
              className={css.entityMiniRow}
              style={{ gridTemplateColumns }}
              onClick={(event) => {
                event.preventDefault()
                const mode = event.metaKey || event.ctrlKey ? 'main' : 'peek'
                if (row.rowPageId !== undefined && row.rowPageId !== '') {
                  openDoc(row.rowPageId, mode)
                } else {
                  open(mode)
                }
              }}
            >
              {cols.map(col => (
                <span key={col.id} role="cell" className={css.entityMiniCell}>{renderCell(row, col)}</span>
              ))}
            </button>
          ))}
          {remaining > 0 && (
            <button
              type="button"
              className={css.entityMiniMore}
              onClick={(event) => {
                event.preventDefault()
                open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
              }}
            >
              {t('embed.moreRows', { count: remaining })}
            </button>
          )}
        </div>
      )}
    </EntityEmbedShell>
  )
}

/**
 * Register `'doc'`, `'db'`, and `'db-row'` polymorphic entity adapters on `ctx.entityRegistry`.
 * @param deps - registry, workspace store, people source, translator, and doc opener.
 * @returns disposer unregistering all three adapters.
 */
export function registerDocsEntityAdapters({
  entityRegistry, store, peopleSource, t, openDoc,
}: DocsEntityAdapterDeps): () => void {
  const disposeDoc = entityRegistry.register({
    kind: 'doc',
    peek(id) {
      const doc = findDoc(store, id)
      return doc === undefined ? undefined : buildDocSnapshot(doc, listDocs(store), peopleSource.getSnapshot(), t)
    },
    async fetchBatch(ids) {
      const result = new Map<string, EntitySnapshot>()
      const docs = listDocs(store)
      const people = peopleSource.getSnapshot()
      await Promise.all(ids.map(async (id) => {
        const existing = findDoc(store, id)
        if (existing !== undefined && existing.body !== undefined) {
          result.set(id, buildDocSnapshot(existing, docs, people, t))
          return
        }
        try {
          if (typeof store.read === 'function') {
            const fetched = await store.read('doc', id)
            if (fetched.ok && fetched.value !== null) {
              result.set(id, buildDocSnapshot(fetched.value, docs, people, t))
              return
            }
          }
        } catch (_fetchErr: unknown) {
          // Fall back to list metadata when fetching the doc body fails.
        }
        if (existing !== undefined) result.set(id, buildDocSnapshot(existing, docs, people, t))
      }))
      return result
    },
    subscribe(listener) {
      const stopStore = store.subscribe(listener)
      const stopPeople = peopleSource.subscribe(listener)
      return () => { stopStore(); stopPeople() }
    },
    search(query, limit): readonly EntitySearchCandidate[] {
      const needle = query.trim().toLowerCase()
      const docs = listDocs(store)
      const people = peopleSource.getSnapshot()
      return docs
        .filter(doc => doc.trashed !== true && doc.kind !== 'db' && (
          needle === ''
          || doc.title.toLowerCase().includes(needle)
          || doc.id.toLowerCase().includes(needle)
        ))
        .slice(0, limit)
        .map((doc) => {
          const snap = buildDocSnapshot(doc, docs, people, t)
          return {
            kind: 'doc',
            id: doc.id,
            title: snap.title,
            ...(snap.subtitle === undefined ? {} : { subtitle: snap.subtitle }),
            ...(snap.badge === undefined ? {} : { badge: snap.badge }),
            icon: snap.icon,
          }
        })
    },
    open(ref, mode) {
      openDoc(ref.id, mode)
    },
    renderHover(props) {
      return renderDocHover(props, t)
    },
    renderEmbed(props) {
      return renderDocEmbed(props, t)
    },
  })

  const disposeDb = entityRegistry.register({
    kind: 'db',
    peek(id) {
      const doc = findDoc(store, id)
      return doc === undefined ? undefined : buildDbSnapshot(doc, t)
    },
    subscribe(listener) {
      return store.subscribe(listener)
    },
    search(query, limit): readonly EntitySearchCandidate[] {
      const needle = query.trim().toLowerCase()
      return listDocs(store)
        .filter(doc => doc.trashed !== true && doc.kind === 'db' && (
          needle === ''
          || doc.title.toLowerCase().includes(needle)
          || doc.id.toLowerCase().includes(needle)
        ))
        .slice(0, limit)
        .map((doc) => {
          const snap = buildDbSnapshot(doc, t)
          return {
            kind: 'db',
            id: doc.id,
            title: snap.title,
            ...(snap.subtitle === undefined ? {} : { subtitle: snap.subtitle }),
            ...(snap.badge === undefined ? {} : { badge: snap.badge }),
            icon: 'db',
          }
        })
    },
    open(ref, mode) {
      openDoc(ref.id, mode)
    },
    renderHover(props) {
      return renderDbHover(props, t)
    },
    renderEmbed(props) {
      return renderDbEmbed(props, peopleSource.getSnapshot(), t, openDoc)
    },
  })

  const disposeDbRow = entityRegistry.register({
    kind: 'db-row',
    peek(id) {
      const found = findDbRow(store, id)
      if (found === undefined) return undefined
      return buildDbRowSnapshot(found.dbDoc, found.row, peopleSource.getSnapshot(), id, t)
    },
    subscribe(listener) {
      const stopStore = store.subscribe(listener)
      const stopPeople = peopleSource.subscribe(listener)
      return () => { stopStore(); stopPeople() }
    },
    search(query, limit): readonly EntitySearchCandidate[] {
      const needle = query.trim().toLowerCase()
      const out: EntitySearchCandidate[] = []
      const people = peopleSource.getSnapshot()
      for (const doc of listDocs(store)) {
        if (doc.trashed === true || doc.db === undefined) continue
        for (const row of doc.db.rows) {
          if (needle !== '' && !row.title.toLowerCase().includes(needle) && !row.id.toLowerCase().includes(needle)) continue
          const snap = buildDbRowSnapshot(doc, row, people, row.id, t)
          out.push({
            kind: 'db-row',
            id: row.id,
            title: snap.title,
            ...(snap.subtitle === undefined ? {} : { subtitle: snap.subtitle }),
            ...(snap.badge === undefined ? {} : { badge: snap.badge }),
            icon: 'db',
          })
          if (out.length >= limit) return out
        }
      }
      return out
    },
    open(ref, mode) {
      const found = findDbRow(store, ref.id)
      if (found === undefined) return
      const targetId = found.row.rowPageId !== undefined && found.row.rowPageId !== ''
        ? found.row.rowPageId
        : found.dbDoc.id
      openDoc(targetId, mode)
    },
    renderHover(props) {
      return renderDbRowHover(props)
    },
  })

  return () => {
    disposeDbRow()
    disposeDb()
    disposeDoc()
  }
}

/** Props injected into {@link DocPeekBody}. */
export interface DocPeekBodyProps extends PeekOwnerProps {
  readonly store: WorkspaceStore
  readonly peopleSource: Source<readonly Person[]>
  readonly t: DocsT
  readonly openFullPage: (id: string) => void
}

/**
 * Lightweight SidePeek body previewing a Space doc or database from `ctx.workspaceStore`.
 * @param props - peek id, store, people source, translator, and full-page opener.
 * @returns live doc preview content for the `shell.peek` slot.
 */
export function DocPeekBody({ id, store, peopleSource, t, openFullPage }: DocPeekBodyProps): ReactNode {
  const docsView = useSyncExternalStore(
    listener => store.subscribe(listener),
    () => store.view('doc'),
  )
  const people = useSyncExternalStore(
    listener => peopleSource.subscribe(listener),
    () => peopleSource.getSnapshot(),
  )
  const doc = docsView.byId.get(id) ?? docsView.items.find(item => String(item.id) === String(id))
  if (doc === undefined) {
    return <div className={css.entityPeekBody}><span className={css.entityMuted}>{t('reason.doc.not-found')}</span></div>
  }
  const title = doc.title.trim() || t('title.untitled')
  const owner = personNameOf(people, doc.owner ?? doc.by)
  const statusLabel = docStatusLabel(t, doc.status)
  const excerpt = stripMarkdownExcerpt(doc.body)
  return (
    <div className={css.entityPeekBody}>
      <h2 className={css.entityPeekTitle}>{title}</h2>
      <div className={css.entityPeekMeta}>
        {statusLabel !== undefined && <span className={css.entityColPill}>{statusLabel}</span>}
        {owner !== undefined && <span>{owner}</span>}
        {doc.kind === 'db' && <span>{t('db.rowCount', { count: doc.db?.rows.length ?? 0 })}</span>}
      </div>
      {doc.kind === 'db'
        ? renderDbEmbed({ ref: { kind: 'db', id: doc.id }, snapshot: buildDbSnapshot(doc, t), open: () => { openFullPage(doc.id) } }, people, t, (targetId) => { openFullPage(targetId) })
        : (
          <div className={css.entityPeekContent}>
            {excerpt !== undefined
              ? <EntityRichText text={excerpt} />
              : <span className={css.entityMuted}>{t('embed.emptyDoc')}</span>}
          </div>
        )}
    </div>
  )
}
