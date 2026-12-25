/** Context scoping of browser-level CDP messages. */
import { describe, expect, it } from 'vitest'
import type { CdpMessage } from '@moonweaveai/orsus-experimental-browser-use-runtime'
import { CdpContextScope } from '../src/cdp-scope.ts'

const OWN = 'context-own'
const OTHER = 'context-other'

function forwarded(scope: CdpContextScope, message: CdpMessage): CdpMessage {
  const decision = scope.fromClient(message)
  if (decision.kind !== 'forward') throw new Error(`expected a forward, got ${JSON.stringify(decision.message)}`)
  return decision.message
}

function replied(scope: CdpContextScope, message: CdpMessage): CdpMessage {
  const decision = scope.fromClient(message)
  if (decision.kind !== 'reply') throw new Error('expected a reply')
  return decision.message
}

function admitOwnTarget(scope: CdpContextScope, targetId = 't1', sessionId = 's1'): void {
  scope.fromBrowser({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo: { targetId, browserContextId: OWN } } })
}

describe('CdpContextScope requests', () => {
  it('answers context management locally with the Agent context', () => {
    const scope = new CdpContextScope(OWN)
    expect(replied(scope, { id: 1, method: 'Target.createBrowserContext' })).toEqual({ id: 1, result: { browserContextId: OWN } })
    expect(replied(scope, { method: 'Target.createBrowserContext' })).toEqual({ result: { browserContextId: OWN } })
    expect(replied(scope, { id: 2, method: 'Target.getBrowserContexts' })).toEqual({ id: 2, result: { browserContextIds: [OWN] } })
    expect(replied(scope, { id: 3, method: 'Target.disposeBrowserContext', params: { browserContextId: OWN } })).toEqual({ id: 3, result: {} })
    expect(replied(scope, { id: 4, method: 'Target.disposeBrowserContext', params: { browserContextId: OTHER } }).error?.message).toBe('browser context not found')
    expect(replied(scope, { method: 'Target.disposeBrowserContext' }).error).toBeDefined()
  })

  it('creates targets only in the Agent context', () => {
    const scope = new CdpContextScope(OWN)
    expect(forwarded(scope, { id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } }).params).toEqual({ url: 'about:blank', browserContextId: OWN })
    expect(forwarded(scope, { id: 2, method: 'Target.createTarget', params: { browserContextId: OWN } }).params).toEqual({ browserContextId: OWN })
    expect(forwarded(scope, { id: 3, method: 'Target.createTarget' }).params).toEqual({ browserContextId: OWN })
    expect(replied(scope, { id: 4, method: 'Target.createTarget', params: { browserContextId: OTHER } }).error?.message).toBe('browser context not found')
  })

  it('refuses messages that name unknown targets, sessions, or methods', () => {
    const scope = new CdpContextScope(OWN)
    expect(replied(scope, { id: 1, method: 'Target.closeTarget', params: { targetId: 'foreign' } }).error?.message).toBe('target not found')
    expect(replied(scope, { id: 2, method: 'Target.attachToTarget' }).error?.message).toBe('target not found')
    expect(replied(scope, { id: 3, method: 'Target.attachToBrowserTarget' }).error).toBeDefined()
    expect(replied(scope, { id: 4, method: 'Runtime.evaluate', sessionId: 'foreign' }).error?.message).toBe('session not found')
    expect(replied(scope, { id: 5, method: 'Browser.close' }).error?.message).toContain('not available')
    expect(replied(scope, { id: 6, params: {} }).error?.message).toBe('message has no method')
    expect(replied(scope, { method: 'Browser.close' }).error).toBeDefined()
    expect(replied(scope, { id: 7, method: 'Target.getTargetInfo', params: { targetId: 'foreign' } }).error?.message).toBe('target not found')
    expect(replied(scope, { id: 8, method: 'Target.getTargetInfo', params: { targetId: 7 } }).error?.message).toBe('target not found')
  })

  it('lets the Agent use its own targets and sessions', () => {
    const scope = new CdpContextScope(OWN)
    admitOwnTarget(scope)
    expect(forwarded(scope, { id: 1, method: 'Target.closeTarget', params: { targetId: 't1' } }).method).toBe('Target.closeTarget')
    expect(forwarded(scope, { id: 2, method: 'Page.navigate', sessionId: 's1' }).sessionId).toBe('s1')
    expect(forwarded(scope, { id: 3, method: 'Target.getTargetInfo', params: { targetId: 't1' } }).method).toBe('Target.getTargetInfo')
    expect(forwarded(scope, { id: 4, method: 'Target.getTargetInfo' }).method).toBe('Target.getTargetInfo')
    for (const [index, method] of ['Browser.getVersion', 'Target.setDiscoverTargets', 'Target.setAutoAttach', 'SystemInfo.getInfo'].entries()) {
      expect(forwarded(scope, { id: 5 + index, method }).method).toBe(method)
    }
  })

  it('scopes storage and permission methods to the Agent context', () => {
    const scope = new CdpContextScope(OWN)
    expect(forwarded(scope, { id: 1, method: 'Storage.getCookies' }).params).toEqual({ browserContextId: OWN })
    expect(forwarded(scope, { id: 2, method: 'Browser.grantPermissions', params: { browserContextId: OWN, permissions: [] } }).params).toEqual({ browserContextId: OWN, permissions: [] })
    expect(replied(scope, { id: 3, method: 'Storage.clearCookies', params: { browserContextId: OTHER } }).error?.message).toBe('browser context not found')
    expect(forwarded(scope, { id: 4, method: 'Browser.setDownloadBehavior', params: { behavior: 'deny' } }).params).toEqual({ behavior: 'deny', browserContextId: OWN })
  })

  it('applies context, target, and session checks inside an admitted page session', () => {
    const scope = new CdpContextScope(OWN)
    admitOwnTarget(scope)
    expect(replied(scope, {
      id: 1, sessionId: 's1', method: 'Storage.getCookies', params: { browserContextId: OTHER },
    })).toMatchObject({ id: 1, sessionId: 's1', error: { message: 'browser context not found' } })
    expect(replied(scope, {
      id: 2, sessionId: 's1', method: 'Target.attachToTarget', params: { targetId: 'foreign' },
    }).error?.message).toBe('target not found')
    expect(replied(scope, {
      id: 3, sessionId: 's1', method: 'Target.detachFromTarget', params: { sessionId: 'foreign' },
    }).error?.message).toBe('session not found')
    expect(replied(scope, { id: 4, sessionId: 's1', method: 'Target.attachToBrowserTarget' }).error).toBeDefined()
    expect(forwarded(scope, { id: 5, sessionId: 's1', method: 'Storage.getCookies' }).params).toEqual({ browserContextId: OWN })
  })

  it('forwards a numeric screencast frame acknowledgment only on an admitted page session', () => {
    const scope = new CdpContextScope(OWN)
    admitOwnTarget(scope)
    const ack = { id: 1, method: 'Page.screencastFrameAck', sessionId: 's1', params: { sessionId: 42 } }
    expect(forwarded(scope, ack)).toEqual(ack)
    expect(replied(scope, { ...ack, id: 2, sessionId: 'foreign' }).error?.message).toBe('session not found')
    expect(replied(scope, { id: 3, method: ack.method, params: ack.params }).error?.message).toContain('not available')
    expect(replied(scope, { ...ack, id: 4, params: { ...ack.params, browserContextId: OTHER } }).error?.message).toBe('browser context not found')
  })
})

