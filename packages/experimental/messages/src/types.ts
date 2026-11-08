/** Shared records for the local message stream. */

export const PROTOCOL_VERSION = 1

export type Platform = 'wechat' | 'qq' | 'import'

export type EventKind = 'message.created' | 'message.updated' | 'message.revoked' | 'media.available' | 'source.status'

export type SourceState = 'discovered' | 'awaiting_authorization' | 'probing' | 'backfilling' | 'live'
  | 'locked' | 'reauthorization_required' | 'degraded' | 'unsupported' | 'paused'

export interface Observation {
  readonly sourceId: string
  readonly platform: Platform
  readonly accountId: string
  readonly generation: number
  readonly conversationId: string
  readonly nativeId: string
  readonly senderId: string
  readonly occurredAt: string
  readonly observedAt: string
  readonly kind: 'message.created' | 'message.updated' | 'message.revoked'
  readonly content: string
  readonly contentType: string
  readonly locator: string
  /** Stable dedup key. observedAt must not be part of it. */
  readonly sourceEventKey: string
  readonly historical?: boolean
  readonly consistency?: 'authenticated' | 'best_effort'
}

export interface Scope {
  readonly accountIds: readonly string[]
  readonly conversationIds?: readonly string[]
}

export interface MessageRow {
  readonly messageId: string
  readonly platform: Platform
  readonly accountId: string
  readonly conversationId: string
  readonly nativeId: string
  readonly senderId: string
  readonly content: string
  readonly contentType: string
  readonly revision: number
  readonly status: 'active' | 'revoked'
  readonly occurredAt: string
  readonly observedAt: string
  readonly historical: boolean
}

/**
 * Stable message identity. The same native id in another account or conversation is a different message.
 * @param platform - source platform.
 * @param accountId - account the message belongs to.
 * @param conversationId - conversation the message belongs to.
 * @param nativeId - id assigned by the source.
 * @returns the stream message id.
 */
export function messageId(platform: string, accountId: string, conversationId: string, nativeId: string): string {
  return `${platform}:${accountId}:${conversationId}:${nativeId}`
}
