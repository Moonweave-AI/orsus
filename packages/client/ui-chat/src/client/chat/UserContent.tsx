/** Reusable user contents inside a caller-owned message row. */
import { Fragment } from 'react'
import type { FactoryComponentPropsOf } from '@moonweaveai/cantilune-client-ui-slots'
import { fileExtension, FileTypeIcon, fileSizeText, JsonBlock } from '@moonweaveai/cantilune-client-ui-primitives'
import css from './MessageItem.module.css'

const EMPTY_LABELS: readonly string[] = []
const LEGACY_SWARM_DIRECTIVE_PREFIX = /^\[Swarm Mode · Crew:[^\n]*\]\r?\nCoordinate this request as a multi-agent swarm[^\n]*\r?\n\r?\n/u
const STRUCTURED_HANDOFF_PREFIX = /^Structured handoff from ([^\r\n]+)(?:\r?\n|$)/u

/**
 * Remove legacy client-injected Swarm Mode wrapper prefixes from historical user messages
 * so chat bubbles display only the text the human authored.
 * @param rawText - raw user message text.
 * @returns sanitized display text.
 */
export function stripLegacySwarmDirectivePrefix(rawText: string): string {
  return LEGACY_SWARM_DIRECTIVE_PREFIX.test(rawText)
    ? rawText.replace(LEGACY_SWARM_DIRECTIVE_PREFIX, '')
    : rawText
}

/**
 * Render prepared text, ordered attachments, and references without message chrome.
 * The caller owns row identity, pending/echo state, time, and message actions.
 * @param props - prepared content, facts, authorized image loader, and framework Factory/locale seats.
 * @returns the content stack using the existing user-message layout.
 */
export function UserContent({ content, loadImage, facts, interactive = false, ellipsis = false, renderSlot, renderFactorySlot, t }:
FactoryComponentPropsOf<'conversation.chat.user.content'>) {
  const { text: rawText, attachments, extraBlocks, referenceLabels = EMPTY_LABELS } = content
  const stripped = stripLegacySwarmDirectivePrefix(rawText)
  const handoffMatch = STRUCTURED_HANDOFF_PREFIX.exec(stripped)
  const handoffSender = handoffMatch?.[1]?.trim()
  const text = handoffMatch !== null ? stripped.slice(handoffMatch[0].length) : stripped
  const compactImages = attachments.length > 1
  const truncated = (total: number): string => t('json.truncated', { total })
  const showBubble = text !== '' || extraBlocks.length > 0
  return (
    <div className={css.userStack}>
      {handoffSender !== undefined && handoffSender !== '' && (
        <span className={css.handoffBadge} data-handoff-sender={handoffSender}>
          {t('message.handoffFrom', { sender: handoffSender })}
        </span>
      )}
      {attachments.length > 0 && (
        <div className={css.attachmentRow} data-message-attachments>
          {attachments.map((attachment, index) => attachment.type === 'image'
            ? (
              <Fragment key={`image:${index}`}>
                {renderSlot('conversation.chat.user.images', {
                  images: [attachment.image], loadImage, align: 'end', compact: compactImages,
                })}
              </Fragment>
            )
            : (
              <span key={`file:${index}`} className={css.fileCard} title={attachment.file.name}>
                <FileTypeIcon path={attachment.file.name} className={css.fileIcon} />
                <span className={css.fileContent}>
                  <span className={css.fileName}>{attachment.file.name}</span>
                  <span className={css.fileMeta}>
                    {[fileExtension(attachment.file.name).toUpperCase().slice(0, 8), fileSizeText(attachment.file.bytes)]
                      .filter(Boolean).join(' ')}
                  </span>
                </span>
              </span>
            ))}
        </div>
      )}
      {showBubble && <div className={css.bubble}>
        {renderFactorySlot('conversation.user.text', { text, facts, interactive, ellipsis })}
        {extraBlocks.map((block, index) => (
          <JsonBlock key={index} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />
        ))}
      </div>}
      {referenceLabels.length > 0 && (
        <div className={css.referenceSummary}>
          {t('message.referenceSummary', { labels: referenceLabels.join(t('message.referenceSeparator')) })}
        </div>
      )}
    </div>
  )
}
