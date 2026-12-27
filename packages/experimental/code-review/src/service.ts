/**
 * `ctx.codeReview`: one list over all sources, a short cache for each viewer, and the checks every change passes.
 * @module
 */

import { z } from 'zod'
import { CodeReviewError } from './errors.ts'
import type { CodeReviewService, ReviewActor, ReviewProvider, ReviewSource, SourcePage } from './types.ts'
import type {
  CommentRequest, ReviewGroup, ReviewItem, ReviewKey, ReviewList, ReviewListRequest, ReviewNotice,
} from './views.ts'

/** Bounds of the service. */
export interface CodeReviewLimits {
  /** Milliseconds a source's list is reused for the same viewer. */
  readonly cacheMs: number
  /** Rows of one page. */
  readonly pageSize: number
  /** Most rows read from one source. */
  readonly listLimit: number
  /** Longest comment or message. */
  readonly maxBodyChars: number
}

const ORDER: Readonly<Record<ReviewGroup, number>> = { 'needs-you': 0, 'yours': 1, 'team': 2 }

const invalid = (en: string, zh: string): CodeReviewError => new CodeReviewError('CODE_REVIEW_INVALID', { en, zh })

/** The service and the hook that drops its cache. */
export interface CodeReview extends CodeReviewService {
  /** Drop every cached list, after a change on a server or here. */
  invalidate(): void
}

/**
 * Build the review service over registered providers with per-viewer list caching and write validation.
 * @param limits - bounds.
 * @param now - current Unix milliseconds.
 * @returns the service.
 */
