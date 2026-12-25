/**
 * Unified Web `@` reference source. File and session discovery run through
 * the cancellable generated Remote namespaces in parallel with deterministic
 * ordering and labels.
 * Candidate requests retain an existing Client Session through completion
 * and wait for its initial history open to succeed before contacting the Host.
 *
 * Rows carry only what distinguishes them: a file names its parent directory
 * (nothing at the workspace root), a directory listing names none because its
 * breadcrumb already does, and a session names its workspace only when that
 * workspace is not the current one. A session is dated from the Host session
 * list, so the `@` menu and the session list never disagree about its age.
 *
 * @module @moonweaveai/orsus-client-ui-reference/client
 */
// Type-only: pulls the generated Remote API and ctx.remote merge through the Client assembly boundary.
import type {} from '@moonweaveai/orsus-api-remotes/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { EntitySearchCandidate, EntitySnapshot } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { ISessions, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import { kit, relativeTime } from '@moonweaveai/orsus-client-ui-primitives'
import type { UserTextNodeProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import { FileReference, FolderReference, type FileReferenceInjected } from './FileReference.tsx'
import { fileReferenceRule, folderReferenceRule } from './user-text-rules.ts'
export type {} from './user-text-rules.ts'
import type {
  ClientSessionContext, InputTriggerCrumb, InputTriggerServiceContract, InputTriggerSource,
} from '@moonweaveai/orsus-client-ui-input-trigger/client'
import { formatFileMention } from '@moonweaveai/orsus-file-reference/grammar'
import type { FileReferenceCandidate } from '@moonweaveai/orsus-file-reference/types'
import type { SessionReferenceMentionCandidate } from '@moonweaveai/orsus-session-reference/types'
import { abbreviateHomePath, fileAddressFor } from '@moonweaveai/orsus-util-workspace-path'
import { en, NS, zh, type ReferenceKey } from './locales.ts'

declare module '@moonweaveai/orsus-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** File and Session candidates waiting for initial history and their RPC results. */
    referenceCandidates: unknown
  }
}

/** Required services: the trigger registry, the Remote namespaces, and the copy. */
export const inject = [
  'inputTriggers', 'locale', 'sessions', 'remote', 'remote.fileReferences',
  'remote.sessionReferenceResolver', 'sidebarRight', 'slots', 'uiConversation',
]

