/**
 * Polymorphic Tier 1/2/3 entity adapters (`file`, `folder`) for the Files plugin,
 * backed by live `ctx.workspaceStore` snapshots and cached text bodies.
 * @module @moonweaveai/orsus-experimental-client-ui-files/client/entity-adapters
 */

import { useEffect, type ReactNode } from 'react'
import {
  EntityEmbedShell,
  EntityHoverFrame,
  EntityPillShell,
  FileTypeIcon,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  EntityRegistryService,
  EntityRenderProps,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { Button, Skeleton } from './kit.ts'
import { k } from './cx.ts'
import { fmtSize, fuzzy, pathStr, type FNode } from './data.ts'
import type { Translate } from './runtime.tsx'
import { cachedBodyOf, ensureBody, getFs, requestOpenEntity, subscribeFs } from './store.ts'

const HOVER_PREVIEW_LINES = 6
const EMBED_PREVIEW_LINES = 10
const MAX_SNIPPET_CHARS = 360
const MAX_FOLDER_CHILDREN_PREVIEW = 6

/** Dependencies required to register Files polymorphic entity adapters. */
export interface FilesEntityAdapterDeps {
  readonly entityRegistry: EntityRegistryService
  readonly ws: WorkspaceStore
  readonly t: Translate
  readonly openFilesPage: () => void
  /** Optional mode-aware file opener routing `'peek'` clicks to SidePeek when available. */
  readonly openFile?: ((id: string, mode: 'peek' | 'main') => void) | undefined
}

interface FileSnapshotData {
  readonly node: FNode
  readonly path: string
  readonly sizeLabel: string
  readonly body: string | undefined
}

interface FolderSnapshotData {
  readonly node: FNode
  readonly path: string
  readonly childNames: readonly string[]
}

function allNodes(ws: WorkspaceStore): FNode[] {
  const view = ws.view('file') as { readonly items?: readonly FNode[] } | undefined
  return [...(view?.items ?? [])]
}

function findNode(items: FNode[], id: string, expectedFolder: boolean): FNode | undefined {
  const clean = id.replace(/^\/+|\/+$/g, '')
  const direct = items.find(item => item.id === id)
  if (direct !== undefined && (direct.kind === 'folder') === expectedFolder) return direct
  const byPath = items.find(item => (item.kind === 'folder') === expectedFolder && pathStr(items, item.id) === clean)
  if (byPath !== undefined) return byPath
  if (direct !== undefined) return direct
  return items.find(item => pathStr(items, item.id) === clean)
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : ''
}

function fileBadgeOf(node: FNode): string | undefined {
  const ext = extensionOf(node.name)
  const size = fmtSize(node.size)
  const parts = [ext, size].filter(part => part !== '')
  return parts.length > 0 ? parts.join(' · ') : undefined
}

function bodySnippet(body: string | undefined, maxLines: number): string | undefined {
  if (body === undefined) return undefined
  const normalized = body.replace(/\r\n/g, '\n').trimEnd()
  if (normalized.trim() === '') return undefined
  const lines = normalized.split('\n').slice(0, maxLines).join('\n')
  return lines.length > MAX_SNIPPET_CHARS ? `${lines.slice(0, MAX_SNIPPET_CHARS - 1)}…` : lines
}

function readFileData(data: unknown): FileSnapshotData | undefined {
  if (data === null || typeof data !== 'object') return undefined
  if (!('node' in data) || !('path' in data) || !('sizeLabel' in data)) return undefined
  return data as FileSnapshotData
}

function readFolderData(data: unknown): FolderSnapshotData | undefined {
  if (data === null || typeof data !== 'object') return undefined
  if (!('node' in data) || !('path' in data) || !('childNames' in data)) return undefined
  return data as FolderSnapshotData
}

function buildFileSnapshot(items: FNode[], node: FNode): EntitySnapshot {
  const path = pathStr(items, node.id) || node.name
  const body = node.body ?? cachedBodyOf(node.id)
  const sizeLabel = fmtSize(node.size)
  const badge = fileBadgeOf(node)
  const excerpt = bodySnippet(body, HOVER_PREVIEW_LINES)
  const data: FileSnapshotData = { node, path, sizeLabel, body }
  if (node.trashed === true) {
    return {
      status: 'deleted',
      kind: 'file',
      id: node.id,
      title: node.name,
      subtitle: path,
      ...(badge === undefined ? {} : { badge }),
      icon: 'file',
      data,
    }
  }
  return {
    status: 'ready',
    kind: 'file',
    id: node.id,
    title: node.name,
    subtitle: path,
    ...(badge === undefined ? {} : { badge }),
    ...(excerpt === undefined ? {} : { excerpt }),
    icon: 'file',
    data,
  }
}

function buildFolderSnapshot(items: FNode[], node: FNode, t: Translate): EntitySnapshot {
  const path = pathStr(items, node.id) || node.name
  const children = items.filter(item => !item.trashed && item.parent === node.id)
  const badge = t('items', { length: children.length })
  const data: FolderSnapshotData = {
    node,
    path,
    childNames: children.slice(0, MAX_FOLDER_CHILDREN_PREVIEW).map(child => child.name),
  }
  if (node.trashed === true) {
    return {
      status: 'deleted',
      kind: 'folder',
      id: node.id,
      title: node.name,
      subtitle: path,
      badge,
      icon: 'folder',
      data,
    }
  }
  return {
    status: 'ready',
    kind: 'folder',
    id: node.id,
    title: node.name,
    subtitle: path,
    badge,
    icon: 'folder',
    data,
  }
}

function LazyFileBody({ node, body, maxLines, emptyLabel, embed = false }: {
  readonly node: FNode | undefined
  readonly body: string | undefined
  readonly maxLines: number
  readonly emptyLabel: string
  readonly embed?: boolean
}): ReactNode {
  const canLoadText = node !== undefined && node.kind !== 'folder' && node.kind !== 'image' && node.size > 0
  useEffect(() => {
    if (!canLoadText || body !== undefined) return
    try {
      ensureBody(node.id, node.rev)
    } catch (_runtimeErr: unknown) {
      // Isolated entity preview tests may render without a bound Files runtime.
    }
  }, [canLoadText, node, body])
  let loadingBody = false
  if (canLoadText && body === undefined && node.trashed !== true) {
    try {
      const fs = getFs()
      loadingBody = !fs.loaded.has(node.id) && fs.readErrors[node.id] === undefined
    } catch (_err: unknown) {
      loadingBody = false
    }
  }
  const snippet = bodySnippet(body, maxLines)
  return (
    <div className={k('entityPreviewBox')} data-embed={embed || undefined}>
      {loadingBody ? (
        <div className={k('entityPreviewSkel')} aria-busy="true">
          <Skeleton width="78%" height={11} delayMs={0} />
          <Skeleton width="54%" height={11} delayMs={0} />
          <Skeleton width="66%" height={11} delayMs={0} />
        </div>
      ) : snippet === undefined ? (
        <span className={k('entityEmptyHint')}>{emptyLabel}</span>
      ) : (
        <pre className={k('entityCodePreview')}>{snippet}</pre>
      )}
    </div>
  )
}

function renderFileChip(props: EntityRenderProps, t: Translate): ReactNode {
  const { snapshot, open } = props
  const isDeleted = snapshot.status === 'deleted'
  return (
    <EntityPillShell
      kind="file"
      title={snapshot.title}
      badge={isDeleted ? t('entity.trashed') : snapshot.badge}
      deleted={isDeleted}
      leading={<FileTypeIcon path={snapshot.title} size={14} />}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
      }}
    />
  )
}

