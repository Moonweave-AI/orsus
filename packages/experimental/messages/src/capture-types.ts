/** JSON configuration for named WeChat sources; source names are profile configuration keys. */
import type { Branded } from '@moonweaveai/orsus-brand'

/** One native connection and its immutable storage and authorization scope; never an access credential. */
export type NativeMessageEpoch = Branded<'NativeMessageEpoch'>

/** Memory-only archive staging job bound to a native connection epoch. */
export type MessageImportJobId = Branded<'MessageImportJobId'>

/** One authorized WCDB4 text source and its deployment-selected resource limits. */
export interface WeChatSourceConfig {
  /** Optional full-image cache decoding; absent keeps text-only capture. */
  readonly media?: {
    /** Maximum accepted media file size in bytes. */
    max_bytes: number
    /** Maximum decoded image size in pixels. */
    max_pixels: number
    /** Absolute directories authorized for files downloaded outside the default cache. */
    file_roots?: readonly string[] | undefined
  } | undefined
  /** Unique source name within this message store. */
  readonly id: string
  /** Starts periodic capture when this profile activates. */
  readonly enabled: boolean
  /** Absolute db_storage directory selected by the user. */
  readonly root: string
  /** Native account directory identity; must also be in accountIds. */
  readonly accountId: string
  /** Absolute isolated reader executable, or empty with readerSha256 to select the Desktop bundle. */
  readonly readerExecutable: string
  /** SHA-256 of the accepted reader bytes, or empty with readerExecutable to select the Desktop bundle. */
  readonly readerSha256: string
  /** Longest delay between completed full sweeps. */
  readonly intervalMs: number
  /** Delay between checks for changed WeChat files; a change starts a sweep at once. Absent sweeps only at intervalMs. */
  readonly watchIntervalMs?: number | undefined
  /** Deadline covering one sweep, including credential access. */
  readonly timeoutMs: number
  /** Process completion check interval, bounded by timeoutMs. */
  readonly checkIntervalMs: number
  /** Maximum decoded UTF-8 body bytes. */
  readonly maxTextBytes: number
  /** Maximum rows in one internal worker batch. */
  readonly batchRows: number
  /** Maximum serialized record bytes per batch, up to the internal frame budget. */
  readonly batchBytes: number
}

/** Observable lifecycle of a configured source, independent of message query results. */
export type CaptureState = 'starting' | 'scanning' | 'waiting' | 'paused' | 'error' | 'blocked'
/** Local QQ process totals for download attempts and callbacks, without attachment identity. */
export interface QQDownloadHealth {
  readonly submitted: number
  readonly rejected: number
  readonly expired: number
  readonly callbackWithPath: number
  readonly callbackWithoutPath: number
  readonly pending: number
}
/** Content-free source health projected to the settings page. */
export interface SourceHealth {
  readonly id: string
  readonly enabled: boolean
  readonly state: CaptureState
  readonly observations: number | null
  readonly lastSuccessMs: string | null
  readonly error: string | null
  /** A persisted historical sweep remains requested until success or explicit cancellation. */
  readonly syncPending?: boolean
  /** Source databases without saved access in the latest sweep; their messages stay unread. */
  readonly lockedDatabases?: number
  /** Present after polling a local bridge that reports download statistics. */
  readonly mediaDownloads?: QQDownloadHealth | undefined
}
/** Runtime availability and source health; never carries secrets, paths, or message bodies. */
export interface CaptureSnapshot {
  readonly runtime: 'disabled' | 'ready' | 'unavailable'
  readonly sources: readonly SourceHealth[]
  /** Present when the current Desktop installation contains verified managed message executables. */
  readonly bundledNativeSha256?: string
  /** Management actions bind to the connection observed by their settings page. */
  readonly epoch?: NativeMessageEpoch
  /** Present only when a QQ provider is configured; login QR images are ephemeral. */
  readonly qq?: QQHealth
}

/** Sanitized managed-provider health; contains neither token nor upstream error text. */
export interface QQHealth {
  /** Owned child state, distinct from QQ login and message capture acceptance. */
  state: 'stopped' | 'starting' | 'running' | 'exited' | 'unavailable'
  /** Upstream signature-service authorization state, when the child is reachable. */
  authorization?: 'idle' | 'validating' | 'valid' | 'invalid' | 'error'
  /** True only after the expected QQ account is online. */
  online: boolean
  /** Current PNG bytes for the owned provider login, without a URL or script-bearing format. */
  qrPngBase64?: string
}

