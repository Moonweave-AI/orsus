/**
 * Connects CLI workers to the conversation that started them: a message that names a CLI agent
 * ("@Codex …") starts a worker, and a finished worker's result returns to that conversation's agent.
 *
 * @module @moonweaveai/orsus-subagent/harness-conversation
 */

import type { Context } from '@moonweaveai/cordis'
import { createUserMessage, type ContextFormed, type UserMessage } from '@moonweaveai/orsus-llm'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-working-directory'
import type {} from '@moonweaveai/orsus-session-projection'
import type { HarnessDescriptor, HarnessRunRecord } from './harness-types.ts'
import { workerResultKey } from './projection.ts'

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /** A CLI worker of this conversation started or ended. */
    'cli-worker': {
      kind: 'cli-worker'
      runId: string
      harnessId: string
      /** Display name of the CLI agent. */
      agentName: string
      task: string
      state: 'started' | 'completed' | 'failed' | 'stopped' | 'unavailable'
      /** End of the settled turn a result notice reports; with `runId` it identifies the notice. */
      endedAt?: number
    } & ContextFormed
  }
}

const MAX_RESULT_CHARS = 16_000
const MAX_LABEL_CHARS = 60

/** Other spellings people type after `@`. */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  'claude-code': ['claude'],
  'gemini-cli': ['gemini'],
  antigravity: ['agy'],
  copilot: ['github copilot'],
  qwen: ['qwen code'],
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Find the CLI agents a message names with `@`.
 * @param text - the message as typed.
 * @param agents - catalogued and user-added CLI agents.
 * @returns the named agents in catalogue order, and the message without the names.
 */
export function cliMentions(
  text: string,
  agents: readonly HarnessDescriptor[],
): { readonly named: readonly HarnessDescriptor[]; readonly rest: string } {
  let rest = text
  const named: HarnessDescriptor[] = []
  for (const agent of agents) {
    if (agent.id === 'orsus') continue
    const spellings = [agent.displayName, agent.id, ...ALIASES[agent.id] ?? []]
      .toSorted((left, right) => right.length - left.length).map(escapePattern)
    // A following path or word character means the text names a file or another word, not the CLI.
    const mention = new RegExp(`(?<![\\w@/\\\\.])@(?:${spellings.join('|')})(?![\\w\\-./\\\\])`, 'giu')
    if (!mention.test(text)) continue
    named.push(agent)
    rest = rest.replace(mention, ' ')
  }
  return { named, rest: rest.replace(/[ \t]{2,}/gu, ' ').trim() }
}

/**
 * Shorten a task to the label shown for it.
 * @param prompt - the task text.
 * @returns a one-line task label.
 */
export function taskLabel(prompt: string): string {
  const line = prompt.trim().split(/\r?\n/u)[0] ?? ''
  return line.length > MAX_LABEL_CHARS ? `${line.slice(0, MAX_LABEL_CHARS - 1)}…` : line
}

function notice(
  text: string,
  fields: {
    runId: string
    agent: Pick<HarnessDescriptor, 'id' | 'displayName'>
    task: string
    state: 'started' | 'completed' | 'failed' | 'stopped' | 'unavailable'
    endedAt?: number
  },
): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'cli-worker',
      form: 'notice',
      summary: `${fields.agent.displayName} · ${fields.task}`,
      runId: fields.runId,
      harnessId: fields.agent.id,
      agentName: fields.agent.displayName,
      task: fields.task,
      state: fields.state,
      ...fields.endedAt === undefined ? {} : { endedAt: fields.endedAt },
    },
  })
}

function settledText(run: HarnessRunRecord, name: string): string {
  const worker = `CLI worker ${name} (${run.runId})`
  if (run.status === 'cancelled') {
    return run.stoppedBy === 'restart'
      ? `${worker} was interrupted by a restart before it finished "${run.label}". Do not start that work again unless the person asks.`
      : `The person stopped ${worker} on "${run.label}". Do not start that work again unless they ask.`
  }
  const body = run.status === 'completed' ? run.output || '(no answer)' : run.diagnostic ?? 'The CLI reported no reason.'
  const bounded = body.length > MAX_RESULT_CHARS ? `${body.slice(0, MAX_RESULT_CHARS)}\n[truncated]` : body
  const outcome = run.status === 'completed' ? 'finished' : 'failed'
  return `${worker} ${outcome} the task "${run.label}".\n\n${bounded}\n\nReport this to the person.`
}

function resultKeys(messages: Iterable<UserMessage>): Set<string> {
  const keys = new Set<string>()
  for (const { source } of messages) {
    if (source.kind === 'cli-worker') keys.add(workerResultKey(source.runId, source.endedAt))
  }
  return keys
}

/**
 * The words a person wrote, from a typed message or a verified person's chat message.
 * @param message - a message entering a step.
 * @returns the person's text and, for chat, the chat message id; undefined for anything else.
 */
export function personText(message: UserMessage):
  { readonly text: string; readonly chatMessageId?: string; readonly channelId?: string } | undefined {
  const text = message.content.map(block => block.type === 'text' ? block.text : '').join('\n')
  if (message.source.kind === 'user') return { text }
  const source = message.source as {
    readonly kind: string
    readonly trust?: string
    readonly author?: string
    readonly messageId?: string
    readonly channelId?: string
  }
  if (source.kind !== 'chat' || source.trust !== 'verified' || source.author?.startsWith('agent:') !== false) return undefined
  const framed = /^content_json: (.*)$/mu.exec(text)?.[1]
  if (framed === undefined || source.messageId === undefined) return undefined
  try {
    const content: unknown = JSON.parse(framed)
    return typeof content === 'string'
      ? { text: content, chatMessageId: source.messageId, ...source.channelId === undefined ? {} : { channelId: source.channelId } }
      : undefined
  } catch (_notJson) {
    return undefined
  }
}

