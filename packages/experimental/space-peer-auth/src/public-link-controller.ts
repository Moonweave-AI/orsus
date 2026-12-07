/** Space owner Remote for revocable anonymous document publication. */

import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { isLoopbackHost } from '@moonweaveai/cantilune-host-webserver'
import { PublicDocumentLinkError, spacePublicDocuments } from '@moonweaveai/cantilune-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/cantilune-typert-protocol'
import type {} from '@moonweaveai/cantilune-web-app'
import type { VerifiedSpaceMember } from './index.ts'
import type { SpaceMemberSearchPageId } from './protocol.ts'
import { publicDocumentPath, servePublicDocument } from './public-link-route.ts'
import type {
  PublicPageLinkReachability, PublicPageLinkRequest, PublicPageLinkStatus, PublishedPublicPageLink, PublishPublicPageLinkRequest,
} from './public-link-types.ts'

/** Mount the public route only when this profile has an HTTP listener. */
export class SpacePublicLinksController extends TypertRemoteService {
  static readonly inject = ['spaceRegistry', 'verifiedSpaceMember']

  /** @param ctx - Host context with the Space ledger and verified member reader. */
  constructor(ctx: Context) {
    super(ctx, 'spacePublicLinks')
    ctx.inject(['webServer'], (webCtx) => {
      webCtx.effect(() => webCtx.webServer.register({
        kind: 'prefix', path: publicDocumentPath,
        handler: (req, res) => { servePublicDocument(webCtx, req, res) },
      }), 'space-public-links: anonymous read route')
    })
  }

  /**
   * Read a page's publication state without returning the existing bearer.
   * @param request - page whose status is requested.
   * @returns publication capability and the current pinned revision.
   */
  @Remote({ resources: { 'space-page': addressedPage } })
  getPublicLink(request: PublicPageLinkRequest): PublicPageLinkStatus {
    const member = this.authenticate()
    try {
      const status = this.ctx.spaceRegistry[spacePublicDocuments]().status(request.pageId, member)
      const delivery = this.delivery()
      if (delivery === undefined) return { available: false, enabled: status.enabled, reason: 'no-http-server' }
      return { ...status, reachability: delivery.reachability, ...(status.available ? {} : { reason: 'unsupported-document' }) }
    } catch (error: unknown) {
      throw wireFailure(error)
    }
  }

  /**
   * Issue an anonymous read-only link for an exact saved narrative revision.
   * @param request - page and the saved revision the owner confirmed.
   * @param signal - cancels before the transaction admits the write.
   * @returns new bearer URL, scope of the advertised address, and fixed revision.
   */
  @Remote({ resources: { 'space-page': addressedPage } })
  async publishPageLink(request: PublishPublicPageLinkRequest, signal: AbortSignal): Promise<PublishedPublicPageLink> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const delivery = this.delivery()
    if (delivery === undefined) throw refused('no-http-server')
    try {
      const link = await this.ctx.spaceRegistry[spacePublicDocuments]().publish(request.pageId, request.expectedRevisionId,
        request.expectedTitle, member, this.authorize(member, signal))
      const url = new URL(`.${publicDocumentPath}/${link.token}`, delivery.base).href
      return { url, revisionId: link.revisionId, reachability: delivery.reachability }
    } catch (error: unknown) {
      throw wireFailure(error)
    }
  }

  /**
   * Revoke a published bearer, including when the current deployment has no HTTP listener.
   * @param request - page whose bearer is being revoked.
   * @param signal - cancels before the transaction admits the write.
   * @returns whether a bearer was removed.
   */
  @Remote({ resources: { 'space-page': addressedPage } })
  async revokePageLink(request: PublicPageLinkRequest, signal: AbortSignal): Promise<{ readonly revoked: boolean }> {
    signal.throwIfAborted()
    const member = this.authenticate()
    try {
      const revoked = await this.ctx.spaceRegistry[spacePublicDocuments]().revoke(request.pageId, member, this.authorize(member, signal))
      return { revoked }
    } catch (error: unknown) {
      throw wireFailure(error)
    }
  }

  private authenticate(): VerifiedSpaceMember {
    const peer = this.ctx.invocation?.peer
    const member = peer === undefined ? undefined : this.ctx.verifiedSpaceMember(peer)
    if (member === undefined) throw refused('forbidden')
    return member
  }

  private authorize(member: VerifiedSpaceMember, signal: AbortSignal): () => void {
    return () => {
      signal.throwIfAborted()
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) throw refused('forbidden')
    }
  }

  private delivery(): { readonly base: URL; readonly reachability: PublicPageLinkReachability } | undefined {
    const server = this.ctx.get('webServer')
    if (server?.port === undefined) return undefined
    const advertised = this.ctx.get('webApp')?.getAdvertisedUrl()
    if (advertised === undefined && server.host.includes('%')) return undefined
    const base = new URL(advertised ?? server.getOrigin())
    const host = base.hostname.replace(/^\[|\]$/gu, '')
    const reachability = isLoopbackHost(host) || host === 'localhost' || host.endsWith('.localhost') ? 'local-only' : 'configured'
    return { base, reachability }
  }
}

function addressedPage(request: PublicPageLinkRequest): SpaceMemberSearchPageId {
  return brandString<SpaceMemberSearchPageId>(request.pageId)
}

function refused(reason: 'forbidden' | 'unsupported-document' | 'no-http-server' | 'stale-revision'): RemoteError<'space-public-link/refused'> {
  return new RemoteError('space-public-link/refused', 'Public document link request was refused.', { reason })
}

function wireFailure(error: unknown): unknown {
  return error instanceof PublicDocumentLinkError ? refused(error.code) : error
}
