/** Mounted project adapter: source bytes remain on disk; identities, observations,
 * retained versions, and mutation intents belong to the data-files domain.
 * @module @moonweaveai/orsus-data-files/adapter
 */
import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { opendir, writeFile, mkdir, mkdtemp, rm, chmod, link } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join, posix } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { WorkspaceId, namesRepositoryMetadata } from '@moonweaveai/orsus-workspace'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import type { DataAccess, DataAdapter, DataCapabilities, DataContent, DataFailure, DataListOptions, DataObject, DataOperation,
  DataOperationReceipt, DataPage, DataReadOptions, DataReference, DataResult, DataTarget, DataVersion } from '@moonweaveai/orsus-data-tree'
import type { Config } from './index.ts'
import { fileDomainSpec, type FileIdentity, type FileIntent, type FileState, type FileVersion } from './spec.ts'
import { digest, FileSourceError, hasCode, inspect, readExact, relativeName, tokenOf, verifyParents } from './disk.ts'

/** Source provider instance; its operation queue drains before the domain closes. */
export class FilesAdapter implements DataAdapter {
  readonly sourceKind = 'files'
  readonly capabilities: DataCapabilities = { read: true, write: true, atomicReplace: true, conditionalWrite: false,
    rename: true, watch: false, historicalRead: true, contentSnapshot: true, stableIdentity: true, streaming: false }
  private pending: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private readonly ctx: Context, private readonly config: Config, private readonly domain: Domain<typeof fileDomainSpec>) {}

  /**
   * Stop admission and drain source operations before releasing persistent state.
   * @returns resolution when source I/O has settled.
   */
  async close(): Promise<void> { this.closed = true; await this.pending; await this.domain.close() }

  async authorize(access: DataAccess, target: DataTarget, action: 'read' | 'write'): Promise<boolean> {
    try { await this.root(access, target, action); return true } catch (error) {
      if (error instanceof FileSourceError || (error instanceof Error && 'code' in error)) return false
      throw error
    }
  }

  stat(access: DataAccess, reference: DataReference): Promise<DataResult<DataObject>> {
    return this.query(async () => this.resolve(access, reference))
  }

  locate(access: DataAccess, scope: DataTarget, path: string): Promise<DataResult<DataObject>> {
    return this.query(async () => {
      const root = await this.root(access, scope, 'read')
      const identity = await this.observeIdentity(scope.scopeId, root, path)
      await this.root(access, this.target(identity), 'read')
      return this.object(identity)
    })
  }

  list(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataObject>>> {
    return this.query(async () => {
      const root = await this.root(access, target, 'read')
      const parent = await this.current(target, root)
      if (parent.kind !== 'container' || parent.deleted) throw new FileSourceError('not_found', 'The project directory is unavailable.')
      const entry = await inspect(root, parent.path)
      if (!entry.info?.isDirectory()) throw new FileSourceError('conflict', 'The project directory changed.')
      const names: string[] = []
      const directory = await opendir(entry.absolute)
      for await (const child of directory) {
        if (!child.name.startsWith('.orsus-data-trash-')) names.push(child.name)
        if (names.length > this.config.maxDirectoryEntries) throw new FileSourceError('unsupported', 'The directory exceeds the configured scan budget; narrow the project scope.')
      }
      names.sort()
      await verifyParents(entry)
      const revision = digest(JSON.stringify([tokenOf(entry.info), names]))
      const start = this.cursor(options, revision)
      const count = Math.min(options.limit, this.config.maxListEntries)
      const observed: FileIdentity[] = []
      let reconciled = this.state
      for (const name of names.slice(start, start + count)) {
        const childPath = parent.path === '' ? name : `${parent.path}/${name}`
        const disk = await inspect(root, childPath)
        if (disk.info === undefined) throw new FileSourceError('conflict', 'A directory entry disappeared during reconciliation.')
        const record = this.recordObservation(reconciled, target.scopeId, childPath, disk.info)
        observed.push(record.identity)
        reconciled = record.state
      }
      // A bounded directory rescan observes disappearance even when watcher events were lost.
      const known = this.state.identities.filter(item => item.scope === target.scopeId && !item.deleted
        && item.path !== parent.path && posix.dirname(item.path) === (parent.path === '' ? '.' : parent.path))
      const vanished = known.filter(item => !names.includes(posix.basename(item.path)))
      if (vanished.length > 0) reconciled = { ...reconciled, identities: reconciled.identities.map(item =>
        vanished.some(old => old.id === item.id) ? { ...item, deleted: true, confidence: 'observed' } : item) }
      if (reconciled !== this.state) await this.save(reconciled)
      const items: DataObject[] = []
      for (const child of observed) if (await this.authorize(access, this.target(child), 'read')) items.push(this.object(child))
      await this.root(access, target, 'read')
      return { items, revision, completeness: items.length < Math.min(count, names.length - start) ? 'partial' : 'complete',
        ...(start + count < names.length ? { nextCursor: JSON.stringify([revision, start + count]) } : {}) }
    })
  }

  read(access: DataAccess, reference: DataReference, options: DataReadOptions): Promise<DataResult<DataContent>> {
    return this.query(async () => {
      const object = await this.resolve(access, reference)
      if (reference.selection.mode === 'current' && object.deleted) throw new FileSourceError('not_found', 'The current project file no longer exists.')
      const version = this.version(object.version.versionId)
      let bytes: Buffer
      if (version.retained !== undefined) bytes = Buffer.from(version.retained, 'base64')
      else {
        const root = await this.root(access, reference.target, 'read')
        const identity = this.identity(reference.target)
        if (identity.deleted || identity.version !== version.id) throw new FileSourceError('version_unavailable', 'This historical file version has no retained bytes.')
        const read = await readExact(await inspect(root, identity.path), this.config.maxReadBytes)
        if (read.token !== version.token) throw new FileSourceError('conflict', 'The requested file version changed.')
        bytes = read.bytes
        if (version.digest === undefined) await this.save({ ...this.state, versions: this.state.versions.map(item =>
          item.id === version.id ? { ...item, digest: digest(bytes) } : item) })
      }
      await this.root(access, reference.target, 'read')
      const maxBytes = Math.min(options.maxBytes, this.config.maxReadBytes)
      const content = bytes.subarray(options.offset, options.offset + maxBytes)
      let rendered = content.toString('base64'), encoding: DataContent['encoding'] = 'base64'
      if (!content.includes(0)) {
        try { rendered = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content); encoding = 'utf8' }
        catch (error) { if (!(error instanceof TypeError)) throw error }
      }
      return { object: { ...object, version: this.metadata(this.version(version.id)) }, content: rendered, encoding, offset: options.offset,
        totalBytes: bytes.length, truncated: options.offset + content.length < bytes.length }
    })
  }

  history(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataVersion>>> {
    return this.query(async () => {
      const root = await this.root(access, target, 'read')
      try { await this.current(target, root) } catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
      const versions = this.state.versions.filter(item => item.scope === target.scopeId && item.objectId === target.objectId).reverse()
      const revision = digest(versions.map(item => item.id).join(','))
      const start = this.cursor(options, revision)
      const count = Math.min(options.limit, this.config.maxListEntries)
      return { items: versions.slice(start, start + count).map(item => this.metadata(item)), revision,
        completeness: 'complete',
        ...(start + count < versions.length ? { nextCursor: JSON.stringify([revision, start + count]) } : {}) }
    })
  }

  retain(access: DataAccess, reference: DataReference, options?: { readonly maxBytes: number }): Promise<DataResult<DataObject>> {
    return this.query(async () => {
      const object = await this.resolve(access, reference)
      if (reference.selection.mode === 'current' && object.deleted) throw new FileSourceError('not_found', 'The current project file no longer exists.')
      const version = this.version(object.version.versionId)
      if (object.kind !== 'file') return object
      if (version.retained !== undefined) return object
      const root = await this.root(access, reference.target, 'read')
      const maxBytes = Math.min(this.config.maxRetainedFileBytes, this.config.maxReadBytes,
        options === undefined ? this.config.maxRetainedFileBytes : options.maxBytes)
      const read = await readExact(await inspect(root, object.path ?? ''), maxBytes)
      if (read.token !== version.token) throw new FileSourceError('conflict', 'The exact file version changed before retention.')
      const bytesHeld = this.state.versions.reduce((sum, item) => sum + (item.retained === undefined ? 0 : Buffer.byteLength(item.retained, 'base64')), 0)
      if (bytesHeld + read.bytes.length > this.config.maxRetainedBytes) {
        throw new FileSourceError('unsupported', 'The retained-file content budget is exhausted.')
      }
      await this.root(access, reference.target, 'read')
      await this.save({ ...this.state, versions: this.state.versions.map(item => item.id === version.id
        ? { ...item, retained: read.bytes.toString('base64'), digest: digest(read.bytes) } : item) })
      return { ...object, version: this.metadata(this.version(version.id)) }
    })
  }

  apply(access: DataAccess, operation: DataOperation, requestId: string): Promise<DataOperationReceipt> {
    return this.exclusive(async () => {
      const key = JSON.stringify([requestId, operation.operationId])
      const fingerprint = this.fingerprint(operation)
      const prior = this.state.intents.find(item => item.key === key)
      if (prior !== undefined) {
        if (prior.fingerprint !== fingerprint || prior.actorId !== access.actorId) return this.failed(operation, 'conflict', 'The request identity was reused with different parameters or principal.')
        return this.reconcileIntent(access, operation, prior)
      }
      try {
        const root = await this.root(access, operation.target, 'write')
        if (operation.target.objectId === 'root' && operation.type !== 'create') throw new FileSourceError('invalid_request', 'The mount root cannot be changed.')
        const current = await this.current(operation.target, root)
        this.refuseRepositoryMetadata(current.path)
        const creating = operation.type === 'create'
        if (current.deleted && operation.type !== 'restore') throw new FileSourceError('conflict', 'Restore the trashed object before changing it.')
        if (operation.expectedVersion === undefined || operation.expectedVersion !== current.version) throw new FileSourceError('conflict', 'Supply the current project object version before changing it.')
        let next = current
        let destination = current.path
        let bytes: Buffer | undefined
        let kind: FileIntent['kind']
        if (creating) {
          if (current.kind !== 'container') throw new FileSourceError('invalid_request', 'Create requires a directory target.')
          const name = this.basename(operation.name)
          destination = current.path === '' ? name : `${current.path}/${name}`
          this.refuseRepositoryMetadata(destination)
          const absent = await inspect(root, destination, true)
          if (absent.info !== undefined) throw new FileSourceError('conflict', 'The destination already exists.')
          next = { id: randomUUID(), scope: current.scope, path: destination, kind: operation.objectKind === 'container' ? 'container' : 'file', token: '', version: '', deleted: false, confidence: 'confirmed' }
          kind = 'write'; if (next.kind === 'file') bytes = this.content(operation)
        } else if (operation.type === 'edit' || (operation.type === 'restore' && operation.restoreVersionId !== undefined)) {
          if (current.deleted) throw new FileSourceError('unsupported', 'Restore the trashed object before restoring a retained content version.')
          if (current.kind !== 'file') throw new FileSourceError('unsupported', 'Only regular files support content replacement.')
          if (operation.type === 'restore') {
            const restoreVersionId = operation.restoreVersionId
            if (restoreVersionId === undefined) throw new FileSourceError('invalid_request', 'Restore requires an exact retained version.')
            const previous = this.version(restoreVersionId)
            if (previous.objectId !== current.id || previous.scope !== current.scope || previous.retained === undefined) throw new FileSourceError('unsupported', 'The selected version has no retained file bytes.')
            bytes = Buffer.from(previous.retained, 'base64')
          } else bytes = this.content(operation)
          kind = 'write'
        } else if (operation.type === 'move' || operation.type === 'rename') {
          const parent = operation.destination === undefined ? undefined : await this.current(operation.destination, await this.root(access, operation.destination, 'write'))
          if (operation.destination !== undefined && (operation.destination.scopeId !== current.scope || parent?.kind !== 'container')) throw new FileSourceError('invalid_request', 'Move requires a directory in the same mount.')
          const parentPath = parent?.path ?? (posix.dirname(current.path) === '.' ? '' : posix.dirname(current.path))
          destination = parentPath === '' ? this.basename(operation.name ?? posix.basename(current.path)) : `${parentPath}/${this.basename(operation.name ?? posix.basename(current.path))}`
          if (destination === current.path || destination.startsWith(`${current.path}/`)) throw new FileSourceError('invalid_request', 'The destination must differ and cannot be inside the moved directory.')
          this.refuseRepositoryMetadata(destination)
          const absent = await inspect(root, destination, true)
          if (absent.info !== undefined) throw new FileSourceError('conflict', 'The destination already exists.')
          kind = 'move'; next = { ...current, path: destination, confidence: 'confirmed' }
        } else if (operation.type === 'delete') {
          destination = `.orsus-data-trash-${randomUUID()}`
          kind = 'trash'; next = { ...current, deleted: true, trashPath: destination, confidence: 'confirmed' }
        } else if (operation.type === 'restore' && current.deleted && current.trashPath !== undefined) {
          const absent = await inspect(root, current.path, true)
          if (absent.info !== undefined) throw new FileSourceError('conflict', 'The original location is occupied.')
          kind = 'restore'; destination = current.path; next = { ...current, deleted: false }
          delete next.trashPath
        } else throw new FileSourceError('unsupported', 'This project-file operation is not supported.')
        if (bytes !== undefined && bytes.length > this.config.maxReadBytes) throw new FileSourceError('unsupported', 'The replacement exceeds the configured file byte budget.')
        const source = kind === 'restore' ? current.trashPath : current.path
        if (source === undefined) throw new FileSourceError('source_unavailable', 'The trashed file location is unavailable.')
        const entries = this.state.identities.filter(item => item.scope === current.scope && (item.id === current.id || item.path.startsWith(`${current.path}/`)))
        if (current.kind === 'container' && !creating) for (const child of entries) await this.root(access, this.target(child), 'write')
        const identities = creating ? [next] : entries.map(item => item.id === current.id ? next : {
          ...item, path: kind === 'move' ? `${destination}${item.path.slice(current.path.length)}` : item.path,
          deleted: kind === 'trash' ? true : kind === 'restore' ? false : item.deleted,
          ...(kind === 'trash' ? { trashPath: `${destination}${item.path.slice(current.path.length)}` } : {}),
          confidence: 'confirmed' as const,
        })
        const intent: FileIntent = { key, fingerprint, actorId: access.actorId, operationId: operation.operationId, scope: current.scope,
          objectId: next.id, source, destination, kind, state: 'prepared', identities, ...(bytes === undefined ? {} : { digest: digest(bytes) }) }
        if (this.state.versions.length + identities.length > this.config.maxVersions || (creating && this.state.identities.length + 1 > this.config.maxObjects)) throw new FileSourceError('unsupported', 'The project index budget cannot retain this mutation result.')
        await this.save({ ...this.state, intents: [...this.state.intents, intent] })
        await this.root(access, operation.target, 'write')
        if (operation.destination !== undefined) await this.root(access, operation.destination, 'write')
        if (!creating) for (const child of intent.identities) await this.root(access, this.target(child), 'write')
        const from = await inspect(root, source, creating, kind === 'restore')
        const to = await inspect(root, destination, true, kind === 'trash')
        await verifyParents(from); await verifyParents(to)
        if (!creating && kind !== 'restore' && from.info !== undefined && tokenOf(from.info) !== current.token) throw new FileSourceError('conflict', 'The file changed before publication.')
        if (bytes !== undefined) {
          const staging = await mkdtemp(join(dirname(to.absolute), '.orsus-data-stage-'))
          const temp = join(staging, 'content')
          try {
            await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
            await chmod(temp, creating || from.info === undefined ? 0o600 : Number(from.info.mode & 0o777n))
            await verifyParents(to)
            if (creating) await link(temp, to.absolute)
            else await renameWithRetry(temp, to.absolute)
          } finally { await rm(staging, { recursive: true, force: true }) }
        } else if (creating && next.kind === 'container') await mkdir(to.absolute, { mode: 0o700 })
        else await renameWithRetry(from.absolute, to.absolute)
        await verifyParents(from); await verifyParents(to)
        return await this.finish(access, operation, intent, root)
      } catch (error) {
        const intent = this.state.intents.find(item => item.key === key)
        if (intent !== undefined) {
          await this.save({ ...this.state, intents: this.state.intents.map(item => item.key === key ? { ...item, state: 'unknown_outcome' } : item) })
          return { operationId: operation.operationId, status: 'unknown_outcome', failure: { status: 'unknown_outcome', message: 'The project mutation requires source reconciliation; its side effects will not be replayed.' } }
        }
        const failure = this.failure(error)
        return { operationId: operation.operationId, status: 'failed', failure }
      }
    })
  }

  // The lexical path suffices: parents may not be links, and a mutation replaces a final link without following it.
  private refuseRepositoryMetadata(path: string): void {
    if (namesRepositoryMetadata(path)) throw new FileSourceError('forbidden',
      'Git metadata (.git) cannot be changed from the linked project. Nothing was changed; use Git to change it.')
  }

  reconcile(access: DataAccess, operation: DataOperation, requestId: string): Promise<DataOperationReceipt> {
    return this.exclusive(async () => {
      const intent = this.state.intents.find(item => item.key === JSON.stringify([requestId, operation.operationId]))
      if (intent === undefined) return this.failed(operation, 'not_found', 'No durable source mutation intent exists.')
      if (intent.actorId !== access.actorId || intent.fingerprint !== this.fingerprint(operation)) return this.failed(operation, 'conflict', 'The mutation parameters or principal differ from the durable intent.')
      return this.reconcileIntent(access, operation, intent)
    })
  }

  private async reconcileIntent(access: DataAccess, operation: DataOperation, intent: FileIntent): Promise<DataOperationReceipt> {
    try {
      const root = await this.root(access, operation.target, 'write')
      if (intent.state === 'complete') {
        const identity = intent.identities.find(item => item.id === intent.objectId)
        if (identity === undefined) throw new FileSourceError('source_unavailable', 'The completed mutation receipt has no result object.')
        return { operationId: operation.operationId, status: 'complete', object: this.object(identity) }
      }
      if (intent.kind === 'write' && intent.digest === undefined) return this.uncertain(operation)
      const destination = await inspect(root, intent.destination, true, intent.kind === 'trash')
      if (destination.info === undefined) return this.uncertain(operation)
      if (intent.kind === 'write' && intent.digest !== undefined) {
        const read = await readExact(destination, this.config.maxReadBytes)
        if (digest(read.bytes) !== intent.digest) return this.uncertain(operation)
      } else if (intent.kind !== 'write') {
        const old = await inspect(root, intent.source, true, intent.kind === 'restore')
        if (old.info !== undefined) return this.uncertain(operation)
        const before = this.state.identities.find(item => item.id === intent.objectId && item.scope === intent.scope)
        if (before === undefined || destination.info.dev.toString() !== before.token.split(':')[0] || destination.info.ino.toString() !== before.token.split(':')[1]) return this.uncertain(operation)
      }
      return await this.finish(access, operation, intent, root)
    } catch (error) {
      const failure = this.failure(error)
      return { operationId: operation.operationId, status: 'unknown_outcome', failure }
    }
  }

  private async finish(access: DataAccess, operation: DataOperation, intent: FileIntent, root: string): Promise<DataOperationReceipt> {
    await this.root(access, operation.target, 'write')
    let state = this.state
    const replaced = new Set(intent.identities.map(item => item.id))
    const identities: FileIdentity[] = []
    const versions: FileVersion[] = []
    for (const identity of intent.identities) {
      const location = identity.deleted ? identity.trashPath : identity.path
      if (location === undefined) throw new FileSourceError('source_unavailable', 'The trashed file location is unavailable.')
      const disk = await inspect(root, location, false, identity.deleted)
      if (disk.info === undefined) throw new FileSourceError('conflict', 'The published project object is unavailable.')
      if (intent.digest !== undefined && identity.id === intent.objectId) {
        const published = await readExact(disk, this.config.maxReadBytes)
        if (digest(published.bytes) !== intent.digest) throw new FileSourceError('conflict', 'The published file changed before its result could be verified.')
      }
      const token = tokenOf(disk.info)
      const next = { ...identity, token, version: randomUUID() }
      identities.push(next)
      versions.push({ id: next.version, objectId: next.id, scope: next.scope, path: next.path, token,
        createdAt: Date.now(), ...(disk.info.isFile() ? { byteLength: Number(disk.info.size) } : {}),
        ...(identity.version === '' ? {} : { parentVersionId: identity.version }),
        ...(intent.digest !== undefined && identity.id === intent.objectId ? { digest: intent.digest } : {}) })
    }
    state = { identities: [...state.identities.filter(item => item.scope !== intent.scope || !replaced.has(item.id)), ...identities],
      versions: [...state.versions, ...versions], intents: state.intents.map(item => item.key === intent.key ? { ...item, identities, state: 'complete' } : item) }
    await this.save(state)
    return { operationId: operation.operationId, status: 'complete', object: this.object(this.identity({
      sourceKind: this.sourceKind, scopeId: intent.scope, objectId: intent.objectId,
    })) }
  }

  private get state(): FileState { return this.domain.global.get() }
  private save(state: FileState): Promise<void> {
    if (state.identities.length > this.config.maxObjects || state.versions.length > this.config.maxVersions || state.intents.length > this.config.maxReceipts) throw new FileSourceError('unsupported', 'The project index budget is exhausted.')
    if (Buffer.byteLength(JSON.stringify(state)) > this.config.maxIndexBytes) {
      throw new FileSourceError('unsupported', 'The serialized project index exceeds its configured byte budget.')
    }
    return this.domain.global.set(state)
  }

  private async root(access: DataAccess, target: DataTarget, action: 'read' | 'write'): Promise<string> {
    if (this.closed) throw new FileSourceError('source_unavailable', 'The project adapter is closing.')
    if (target.sourceKind !== this.sourceKind || !access.scopes.some(scope => scope.sourceKind === this.sourceKind && scope.scopeId === target.scopeId)) throw new FileSourceError('forbidden', 'The project mount is outside the granted scopes.')
    if (access.authorize !== undefined && !(await access.authorize(target, action))) throw new FileSourceError('forbidden', 'Current project authorization denied this operation.')
    access.assertDelegatedGrant?.(target, action)
    // A delegated grant replaces only the actor's project role; the space and mount must still be active.
    const mount = this.ctx.spaceRegistry.authorizeMount(target.scopeId,
      access.assertDelegatedGrant === undefined ? access.actorId : 'owner')
    if (action === 'write') this.ctx.spaceRegistry.assertMountWriter(mount.id, hostname())
    const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(mount.directoryWorkspaceId))
    if (workspace === undefined) throw new FileSourceError('source_unavailable', 'The mounted project is unavailable on this host.')
    if (access.workingSet !== undefined && !access.workingSet.some((allowed) => {
      if (allowed.sourceKind !== target.sourceKind || allowed.scopeId !== target.scopeId) return false
      if (allowed.objectId === 'root' || allowed.objectId === target.objectId) return true
      const parent = this.state.identities.find(item => item.scope === target.scopeId && item.id === allowed.objectId)
      const child = this.state.identities.find(item => item.scope === target.scopeId && item.id === target.objectId)
      return parent !== undefined && child !== undefined && parent.kind === 'container' && child.path.startsWith(`${parent.path}/`)
    })) throw new FileSourceError('forbidden', 'The project object is outside the current working set.')
    return workspace.path
  }

  private identity(target: DataTarget): FileIdentity {
    const identity = this.state.identities.find(item => item.scope === target.scopeId && item.id === target.objectId)
    if (identity === undefined) throw new FileSourceError('not_found', 'The project object has not been observed or is unavailable.')
    return identity
  }
  private version(id: string): FileVersion {
    const version = this.state.versions.find(item => item.id === id)
    if (version === undefined) throw new FileSourceError('not_found', 'The file version is unavailable.')
    return version
  }
  private async current(target: DataTarget, root: string): Promise<FileIdentity> {
    if (target.objectId === 'root') return this.observeIdentity(target.scopeId, root, '')
    const identity = this.identity(target)
    if (identity.deleted) return identity
    try {
      const observed = await this.observeIdentity(target.scopeId, root, identity.path)
      return observed.id === identity.id ? observed : this.identity(target)
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error
      const absent: FileIdentity = { ...identity, deleted: true, confidence: 'observed' }
      await this.save({ ...this.state, identities: this.state.identities.map(item =>
        item.scope === target.scopeId && item.id === target.objectId ? absent : item) })
      return absent
    }
  }
  private async observeIdentity(scope: string, root: string, path: string): Promise<FileIdentity> {
    const disk = await inspect(root, path)
    if (disk.info === undefined) throw new FileSourceError('not_found', 'The project source is unavailable.')
    const observed = this.recordObservation(this.state, scope, path, disk.info)
    if (observed.state !== this.state) await this.save(observed.state)
    return observed.identity
  }
  private recordObservation(state: FileState, scope: string, path: string, info: BigIntStats):
  { state: FileState; identity: FileIdentity } {
    const token = tokenOf(info)
    const existing = state.identities.find(item => item.scope === scope && item.path === path && !item.deleted)
    if (existing?.token === token) return { state, identity: existing }
    const sameEntry = existing !== undefined && existing.token.split(':').slice(0, 2).join(':') === token.split(':').slice(0, 2).join(':')
    const id = path === '' ? 'root' : sameEntry ? existing.id : randomUUID()
    const identity: FileIdentity = { id, scope, path, kind: info.isDirectory() ? 'container' : info.isSymbolicLink() ? 'link' : 'file',
      token, version: randomUUID(), deleted: false, confidence: 'observed' }
    const version: FileVersion = { id: identity.version, objectId: id, scope, path, token, createdAt: Date.now(),
      ...(info.isFile() ? { byteLength: Number(info.size) } : {}), ...(sameEntry ? { parentVersionId: existing.version } : {}) }
    return { state: { ...state, identities: [...state.identities.filter(item => !(item.scope === scope && item.id === id)).map(item =>
      existing !== undefined && item.scope === scope && item.id === existing.id ? { ...item, deleted: true, confidence: 'observed' as const } : item), identity],
    versions: [...state.versions, version] }, identity }
  }
  private async resolve(access: DataAccess, reference: DataReference): Promise<DataObject> {
    const root = await this.root(access, reference.target, 'read')
    let identity = this.identityOrRoot(reference.target)
    if (reference.selection.mode === 'current') identity = await this.current(reference.target, root)
    else {
      try { identity = await this.current(reference.target, root) } catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
      const version = this.version(reference.selection.versionId)
      if (version.scope !== identity.scope || version.objectId !== identity.id) throw new FileSourceError('not_found', 'The version belongs to another project object.')
      return { ...this.object(identity), version: this.metadata(version), path: version.path }
    }
    await this.root(access, reference.target, 'read')
    return this.object(identity)
  }
  private identityOrRoot(target: DataTarget): FileIdentity {
    return target.objectId === 'root' ? { id: 'root', scope: target.scopeId, path: '', kind: 'container', token: '', version: '', deleted: false, confidence: 'observed' } : this.identity(target)
  }
  private metadata(version: FileVersion): DataVersion {
    const current = this.state.identities.find(item => item.id === version.objectId && item.scope === version.scope)
    const retained = version.retained !== undefined
    const source = current !== undefined && !current.deleted && current.version === version.id
    return { versionId: version.id, target: { sourceKind: this.sourceKind, scopeId: version.scope, objectId: version.objectId },
      createdAt: version.createdAt,
      availability: retained || source ? 'readable' : 'metadata-only', retention: retained ? 'retained' : source ? 'source' : 'observed',
      ...(version.digest === undefined ? {} : { digest: version.digest }),
      ...(version.byteLength === undefined ? {} : { byteLength: version.byteLength }),
      ...(version.parentVersionId === undefined ? {} : { parentVersionId: version.parentVersionId }) }
  }
  private object(identity: FileIdentity): DataObject {
    const parent = this.state.identities.find(item => item.scope === identity.scope && item.path === (posix.dirname(identity.path) === '.' ? '' : posix.dirname(identity.path)) && !item.deleted)
    return { target: this.target(identity), name: identity.path === '' ? identity.scope : posix.basename(identity.path), kind: identity.kind,
      path: identity.path, deleted: identity.deleted, identityConfidence: identity.confidence,
      version: this.metadata(this.version(identity.version)),
      ...(identity.path === '' || parent === undefined ? {} : { parent: this.target(parent) }) }
  }
  private target(identity: FileIdentity): DataTarget {
    return { sourceKind: this.sourceKind, scopeId: identity.scope, objectId: identity.id }
  }
  private fingerprint(operation: DataOperation): string {
    const target = (value: DataTarget): DataTarget => ({ sourceKind: value.sourceKind, scopeId: value.scopeId, objectId: value.objectId })
    const fields = {
      operationId: operation.operationId, type: operation.type, target: target(operation.target),
      expectedVersion: operation.expectedVersion, expectedStateRevision: operation.expectedStateRevision,
      destination: operation.destination === undefined ? undefined : target(operation.destination), name: operation.name,
      content: operation.content, encoding: operation.encoding, restoreVersionId: operation.restoreVersionId,
      objectKind: operation.objectKind,
    } satisfies Required<DataOperation>
    return digest(JSON.stringify(fields))
  }
  private cursor(options: DataListOptions, revision: string): number {
    if (options.cursor === undefined) return 0
    const parsed: unknown = JSON.parse(options.cursor)
    if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== revision || typeof parsed[1] !== 'number' || !Number.isSafeInteger(parsed[1]) || parsed[1] < 0) throw new FileSourceError('conflict', 'The project listing changed; restart pagination.')
    return parsed[1]
  }
  private basename(name: string | undefined): string {
    if (name === undefined || name === '' || name.includes('/')) throw new FileSourceError('invalid_request', 'Supply one nonempty project entry name.')
    return relativeName(name)
  }
  private content(operation: DataOperation): Buffer {
    if (operation.content === undefined) throw new FileSourceError('invalid_request', 'Supply complete replacement content.')
    const bytes = Buffer.from(operation.content, operation.encoding === 'base64' ? 'base64' : 'utf8')
    if (operation.encoding === 'base64' && bytes.toString('base64') !== operation.content) {
      throw new FileSourceError('invalid_request', 'File bytes must use canonical base64 encoding.')
    }
    if (bytes.length > this.config.maxReadBytes) throw new FileSourceError('unsupported', 'The replacement exceeds the configured file byte budget.')
    return bytes
  }
  private query<T>(operation: () => Promise<T>): Promise<DataResult<T>> {
    return this.exclusive(async () => { try { return { status: 'resolved', value: await operation() } } catch (error) { return this.failure(error) } })
  }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation)
    // The caller owns the result; the drain queue must still admit source reconciliation.
    this.pending = result.catch((error: unknown) => { void error })
    return result
  }
  private failure(error: unknown): DataFailure {
    if (error instanceof FileSourceError) return { status: error.status, message: error.message }
    if (error instanceof SpaceStateError) return { status: 'forbidden', message: 'Current permissions do not authorize the project operation.' }
    if (hasCode(error, 'ENOENT')) return { status: 'not_found', message: 'The project source is unavailable.' }
    if (hasCode(error, 'EACCES') || hasCode(error, 'EPERM') || (error instanceof Error && 'code' in error && error.code === 'page/forbidden')) return { status: 'forbidden', message: 'Current permissions do not authorize the project operation.' }
    return { status: 'source_unavailable', message: 'The project source could not complete this operation.' }
  }
  private failed(operation: DataOperation, status: DataFailure['status'], message: string): DataOperationReceipt { return { operationId: operation.operationId, status: 'failed', failure: { status, message } } }
  private uncertain(operation: DataOperation): DataOperationReceipt { return { operationId: operation.operationId, status: 'unknown_outcome', failure: { status: 'unknown_outcome', message: 'Source inspection cannot establish this mutation result; review the project before issuing a new request.' } } }
}
