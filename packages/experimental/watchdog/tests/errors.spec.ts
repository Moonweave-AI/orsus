/**
 * Tests for watchdog error classes.
 */

import { describe, expect, it } from 'vitest'
import {
  WatchdogConfigError,
  WatchdogError,
  WatchdogTransportError,
} from '../src/errors.ts'

describe('Watchdog Errors', () => {
  it('constructs WatchdogError with code and options', () => {
    const cause = new Error('root cause')
    const err = new WatchdogError('something broke', 'CUSTOM_CODE', { cause })
    expect(err.name).toBe('WatchdogError')
    expect(err.message).toBe('something broke')
    expect(err.code).toBe('CUSTOM_CODE')
    expect(err.cause).toBe(cause)
  })

  it('constructs WatchdogConfigError', () => {
    const err = new WatchdogConfigError('invalid threshold')
    expect(err.name).toBe('WatchdogConfigError')
    expect(err.code).toBe('WATCHDOG_CONFIG_INVALID')
    expect(err.message).toBe('invalid threshold')
  })

  it('names the failed method on transport errors', () => {
    const err = new WatchdogTransportError('heartbeat', 'timed out')
    expect(err.name).toBe('WatchdogTransportError')
    expect(err.method).toBe('heartbeat')
    expect(err.code).toBe('WATCHDOG_TRANSPORT_FAILED')
    expect(err.message).toBe('Watchdog request "heartbeat" failed: timed out')
  })
})
