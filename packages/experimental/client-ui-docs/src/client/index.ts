/**
 * Browser entry of the Docs page: registers the main panel, its top-bar actions and path,
 * AI runner, and the page opener the Space tree uses.
 */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { createDerivedStore } from '@moonweaveai/orsus-client-store'
import { kit, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityBase, KindView, Source } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { createHostDocsAiRunner } from './ai-runner.ts'
import { DocsController } from './controller.ts'
import { Docs } from './Docs.tsx'
import { DocsSidebar } from './DocsSidebar.tsx'
import { DocPeekBody, registerDocsEntityAdapters } from './entity-adapters.tsx'
import { en, NS, zh, type DocsKey } from './locales.ts'
import type { PageLinkRemote } from './page-link.ts'
import { parseDocsHash } from './route.ts'
import { DOCS_PANEL, DocsTopbar } from './Topbar.tsx'
import { flatten, buildTree } from './tree.ts'
import type { Person } from './types.ts'
import { createElement, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Docs page copy. */
    docs: DocsKey
  }
}

/**
 * Convert a Space member into the page's person.
 * @param member - member of the Space directory.
 * @returns the person the page names in shares and comments.
 */
const personOfMember = (member: ReturnType<Context['uiSpaceMembers']['getSnapshot']>['members'][number]): Person =>
  ({ id: member.principalId, name: member.name, kind: member.human ? 'human' : 'agent', self: member.self })

/** Minimal person fields read from the `person` workspace kind when loaded. */
interface StorePerson extends EntityBase {
  readonly name?: string
  readonly kind?: 'human' | 'agent'
  readonly avatar?: string
  readonly online?: boolean
}

const NO_STORE_PEOPLE: readonly StorePerson[] = []

function storePeopleOf(store: Context['workspaceStore']): readonly StorePerson[] {
  const view = (store as { view(kind: string): KindView<StorePerson> | undefined }).view('person')
  return view?.items ?? NO_STORE_PEOPLE
}

function mergePeople(
  members: ReturnType<Context['uiSpaceMembers']['getSnapshot']>['members'],
  storePeople: readonly StorePerson[],
): readonly Person[] {
  const byId = new Map<string, Person>()
  const storeById = new Map<string, StorePerson>(storePeople.map(item => [item.id as string, item]))
  for (const member of members) {
    const base = personOfMember(member)
    const extra = storeById.get(member.principalId)
    byId.set(member.principalId, {
      ...base,
      ...(extra?.avatar === undefined ? {} : { avatar: extra.avatar }),
      ...(extra?.online === undefined ? {} : { online: extra.online }),
    })
  }
  for (const item of storePeople) {
    if (!byId.has(item.id)) {
      byId.set(item.id, {
        id: item.id,
        name: item.name ?? formatUiPrimitiveText('unnamed.member'),
        kind: item.kind ?? 'agent',
        ...(item.avatar === undefined ? {} : { avatar: item.avatar }),
        ...(item.online === undefined ? {} : { online: item.online }),
        self: false,
      })
    }
  }
  return [...byId.values()]
}

/** The part of the Space Remote that lists the agents anchored on records of this Space. */
interface RecordRemote {
  snapshot: (request: { spaceId: string; actorId: string }) => Promise<{
    readonly ok: boolean
    readonly value?: { readonly directoryAgents?: readonly { readonly id: string; readonly pageId: string }[] }
  }>
}

/** The part of the workspace store that finds a loaded record. */
interface RecordStore {
  load(kind: string): Promise<void>
  find(kind: string, id: string): unknown
}

/** The part of the entity router that opens a record in its own view. */
interface RecordRouter {
  open(ref: { readonly kind: string; readonly id: string }, mode: 'main'): void
}

