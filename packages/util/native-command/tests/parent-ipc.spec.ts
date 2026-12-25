import { afterEach, describe, expect, it, vi } from 'vitest'
import { parentIpcChannel } from '../src/parent-ipc.ts'

const originalSend = Object.getOwnPropertyDescriptor(process, 'send')

function setSend(send: unknown): void {
  Object.defineProperty(process, 'send', { value: send, configurable: true, writable: true })
}

afterEach(() => {
  if (originalSend === undefined) Reflect.deleteProperty(process, 'send')
  else Object.defineProperty(process, 'send', originalSend)
})

describe('parentIpcChannel', () => {
  it('is undefined in a process without an IPC channel', () => {
    setSend(undefined)
    expect(parentIpcChannel()).toBeUndefined()
  })

  it('sends to the parent and subscribes to its messages', () => {
    const send = vi.fn(() => true)
    setSend(send)
    const channel = parentIpcChannel()
    const callback = vi.fn()
    expect(channel?.send({ ping: 1 }, callback)).toBe(true)
    expect(send).toHaveBeenCalledWith({ ping: 1 }, undefined, undefined, callback)

    const listener = vi.fn()
    const before = process.listenerCount('message')
    channel?.on('message', listener)
    expect(process.listenerCount('message')).toBe(before + 1)
    channel?.off('message', listener)
    expect(process.listenerCount('message')).toBe(before)

    setSend(undefined)
    expect(channel?.send('late')).toBe(false)
  })
})