describe('CdpContextScope browser messages', () => {
  it('filters target lists and learns the Agent targets', () => {
    const scope = new CdpContextScope(OWN)
    forwarded(scope, { id: 1, method: 'Target.getTargets' })
    expect(replied(scope, { id: 1, method: 'Target.createTarget' }).error?.message).toBe('request id is already in use')
    const listed = scope.fromBrowser({
      id: 1,
      result: { targetInfos: [{ targetId: 'a', browserContextId: OWN }, { targetId: 'b', browserContextId: OTHER }, { browserContextId: OWN }] },
    })
    expect(listed.deliver?.result).toEqual({ targetInfos: [{ targetId: 'a', browserContextId: OWN }, { browserContextId: OWN }] })
    expect(forwarded(scope, { id: 2, method: 'Target.activateTarget', params: { targetId: 'a' } }).method).toBe('Target.activateTarget')
    forwarded(scope, { id: 3, method: 'Target.getTargets' })
    expect(scope.fromBrowser({ id: 3, result: {} }).deliver?.result).toEqual({ targetInfos: [] })
    expect(scope.fromBrowser({ id: 99, result: { x: 1 } }).deliver).toEqual({ id: 99, result: { x: 1 } })
    forwarded(scope, { id: 4, method: 'Target.getTargets' })
    expect(scope.fromBrowser({ id: 4, error: { code: 1, message: 'no' } }).deliver?.error?.message).toBe('no')
  })

  it('records created targets and attach sessions from responses', () => {
    const scope = new CdpContextScope(OWN)
    forwarded(scope, { id: 1, method: 'Target.createTarget' })
    scope.fromBrowser({ id: 1, result: { targetId: 'made' } })
    forwarded(scope, { id: 2, method: 'Target.createTarget' })
    scope.fromBrowser({ id: 2, result: {} })
    expect(forwarded(scope, { id: 3, method: 'Target.attachToTarget', params: { targetId: 'made', flatten: true } }).method).toBe('Target.attachToTarget')
    scope.fromBrowser({ id: 3, result: { sessionId: 'sess' } })
    expect(forwarded(scope, { id: 4, method: 'Page.reload', sessionId: 'sess' }).sessionId).toBe('sess')
    forwarded(scope, { id: 5, method: 'Target.attachToTarget', params: { targetId: 'made' } })
    scope.fromBrowser({ id: 5, result: {} })
  })

  it('drops events about other contexts and delivers the Agent events', () => {
    const scope = new CdpContextScope(OWN)
    const own = { method: 'Target.targetCreated', params: { targetInfo: { targetId: 't1', browserContextId: OWN } } }
    expect(scope.fromBrowser(own).deliver).toEqual(own)
    expect(scope.fromBrowser({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 't1', browserContextId: OWN } } }).deliver).toBeDefined()
    expect(scope.fromBrowser({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'x', browserContextId: OTHER } } }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.targetCreated', params: { targetInfo: { browserContextId: OWN } } }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.targetCreated' }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.targetCreated', params: { targetInfo: 5 } }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.targetCrashed', params: { targetId: 't1' } }).deliver).toBeDefined()
    expect(scope.fromBrowser({ method: 'Target.targetDestroyed', params: { targetId: 't1' } }).deliver).toBeDefined()
    expect(scope.fromBrowser({ method: 'Target.targetDestroyed', params: { targetId: 't1' } }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.targetDestroyed' }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.somethingElse', params: {} }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Inspector.detached' }).deliver).toBeDefined()
    expect(scope.fromBrowser({ params: {} }).deliver).toBeDefined()
  })

  it('admits own sessions, forwards child sessions, and releases foreign attachments', () => {
    const scope = new CdpContextScope(OWN)
    admitOwnTarget(scope)
    expect(scope.fromBrowser({ method: 'Page.loadEventFired', sessionId: 's1' }).deliver).toBeDefined()
    expect(scope.fromBrowser({ method: 'Page.loadEventFired', sessionId: 'unknown' }).deliver).toBeUndefined()
    const child = { method: 'Target.attachedToTarget', sessionId: 's1', params: { sessionId: 'child', targetInfo: { targetId: 'iframe', browserContextId: OWN } } }
    expect(scope.fromBrowser(child).deliver).toEqual(child)
    expect(scope.fromBrowser({ method: 'Runtime.executionContextCreated', sessionId: 'child' }).deliver).toBeDefined()
    const foreign = scope.fromBrowser({ method: 'Target.attachedToTarget', params: { sessionId: 'f1', targetInfo: { targetId: 'f', browserContextId: OTHER }, waitingForDebugger: true } })
    expect(foreign.deliver).toBeUndefined()
    expect(foreign.toBrowser.map(message => message.method)).toEqual(['Runtime.runIfWaitingForDebugger', 'Target.detachFromTarget'])
    expect(foreign.toBrowser.every(message => (message.id ?? 0) >= 0x4000_0000)).toBe(true)
    expect(scope.fromBrowser({ id: foreign.toBrowser[0]?.id ?? -1, result: {} }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.attachedToTarget', params: { targetInfo: { targetId: 'f', browserContextId: OTHER } } }).toBrowser).toEqual([])
    expect(scope.fromBrowser({ method: 'Target.attachedToTarget', params: { sessionId: 'x' } }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.detachedFromTarget', params: { sessionId: 's1' } }).deliver).toBeDefined()
    expect(scope.fromBrowser({ method: 'Target.detachedFromTarget', params: { sessionId: 's1' } }).deliver).toBeUndefined()
    expect(scope.fromBrowser({ method: 'Target.detachedFromTarget' }).deliver).toBeUndefined()
    expect(replied(scope, { id: 9, method: 'Page.reload', sessionId: 's1' }).error?.message).toBe('session not found')
  })

  it('releases a foreign nested attachment without exposing or admitting it', () => {
    const scope = new CdpContextScope(OWN)
    admitOwnTarget(scope)
    const decision = scope.fromBrowser({
      method: 'Target.attachedToTarget', sessionId: 's1',
      params: { sessionId: 'foreign', targetInfo: { targetId: 'foreign-target', browserContextId: OTHER }, waitingForDebugger: true },
    })
    expect(decision.deliver).toBeUndefined()
    expect(decision.toBrowser).toMatchObject([
      { method: 'Runtime.runIfWaitingForDebugger', sessionId: 'foreign' },
      { method: 'Target.detachFromTarget', sessionId: 's1', params: { sessionId: 'foreign' } },
    ])
    expect(scope.fromBrowser({ method: 'Runtime.executionContextCreated', sessionId: 'foreign' }).deliver).toBeUndefined()
    expect(replied(scope, { id: 1, method: 'Page.reload', sessionId: 'foreign' }).error?.message).toBe('session not found')
    expect(replied(scope, { id: 2, method: 'Target.closeTarget', params: { targetId: 'foreign-target' } }).error?.message).toBe('target not found')
  })
})