/** Native provider configuration. Tokens are stored through native authorization, never in this object. */
export interface QQProviderConfig {
  /** Restore the owned provider when the message runtime starts. */
  enabled: boolean
  /** QQ account number, also required in accountIds. */
  account: string
  /** Loopback login service port. */
  web_port: number
  /** Loopback read protocol port. */
  api_port: number
  /** Deadline for one local provider request. */
  request_timeout_ms: number
  /** Deadline for a pinned release download. */
  download_timeout_ms: number
  /** Host deadline for installation, startup, or a native credential prompt. */
  operation_timeout_ms: number
  /** Maximum expanded release bytes. */
  expanded_bytes: number
  /** Maximum entries in an extracted release. */
  archive_entries: number
  /** Maximum bytes in a local provider response. */
  response_bytes: number
  /** Delay between failed live connection attempts. */
  retry_interval_ms: number
  /** Delay between resumable history work rounds. */
  history_interval_ms: number
  /** Maximum historical pages per conversation in one work round. */
  history_pages: number
  /** Requested rows per historical provider page. */
  history_rows: number
}

/** One configured WeChat source of an authorized account, with its capture health. */
export interface WechatAccount {
  readonly accountId: string
  readonly sourceId: string
  readonly health: SourceHealth
}

/** Relationship of a WeChat directory entry to the signed-in account. */
export type WechatContactKind = 'friend' | 'group' | 'official' | 'other'

/** One friend, group, official account or other entry of the WeChat contact list. */
export interface WechatContact {
  /** Native WeChat user or group name. */
  readonly contactId: string
  /** Conversation that holds the messages exchanged with this entry. */
  readonly conversationId: string
  readonly kind: WechatContactKind
  /** Remark, else nickname, else alias, else contactId. */
  readonly name: string
  readonly nickname: string | null
  readonly remark: string | null
  readonly alias: string | null
  /** Member total of a group; null for every other kind or when WeChat stored no member list. */
  readonly memberCount: number | null
}

/** One page of the contact list, ordered by kind, name and contactId. */
export interface WechatContactPage {
  readonly items: readonly WechatContact[]
  readonly nextCursor: string | null
  /** Totals inside the authorized conversations, independent of the page filter. */
  readonly counts: Readonly<Record<WechatContactKind, number>>
  /** Digest of the stored contact list; null before the first complete contact read. */
  readonly version: string | null
}

/** One member of a WeChat group. */
export interface WechatGroupMember {
  readonly contactId: string
  /** Remark, else group nickname, else nickname, else contactId. */
  readonly name: string
  /** Nickname chosen for this group. */
  readonly memberName: string | null
  readonly nickname: string | null
  readonly remark: string | null
  readonly friend: boolean
  readonly owner: boolean
}

/** Group facts and one page of its members in WeChat's order. */
export interface WechatGroupPage {
  /** Null when the conversation is no known group. */
  readonly group: (WechatContact & {
    readonly ownerId: string | null
    readonly ownerName: string | null
    readonly announcement: string | null
  }) | null
  readonly members: readonly WechatGroupMember[]
  readonly nextCursor: string | null
}

/** One stored attachment of a message. */
export interface WechatAttachment {
  readonly mediaId: string
  /** `image`, `file`, `video` or `audio`. */
  readonly kind: string
  readonly name: string | null
  /** `available` when the bytes are stored; every other value names why they are not. */
  readonly state: string
}

/** One captured message with display names resolved. Text is untrusted source data. */
export interface WechatMessage {
  readonly messageId: string
  readonly conversationId: string
  readonly senderId: string
  readonly senderName: string | null
  /** True when the signed-in account sent the message. */
  readonly fromSelf: boolean
  readonly text: string
  /** UTC ISO timestamp. */
  readonly occurredAt: string
  readonly attachments: readonly WechatAttachment[]
}

/** One page of a conversation, newest first. */
export interface WechatMessagePage {
  readonly items: readonly WechatMessage[]
  readonly nextCursor: string | null
}

/** One conversation with its newest message. */
export interface WechatConversation {
  readonly conversationId: string
  readonly name: string | null
  readonly kind: WechatContactKind | null
  readonly memberCount: number | null
  readonly lastMessage: WechatMessage
}

/** One page of conversations, most recently active first. */
export interface WechatConversationPage {
  readonly items: readonly WechatConversation[]
  readonly nextCursor: string | null
}

/** Compact state of one account; any changed field means that the matching view must be read again. */
export interface WechatChangeMarker {
  /** Offset of the newest stored message change, as a decimal string. */
  readonly messages: string
  /** Digest of the stored contact list; null before the first complete contact read. */
  readonly contacts: string | null
}
