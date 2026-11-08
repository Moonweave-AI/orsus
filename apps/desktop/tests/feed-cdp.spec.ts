import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import WebSocket, { type RawData } from 'ws'
import { attachFeedCdp } from '../src/feed-cdp.ts'

class Debugger extends EventEmitter {
  attached = false
  attach() { this.attached = true }
  detach() { this.attached = false }
  isAttached() { return this.attached }
  sendCommand = vi.fn(async () => ({ value: 1 }))
}

function guest() {
  const contents = new EventEmitter() as EventEmitter & { debugger: Debugger; isDestroyed(): boolean }
  contents.debugger = new Debugger()
  contents.isDestroyed = () => false
  return contents
}

describe('feed CDP transport', () => {
  it('forwards only permitted commands and releases the debugger', async () => {
    const contents = guest()
    const abort = new AbortController()
    const transport = await attachFeedCdp(contents, abort.signal, 1024)
    const ws = new WebSocket(transport.endpoint)
    await new Promise<void>(resolve => ws.once('open', resolve))
    const response = new Promise<string>(resolve => ws.once('message', (data: RawData) =>{  resolve((Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data).toString('utf8')) }))
    ws.send(JSON.stringify({ id: 1, method: 'Page.enable' }))
    expect(JSON.parse(await response)).toEqual({ id: 1, result: { value: 1 } })
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Page.enable', undefined)
    const closed = new Promise<void>(resolve => ws.once('close', () =>{  resolve() }))
    ws.send(JSON.stringify({ id: 2, method: 'Browser.close' }))
    await closed
    await transport.close()
    expect(contents.debugger.isAttached()).toBe(false)
  })
  it('detaches before waiting for an outstanding command', async () => {
    const contents = guest()
    let rejectCommand: (error: Error) => void = () => {}
    contents.debugger.sendCommand = vi.fn(() => new Promise((_resolve, reject) => { rejectCommand = reject }))
    contents.debugger.detach = () => { contents.debugger.attached = false; rejectCommand(new Error('detached')) }
    const controller = new AbortController()
    const transport = await attachFeedCdp(contents, controller.signal, 1024)
    const ws = new WebSocket(transport.endpoint)
    await new Promise<void>(resolve => ws.once('open', resolve))
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate' }))
    await vi.waitFor(() =>{  expect(contents.debugger.sendCommand).toHaveBeenCalled() })
    controller.abort()
    await transport.close()
    expect(contents.debugger.isAttached()).toBe(false)
  })

  it('removes scripts registered by this connection before detaching', async () => {
    const contents = guest()
    contents.debugger.sendCommand = vi.fn(async () => ({ value: 1, identifier: 'owned-script' }))
    const controller = new AbortController()
    const transport = await attachFeedCdp(contents, controller.signal, 1024)
    const ws = new WebSocket(transport.endpoint)
    await new Promise<void>(resolve => ws.once('open', resolve))
    const response = new Promise<void>(resolve => ws.once('message', () => { resolve() }))
    ws.send(JSON.stringify({ id: 1, method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: '' } }))
    await response
    await transport.close()
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Page.removeScriptToEvaluateOnNewDocument', { identifier: 'owned-script' })
    expect(contents.debugger.isAttached()).toBe(false)
  })

})
