/**
 * Browser-safe space-chat vocabulary: branded ids, channels, messages, and the
 * `ctx.spaceChat` Service Definition.
 * @module @moonweaveai/dsh-experimental-space-chat/types
 */
import { brandString } from '@moonweaveai/dsh-brand';
export { ChatAttachmentId } from "./ids.js";
/**
 * Brand a chat channel id.
 * @param value - id minted by space-chat or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ChannelId(value) {
    return brandString(value);
}
/**
 * Brand a chat message id.
 * @param value - id minted by space-chat or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ChatMessageId(value) {
    return brandString(value);
}
/** Every channel scope kind. */
export const CHANNEL_SCOPE_KINDS = ['space', 'list', 'project', 'dm', 'group'];
/** Every chat reference kind. */
export const CHAT_REF_KINDS = ['task', 'page', 'signal', 'message'];
//# sourceMappingURL=types.js.map