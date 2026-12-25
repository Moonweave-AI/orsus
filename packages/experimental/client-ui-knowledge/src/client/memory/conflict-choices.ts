/** What a person can do with one conflict, the same in every view that lists conflicts. */

import type { MemoryExplorerGovernanceItem, MemoryExplorerResolveGovernanceRequest } from '../../types.ts'
import type { KnowledgeKey } from '../locales.ts'
import type { KnowledgeTranslate } from '../QuestionMode.tsx'

// The engine states why it raised a conflict in fixed English sentences; other reasons are authored text.
const ENGINE_REASONS: ReadonlyMap<string, KnowledgeKey> = new Map([
  ['Disputed epistemic candidate conflicting with active slot value', 'memory.page.reasonDisputed'],
  ['Multiple competing active facts in single slot', 'memory.page.reasonCompeting'],
  ['Competing unconfirmed claims with no current value', 'memory.page.reasonUnconfirmed'],
])

/**
 * Say why an item waits for a decision.
 * @param t - translator of the knowledge namespace.
 * @param reason - stored reason.
 * @returns the translated engine reason, or the authored text as it is.
 */
export function reasonText(t: KnowledgeTranslate, reason: string | undefined): string | undefined {
  const key = reason === undefined ? undefined : ENGINE_REASONS.get(reason)
  return key === undefined ? reason : t(key)
}

/** A choice that is sent at once, with the notice shown after it is saved. */
export interface ConflictAnswer {
  readonly id: 'first' | 'second' | 'both' | 'dismiss'
  readonly label: KnowledgeKey
  readonly action: MemoryExplorerResolveGovernanceRequest['action']
  readonly notice: KnowledgeKey
}

/** A choice that opens the replacement editor. */
export interface ConflictEdit {
  readonly id: 'edit'
  readonly label: KnowledgeKey
}

const EDIT: ConflictEdit = { id: 'edit', label: 'memory.page.editAndReplace' }

/**
 * The choices for a conflict. With two statements the person picks one; a disputed fact with no current
 * counterpart is kept, replaced or dismissed. Only an open conflict of the memory engine accepts replacement
 * text or can record that both statements hold.
 * @param item - pending governance item.
 * @returns the choices in the order they are offered.
 */
export function conflictChoices(
  item: Pick<MemoryExplorerGovernanceItem, 'id' | 'candidateStatement'>,
): readonly (ConflictAnswer | ConflictEdit)[] {
  const editable = item.id.startsWith('conflict:')
  if (item.candidateStatement === undefined) {
    return [
      { id: 'first', label: 'memory.page.keep', action: 'keep-existing', notice: 'memory.page.kept' },
      ...(editable ? [EDIT] : []),
      { id: 'dismiss', label: 'memory.page.dismiss', action: 'reject', notice: 'memory.page.dismissed' },
    ]
  }
  return [
    { id: 'first', label: 'memory.page.keepFirst', action: 'keep-existing', notice: 'memory.page.keptFirst' },
    { id: 'second', label: 'memory.page.keepSecond', action: 'approve', notice: 'memory.page.keptSecond' },
    ...(editable ? [{ id: 'both', label: 'memory.page.keepBoth', action: 'keep-both', notice: 'memory.page.keptBoth' } as const, EDIT] : []),
  ]
}
