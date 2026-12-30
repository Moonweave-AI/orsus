import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { BrowserUseProviderName } from '@moonweaveai/orsus-browser-use/brand'
import { describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { FakeElectronTabBridge } from '../src/bridge.ts'
import {
  createAgentBrowserTabsPlugin,
  detectAuthSurfaceFromAxNodes,
  detectAuthSurfaceFromDomMetadata,
  DOM_AUTH_INSPECTION_EXPRESSION,
} from '../src/index.ts'

async function sendCdp(ws: WebSocket, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = payload.id as number
    const onMessage = (raw: WebSocket.RawData): void => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf8')
          : Buffer.from(raw).toString('utf8')
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (parsed.id === id) {
        ws.off('message', onMessage)
        resolve(parsed)
      }
    }
    ws.on('message', onMessage)
    ws.once('error', reject)
    ws.send(JSON.stringify(payload))
  })
}

async function openWs(url: string, bearerSecret?: string): Promise<WebSocket> {
  const ws = new WebSocket(url, bearerSecret === undefined ? undefined : {
    headers: { authorization: `Bearer ${bearerSecret}` },
  })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => { resolve() })
    ws.once('error', reject)
  })
  return ws
}

describe('BT-2 agent browser tab sign-in detection and handoff', () => {
  it('detects only focused password, one-time-code, and passkey controls from DOM metadata without reading .value', () => {
    expect(DOM_AUTH_INSPECTION_EXPRESSION).not.toMatch(/\.value\b/u)

    expect(detectAuthSurfaceFromDomMetadata({
      origin: 'https://github.com',
      activeTag: 'input',
      activeType: 'password',
    })).toEqual({
      detected: true,
      kind: 'password',
      siteOrigin: 'https://github.com',
      cue: 'input[type=password]',
    })

    expect(detectAuthSurfaceFromDomMetadata({
      origin: 'https://app.example.com',
      activeTag: 'input',
      activeType: 'text',
      activeAutocomplete: 'current-password',
    })).toEqual({
      detected: true,
      kind: 'password',
      siteOrigin: 'https://app.example.com',
      cue: 'autocomplete=current-password',
    })

    expect(detectAuthSurfaceFromDomMetadata({
      origin: 'https://app.example.com',
      activeTag: 'input',
      activeInputMode: 'numeric',
      activeAutocomplete: 'one-time-code',
    })).toEqual({
      detected: true,
      kind: 'otp',
      siteOrigin: 'https://app.example.com',
      cue: 'one-time-code',
    })

    expect(detectAuthSurfaceFromDomMetadata({
      origin: 'https://app.example.com',
      activeTag: 'input',
      activeType: 'text',
      activeFieldHint: 'Verification code',
    })).toEqual({
      detected: true,
      kind: 'otp',
      siteOrigin: 'https://app.example.com',
      cue: 'one-time-code',
    })

    expect(detectAuthSurfaceFromDomMetadata({
      origin: 'https://app.example.com',
      activeTag: 'button',
      activeFieldHint: 'Sign in with a passkey',
    })).toEqual({
      detected: true,
      kind: 'webauthn',
      siteOrigin: 'https://app.example.com',
      cue: 'webauthn',
    })

    // A sign-in form or passkey button that the focus is not on, and a single-sign-on page, hand nothing over.
    for (const meta of [
      { activeTag: 'body', hasVisiblePasswordInput: true },
      { activeTag: 'body', hasOtpCue: true },
      { activeTag: 'body', hasWebAuthnCue: true },
      { activeTag: 'div', activeFieldHint: 'Verification code' },
      { pathname: '/oauth/authorize', hasSsoCue: true },
    ]) {
      expect(detectAuthSurfaceFromDomMetadata({ origin: 'https://accounts.google.com', ...meta })).toEqual({
        detected: false,
        siteOrigin: 'https://accounts.google.com',
      })
    }

    expect(detectAuthSurfaceFromDomMetadata({
      origin: 'https://docs.example.com',
      pathname: '/getting-started',
      activeTag: 'input',
      activeType: 'search',
      activeFieldHint: 'Search docs',
    })).toEqual({
      detected: false,
      siteOrigin: 'https://docs.example.com',
    })
  })

  it('detects only focused password, OTP, and passkey controls from CDP Accessibility tree nodes', () => {
    expect(detectAuthSurfaceFromAxNodes([
      {
        role: { value: 'textField' },
        name: { value: 'Password' },
        properties: [{ name: 'protected', value: { value: true } }, { name: 'focused', value: { value: true } }],
      },
    ], 'https://github.com')).toEqual({
      detected: true,
      kind: 'password',
      siteOrigin: 'https://github.com',
      cue: 'ax:protected',
    })

    expect(detectAuthSurfaceFromAxNodes([
      {
        role: { value: 'textbox' },
        name: { value: 'Verification code (2FA)' },
        properties: [{ name: 'focused', value: { value: true } }],
      },
    ], 'https://github.com')).toEqual({
      detected: true,
      kind: 'otp',
      siteOrigin: 'https://github.com',
      cue: 'ax:otp',
    })

    expect(detectAuthSurfaceFromAxNodes([
      {
        role: { value: 'button' },
        name: { value: 'Sign in with a passkey' },
        properties: [{ name: 'focused', value: { value: true } }],
      },
    ], 'https://github.com')).toEqual({
      detected: true,
      kind: 'webauthn',
      siteOrigin: 'https://github.com',
      cue: 'ax:webauthn',
    })

    const password = { role: { value: 'textField' }, name: { value: 'Password' } }
    const protectedProp = { name: 'protected', value: { value: true } }
    const focused = { name: 'focused', value: { value: true } }
    for (const node of [
      { ...password, properties: [protectedProp] },
      { ...password, properties: [protectedProp, { name: 'focused', value: { value: false } }] },
      { ...password, ignored: true, properties: [protectedProp, focused] },
      { role: { value: 'textbox' }, name: { value: 'Verification code (2FA)' } },
      { role: { value: 'button' }, name: { value: 'Sign in with a passkey' } },
    ]) {
      expect(detectAuthSurfaceFromAxNodes([node], 'https://github.com')).toEqual({
        detected: false,
        siteOrigin: 'https://github.com',
      })
    }
  })

  it('blocks credential typing, reparents into dock, logs computer/takeover, and restores on hand-back', async () => {
    const ctx = new Context()
    const appendedEvents: Array<{ readonly type: string; readonly data: Record<string, unknown> }> = []
    const signInTransitions: Array<Record<string, unknown>> = []
    let nowMs = 1_700_000_000_000
    let onPasswordSurface = true
    const clearStorageSpy = vi.fn<((key: string) => Promise<void>)>().mockResolvedValue(undefined)

    const bridge = new FakeElectronTabBridge({
      onCommand: (_tab, method) => {
        if (method === 'Runtime.evaluate') {
          return {
            result: {
              value: onPasswordSurface
                ? {
                  origin: 'https://accounts.example.com',
                  pathname: '/signin',
                  activeTag: 'input',
                  activeType: 'password',
                  activeAutocomplete: 'current-password',
                  hasVisiblePasswordInput: true,
                }
                : {
                  origin: 'https://app.example.com',
                  pathname: '/dashboard',
                  activeTag: 'input',
                  activeType: 'search',
                  hasVisiblePasswordInput: false,
                },
            },
          }
        }
        return {}
      },
    })

    const agentScope = new Context()
    const agent = {
      id: 'session-signin-1',
      ctx: agentScope,
      session: {
        append: (type: string, data: Record<string, unknown>) => {
          appendedEvents.push({ type, data })
          return { type, data }
        },
      },
    } as Agent

    const providers = new Set<string>()
    ctx.provide('agents' as never, {
      get: (id: string) => (id === agent.id ? agent : undefined),
    } as never)
    ctx.provide('browserUse' as never, {
      register: (providerName: ReturnType<typeof BrowserUseProviderName>) => {
        providers.add(String(providerName))
        return () => { providers.delete(String(providerName)) }
      },
    } as never)
    ;(ctx.root as Context & { on(name: string, cb: (payload: unknown) => void): () => void })
      .on('agent-tab/signin-state', (payload) => {
        signInTransitions.push(payload as Record<string, unknown>)
      })

    const fork = ctx.plugin(createAgentBrowserTabsPlugin({
      bridge,
      now: () => nowMs,
      clearPartitionStorage: clearStorageSpy,
      resolvePlacement: agent => ({ partitionKey: `res-${agent.id}`, workspaceDir: '/tmp/ws' }),
    }))
    await new Promise(resolve => setTimeout(resolve, 10))

    const tab = await ctx.agentBrowserTabs.open(agent)
    await tab.setVisibility(true)
    expect(tab.screencastRunning).toBe(true)

    const ws = await openWs(tab.wsEndpoint, tab.bearerSecret)
    const secretText = 'ultra-secret-password-999'

    // Attempting to type on a password surface is blocked BEFORE forwarding to the bridge.
    const blockedReply = await sendCdp(ws, {
      id: 1,
      method: 'Input.insertText',
      params: { text: secretText },
    })
    const blockedErr = blockedReply.error as { readonly code?: number; readonly message?: string }
    expect(blockedErr.code).toBe(-32000)
    expect(blockedErr.message).toContain('AGENT_TAB_SIGNIN_REQUIRED')
    expect(JSON.stringify(blockedReply)).not.toContain(secretText)
    expect(JSON.stringify(appendedEvents)).not.toContain(secretText)
    expect(bridge.commands.some(cmd => cmd.method === 'Input.insertText')).toBe(false)

    // Tab is now locked, reparented into dock, screencast paused, and computer/takeover started is logged.
    expect(tab.inputLocked).toBe(true)
    expect(tab.signInState).toMatchObject({
      active: true,
      tabId: tab.tabId,
      kind: 'password',
      siteOrigin: 'https://accounts.example.com',
      reparentedToDock: true,
    })
    expect(tab.screencastRunning).toBe(false)
    expect(bridge.tabs.get(tab.tabId)?.parentMode).toBe('dock')
    expect(appendedEvents).toHaveLength(1)
    expect(appendedEvents[0]?.type).toBe('computer/takeover')
    expect(appendedEvents[0]?.data).toMatchObject({
      phase: 'started',
      target: 'tab',
      reason: 'signin',
      surface: 'browser',
      startedAt: nowMs,
    })

    // While takeover is active, any further agent input or script evaluation is refused.
    const lockedReply = await sendCdp(ws, {
      id: 2,
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mousePressed', x: 10, y: 10 },
    })
    const lockedErr = lockedReply.error as { readonly code?: number; readonly message?: string }
    expect(lockedErr.code).toBe(-32000)
    expect(lockedErr.message).toContain('AGENT_TAB_TAKEOVER_ACTIVE')

    // Updating dock rect bounds while reparented updates the bridged bounds cleanly.
    await tab.updateDockBounds({ x: 420, y: 50, width: 600, height: 700 })
    expect(bridge.tabs.get(tab.tabId)?.bounds).toEqual({ x: 420, y: 50, width: 600, height: 700 })

    // Human finishes signing in and clicks "Hand back".
    nowMs += 4500
    onPasswordSurface = false
    const completed = await ctx.agentBrowserTabs.completeSignInHandoff(agent, { returnReason: 'human' })
    expect(completed.durationMs).toBe(4500)
    expect(completed.returnReason).toBe('human')
    expect(completed.state).toMatchObject({ active: false, reparentedToDock: false })
    expect(tab.inputLocked).toBe(false)
    expect(bridge.tabs.get(tab.tabId)?.parentMode).toBe('hidden')
    expect(tab.screencastRunning).toBe(true)

    expect(appendedEvents).toHaveLength(2)
    expect(appendedEvents[1]?.type).toBe('computer/takeover')
    expect(appendedEvents[1]?.data).toMatchObject({
      phase: 'returned',
      target: 'tab',
      reason: 'signin',
      returnReason: 'human',
      durationMs: 4500,
      surface: 'browser',
    })
    expect(signInTransitions.map(item => item.active)).toEqual([true, false])

    // Agent can resume typing on non-auth pages after hand-back.
    const resumedReply = await sendCdp(ws, {
      id: 3,
      method: 'Input.insertText',
      params: { text: 'search query' },
    })
    expect(resumedReply.result).toEqual({})

    // Site policy update and partition clear work cleanly for BT-3 settings.
    const updatedPolicy = ctx.agentBrowserTabs.updateSitePolicy({
      mode: 'allowlist',
      allow: ['example.com'],
      deny: ['evil.example.com'],
    })
    expect(updatedPolicy).toEqual({
      mode: 'allowlist',
      allow: ['example.com'],
      deny: ['evil.example.com'],
    })
    expect(ctx.agentBrowserTabs.getSitePolicy()).toEqual(updatedPolicy)

    await ctx.agentBrowserTabs.clearPartition(`res-${agent.id}`)
    expect(clearStorageSpy).toHaveBeenCalledWith(`res-${agent.id}`)
    expect(ctx.agentBrowserTabs.inspect(agent)).toBeUndefined()

    ws.terminate()
    await fork.dispose()
    await agentScope.fiber.dispose()
  })
})