/**
 * Register the combined `@file` / `@session` source and independent file/folder text providers.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-reference: dictionaries')
  const t = ctx.locale.bind(NS)
  const sessions = ctx.get('sessions') as ISessions
  ctx.uiConversation.userText.register(fileReferenceRule)
  ctx.uiConversation.userText.register(folderReferenceRule)
  ctx.slots.inject('conversation.user.text.node', function* () {
    yield ctx.slots.register({
      name: 'conversation.user.text.node', key: 'file', priority: 100, locale: NS,
      inject: (sessionId: UserTextNodeProps<'file'>['sessionId']): FileReferenceInjected => ({
        openFile: (path) => {
          const cwd = sessions.list.getSnapshot().byId[sessionId]?.cwd
          ctx.sidebarRight.openResource(fileAddressFor(sessionId, cwd, path))
        },
      }),
    }, FileReference)
    yield ctx.slots.register({ name: 'conversation.user.text.node', key: 'folder', priority: 100 }, FolderReference)
  })
  const source: InputTriggerSource = {
    trigger: '@',
    name: 'reference',
    showGroupTitle: false,
    async candidates(session: ClientSessionContext, { query, quoted, drilled, signal }) {
      if (sessions.binding(session.sessionId) === undefined) {
        throw new Error(`reference candidates require a retained session "${session.sessionId}"`)
      }
      const [fileItems, sessionItems] = await sessions.using(
        session.sessionId,
        { source: 'referenceCandidates', signal },
        async (reference) => {
          signal.throwIfAborted()
          const state = reference.binding.session.getSnapshot()
          if (state.openState !== 'open') {
            throw state.openError ?? new Error(`session "${session.sessionId}" is not open`)
          }
          const fileLookup = ctx.remote.fileReferences.list(session.sessionId, query, signal)
            .then(result => result.ok ? result.value : [])
          const sessionLookup = quoted === true
            ? Promise.resolve([] as SessionReferenceMentionCandidate[])
            : ctx.remote.sessionReferenceResolver.candidates(session.sessionId, query, signal)
              .then(result => result.ok ? result.value : [])
          return Promise.all([fileLookup, sessionLookup])
        },
      )
      if (signal.aborted) return []
      // The header already names the directory being listed; rows repeat it only
      // when there is no header to carry it.
      const withLocation = crumbsFor(query, quoted === true, drilled, t) === undefined
      const now = Date.now()
      const home = ctx.remote.$host.home
      const listed = sessions.list.getSnapshot().byId
      const sessionRows = sessionItems.map((candidate) => {
        const summary = listed[candidate.sessionId]
        const child = summary?.origin === 'subagent' && summary.parentId === session.sessionId
        return {
          child,
          row: sessionCandidate(
            candidate,
            sessionLabel(candidate, t),
            summary?.updatedAt ?? candidate.createdAt,
            now,
            home,
            t(child ? 'section.subagents' : 'section.sessions'),
            t,
          ),
        }
      })
      return [
        ...fileItems.flatMap(candidate => fileCandidate(candidate, quoted === true, withLocation, t)),
        ...sessionRows.filter(item => item.child).map(item => item.row),
        ...sessionRows.filter(item => !item.child).map(item => item.row),
      ]
    },
    header(_session: ClientSessionContext, req) {
      return crumbsFor(req.query, req.quoted === true, req.drilled, t)
    },
    onPick({ candidate, action }) {
      const value = parseCandidate(candidate.value)
      if (value?.kind === 'file') {
        // A directory row carries two verbs: the settling pick resolves the
        // folder itself as an atomic reference, while the drill action (Tab /
        // row chevron / a header crumb) keeps the literal descent text and
        // the open menu.
        if (value.fileKind === 'directory' && action === 'drill') {
          return { text: value.mention, continue: true }
        }
        return {
          insert: {
            source: 'reference',
            ref: value.mention,
            label: value.fileKind === 'directory' ? `${value.label}/` : value.label,
            appearance: value.fileKind === 'directory' ? 'folder' : 'file',
            clipboardText: value.mention,
          },
        }
      }
      if (value?.kind === 'session') {
        return {
          insert: {
            source: 'reference',
            ref: value.mention,
            label: value.label,
            appearance: 'session',
            clipboardText: value.mention,
          },
        }
      }
      return undefined
    },
    openReference(session, { ref, appearance }) {
      if (appearance !== 'file') return false
      const path = ref.startsWith('@"') ? ref.slice(2, -1) : ref.slice(1)
      const cwd = sessions.list.getSnapshot().byId[session.sessionId]?.cwd
      ctx.sidebarRight.openResource(fileAddressFor(session.sessionId, cwd, path))
      return true
    },
    codec: {
      clipboardText: ref => ref,
      serialize: ref => Promise.resolve(ref),
    },
  }
  const inputTriggers = ctx.get('inputTriggers') as InputTriggerServiceContract
  ctx.effect(() => inputTriggers.registerSource(source), 'ui-reference: @ source')

  ctx.inject(['entityRegistry'], (scope) => {
    const readSessionSummary = (id: string): SessionSummary | undefined => {
      const byId = sessions.list.getSnapshot().byId as Readonly<Record<string, SessionSummary | undefined>>
      return byId[id]
    }
    const formatSessionAge = (updatedAt: number): string => {
      const { unit, n } = relativeTime(updatedAt, Date.now())
      return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
    }
    const sessionSnapshot = (summary: SessionSummary): EntitySnapshot => {
      const title = humanSessionTitle(summary, t)
      const home = ctx.remote.$host.home
      const location = summary.cwd === undefined ? undefined : abbreviateHomePath(summary.cwd, home)
      const age = formatSessionAge(summary.updatedAt)
      const subtitle = location === undefined ? age : `${location} · ${age}`
      const badge = summary.running
        ? t('entity.sessionRunning')
        : summary.origin === 'subagent'
          ? t('section.subagents')
          : undefined
      return {
        status: 'ready',
        kind: 'session',
        id: summary.id,
        title,
        subtitle,
        ...(badge === undefined ? {} : { badge }),
        ...(summary.running ? { statusTone: 'info' as const } : {}),
        icon: 'session',
      }
    }
    const openSessionById = (id: string): void => {
      const uiWorkspace = typeof ctx.get === 'function'
        ? kit.optionalService(ctx, 'uiWorkspace') as { readonly openSession?: (sessionId: string) => void } | undefined
        : undefined
      if (typeof uiWorkspace?.openSession === 'function') {
        uiWorkspace.openSession(id)
        return
      }
      const selectable = sessions as ISessions & { readonly selectSession?: (sessionId: string) => void }
      selectable.selectSession?.(id)
    }
    const activeSessionSummary = (): SessionSummary | undefined => {
      const list = sessions.list.getSnapshot()
      const all = Object.values(list.byId)
      return all.find(item => (item.retainedBy.mainView ?? 0) > 0)
        ?? (list.ids[0] === undefined ? undefined : list.byId[list.ids[0]])
        ?? all[0]
    }

    scope.effect(function* () {
      yield scope.entityRegistry.register({
        kind: 'session',
        peek(id) {
          const summary = readSessionSummary(id)
          return summary === undefined ? undefined : sessionSnapshot(summary)
        },
        subscribe(listener) {
          return sessions.list.subscribe(listener)
        },
        search(query, limit): readonly EntitySearchCandidate[] {
          const needle = query.trim().toLowerCase()
          const list = sessions.list.getSnapshot()
          const seen = new Set<string>()
          const rows: SessionSummary[] = []
          for (const id of list.ids) {
            const item = list.byId[id]
            if (item !== undefined && !seen.has(item.id)) {
              seen.add(item.id)
              rows.push(item)
            }
          }
          for (const item of Object.values(list.byId)) {
            if (!seen.has(item.id)) {
              seen.add(item.id)
              rows.push(item)
            }
          }
          return rows
            .filter((item) => {
              if (needle === '') return true
              const title = humanSessionTitle(item, t).toLowerCase()
              return title.includes(needle)
                || item.id.toLowerCase().includes(needle)
                || (item.cwd?.toLowerCase().includes(needle) ?? false)
            })
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, limit)
            .map((item) => {
              const snap = sessionSnapshot(item)
              return {
                kind: 'session',
                id: item.id,
                title: snap.title,
                ...(snap.subtitle === undefined ? {} : { subtitle: snap.subtitle }),
                ...(snap.badge === undefined ? {} : { badge: snap.badge }),
                icon: 'session',
              }
            })
        },
        open(ref) {
          openSessionById(ref.id)
        },
      })

      if (scope.entityRegistry.getAdapter('file') === undefined) {
        yield scope.entityRegistry.register({
          kind: 'file',
          peek(id) {
            return pathFallbackSnapshot('file', id)
          },
          open(ref) {
            const target = activeSessionSummary()
            if (target === undefined) return
            ctx.sidebarRight.openResource(fileAddressFor(target.id, target.cwd, ref.id))
          },
        })
      }

      if (scope.entityRegistry.getAdapter('folder') === undefined) {
        yield scope.entityRegistry.register({
          kind: 'folder',
          peek(id) {
            return pathFallbackSnapshot('folder', id)
          },
        })
      }
    }, 'ui-reference: entity adapters')
  })
}

/** The candidate's name; the Host sends the id of a Session no one named, which says nothing to a person. */
function sessionLabel(candidate: SessionReferenceMentionCandidate, t: Translate): string {
  const label = candidate.displayTitle ?? candidate.label
  return label === candidate.sessionId ? t('session.untitled') : label
}

