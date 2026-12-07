/** User model requests, items, and the service surface. Types only. */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { FactId, MemorySource, ResidentId, Trust } from '@moonweaveai/cantilune-experimental-memory'

export type { FactId, MemorySource, ResidentId, Trust } from '@moonweaveai/cantilune-experimental-memory'

/** The three kinds of item the user model keeps, in listing order. */
export type UserModelKind = 'preference' | 'routine' | 'boundary'

/** Days of the week as written in an hours window. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

/**
 * Categories a routine may belong to. Credentials, health, finance, and other sensitive subjects have no category,
 * so they cannot be inferred.
 */
export type RoutineCategory = 'sleep' | 'work' | 'commute' | 'exercise' | 'meals' | 'social' | 'errands' | 'travel' | 'leisure' | 'other'

/** What a routine was inferred from. */
export type RoutineOrigin = 'calendar' | 'activity'

/**
 * Who performs an action. Only `human` may state preferences and boundaries, confirm, or retract a confirmed item;
 * an `agent` may retract an unconfirmed item of its own resident.
 */
export type UserModelActor =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: ResidentId }
  | { readonly kind: 'tool'; readonly name: string }

/**
 * A recurring time range in the owner's time zone. `start` and `end` are `HH:MM`; a window whose `start` is later than
 * its `end` crosses midnight and belongs to the day on which it starts.
 */
export interface HoursWindow {
  /** Days on which the window starts; every day when absent. */
  readonly days?: readonly Weekday[]
  readonly start: string
  readonly end: string
}

/** What a boundary forbids: interruptions about topics, or interruptions during hours. */
export type BoundaryRule =
  | { readonly kind: 'topics'; readonly topics: readonly string[] }
  | { readonly kind: 'hours'; readonly windows: readonly HoursWindow[]; readonly timeZone: string }

interface ItemBase {
  /** The memory fact that stores the item; changes when the item is replaced or confirmed. */
  readonly id: FactId
  /**
   * Names the item within its resident and kind. A later item of equal or higher trust with another statement replaces
   * an earlier one; stating the same statement again keeps the existing item. An untrusted routine and a confirmed
   * routine can share a key.
   */
  readonly key: string
  /** `verified` for stated or confirmed items, `untrusted` for an inferred routine until confirmed. */
  readonly trust: Trust
  readonly source: MemorySource
  readonly validFrom: Date
}

/** A preference the owner stated. */
export interface PreferenceItem extends ItemBase {
  readonly kind: 'preference'
  readonly value: string
}

/** A routine inferred from calendar or activity, confirmed when `trust` is `verified`. */
export interface RoutineItem extends ItemBase {
  readonly kind: 'routine'
  readonly category: RoutineCategory
  readonly origin: RoutineOrigin
  readonly description: string
  /** Principal that confirmed the routine through {@link UserModelService.confirm}; absent when it was verified through a memory view. */
  readonly confirmedBy?: string
}

/** A boundary the owner stated. */
export interface BoundaryItem extends ItemBase {
  readonly kind: 'boundary'
  readonly rule: BoundaryRule
  readonly reason?: string
}

/** One stored user model item. */
export type UserModelItem = PreferenceItem | RoutineItem | BoundaryItem

/** State a preference the owner gave. */
export interface PreferenceRequest {
  readonly resident: ResidentId
  readonly key: string
  readonly value: string
  /** Must be a human, and the call must not run inside an agent turn; the item is stored `verified`. */
  readonly statedBy: UserModelActor
  /** The Session event in which the owner stated it. */
  readonly source: MemorySource
  /** When the preference starts to hold; defaults to now. */
  readonly at?: Date
}

/** State a boundary the owner gave. */
export interface BoundaryRequest {
  readonly resident: ResidentId
  readonly key: string
  readonly rule: BoundaryRule
  readonly reason?: string
  /** Must be a human, and the call must not run inside an agent turn; the item is stored `verified`. */
  readonly statedBy: UserModelActor
  readonly source: MemorySource
  readonly at?: Date
}

/** Record a routine inferred from calendar or activity; it is stored `untrusted`. */
export interface RoutineRequest {
  readonly resident: ResidentId
  readonly key: string
  readonly category: RoutineCategory
  readonly origin: RoutineOrigin
  readonly description: string
  /** The Session event whose content the inference rests on. */
  readonly source: MemorySource
  readonly at?: Date
}

/** Raise an unconfirmed item to `verified`. */
export interface ConfirmRequest {
  readonly resident: ResidentId
  readonly item: FactId
  /** Must be a human, and the call must not run inside an agent turn. */
  readonly actor: UserModelActor
  /** The Session event that logged the owner's confirmation; the verified copy cites it. Defaults to the inferred item's source. */
  readonly confirmation?: MemorySource
  readonly at?: Date
}

/** Withdraw an item from the user model, keeping its history in memory. */
export interface RetractRequest {
  readonly resident: ResidentId
  readonly item: FactId
  readonly actor: UserModelActor
  readonly reason: string
  readonly at?: Date
}

/** Which items {@link UserModelService.list} returns. */
export interface UserModelQuery {
  readonly kind?: UserModelKind
}

