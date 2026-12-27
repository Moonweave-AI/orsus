/** A Host-written request in the reader's language. */
import { toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { MessageEntity } from './entities.ts'
import type { MessagesT } from './types.ts'

/** Lines the Host writes in an Agent's name when its turn ends early. Stored in English, where the Host and Agents read them. */
const TURN_NOTICES = {
  'Reply was cancelled before completion.': 'turnNotice.cancelled',
  'Reply was interrupted before completion.': 'turnNotice.interrupted',
  'Stopped after reaching the maximum number of steps before finishing the reply.': 'turnNotice.stepLimit',
} as const

/** Opening of the line for a turn that failed; what follows it is the error as reported. */
const TURN_FAILED = 'Unable to reply: '

/** Summaries the Host writes about a tool step, stored in English. */
const TOOL_COMPLETED = /^Completed ([\w.-]+): (.*)$/su
const PRESENTED = 'Presented deliverables: '

/**
 * A recorded step summary in the reader's language.
 * @param t - Messages translate.
 * @param text - stored summary, also posted as the message of a turn that wrote none.
 * @param tool - tool of the step, when the summary may open with its wire name.
 * @returns the localized summary, or the text unchanged when the Host did not word it.
 */
export function stepSummaryText(t: MessagesT, text: string, tool?: string): string {
  if (text.startsWith(PRESENTED)) return t('summary.presented', { files: text.slice(PRESENTED.length) })
  const completed = TOOL_COMPLETED.exec(text)
  const name = completed?.[1] ?? (tool !== undefined && text.startsWith(`${tool}: `) ? tool : undefined)
  if (name === undefined) return text
  const result = completed?.[2] ?? text.slice(name.length + 2)
  return result.startsWith('Error: ')
    ? t('summary.toolFailed', { tool: toolDisplayName(name), detail: result.slice('Error: '.length) })
    : t('summary.toolDone', { tool: toolDisplayName(name), result })
}

/**
 * An Agent's line about its own turn ending early, in the reader's language.
 * @param t - Messages translate.
 * @param text - stored text of an Agent's message.
 * @returns the localized line, or the text unchanged when it is an ordinary reply.
 */
export function turnNoticeText(t: MessagesT, text: string): string {
  if (Object.hasOwn(TURN_NOTICES, text)) return t(TURN_NOTICES[text as keyof typeof TURN_NOTICES])
  return text.startsWith(TURN_FAILED) ? t('turnNotice.failed', { detail: text.slice(TURN_FAILED.length) }) : stepSummaryText(t, text)
}

/**
 * Text of a message as this reader sees it.
 * @param t - Messages translate.
 * @param message - message with its stored text and, for a Host-written request, its typed form.
 * @returns the localized request, or the stored text for every other message.
 */
export function messageText(t: MessagesT, message: Pick<MessageEntity, 'text' | 'notice'>): string {
  const { notice } = message
  if (notice === undefined) return message.text
  const { verb, actor, title } = notice
  const prompt = verb === 'waveGate'
    ? t('wave.gatePrompt', { request: title })
    : verb === 'waveReview' ? t('wave.reviewPrompt', { names: title }) : title
  const lines = (notice.slices ?? []).map(({ who, summary, state }) => state === undefined
    ? `- ${who}: ${summary}`
    : `- ${who} (${t(`wave.${state}`)}): ${summary || t(`wave.${state}`)}`)
  const done = lines.length === 0 ? '' : `\n\n${t('wave.completed')}\n${lines.join('\n')}`
  return `@${actor} ${prompt}${done}`
}