/** The part of the Space Remote that files a page access request. */
interface AccessRequestRemote {
  requestPageAccess(request: {
    readonly spaceId: string
    readonly pageId: string
    readonly actorId: string
    readonly level: 'write'
  }): Promise<{ readonly ok: boolean }>
  accessState(request: {
    readonly spaceId: string
    readonly kind: 'page'
    readonly pageId: string
    readonly actorId: string
  }): Promise<{ readonly ok: true; readonly value: { readonly pending: boolean } } | { readonly ok: false }>
}

/** Browser services required before the Docs panel is mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess', 'uiSpaceMembers']

/** Main-panel id owned by the Docs page (`'docs'`, decoupled from `'spaces'`). */
export const PANEL_ID = DOCS_PANEL as MainPanelId

const DOC_PEEK_KIND = 'doc' as PeekKind

/**
 * Register the Docs panel, its top-bar actions, its path, and the opener of the Space tree.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-docs: dictionaries')
  const t = ctx.locale.bind(NS)
  const members = ctx.uiSpaceMembers
  let directory = members.getSnapshot()
  let storePeople = storePeopleOf(ctx.workspaceStore)
  let people: readonly Person[] = mergePeople(directory.members, storePeople)
  const peopleSource: Source<readonly Person[]> = {
    getSnapshot: () => {
      const nextDirectory = members.getSnapshot()
      const nextStorePeople = storePeopleOf(ctx.workspaceStore)
      if (nextDirectory !== directory || nextStorePeople !== storePeople) {
        directory = nextDirectory
        storePeople = nextStorePeople
        people = mergePeople(nextDirectory.members, nextStorePeople)
      }
      return people
    },
    subscribe: (listener) => {
      const stopMembers = members.subscribe(listener)
      const stopStore = ctx.workspaceStore.subscribe(listener)
      return () => { stopMembers(); stopStore() }
    },
  }
  /** The Space Remote and the signed-in member, or undefined while either is missing. */
  const asking = (): { space: AccessRequestRemote; spaceId: string; actorId: string } | undefined => {
    const { spaceId, members: entries } = members.getSnapshot()
    const actorId = entries.find(member => member.self)?.principalId
    const space = kit.optionalService(ctx, 'remote.space') as AccessRequestRemote | undefined
    return spaceId === null || actorId === undefined || space === undefined ? undefined : { space, spaceId, actorId }
  }
  const requestEditAccess = async (pageId: string): Promise<boolean> => {
    const at = asking()
    if (at === undefined) return false
    const result = await at.space.requestPageAccess({ spaceId: at.spaceId, pageId, actorId: at.actorId, level: 'write' })
    return result.ok
  }
  const requestWaiting = async (pageId: string): Promise<boolean> => {
    const at = asking()
    if (at === undefined) return false
    const result = await at.space.accessState({ spaceId: at.spaceId, kind: 'page', pageId, actorId: at.actorId })
    return result.ok && result.value.pending
  }
  const commands = new DocsController(ctx.workspaceStore, peopleSource, createHostDocsAiRunner(ctx), requestEditAccess,
    () => members.getSnapshot().spaceTitle, () => kit.optionalService(ctx, 'remote.spacePublicLinks') as PageLinkRemote | undefined, requestWaiting)
  ctx.effect(() => () => { commands.dispose() }, 'client-ui-docs: controller')
  ctx.effect(() => {
    const retainUnsaved = (event: BeforeUnloadEvent): void => {
      if (!commands.hasUnsavedChanges()) return
      event.preventDefault()
      // Typed text waits for a pause before it is written; closing does not wait.
      void commands.flush()
    }
    window.addEventListener('beforeunload', retainUnsaved)
    return () => { window.removeEventListener('beforeunload', retainUnsaved) }
  }, 'client-ui-docs: unsaved text protection')
  ctx.effect(() => {
    commands.start()
    const store = ctx.workspaceStore as { load(kind: string): Promise<void> }
    void store.load('person')
    void store.load('task')
    void store.load('file')
    void store.load('project')
    void store.load('goal')
    return () => undefined
  }, 'client-ui-docs: load docs and comments')
  const lang = (): string => ctx.locale.getLocale().active
  /** The view of the task, project, goal or file with this id, or the profile of the agent whose persona record has it. */
  const openRecord = async (pageId: string): Promise<(() => void) | undefined> => {
    const router = kit.optionalService(ctx, 'entityRouter') as RecordRouter | undefined
    const store = ctx.workspaceStore as RecordStore
    if (router !== undefined) {
      for (const kind of ['task', 'project', 'goal', 'file']) {
        await store.load(kind)
        if (store.find(kind, pageId) !== undefined) return () => { router.open({ kind, id: pageId }, 'main') }
      }
    }
    const at = asking()
    const openProfile = kit.optionalService(ctx, 'uiPeopleOpenAgentProfile') as ((agentId: string) => void) | undefined
    if (at === undefined || openProfile === undefined) return undefined
    const space = kit.optionalService(ctx, 'remote.space') as RecordRemote
    const result = await space.snapshot({ spaceId: at.spaceId, actorId: at.actorId })
    const agent = result.ok ? result.value?.directoryAgents?.find(candidate => candidate.pageId === pageId) : undefined
    return agent === undefined ? undefined : () => { openProfile(agent.id) }
  }
  const injected = () => ({ hooks: { model: commands.source }, commands, lang, now: () => Date.now(), openRecord })
  const openSignIn = kit.signInOpener(name => (typeof ctx.get === 'function' ? kit.optionalService(ctx, name) : undefined))
  const Authorized = kit.memberPage(ctx.uiSpaceMemberAccess, Docs, () => t('error.unauthenticated'), { onSignIn: openSignIn })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  const access = ctx.uiSpaceMemberAccess
  const canWrite = (): boolean => access.getSnapshot().signal?.aborted === false
    && members.getSnapshot().members.find(member => member.self)?.role !== 'guest'
  const watchMember = (listener: () => void): () => void => {
    const stops = [access.subscribe(listener), members.subscribe(listener)]
    return () => { for (const stop of stops) stop() }
  }
  const MemberSidebar = (props: ComponentProps<typeof DocsSidebar>): ReactNode =>
    createElement(DocsSidebar, { ...props, canWrite: useSyncExternalStore(watchMember, canWrite) })
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation',
    id: 'docs-spaces',
    order: 10,
    priority: -1,
    locale: NS,
    inject: () => ({
      commands,
      hooks: { model: commands.source, panel: ctx.layout.panelInfo },
      onSelectPanel: () => { ctx.layout.selectPanel(PANEL_ID) },
    }),
  }, MemberSidebar))
  ctx.slots.inject('shell.topbar', () => ctx.slots.register({
    name: 'shell.topbar', id: 'docs.actions', locale: NS, order: -10,
    inject: () => ({ commands, hooks: { model: commands.source, panel: ctx.layout.panelInfo } }),
  }, DocsTopbar))
  ctx.effect(() => {
    const path = createDerivedStore<readonly Crumb[]>(() => {
      const model = commands.source.getSnapshot()
      const rows = flatten(buildTree(model.docs))
      const row = rows.find(item => item.node.doc.id === model.ui.docId)
      if (row === undefined) return []
      return [...row.parents, row.node].map((node): Crumb => ({
        id: `docs:${node.doc.id}`, label: node.doc.title, omitSpaceRoot: 'phone', select: () => { commands.select(node.doc.id) },
      }))
    }, crumbs => JSON.stringify(crumbs.map(crumb => [crumb.id, crumb.label])), [
      listener => commands.source.subscribe(listener), listener => ctx.locale.subscribe(listener),
    ])
    const unregister = ctx.breadcrumbs.register(PANEL_ID, path.source)
    return () => { unregister(); path.dispose() }
  }, 'client-ui-docs: breadcrumbs')
  const openFullDoc = (pageId: string, rowId?: string): boolean => {
    const trimmed = pageId.trim()
    if (trimmed === '') return false
    commands.openOrQueue(trimmed, rowId)
    ctx.layout.selectPanel(PANEL_ID)
    return true
  }
  ctx.effect(() => {
    const applyHash = (): void => {
      const parsed = parseDocsHash(window.location.hash)
      if (parsed === null) return
      if (parsed.kind === 'trash') {
        if (commands.ui.getSnapshot().pendingDocId !== null) commands.select(null)
        commands.openDialog('trash')
        ctx.layout.selectPanel(PANEL_ID)
        return
      }
      if (commands.ui.getSnapshot().dialog === 'trash') commands.openDialog(null)
      if (parsed.kind === 'root') {
        const ui = commands.ui.getSnapshot()
        if (ui.docId !== null || ui.pendingDocId !== null) commands.select(null)
        return
      }
      const ui = commands.ui.getSnapshot()
      // The page writes the shown doc into the address; reading it back must not reload that doc.
      if (parsed.kind === 'doc' && ui.docId === parsed.docId && ui.pendingDocId === null) return
      openFullDoc(parsed.docId, parsed.kind === 'row' ? parsed.rowId : undefined)
    }
    applyHash()
    window.addEventListener('hashchange', applyHash)
    window.addEventListener('popstate', applyHash)
    return () => {
      window.removeEventListener('hashchange', applyHash)
      window.removeEventListener('popstate', applyHash)
    }
  }, 'client-ui-docs: hash routing')
  ctx.effect(() => ctx.provide('uiSpaceDocsOpener', (pageId: string) => openFullDoc(pageId)), 'client-ui-docs: page opener')

  let sidePeekAvailable = false
  ctx.inject(['sidePeek'], (peekScope) => {
    peekScope.slots.inject('shell.peek', () => peekScope.slots.register({
      name: 'shell.peek',
      key: DOC_PEEK_KIND,
      locale: NS,
      inject: () => ({
        store: ctx.workspaceStore,
        peopleSource,
        t,
        openFullPage: openFullDoc,
      }),
    }, DocPeekBody))
    peekScope.effect(() => {
      sidePeekAvailable = true
      const disposePeek = peekScope.sidePeek.register(DOC_PEEK_KIND, {
        crumbs: (peekId) => {
          const derived = createDerivedStore<readonly Crumb[]>(() => {
            const view = ctx.workspaceStore.view('doc')
            const doc = view.byId.get(peekId) ?? view.items.find(item => String(item.id) === String(peekId))
            return [{ id: `doc:${peekId}`, label: doc?.title.trim() || t('title.untitled') }]
          }, items => items.map(item => `${item.id}:${item.label}`).join('\0'), [
            listener => ctx.workspaceStore.subscribe(listener),
            listener => ctx.locale.subscribe(listener),
          ])
          return derived.source
        },
        expand: (peekId) => {
          openFullDoc(peekId)
        },
      })
      return () => {
        sidePeekAvailable = false
        disposePeek()
      }
    }, 'client-ui-docs: side peek')
  })

  const openDoc = (id: string, mode: 'peek' | 'main'): void => {
    if (mode === 'peek' && sidePeekAvailable && typeof ctx.get === 'function') {
      const sidePeek = ctx.get('sidePeek')
      if (sidePeek !== undefined) {
        try {
          if (sidePeek.open({ kind: DOC_PEEK_KIND, id: id as PeekId })) return
        } catch (_peekErr: unknown) {
          // Fall back to main Docs panel when shell.peek slot is unavailable.
        }
      }
    }
    openFullDoc(id)
  }

  ctx.inject(['entityRegistry'], (entityScope) => {
    entityScope.effect(() => registerDocsEntityAdapters({
      entityRegistry: entityScope.entityRegistry,
      store: ctx.workspaceStore,
      peopleSource,
      t,
      openDoc,
    }), 'client-ui-docs: entity adapters')
  })
}
