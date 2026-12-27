/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/**
 * The `file` kind: files and folders of a Space's mounted directory with identities that survive rename and move, a
 * restorable Orsus trash, and the file actions. The directory on disk is the owner of the bytes; the `file` table owns identity,
 * trash state, and the agent that wrote last.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/files
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { chmod, link, lstat, mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { existsSync, lstatSync, readFileSync, type Stats } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import { mayStopSession } from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type Binding, type EntityFilter, type EntityPage, type EntityPatch,
  type EntityRefResolution, type EntitySummary, type InferObject, type KindAdapter,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { DOC_KIND, fileReferencesOf, isDoc } from './docs.ts'
import { EARLIER_TRASH_DIRECTORY, type KnowledgePorts } from './ports.ts'
import { textOfWrite, type AgentWrites } from './agent-writes.ts'
import { FILE_KINDS, type FileRecord, type NoticeRow, type TabRecord } from './schema.ts'
import { pageById } from './paging.ts'

/** Kind name of the file entity. */
export const FILE_KIND = 'file'
/** Kind name of the editor tab entity. */
export const TAB_KIND = 'tab'
/** Kind name of the notice entity. */
export const NOTICE_KIND = 'notice'
/** Kind name of a member's own file access, one entry per viewer of a Space. */
export const FILE_ACCESS_KIND = 'file_access'

type FileKind = (typeof FILE_KINDS)[number]

/**
 * Classify a file by its name.
 * @param name - file name.
 * @returns the lab's file kind.
 */
export function kindOfName(name: string): FileKind {
  return /\.md$/i.test(name) ? 'md' : /\.html?$/i.test(name) ? 'html' : /\.csv$/i.test(name) ? 'csv'
    : /\.(png|jpe?g|gif|svg|webp)$/i.test(name) ? 'image' : 'text'
}

const TEXT_KINDS: ReadonlySet<FileKind> = new Set(['md', 'html', 'text', 'csv'])
const ILLEGAL_NAME = /[\x00-\x1f\\/:*?"<>|]/
const MAX_NAME_BYTES = 255
/** Names Windows refuses: device names with any extension, and a trailing dot or space. Refused on every system. */
const WINDOWS_REFUSED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$|[. ]$/iu

const canonicalNameKey = (name: string): string => name.normalize('NFC').toLowerCase()

async function writeFileAtomic(path: string, body: string): Promise<void> {
  const tmpPath = join(dirname(path), `.tmp-${process.pid}-${randomUUID()}`)
  let mode: number | undefined
  try { mode = (await stat(path)).mode } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  try {
    await writeFile(tmpPath, body)
    // The replacement keeps who may read, write, and run the file it replaces.
    if (mode !== undefined) await chmod(tmpPath, mode & 0o7777)
    await rename(tmpPath, path)
  } catch (error) {
    await rm(tmpPath, { force: true })
    throw error
  }
}

async function writeNewFileAtomic(path: string, body: string): Promise<void> {
  const tmpPath = join(dirname(path), `.tmp-${process.pid}-${randomUUID()}`)
  try {
    await writeFile(tmpPath, body)
    await link(tmpPath, path)
  } finally {
    await rm(tmpPath, { force: true })
  }
}

/** Entries examined at once; a slow drive answers them together instead of one after another. */
const STAT_BATCH = 32
/** Most problem and closed-folder paths one report names. */
const REPORT_LIMIT = 50

/** Why a reconciliation could not read one entry of a Space directory. */
export type FileSyncReason = 'denied' | 'busy' | 'missing' | 'loop' | 'too-long' | 'bad-name' | 'unreadable'

/** One entry a reconciliation passed over. Its stored rows are kept. */
export interface FileSyncProblem {
  /** Path below the Space directory with `/` separators; empty for the directory itself. */
  readonly path: string
  readonly reason: FileSyncReason
}

/** What one `syncFiles` action could not include. */
export interface FileSyncReport {
  /** The first entries that could not be read, at most 50. */
  readonly problems: readonly FileSyncProblem[]
  /** Number of entries that could not be read. */
  readonly problemCount: number
  /** Whether the entry limit stopped the reconciliation before it saw everything. */
  readonly truncated: boolean
}

interface Reconciled {
  readonly patches: EntityPatch[]
  readonly report: FileSyncReport
}

function syncReason(error: unknown): FileSyncReason {
  switch (errorCode(error)) {
    case 'EACCES': case 'EPERM': return 'denied'
    case 'EBUSY': return 'busy'
    case 'ENOENT': case 'ENOTDIR': return 'missing'
    case 'ELOOP': return 'loop'
    case 'ENAMETOOLONG': return 'too-long'
    default: return 'unreadable'
  }
}

/** Serializes the file actions of one Space so a disk change and its rows never interleave. */
class Queue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task)
    this.tail = next.catch(() => undefined)
    return next
  }
}

const invalid = (key: string): WorkspaceActionInvalid => new WorkspaceActionInvalid({ key })

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/** Registration handle returned by {@link mountFiles}. */
export interface FilesRegistration {
  /** Remove every file, tab, and notice kind/action registration and halt background syncs. */
  readonly dispose: () => void
  /** Reconcile a Space's mounted directory on disk (or drop stale rows when detached) and announce any patches. */
  readonly syncSpace: (spaceId: string) => Promise<void>
  /** Announce a new revision of the tracked files at these paths below the Space directory. */
  readonly touch: (spaceId: string, paths: readonly string[]) => Promise<void>
}

/**
 * Register the `file`, `tab`, and `notice` kinds and their actions: `createFile`, `renameFile`, `moveFile`, `writeFile`,
 * `deleteFile`, `restoreFile`, `purgeFile`, `uncreateFile`, `syncFiles`, `openTab`, `closeTab`, and `dismissNotice`.
 * @param workspace - the domain to register with.
 * @param ports - Host services.
 * @returns one disposer that removes every registration.
 */
export function registerFiles(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  return mountFiles(workspace, ports).dispose
}

/**
 * Register the file kinds and actions and return a handle that also triggers serialized background disk reconciliation.
 * @param workspace - the domain to register with.
 * @param ports - Host services.
 * @param writes - agent writes shown on the file entities and stopped by `stopFileWriter`.
 * @returns disposer and background `syncSpace` helper.
 */
