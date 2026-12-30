/** Every surface of CLI workers: chat line, dock, tab, `@` list, "+" row, Session marks and settings page. */
import type { Context } from '@moonweaveai/cordis'
import type { ResourceProvider } from '@moonweaveai/orsus-client-resources/client'
import { cliFailureWords } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-ui-commands/client'
import type {} from '@moonweaveai/orsus-client-ui-input-trigger/client'
import type { CliWorkersService } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-terminal/client'
import type { NS } from '../locales.ts'
import { createWorkers } from './store.ts'
import { agentLine, cliMentionRows, cliMentionSource, mentionable } from './mentions.ts'
import { cliIcon } from './CliLogo.tsx'
import { CliReference, cliReferenceRule, followAgentNames } from './user-text.tsx'
import { AgentsSection, type AgentsSectionInjected } from './AgentsSection.tsx'
import { ChannelMarks, SidebarMarks } from './SidebarMarks.tsx'
import { WorkerDock, type WorkerDockInjected } from './WorkerDock.tsx'
import { WorkerCallRow, WorkerLine, type WorkerCallInjected, type WorkerLineInjected } from './WorkerLine.tsx'
import { WorkerTab, WorkerTabTitle, type WorkerTabInjected, type WorkerTabTitleInjected } from './WorkerTab.tsx'

const TAB_ID = '@moonweaveai/orsus-client-ui-subagent/worker'
const ADDRESS = 'orsus-resource://cliworker/run/'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface ResourceProtocolMap {
    cliworker: { readonly runId: string }
  }
}

const provider: ResourceProvider<'cliworker'> = {
  protocol: 'cliworker',
  async *open(address, { signal }) {
    if (!address.startsWith(ADDRESS)) throw new Error(`ui-subagent: invalid worker address "${address}"`)
    yield { ok: true, value: { runId: decodeURIComponent(address.slice(ADDRESS.length)) } }
    if (!signal.aborted) await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  },
}

/**
 * Register the CLI worker surfaces.
 * @param ctx - client root context.
 * @param t - the `subagent` translator.
 */
