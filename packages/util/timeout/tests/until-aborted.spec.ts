/** Waiting for work ends with its value, its failure, or the abort of the caller. */
import { describe, expect, it } from 'vitest'
import { untilAborted, type AbortableErrors } from '../src/index.ts'

const errors: AbortableErrors = {
  aborted: reason => new Error(`aborted: ${String(reason)}`),
  failed: error => new Error(`failed: ${String(error)}`),
}

describe('untilAborted', () => {
  it('returns the value and the worded failure of the work', async () => {
    const { signal } = new AbortController()
    await expect(untilAborted(Promise.resolve(4), signal, errors)).resolves.toBe(4)
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the wording receives any rejected value.
    await expect(untilAborted(Promise.reject('broken'), signal, errors)).rejects.toThrow('failed: broken')
  })

  it('ends the wait on an abort and ignores the late value', async () => {
    const controller = new AbortController()
    const work = Promise.withResolvers<number>()
    const waiting = untilAborted(work.promise, controller.signal, errors)
    controller.abort('left')
    work.resolve(1)
    await expect(waiting).rejects.toThrow('aborted: left')
  })

  it('rejects at once for an already aborted signal', async () => {
    await expect(untilAborted(new Promise<never>(() => {}), AbortSignal.abort('before'), errors)).rejects.toThrow('aborted: before')
  })
})
