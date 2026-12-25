/** Workspace references share one URL identity across editor chips, prompts, and history. */
import type { InputTriggerSource } from '@moonweaveai/orsus-client-ui-input-trigger/client'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { DraftReference, UserTextRule } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { SpaceReferenceCandidatesValue, SpaceResolvedContentReference } from '@moonweaveai/orsus-api-space-controller/types'
import { parseContentReferenceLink, type SpaceContentReference } from '@moonweaveai/orsus-space/references'

declare module '@moonweaveai/orsus-client-ui-conversation/client' {
  interface UserTextDataMap {
    /** A portable workspace destination, resolved again under the current reader's authority. */
    'workspace-content': { readonly url: string; readonly label: string; readonly appearance: 'session' | 'file' | 'folder' }
  }
}

/** Dependencies owned by the workspace UI's current signed-in actor. */
export interface SpaceReferenceSourceOptions {
  readonly section: string
  /** Name of a Session no one named; the Host sends its id. */
  readonly untitled: string
  readonly earlier: string
  /** Row that opens the conversations whose messages can be referenced. */
  readonly messages: string
  readonly nonText: string
  readonly invalid: string
  readonly candidates: (query: string, parent?: SpaceContentReference, beforeSeq?: number) => Promise<SpaceReferenceCandidatesValue>
  readonly resolve: (reference: SpaceContentReference, signal: AbortSignal) => Promise<SpaceResolvedContentReference>
  readonly open: (url: string) => Promise<void>
  readonly reportError: (error: unknown) => void
}

/**
 * Serialize a visible reference label without letting title punctuation change its destination.
 * @param label - current source title.
 * @param url - validated portable content URL.
 * @returns explicit user-text mention.
 */
export function contentReferenceMention(label: string, url: string): string {
  return `@[${label.replace(/\\/g, '\\\\').replace(/[\[\]]/g, '\\$&').replace(/[\r\n]/g, ' ')}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`
}

type MarkdownReferenceNode = {
  readonly type: string
  readonly url?: string | undefined
  readonly value?: string | undefined
  readonly alt?: string | null | undefined
  readonly children?: readonly MarkdownReferenceNode[] | undefined
  readonly position?: {
    readonly start: { readonly offset?: number | undefined }
    readonly end: { readonly offset?: number | undefined }
  } | undefined
}

function labelText(node: MarkdownReferenceNode): string {
  return node.value ?? node.alt ?? node.children?.map(labelText).join('') ?? ''
}

/**
 * Recognize canonical Markdown links, with an optional mention prefix, outside code and escaped text.
 * @param text - authored or copied Markdown.
 * @returns source-owned references retaining their exact clipboard spelling and ranges.
 */
export function parseWorkspaceReferences(text: string): readonly Omit<DraftReference, 'source'>[] {
  const references: Omit<DraftReference, 'source'>[] = []
  const visit = (node: MarkdownReferenceNode): void => {
    if (node.type === 'link' && node.url !== undefined) {
      const reference = parseContentReferenceLink(node.url)
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (reference !== null && start !== undefined && end !== undefined) {
        const offset = start > 0 && text[start - 1] === '@' ? start - 1 : start
        references.push({ offset, length: end - offset, ref: node.url, label: labelText(node),
          appearance: reference.type === 'session' ? 'session'
            : reference.type === 'project' && reference.kind === 'directory' ? 'folder' : 'file',
          clipboardText: text.slice(offset, end) })
      }
      return
    }
    node.children?.forEach(visit)
  }
  visit(fromMarkdown(text))
  return references
}

/** Parse explicit workspace links without resolving their contents or granting access. */
export const workspaceReferenceRule: UserTextRule<'workspace-content'> = {
  id: 'workspace-content', order: 5,
  match(text, from) {
    const reference = parseWorkspaceReferences(text).find(item => item.offset >= from)
    if (reference === undefined) return undefined
    return { id: 'workspace-content', start: reference.offset, end: reference.offset + reference.length,
      data: {
        label: reference.label,
        url: reference.ref,
        appearance: reference.appearance === 'session' || reference.appearance === 'folder' ? reference.appearance : 'file',
      } }
  },
}

/** Menu destination that lists conversations; it names no content, so it never reaches a draft. */
const CONVERSATIONS = '#orsus-conversations'

/**
 * Registerable @ source: discovery and each submission recheck current source permissions.
 * @param options - current actor's discovery, resolution, navigation, and localized copy.
 * @returns a source whose serialized text is stored in the normal user-message log.
 */