function humanSessionTitle(summary: SessionSummary, t: Translate): string {
  const rawProjected = (summary.projectionValues as { readonly title?: unknown } | undefined)?.title
  const projected = typeof rawProjected === 'string' ? rawProjected.trim() : ''
  if (projected !== '') return projected
  const durable = summary.title?.trim() ?? ''
  if (durable !== '') return durable
  const display = summary.displayTitle.trim()
  return display !== '' ? display : t('session.untitled')
}

function pathFallbackSnapshot(kind: 'file' | 'folder', id: string): EntitySnapshot {
  const clean = id.replace(/\/+$/, '')
  const slash = clean.lastIndexOf('/')
  const name = slash >= 0 ? clean.slice(slash + 1) : clean
  const parent = slash > 0 ? clean.slice(0, slash) : undefined
  return {
    status: 'ready',
    kind,
    id,
    title: name || id,
    ...(parent === undefined ? {} : { subtitle: parent }),
    icon: kind,
  }
}

type Translate = (key: ReferenceKey, params?: Record<string, unknown>) => string

type ReferenceCandidateValue =
  | { kind: 'file'; fileKind: FileReferenceCandidate['kind']; label: string; mention: string }
  | { kind: 'session'; label: string; mention: string }

/**
 * The breadcrumb of a drilled directory listing, from the workspace root down
 * to the directory being listed.
 *
 * Only a drill produces one: a path the user typed carries its own context in
 * the draft, while a drill replaced the text they were reading with a deeper
 * one and owes them the way back.
 * @param query - the live query, path text following `@` or `@"`.
 * @param quoted - whether the active token is an open quoted path.
 * @param drilled - whether a drill pick, rather than typing, produced the query.
 * @param t - the reference dictionary.
 * @returns the crumbs, or undefined when this listing needs no header.
 */
