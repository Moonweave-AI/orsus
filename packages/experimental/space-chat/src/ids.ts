/** Chat file identities shared by Host and browser. */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies a selected file within its stored chat message. */
export type ChatAttachmentId = Branded<'ChatAttachmentId'>

/**
 * Brand an attachment id issued by the chat service.
 * @param value - id scoped to one stored message.
 * @returns the branded file identity.
 */
export function ChatAttachmentId(value: string): ChatAttachmentId {
  return brandString<ChatAttachmentId>(value)
}
