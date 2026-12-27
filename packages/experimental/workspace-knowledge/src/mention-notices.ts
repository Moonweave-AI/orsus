/**
 * Tells a person they were mentioned in a page or in a comment, through their Inbox.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/mention-notices
 */

import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { canRead, type KnowledgePorts } from './ports.ts'

const LINK = /orsus:\/\/(person|agent)\/([^\s)?#\]]+)/gu

/**
 * Ids a text links as `orsus://person/<id>` or `orsus://agent/<id>`, in order of first appearance.
 * @param text - Markdown text.
 * @param kind - which links to read.
 * @returns the distinct ids.
 */
export function mentionedIds(text: string, kind: 'person' | 'agent'): string[] {
  const ids = [...text.matchAll(LINK)].flatMap(match => match[1] === kind && match[2] !== undefined ? [match[2]] : [])
  return [...new Set(ids)]
}

/**
 * Notify the people a change newly mentions. Only members who can read the page are told, and nobody is told about
 * their own words.
 * @param ports - Host services.
 * @param actor - who wrote the text.
 * @param pageId - page holding the mention.
 * @param where - whether the words are page text or a comment.
 * @param text - the new text.
 * @param before - the text it replaced, whose mentions were already told.
 */
export async function notifyMentions(
  ports: KnowledgePorts, actor: WorkspaceActor, pageId: string, where: 'page' | 'comment', text: string, before = '',
): Promise<void> {
  if (ports.postMention === undefined) return
  const known = new Set(mentionedIds(before, 'person'))
  const recipients = mentionedIds(text, 'person').filter((id) => {
    const kind = ports.space.getPrincipal(id)?.kind
    return !known.has(id) && id !== actor.id && (kind === 'local-user' || kind === 'account')
      && canRead(ports, pageId, { ...actor, id, kind: 'human' })
  })
  if (recipients.length === 0) return
  await ports.postMention({ recipients, actor, pageId, where, title: ports.space.getPage(pageId)?.title ?? '' })
}
