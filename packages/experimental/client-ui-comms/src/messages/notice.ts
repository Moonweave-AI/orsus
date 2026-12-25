/** A Host-written request in the reader's language. */
import type { MessageEntity } from './entities.ts'
import type { MessagesT } from './types.ts'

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
