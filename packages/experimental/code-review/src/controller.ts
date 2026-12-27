/**
 * Remote namespace `codeReview`. The caller is the verified Space member of the transport; a member's own call is the
 * consent for the change it makes.
 * @module
 */

import type { Context } from '@moonweaveai/cordis'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { CodeReviewError } from './errors.ts'
import type { CodeReviewService, ReviewActor } from './types.ts'
import type {
  AskAgentRequest, CommentRequest, LocalText, MergeRequest, MergeResult, ReplyRequest, ResolveRequest, ReviewDetail, ReviewFiles,
  ReviewDraftResult,
  ReviewKey, ReviewList, ReviewListRequest, SubmitRequest,
} from './views.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote controller of the `codeReview` namespace. */
    codeReviewController: CodeReviewController
  }
}

/** Facts of a failure that a page shows. */
interface FailureDetails {
  /** What happened and what to do, in both languages. */
  readonly text: LocalText
  /** Files of a merge conflict. */
  readonly files: readonly string[]
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member. */
    'code-review/unauthenticated': {}
    /** No source or review has that address for this member. */
    'code-review/unknown': FailureDetails
    /** The product or the account cannot do this. */
    'code-review/unavailable': FailureDetails
    /** The branch changed after the member looked at it. */
    'code-review/head-moved': FailureDetails
    /** The merge conflicts. */
    'code-review/conflict': FailureDetails
    /** The request is not valid. */
    'code-review/invalid': FailureDetails
    /** A checkout with changes would have to change. */
    'code-review/dirty': FailureDetails
    /** The server or Git refused or did not answer. */
    'code-review/failed': FailureDetails
  }
}

const CODES = {
  CODE_REVIEW_UNKNOWN: 'code-review/unknown',
  CODE_REVIEW_UNAVAILABLE: 'code-review/unavailable',
  CODE_REVIEW_HEAD_MOVED: 'code-review/head-moved',
  CODE_REVIEW_CONFLICT: 'code-review/conflict',
  CODE_REVIEW_INVALID: 'code-review/invalid',
  CODE_REVIEW_DIRTY: 'code-review/dirty',
  CODE_REVIEW_FAILED: 'code-review/failed',
} as const

/** What the controller reads beside the service. */
export interface CodeReviewControllerPorts {
  /** The service. */
  readonly service: CodeReviewService
  /** Read a review started by this member. */
  readonly reviewDraft?: ((actor: ReviewActor, request: { readonly key: ReviewKey; readonly sessionId: string },
    signal: AbortSignal) => Promise<ReviewDraftResult>) | undefined
  /** Start a Session about a review; absent without a Session controller. */
  readonly askAgent?: ((actor: ReviewActor, request: AskAgentRequest, signal: AbortSignal) => Promise<string>) | undefined
}

/** Controller of the `codeReview` namespace. */
export class CodeReviewController extends TypertRemoteService {
  private readonly ports: CodeReviewControllerPorts

  /**
   * @param ctx - Host context carrying `verifiedSpaceMember`.
   * @param ports - service and Session start.
   */
  constructor(ctx: Context, ports: CodeReviewControllerPorts) {
    super(ctx, 'codeReviewController', { namespace: 'codeReview' })
    this.ports = ports
  }

  /**
   * List the reviews a member may see.
   * @param request - filter and page.
   * @param signal - cancels the call.
   * @returns one page of the list; without a Session start the abilities say so in `detail`.
   */
  @Remote('list')
  async list(request: ReviewListRequest, signal: AbortSignal): Promise<ReviewList> {
    return this.answer(signal, actor => this.ports.service.list(actor, request, signal))
  }

  /**
   * Find the review behind a pasted address.
   * @param request - a pasted address.
   * @param signal - cancels the call.
   * @returns the review it points at, or null.
   */
  @Remote('resolveLink')
  async resolveLink(request: { readonly url: string; readonly provider?: string }, signal: AbortSignal): Promise<ReviewKey | null> {
    return this.answer(signal, actor => Promise.resolve(this.ports.service.resolveLink(actor, request.url, request.provider) ?? null))
  }

  /**
   * Read one review.
   * @param request - review.
   * @param signal - cancels the call.
   * @returns the review with what the member can do.
   */
  @Remote('detail')
  async detail(request: { readonly key: ReviewKey }, signal: AbortSignal): Promise<ReviewDetail> {
    return this.answer(signal, async (actor) => {
      const detail = await this.ports.service.detail(actor, request.key, signal)
      return this.ports.askAgent !== undefined ? detail : {
        ...detail,
        abilities: {
          ...detail.abilities,
          askAgent: { able: false, reason: { en: 'This deployment cannot start Sessions from here.', zh: '当前部署无法从这里启动会话。' } },
        },
      }
    })
  }

