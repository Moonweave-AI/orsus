/**
 * Channel vocabulary: durable records, the adapter protocol, the typed mail transport and HTTP client that the
 * shipped adapters consume, and the `ctx.channels` service interface.
 * @module @moonweaveai/orsus-experimental-channels/types
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { AdmissionDecision } from '@moonweaveai/orsus-experimental-duty/types'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import type { ChannelThreadId, ExternalPrincipalId, PrincipalRole } from './ids.ts'

export type { ChannelThreadId, ExternalPrincipalId, PrincipalRole } from './ids.ts'

/** One row of the `channel_identity` domain: a sender and the standing it holds. */
export interface ChannelIdentityRecord {
  /** Derived from `adapter` and `externalId`. */
  readonly id: ExternalPrincipalId
  /** Adapter instance the sender writes through. */
  readonly adapter: string
  /** Platform sender id. */
  readonly externalId: string
  /** Current standing; a first-time sender is `unknown`. */
  readonly role: PrincipalRole
  /** Name the platform reports for the sender, when it reports one. */
  readonly displayName?: string | undefined
  /** Epoch milliseconds of the first message or seed. */
  readonly createdAt: number
  /** Epoch milliseconds of the last change to `role` or `displayName`. */
  readonly updatedAt: number
}

/** One row of the `channel_thread` domain: a conversation with one external counterpart. */
export interface ChannelThreadRecord {
  /** Derived from `adapter` and `conversationId`. */
  readonly id: ChannelThreadId
  /** Adapter instance that carries the conversation. */
  readonly adapter: string
  /** Platform conversation id. */
  readonly conversationId: string
  /** The counterpart whose standing decides how a reply is sent. */
  readonly principal: ExternalPrincipalId
  /** Subject line of the first message, for adapters that reply under a subject. */
  readonly topic?: string | undefined
  /** Platform id of the latest inbound message, for adapters that reply in-thread. */
  readonly lastInboundMessageId: string
  /** Epoch milliseconds of the first message. */
  readonly createdAt: number
  /** Epoch milliseconds of the latest inbound message. */
  readonly lastInboundAt: number
  /** Epoch milliseconds of the latest sent reply; absent before the first reply. */
  readonly lastOutboundAt?: number | undefined
}

/** Durable read position of one polling adapter, in the `channel_thread` domain. */
export interface ChannelCursorRecord {
  /** Opaque position the adapter's transport returned. */
  readonly cursor: string
  /** Epoch milliseconds of the last update. */
  readonly updatedAt: number
}

/** A verified inbound message in platform-neutral form. */
export interface InboundChannelMessage {
  /** Platform message id, unique within `conversationId`'s adapter after the adapter qualifies it. */
  readonly messageId: string
  /** Platform conversation id. */
  readonly conversationId: string
  /** Who wrote it. */
  readonly sender: {
    /** Platform sender id. */
    readonly externalId: string
    /** Name the platform reports, when it reports one. */
    readonly displayName?: string | undefined
  }
  /** Message text. */
  readonly text: string
  /** Subject line, for email. */
  readonly topic?: string | undefined
  /** Platform send time in epoch milliseconds. */
  readonly sentAt: number
}

/** An approved text on its way out through an adapter. */
export interface ChannelDelivery {
  /** Platform conversation id of the thread. */
  readonly conversationId: string
  /** The counterpart receiving the text. */
  readonly recipient: {
    /** Platform sender id. */
    readonly externalId: string
    /** Name the platform reports, when known. */
    readonly displayName?: string | undefined
  }
  /** The exact text to send. */
  readonly text: string
  /** Subject line of the conversation, when the adapter replies under one. */
  readonly topic?: string | undefined
  /** Platform id of the message being answered, when the adapter replies in-thread. */
  readonly inReplyTo?: string | undefined
}

/** What the platform reports for one sent text. */
export interface ChannelReceipt {
  /** Platform message id of the sent text. */
  readonly messageId: string
}

