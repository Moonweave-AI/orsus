import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MAX_HOP } from '@moonweaveai/orsus-experimental-agent-bus'
import type { BusEnvelope } from '../src/index.ts'
import { Config, resolveHandoffHops, createOrderedProjectionWatcher } from '../src/index.ts'

describe('space-chat ordered projection watcher and hop-cap alignment', () => {
  it('gives a group that chose no limit agent-bus DEFAULT_MAX_HOP', () => {
    expect(resolveHandoffHops(Config({})).defaultHandoffHops).toBe(DEFAULT_MAX_HOP)
  })

  it('serializes concurrent envelope projections per thread in FIFO order and replays gaps', async () => {
    const order: string[] = []
    const errors: unknown[] = []
    let failSecond = true
    const envOf = (id: string, threadId = 'thread-1'): BusEnvelope => ({ id, threadId } as never)

    const watcher = createOrderedProjectionWatcher(
      async (env) => {
        if (env.id === 'env-2' && failSecond) {
          failSecond = false
          throw new Error('projection gap')
        }
        if (env.id === 'env-1') {
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        order.push(env.id)
      },
      (error) => { errors.push(error) },
    )

    watcher.enqueue(envOf('env-1'))
    watcher.enqueue(envOf('env-2'))
    watcher.enqueue(envOf('env-3'))
    await watcher.drain()

    expect(order).toEqual(['env-1', 'env-3'])
    expect(errors).toHaveLength(1)
    expect(watcher.gaps()).toHaveLength(1)

    const replayed = await watcher.replayGaps()
    expect(replayed).toBe(1)
    expect(watcher.gaps()).toHaveLength(0)
    expect(order).toEqual(['env-1', 'env-3', 'env-2'])

    watcher.clear()
  })

  it('bounds retained projection gaps to maxGaps', async () => {
    const report = vi.fn()
    const watcher = createOrderedProjectionWatcher(
      async () => { throw new Error('fail') },
      report,
      2,
    )
    watcher.enqueue({ id: 'g1', threadId: 't' } as never)
    watcher.enqueue({ id: 'g2', threadId: 't' } as never)
    watcher.enqueue({ id: 'g3', threadId: 't' } as never)
    await watcher.drain()

    expect(watcher.gaps().map(gap => gap.envelope.id)).toEqual(['g2', 'g3'])
    expect(report).toHaveBeenCalledTimes(3)
    watcher.clear()
  })
})
