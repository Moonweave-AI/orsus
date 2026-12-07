/**
 * The Peer: one party admitted to this Host. Its creator fixes the principal
 * it speaks for and owns its lifetime; Gateway hands it to each Remote call as
 * `invocation.peer`.
 * @module @moonweaveai/cantilune-client-connection/src/peer
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { createScope, type Scope } from '@moonweaveai/cantilune-scope'
import { restrictPeerToUnary, type PeerId, type PeerScope, type Principal } from '@moonweaveai/cantilune-typert-protocol'
import type { PeerOptions } from './rpc.ts'

export type { PeerOptions } from './rpc.ts'

/**
 * One Peer's scope. The instance is its own scope key, so `scopeOf(peer.ctx)`
 * returns it and events dispatched with `scopeTarget(subject, peer)` reach
 * listeners registered through `peer.ctx` and nobody else.
 */
export class Peer implements PeerScope {
  readonly id: PeerId = randomUUID() as PeerId
  readonly ctx: Context
  readonly principal: Principal
  readonly interactions: 'answer' | 'none'
  readonly signal: AbortSignal
  private readonly scope: Scope

  /**
   * @param owner - Context the scope fiber hangs under; disposing it disposes the Peer.
   * @param options - the principal fixed for this Peer's lifetime.
   */
  constructor(owner: Context, options: PeerOptions) {
    this.principal = options.principal
    this.interactions = options.restrictedUnary === undefined ? options.interactions ?? 'answer' : 'none'
    this.scope = createScope(owner, this)
    this.ctx = this.scope.ctx
    const lifetime = new AbortController()
    this.signal = lifetime.signal
    if (options.restrictedUnary !== undefined) restrictPeerToUnary(this, options.restrictedUnary)
    // Runs however the scope ends: dispose() or the owner Context unloading.
    this.ctx.effect(() => () => { lifetime.abort(new Error(`Peer ${this.id} was disposed`)) }, 'client-connection: Peer lifetime')
  }

  /** Tear down every connection-lifetime registration; racing calls share one completion. */
  dispose(): Promise<void> {
    return this.scope.dispose()
  }
}
