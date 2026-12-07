/**
 * Cross-entity bi-directional reference graph (`workspace_entity_graph`, version 1).
 * Automatically extracts `dsh://`, `[[...]]`, and shorthand references via `@moonweaveai/cantilune-entity-ref/types`
 * whenever prose entities (docs, tasks, comments, messages, goals) are saved, and answers synchronous `backlinksOf`.
 * @module @moonweaveai/cantilune-experimental-workspace-domain/backlinks
 */

import { z } from 'zod'
import { extractEntityRefs } from '@moonweaveai/cantilune-entity-ref/types'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/cantilune-storage-domain'
import { EntityId, type BacklinkEntry } from './types.ts'

/** One stored outbound reference from a source entity to a target entity. */
export const outboundRefSchema = z.object({
  toKind: z.string().min(1),
  toId: z.string().min(1),
  anchor: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
})

/** Outbound edge set owned by one source entity. */
export const entityGraphEdgeSchema = z.object({
  spaceId: z.string().min(1),
  fromKind: z.string().min(1),
  fromId: z.string().min(1),
  fromTitle: z.string().optional(),
  refs: z.array(outboundRefSchema),
  updatedAt: z.number().int().nonnegative(),
})

/** Stored value of {@link entityGraphEdgeSchema}. */
export type EntityGraphEdgeRecord = z.infer<typeof entityGraphEdgeSchema>

/** Companion storage domain (version 1) for the cross-entity backlink graph. */
export const workspaceEntityGraphSpec = defineDomain({
  name: 'workspace_entity_graph',
  version: 1,
  tables: {
    edges: domainTable<string, EntityGraphEdgeRecord>(entityGraphEdgeSchema),
  },
})

function sourceKey(spaceId: string, kind: string, id: string): string {
  return `${spaceId}\0${kind}\0${id}`
}

function targetKey(spaceId: string, kind: string, id: string): string {
  return `${spaceId}\0${kind}\0${id}`
}

/**
 * Maintains durable outbound entity links and a fast in-memory reverse backlink index.
 */
export class EntityBacklinkGraph {
  private readonly reverse = new Map<string, Set<string>>()

  /** @param domain - open `workspace_entity_graph` storage domain. */
  constructor(private readonly domain: Domain<typeof workspaceEntityGraphSpec>) {
    for (const [sKey, row] of this.domain.table('edges').entries()) {
      for (const ref of row.refs) {
        const tKey = targetKey(row.spaceId, ref.toKind, ref.toId)
        let sources = this.reverse.get(tKey)
        if (sources === undefined) {
          sources = new Set<string>()
          this.reverse.set(tKey, sources)
        }
        sources.add(sKey)
      }
    }
  }

  /**
   * Re-index all outbound entity references extracted from one source entity's text fields.
   * @param spaceId - Space identifier.
   * @param from - source entity identity and optional display title.
   * @param texts - prose/Markdown strings to scan for entity references.
   * @param now - timestamp in epoch ms.
   */
  async index(
    spaceId: string,
    from: { readonly kind: string; readonly id: string; readonly title?: string },
    texts: readonly string[],
    now: number,
  ): Promise<void> {
    const combined = texts.filter(t => t.trim() !== '').join('\n')
    const extracted = combined === '' ? [] : extractEntityRefs(combined)
    const refs = extracted
      .filter(ref => !(ref.kind === from.kind && ref.id === from.id))
      .map(ref => ({
        toKind: ref.kind,
        toId: ref.id,
        ...(ref.anchor === undefined ? {} : { anchor: ref.anchor }),
        ...(ref.label === undefined ? {} : { label: ref.label }),
      }))

    const sKey = sourceKey(spaceId, from.kind, from.id)
    const previous = this.domain.table('edges').get(sKey)

    await this.domain.transaction((tx) => {
      if (refs.length === 0) {
        tx.table('edges').delete(sKey)
      } else {
        tx.table('edges').put(sKey, {
          spaceId,
          fromKind: from.kind,
          fromId: from.id,
          ...(from.title === undefined ? {} : { fromTitle: from.title }),
          refs,
          updatedAt: now,
        })
      }
    })

    if (previous !== undefined) {
      for (const oldRef of previous.refs) {
        const tKey = targetKey(spaceId, oldRef.toKind, oldRef.toId)
        const set = this.reverse.get(tKey)
        if (set !== undefined) {
          set.delete(sKey)
          if (set.size === 0) this.reverse.delete(tKey)
        }
      }
    }

    for (const ref of refs) {
      const tKey = targetKey(spaceId, ref.toKind, ref.toId)
      let set = this.reverse.get(tKey)
      if (set === undefined) {
        set = new Set<string>()
        this.reverse.set(tKey, set)
      }
      set.add(sKey)
    }
  }

  /**
   * Read all inbound backlinks pointing at `(target.kind, target.id)` within `spaceId`.
   * @param spaceId - Space identifier.
   * @param target - referenced entity target.
   * @returns sorted backlink entries (newest first).
   */
  backlinksOf(spaceId: string, target: { readonly kind: string; readonly id: string }): BacklinkEntry[] {
    const sources = this.reverse.get(targetKey(spaceId, target.kind, target.id))
    if (sources === undefined || sources.size === 0) return []
    const out: BacklinkEntry[] = []
    for (const sKey of sources) {
      const row = this.domain.table('edges').get(sKey)
      if (row === undefined) continue
      const match = row.refs.find(r => r.toKind === target.kind && r.toId === target.id)
      out.push({
        fromKind: row.fromKind,
        fromId: EntityId(row.fromId),
        ...(row.fromTitle === undefined ? {} : { fromTitle: row.fromTitle }),
        ...(match?.anchor === undefined ? {} : { anchor: match.anchor }),
        updatedAt: row.updatedAt,
      })
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt || a.fromId.localeCompare(b.fromId))
  }
}