export function createCodeReview(limits: CodeReviewLimits, now: () => number): CodeReview {
  const providers = new Map<string, ReviewProvider>()
  const cache = new Map<string, { readonly at: number; readonly page: SourcePage }>()
  let generation = 0

  const invalidate = (): void => {
    generation++
    cache.clear()
  }
  const sourcesOf = (actor: ReviewActor): ReviewSource[] => [...providers.values()].flatMap(provider => [...provider.sources(actor)])

  const source = (actor: ReviewActor, id: string): ReviewSource => {
    const found = sourcesOf(actor).find(item => item.id === id)
    if (found === undefined) {
      throw new CodeReviewError('CODE_REVIEW_UNKNOWN', {
        en: 'This source is not connected, or you may not use it. Open Code review again.',
        zh: '该来源未连接，或你无权使用。请重新打开代码评审。',
      })
    }
    return found
  }

  const text = (body: string | undefined): string => {
    if ((body?.length ?? 0) > limits.maxBodyChars) {
      throw invalid(`Text may hold at most ${limits.maxBodyChars} characters.`, `文字最多 ${limits.maxBodyChars} 个字符。`)
    }
    return body?.trim() ?? ''
  }

  const inline = z.array(z.strictObject({
    path: z.string().min(1).max(limits.maxBodyChars).regex(/^[^\0]+$/u),
    line: z.number().int().positive(),
    body: z.string().min(1).max(limits.maxBodyChars).refine(value => value.trim() !== ''),
  })).min(1).max(limits.maxBodyChars)

  const comment = (input: CommentRequest): void => {
    if (text(input.body) === '') throw invalid('Write a comment first.', '请先填写评论。')
    if (input.path === undefined) return
    const { line, startLine } = input
    if (line === undefined || !Number.isInteger(line) || line < 1 || !input.head) {
      throw invalid('A line comment needs the line and the commit it was read at.', '行评论需要指定行号和阅读时的提交。')
    }
    if (startLine !== undefined && (!Number.isInteger(startLine) || startLine < 1 || startLine > line)) {
      throw invalid('The range starts after it ends.', '所选范围的起始行在结束行之后。')
    }
  }

  /** A change drops the cache also when it fails, because the server may have applied part of it. */
  async function write<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } finally {
      invalidate()
    }
  }

  return {
    invalidate,
    registerProvider(provider) {
      if (providers.has(provider.id)) throw invalid(`The review provider "${provider.id}" is already registered.`, `评审提供方“${provider.id}”已注册。`)
      providers.set(provider.id, provider)
      invalidate()
      return () => {
        if (providers.get(provider.id) === provider) providers.delete(provider.id)
        invalidate()
      }
    },

    async list(actor, request: ReviewListRequest, signal): Promise<ReviewList> {
      const all = sourcesOf(actor)
      const state = request.state ?? 'open'
      if (request.refresh === true) generation++
      const notices: ReviewNotice[] = []
      const asked = all.filter(item => request.provider === undefined || item.id === request.provider)
      const pages = await Promise.all(asked.map(async (item): Promise<SourcePage | undefined> => {
        const key = JSON.stringify([actor.kind, actor.id, actor.spaceId, actor.directory ?? '', item.parts ?? null, item.id, state])
        if (request.refresh === true) cache.delete(key)
        const held = cache.get(key)
        if (held !== undefined && now() - held.at < limits.cacheMs) return held.page
        const started = generation
        try {
          const page = await item.list({ state, limit: limits.listLimit }, signal)
          // A change during the read makes the answer too old to keep.
          if (page.notice !== undefined) notices.push(page.notice)
          else if (started === generation) cache.set(key, { at: now(), page })
          return page
        } catch (error: unknown) {
          signal.throwIfAborted()
          // Name what failed: an error code or class, never a message that could hold a secret.
          const cause = error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code : error instanceof Error ? error.name : 'unknown'
          notices.push({
            provider: item.id,
            source: item.source,
            problem: error instanceof CodeReviewError ? error.problem ?? 'failed' : 'failed',
            message: error instanceof CodeReviewError ? error.text : {
              en: `${item.source} could not be read (${cause}). Try again; if it repeats, check the connection under Plugins.`,
              zh: `无法读取 ${item.source}（${cause}）。请重试；若仍失败，请在“插件”中检查该连接。`,
            },
          })
          return undefined
        }
      }))
      signal.throwIfAborted()
      const words = (request.query ?? '').toLowerCase().split(/\s+/u).filter(word => word !== '')
      const items = pages.flatMap(page => page?.items ?? [])
        .map((row): ReviewItem => ({ ...row, group: row.needsMe ? 'needs-you' : row.mine ? 'yours' : 'team' }))
        .filter((row) => {
          const haystack = `${row.title} ${row.repository} ${row.author} ${row.reference} ${row.from} ${row.source}`.toLowerCase()
          return words.every(word => haystack.includes(word))
        })
        .sort((left, right) => ORDER[left.group] - ORDER[right.group] || right.updatedAt - left.updatedAt)
      const totals = { 'needs-you': 0, 'yours': 0, 'team': 0 }
      for (const row of items) totals[row.group]++
      const offset = /^\d+$/u.test(request.cursor ?? '') ? Number(request.cursor) : 0
      const end = offset + limits.pageSize
      return {
        items: items.slice(offset, end),
        totals,
        ...end < items.length ? { cursor: String(end) } : {},
        providers: all.map(item => ({ id: item.id, kind: item.kind, source: item.source, account: item.account })),
        notices,
        hasServer: all.some(item => item.kind !== 'local'),
      }
    },

    source,

    resolveLink(actor, address, provider): ReviewKey | undefined {
      const link = address.trim()
      if (!URL.canParse(link)) return undefined
      const url = new URL(link)
      for (const item of sourcesOf(actor)) {
        if (provider !== undefined && item.id !== provider) continue
        const ref = item.parseLink(url)
        if (ref !== undefined) return { provider: item.id, ...ref }
      }
      return undefined
    },

    detail: (actor, key, signal) => source(actor, key.provider).detail(key, signal),
    files: (actor, key, signal) => source(actor, key.provider).files(key, signal),

    async comment(actor, input, signal) {
      comment(input)
      await write(() => source(actor, input.key.provider).comment(input, signal))
    },
    async reply(actor, input, signal) {
      if (text(input.body) === '') throw invalid('Write a reply first.', '请先填写回复。')
      await write(() => source(actor, input.key.provider).reply(input, signal))
    },
    async resolve(actor, input, signal) {
      await write(() => source(actor, input.key.provider).resolve(input, signal))
    },
    async submit(actor, input, signal) {
      const body = text(input.body)
      if (input.verdict !== 'approve' && body === '') throw invalid('Say why: this verdict needs a text.', '请说明原因：此结论需要填写文字。')
      if (!input.head) throw invalid('A verdict needs the commit it was read at.', '评审结论需要指定阅读时的提交。')
      const target = source(actor, input.key.provider)
      if (input.comments !== undefined) {
        if (target.kind !== 'github' || input.verdict !== 'comment') {
          throw invalid('Inline review comments require a GitHub comment verdict.', '行内评审建议仅支持 GitHub 评论。')
        }
        const parsed = inline.safeParse(input.comments)
        if (!parsed.success) throw invalid('Check the file paths, lines and comment text.', '请检查文件路径、行号和评论正文。')
        const size = parsed.data.reduce((sum, item) => sum + item.body.length, input.body?.length ?? 0)
        if (size > limits.maxBodyChars) throw invalid('Shorten the combined review text.', '请缩短评审正文与行内建议的总长度。')
        await write(() => target.submit({ ...input, comments: parsed.data }, signal))
        return
      }
      await write(() => target.submit(input, signal))
    },
    async merge(actor, input, signal) {
      text(input.message)
      if (!input.head) throw invalid('A merge needs the commit it was read at.', '合并需要指定阅读时的提交。')
      return write(() => source(actor, input.key.provider).merge(input, signal))
    },
    async setLabels(actor, key, labels, signal) {
      await write(() => source(actor, key.provider).setLabels(key, labels, signal))
    },
    async setReviewers(actor, key, reviewers, signal) {
      await write(() => source(actor, key.provider).setReviewers(key, reviewers, signal))
    },
  }
}
