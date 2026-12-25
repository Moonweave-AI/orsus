/** Which Space files a Session's agent wrote, fed by the filesystem write intents; landed writes are also stored. */

import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { resolveWorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { FsTarget } from '@moonweaveai/orsus-fs'
import type { ToolRunContext } from '@moonweaveai/orsus-tools'
import { EARLIER_TRASH_DIRECTORY, type KnowledgePorts } from './ports.ts'
import type { AgentWriteRow } from './schema.ts'

/** One agent write to a Space file. */
export interface AgentWrite {
  /** Agent that wrote. */
  readonly by: string
  /** True until the writing turn ends. */
  readonly writing: boolean
  /** Text the file had before that turn first wrote it; absent for a new or oversized file. */
  readonly before?: string
}

/** A file's Space and its path below the Space directory. */
export interface SpacePath {
  readonly spaceId: string
  readonly path: string
}

/** The running turn that writes a file. */
export interface WritingTurn {
  /** Identity of the writing Session object. */
  readonly session: object
  /** The writing Session, and for a subagent also its parent: whoever stops the turn must be allowed in each. */
  readonly sessionIds: readonly string[]
  /** Cancel the turn. */
  readonly cancel: () => void
}

interface Entry extends SpacePath {
  by: string
  before?: string
  /** Text the turn's latest write left; absent until a write lands. */
  after?: string
  turn?: WritingTurn
}

const key = (spaceId: string, path: string): string => `${spaceId}\0${path}`

/** Where landed writes are kept; both calls return at once and report their own failures. */
export interface AgentWriteStore {
  /**
   * Keep a landed write.
   * @param key - `${spaceId}\0${path}`.
   * @param row - the write.
   */
  put(key: string, row: AgentWriteRow): void
  /**
   * Remove a stored write; an absent key is ignored.
   * @param key - `${spaceId}\0${path}`.
   */
  delete(key: string): void
}

/** Ledger of the latest agent write per file. */
export class AgentWrites {
  private readonly entries = new Map<string, Entry>()

  /**
   * Start from the writes an earlier Host stored; each is a finished write.
   * @param stored - rows of the store.
   * @param store - where later changes are kept.
   */
  constructor(stored: Iterable<AgentWriteRow> = [], private readonly store?: AgentWriteStore) {
    for (const { before, ...row } of stored) {
      this.entries.set(key(row.spaceId, row.path), { ...row, ...before === undefined ? {} : { before } })
    }
  }

  /**
   * Latest agent write of a file. A finished write is forgotten once the file no longer holds what the agent left.
   * @param spaceId - Space of the file.
   * @param path - path below the Space directory, `/` separated.
   * @param current - reads the file's present text.
   * @returns the write, or undefined when there is none.
   */
  of(spaceId: string, path: string, current: () => string | undefined): AgentWrite | undefined {
    const id = key(spaceId, path)
    const entry = this.entries.get(id)
    if (entry === undefined) return undefined
    if (entry.turn === undefined && current() !== entry.after) {
      this.drop(id)
      return undefined
    }
    return { by: entry.by, writing: entry.turn !== undefined, ...entry.before === undefined ? {} : { before: entry.before } }
  }

  /**
   * Record that a turn is writing a file.
   * @param at - the file.
   * @param by - writing agent.
   * @param before - text before this write, when the file had readable text.
   * @param turn - the writing Session and how to cancel its turn.
   * @returns false when the same turn had already written the file and nobody changed it since.
   */
  begin(at: SpacePath, by: string, before: string | undefined, turn: WritingTurn): boolean {
    const id = key(at.spaceId, at.path)
    const held = this.entries.get(id)
    if (held?.turn?.session === turn.session && (held.after === undefined || held.after === before)) return false
    if (held !== undefined) this.drop(id)
    this.entries.set(id, { ...at, by, ...before === undefined ? {} : { before }, turn })
    return true
  }

  /**
   * Record the text a write left in the file.
   * @param at - the written file.
   * @param session - writing Session.
   * @param after - text now in the file.
   */
  wrote(at: SpacePath, session: object, after: string | undefined): void {
    const id = key(at.spaceId, at.path)
    const entry = this.entries.get(id)
    if (entry?.turn?.session !== session || after === undefined) return
    entry.after = after
    this.store?.put(id, {
      spaceId: entry.spaceId, path: entry.path, by: entry.by, after,
      ...entry.before === undefined ? {} : { before: entry.before },
    })
  }

  /**
   * Drop the writes of a file, or of everything below a folder, that someone else changed.
   * @param spaceId - Space of the path.
   * @param path - path below the Space directory.
   */
  forget(spaceId: string, path: string): void {
    for (const [id, entry] of this.entries) {
      if (entry.spaceId === spaceId && (entry.path === path || entry.path.startsWith(`${path}/`))) this.drop(id)
    }
  }

  /**
   * Mark every write of a Session's turn as finished; a write that never landed is dropped.
   * @param session - Session whose turn ended.
   * @returns the files that stopped being written.
   */
  end(session: object): SpacePath[] {
    const ended: SpacePath[] = []
    for (const [id, entry] of this.entries) {
      if (entry.turn?.session !== session) continue
      delete entry.turn
      if (entry.after === undefined) this.entries.delete(id)
      ended.push({ spaceId: entry.spaceId, path: entry.path })
    }
    return ended
  }

  /**
   * Sessions of the turn that is writing a file.
   * @param spaceId - Space of the file.
   * @param path - path below the Space directory.
   * @returns the Sessions, or undefined when no turn is writing it.
   */
  writers(spaceId: string, path: string): readonly string[] | undefined {
    return this.entries.get(key(spaceId, path))?.turn?.sessionIds
  }

  /**
   * Cancel the turn that is writing a file.
   * @param spaceId - Space of the file.
   * @param path - path below the Space directory.
   * @returns false when no turn is writing it.
   */
  cancel(spaceId: string, path: string): boolean {
    const turn = this.entries.get(key(spaceId, path))?.turn
    turn?.cancel()
    return turn !== undefined
  }

  private drop(id: string): void {
    this.entries.delete(id)
    this.store?.delete(id)
  }
}

/** The path with its symlinked ancestors resolved; a part that does not exist yet keeps its name. */
function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    // The filesystem root always exists, so the walk up ends there at the latest.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    return join(canonical(dirname(path)), basename(path))
  }
}

