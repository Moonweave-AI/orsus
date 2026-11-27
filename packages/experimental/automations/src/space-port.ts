/**
 * Adapter from `ctx.spaceRegistry` to {@link AutomationSpacePort}. Every write goes through a public Space
 * method, so Space's own write queues, access checks, and audit receipts apply to automation exactly as
 * they apply to a human editor.
 * @module @moonweaveai/dsh-experimental-automations/space-port
 */

import type SpaceRegistry from '@moonweaveai/dsh-space'
import type { SpaceRecordSnapshot } from '@moonweaveai/dsh-space'
import type {
  AutomationSpacePort, DataOperation, DataReceipt, LegacyTrigger, PrincipalId, RecordSnapshot,
} from './types.ts'

/** The Space registry methods the port calls. Tests may supply a narrower object. */
export type SpaceFacade = Pick<SpaceRegistry,
  'recordSnapshot' | 'assertPageAction' | 'setProperty' | 'movePage' | 'updatePage' | 'createPage' | 'listSpaces' | 'listPropertyTriggers'
  | 'listPages' | 'listMembers'>

function snapshot(record: SpaceRecordSnapshot): RecordSnapshot {
  const due = record.dueAt === null ? Number.NaN : Date.parse(record.dueAt)
  return {
    id: record.id,
    spaceId: record.spaceId,
    parentId: record.parentId,
    title: record.title,
    status: record.status,
    assignee: record.assigneeAgentId,
    dueAt: Number.isFinite(due) ? due : null,
    labels: record.tags,
    creator: record.createdBy,
    properties: record.properties,
  }
}

/**
 * Build the port over a Space registry.
 * @param space - the registry provided as `ctx.spaceRegistry`.
 * @returns the port.
 */
export function createSpacePort(space: SpaceFacade): AutomationSpacePort {
  const descends = (pageId: string, ancestor: string, parents: ReadonlyMap<string, string | null>): boolean => {
    const seen = new Set<string>()
    for (let cursor: string | null | undefined = pageId; cursor !== null && cursor !== undefined && !seen.has(cursor);
      cursor = parents.get(cursor)) {
      if (cursor === ancestor) return true
      seen.add(cursor)
    }
    return false
  }
  return {
    record(pageId) {
      const found = space.recordSnapshot(pageId)
      return found === undefined ? undefined : snapshot(found)
    },
    canAct(principal: PrincipalId, pageId, action) {
      try {
        space.assertPageAction(pageId, principal, action)
      } catch (error) {
        // Space throws for a missing page or a denied grant; both mean this principal cannot act now.
        void error
        return false
      }
      return true
    },
    async execute(principal: PrincipalId, operation: DataOperation): Promise<DataReceipt> {
      switch (operation.kind) {
        case 'set-property': {
          const current = space.recordSnapshot(operation.pageId)?.properties[operation.propertyId] ?? null
          const result = await space.setProperty(operation.pageId, operation.propertyId, operation.value, principal, current)
          if (!result.stored) throw new Error('the property change needs a human preview, which automation cannot confirm')
          return {}
        }
        case 'move':
          await space.movePage(operation.pageId, operation.parentId, null, principal)
          return {}
        case 'assign':
          await space.updatePage(operation.pageId, { assigneeAgentId: operation.agentId }, undefined, undefined, {
            authorize: () => { space.assertPageAction(operation.pageId, principal, 'write') },
          })
          return {}
        case 'create-record': {
          const created = await space.createPage({
            spaceId: operation.spaceId, title: operation.title, kind: operation.recordKind, bodyKind: 'prose',
            mediaType: 'text/markdown', text: '', parentId: operation.parentId, actorId: principal,
            ...(operation.recordKind === 'task' ? { status: 'draft' as const } : {}),
          })
          return { detail: created.page.id }
        }
      }
    },
    owners(pageId) {
      const spaceId = space.recordSnapshot(pageId)?.spaceId
      return spaceId === undefined ? [] : space.listMembers(spaceId)
        .filter(member => member.status === 'active' && member.role === 'owner').map(member => member.principalId)
    },
    legacyTriggers() {
      const triggers: LegacyTrigger[] = []
      for (const owned of space.listSpaces()) {
        for (const trigger of space.listPropertyTriggers(owned.id)) {
          triggers.push({
            triggerId: trigger.id,
            databasePageId: trigger.databasePageId,
            propertyId: trigger.propertyId,
            agentId: trigger.agentId,
            authorizedBy: trigger.authorizedBy,
            kind: trigger.button ? 'space-button' : 'space-property-automation',
          })
        }
      }
      return triggers
    },
    dueRecords(scopePage, beforeMs) {
      const scope = space.recordSnapshot(scopePage)
      if (scope === undefined) return []
      const pages = space.listPages(scope.spaceId)
      const parents = new Map(pages.map(page => [page.id, page.parentId] as const))
      const due: RecordSnapshot[] = []
      for (const page of pages) {
        if (page.lifecycle !== 'active' || page.dueAt === null || !(Date.parse(page.dueAt) <= beforeMs)) continue
        if (!descends(page.id, scopePage, parents)) continue
        const found = space.recordSnapshot(page.id)
        if (found !== undefined) due.push(snapshot(found))
      }
      return due
    },
  }
}