  /**
   * Read the changes of a review with their line comments.
   * @param request - review.
   * @param signal - cancels the call.
   * @returns differences and line threads.
   */
  @Remote('files')
  async files(request: { readonly key: ReviewKey }, signal: AbortSignal): Promise<ReviewFiles> {
    return this.answer(signal, actor => this.ports.service.files(actor, request.key, signal))
  }

  /**
   * Comment on a review or on lines of its changes.
   * @param request - comment.
   * @param signal - cancels the call.
   * @returns null once stored.
   */
  @Remote('comment')
  async comment(request: CommentRequest, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async actor => this.ports.service.comment(actor, request, signal).then(() => null))
  }

  /**
   * Reply in a thread.
   * @param request - reply.
   * @param signal - cancels the call.
   * @returns null once stored.
   */
  @Remote('reply')
  async reply(request: ReplyRequest, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async actor => this.ports.service.reply(actor, request, signal).then(() => null))
  }

  /**
   * Mark a thread as settled or open again.
   * @param request - thread and new state.
   * @param signal - cancels the call.
   * @returns null once changed.
   */
  @Remote('resolve')
  async resolve(request: ResolveRequest, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async actor => this.ports.service.resolve(actor, request, signal).then(() => null))
  }

  /**
   * Give a verdict on a review.
   * @param request - verdict.
   * @param signal - cancels the call.
   * @returns null once stored.
   */
  @Remote('submit')
  async submit(request: SubmitRequest, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async actor => this.ports.service.submit(actor, request, signal).then(() => null))
  }

  /**
   * Merge the change of a review.
   * @param request - method and head commit.
   * @param signal - cancels the call.
   * @returns the merge commit.
   */
  @Remote('merge')
  async merge(request: MergeRequest, signal: AbortSignal): Promise<MergeResult> {
    return this.answer(signal, actor => this.ports.service.merge(actor, request, signal))
  }

  /**
   * Replace the labels of a review.
   * @param request - review and its labels.
   * @param signal - cancels the call.
   * @returns null once changed.
   */
  @Remote('setLabels')
  async setLabels(request: { readonly key: ReviewKey; readonly labels: readonly string[] }, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async actor => this.ports.service.setLabels(actor, request.key, request.labels, signal).then(() => null))
  }

  /**
   * Replace the people asked to review.
   * @param request - review and the people asked.
   * @param signal - cancels the call.
   * @returns null once changed.
   */
  @Remote('setReviewers')
  async setReviewers(request: { readonly key: ReviewKey; readonly reviewers: readonly string[] }, signal: AbortSignal): Promise<null> {
    return this.answer(signal, async actor =>
      this.ports.service.setReviewers(actor, request.key, request.reviewers, signal).then(() => null))
  }

  /**
   * Start a Session of an agent about a review.
   * @param request - review and intent.
   * @param signal - cancels the call.
   * @returns the started Session.
   */
  @Remote('askAgent')
  async askAgent(request: AskAgentRequest, signal: AbortSignal): Promise<{ readonly sessionId: string }> {
    return this.answer(signal, async (actor) => {
      if (this.ports.askAgent === undefined) {
        throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', { en: 'This deployment cannot start Sessions from here.', zh: '当前部署无法从这里启动会话。' })
      }
      return { sessionId: await this.ports.askAgent(actor, request, signal) }
    })
  }

  /**
   * Fetch the private first answer from a review started by the caller.
   * @param request - review address and Session returned by askAgent.
   * @param signal - cancels the read.
   * @returns progress or the completed review draft.
   */
  @Remote('reviewDraft')
  async reviewDraft(request: { readonly key: ReviewKey; readonly sessionId: string }, signal: AbortSignal): Promise<ReviewDraftResult> {
    return this.answer(signal, async (actor) => {
      if (this.ports.reviewDraft === undefined) {
        throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', {
          en: 'Review drafts are unavailable here.', zh: '此处无法读取评审草稿。',
        })
      }
      return this.ports.reviewDraft(actor, request, signal)
    })
  }

  private member(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    const member = invocation === undefined ? undefined : this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw new RemoteError('code-review/unauthenticated', 'Space peer authentication required', {})
    return member
  }

  private async answer<T>(signal: AbortSignal, work: (actor: ReviewActor) => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const member = this.member()
    try {
      return await work({ kind: 'human', id: member.principalId, spaceId: member.spaceId })
    } catch (error: unknown) {
      if (!(error instanceof CodeReviewError)) throw error
      throw new RemoteError(CODES[error.code], error.message, { text: error.text, files: error.files }, { cause: error })
    }
  }
}