function renderFileHover(props: EntityRenderProps, t: Translate): ReactNode {
  const { snapshot } = props
  const data = readFileData(snapshot.data)
  const isDeleted = snapshot.status === 'deleted'
  return (
    <EntityHoverFrame
      kind="file"
      title={snapshot.title}
      subtitle={data?.path ?? snapshot.subtitle}
      badge={isDeleted ? t('entity.trashed') : snapshot.badge}
    >
      <LazyFileBody
        node={data?.node}
        body={data?.body}
        maxLines={HOVER_PREVIEW_LINES}
        emptyLabel={t('entity.emptyPreview')}
      />
    </EntityHoverFrame>
  )
}

function renderFileEmbed(props: EntityRenderProps, t: Translate): ReactNode {
  const { snapshot, open } = props
  const data = readFileData(snapshot.data)
  const isDeleted = snapshot.status === 'deleted'
  return (
    <EntityEmbedShell
      kind="file"
      title={snapshot.title}
      subtitle={data?.path ?? snapshot.subtitle}
      badge={isDeleted ? t('entity.trashed') : snapshot.badge}
      deleted={isDeleted}
      {...embedOpening(open, isDeleted, t)}
    >
      <LazyFileBody
        node={data?.node}
        body={data?.body}
        maxLines={EMBED_PREVIEW_LINES}
        emptyLabel={t('entity.emptyPreview')}
        embed
      />
    </EntityEmbedShell>
  )
}

/** The Open button of an embedded file or folder opens the main view; the row peeks unless a modifier key is held. */
function embedOpening(open: EntityRenderProps['open'], isDeleted: boolean, t: Translate) {
  return {
    actions: isDeleted ? undefined : (
      <Button variant="secondary" size="xs" className={k('entityOpenBtn')} onClick={(event) => { event.preventDefault(); event.stopPropagation(); open('main') }}>
        {t('open')}
      </Button>
    ),
    onOpen: (event: { preventDefault(): void; metaKey: boolean; ctrlKey: boolean }): void => {
      event.preventDefault()
      open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
    },
  }
}

/** The first names inside a folder, or the empty-folder sentence. */
function folderEntries(childNames: readonly string[], t: Translate): ReactNode {
  return childNames.length > 0 ? (
    <div className={k('entityFolderList')}>
      {childNames.map(name => <span key={name} className={k('entityFolderItem')}>{name}</span>)}
    </div>
  ) : (
    <span className={k('entityEmptyHint')}>{t('thisFolderIsEmpty')}</span>
  )
}