/**
 * Mount mention dispatch and result delivery.
 * @param ctx - host context with `harnessScheduler`, `harnessRegistry`, `agents`, `workingDirectory` and `sessionProjections`.
 */
export function connectHarnessConversations(ctx: Context): void {
  ctx.inject(['harnessScheduler', 'harnessRegistry', 'agents', 'workingDirectory', 'sessionProjections'], (scope: Context) => {
    // One chat message reaches every agent it is delivered to; only the first starts the worker.
    const startedFromChat = new Set<string>()
    const resultNotice = (run: HarnessRunRecord): UserMessage => {
      const agent = scope.harnessRegistry.getHarness(run.harnessId) ?? { id: run.harnessId, displayName: run.harnessId }
      return notice(settledText(run, agent.displayName), {
        runId: run.runId, agent, task: run.label,
        state: run.status === 'completed' ? 'completed' : run.status === 'failed' ? 'failed' : 'stopped',
        ...run.endedAt === undefined ? {} : { endedAt: run.endedAt },
      })
    }
    /**
     * Results this conversation has not received: the parent was not loaded when the worker ended, or a
     * cancelled turn dropped them. The Session log decides, so a restart neither loses nor repeats one.
     */
    const missingResults = (parent: Agent, entering: readonly UserMessage[]): UserMessage[] => {
      const owed = scope.harnessScheduler.listRuns()
        .filter(run => run.resultOwed === true && run.conversation === `session:${parent.id}`)
      if (owed.length === 0) return []
      const logged = new Set(scope.sessionProjections.stateOf(parent.session, 'cliWorkerResults'))
      const waiting = resultKeys([...parent.inbox.nextStep, ...parent.inbox.nextTurn, ...entering])
      return owed.flatMap((run) => {
        const key = workerResultKey(run.runId, run.endedAt)
        if (logged.has(key)) scope.harnessScheduler.resultReported(run.runId)
        return logged.has(key) || waiting.has(key) ? [] : [resultNotice(run)]
      })
    }

    scope.effect(() => scope.harnessScheduler.onEvent((event) => {
      if (event.kind !== 'status' || event.settingsOnly === true) return
      const run = scope.harnessScheduler.getRun(event.runId)
      // A restart ends agents too: its notices wait for the next load.
      if (run?.resultOwed !== true || run.stoppedBy === 'restart') return
      const parent = scope.agents.get((run.conversation as string).slice('session:'.length) as Agent['id'])
      if (parent === undefined) return
      const message = resultNotice(run)
      // A stop only informs: waking the agent would invite it to start the same work again.
      if (run.status === 'cancelled') parent.inject(message)
      else if (parent.status === 'idle') parent.followup(message)
      // Waking as well: a turn that is just ending would otherwise leave the result unread.
      else parent.steer(message)
    }), 'subagent: CLI worker results')

    scope.on('agent/created', ({ agent }) => {
      // Opening a conversation costs no model call; the results are read with its next turn.
      for (const message of missingResults(agent, [])) agent.inject(message)
      return undefined
    })

    scope.on('agent/pre-step', async function ({ agent, messages, signal }, next) {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      const added: UserMessage[] = missingResults(agent, [...messages, ...decision.messages])
      for (const message of messages) {
        const said = personText(message)
        if (said === undefined || !said.text.includes('@')) continue
        const { text, chatMessageId, channelId } = said
        const { named, rest } = cliMentions(text, scope.harnessRegistry.listHarnesses())
        for (const target of named) {
          if (chatMessageId !== undefined) {
            const key = `${chatMessageId}:${target.id}`
            if (startedFromChat.has(key)) continue
            startedFromChat.add(key)
          }
          const harness = await scope.harnessRegistry.probeHarness(target.id, signal)
          const task = taskLabel(rest) || harness.displayName
          if (!harness.installed || !harness.enabled || harness.health === 'unauthenticated' || rest === '') {
            const why = rest === ''
              ? 'the message has no task for it'
              : !harness.enabled ? 'it is switched off in Settings' : !harness.installed ? 'it is not installed' : 'it is not signed in'
            added.push(notice(`The person asked for ${harness.displayName}, but no worker was started: ${why}. Tell them.`,
              { runId: '', agent: harness, task, state: 'unavailable' }))
            continue
          }
          const cwd = await scope.workingDirectory.ensure(agent, signal)
          let run: HarnessRunRecord
          try {
            run = scope.harnessScheduler.dispatch({
              prompt: rest, label: task, preferredHarness: harness.id, startedBy: 'member',
              ...channelId === undefined ? {} : { channelId },
              cwd,
            }, { parent: agent })
          } catch (error: unknown) {
            // A CLI that fails its check cannot take work; the person's turn continues and says so.
            added.push(notice(`The person asked for ${harness.displayName}, but no worker was started: ${error instanceof Error ? error.message : String(error)} Tell them.`,
              { runId: '', agent: harness, task, state: 'unavailable' }))
            continue
          }
          added.push(notice(
            `A ${harness.displayName} worker (${run.runId}) was started with the person's message and works in this folder. `
            + 'Do not do the same work yourself. Answer with one short sentence; you receive its result as a message.',
            { runId: run.runId, agent: harness, task, state: 'started' },
          ))
        }
      }
      return added.length === 0 ? decision : { ...decision, messages: [...decision.messages, ...added] }
    })
  })
}