/** A channel adapter: the platform side of one conversation channel. */
export interface ChannelAdapter {
  /** Instance name; lowercase segments. It is the CloudEvents source instance and the key of its identities. */
  readonly id: string
  /** Adapter kind such as `telegram`. */
  readonly kind: string
  /** Longest text the platform accepts in one message, in UTF-16 code units. */
  readonly maxTextLength: number
  /**
   * Describe this adapter instance for logs.
   * @returns a short text that carries no credentials.
   */
  describe(): string
  /**
   * Send one already approved text.
   * @param delivery - recipient and exact text.
   * @param signal - aborts the send.
   * @returns the platform receipt.
   * @throws ChannelError with `CHANNEL_SEND_FAILED` or `CHANNEL_CREDENTIAL_UNAVAILABLE` when the platform does not accept the text.
   */
  send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt>
}

/** Result of {@link ChannelService.ingest}. */
export interface ChannelIngestResult {
  /** Thread the message belongs to. */
  readonly threadId: ChannelThreadId
  /** Standing of the sender when the message arrived. */
  readonly principal: PrincipalRole
  /** What duty admission decided. */
  readonly decision: AdmissionDecision
}

/** A request to send a text on an existing thread. */
export interface ChannelSendRequest {
  /** The thread to answer. */
  readonly threadId: ChannelThreadId
  /** Exact text to send. */
  readonly text: string
  /**
   * The Agent in whose open turn a non-owner send asks for approval. Optional only when the thread's counterpart is
   * the verified owner.
   */
  readonly agent?: Agent | undefined
  /** Withdraws the request; a pending approval settles `cancelled`. */
  readonly signal?: AbortSignal | undefined
  /** When true, marks an unsolicited proactive send that must clear the unified Social Attention Interrupt Gate first. */
  readonly proactive?: boolean | undefined
  /** Urgency in `[0, 1]` evaluated by the unified Interrupt Gate when `proactive` is true. */
  readonly urgency?: number | undefined
}

/** Result of {@link ChannelService.send}. */
export type ChannelSendResult =
  | {
    /** The text left through the adapter. */
    readonly status: 'sent'
    /** `routine` for a verified owner; `approved` after a one-time grant. */
    readonly route: 'routine' | 'approved'
    /** Platform message id. */
    readonly messageId: string
  }
  | {
    /** Nothing was sent. */
    readonly status: 'denied'
    /** The approval outcome that stopped the send. */
    readonly outcome: Exclude<ApprovalOutcome, 'allowed-once'>
  }
  | {
    /** Proactive notification was deferred by the unified Social Attention Interrupt Gate. */
    readonly status: 'deferred'
    /** Machine-readable deferral cause from the Interrupt Gate. */
    readonly reason: string
  }

/** Soft-integration sink satisfied by `ctx.heartbeat` for inbound proactive event forwarding. */
export interface ChannelProactiveEventSink {
  /**
   * Enqueue a structured proactive event onto the unified heartbeat bus.
   * @param input - normalized event fields.
   * @returns resolution once accepted.
   */
  enqueueEvent(input: {
    readonly source: 'message' | 'webhook'
    readonly sourceName: string
    readonly kind: string
    readonly summary: string
    readonly priority: 'low' | 'normal' | 'high' | 'urgent'
    readonly dedupeKey?: string | undefined
    readonly payload?: Readonly<Record<string, unknown>> | undefined
    readonly occurredAt?: number | undefined
  }): Promise<unknown> | unknown
}

/** Soft-integration check satisfied by `ctx.intervention` for gating unsolicited proactive channel sends. */
export interface ChannelInterruptGate {
  /**
   * Check whether a proactive message may interrupt `human` right now.
   * @param human - recipient identifier.
   * @param options - optional urgency level.
   * @returns readiness decision.
   */
  canInterruptNow(
    human: string,
    options?: { readonly urgency?: number | undefined },
  ): { readonly allowed: boolean; readonly reason?: string | undefined }
}

