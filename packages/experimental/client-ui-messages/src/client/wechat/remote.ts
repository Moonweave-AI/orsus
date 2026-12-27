/** The read-only WeChat operations the page consumes, with transport failures already turned into rejections. */
import type {
  WechatAccount, WechatChangeMarker, WechatContactKind, WechatContactPage, WechatConversationPage, WechatGroupPage,
  WechatMessagePage,
} from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { WechatSetupCandidateId, WechatSetupState } from '@moonweaveai/orsus-feed-collector/types'

/** One paged list request. */
export interface WechatListOptions {
  kind?: WechatContactKind
  search?: string
  cursor?: string
  limit: number
}

/** Image bytes of one stored attachment. */
export interface WechatImageBytes {
  readonly mediaType: string
  readonly base64: string
}

/** Every method rejects when the Host refuses or cannot be reached. No method sends a WeChat message. */
export interface WechatRemote {
  accounts(): Promise<readonly WechatAccount[]>
  conversations(account: string, options: WechatListOptions): Promise<WechatConversationPage>
  messages(account: string, conversationId: string, options: { cursor?: string; limit: number }): Promise<WechatMessagePage>
  contacts(account: string, options: WechatListOptions): Promise<WechatContactPage>
  group(account: string, conversationId: string, options: { cursor?: string; limit: number }): Promise<WechatGroupPage>
  image(account: string, mediaId: string): Promise<WechatImageBytes | null>
  follow(account: string, signal: AbortSignal): AsyncIterable<WechatChangeMarker>
  discover(signal: AbortSignal): Promise<WechatSetupState>
  connect(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState>
}