export function registerWorkers(ctx: Context, t: TranslateNS<typeof NS>): void {
  const { store, actions } = createWorkers(ctx)
  const hooks = { workers: store }
  const openWorker = (runId: string): void => {
    if (runId !== '') ctx.sidebarRight.openResource(`${ADDRESS}${encodeURIComponent(runId)}`, { kind: 'cliworker', preferNewPane: true })
  }
  const lineInjected = () => ({
    hooks,
    openWorker,
    explain: (recorded, name) => cliFailureWords(recorded, name, t),
    failedPlain: name => t('worker.failedPlain', { name }),
    detailsLabel: () => t('worker.failure.details'),
    answerApproval: actions.answer,
    resolveText: ctx.locale.resolveText.bind(ctx.locale),
    approvalLabels: () => ({
      asking: t('worker.state.asking'),
      question: (name, tool) => t('worker.question', { name, tool }),
      allowOnce: t('worker.allowOnce'),
      deny: t('worker.deny'),
    }),
  }) satisfies WorkerLineInjected

  ctx.slots.inject('tool.call.toolview', function* () {
    yield ctx.slots.register({
      name: 'tool.call.toolview',
      key: 'dispatch_harness',
      inject: (): WorkerCallInjected => ({
        explain: (recorded, name) => cliFailureWords(recorded, name, t),
        failedPlain: name => t('worker.failedPlain', { name }),
        detailsLabel: () => t('worker.failure.details'),
        nameOf: id => store.getSnapshot().agents.find(agent => agent.id === id)?.displayName ?? id,
      }),
    }, WorkerCallRow)
  })
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'conversation.chat.worker', scope: 'root', locale: 'chat', inject: lineInjected,
  }, WorkerLine), 'ui-subagent: worker line')
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'cli-workers',
    order: 40,
    locale: 'subagent',
    inject: (): WorkerDockInjected => ({
      hooks,
      clearMention: actions.clearMention,
    }),
  }, WorkerDock))
  ctx.slots.inject('sidebar.session.row.badge', () => ctx.slots.register({
    name: 'sidebar.session.row.badge', id: 'cli-workers', order: 10, inject: () => ({ hooks }),
  }, SidebarMarks))
  ctx.slots.inject('messages.row.badge', () => ctx.slots.register({
    name: 'messages.row.badge', id: 'cli-workers', order: 10, inject: () => ({ hooks }),
  }, ChannelMarks))

  let lastSession: SessionId | undefined
  ctx.effect(() => {
    const read = (): void => { lastSession = ctx.sidebarRight.mounted.getSnapshot() ?? lastSession }
    read()
    return ctx.sidebarRight.mounted.subscribe(read)
  }, 'ui-subagent: last Session on screen')
  const signIn = (command: string): boolean => {
    if (lastSession === undefined || !ctx.sidebarRight.knows('terminal')) return false
    ctx.sidebarRight.openSessionTab(lastSession, 'terminal', { params: { input: command } })
    return true
  }

  ctx.inject(['resources', 'sidebarRightTabs'], (scope) => {
    scope.effect(() => scope.resources.register(provider), 'ui-subagent: worker resource')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: TAB_ID,
      kind: 'cliworker',
      patterns: [`${ADDRESS}**`],
      priority: 'builtin',
      canOpen: address => address.startsWith(ADDRESS),
      title: () => t('worker.tab'),
    }), 'ui-subagent: worker tab type')
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab',
      key: TAB_ID,
      locale: 'subagent',
      inject: (): WorkerTabInjected => ({
        hooks, watchTranscript: actions.watchTranscript, keep: actions.keep, send: actions.send, stop: actions.stop, answer: actions.answer,
        chooseModel: actions.chooseModel, allowConversation: actions.allowConversation, dismissError: actions.dismissError,
        signIn, resolveText: ctx.locale.resolveText.bind(ctx.locale),
      }),
    }, WorkerTab))
    scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: TAB_ID,
      locale: 'subagent',
      inject: (): WorkerTabTitleInjected => ({ hooks }),
    }, WorkerTabTitle))
  })

  const cliWorkers: CliWorkersService = {
    state: store,
    openWorker,
    stop: actions.stop,
    keep: actions.keep,
    clearFinished: actions.clearFinished,
    dismissError: actions.dismissError,
  }
  ctx.provide('cliWorkers', cliWorkers)
  ctx.provide('cliMentionRows', cliMentionRows(store, t))
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() => followAgentNames(store, agents => scope.uiConversation.userText.register(cliReferenceRule(agents))),
      'ui-subagent: CLI names in sent messages')
    scope.slots.inject('conversation.user.text.node', () => scope.slots.register(
      { name: 'conversation.user.text.node', key: 'cli-agent', priority: 100 }, CliReference))
  })
  ctx.inject(['inputTriggers'], (scope) => {
    scope.effect(() => scope.inputTriggers.registerSource(cliMentionSource(() => store.getSnapshot().agents, t)), 'ui-subagent: CLI mentions')
  })
  ctx.inject(['commandUi'], (scope) => {
    scope.effect(() => scope.commandUi.register({
      name: 'cli-agent',
      label: () => t('worker.plus'),
      available: () => mentionable(store.getSnapshot().agents).length > 0,
      ui: {
        kind: 'popupSelect',
        options: () => Promise.resolve(mentionable(store.getSnapshot().agents).map(agent => ({
          id: agent.id,
          label: agent.displayName,
          detail: agentLine(agent, t),
          icon: cliIcon(agent.id),
        }))),
        onSelect: (option, session) => {
          const agent = store.getSnapshot().agents.find(item => item.id === option.id)
          if (agent !== undefined) actions.requestMention(session.sessionId, agent)
        },
      },
    }), 'ui-subagent: CLI agent command')
  })

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'cli-agents',
    order: 22,
    label: () => t('worker.group'),
    locale: 'subagent',
    inject: (): AgentsSectionInjected => ({
      hooks,
      check: actions.check,
      update: actions.update,
      add: actions.add,
      remove: actions.remove,
      dismissError: actions.dismissError,
      signIn,
    }),
  }, AgentsSection))
}