/** Roles an operator can assign at runtime; `owner` comes only from configuration. */
export type AssignableRole = Exclude<PrincipalRole, 'owner'>

/** The `ctx.channels` service. */
export interface ChannelService {
  /**
   * Register an adapter as an effect.
   * @param adapter - adapter instance; its `id` must be unused.
   * @returns an idempotent disposer that removes the adapter if it is still current.
   * @throws ChannelError with `CHANNEL_ADAPTER_INVALID` or `CHANNEL_ADAPTER_DUPLICATE`.
   */
  registerAdapter(adapter: ChannelAdapter): () => void

  /**
   * Admit one verified inbound message: record the sender and thread, label the message with the sender's standing,
   * normalize it into a CloudEvents trigger, and pass it to duty admission. A message from any sender is
   * `untrusted` at admission; the standing travels in the event data.
   * @param adapter - registered adapter instance that verified the message.
   * @param message - the verified message.
   * @returns the thread, the sender's standing, and the admission decision.
   * @throws ChannelError with `CHANNEL_ADAPTER_UNKNOWN`, `CHANNEL_MESSAGE_INVALID`, `CHANNEL_MESSAGE_REJECTED`, or `CHANNEL_CLOSED`.
   */
  ingest(adapter: string, message: InboundChannelMessage): Promise<ChannelIngestResult>

  /**
   * Send a text on a thread. A reply to the verified owner is routine and leaves at once. Any other send is an
   * `external-send`: the approval service shows the exact text and nothing leaves unless it returns `allowed-once`.
   * @param request - thread, text, and the Agent that asks for approval.
   * @returns `sent` with the platform id, or `denied` with the approval outcome.
   * @throws ChannelError with `CHANNEL_THREAD_NOT_FOUND`, `CHANNEL_ADAPTER_UNKNOWN`, `CHANNEL_MESSAGE_INVALID`,
   * `CHANNEL_APPROVAL_REQUIRED`, `CHANNEL_SEND_FAILED`, or `CHANNEL_CLOSED`.
   */
  send(request: ChannelSendRequest): Promise<ChannelSendResult>

  /**
   * Change the standing of a sender.
   * @param adapter - adapter instance.
   * @param externalId - platform sender id.
   * @param role - new standing; never `owner`.
   * @returns the stored identity.
   * @throws ChannelError with `CHANNEL_ROLE_FORBIDDEN` when the sender is the owner, `CHANNEL_ADAPTER_UNKNOWN`, or `CHANNEL_CLOSED`.
   */
  assignRole(adapter: string, externalId: string, role: AssignableRole): Promise<ChannelIdentityRecord>

  /**
   * Read one sender.
   * @param id - sender id.
   * @returns the identity, or `undefined` when the sender never wrote.
   */
  identity(id: ExternalPrincipalId): ChannelIdentityRecord | undefined

  /**
   * List senders.
   * @param adapter - restricts the list to one adapter instance.
   * @returns identities in storage order.
   */
  identities(adapter?: string): readonly ChannelIdentityRecord[]

  /**
   * Read one thread.
   * @param id - thread id.
   * @returns the thread, or `undefined` when unknown.
   */
  thread(id: ChannelThreadId): ChannelThreadRecord | undefined

  /**
   * List threads.
   * @param adapter - restricts the list to one adapter instance.
   * @returns threads in storage order.
   */
  threads(adapter?: string): readonly ChannelThreadRecord[]

  /**
   * List registered adapters.
   * @returns the instance names.
   */
  listAdapters(): readonly string[]
}

/** Server coordinates and account facts of one mail server connection; none is a secret. */
export interface MailServerAccount {
  /** Server host name. */
  readonly host: string
  /** TCP port. */
  readonly port: number
  /** Whether the connection uses TLS from the first byte. */
  readonly secure: boolean
  /** Login name. */
  readonly user: string
}

