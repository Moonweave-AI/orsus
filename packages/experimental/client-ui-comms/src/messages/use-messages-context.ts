/** Shared memoized directory, viewer id, and active-group derivation for Messages views. */

import { useMemo } from 'react'
import type { CliMentionRow } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { GroupEntity, PersonEntity } from './entities.ts'
import { createDirectory, type Directory } from './model.ts'

/** Memoized directory, resolved self id, and non-trashed group list. */
export interface MessagesContext {
  readonly dir: Directory
  readonly effectiveSelf: string
  readonly groups: readonly GroupEntity[]
}

/**
 * Derive the people directory, resolved viewer id, and non-trashed groups shared by Messages surfaces.
 * @param people - current person entities.
 * @param groups - current group entities.
 * @param self - fallback viewer person id when no person row is marked `self`.
 * @param cli - CLI agents a message can name.
 * @returns memoized directory, viewer id, and active groups.
 */
export function useMessagesContext(
  people: readonly PersonEntity[],
  groups: readonly GroupEntity[],
  self: string,
  cli?: readonly CliMentionRow[],
): MessagesContext {
  const dir = useMemo(() => createDirectory(people, cli), [people, cli])
  const effectiveSelf = useMemo(
    () => people.find(person => person.self)?.id ?? self,
    [people, self],
  )
  const activeGroups = useMemo(() => groups.filter(group => !group.trashed), [groups])
  return { dir, effectiveSelf, groups: activeGroups }
}