function renderFolderHover(props: EntityRenderProps, t: Translate): ReactNode {
  const { snapshot } = props
  const data = readFolderData(snapshot.data)
  const isDeleted = snapshot.status === 'deleted'
  const childNames = data?.childNames ?? []
  return (
    <EntityHoverFrame
      kind="folder"
      title={snapshot.title}
      subtitle={data?.path ?? snapshot.subtitle}
      badge={isDeleted ? t('entity.trashed') : snapshot.badge}
    >
      {folderEntries(childNames, t)}
    </EntityHoverFrame>
  )
}

function renderFolderEmbed(props: EntityRenderProps, t: Translate): ReactNode {
  const { snapshot, open } = props
  const data = readFolderData(snapshot.data)
  const isDeleted = snapshot.status === 'deleted'
  const childNames = data?.childNames ?? []
  return (
    <EntityEmbedShell
      kind="folder"
      title={snapshot.title}
      subtitle={data?.path ?? snapshot.subtitle}
      badge={isDeleted ? t('entity.trashed') : snapshot.badge}
      deleted={isDeleted}
      {...embedOpening(open, isDeleted, t)}
    >
      {folderEntries(childNames, t)}
    </EntityEmbedShell>
  )
}

function searchNodes(
  items: FNode[],
  query: string,
  limit: number,
  foldersOnly: boolean,
  t: Translate,
): readonly EntitySearchCandidate[] {
  const q = query.trim()
  const candidates = items.filter(item => !item.trashed && (item.kind === 'folder') === foldersOnly)
  const ranked = q === ''
    ? candidates.map(item => ({ item, score: item.mod })).sort((a, b) => b.score - a.score)
    : candidates
      .map((item) => {
        const path = pathStr(items, item.id)
        const score = Math.max(fuzzy(q, item.name), fuzzy(q, path))
        return { item, score }
      })
      .filter(entry => entry.score >= 0)
      .sort((a, b) => b.score - a.score)

  return ranked.slice(0, limit).map(({ item }) => {
    const path = pathStr(items, item.id)
    const badge = foldersOnly
      ? t('items', { length: items.filter(child => !child.trashed && child.parent === item.id).length })
      : fileBadgeOf(item)
    return {
      kind: foldersOnly ? 'folder' : 'file',
      id: item.id,
      title: item.name,
      ...(path !== '' && path !== item.name ? { subtitle: path } : {}),
      ...(badge === undefined ? {} : { badge }),
      icon: foldersOnly ? 'folder' : 'file',
    }
  })
}

/**
 * Register `'file'` and `'folder'` polymorphic entity adapters on `ctx.entityRegistry`.
 * @param deps - entity registry, workspace store, translator, and Files panel opener.
 * @returns disposer unregistering both adapters.
 */
export function registerFilesEntityAdapters({
  entityRegistry, ws, t, openFilesPage, openFile,
}: FilesEntityAdapterDeps): () => void {
  const subscribe = (listener: () => void): (() => void) => {
    const stopWs = typeof ws.subscribe === 'function' ? ws.subscribe(listener) : () => undefined
    const stopFs = subscribeFs(listener)
    return () => { stopWs(); stopFs() }
  }

  const disposeFile = entityRegistry.register({
    kind: 'file',
    peek(id) {
      const items = allNodes(ws)
      const node = findNode(items, id, false)
      return node === undefined ? undefined : buildFileSnapshot(items, node)
    },
    subscribe,
    search(query, limit) {
      return searchNodes(allNodes(ws), query, limit, false, t)
    },
    open(ref, mode) {
      const items = allNodes(ws)
      const node = findNode(items, ref.id, false)
      const targetId = node?.id ?? ref.id
      if (openFile !== undefined) {
        openFile(targetId, mode)
        return
      }
      requestOpenEntity('file', targetId)
      openFilesPage()
    },
    renderChip(props) {
      return renderFileChip(props, t)
    },
    renderHover(props) {
      return renderFileHover(props, t)
    },
    renderEmbed(props) {
      return renderFileEmbed(props, t)
    },
  })

  const disposeFolder = entityRegistry.register({
    kind: 'folder',
    peek(id) {
      const items = allNodes(ws)
      const node = findNode(items, id, true)
      return node === undefined ? undefined : buildFolderSnapshot(items, node, t)
    },
    subscribe,
    search(query, limit) {
      return searchNodes(allNodes(ws), query, limit, true, t)
    },
    open(ref) {
      const items = allNodes(ws)
      const node = findNode(items, ref.id, true)
      requestOpenEntity('folder', node?.id ?? ref.id)
      openFilesPage()
    },
    renderHover(props) {
      return renderFolderHover(props, t)
    },
    renderEmbed(props) {
      return renderFolderEmbed(props, t)
    },
  })

  return () => {
    disposeFolder()
    disposeFile()
  }
}
