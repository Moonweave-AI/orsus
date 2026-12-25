/**
 * Reviews on the connected code servers: one source for each connection to Forgejo, Gitea, GitLab, or GitHub.
 * @module
 */

import { brandString } from '@moonweaveai/orsus-brand'
import type { ConnectionView, IntegrationsService } from '@moonweaveai/orsus-experimental-integrations/types'
import { asReviewError, CodeReviewError } from './errors.ts'
import type { ForgeProduct, ForgeRow, ForgeScope } from './forge-types.ts'
import { forgejo, gitea } from './gitea.ts'
import { github } from './github.ts'
import { gitlab } from './gitlab.ts'
import { able } from './shared.ts'
import type { ReviewActor, ReviewProvider, ReviewRef, ReviewSource, SourceItem } from './types.ts'

/** Bounds of the forge provider. */
export interface ForgeLimits {
  /** Most lines of one file difference. */
  readonly maxDiffLines: number
  /** Most files of one review. */
  readonly maxFiles: number
  /** Most repositories read for the team group. */
  readonly teamRepositories: number
}

const PRODUCTS: ReadonlyMap<string, ForgeProduct> = new Map([forgejo, gitea, gitlab, github].map(product => [product.kind, product]))

const REPOSITORY = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[\w.-]+(?:\/[\w.-]+)+$/u

function checked(ref: ReviewRef): ReviewRef {
  if (!REPOSITORY.test(ref.repository) || !/^[1-9]\d{0,9}$/u.test(ref.number)) {
    throw new CodeReviewError('CODE_REVIEW_UNKNOWN', { en: 'There is no review at this address.', zh: '该地址没有对应的评审。' })
  }
  return { repository: ref.repository, number: ref.number }
}

function source(
  integrations: IntegrationsService, actor: ReviewActor, connection: ConnectionView, product: ForgeProduct, limits: ForgeLimits,
): ReviewSource {
  const item = (row: ForgeRow, account: string): SourceItem => {
    const { number, asked, ...facts } = row
    const mine = account !== '' && row.author.toLowerCase() === account.toLowerCase()
    return {
      ...facts,
      key: { provider: connection.id, repository: row.repository, number },
      kind: product.kind,
      source: connection.label,
      reference: `${product.sign}${number}`,
      mine,
      needsMe: asked && !mine,
    }
  }
  // The chosen repositories limit agents, not the member on the page.
  const parts = actor.kind === 'agent' || actor.sessionId !== undefined ? connection.scope : undefined
  const allowed = (ref: ReviewRef): ReviewRef => {
    const known = checked(ref)
    if (parts !== undefined && !parts.includes(known.repository)) {
      throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', {
        en: `Agents may not use ${known.repository} of ${connection.label}. A member can choose it on the app page under Plugins.`,
        zh: `智能体不能使用 ${connection.label} 的 ${known.repository}。成员可在“插件”的应用页面中选择它。`,
      })
    }
    return known
  }
  const run = async <T>(signal: AbortSignal, work: (scope: ForgeScope) => Promise<T>): Promise<T> => {
    try {
      const context = await integrations.open(actor, connection.id, signal, {
        ...actor.sessionId === undefined ? {} : { sessionId: actor.sessionId },
        ...parts === undefined ? {} : { within: parts },
      })
      return await work({ http: context.http, account: context.connection.account, baseUrl: context.connection.baseUrl, ...limits })
    } catch (error: unknown) {
      throw asReviewError(error)
    }
  }
  return {
    id: connection.id,
    kind: product.kind,
    source: connection.label,
    account: connection.account,
    ...parts === undefined ? {} : { parts },
    list: (query, signal) => run(signal, async (scope) => {
      if (parts?.length === 0) return { items: [], more: false }
      const page = await product.list(scope, query)
      const rows = parts === undefined ? page.items : page.items.filter(row => parts.includes(row.repository))
      return { items: rows.map(row => item(row, scope.account)), more: page.more }
    }),
    detail: (ref, signal) => run(signal, async (scope) => {
      const review = await product.detail(scope, allowed(ref))
      return { ...review, item: { ...item(review.item, scope.account), group: 'team' }, abilities: { ...review.abilities, askAgent: able } }
    }),
    files: (ref, signal) => run(signal, scope => product.files(scope, allowed(ref))),
    comment: (input, signal) => run(signal, scope => product.comment(scope, { ...input, key: { ...input.key, ...allowed(input.key) } })),
    reply: (input, signal) => run(signal, scope => product.reply(scope, { ...input, key: { ...input.key, ...allowed(input.key) } })),
    resolve: (input, signal) => run(signal, scope => product.resolve(scope, { ...input, key: { ...input.key, ...allowed(input.key) } })),
    submit: (input, signal) => run(signal, scope => product.submit(scope, { ...input, key: { ...input.key, ...allowed(input.key) } })),
    merge: (input, signal) => run(signal, scope => product.merge(scope, { ...input, key: { ...input.key, ...allowed(input.key) } })),
    setLabels: (ref, labels, signal) => run(signal, scope => product.setLabels(scope, allowed(ref), labels)),
    setReviewers: (ref, names, signal) => run(signal, scope => product.setReviewers(scope, allowed(ref), names)),
    parseLink: url => product.parseLink(url, connection.baseUrl),
    operation: change => product.operations[change],
  }
}

/**
 * Sources over the connected code servers.
 * @param integrations - connections and their requests.
 * @param limits - result bounds.
 * @returns the provider; a signed-out or unreachable connection stays listed and reports its problem.
 */
export function forgeProvider(integrations: IntegrationsService, limits: ForgeLimits): ReviewProvider {
  return {
    id: brandString<ReviewProvider['id']>('forge'),
    sources: actor => integrations.connections(actor, actor.sessionId).flatMap((connection) => {
      const product = PRODUCTS.get(connection.app)
      return product === undefined ? [] : [source(integrations, actor, connection, product, limits)]
    }),
  }
}