/** Ask whether an interruption would cross a boundary. At least one of `topic` and `at` takes part. */
export interface BoundaryQuery {
  /** Topic of the interruption; matched exactly or as a `/`-separated child of a boundary topic, ignoring case. */
  readonly topic?: string
  /** Free text of the interruption; a topics boundary also matches when it names one of its topics as a whole word or phrase. */
  readonly text?: string
  /** Instant of the interruption; evaluated in each hours boundary's time zone. Defaults to now. */
  readonly at?: Date
}

/** A boundary the queried interruption crosses. */
export interface BoundaryMatch {
  readonly id: FactId
  readonly key: string
  /** `topic` when the query topic matched, `hours` when the instant fell in a window. */
  readonly matched: 'topic' | 'hours'
  readonly reason?: string
}

/** Where to deliver personalization context. */
export interface InjectRequest {
  readonly resident: ResidentId
  /** Task stage the context serves, such as `planning`; at most 64 characters, recorded in the message source. */
  readonly stage: string
}

/** What {@link UserModelService.inject} did. */
export interface InjectReceipt {
  /** True when a message was queued with `agent.inject()`. */
  readonly injected: boolean
  /** Why nothing was queued: no verified item exists, or the text equals the previous injection into this agent. */
  readonly skipped?: 'empty' | 'unchanged'
  /** The items the text states, in text order. */
  readonly items: readonly FactId[]
  /** The exact text queued; absent when nothing was queued. */
  readonly text?: string
}

/** The Agent surface the user model needs. */
export type InjectTarget = Pick<Agent, 'inject' | 'session'>

/** The `ctx.userModel` service. */
export interface UserModelService {
  /**
   * Store a preference the owner stated, replacing the earlier item with the same key.
   * @param request - resident, key, value, human actor, and the Session event.
   * @returns the stored item, `verified`.
   * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` for a non-human actor or a call inside an agent turn;
   * `USER_MODEL_INVALID_REQUEST` for a malformed key, an empty or over-long value, or an invalid date.
   */
  setPreference(request: PreferenceRequest): Promise<PreferenceItem>
  /**
   * Store a boundary the owner stated, replacing the earlier item with the same key.
   * @param request - resident, key, rule, human actor, and the Session event.
   * @returns the stored item, `verified`.
   * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` for a non-human actor or a call inside an agent turn;
   * `USER_MODEL_INVALID_REQUEST` for a malformed key, topic, window, or time zone.
   */
  setBoundary(request: BoundaryRequest): Promise<BoundaryItem>
  /**
   * Record an inferred routine. It is stored `untrusted` and stays so until {@link confirm}; it never replaces a confirmed
   * routine of the same key.
   * @param request - resident, key, category, origin, description, and the Session event.
   * @returns the stored item, `untrusted`.
   * @throws {UserModelError} `USER_MODEL_SENSITIVE` for a category or term that is never inferred;
   * `USER_MODEL_INVALID_REQUEST` for a malformed key or text.
   */
  inferRoutine(request: RoutineRequest): Promise<RoutineItem>
  /**
   * Raise an unconfirmed item to `verified` as a logged human action.
   * @param request - resident, item, human actor, optional confirmation event.
   * @returns the verified item; an already verified item is returned unchanged.
   * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` for a non-human actor or a call inside an agent turn;
   * `USER_MODEL_NOT_FOUND` for a missing item; `USER_MODEL_INVALID_REQUEST` for an item with a scheduled end.
   */
  confirm(request: ConfirmRequest): Promise<UserModelItem>
  /**
   * Withdraw an item. A human may retract any item; an agent only an unconfirmed item of its own resident.
   * @param request - resident, item, actor, and reason.
   * @returns after the item no longer holds.
   * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` when the actor may not retract the item; `USER_MODEL_NOT_FOUND` for a missing item.
   */
  retract(request: RetractRequest): Promise<void>
  /**
   * List the current items of a resident, including unconfirmed routines, ordered by kind then key.
   * @param resident - whose model.
   * @param query - optional kind filter.
   * @returns the items.
   * @throws {UserModelError} `USER_MODEL_CORRUPT` when a stored item does not parse.
   */
  list(resident: ResidentId, query?: UserModelQuery): Promise<readonly UserModelItem[]>
  /**
   * Test whether an interruption crosses a boundary. The intervention source the plugin registers answers the policy from
   * a mirror of the same boundaries, not through this method.
   * @param resident - whose boundaries.
   * @param query - topic and/or instant of the interruption.
   * @returns every crossed boundary; empty when none is crossed.
   * @throws {UserModelError} `USER_MODEL_INVALID_REQUEST` for an invalid date or a blank topic; `USER_MODEL_CORRUPT` when a
   * stored boundary does not parse, because an unreadable boundary must not read as absent.
   */
  checkBoundaries(resident: ResidentId, query: BoundaryQuery): Promise<readonly BoundaryMatch[]>
  /**
   * Queue the verified items as logged context with `agent.inject()`. Unconfirmed routines never enter a prompt.
   * @param agent - the agent that receives the message.
   * @param request - resident and task stage.
   * @returns what was queued, or why nothing was.
   * @throws {UserModelError} `USER_MODEL_CORRUPT` when a stored item does not parse; `USER_MODEL_INVALID_REQUEST` for an invalid stage.
   */
  inject(agent: InjectTarget, request: InjectRequest): Promise<InjectReceipt>
}