export function createSpaceReferenceSource(options: SpaceReferenceSourceOptions): InputTriggerSource {
  return {
    name: 'workspace-content', trigger: '@', showGroupTitle: false,
    async candidates(_session, request) {
      request.signal.throwIfAborted()
      const destination = request.navigation?.value ?? request.query
      const conversations = destination === CONVERSATIONS
      const { parent, beforeSeq } = sourceQuery(destination)
      const result = await options.candidates(request.navigation !== undefined || parent === null ? request.query : '', parent ?? undefined, beforeSeq)
      request.signal.throwIfAborted()
      // The session-reference source already lists each conversation at the top level.
      const listed = parent !== null ? result.candidates
        : result.candidates.filter(candidate => (candidate.kind === 'session') === conversations)
      const candidates = listed.map((candidate) => {
        const reference = parseContentReferenceLink(candidate.url)
        const untitled = reference?.type === 'session' && candidate.label === reference.sessionId
        return { name: untitled ? options.untitled : candidate.label, value: candidate.url, section: options.section,
          ...(candidate.description === undefined ? {} : { description: candidate.description }),
          icon: candidate.kind === 'session' ? 'session' as const
            : reference?.type === 'project' && reference.kind === 'directory' ? 'folder' as const : 'file' as const,
          drill: reference?.type === 'page' && reference.anchor === undefined
            || reference?.type === 'session' && reference.seq === undefined
            || reference?.type === 'project' && reference.kind === 'directory' }
      })
      if (parent === null && !conversations && result.candidates.some(candidate => candidate.kind === 'session')) {
        candidates.push({ name: options.messages, value: CONVERSATIONS, section: options.section, icon: 'session', drill: true })
      }
      if (result.nextBeforeSeq !== undefined && parent?.type === 'session') {
        const url = new URLSearchParams({ 'orsus-content': JSON.stringify(parent), beforeSeq: String(result.nextBeforeSeq) })
        candidates.push({ name: options.earlier, value: `#${url}`, section: options.section, icon: 'session', drill: true })
      }
      return candidates
    },
    header(_session, request) {
      return request.navigation === undefined ? undefined : [{ label: options.section, value: '@' },
        { label: request.navigation.label, value: request.navigation.value, current: true }]
    },
    onPick({ candidate, action }) {
      if (candidate.value === '@') return { text: '@', continue: true }
      if (candidate.value === CONVERSATIONS) return { text: '@', continue: true,
        navigation: { value: CONVERSATIONS, label: candidate.name } }
      if (candidate.value === undefined) return undefined
      const { parent: reference, beforeSeq } = sourceQuery(candidate.value)
      if (reference === null) return undefined
      if (beforeSeq !== undefined || action === 'drill') return { text: '@', continue: true,
        navigation: { value: candidate.value, label: candidate.name } }
      return { insert: { source: 'workspace-content', ref: candidate.value, label: candidate.name,
        appearance: reference.type === 'session' ? 'session'
          : reference.type === 'project' && reference.kind === 'directory' ? 'folder' : 'file',
        clipboardText: contentReferenceMention(candidate.name, candidate.value) } }
    },
    openReference(_session, { ref }) {
      if (parseContentReferenceLink(ref) === null) return false
      void options.open(ref).catch(options.reportError)
      return true
    },
    codec: {
      parse: parseWorkspaceReferences,
      clipboardText: ref => contentReferenceMention(options.section, ref),
      async serialize(ref, signal) {
        const reference = parseContentReferenceLink(ref)
        if (reference === null) throw new Error(options.invalid)
        const resolved = await options.resolve(reference, signal)
        signal.throwIfAborted()
        const body = resolved.body
        const text = resolved.selectedText ?? (body?.kind === 'text' ? body.text : options.nonText)
        const currentMetadata = resolved.kind !== 'page' || resolved.pinned || reference.type !== 'page' || reference.anchor !== undefined
          ? [] : [
            resolved.project === undefined ? '' : ['Current project metadata (separate from document revision):',
              JSON.stringify(resolved.project)].join('\n'),
            resolved.task == null ? '' : ['Current task agreement (separate from document revision):',
              JSON.stringify(resolved.task)].join('\n'),
          ].filter(Boolean)
        const suffix = currentMetadata.length === 0 ? '' : `\n\n${currentMetadata.join('\n\n')}`
        return `${contentReferenceMention(resolved.title, resolved.url)}\n${text}${suffix}`
      },
    },
  }
}

/** Decode source-owned pagination without changing the persisted reference URL. */
function sourceQuery(query: string): { parent: SpaceContentReference | null; beforeSeq?: number } {
  const parent = parseContentReferenceLink(query)
  if (parent !== null) return { parent }
  if (!query.startsWith('#')) return { parent: null }
  const params = new URLSearchParams(query.slice(1))
  const encoded = params.get('orsus-content')
  const cursor = params.get('beforeSeq')
  if (encoded === null || cursor === null) return { parent: null }
  const restored = parseContentReferenceLink(`#orsus-content=${encodeURIComponent(encoded)}`)
  const beforeSeq = Number(cursor)
  if (restored?.type !== 'session' || !Number.isSafeInteger(beforeSeq) || beforeSeq < 0) return { parent: null }
  return { parent: restored, beforeSeq }
}
