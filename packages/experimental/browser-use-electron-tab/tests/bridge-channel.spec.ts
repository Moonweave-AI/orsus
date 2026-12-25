/** The Host-Main channel a bridge picks when none is injected. */
import { afterEach, expect, it, vi } from 'vitest'
import { HostIpcElectronTabBridge } from '../src/bridge.ts'

const originalSend = Object.getOwnPropertyDescriptor(process, 'send')

afterEach(() => {
  if (originalSend === undefined) Reflect.deleteProperty(process, 'send')
  else Object.defineProperty(process, 'send', originalSend)
})

it.each([
  ['a forked Host', vi.fn(() => true), true],
  ['a Host without a parent', undefined, false],
])('reports whether %s is connected to Electron main', async (_label, send, connected) => {
  Object.defineProperty(process, 'send', { value: send, configurable: true, writable: true })
  const bridge = new HostIpcElectronTabBridge({ commandTimeoutMs: 100 })
  expect(bridge.connected).toBe(connected)
  await bridge.dispose()
  expect(bridge.connected).toBe(false)
})
