/** Host-owned acknowledgements for exact, already-applied workspace comparisons. */
import type { Context } from '@moonweaveai/cordis'
import type { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import { CHANGES_REVIEW_PATH } from './changes.ts'

const index = z.number().int().nonnegative()
const acknowledgements = defineDomain({
  name: 'workspace_change_review',
  version: 1,
  tables: { turns: domainTable(z.array(index)) },
})
const mutation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('mark'), index, reviewed: z.boolean() }),
  z.strictObject({ action: z.enum(['all', 'clear']) }),
])

/**
 * Persist personal review marks behind Connection's owner-only exact route.
 * @param ctx - authenticated connection, Session event query, and Host storage.
 */
export async function registerChangeReview(ctx: Context): Promise<void> {
  const domain = await ctx.storageDomain.open(acknowledgements)
  const turns = domain.table('turns')
  ctx.effect(() => () => domain.close())
  ctx.effect(() => ctx.connection.fetch.register({
    path: CHANGES_REVIEW_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const query = new URL(request.url).searchParams
      const id = query.get('sessionId')
      const sequence = query.get('seq')
      const seq = Number(sequence)
      if (!id || sequence === null || !/^\d+$/.test(sequence) || !Number.isSafeInteger(seq)) return new Response(null, { status: 400 })
      const sessionId = id as SessionId
      const resolved = ctx.workspaceChanges.summary(sessionId, seq)
      if (resolved === undefined) return new Response(null, { status: 404 })
      try {
        const { target } = await ctx.sessionQuery.readEvent({ sessionId, seq: seq as SessionSeq, before: 0, after: 0 }, request.signal)
        if (target.type !== 'workspace/changes') return new Response(null, { status: 404 })
      } catch (error) {
        request.signal.throwIfAborted()
        if (error instanceof Error && 'code' in error
          && (error.code === 'SESSION_QUERY_SESSION_NOT_FOUND' || error.code === 'SESSION_QUERY_EVENT_NOT_FOUND')) return new Response(null, { status: 404 })
        throw error
      }
      const { files } = resolved
      const key = JSON.stringify([sessionId, seq])
      const retainListed = (values: readonly number[]): number[] => values.filter(at => at < files.length)
      const result = (reviewed: number[]): Response => Response.json({ reviewed }, { headers: { 'cache-control': 'no-store' } })
      if (request.method === 'GET') return result(retainListed(turns.get(key) ?? []))
      let body: unknown
      try { body = await request.json() }
      catch (error) {
        request.signal.throwIfAborted()
        if (error instanceof SyntaxError) return new Response(null, { status: 400 })
        throw error
      }
      const parsed = mutation.safeParse(body)
      if (!parsed.success) return new Response(null, { status: 400 })
      const change = parsed.data
      if (change.action === 'mark' && files[change.index] === undefined) return new Response(null, { status: 404 })
      request.signal.throwIfAborted()
      const reviewed = await domain.transaction((tx) => {
        // The same queue protects both individual marks and whole-turn decisions.
        const table = tx.table('turns')
        const next = new Set(retainListed(table.get(key) ?? []))
        if (change.action === 'all') files.forEach((_, at) => { next.add(at) })
        if (change.action === 'clear') next.clear()
        if (change.action === 'mark') {
          if (change.reviewed) next.add(change.index)
          else next.delete(change.index)
        }
        const indexes = [...next].sort((a, b) => a - b)
        if (indexes.length === 0) table.delete(key)
        else table.put(key, indexes)
        return indexes
      })
      return result(reviewed)
    },
  }), 'ui-deliverables: workspace review marks')
}
