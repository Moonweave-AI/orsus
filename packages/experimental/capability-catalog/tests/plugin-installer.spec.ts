import type { SessionEvent } from '@moonweaveai/dsh-session'
import { describe, expect, it } from 'vitest'
import {
  ApprovalLedger, CAPABILITY_OVERLAY_LAYER, capabilityEntryId, CapabilityError, createPluginInstaller, type InstallRequest,
  type PluginManagerPort, type PresetPort,
} from '../src/index.ts'
import { ENTRY, fakeAgent } from './install-support.ts'

type ChangeResult = Awaited<ReturnType<PluginManagerPort['installBundle']>>
type Bundle = Awaited<ReturnType<PluginManagerPort['listBundles']>>[number]

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

interface Calls {
  installs: { spec: string; enabled: boolean | undefined }[]
  removals: string[]
  overlays: { rows: unknown[]; layer: string | undefined }[]
}

function ports(options: {
  bundles?: Partial<Bundle>[]
  result?: { [K in keyof ChangeResult]?: ChangeResult[K] | undefined }
  rows?: () => unknown[]
  overlay?: () => Promise<void>
  mounted?: boolean
} = {}) {
  const calls: Calls = { installs: [], removals: [], overlays: [] }
  const manager = fakeOf<PluginManagerPort>({
    listBundles: () => Promise.resolve(options.bundles ?? []),
    installBundle: (spec: string, installOptions?: { enabled?: boolean }) => {
      calls.installs.push({ spec, enabled: installOptions?.enabled })
      return Promise.resolve({ changed: true, application: 'applied', stage: 'enable', target: spec, bundle: spec.split('@')[0], version: spec.split('@')[1], ...options.result })
    },
    removeBundle: (name: string) => { calls.removals.push(name); return Promise.resolve({}) },
    scopedRows: options.rows ?? (() => [{ id: 'diagram-kit-row', name: 'file:///bundle/plugin.mjs' }]),
  })
  const presets = fakeOf<PresetPort>({
    overlay: async (_ctx: unknown, overlay: { rows: unknown[] } | undefined, layer?: string) => {
      await options.overlay?.()
      if (overlay !== undefined) calls.overlays.push({ rows: overlay.rows, layer })
    },
  })
  return {
    calls,
    installer: createPluginInstaller({
      manager: () => options.mounted === false ? undefined : manager,
      presets: () => options.mounted === false ? undefined : presets,
    }),
  }
}

function requestOf(scope: InstallRequest['scope'] = 'agent'): InstallRequest {
  return { entry: ENTRY, scope, agent: fakeAgent().agent }
}

async function failure(run: () => Promise<unknown>): Promise<CapabilityError> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof CapabilityError) return error
    throw error
  }
  throw new Error('expected a CapabilityError')
}

const signal = new AbortController().signal

