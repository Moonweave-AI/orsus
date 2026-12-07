/** Member mentions resolve existing identities and act only from the committed Send hook. */
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { DraftReference } from '@moonweaveai/cantilune-client-ui-conversation/client'
import type { TeamMember } from '@moonweaveai/cantilune-space/types'

/** Portable identity retained when a member is renamed. */
export interface TeamMemberReference { readonly spaceId: string; readonly memberId: string }

/**
 * Encode a member as a normal Markdown mention retaining their directory identity.
 * @param spaceId - current authorized space.
 * @param member - existing human or AI member.
 * @returns portable authored text.
 */
export function teamMemberMention(spaceId: string, member: Pick<TeamMember, 'id' | 'name'>): string {
  const label = member.name.replace(/\\/g, '\\\\').replace(/[\[\]]/g, '\\$&').replace(/[\r\n]/g, ' ')
  return `@[${label}](#cantilune-team-member=${encodeURIComponent(JSON.stringify({ spaceId, memberId: member.id }))})`
}

/**
 * Read an explicit member URL without authorizing access or dispatching work.
 * @param ref - source-owned reference URL.
 * @returns identity, or null for another URL or malformed input.
 */
export function parseTeamMemberReference(ref: string): TeamMemberReference | null {
  const prefix = '#cantilune-team-member='
  if (!ref.startsWith(prefix)) return null
  try {
    const value: unknown = JSON.parse(decodeURIComponent(ref.slice(prefix.length)))
    if (typeof value !== 'object' || value === null || !('spaceId' in value) || !('memberId' in value)
      || typeof value.spaceId !== 'string' || typeof value.memberId !== 'string' || value.spaceId === '' || value.memberId === '') return null
    return { spaceId: value.spaceId, memberId: value.memberId }
  } catch (_error) { /* An invalid authored URL remains ordinary text. */ return null }
}

type Node = {
  readonly type: string
  readonly url?: string | undefined
  readonly value?: string | undefined
  readonly children?: readonly Node[] | undefined
  readonly position?: {
    readonly start: { readonly offset?: number | undefined }
    readonly end: { readonly offset?: number | undefined }
  } | undefined
}

/**
 * Recognize member chips without consuming ordinary page/file references.
 * @param text - original Markdown draft.
 * @returns ordered clipboard occurrences for the member source.
 */
export function parseTeamMemberReferences(text: string): readonly Omit<DraftReference, 'source'>[] {
  const refs: Omit<DraftReference, 'source'>[] = []
  const visit = (node: Node): void => {
    if (node.type === 'link') {
      const offset = node.position?.start.offset
      const end = node.position?.end.offset
      if (node.url !== undefined && parseTeamMemberReference(node.url) !== null && offset !== undefined && end !== undefined) {
        const start = offset > 0 && text[offset - 1] === '@' ? offset - 1 : offset
        refs.push({ offset: start, length: end - start, ref: node.url, label: node.children?.map(child => child.value ?? '').join('') ?? '',
          appearance: 'session', clipboardText: text.slice(start, end) })
      }
      return
    }
    node.children?.forEach(visit)
  }
  visit(fromMarkdown(text))
  return refs
}

/**
 * Resolve explicit member chips and whole @names outside code using only the current directory.
 * Ambiguous plain names refuse dispatch rather than choosing an identity.
 * @param text - original Send payload, never modified by this parser.
 * @param spaceId - current authorized space.
 * @param members - current directory projection.
 * @param invalid - localized refusal for stale, ambiguous, or foreign mentions.
 * @returns deduplicated existing member identities in encounter order.
 */
export function mentionedTeamMembers(
  text: string, spaceId: string, members: readonly TeamMember[], invalid: string,
): readonly TeamMember[] {
  const result = new Map<string, TeamMember>()
  const ranked = [...members].sort((a, b) => b.name.length - a.name.length)
  const visit = (node: Node): void => {
    if (node.type === 'code' || node.type === 'inlineCode') return
    if (node.type === 'link') {
      const ref = node.url === undefined ? null : parseTeamMemberReference(node.url)
      if (ref !== null) {
        const member = members.find(member => member.id === ref.memberId)
        if (ref.spaceId !== spaceId || member === undefined) throw new Error(invalid)
        result.set(member.id, member)
      }
      return
    }
    if (node.type === 'text') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined) return
      const raw = text.slice(start, end)
      for (let index = 0; index < raw.length; index += 1) {
        if (raw[index] !== '@' || (index > 0 && !/\s/u.test(raw.charAt(index - 1)))) continue
        const matches = ranked.filter(member => raw.startsWith(member.name, index + 1)
          && (index + 1 + member.name.length === raw.length
            || /[\s.,!?;:，。！？、：；()[\]{}]/u.test(raw.charAt(index + 1 + member.name.length))))
        const member = matches[0]
        if (member === undefined) continue
        if (matches.filter(item => item.name === member.name).length > 1) throw new Error(invalid)
        result.set(member.id, member)
        index += member.name.length
      }
      return
    }
    node.children?.forEach(visit)
  }
  visit(fromMarkdown(text))
  return [...result.values()]
}
