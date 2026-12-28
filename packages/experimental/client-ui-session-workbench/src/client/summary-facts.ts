/**
 * Facts the Session summary reads from the loaded event window: the files people attached and the latest command output.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/summary-facts
 */

import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionEventLikeEntry, SessionEventSource } from '@moonweaveai/orsus-api-session-controller/client'

/** One finished command and what it printed. */
export interface CommandOutput {
  /** Wire name of the tool that produced the output. */
  readonly toolName: string
  /** Command line, or the tool name when the tool takes no command. */
  readonly command: string
  /** Optional plain-language description passed to the command tool. */
  readonly description?: string | undefined
  /** Printed text. */
  readonly text: string
  /** Whether the command reported a failure. */
  readonly failed: boolean
  /** Time between the call and its result; undefined when the call left the loaded window. */
  readonly durationMs: number | undefined
}

/** What the summary shows about a Session besides its plan, changes and jobs. */
export interface SummaryFacts {
  /** Names of the files attached to sent messages, first use first, without repeats. */
  readonly attachments: readonly string[]
  /** Latest finished command; undefined before the first one. */
  readonly output: CommandOutput | undefined
}

/** Facts of a Session without a loaded window. */
export const EMPTY_FACTS: SummaryFacts = { attachments: [], output: undefined }

function parseCall(name: string, argsRaw: string): { readonly command: string; readonly description?: string } {
  try {
    const args: unknown = JSON.parse(argsRaw)
    if (typeof args === 'object' && args !== null) {
      const command = 'command' in args && typeof args.command === 'string' ? args.command : name
      const rawDescription = 'description' in args && typeof args.description === 'string' ? args.description.trim() : ''
      return rawDescription === '' ? { command } : { command, description: rawDescription }
    }
  } catch (_malformed) {
    // Model-written arguments can be cut off; the tool name still identifies the call.
  }
  return { command: name }
}

/**
 * Collect the summary facts of one event window.
 * @param entries - loaded history, oldest first.
 * @returns attached file names and the latest command output.
 */
export function summaryFacts(entries: readonly SessionEventLikeEntry[]): SummaryFacts {
  const attachments = new Set<string>()
  const calls = new Map<string, {
    readonly toolName: string
    readonly command: string
    readonly description?: string
    readonly time: number
  }>()
  let output: CommandOutput | undefined
  for (const { event } of entries) {
    if (event.type === 'user/message') {
      for (const block of event.data.content) if (block.type === 'file') attachments.add(block.attachment.name)
    } else if (event.type === 'tool/call') {
      const parsed = parseCall(event.data.name, event.data.arguments)
      calls.set(event.data.callId, { toolName: event.data.name, ...parsed, time: event.time })
    } else if (event.type === 'tool/result' && event.data.effectKind === 'run') {
      const { message } = event.data
      const call = calls.get(message.toolCallId)
      output = {
        toolName: call?.toolName ?? '',
        command: call?.command ?? '',
        ...(call?.description === undefined ? {} : { description: call.description }),
        text: message.content.map(block => block.type === 'text' ? block.text : '').join('\n').trim(),
        failed: message.isError === true,
        durationMs: call === undefined ? undefined : event.time - call.time,
      }
    }
  }
  return { attachments: [...attachments], output }
}

/**
 * Observe the summary facts of one Session.
 * Streaming text appends many entries that cannot change the facts, so those revisions keep the previous value.
 * @param source - event window of the Session.
 * @returns facts that follow the window.
 */
export function summaryFactsSource(source: SessionEventSource): ObservableSnapshot<SummaryFacts> {
  let seen: { readonly revision: number; readonly facts: SummaryFacts } | undefined
  return {
    subscribe: listener => source.subscribe(listener),
    getSnapshot: () => {
      const window = source.getSnapshot()
      if (seen?.revision === window.revision) return seen.facts
      const unaffected = seen !== undefined && window.revision === seen.revision + 1 && window.change.kind === 'append'
        && window.change.entries.every(({ event }) => event.type !== 'tool/result' && event.type !== 'user/message')
      const facts = unaffected && seen !== undefined ? seen.facts : summaryFacts(window.entries)
      seen = { revision: window.revision, facts }
      return facts
    },
  }
}

/**
 * Observe the text of the latest message a person sent in one Session.
 * @param source - event window of the Session.
 * @returns the text, or undefined while the loaded window holds no message with text.
 */
export function latestQuestionSource(source: SessionEventSource): ObservableSnapshot<string | undefined> {
  return {
    subscribe: listener => source.subscribe(listener),
    getSnapshot: () => {
      const { entries } = source.getSnapshot()
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const event = entries[index]?.event
        if (event?.type !== 'user/message') continue
        // Recalled memory and other injected context are user messages too; only what a person sent counts.
        const kind = (event.data as { readonly source?: { readonly kind: string } }).source?.kind
        if (kind !== undefined && kind !== 'user') continue
        const text = event.data.content.map(block => block.type === 'text' ? block.text : '').join('').trim()
        if (text !== '') return text
      }
      return undefined
    },
  }
}

/**
 * Observe what a side chat hands to the main conversation: the latest question and, once given, its answer.
 * @param source - event window of the Session.
 * @returns the text, or undefined while the loaded window holds no message with text.
 */
export function latestExchangeSource(source: SessionEventSource): ObservableSnapshot<string | undefined> {
  const question = latestQuestionSource(source)
  return {
    subscribe: listener => source.subscribe(listener),
    getSnapshot: () => {
      const asked = question.getSnapshot()
      if (asked === undefined) return undefined
      const { entries } = source.getSnapshot()
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const event = entries[index]?.event
        if (event?.type === 'user/message') break
        if (event?.type !== 'assistant/message') continue
        const answer = event.data.message.content.map(block => block.type === 'text' ? block.text : '').join('').trim()
        if (answer !== '') return `${asked}\n\n${answer}`
      }
      return asked
    },
  }
}
