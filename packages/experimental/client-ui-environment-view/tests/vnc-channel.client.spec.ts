// @vitest-environment jsdom
/** The pipe channel gives noVNC the raw channel it expects. */
import { describe, expect, it, vi } from 'vitest'
import { PipeChannel } from '../src/client/vnc-channel.ts'
import type { VncPipe } from '../src/client/model.ts'

function pipeOf(greeting?: Uint8Array) {
  let listener: ((bytes: Uint8Array) => void) | undefined
  const stop = vi.fn()
  const send = vi.fn<(bytes: Uint8Array) => void>()
  const pipe: VncPipe = { onBytes: (next) => { listener = next; if (greeting !== undefined) next(greeting); return stop }, send }
  return { pipe, send, stop, deliver: (bytes: Uint8Array) => { listener?.(bytes) } }
}

describe('PipeChannel', () => {
  it('replays the early RFB greeting after noVNC installs its handler', async () => {
    const fake = pipeOf(new Uint8Array([1]))
    const channel = new PipeChannel(fake.pipe)
    const onmessage = vi.fn<(event: { readonly data: ArrayBuffer }) => void>()
    channel.onmessage = onmessage
    expect(onmessage).not.toHaveBeenCalled()
    await Promise.resolve()
    fake.deliver(new Uint8Array([4, 5]))
    expect(onmessage.mock.calls.map(([event]) => [...new Uint8Array(event.data)])).toEqual([[1], [4, 5]])
    expect(channel).toMatchObject({ readyState: 'open', binaryType: 'arraybuffer' })
  })

  it('sends views and buffers upward with the view\'s own range', () => {
    const fake = pipeOf()
    const channel = new PipeChannel(fake.pipe)
    const backing = new Uint8Array([0, 7, 8, 0])
    channel.send(backing.subarray(1, 3))
    channel.send(new Uint8Array([9]).buffer)
    expect(fake.send.mock.calls.map(call => [...call[0]])).toEqual([[7, 8], [9]])
  })

  it('closes once: stops listening and reports the close', async () => {
    const fake = pipeOf()
    const channel = new PipeChannel(fake.pipe)
    const onclose = vi.fn()
    channel.onclose = onclose
    channel.onmessage = vi.fn()
    await Promise.resolve()
    channel.close()
    channel.close()
    expect(fake.stop).toHaveBeenCalledOnce()
    expect(onclose).toHaveBeenCalledOnce()
    expect(channel.readyState).toBe('closed')
  })

  it('closes without a close handler', () => {
    expect(() => { new PipeChannel(pipeOf().pipe).close() }).not.toThrow()
  })
})
