/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/**
 * The `file` kind: files and folders of a Space's mounted directory with identities that survive rename and move, a
 * restorable DSH trash, and the file actions. The directory on disk is the owner of the bytes; the `file` table owns identity,
 * trash state, and the agent that wrote last.
 * @module @moonweaveai/dsh-experimental-workspace-knowledge/files
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type Binding, type EntityFilter, type EntityPage, type EntityPatch, type KindAdapter,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { DOC_KIND, fileReferencesOf, isDoc } from './docs.ts'
import type { KnowledgePorts } from './ports.ts'
import { FILE_KINDS, type FileRecord, type NoticeRow, type TabRecord } from './schema.ts'

/** Kind name of the file entity. */
export const FILE_KIND = 'file'
/** Kind name of the editor tab entity. */
export const TAB_KIND = 'tab'
/** Kind name of the notice entity. */
export const NOTICE_KIND = 'notice'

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
const ILLEGAL_NAME = /[\\/:*?"<>|\0]/

/** Serializes the file actions of one Host so a disk change and its rows never interleave. */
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
 * @returns disposer and background `syncSpace` helper.
 */
export function mountFiles(workspace: WorkspaceDomainService, ports: KnowledgePorts): FilesRegistration {
  const queue = new Queue()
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
  /** Absolute location of a row: its place in the directory, or, for the root of a trashed subtree, its place under the trash slot. */
  const locate = (root: string, row: FileRecord): string => {
    const names = chain(row)
    if (row.trashed === undefined) return join(root, ...names.map(item => item.name))
    const start = names.findIndex(item => item.id === row.trashed!.with)
    return join(root, ports.limits.trashDirectory, files().get(row.trashed.with)!.trashed!.slot!, ...names.slice(start).map(item => item.name))
  }
  const subtree = (spaceId: string, rootId: string): FileRecord[] => {
    const rows = rowsOf(spaceId)
    const out = [rows.find(row => row.id === rootId)!]
    for (let index = 0; index < out.length; index += 1) out.push(...rows.filter(row => row.parentId === out[index]!.id))
    return out
  }
  const siblingTaken = (spaceId: string, parentId: string | null, name: string, except?: string): boolean =>
    rowsOf(spaceId).some(row => row.trashed === undefined && row.parentId === parentId && row.id !== except && row.name.toLowerCase() === name.toLowerCase())
  const assertName = (name: string): void => {
    if (name.trim() === '' || name === '.' || name === '..' || ILLEGAL_NAME.test(name) || name === '.git' || name === ports.limits.trashDirectory) {
      throw invalid('file.bad-name')
    }
  }
  const assertParent = (spaceId: string, parent: string | null, actor: WorkspaceActor): void => {
    if (parent === null) return
    const row = live(parent, actor)
    if (row.kind !== 'folder' || row.spaceId !== spaceId) throw invalid('file.not-a-folder')
  }
  const bodyBytes = (body: string): number => Buffer.byteLength(body, 'utf8')
  const entity = (row: FileRecord, root: string | undefined, withBody: boolean): WorkspaceEntity => {
    let body: string | undefined
    if (withBody && root !== undefined && row.trashed === undefined && TEXT_KINDS.has(row.kind) && row.size <= ports.limits.maxInlineBytes) {
      try { body = readFileSync(locate(root, row), 'utf8') } catch (error) { if (errorCode(error) !== 'ENOENT') throw error }
    }
    return {
      id: EntityId(row.id),
      rev: row.rev,
      name: row.name,
      kind: row.kind,
      parent: row.parentId,
      size: body === undefined ? row.size : bodyBytes(body),
      mod: row.mod,
      ...row.by === undefined ? {} : { by: row.by },
      ...row.trashed === undefined ? {} : { trashed: true, trashedWith: row.trashed.with, trashedAt: row.trashed.at, trashedBy: row.trashed.by },
      ...body === undefined ? {} : { body },
    }
  }
  const putFile = (row: FileRecord): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev, op: 'put' })
  const target = (row: FileRecord) => ({ kind: FILE_KIND, id: EntityId(row.id), label: row.name })

  const fileAdapter: KindAdapter = {
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const rows = rowsOf(actor.spaceId).toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(row => row.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return { items: page.map(row => entity(row, undefined, false)), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = files().get(id)
      return row === undefined || row.spaceId !== actor.spaceId ? undefined : entity(row, ports.rootOf(actor.spaceId), true)
    },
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

  const reconcileDirectory = async (spaceId: string, directory: string): Promise<EntityPatch[]> => {
    const skip = new Set(['.git', 'node_modules', ports.limits.trashDirectory])
    const rows = rowsOf(spaceId)
    const seen = new Set<string>()
    const upserts: FileRecord[] = []
    let scanned = 0
    const walk = async (parentId: string | null, dir: string): Promise<void> => {
      if (disposed) return
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
        if (errorCode(error) === 'ENOENT') return
        throw error
      }
      for (const entry of entries) {
        if (isDisposed()) return
        if (skip.has(entry.name) || entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory()) || ILLEGAL_NAME.test(entry.name)) continue
        if (scanned >= ports.limits.fileScanLimit) return
        scanned += 1
        const path = join(dir, entry.name)
        const info = await stat(path)
        const existing = rows.find(row => row.trashed === undefined && row.parentId === parentId && row.name === entry.name)
        const kind: FileKind = entry.isDirectory() ? 'folder' : kindOfName(entry.name)
        const size = entry.isDirectory() ? 0 : info.size
        const mod = Math.floor(info.mtimeMs)
        const row: FileRecord = existing === undefined
          ? { id: randomUUID(), spaceId, parentId, name: entry.name, kind, size, mod, rev: 1 }
          : { ...existing, kind, size, mod, rev: existing.rev + 1 }
        seen.add(row.id)
        if (existing === undefined || existing.kind !== kind || existing.size !== size || existing.mod !== mod) upserts.push(row)
        if (entry.isDirectory()) await walk(row.id, path)
      }
    }
    await walk(null, directory)
    if (disposed) return []
    const gone = scanned >= ports.limits.fileScanLimit ? [] : rows.filter(row => row.trashed === undefined && !seen.has(row.id))
    const goneTabs = [...ports.domain.table('tab').entries()].map(([, tab]) => tab).filter(tab => gone.some(row => row.id === tab.fileId))
    await ports.domain.transaction((tx) => {
      for (const row of upserts) tx.table('file').put(row.id, row)
      for (const row of gone) tx.table('file').delete(row.id)
      for (const tab of goneTabs) tx.table('tab').delete(tab.id)
    })
    return [
      ...upserts.map(putFile),
      ...gone.map((row): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev + 1, op: 'drop' })),
      ...goneTabs.map((tab): EntityPatch => ({ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev + 1, op: 'drop' })),
    ]
  }

  const reconcile = async (actor: WorkspaceActor): Promise<EntityPatch[]> =>
    reconcileDirectory(actor.spaceId, rootOf(actor))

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

  const syncSpace = (spaceId: string): Promise<void> => queue.run(async () => {
    if (disposed) return
    const directory = ports.rootOf(spaceId)
    const patches = directory === undefined ? await clearDetached(spaceId) : await reconcileDirectory(spaceId, directory)
    if (!isDisposed() && patches.length > 0) workspace.announce(spaceId, patches)
  })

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
    try { return await readFile(locate(root, row), 'utf8') } catch (error) {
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

  const createInput = z.object({
    name: z.string(), parent: z.string().min(1).nullable().optional(), folder: z.boolean().optional(),
    body: z.string().optional(), open: z.boolean().optional(),
  })
  const renameInput = z.object({ id: z.string().min(1), name: z.string() })
  const moveInput = z.object({ id: z.string().min(1), parent: z.string().min(1).nullable() })
  const writeInput = z.object({ id: z.string().min(1), body: z.string() })
  const idInput = z.object({ id: z.string().min(1) })
  const fileIdInput = z.object({ fileId: z.string().min(1) })
  const emptyInput = z.object({})

  const disposers = [
    workspace.registerKind(FILE_KIND, fileAdapter),
    workspace.registerKind(TAB_KIND, tabAdapter),
    workspace.registerKind(NOTICE_KIND, noticeAdapter),
    workspace.registerAction('createFile', {
      authority: 'routine',
      input: createInput,
      plan(input, actor) {
        assertName(input.name)
        assertParent(actor.spaceId, input.parent ?? null, actor)
        if (siblingTaken(actor.spaceId, input.parent ?? null, input.name)) throw invalid('file.exists')
        if (input.folder !== true && bodyBytes(input.body ?? '') > ports.limits.maxInlineBytes) throw invalid('file.too-large')
        const directory = rootOf(actor)
        return {
          target: { kind: FILE_KIND, id: EntityId(input.name), label: input.name },
          text: { key: input.folder === true ? 'file.created-folder' : 'file.created', params: { name: input.name } },
          apply: () => queue.run(async () => {
            if (siblingTaken(actor.spaceId, input.parent ?? null, input.name)) throw invalid('file.exists')
            const parent = input.parent == null ? undefined : live(input.parent, actor)
            const path = join(parent === undefined ? directory : locate(directory, parent), input.name)
            try {
              if (input.folder === true) await mkdir(path)
              else await writeFile(path, input.body ?? '', { flag: 'wx' })
            } catch (error) {
              if (errorCode(error) === 'EEXIST') throw invalid('file.exists')
              if (errorCode(error) === 'ENOENT') throw invalid('file.missing')
              throw error
            }
            const row: FileRecord = {
              id: randomUUID(), spaceId: actor.spaceId, parentId: input.parent ?? null, name: input.name,
              kind: input.folder === true ? 'folder' : kindOfName(input.name), size: input.folder === true ? 0 : bodyBytes(input.body ?? ''),
              mod: ports.now(), rev: 1, ...actor.kind === 'agent' && input.folder !== true ? { by: actor.id } : {},
            }
            const tab: TabRecord | undefined = input.open === true && input.folder !== true
              ? { id: `${actor.id}:${row.id}`, spaceId: actor.spaceId, owner: actor.id, fileId: row.id, openedAt: nextTabOpenedAt(), rev: 1 } : undefined
            await ports.domain.transaction((tx) => {
              tx.table('file').put(row.id, row)
              if (tab !== undefined) tx.table('tab').put(tab.id, tab)
            })
            return {
              value: { id: row.id },
              patches: [putFile(row)],
              effects: tab === undefined ? [] : [{ kind: TAB_KIND, id: EntityId(tab.id), rev: tab.rev, op: 'put' as const }],
            }
          }),
          inverse: outcome => ({ action: 'uncreateFile', input: { id: outcome.value.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, { id: string }>),
    workspace.registerAction('renameFile', {
      authority: 'routine',
      input: renameInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        assertName(input.name)
        if (siblingTaken(actor.spaceId, before.parentId, input.name, before.id)) throw invalid('file.exists')
        const directory = rootOf(actor)
        return {
          target: { kind: FILE_KIND, id: EntityId(before.id), label: input.name },
          text: { key: 'file.renamed', params: { from: before.name, to: input.name } },
          apply: () => queue.run(async () => {
            const current = live(input.id, actor)
            if (siblingTaken(actor.spaceId, current.parentId, input.name, current.id)) throw invalid('file.exists')
            const from = locate(directory, current)
            await assertPlain(from)
            const next: FileRecord = { ...current, name: input.name, rev: current.rev + 1, kind: current.kind === 'folder' ? 'folder' : kindOfName(input.name) }
            await assertFree(locate(directory, next))
            await rename(from, locate(directory, next))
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
    } satisfies ActionDefinition<z.infer<typeof renameInput>, null>),
    workspace.registerAction('moveFile', {
      authority: 'routine',
      input: moveInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        assertParent(actor.spaceId, input.parent, actor)
        if (input.parent !== null && subtree(actor.spaceId, before.id).some(row => row.id === input.parent)) throw invalid('file.into-itself')
        if (siblingTaken(actor.spaceId, input.parent, before.name, before.id)) throw invalid('file.exists')
        const directory = rootOf(actor)
        return {
          target: target(before),
          text: { key: 'file.moved', params: { name: before.name } },
          apply: () => queue.run(async () => {
            const current = live(input.id, actor)
            const from = locate(directory, current)
            await assertPlain(from)
            const next: FileRecord = { ...current, parentId: input.parent, rev: current.rev + 1 }
            await assertFree(locate(directory, next))
            await rename(from, locate(directory, next))
            await ports.domain.transaction((tx) => { tx.table('file').put(next.id, next) })
            return { value: null, patches: [putFile(next)] }
          }),
          inverse: () => ({ action: 'moveFile', input: { id: before.id, parent: before.parentId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof moveInput>, null>),
    workspace.registerAction('writeFile', {
      authority: 'routine',
      input: writeInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        if (before.kind === 'folder') throw invalid('file.is-folder')
        if (bodyBytes(input.body) > ports.limits.maxInlineBytes) throw invalid('file.too-large')
        const directory = rootOf(actor)
        let prior: string | undefined
        return {
          target: target(before),
          text: { key: 'file.written', params: { name: before.name } },
          apply: () => queue.run(async () => {
            const current = live(input.id, actor)
            const path = locate(directory, current)
            await assertPlain(path)
            prior = await textOf(directory, current)
            await writeFile(path, input.body)
            const next: FileRecord = {
              ...current, size: bodyBytes(input.body), mod: ports.now(), rev: current.rev + 1, ...actor.kind === 'agent' ? { by: actor.id } : {},
            }
            await ports.domain.transaction((tx) => { tx.table('file').put(next.id, next) })
            return { value: null, patches: [putFile(next)] }
          }),
          inverse: () => prior === undefined ? undefined : { action: 'writeFile', input: { id: before.id, body: prior } },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof writeInput>, null>),
    workspace.registerAction('deleteFile', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        rootOf(actor)
        return {
          target: target(before),
          text: { key: 'file.deleted', params: { name: before.name } },
          ask: { key: 'file.delete-ask', params: { name: before.name } },
          bindings: bindingsOf(actor.spaceId, before.id),
          apply: () => queue.run(async () => ({ value: null, ...await trashTree(actor, live(input.id, actor), true) })),
          inverse: () => ({ action: 'restoreFile', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('uncreateFile', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = live(input.id, actor)
        rootOf(actor)
        return {
          target: target(before),
          text: { key: 'file.uncreated', params: { name: before.name } },
          apply: () => queue.run(async () => ({ value: null, ...await trashTree(actor, live(input.id, actor), false) })),
          inverse: () => ({ action: 'restoreFile', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('restoreFile', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const root = byId(input.id, actor)
        if (root.trashed?.with !== root.id || root.trashed.slot === undefined) throw invalid('file.not-trash-root')
        if (root.parentId !== null && files().get(root.parentId)?.trashed !== undefined) throw invalid('file.parent-trashed')
        if (siblingTaken(actor.spaceId, root.parentId, root.name)) throw invalid('file.exists')
        const directory = rootOf(actor)
        return {
          target: target(root),
          text: { key: 'file.restored', params: { name: root.name } },
          apply: () => queue.run(async () => {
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
            await rmdir(join(directory, ports.limits.trashDirectory, current.trashed!.slot!)).catch((error: unknown) => {
              if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTEMPTY') throw error
            })
            await ports.domain.transaction((tx) => { for (const row of next) tx.table('file').put(row.id, row) })
            return { value: null, patches: next.map(putFile) }
          }),
          inverse: () => ({ action: 'deleteFile', input: { id: root.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('purgeFile', {
      authority: 'sensitive',
      input: idInput,
      plan(input, actor) {
        const root = byId(input.id, actor)
        if (root.trashed?.with !== root.id || root.trashed.slot === undefined) throw invalid('file.not-trash-root')
        const directory = rootOf(actor)
        return {
          target: target(root),
          text: { key: 'file.purged', params: { name: root.name } },
          ask: { key: 'file.purge-ask', params: { name: root.name } },
          apply: () => queue.run(async () => {
            const current = byId(input.id, actor)
            const rows = subtree(actor.spaceId, current.id).filter(row => row.trashed?.with === current.id)
            await rm(join(directory, ports.limits.trashDirectory, current.trashed!.slot!), { recursive: true, force: true })
            await ports.domain.transaction((tx) => { for (const row of rows) tx.table('file').delete(row.id) })
            return { value: null, patches: rows.map((row): EntityPatch => ({ kind: FILE_KIND, id: EntityId(row.id), rev: row.rev + 1, op: 'drop' })) }
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('syncFiles', {
      authority: 'routine',
      input: emptyInput,
      plan(_input, actor) {
        rootOf(actor)
        return {
          target: { kind: FILE_KIND, id: EntityId('directory') },
          text: { key: 'file.synced' },
          silent: true,
          apply: () => queue.run(async () => ({ value: null, patches: await reconcile(actor) })),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof emptyInput>, null>),
    workspace.registerAction('openTab', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof fileIdInput>, null>),
    workspace.registerAction('closeTab', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof fileIdInput>, null>),
    workspace.registerAction('dismissNotice', {
      authority: 'routine',
      input: idInput,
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return {
    dispose: () => {
      disposed = true
      for (const dispose of disposers) dispose()
    },
    syncSpace,
  }
}