/**
 * Find the Space file a filesystem target names.
 * @param ports - Host services.
 * @param path - absolute path on the Host.
 * @returns the Space and relative path, or undefined outside every Space directory, its trash, and `.git`.
 */
export function spacePathOf(ports: KnowledgePorts, path: string): SpacePath | undefined {
  const real = canonical(path)
  for (const space of ports.space.listSpaces()) {
    const root = space.deleted ? undefined : ports.rootOf(space.id)
    if (root === undefined) continue
    const inside = relative(canonical(root), real)
    if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) continue
    const names = inside.split(sep)
    if (names.includes('.git') || names[0] === ports.limits.trashDirectory
      || names[0] === EARLIER_TRASH_DIRECTORY) continue
    return { spaceId: space.id, path: names.join('/') }
  }
  return undefined
}

/**
 * Read the text a write ledger compares.
 * @param path - absolute path on the Host.
 * @param limit - largest size read.
 * @returns the text, or undefined for a missing, oversized, or non-regular file.
 */
export function textOfWrite(path: string, limit: number): string | undefined {
  try {
    const info = lstatSync(path)
    return info.isFile() && info.size <= limit ? readFileSync(path, 'utf8') : undefined
  } catch (error) {
    // ENOTDIR: a folder of the path is now a file, so this file is missing too.
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
    throw error
  }
}

/**
 * Record the write an agent's tool call is about to make. A write by anyone else drops the file's agent write.
 * @param ctx - Host context.
 * @param ports - Host services.
 * @param writes - ledger to record in.
 * @param target - file about to be written.
 * @param actor - tool execution context of the write; other writers are ignored.
 * @returns the file, whether its write state changed, and for an agent the writing Session and Host path; undefined outside every Space.
 */
export function recordAgentWrite(
  ctx: Context, ports: KnowledgePorts, writes: AgentWrites, target: FsTarget, actor: object | undefined,
): { readonly at: SpacePath; readonly changed: boolean; readonly turn?: { readonly session: object; readonly path: string } } | undefined {
  if (actor === undefined || !('agent' in actor)) return undefined
  const exec = actor as ToolRunContext
  const agent = exec.agent
  const absolute = ctx.get('fs')?.processPath(target)
  if (agent === undefined || absolute === undefined) return undefined
  const at = spacePathOf(ports, absolute)
  if (at === undefined) return undefined
  const writer = resolveWorkspaceActor(ctx, exec, at.spaceId)
  if (writer.kind !== 'agent') {
    writes.forget(at.spaceId, at.path)
    return { at, changed: true }
  }
  const path = canonical(absolute)
  const before = textOfWrite(path, ports.limits.maxInlineBytes)
  const { origin, parentSession } = agent.session.header
  const sessionIds = [agent.session.id, ...origin === 'subagent' && parentSession !== undefined ? [parentSession] : []]
  const turn = { session: agent.session, sessionIds, cancel: () => { agent.cancel({ kind: 'user' }) } }
  return { at, changed: writes.begin(at, writer.id, before, turn), turn: { session: agent.session, path } }
}