/** A mailbox the email adapter reads and answers through. */
export interface MailAccount {
  /** The mailbox address; it is the `From` of every reply. */
  readonly address: string
  /** Incoming server. */
  readonly imap: MailServerAccount
  /** Outgoing server. */
  readonly smtp: MailServerAccount
}

/** Result of DKIM verification as the receiving mail server recorded it. */
export type MailDkimResult = 'pass' | 'fail' | 'none'

/** One received message as the mail transport reports it. */
export interface InboundMail {
  /** `Message-ID`. */
  readonly messageId: string
  /** Lowercase sender address. */
  readonly from: string
  /** Sender display name. */
  readonly fromName?: string | undefined
  /** Stable key shared by every message of one mail thread. */
  readonly threadKey: string
  /** Subject line. */
  readonly subject: string
  /** Plain-text body. */
  readonly text: string
  /** Send time in epoch milliseconds. */
  readonly sentAt: number
  /** DKIM outcome for the sender's domain. */
  readonly dkim: MailDkimResult
  /** Transport position immediately after this message. */
  readonly cursor: string
}

/** Request of {@link MailTransport.fetchNew}. */
export interface MailFetchRequest {
  /** Mailbox to read. */
  readonly account: MailAccount
  /** IMAP password, resolved for this call only. */
  readonly imapPassword: string
  /** Position of the last handled message; absent on the first poll. */
  readonly cursor?: string | undefined
  /** Largest number of messages to return. */
  readonly limit: number
}

/** Request of {@link MailTransport.send}. */
export interface MailSendRequest {
  /** Mailbox to send from. */
  readonly account: MailAccount
  /** SMTP password, resolved for this call only. */
  readonly smtpPassword: string
  /** Recipient address. */
  readonly to: string
  /** Subject line. */
  readonly subject: string
  /** Plain-text body: the exact approved text. */
  readonly text: string
  /** `Message-ID` being answered. */
  readonly inReplyTo?: string | undefined
}

/**
 * IMAP and SMTP access that the email adapter consumes. The package bundles no mail client: a Host composes an
 * implementation with the `mailTransport` option of `createChannelsPlugin`.
 */
export interface MailTransport {
  /**
   * Read messages after a position, oldest first.
   * @param request - mailbox, password, position, and limit.
   * @param signal - aborts the read.
   * @returns at most `limit` messages.
   */
  fetchNew(request: MailFetchRequest, signal: AbortSignal): Promise<readonly InboundMail[]>
  /**
   * Send one message.
   * @param request - mailbox, password, recipient, and exact text.
   * @param signal - aborts the send.
   * @returns the `Message-ID` of the sent message.
   */
  send(request: MailSendRequest, signal: AbortSignal): Promise<{ readonly messageId: string }>
}

/** One outbound HTTP request of a webhook adapter. */
export interface ChannelHttpRequest {
  /** Absolute URL. It can carry a bot token or secret, so no log or error includes it. */
  readonly url: string
  /** HTTP method. */
  readonly method: 'GET' | 'POST'
  /** Request headers. They can carry a bearer token, so no log or error includes them. */
  readonly headers: Readonly<Record<string, string>>
  /** Request body; absent for `GET`. */
  readonly body?: string | undefined
}

/** The answer to a {@link ChannelHttpRequest}. */
export interface ChannelHttpResponse {
  /** HTTP status. */
  readonly status: number
  /** Response body text. */
  readonly body: string
}

/**
 * Send one HTTP request.
 * @param request - the request.
 * @param signal - aborts the request.
 * @returns the status and body once the response completes.
 */
export type ChannelHttpClient = (request: ChannelHttpRequest, signal: AbortSignal) => Promise<ChannelHttpResponse>

/** Sink for refusals and failures of an adapter. No entry carries message text or a secret. */
export interface ChannelLogger {
  /**
   * Record a failure that the adapter contained.
   * @param message - fixed text that names the failure class.
   */
  warn(message: string): void
}
