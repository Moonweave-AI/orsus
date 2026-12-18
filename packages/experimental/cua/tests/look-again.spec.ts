/** Refusal of the remaining input of a model reply after one of its `cua` calls fails. */
import { describe, expect, it } from 'vitest'
import { CuaLookAgainGate } from '../src/look-again.ts'
import { NativeError } from '../src/native-client.ts'

const fail = (): Promise<never> => Promise.reject(new NativeError('STALE_SNAPSHOT', 'stale'))
const ok = (): Promise<string> => Promise.resolve('ok')

describe('CuaLookAgainGate', () => {
  it('refuses pointer and keyboard input after a failed call until the next reply of the Agent starts', async () => {
    const gate = new CuaLookAgainGate()
    const agent = {}
    gate.startReply(agent)
    let sent = 0
    const send = (): Promise<string> => { sent += 1; return ok() }
    await expect(gate.run(agent, { method: 'click' }, false, fail)).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
    await expect(gate.run(agent, { method: 'typeText' }, false, send)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
    await expect(gate.run(agent, { method: 'hover' }, false, send)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
    expect(sent).toBe(0)
    await expect(gate.run(agent, { method: 'screenshot' }, false, send)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'getApp' }, false, send)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'annotate' }, false, send)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'pressKey' }, false, send)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
    gate.startReply(agent)
    await expect(gate.run(agent, { method: 'pressKey' }, false, send)).resolves.toBe('ok')
    expect(sent).toBe(4)
  })

  it('blocks after failures of every method except metadata, and only the failing Agent', async () => {
    const gate = new CuaLookAgainGate()
    const agent = {}
    const other = {}
    gate.startReply(agent)
    gate.startReply(other)
    await expect(gate.run(agent, { method: 'getCapabilities' }, false, fail)).rejects.toThrow()
    await expect(gate.run(agent, { method: 'click' }, false, ok)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'screenshot' }, false, fail)).rejects.toThrow()
    await expect(gate.run(other, { method: 'scroll' }, false, ok)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'scroll' }, false, ok)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
    gate.startReply(other)
    await expect(gate.run(agent, { method: 'drag' }, false, ok)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
  })

  it('blocks after an unrecognized call fails', async () => {
    const gate = new CuaLookAgainGate()
    const agent = {}
    gate.startReply(agent)
    await expect(gate.run(agent, { method: 'clik' }, false, fail)).rejects.toThrow()
    await expect(gate.run(agent, 'not an object', false, ok)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'drag' }, false, ok)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
  })

  it('never gates run_code sub-dispatches or calls outside a model reply', async () => {
    const gate = new CuaLookAgainGate()
    const agent = {}
    await expect(gate.run(agent, { method: 'click' }, false, fail)).rejects.toThrow()
    await expect(gate.run(agent, { method: 'typeText' }, false, ok)).resolves.toBe('ok')
    gate.startReply(agent)
    await expect(gate.run(agent, { method: 'click' }, true, fail)).rejects.toThrow()
    await expect(gate.run(agent, { method: 'typeText' }, true, ok)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'typeText' }, false, ok)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'click' }, false, fail)).rejects.toThrow()
    await expect(gate.run(agent, { method: 'typeText' }, true, ok)).resolves.toBe('ok')
    await expect(gate.run(agent, { method: 'typeText' }, false, ok)).rejects.toMatchObject({ code: 'LOOK_AGAIN_REQUIRED' })
  })
})