export function mountFiles(workspace: WorkspaceDomainService, ports: KnowledgePorts, writes?: AgentWrites): FilesRegistration {
  // One queue per Space, so a drive that answers slowly holds back its own Space only.
  const queues = new Map<string, Queue>()
  const queueOf = (spaceId: string): Queue => {
    const queue = queues.get(spaceId) ?? new Queue()
    queues.set(spaceId, queue)
    return queue
  }
  /** Whether a folder, or one above it, holds dependencies or build output that is read only when opened. */
  const isUnwalked = (name: string): boolean => ports.limits.unwalkedFolders.includes(name)
  let disposed = false
  const isDisposed = (): boolean => disposed
  const files = () => ports.domain.table('file')
  const rowsOf = (spaceId: string): FileRecord[] => [...files().entries()].map(([, row]) => row).filter(row => row.spaceId === spaceId)
  const byId = (id: string, actor: WorkspaceActor): FileRecord => {
    const row = files().get(id)
    if (row === undefined || row.spaceId !== actor.spaceId) throw invalid('file.not-found')
    return row
  }
  const live = (id: string, actor: WorkspaceActor): FileRecord => {
    const row = byId(id, actor)
    if (row.trashed !== undefined) throw invalid('file.trashed')
    return row
  }
  const rootOf = (actor: WorkspaceActor): string => {
    const root = ports.rootOf(actor.spaceId)
    if (root === undefined) throw invalid('file.no-directory')
    return root
  }
  const primaryMountReadOnly = (spaceId: string): boolean => {
    const space = ports.space.getSpace(spaceId)
    if (space === undefined || space.mountWorkspaceId === null) return false
    if (typeof ports.space.listMounts !== 'function') return false
    const active = ports.space.listMounts(spaceId, 'owner').find(
      mount => mount.status === 'active' && mount.directoryWorkspaceId === space.mountWorkspaceId,
    )
    return active?.access === 'read'
  }
  const writableRootOf = (actor: WorkspaceActor): string => {
    const root = rootOf(actor)
    if (primaryMountReadOnly(actor.spaceId)) throw invalid('file.read-only')
    return root
  }
  const chain = (row: FileRecord): FileRecord[] => {
    const out: FileRecord[] = [row]
    for (let parent = row.parentId; parent !== null;) {
      const next = files().get(parent)
      if (next === undefined) break
      out.unshift(next)
      parent = next.parentId
    }
    return out
  }
  /** Folder of one trash slot; files trashed by an earlier release stay under {@link EARLIER_TRASH_DIRECTORY}. */
  const trashSlot = (root: string, slot: string): string => {
    const earlier = join(root, EARLIER_TRASH_DIRECTORY, slot)
    return existsSync(earlier) ? earlier : join(root, ports.limits.trashDirectory, slot)
  }
  /** Absolute location of a row: its place in the directory, or, for the root of a trashed subtree, its place under the trash slot. */
  const locate = (root: string, row: FileRecord): string => {
    const names = chain(row)
    if (row.trashed === undefined) return join(root, ...names.map(item => item.name))
    const start = names.findIndex(item => item.id === row.trashed!.with)
    return join(trashSlot(root, files().get(row.trashed.with)!.trashed!.slot!), ...names.slice(start).map(item => item.name))
  }
  const subtree = (spaceId: string, rootId: string): FileRecord[] => {
    const rows = rowsOf(spaceId)
    const out = [rows.find(row => row.id === rootId)!]
    for (let index = 0; index < out.length; index += 1) out.push(...rows.filter(row => row.parentId === out[index]!.id))
    return out
  }
  const siblingTaken = (spaceId: string, parentId: string | null, name: string, except?: string): boolean => {
    const key = canonicalNameKey(name)
    return rowsOf(spaceId).some(row =>
      row.trashed === undefined && row.parentId === parentId && row.id !== except && canonicalNameKey(row.name) === key)
  }
  const assertName = (name: string): void => {
    if (name.trim() === '' || name === '.' || name === '..' || ILLEGAL_NAME.test(name) || WINDOWS_REFUSED.test(name)
      || Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES || name === '.git' || name === ports.limits.trashDirectory
      || name === EARLIER_TRASH_DIRECTORY) {
      throw invalid('file.bad-name')
    }
  }
  const assertParent = (spaceId: string, parent: string | null, actor: WorkspaceActor): void => {
    if (parent === null) return
    const row = live(parent, actor)
    if (row.kind !== 'folder' || row.spaceId !== spaceId) throw invalid('file.not-a-folder')
  }
  const bodyBytes = (body: string): number => Buffer.byteLength(body, 'utf8')
  /** Whether this person may stop the turn writing a file, by the rule of the Session's own stop action. */
  const mayStopWriter = (row: FileRecord, actor: WorkspaceActor): boolean => {
    const sessionIds = writes?.writers(row.spaceId, relativePathOf(row))
    return actor.kind === 'human' && sessionIds !== undefined && sessionIds.every(sessionId =>
      mayStopSession(ports.space, ports.spaceOfSession?.(sessionId), sessionId, actor.id)
      && ports.sessionClosed?.(sessionId) !== true)
  }
  const entity = (row: FileRecord, root: string | undefined, withBody: boolean, actor: WorkspaceActor): WorkspaceEntity => {
    let body: string | undefined
    if (withBody && root !== undefined && row.trashed === undefined && TEXT_KINDS.has(row.kind) && row.size <= ports.limits.maxInlineBytes) {
      const targetPath = locate(root, row)
      try {
        if (lstatSync(targetPath).isFile()) body = readFileSync(targetPath, 'utf8')
      } catch (error) { if (errorCode(error) !== 'ENOENT') throw error }
    }
    const write = root === undefined || row.trashed !== undefined ? undefined
      : writes?.of(row.spaceId, relativePathOf(row), () => textOfWrite(locate(root, row), ports.limits.maxInlineBytes))
    return {
      ...write === undefined ? {} : write.writing ? { writing: write.by, ...mayStopWriter(row, actor) ? { stoppable: true } : {} } : { written: write.before === undefined ? { by: write.by } : { by: write.by, before: write.before } },
      id: EntityId(row.id),
      rev: row.rev,
      name: row.name,
      kind: row.kind,
      parent: row.parentId,
      size: body === undefined ? row.size : bodyBytes(body),
      mod: row.mod,
      ...row.by === undefined ? {} : { by: row.by },
      ...row.kind === 'folder' && row.trashed === undefined && chain(row).some(item => isUnwalked(item.name)) ? { unwalked: true } : {},
      // A tool write reaches the file without an action, so its finished write names the last writer.
      ...write === undefined || write.writing ? {} : { by: write.by },
      ...row.trashed === undefined ? {} : { trashed: true, trashedWith: row.trashed.with, trashedAt: row.trashed.at, trashedBy: row.trashed.by },
      ...body === undefined ? {} : { body },
    }
  }
  const putFile = (row: FileRecord): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev, op: 'put' })
  const target = (row: FileRecord) => ({ kind: FILE_KIND, id: EntityId(row.id), label: row.name })

  const relativePathOf = (row: FileRecord): string => chain(row).map(item => item.name).join('/')
  const summarizeFileEntity = (fileEntity: WorkspaceEntity): EntitySummary => {
    const title = typeof fileEntity['name'] === 'string' && fileEntity['name'].trim() !== ''
      ? fileEntity['name'].trim()
      : 'Untitled File'
    const kind = typeof fileEntity['kind'] === 'string' ? fileEntity['kind'] : undefined
    return {
      title,
      ...(kind === undefined ? {} : { badge: kind }),
      icon: kind === 'folder' ? 'folder' : 'file',
      href: `orsus://${FILE_KIND}/${String(fileEntity.id)}`,
    }
  }
  const summarizeFileRow = (row: FileRecord): EntitySummary => {
    const relPath = relativePathOf(row)
    return {
      title: row.name.trim() !== '' ? row.name.trim() : 'Untitled File',
      ...(relPath !== row.name ? { subtitle: relPath } : {}),
      badge: row.kind,
      icon: row.kind === 'folder' ? 'folder' : 'file',
      href: `orsus://${FILE_KIND}/${row.id}`,
    }
  }

  /** Someone other than a running agent turn changed this file or folder. */
  const forgetWrite = (row: FileRecord): void => { writes?.forget(row.spaceId, relativePathOf(row)) }

  const fileAdapter: KindAdapter = {
    descriptor: {
      summary: 'File or folder stored in the Space mounted directory.',
      searchableFields: ['name', 'kind', 'body'],
      summarize: summarizeFileEntity,
      resolveRef(query: string, actor: WorkspaceActor): EntityRefResolution {
        const raw = query.trim()
        if (raw === '') return { status: 'none' }
        const parsedUri = parseEntityUri(raw)
        const stripped = parsedUri !== undefined && parsedUri.kind === FILE_KIND
          ? parsedUri.id
          : raw
        const direct = files().get(stripped)
        if (direct !== undefined && direct.spaceId === actor.spaceId) {
          return { status: 'exact', id: EntityId(direct.id), summary: summarizeFileRow(direct) }
        }
        const normalized = stripped.replace(/^\/+/u, '').replace(/\/+$/u, '').toLowerCase()
        const all = rowsOf(actor.spaceId)
        const liveRows = all.filter(row => row.trashed === undefined)
        const pool = liveRows.length > 0 ? liveRows : all
        const byPath = pool.filter(row => relativePathOf(row).toLowerCase() === normalized)
        if (byPath.length === 1 && byPath[0] !== undefined) {
          return { status: 'exact', id: EntityId(byPath[0].id), summary: summarizeFileRow(byPath[0]) }
        }
        const exactName = pool.filter(row => row.name.toLowerCase() === normalized)
        if (exactName.length === 1 && exactName[0] !== undefined) {
          return { status: 'exact', id: EntityId(exactName[0].id), summary: summarizeFileRow(exactName[0]) }
        }
        if (exactName.length > 1) {
          return {
            status: 'ambiguous',
            candidates: exactName.slice(0, 8).map(row => ({ id: EntityId(row.id), summary: summarizeFileRow(row) })),
          }
        }
        const partial = pool.filter(row => row.name.toLowerCase().includes(normalized) || relativePathOf(row).toLowerCase().includes(normalized))
        if (partial.length === 1 && partial[0] !== undefined) {
          return { status: 'exact', id: EntityId(partial[0].id), summary: summarizeFileRow(partial[0]) }
        }
        if (partial.length > 1) {
          return {
            status: 'ambiguous',
            candidates: partial.slice(0, 8).map(row => ({ id: EntityId(row.id), summary: summarizeFileRow(row) })),
          }
        }
        return { status: 'none' }
      },
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      return pageById(rowsOf(actor.spaceId), filter, row => entity(row, ports.rootOf(actor.spaceId), false, actor))
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = files().get(id)
      return row === undefined || row.spaceId !== actor.spaceId ? undefined : entity(row, ports.rootOf(actor.spaceId), true, actor)
    },
  }

  const accessEntity = (actor: WorkspaceActor): WorkspaceEntity | undefined => {
    const member = ports.space.listMembers(actor.spaceId).find(row => row.principalId === actor.id && row.status === 'active')
    if (member === undefined) return undefined
    if (member.role !== 'guest') return { id: EntityId(actor.id), rev: ports.now(), role: 'owner' }
    const mine = ports.space.accessRequests(actor.spaceId).filter(row => row.kind === 'file' && row.requesterId === actor.id)
    const ids = (state: 'open' | 'approved'): string[] => mine.filter(row => row.state === state).map(row => row.pageId)
    return { id: EntityId(actor.id), rev: ports.now(), role: 'viewer', writable: ids('approved'), requested: ids('open') }
  }
  const accessAdapter: KindAdapter = {
    descriptor: {
      summary: 'Whether the calling member may change files in the Space.',
      searchableFields: ['role'],
      summarize: (item: WorkspaceEntity): EntitySummary => ({ title: 'File access', icon: 'file', href: `orsus://${FILE_ACCESS_KIND}/${String(item.id)}` }),
    },
    list: (_filter: EntityFilter, actor: WorkspaceActor): EntityPage => {
      const own = accessEntity(actor)
      return { items: own === undefined ? [] : [own], nextCursor: null }
    },
    get: (id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined => id === actor.id ? accessEntity(actor) : undefined,
  }

  let lastTabOpenedAt = 0
  const nextTabOpenedAt = (): number => {
    const existingMax = [...ports.domain.table('tab').entries()].reduce((max, [, tab]) => Math.max(max, tab.openedAt ?? 0), lastTabOpenedAt)
    lastTabOpenedAt = Math.max(ports.now(), existingMax + 1)
    return lastTabOpenedAt
  }
  const tabTitle = (tab: TabRecord): string => files().get(tab.fileId)?.name ?? tab.fileId
  const tabEntity = (tab: TabRecord): WorkspaceEntity => ({
    id: EntityId(tab.id),
    rev: tab.rev,
    fileId: tab.fileId,
    owner: tab.owner,
    title: tabTitle(tab),
    ...tab.openedAt === undefined ? {} : { openedAt: tab.openedAt },
    ...tab.dirty === undefined ? {} : { dirty: tab.dirty },
  })
  const tabAdapter: KindAdapter = {
    descriptor: {
      summary: 'Open editor tab for a workspace file.',
      searchableFields: ['title', 'fileId'],
      summarize(item: WorkspaceEntity): EntitySummary {
        const rawTitle = typeof item['title'] === 'string' ? item['title'].trim() : ''
        const fileId = typeof item['fileId'] === 'string' ? item['fileId'] : ''
        const title = rawTitle !== '' && rawTitle !== fileId ? rawTitle : 'Editor Tab'
        return {
          title,
          icon: 'tab',
          href: `orsus://${TAB_KIND}/${String(item.id)}`,
        }
      },
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const items = [...ports.domain.table('tab').entries()].map(([, tab]) => tab)
        .filter(tab => tab.spaceId === actor.spaceId && tab.owner === actor.id)
        .toSorted((a, b) => ((a.openedAt ?? 0) - (b.openedAt ?? 0)) || a.id.localeCompare(b.id))
      return { items: items.slice(0, filter.limit ?? items.length).map(tabEntity), nextCursor: null }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const tab = ports.domain.table('tab').get(id)
      return tab?.spaceId === actor.spaceId && tab.owner === actor.id ? tabEntity(tab) : undefined
    },
  }
  const noticeEntity = (row: NoticeRow): WorkspaceEntity => ({
    id: EntityId(row.id), rev: row.rev, at: row.at, kind: row.kind,
    text: row.text.params === undefined ? { key: row.text.key } : { key: row.text.key, params: row.text.params },
    ...row.target === undefined ? {} : { target: row.target },
  })
  const noticeAdapter: KindAdapter = {
    descriptor: {
      summary: 'Workspace notification for a member.',
      searchableFields: ['kind'],
      summarize(item: WorkspaceEntity): EntitySummary {
        const kind = typeof item['kind'] === 'string' ? item['kind'] : undefined
        const textObj = typeof item['text'] === 'object' && item['text'] !== null && !Array.isArray(item['text'])
          ? item['text'] as Record<string, unknown>
          : undefined
        const paramsObj = typeof textObj?.['params'] === 'object' && textObj['params'] !== null && !Array.isArray(textObj['params'])
          ? textObj['params'] as Record<string, unknown>
          : undefined
        const fileName = typeof paramsObj?.['name'] === 'string' && paramsObj['name'].trim() !== '' ? paramsObj['name'].trim() : undefined
        const title = fileName !== undefined
          ? `File closed: ${fileName}`
          : kind === 'file-closed'
            ? 'File closed notice'
            : 'Workspace notice'
        return {
          title,
          ...(kind === undefined ? {} : { badge: kind }),
          icon: 'notice',
          href: `orsus://${NOTICE_KIND}/${String(item.id)}`,
        }
      },
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const items = [...ports.domain.table('notice').entries()].map(([, row]) => row)
        .filter(row => row.spaceId === actor.spaceId && row.recipient === actor.id && row.archivedAt === undefined).toSorted((a, b) => b.at - a.at)
      return { items: items.slice(0, filter.limit ?? items.length).map(noticeEntity), nextCursor: null }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = ports.domain.table('notice').get(id)
      return row?.spaceId === actor.spaceId && row.recipient === actor.id && row.archivedAt === undefined ? noticeEntity(row) : undefined
    },
  }

  /** Move a subtree's bytes into a new trash slot, mark its rows, close its tabs, and write one notice per closed tab. */
  const trashTree = async (actor: WorkspaceActor, root: FileRecord, notify: boolean): Promise<{ patches: EntityPatch[]; effects: EntityPatch[] }> => {
    const directory = rootOf(actor)
    // A descendant trashed earlier keeps its own trash slot and restore point.
    const rows = subtree(actor.spaceId, root.id).filter(row => row.trashed === undefined)
    const ids = new Set(rows.map(row => row.id))
    const from = locate(directory, root)
    const slot = `${ports.now().toString(36)}-${randomBytes(4).toString('hex')}`
    const slotPath = join(directory, ports.limits.trashDirectory, slot)
    try {
      await lstat(from)
      await mkdir(slotPath, { recursive: true })
      await rename(from, join(slotPath, root.name))
    } catch (error) {
      if (errorCode(error) === 'ENOENT') throw invalid('file.missing')
      throw error
    }
    const at = ports.now()
    const tabs = [...ports.domain.table('tab').entries()].map(([, tab]) => tab).filter(tab => ids.has(tab.fileId))
    forgetWrite(root)
    const next = rows.map((row): FileRecord => ({
      ...row, rev: row.rev + 1,
      trashed: { with: root.id, at, by: actor.id, ...row.id === root.id ? { slot } : {} },
    }))
    const notices: NoticeRow[] = notify ? tabs.map(tab => ({
      id: randomUUID(), spaceId: actor.spaceId, recipient: tab.owner, kind: 'file-closed' as const, at, rev: 1, target: tab.fileId,
      text: { key: 'file.closed', params: { name: tabTitle(tab) } },
    })) : []
    await ports.domain.transaction((tx) => {
      for (const row of next) tx.table('file').put(row.id, row)
      for (const tab of tabs) tx.table('tab').delete(tab.id)
      for (const notice of notices) tx.table('notice').put(notice.id, notice)
    })
    return {
      patches: next.map(putFile),
      effects: [
        ...tabs.map((tab): EntityPatch => ({ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev + 1, op: 'drop' })),
        ...notices.map((notice): EntityPatch => ({ kind: NOTICE_KIND, id: EntityId(notice.id), rev: notice.rev, op: 'put' })),
      ],
    }
  }

  /**
   * Bring the rows of a Space in line with its directory, or with one level of one folder. An entry that cannot be
   * read costs only itself: its rows stay as they are and the report names it.
   */
  const reconcileDirectory = async (spaceId: string, directory: string, opened?: FileRecord): Promise<Reconciled> => {
    const problems: FileSyncProblem[] = []
    let problemCount = 0
    let truncated = false
    const passOver = (path: string, reason: FileSyncReason): void => {
      problemCount += 1
      if (problems.length < REPORT_LIMIT) problems.push({ path, reason })
    }
    const done = (patches: EntityPatch[]): Reconciled => ({ patches, report: { problems, problemCount, truncated } })
    /** A moved folder or an unplugged drive is not an emptied one: keep the rows until the directory is reachable. */
    const reachable = async (): Promise<boolean> => {
      try {
        await stat(directory)
        return true
      } catch (error) {
        passOver('', syncReason(error))
        return false
      }
    }
    if (!await reachable()) return done([])

    const hidden = new Set(['.git', ports.limits.trashDirectory, EARLIER_TRASH_DIRECTORY])
    const rows = rowsOf(spaceId).filter(row => row.trashed === undefined)
    const children = new Map<string | null, FileRecord[]>()
    for (const row of rows) {
      const siblings = children.get(row.parentId)
      if (siblings === undefined) children.set(row.parentId, [row])
      else siblings.push(row)
    }
    const seen = new Set<string>()
    const upserts: FileRecord[] = []
    let scanned = 0
    /** Keep every row below a folder that was not read. */
    const keepBelow = (parentId: string): void => {
      for (const row of children.get(parentId) ?? []) {
        seen.add(row.id)
        keepBelow(row.id)
      }
    }
    const keep = (row: FileRecord): void => {
      seen.add(row.id)
      keepBelow(row.id)
    }
    /** @returns false when the folder could not be listed. */
    const walk = async (parentId: string | null, dir: string, prefix: string): Promise<boolean> => {
      if (disposed) return false
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
        passOver(prefix.slice(0, -1), syncReason(error))
        if (parentId !== null) keepBelow(parentId)
        return false
      }
      const known = new Map((children.get(parentId) ?? []).map(row => [row.name, row]))
      const wanted = entries.filter((entry) => {
        if (hidden.has(entry.name) || entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) return false
        if (!ILLEGAL_NAME.test(entry.name)) return true
        passOver(prefix + entry.name, 'bad-name')
        return false
      })
      const room = ports.limits.fileScanLimit - scanned
      if (wanted.length > room) truncated = true
      const examined = wanted.slice(0, room)
      scanned += examined.length
      const stats: PromiseSettledResult<Stats>[] = []
      for (let start = 0; start < examined.length; start += STAT_BATCH) {
        if (isDisposed()) return false
        stats.push(...await Promise.allSettled(examined.slice(start, start + STAT_BATCH).map(entry => stat(join(dir, entry.name)))))
      }
      const folders: Array<{ readonly id: string; readonly name: string }> = []
      for (const [index, entry] of examined.entries()) {
        const existing = known.get(entry.name)
        // One result per examined entry.
        const result = stats[index]!
        if (result.status === 'rejected') {
          const reason = syncReason(result.reason)
          // A name that is not valid Unicode is listed with a replacement character and then not found.
          passOver(prefix + entry.name, reason === 'missing' && entry.name.includes('\uFFFD') ? 'bad-name' : reason)
          if (existing !== undefined) keep(existing)
          continue
        }
        const info = result.value
        const kind: FileKind = entry.isDirectory() ? 'folder' : kindOfName(entry.name)
        const size = entry.isDirectory() ? 0 : info.size
        const mod = Math.floor(info.mtimeMs)
        const row: FileRecord = existing === undefined
          ? { id: randomUUID(), spaceId, parentId, name: entry.name, kind, size, mod, rev: 1 }
          : { ...existing, kind, size, mod, rev: existing.rev + 1 }
        seen.add(row.id)
        if (existing === undefined || existing.kind !== kind || existing.size !== size || existing.mod !== mod) upserts.push(row)
        if (!entry.isDirectory()) continue
        if (opened !== undefined || isUnwalked(entry.name)) keepBelow(row.id)
        else folders.push({ id: row.id, name: entry.name })
      }
      // Entries beyond the limit were not looked at, so nothing says they are gone.
      if (wanted.length > examined.length && parentId !== null) keepBelow(parentId)
      for (const folder of folders) await walk(folder.id, join(dir, folder.name), `${prefix}${folder.name}/`)
      return true
    }
    const top = opened === undefined ? '' : relativePathOf(opened)
    const listed = await walk(opened?.id ?? null, top === '' ? directory : join(directory, top), top === '' ? '' : `${top}/`)
    // A drive that disappears during the walk makes entries look deleted.
    if (disposed || !listed || !await reachable()) return done([])
    const inScope = opened === undefined ? rows : subtree(spaceId, opened.id).slice(1).filter(row => row.trashed === undefined)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- The walk above sets it.
    const gone = truncated ? [] : inScope.filter(row => !seen.has(row.id))
    const goneIds = new Set(gone.map(row => row.id))
    const goneTabs = [...ports.domain.table('tab').entries()].map(([, tab]) => tab).filter(tab => goneIds.has(tab.fileId))
    for (const row of gone) forgetWrite(row)
    await ports.domain.transaction((tx) => {
      for (const row of upserts) tx.table('file').put(row.id, row)
      for (const row of gone) tx.table('file').delete(row.id)
      for (const tab of goneTabs) tx.table('tab').delete(tab.id)
    })
    return done([
      ...upserts.map(putFile),
      ...gone.map((row): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev + 1, op: 'drop' })),
      ...goneTabs.map((tab): EntityPatch => ({ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev + 1, op: 'drop' })),
    ])
  }

  const clearDetached = async (spaceId: string): Promise<EntityPatch[]> => {
    const rows = rowsOf(spaceId)
    if (rows.length === 0) return []
    const ids = new Set(rows.map(row => row.id))
    const tabs = [...ports.domain.table('tab').entries()].map(([, tab]) => tab).filter(tab => tab.spaceId === spaceId && ids.has(tab.fileId))
    await ports.domain.transaction((tx) => {
      for (const row of rows) tx.table('file').delete(row.id)
      for (const tab of tabs) tx.table('tab').delete(tab.id)
    })
    return [
      ...rows.map((row): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev + 1, op: 'drop' })),
      ...tabs.map((tab): EntityPatch => ({ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev + 1, op: 'drop' })),
    ]
  }

  const syncSpace = (spaceId: string): Promise<void> => workspace.withEntityLock(
    `space_files:${spaceId}`,
    () => queueOf(spaceId).run(async () => {
      if (disposed) return
      const directory = ports.rootOf(spaceId)
      const patches = directory === undefined ? await clearDetached(spaceId) : (await reconcileDirectory(spaceId, directory)).patches
      if (!isDisposed() && patches.length > 0) workspace.announce(spaceId, patches)
    }),
  )

  const touch = (spaceId: string, paths: readonly string[]): Promise<void> => workspace.withEntityLock(
    `space_files:${spaceId}`,
    () => queueOf(spaceId).run(async () => {
      if (disposed) return
      const rows = rowsOf(spaceId).filter(row => row.trashed === undefined && paths.includes(relativePathOf(row)))
      if (rows.length === 0) return
      const next = rows.map(row => ({ ...row, rev: row.rev + 1 }))
      await ports.domain.transaction((tx) => { for (const row of next) tx.table('file').put(row.id, row) })
      workspace.announce(spaceId, next.map(putFile))
    }),
  )

  /** Text of a file about to be overwritten; refused when its bytes are not UTF-8, because no Undo could write them back. */
  const keptText = async (path: string): Promise<string> => {
    const bytes = await readFile(path)
    if (!isUtf8(bytes)) throw invalid('file.not-utf8')
    return bytes.toString('utf8')
  }
  /** Refuse when the file on disk no longer holds `expected`, and show every viewer what it holds now. */
  const assertUnchanged = async (path: string, row: FileRecord, expected: string): Promise<void> => {
    const bytes = Buffer.from(expected, 'utf8')
    const info = await lstat(path)
    // Decoding replaces an invalid byte with a longer character, so a text this file decodes to is never shorter than a third of it.
    if (info.isFile() && info.size <= bytes.length * 3 && await readFile(path, 'utf8') === bytes.toString('utf8')) return
    const next: FileRecord = { ...row, size: info.size, mod: Math.floor(info.mtimeMs), rev: row.rev + 1 }
    await ports.domain.transaction((tx) => { tx.table('file').put(next.id, next) })
    forgetWrite(row)
    workspace.announce(row.spaceId, [putFile(next)])
    throw invalid('file.changed-outside')
  }
  /** Refuse when a folder holds anything on disk, apart from the entry the macOS Finder adds by itself. */
  const assertEmptyFolder = async (path: string): Promise<void> => {
    if ((await readdir(path)).some(name => name !== '.DS_Store')) throw invalid('file.folder-not-empty')
  }
  /** Text of a file on disk that has no row yet; a file whose text cannot be kept for Undo is refused. */
  const untrackedText = async (path: string, name: string): Promise<string | undefined> => {
    let info
    try { info = await lstat(path) } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined
      throw error
    }
    if (info.isSymbolicLink()) throw invalid('file.bad-name')
    if (info.isDirectory()) throw invalid('file.is-folder')
    if (!TEXT_KINDS.has(kindOfName(name)) || info.size > ports.limits.maxInlineBytes) throw invalid('file.exists')
    return keptText(path)
  }
  const bindingsOf = (spaceId: string, rootId: string): Binding[] => {
    const ids = new Set(subtree(spaceId, rootId).map(row => row.id))
    const tabs = [...ports.domain.table('tab').entries()].map(([, tab]) => tab).filter(tab => tab.spaceId === spaceId && ids.has(tab.fileId))
      .map((tab): Binding => ({ kind: TAB_KIND, id: EntityId(tab.id), label: tabTitle(tab), why: 'tab' }))
    const docs = ports.space.listPages(spaceId).filter(page => page.lifecycle === 'active' && isDoc(page) && fileReferencesOf(ports, page).some(id => ids.has(id)))
      .map((page): Binding => ({ kind: DOC_KIND, id: EntityId(page.id), label: page.title, why: 'reference' }))
    return [...tabs, ...docs]
  }
  const textOf = async (root: string, row: FileRecord): Promise<string | undefined> => {
    if (!TEXT_KINDS.has(row.kind) || row.size > ports.limits.maxInlineBytes) return undefined
    try { return await keptText(locate(root, row)) } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined
      throw error
    }
  }
  const assertPlain = async (path: string): Promise<void> => {
    try {
      if ((await lstat(path)).isSymbolicLink()) throw invalid('file.bad-name')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') throw invalid('file.missing')
      throw error
    }
  }
  /** A rename replaces an existing file silently, so a destination that exists on disk but is not tracked is refused. */
  const assertFree = async (path: string): Promise<void> => {
    try { await lstat(path) } catch (error) {
      if (errorCode(error) === 'ENOENT') return
      throw error
    }
    throw invalid('file.exists')
  }

  const parseRelativePath = (rawPath: string): string[] => {
    if (rawPath.trim() === '' || rawPath.startsWith('/') || rawPath.startsWith('\\')) throw invalid('file.bad-name')
    const trimmed = rawPath.replace(/\/+$/u, '')
    if (trimmed === '') throw invalid('file.bad-name')
    const segments = trimmed.split('/')
    for (const seg of segments) assertName(seg)
    return segments
  }

  const resolveCreateSegments = (input: { readonly name?: string | undefined; readonly path?: string | undefined }): string[] => {
    if (input.name !== undefined) assertName(input.name)
    if (input.path !== undefined) {
      const pathSegments = parseRelativePath(input.path)
      if (input.name === undefined) return pathSegments
      return pathSegments.at(-1) === input.name ? pathSegments : [...pathSegments, input.name]
    }
    if (input.name !== undefined) return [input.name]
    throw invalid('file.bad-name')
  }

  const findLiveSibling = (spaceId: string, parentId: string | null, name: string): FileRecord | undefined => {
    const key = canonicalNameKey(name)
    return rowsOf(spaceId).find(row => row.trashed === undefined && row.parentId === parentId && canonicalNameKey(row.name) === key)
  }

  const sk = workspace.schemaKit
  const spaceFilesLockKey = (_input: unknown, actor: WorkspaceActor): readonly string[] => [`space_files:${actor.spaceId}`]
  const fileIdRef = sk.entityRef(FILE_KIND, { aliases: ['fileId'], description: 'File or folder id.' })

  const createFields = {
    name: sk.optional(sk.string({ description: 'File or folder name (single segment).' })),
    path: sk.optional(sk.string({ description: 'Optional multi-segment relative path (auto-creates intermediate folders).' })),
    parent: sk.optional(sk.nullable(sk.entityRef(FILE_KIND, { aliases: ['parentId', 'folderId'], description: 'Optional parent folder id.' }))),
    folder: sk.optional(sk.boolean({ description: 'Create a folder instead of a file.' })),
    body: sk.optional(sk.prose({ aliases: ['content', 'text'], description: 'Initial file content.' })),
    open: sk.optional(sk.boolean({ description: 'Open an editor tab for the created file.' })),
    upsert: sk.optional(sk.boolean({ description: 'Overwrite an existing file instead of failing with file.exists.' })),
  }
  const createInput = sk.object(createFields, { description: 'Create (or upsert) a file or folder, supporting multi-segment relative paths.' })
  type CreateInput = InferObject<typeof createFields>

  const renameFields = {
    id: fileIdRef,
    name: sk.string({ description: 'New file or folder name.' }),
  }
  const renameInput = sk.object(renameFields, { description: 'Rename a file or folder.' })
  type RenameInput = InferObject<typeof renameFields>

  const moveFields = {
    id: fileIdRef,
    parent: sk.nullable(sk.entityRef(FILE_KIND, { aliases: ['parentId', 'folderId'], description: 'Destination folder id, or null for root.' })),
  }
  const moveInput = sk.object(moveFields, { description: 'Move a file or folder to a new parent folder or root.' })
  type MoveInput = InferObject<typeof moveFields>

  const writeFields = {
    id: fileIdRef,
    body: sk.prose({ aliases: ['content', 'text'], description: 'New file content.' }),
    expectedRev: sk.optional(sk.number({ description: 'Optional expected file revision; refuses with file.version-conflict on mismatch.' })),
    expectedBody: sk.optional(sk.string({ description: 'Optional text the file must still hold on disk; refuses with file.changed-outside on mismatch.' })),
  }
  const writeInput = sk.object(writeFields, { description: 'Write text content to an existing file.' })
  type WriteInput = InferObject<typeof writeFields>

  const idFields = { id: fileIdRef }
  const idInput = sk.object(idFields, { description: 'Identify a file or folder by id.' })
  type IdInput = InferObject<typeof idFields>

  const uncreateFields = {
    id: fileIdRef,
    expectedBody: sk.optional(sk.string({ description: 'Optional text the file must still hold on disk.' })),
    expectedEmpty: sk.optional(sk.boolean({ description: 'Refuse when the folder holds anything on disk.' })),
  }
  const uncreateInput = sk.object(uncreateFields, { description: 'Take back the creation of a file or folder.' })
  type UncreateInput = InferObject<typeof uncreateFields>

  const noticeIdFields = { id: sk.entityRef(NOTICE_KIND, { aliases: ['noticeId'], description: 'Notice id.' }) }
  const noticeIdInput = sk.object(noticeIdFields, { description: 'Identify a notice by id.' })
  type NoticeIdInput = InferObject<typeof noticeIdFields>

  const tabFileIdFields = { fileId: sk.entityRef(FILE_KIND, { aliases: ['id'], description: 'File id for the editor tab.' }) }
  const fileIdInput = sk.object(tabFileIdFields, { description: 'Identify a tab by its file id.' })
  type FileIdInput = InferObject<typeof tabFileIdFields>

  const syncFields = {
    folder: sk.optional(sk.entityRef(FILE_KIND, { aliases: ['folderId'], description: 'Read only the direct entries of this folder, such as a dependency or build folder.' })),
  }
  const syncInput = sk.object(syncFields, { description: 'Read the mounted directory, or one folder of it.' })
  type SyncInput = InferObject<typeof syncFields>

  const disposers = [
    workspace.registerKind(FILE_KIND, fileAdapter),
    workspace.registerKind(TAB_KIND, tabAdapter),
    workspace.registerKind(NOTICE_KIND, noticeAdapter),
    workspace.registerKind(FILE_ACCESS_KIND, accessAdapter),
    workspace.registerAction('stopFileWriter', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Stop the agent turn that is writing a file.',
      input: idInput,
      plan(input, actor) {
        const row = live(input.id, actor)
        const writing = writes?.writers(row.spaceId, relativePathOf(row)) !== undefined
        const allowed = mayStopWriter(row, actor)
        return {
          target: target(row),
          text: { key: 'file.writer-stopped', params: { name: row.name } },
          // A viewer with an approved request for the writing Session may stop it here as in the Session.
          viewerGrant: allowed,
          ...actor.kind === 'agent' || (writing && !allowed) ? { forbid: { key: 'file.stop-forbidden' } } : {},
          apply: () => new Promise((resolve) => {
            // `allowed` is false without a writer, so a turn that starts after this plan is not cancelled unchecked.
            if (!allowed || writes?.cancel(row.spaceId, relativePathOf(row)) !== true) throw invalid('file.no-writer')
            resolve({ value: null, patches: [] })
          }),
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('createFile', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Create (or upsert) a file or folder, optionally across a multi-segment relative path.',
      lockKeys: spaceFilesLockKey,
      input: createInput,
      plan(input, actor) {
        const segments = resolveCreateSegments(input)
        const leafName = segments.at(-1)!
        const folderSegments = segments.slice(0, -1)
        const body = input.body ?? ''
        assertParent(actor.spaceId, input.parent ?? null, actor)
        let curParent: string | null = input.parent ?? null
        let parentExistsInDb = true
        for (const seg of folderSegments) {
          const existingDir = findLiveSibling(actor.spaceId, curParent, seg)
          if (existingDir === undefined) {
            parentExistsInDb = false
            break
          }
          if (existingDir.kind !== 'folder') throw invalid('file.not-a-folder')
          curParent = existingDir.id
        }
        if (parentExistsInDb) {
          const existingLeaf = findLiveSibling(actor.spaceId, curParent, leafName)
          if (existingLeaf !== undefined) {
            if (input.upsert !== true) throw invalid('file.exists')
            if (input.folder === true && existingLeaf.kind !== 'folder') throw invalid('file.exists')
            if (input.folder !== true && existingLeaf.kind === 'folder') throw invalid('file.is-folder')
          }
        }
        if (input.folder !== true && bodyBytes(body) > ports.limits.maxInlineBytes) throw invalid('file.too-large')
        const directory = writableRootOf(actor)
        let upsertedExisting: { readonly id: string; readonly priorBody: string | undefined; readonly folder: boolean } | undefined
        return {
          target: { kind: FILE_KIND, id: EntityId(leafName), label: leafName },
          text: { key: input.folder === true ? 'file.created-folder' : 'file.created', params: { name: leafName } },
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const startParent = input.parent == null ? undefined : live(input.parent, actor)
            let curParentId: string | null = startParent?.id ?? null
            let curDir = startParent === undefined ? directory : locate(directory, startParent)
            const createdFolders: FileRecord[] = []

            for (const seg of folderSegments) {
              const existingDir = findLiveSibling(actor.spaceId, curParentId, seg)
              if (existingDir !== undefined) {
                if (existingDir.kind !== 'folder') throw invalid('file.not-a-folder')
                curParentId = existingDir.id
                curDir = locate(directory, existingDir)
                continue
              }
              const folderPath = join(curDir, seg)
              try {
                await mkdir(folderPath)
              } catch (error) {
                if (errorCode(error) === 'EEXIST') {
                  const info = await lstat(folderPath)
                  if (!info.isDirectory() || info.isSymbolicLink()) throw invalid('file.not-a-folder')
                } else if (errorCode(error) === 'ENOENT') {
                  throw invalid('file.missing')
                } else {
                  throw error
                }
              }
              const folderRow: FileRecord = {
                id: randomUUID(), spaceId: actor.spaceId, parentId: curParentId, name: seg,
                kind: 'folder', size: 0, mod: ports.now(), rev: 1,
              }
              createdFolders.push(folderRow)
              curParentId = folderRow.id
              curDir = folderPath
            }

            const existingLeaf = findLiveSibling(actor.spaceId, curParentId, leafName)
            if (existingLeaf !== undefined) {
              if (input.upsert !== true) throw invalid('file.exists')
              if (input.folder === true) {
                if (existingLeaf.kind !== 'folder') throw invalid('file.exists')
                upsertedExisting = { id: existingLeaf.id, priorBody: undefined, folder: true }
                if (createdFolders.length > 0) {
                  await ports.domain.transaction((tx) => {
                    for (const folder of createdFolders) tx.table('file').put(folder.id, folder)
                  })
                }
                return { value: { id: existingLeaf.id }, patches: createdFolders.map(putFile), effects: [] }
              }
              if (existingLeaf.kind === 'folder') throw invalid('file.is-folder')
              const existingPath = locate(directory, existingLeaf)
              await assertPlain(existingPath)
              const priorBody = await textOf(directory, existingLeaf)
              await writeFileAtomic(existingPath, body)
              forgetWrite(existingLeaf)
              const next: FileRecord = {
                ...existingLeaf,
                size: bodyBytes(body),
                mod: ports.now(),
                rev: existingLeaf.rev + 1,
                ...actor.kind === 'agent' ? { by: actor.id } : {},
              }
              const tabId = `${actor.id}:${next.id}`
              const tab: TabRecord | undefined = input.open === true && ports.domain.table('tab').get(tabId) === undefined
                ? { id: tabId, spaceId: actor.spaceId, owner: actor.id, fileId: next.id, openedAt: nextTabOpenedAt(), rev: 1 }
                : undefined
              await ports.domain.transaction((tx) => {
                for (const folder of createdFolders) tx.table('file').put(folder.id, folder)
                tx.table('file').put(next.id, next)
                if (tab !== undefined) tx.table('tab').put(tab.id, tab)
              })
              upsertedExisting = { id: next.id, priorBody, folder: false }
              return {
                value: { id: next.id },
                patches: [...createdFolders.map(putFile), putFile(next)],
                effects: tab === undefined ? [] : [{ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev, op: 'put' as const }],
              }
            }

            const leafPath = join(curDir, leafName)
            let adopted: string | undefined
            try {
              if (input.folder === true) {
                try {
                  await mkdir(leafPath)
                } catch (error) {
                  if (errorCode(error) === 'EEXIST' && input.upsert === true) {
                    const info = await lstat(leafPath)
                    if (!info.isDirectory() || info.isSymbolicLink()) throw invalid('file.exists')
                  } else {
                    throw error
                  }
                }
              } else if (input.upsert === true) {
                adopted = await untrackedText(leafPath, leafName)
                await writeFileAtomic(leafPath, body)
              } else {
                await writeNewFileAtomic(leafPath, body)
              }
            } catch (error) {
              if (error instanceof WorkspaceActionInvalid) throw error
              if (errorCode(error) === 'EEXIST') throw invalid('file.exists')
              if (errorCode(error) === 'ENOENT') throw invalid('file.missing')
              throw error
            }

            const row: FileRecord = {
              id: randomUUID(), spaceId: actor.spaceId, parentId: curParentId, name: leafName,
              kind: input.folder === true ? 'folder' : kindOfName(leafName), size: input.folder === true ? 0 : bodyBytes(body),
              mod: ports.now(), rev: 1, ...actor.kind === 'agent' && input.folder !== true ? { by: actor.id } : {},
            }
            const tab: TabRecord | undefined = input.open === true && input.folder !== true
              ? { id: `${actor.id}:${row.id}`, spaceId: actor.spaceId, owner: actor.id, fileId: row.id, openedAt: nextTabOpenedAt(), rev: 1 } : undefined
            await ports.domain.transaction((tx) => {
              for (const folder of createdFolders) tx.table('file').put(folder.id, folder)
              tx.table('file').put(row.id, row)
              if (tab !== undefined) tx.table('tab').put(tab.id, tab)
            })
            forgetWrite(row)
            if (adopted !== undefined) upsertedExisting = { id: row.id, priorBody: adopted, folder: false }
            return {
              value: { id: row.id },
              patches: [...createdFolders.map(putFile), putFile(row)],
              effects: tab === undefined ? [] : [{ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev, op: 'put' as const }],
            }
          }),
          inverse: (outcome) => {
            if (upsertedExisting !== undefined) {
              if (upsertedExisting.folder || upsertedExisting.priorBody === undefined) return undefined
              return { action: 'writeFile', input: { id: upsertedExisting.id, body: upsertedExisting.priorBody, expectedBody: body } }
            }
            const left = input.folder === true ? { expectedEmpty: true } : { expectedBody: body }
            return { action: 'uncreateFile', input: { id: outcome.value.id, ...left } }
          },
        }
      },
    } satisfies ActionDefinition<CreateInput, { id: string }>),
    workspace.registerAction('renameFile', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Rename a file or folder.',
      lockKeys: spaceFilesLockKey,
      input: renameInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        assertName(input.name)
        if (siblingTaken(actor.spaceId, before.parentId, input.name, before.id)) throw invalid('file.exists')
        const directory = writableRootOf(actor)
        return {
          target: { kind: FILE_KIND, id: EntityId(before.id), label: input.name },
          text: { key: 'file.renamed', params: { from: before.name, to: input.name } },
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const current = live(input.id, actor)
            if (siblingTaken(actor.spaceId, current.parentId, input.name, current.id)) throw invalid('file.exists')
            const from = locate(directory, current)
            await assertPlain(from)
            const next: FileRecord = { ...current, name: input.name, rev: current.rev + 1, kind: current.kind === 'folder' ? 'folder' : kindOfName(input.name) }
            await assertFree(locate(directory, next))
            await rename(from, locate(directory, next))
            forgetWrite(current)
            forgetWrite(next)
            const tabs = [...ports.domain.table('tab').entries()].map(([, tab]) => tab).filter(tab => tab.fileId === current.id)
              .map((tab): TabRecord => ({ ...tab, rev: tab.rev + 1 }))
            await ports.domain.transaction((tx) => {
              tx.table('file').put(next.id, next)
              for (const tab of tabs) tx.table('tab').put(tab.id, tab)
            })
            return { value: null, patches: [putFile(next)], effects: tabs.map((tab): EntityPatch => ({ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev, op: 'put' })) }
          }),
          inverse: () => ({ action: 'renameFile', input: { id: before.id, name: before.name } }),
        }
      },
    } satisfies ActionDefinition<RenameInput, null>),
    workspace.registerAction('moveFile', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Move a file or folder to a new parent folder or root.',
      lockKeys: spaceFilesLockKey,
      input: moveInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        assertParent(actor.spaceId, input.parent, actor)
        if (input.parent !== null && subtree(actor.spaceId, before.id).some(row => row.id === input.parent)) throw invalid('file.into-itself')
        if (siblingTaken(actor.spaceId, input.parent, before.name, before.id)) throw invalid('file.exists')
        const directory = writableRootOf(actor)
        return {
          target: target(before),
          text: { key: 'file.moved', params: { name: before.name } },
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const current = live(input.id, actor)
            assertParent(actor.spaceId, input.parent, actor)
            if (input.parent !== null && subtree(actor.spaceId, current.id).some(row => row.id === input.parent)) throw invalid('file.into-itself')
            if (siblingTaken(actor.spaceId, input.parent, current.name, current.id)) throw invalid('file.exists')
            const from = locate(directory, current)
            await assertPlain(from)
            const next: FileRecord = { ...current, parentId: input.parent, rev: current.rev + 1 }
            await assertFree(locate(directory, next))
            await rename(from, locate(directory, next))
            forgetWrite(current)
            forgetWrite(next)
            await ports.domain.transaction((tx) => { tx.table('file').put(next.id, next) })
            return { value: null, patches: [putFile(next)] }
          }),
          inverse: () => ({ action: 'moveFile', input: { id: before.id, parent: before.parentId } }),
        }
      },
    } satisfies ActionDefinition<MoveInput, null>),
    workspace.registerAction('writeFile', {
      authority: 'routine',
      aliases: ['updateFile'],
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Write text content to an existing file.',
      lockKeys: spaceFilesLockKey,
      input: writeInput,
      plan(input, actor, context) {
        // A stored inverse without the text its action left cannot tell an outside edit from that text.
        if (context?.isUndo === true && input.expectedBody === undefined) throw invalid('file.undo-unverifiable')
        const before = live(input.id, actor)
        if (before.kind === 'folder') throw invalid('file.is-folder')
        if (input.expectedRev !== undefined && before.rev !== input.expectedRev) throw invalid('file.version-conflict')
        if (bodyBytes(input.body) > ports.limits.maxInlineBytes) throw invalid('file.too-large')
        const directory = writableRootOf(actor)
        let prior: string | undefined
        return {
          target: target(before),
          text: { key: 'file.written', params: { name: before.name } },
          // Only a viewer's plan reads this: an approved edit request covers this one file.
          viewerGrant: actor.kind === 'human' && ports.space.hasAccessGrant(actor.spaceId, 'file', before.id, actor.id),
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const current = live(input.id, actor)
            if (input.expectedRev !== undefined && current.rev !== input.expectedRev) throw invalid('file.version-conflict')
            const path = locate(directory, current)
            await assertPlain(path)
            if (input.expectedBody !== undefined) await assertUnchanged(path, current, input.expectedBody)
            prior = await textOf(directory, current)
            await writeFileAtomic(path, input.body)
            forgetWrite(current)
            const next: FileRecord = {
              ...current, size: bodyBytes(input.body), mod: ports.now(), rev: current.rev + 1, ...actor.kind === 'agent' ? { by: actor.id } : {},
            }
            await ports.domain.transaction((tx) => { tx.table('file').put(next.id, next) })
            return { value: null, patches: [putFile(next)] }
          }),
          inverse: () => prior === undefined ? undefined : { action: 'writeFile', input: { id: before.id, body: prior, expectedBody: input.body } },
        }
      },
    } satisfies ActionDefinition<WriteInput, null>),
    workspace.registerAction('deleteFile', {
      authority: 'routine',
      aliases: ['removeFile', 'trashFile'],
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Move a file or folder into the Orsus trash.',
      lockKeys: spaceFilesLockKey,
      input: idInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        writableRootOf(actor)
        return {
          target: target(before),
          text: { key: 'file.deleted', params: { name: before.name } },
          ask: { key: 'file.delete-ask', params: { name: before.name } },
          bindings: bindingsOf(actor.spaceId, before.id),
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            return { value: null, ...await trashTree(actor, live(input.id, actor), true) }
          }),
          inverse: () => ({ action: 'restoreFile', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('uncreateFile', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Undo a file creation by moving it into the Orsus trash without notifications.',
      lockKeys: spaceFilesLockKey,
      input: uncreateInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        const directory = writableRootOf(actor)
        return {
          target: target(before),
          text: { key: 'file.uncreated', params: { name: before.name } },
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const current = live(input.id, actor)
            if (input.expectedBody !== undefined || input.expectedEmpty === true) {
              const path = locate(directory, current)
              await assertPlain(path)
              if (input.expectedBody !== undefined) await assertUnchanged(path, current, input.expectedBody)
              if (input.expectedEmpty === true) await assertEmptyFolder(path)
            }
            return { value: null, ...await trashTree(actor, current, false) }
          }),
          inverse: () => ({ action: 'restoreFile', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<UncreateInput, null>),
    workspace.registerAction('restoreFile', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Restore a trashed file or folder from the Orsus trash.',
      lockKeys: spaceFilesLockKey,
      input: idInput,
      plan(input, actor) {
        const root = byId(input.id, actor)
        if (root.trashed?.with !== root.id || root.trashed.slot === undefined) throw invalid('file.not-trash-root')
        if (root.parentId !== null && files().get(root.parentId)?.trashed !== undefined) throw invalid('file.parent-trashed')
        if (siblingTaken(actor.spaceId, root.parentId, root.name)) throw invalid('file.exists')
        const directory = writableRootOf(actor)
        return {
          target: target(root),
          text: { key: 'file.restored', params: { name: root.name } },
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const current = byId(input.id, actor)
            const rows = subtree(actor.spaceId, current.id).filter(row => row.trashed?.with === current.id)
            const from = locate(directory, current)
            const next = rows.map((row): FileRecord => {
              const { trashed: _trashed, ...rest } = row
              return { ...rest, rev: row.rev + 1 }
            })
            const restored = next.find(row => row.id === current.id)!
            await assertFree(locate(directory, restored))
            try { await rename(from, locate(directory, restored)) } catch (error) {
              if (errorCode(error) === 'ENOENT') throw invalid('file.missing')
              throw error
            }
            await rmdir(trashSlot(directory, current.trashed!.slot!)).catch((error: unknown) => {
              if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTEMPTY') throw error
            })
            await ports.domain.transaction((tx) => { for (const row of next) tx.table('file').put(row.id, row) })
            forgetWrite(restored)
            return { value: null, patches: next.map(putFile) }
          }),
          inverse: () => ({ action: 'deleteFile', input: { id: root.id } }),
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('purgeFile', {
      authority: 'sensitive',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Permanently delete a trashed file or folder.',
      lockKeys: spaceFilesLockKey,
      input: idInput,
      plan(input, actor) {
        const root = byId(input.id, actor)
        if (root.trashed?.with !== root.id || root.trashed.slot === undefined) throw invalid('file.not-trash-root')
        const directory = writableRootOf(actor)
        return {
          target: target(root),
          text: { key: 'file.purged', params: { name: root.name } },
          ask: { key: 'file.purge-ask', params: { name: root.name } },
          apply: () => queueOf(actor.spaceId).run(async () => {
            writableRootOf(actor)
            const current = byId(input.id, actor)
            const rows = subtree(actor.spaceId, current.id).filter(row => row.trashed?.with === current.id)
            await rm(trashSlot(directory, current.trashed!.slot!), { recursive: true, force: true })
            await ports.domain.transaction((tx) => { for (const row of rows) tx.table('file').delete(row.id) })
            return { value: null, patches: rows.map((row): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev + 1, op: 'drop' })) }
          }),
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('syncFiles', {
      authority: 'routine',
      area: 'knowledge',
      kind: FILE_KIND,
      summary: 'Reconcile tracked file rows against the mounted directory on disk; reports the entries it could not read.',
      lockKeys: spaceFilesLockKey,
      input: syncInput,
      plan(input, actor) {
        rootOf(actor)
        const folder = input.folder === undefined ? undefined : live(input.folder, actor)
        if (folder !== undefined && folder.kind !== 'folder') throw invalid('file.not-a-folder')
        return {
          target: { kind: FILE_KIND, id: EntityId(folder?.id ?? 'directory') },
          text: { key: 'file.synced' },
          silent: true,
          apply: () => queueOf(actor.spaceId).run(async () => {
            const opened = folder === undefined ? undefined : live(folder.id, actor)
            const { patches, report } = await reconcileDirectory(actor.spaceId, rootOf(actor), opened)
            return { value: report, patches }
          }),
        }
      },
    } satisfies ActionDefinition<SyncInput, FileSyncReport>),
    workspace.registerAction('openTab', {
      authority: 'routine',
      area: 'knowledge',
      kind: TAB_KIND,
      summary: 'Open an editor tab for a file.',
      input: fileIdInput,
      plan(input, actor) {
        const file = live(input.fileId, actor)
        return {
          target: target(file),
          text: { key: 'tab.opened', params: { name: file.name } },
          silent: true,
          apply: async () => {
            const id = `${actor.id}:${file.id}`
            const existing = ports.domain.table('tab').get(id)
            if (existing !== undefined) return { value: null, patches: [] }
            const tab: TabRecord = { id, spaceId: actor.spaceId, owner: actor.id, fileId: file.id, openedAt: nextTabOpenedAt(), rev: 1 }
            await ports.domain.transaction((tx) => { tx.table('tab').put(id, tab) })
            return { value: null, patches: [{ kind: TAB_KIND, id: EntityId(id), rev: 1, op: 'put' }] }
          },
        }
      },
    } satisfies ActionDefinition<FileIdInput, null>),
    workspace.registerAction('closeTab', {
      authority: 'routine',
      area: 'knowledge',
      kind: TAB_KIND,
      summary: 'Close an open editor tab for a file.',
      input: fileIdInput,
      plan(input, actor) {
        return {
          target: { kind: FILE_KIND, id: EntityId(input.fileId) },
          text: { key: 'tab.closed' },
          silent: true,
          apply: async () => {
            const id = `${actor.id}:${input.fileId}`
            const existing = ports.domain.table('tab').get(id)
            if (existing === undefined || existing.spaceId !== actor.spaceId) return { value: null, patches: [] }
            await ports.domain.transaction((tx) => { tx.table('tab').delete(id) })
            return { value: null, patches: [{ kind: TAB_KIND, id: EntityId(id), rev: existing.rev + 1, op: 'drop' }] }
          },
        }
      },
    } satisfies ActionDefinition<FileIdInput, null>),
    workspace.registerAction('dismissNotice', {
      authority: 'routine',
      area: 'knowledge',
      kind: NOTICE_KIND,
      summary: 'Dismiss a workspace notification.',
      input: noticeIdInput,
      plan(input, actor) {
        const row = ports.domain.table('notice').get(input.id)
        if (row === undefined || row.spaceId !== actor.spaceId || row.recipient !== actor.id || row.archivedAt !== undefined) throw invalid('notice.not-found')
        return {
          target: { kind: NOTICE_KIND, id: EntityId(row.id) },
          text: { key: 'notice.dismissed' },
          silent: true,
          apply: async () => {
            await ports.domain.transaction((tx) => { tx.table('notice').put(row.id, { ...row, archivedAt: ports.now(), rev: row.rev + 1 }) })
            return { value: null, patches: [{ kind: NOTICE_KIND, id: EntityId(row.id), rev: row.rev + 1, op: 'drop' }] }
          },
        }
      },
    } satisfies ActionDefinition<NoticeIdInput, null>),
  ]
  return {
    dispose: () => {
      disposed = true
      for (const dispose of disposers) dispose()
    },
    syncSpace,
    touch,
  }
}
