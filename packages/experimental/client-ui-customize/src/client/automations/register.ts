/** The browser services the Automations page uses when the deployment has them: connected apps, models, and Sessions. */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { ModelAvailability } from '../Automations.tsx'
import { NO_APPS, connectionsOf, type AppsModel } from './apps.ts'
import { SharedDirectory, type DirectoryAnswer } from '../directory/shared-directory.ts'
import { createProposer, namingReads, type ProposalSessions, type Proposer, type WorkReader } from './proposal.ts'

/** The part of `remote.integrations` this page reads. */
interface DirectoryRemote {
  directory(signal?: AbortSignal): Promise<DirectoryAnswer>
  read?(
    request: { readonly id: string; readonly operation: string; readonly input: Record<string, never> }, signal: AbortSignal,
  ): Promise<{ readonly ok: true; readonly value: { readonly data: unknown } } | { readonly ok: false }>
}

interface SessionList {
  readonly list?: { getSnapshot(): { readonly byId: Readonly<Record<string, { readonly displayTitle?: string | undefined }>> } }
}

interface ModelRemote {
  modelCatalog?(): Promise<{
    readonly ok: boolean
    readonly value?: { readonly groups?: readonly { readonly models?: readonly unknown[] }[] }
  }>
}

/**
 * Follow the optional services. Connected apps are read again each time the page's address is opened, so an app
 * connected on the Plugins page shows without a reload.
 * @param ctx - browser context.
 * @param title - name given to a drafting Session.
 * @param shared - directory reads shared with the other parts of the plugin.
 * @returns the page's stores and a reader of the drafting function.
 */
export function automationServices(ctx: Context, title: () => string, shared = new SharedDirectory()): {
  readonly apps: ReturnType<typeof createSnapshotStore<AppsModel>>
  readonly models: ReturnType<typeof createSnapshotStore<ModelAvailability>>
  readonly propose: () => Proposer | undefined
  readonly sessionTitle: (sessionId: string) => string | undefined
} {
  const apps = createSnapshotStore<AppsModel>(NO_APPS)
  const models = createSnapshotStore<ModelAvailability>({})

  ctx.inject(['remote', 'remote.integrations'], (scope) => {
    scope.effect(() => {
      const controller = new AbortController()
      const remote = kit.optionalService(scope, 'remote.integrations') as DirectoryRemote | undefined
      let latest = 0
      const load = async (): Promise<void> => {
        if (remote === undefined) return
        const ticket = ++latest
        const answer = await shared.read(() => remote.directory()).catch(() => ({ ok: false as const }))
        if (controller.signal.aborted || ticket !== latest) return
        if (answer.ok) apps.set({ status: 'ready', connections: connectionsOf(answer.value) })
        // A failed refresh keeps the connections already read.
        else if (apps.getSnapshot().status !== 'ready') apps.set({ status: 'error', connections: [] })
      }
      const onHash = (): void => { if (window.location.hash.toLowerCase().startsWith('#/automations')) void load() }
      apps.set({ status: 'loading', connections: [] })
      void load()
      window.addEventListener('hashchange', onHash)
      const stopReset = scope.on('connection/reset', () => { void load() })
      const stopChanges = shared.subscribe(() => { void load() })
      return () => {
        stopChanges()
        controller.abort()
        window.removeEventListener('hashchange', onHash)
        stopReset()
        apps.set(NO_APPS)
      }
    }, 'client-ui-customize: connected apps for automations')
  })

  ctx.inject(['remote', 'remote.session'], (scope) => {
    scope.effect(() => {
      let live = true
      const remote = kit.optionalService(scope, 'remote.session') as ModelRemote | undefined
      const load = async (): Promise<void> => {
        const answer = await remote?.modelCatalog?.().catch(() => undefined)
        const groups = answer?.ok === true ? answer.value?.groups : undefined
        // An unanswered catalog stays unknown, so a member with a model is never told there is none.
        if (live && groups !== undefined) models.set({ hasModel: groups.some(group => (group.models?.length ?? 0) > 0) })
      }
      const onHash = (): void => { if (window.location.hash.toLowerCase().startsWith('#/automations')) void load() }
      void load()
      window.addEventListener('hashchange', onHash)
      return () => {
        live = false
        window.removeEventListener('hashchange', onHash)
        models.set({})
      }
    }, 'client-ui-customize: model availability for automations')
  })

  const read: WorkReader = async (connections, signal) => {
    const remote = kit.optionalService(ctx, 'remote.integrations') as DirectoryRemote | undefined
    const answers = await Promise.all(namingReads(connections).map(async (request) => {
      // A read that fails only leaves those values for the member to fill in.
      const answer = await remote?.read?.({ ...request, input: {} }, signal).catch(() => undefined)
      return answer?.ok === true ? `- ${request.id} ${request.operation}: ${JSON.stringify(answer.value.data).slice(0, 1500)}` : undefined
    }))
    return answers.filter(line => line !== undefined)
  }

  let proposer: { readonly sessions: ProposalSessions; readonly propose: Proposer } | undefined
  return {
    apps,
    models,
    propose: () => {
      const sessions = kit.optionalService(ctx, 'sessions') as ProposalSessions | undefined
      if (sessions === undefined) return undefined
      if (proposer?.sessions !== sessions) proposer = { sessions, propose: createProposer(sessions, title, undefined, read) }
      return proposer.propose
    },
    sessionTitle: id => (kit.optionalService(ctx, 'sessions') as SessionList | undefined)?.list?.getSnapshot().byId[id]?.displayTitle,
  }
}