describe('plugin installer preview', () => {
  it('describes the agent-scoped install as profile-disabled and mounted for one Agent', () => {
    const { installer } = ports()
    const { changes } = installer.preview(requestOf())
    expect(changes[0]).toBe('Install package diagram-kit@2.1.0 into the profile, disabled for the deployment.')
    expect(changes[1]).toMatch(/requesting Agent's own composition only/)
  })

  it('describes the deployment install and refuses agent scope without presets', () => {
    const { installer } = ports()
    expect(installer.preview(requestOf('deployment')).changes).toEqual(['Install package diagram-kit@2.1.0 into the profile and enable it for every Session of the profile.'])
    const bare = ports({ mounted: false }).installer
    expect(() => bare.preview(requestOf())).toThrow(expect.objectContaining({ code: 'CAPABILITY_SCOPE_DENIED' }))
  })
})

describe('plugin installer install', () => {
  it('installs disabled and mounts the rows in the capabilities layer for the Agent', async () => {
    const { installer, calls } = ports()
    const request = requestOf()
    expect(await installer.install(request, signal)).toEqual({ packageName: 'diagram-kit', version: '2.1.0' })
    expect(calls.installs).toEqual([{ spec: 'diagram-kit@2.1.0', enabled: false }])
    expect(calls.overlays).toEqual([{ rows: [{ id: 'diagram-kit-row', name: 'file:///bundle/plugin.mjs' }], layer: CAPABILITY_OVERLAY_LAYER }])
    expect((await failure(() => installer.install(request, signal))).code).toBe('CAPABILITY_ALREADY_INSTALLED')
  })

  it('accumulates the rows of later installs of the same Agent', async () => {
    const { installer, calls } = ports()
    const agent = fakeAgent().agent
    await installer.install({ entry: ENTRY, scope: 'agent', agent }, signal)
    const second = { ...ENTRY, name: 'chart-kit', id: capabilityEntryId('plugin', 'chart-kit', ENTRY.version) }
    await installer.install({ entry: { ...second, version: '2.1.0' }, scope: 'agent', agent }, signal)
    expect(calls.overlays).toHaveLength(2)
    expect(calls.overlays[1]?.rows).toHaveLength(2)
  })

  it('enables the package for the deployment without mounting', async () => {
    const { installer, calls } = ports()
    await installer.install(requestOf('deployment'), signal)
    expect(calls.installs).toEqual([{ spec: 'diagram-kit@2.1.0', enabled: true }])
    expect(calls.overlays).toEqual([])
  })

  it('reuses a package that is installed but disabled and refuses one that is already enabled', async () => {
    const reuse = ports({ bundles: [{ name: 'diagram-kit', installed: true, enabled: false, version: '2.1.0' }] })
    await reuse.installer.install(requestOf(), signal)
    expect(reuse.calls.installs).toEqual([])
    expect(reuse.calls.overlays).toHaveLength(1)
    const present = ports({ bundles: [{ name: 'diagram-kit', installed: true, enabled: true, version: '2.1.0' }] })
    expect((await failure(() => present.installer.install(requestOf(), signal))).code).toBe('CAPABILITY_ALREADY_INSTALLED')
    const staleVersion = ports({ bundles: [{ name: 'diagram-kit', installed: true, enabled: false, version: '1.0.0' }] })
    expect((await failure(() => staleVersion.installer.install(requestOf(), signal))).code).toBe('CAPABILITY_DIGEST_MISMATCH')
    expect(staleVersion.calls.removals).toEqual([])
  })

  it('fails typed without touching anything when services are missing or the manager fails', async () => {
    expect((await failure(() => ports({ mounted: false }).installer.install(requestOf(), signal))).code).toBe('CAPABILITY_INSTALL_FAILED')
    for (const result of [{ application: 'failed' as const, error: { code: 'network' as never } }, { application: 'cancelled' as const }, { bundle: 'other' }]) {
      const { installer, calls } = ports({ result })
      const error = await failure(() => installer.install(requestOf(), signal))
      expect(error.code).toBe('CAPABILITY_INSTALL_FAILED')
      expect(calls.overlays).toEqual([])
      expect(calls.removals).toEqual([])
    }
  })

  it('removes a package whose installed version differs from the approved one', async () => {
    const { installer, calls } = ports({ result: { version: '9.9.9' } })
    const error = await failure(() => installer.install(requestOf(), signal))
    expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
    expect(error.message).toMatch(/9\.9\.9/)
    expect(calls.removals).toEqual(['diagram-kit'])
    const unknownVersion = ports({ result: { version: undefined } })
    expect((await failure(() => unknownVersion.installer.install(requestOf(), signal))).localized?.en).toMatch(/unknown/)
  })

  it('rolls the package back when its rows cannot be read or mounted', async () => {
    for (const options of [{ rows: () => { throw new Error('unreadable patch') } }, { overlay: () => Promise.reject(new Error('refused')) }]) {
      const { installer, calls } = ports(options)
      const error = await failure(() => installer.install(requestOf(), signal))
      expect(error.code).toBe('CAPABILITY_INSTALL_FAILED')
      expect(error.message).not.toMatch(/unreadable|refused/)
      expect(calls.removals).toEqual(['diagram-kit'])
    }
  })

  it('does not remove a package it did not place when mounting fails', async () => {
    const { installer, calls } = ports({ bundles: [{ name: 'diagram-kit', installed: true, enabled: false, version: '2.1.0' }], overlay: () => Promise.reject(new Error('refused')) })
    await failure(() => installer.install(requestOf(), signal))
    expect(calls.removals).toEqual([])
  })

  it('stops before the package manager when already aborted', async () => {
    const { installer, calls } = ports()
    const aborted = AbortSignal.abort(new Error('stop'))
    await expect(installer.install(requestOf(), aborted)).rejects.toThrow('stop')
    expect(calls.installs).toEqual([])
  })
})

describe('ApprovalLedger', () => {
  const event = (type: string, data: object) => fakeOf<SessionEvent>({ type, data })

  it('keeps allowed decisions per call and ignores other outcomes and unrelated events', () => {
    const ledger = new ApprovalLedger()
    ledger.observe(event('approval/asked', { id: 'a', callId: 'c1' }))
    ledger.observe(event('approval/decided', { id: 'a', outcome: 'allowed-once', by: 'alice' }))
    expect(ledger.approvalOf('c1')).toEqual({ requestId: 'a', approver: { kind: 'human', id: 'alice' } })
    ledger.observe(event('approval/asked', { id: 'b', callId: 'c2' }))
    ledger.observe(event('approval/decided', { id: 'b', outcome: 'rejected' }))
    ledger.observe(event('approval/asked', { id: 'n' }))
    ledger.observe(event('approval/decided', { id: 'n', outcome: 'allowed-once' }))
    ledger.observe(event('approval/decided', { id: 'unknown', outcome: 'allowed-once' }))
    ledger.observe(event('turn/start', {}))
    ledger.observe(event('approval/asked', { id: 'p', callId: 'c3' }))
    ledger.observe(event('approval/decided', { id: 'p', outcome: 'allowed-once' }))
    expect(ledger.approvalOf('c2')).toBeUndefined()
    expect(ledger.approvalOf('c3')?.approver).toEqual({ kind: 'system', id: 'approval:unknown' })
    ledger.forget('c1')
    expect(ledger.approvalOf('c1')).toBeUndefined()
    ledger.clear()
    expect(ledger.approvalOf('c3')).toBeUndefined()
  })
})
