import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { Config, DEFAULT_MAX_HOP, createOrderedSessionEventWatcher, type BusSessionRef } from '../src/index.ts'

describe('agent-bus ordered session event watcher and default hop cap', () => {
  it('exports DEFAULT_MAX_HOP = 6 as Config.maxHop default', () => {
    expect(DEFAULT_MAX_HOP).toBe(6)
    expect(Config({}).maxHop).toBe(DEFAULT_MAX_HOP)
  })

  it('serializes concurrent observations per session in FIFO order and retains/replays failures', async () => {
    const order: string[] = []
    const errors: unknown[] = []
    let failSecond = true
    const session: BusSessionRef = {
      id: SessionId('ses-fifo'),
      header: { cwd: '/tmp' },
    } as never

    const watcher = createOrderedSessionEventWatcher(
      async (_ses, event) => {
        const tag = event.type as string
        if (tag === 'second' && failSecond) {
          failSecond = false
          throw new Error('transient gap')
        }
        if (tag === 'first') {
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        order.push(tag)
      },
      (error) => { errors.push(error) },
    )

    watcher.enqueue(session, { type: 'first' } as never)
    watcher.enqueue(session, { type: 'second' } as never)
    watcher.enqueue(session, { type: 'third' } as never)
    await watcher.drain()

    expect(order).toEqual(['first', 'third'])
    expect(errors).toHaveLength(1)
    expect(watcher.gaps()).toHaveLength(1)

    const replayed = await watcher.replayGaps()
    expect(replayed).toBe(1)
    expect(watcher.gaps()).toHaveLength(0)
    expect(order).toEqual(['first', 'third', 'second'])

    watcher.clear()
  })

  it('keeps the newest maxGaps failed observations when overflowing', async () => {
    const report = vi.fn()
    const session: BusSessionRef = { id: SessionId('ses-cap') }
    const watcher = createOrderedSessionEventWatcher(
      async () => { throw new Error('boom') },
      report,
      2,
    )
    watcher.enqueue(session, { type: 'e1' } as never)
    watcher.enqueue(session, { type: 'e2' } as never)
    watcher.enqueue(session, { type: 'e3' } as never)
    await watcher.drain()

    expect(watcher.gaps().map(gap => gap.event.type)).toEqual(['e2', 'e3'])
    expect(report).toHaveBeenCalledTimes(3)
    watcher.clear()
  })
})