function crumbsFor(
  query: string,
  quoted: boolean,
  drilled: boolean,
  t: Translate,
): readonly InputTriggerCrumb[] | undefined {
  if (!drilled) return undefined
  const slash = query.lastIndexOf('/')
  if (slash < 0) return undefined
  const segments = query.slice(0, slash).split('/').filter(segment => segment !== '')
  const crumbs: InputTriggerCrumb[] = [{
    label: t('crumb.root'),
    value: directoryValue(t('crumb.root'), quoted ? '@"' : '@'),
  }]
  for (const [index, segment] of segments.entries()) {
    const path = segments.slice(0, index + 1).join('/')
    const mention = formatFileMention({ path, kind: 'directory' }, quoted)
    // A trail whose steps cannot all be written back as mention text would
    // send the user somewhere they did not click; show no header instead.
    if (mention === undefined) return undefined
    crumbs.push({
      label: segment,
      value: directoryValue(segment, mention),
      ...(index === segments.length - 1 ? { current: true } : {}),
    })
  }
  return crumbs
}

/** Project one directory destination as the drill payload `onPick` already understands. */
function directoryValue(label: string, mention: string): string {
  const value: ReferenceCandidateValue = { kind: 'file', fileKind: 'directory', label, mention }
  return JSON.stringify(value)
}

function fileCandidate(
  candidate: FileReferenceCandidate,
  preserveQuote: boolean,
  withLocation: boolean,
  t: Translate,
) {
  const mention = formatFileMention(candidate, preserveQuote)
  if (mention === undefined) return []
  const slash = candidate.path.lastIndexOf('/')
  const name = candidate.path.slice(slash + 1)
  const parent = slash < 0 ? '' : candidate.path.slice(0, slash)
  const directory = candidate.kind === 'directory'
  const value: ReferenceCandidateValue = {
    kind: 'file',
    fileKind: candidate.kind,
    label: name,
    mention,
  }
  return [{
    name: `${name}${directory ? '/' : ''}`,
    // The location is the parent alone: repeating the name the row already
    // shows says nothing, and a workspace-root entry has no parent to name.
    ...(withLocation && parent !== '' ? { description: parent } : {}),
    icon: directory ? 'folder' as const : 'file' as const,
    section: t('section.files'),
    value: JSON.stringify(value),
    ...(directory ? { drill: true } : {}),
  }]
}

function sessionCandidate(
  candidate: SessionReferenceMentionCandidate,
  label: string,
  updatedAt: number,
  now: number,
  home: string | undefined,
  section: string,
  t: Translate,
) {
  const { unit, n } = relativeTime(updatedAt, now)
  const age = unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
  // Candidates are ranked by workspace affinity, so the location only tells
  // the user something when it is not the workspace they are already in.
  const location = candidate.sameWorkspace
    ? undefined
    : candidate.cwd === undefined ? t('candidate.noCwd') : abbreviateHomePath(candidate.cwd, home)
  const value: ReferenceCandidateValue = {
    kind: 'session',
    label,
    mention: candidate.mention,
  }
  return {
    name: label,
    description: location === undefined ? age : `${location} · ${age}`,
    icon: 'session' as const,
    section,
    value: JSON.stringify(value),
  }
}

function parseCandidate(value: string | undefined): ReferenceCandidateValue | undefined {
  if (value === undefined) return undefined
  return JSON.parse(value) as ReferenceCandidateValue
}
