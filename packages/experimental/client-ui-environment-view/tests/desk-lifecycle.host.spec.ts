import { Context } from '@moonweaveai/cordis'
import { updateVolatile } from '@moonweaveai/cosmokit'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { sshImageRef } from '@moonweaveai/orsus-experimental-environment-ssh'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { describe, expect, it, vi } from 'vitest'
import { assertMayChangeAllowedApps, ComputerUseSettingsCoordinator } from '../src/computer-use-settings.ts'
import { Config, type ComputerUseChoices } from '../src/config.ts'
import {
  DeskCoordinator,
  fallbackContainerRuntimeReadiness,
  readContainerRuntimeReadiness,
} from '../src/desks.ts'
import { EnvironmentViewError } from '../src/errors.ts'
import EnvironmentViewController from '../src/index.ts'
import { provideRequestContext } from './support/helpers.ts'

interface FakeEnvRecord {
  id: EnvironmentId
  provider: string
  isolation: string
  state: 'running' | 'suspended' | 'provisioning' | 'failed' | 'destroyed' | 'stopped'
  workspacePath: string
  owner?: { kind: 'resident' | 'session'; id: string }
}

function createHostHarness(options: {
  localRuntimeAvailable?: boolean
  containerRuntimeStatus?: unknown
  residents?: readonly Record<string, unknown>[]
  binding?: Record<string, unknown>
  /** Choices saved before this Host started. */
  computerUse?: ComputerUseChoices
} = {}) {
  const ctx = new Context()
  const config = Config(options.computerUse === undefined ? {} : { computerUse: options.computerUse as never })
  // A profile entry and the settings service, as the Loader mounts them.
  Object.defineProperty(ctx.fiber, 'entry', { configurable: true, value: { options: { id: 'client-ui-environment-view' } } })
  const saveSettings = vi.fn((_entry: string, patch: { readonly computerUse: object }) => {
    updateVolatile(config.computerUse, Config({ computerUse: { ...config.computerUse.get(), ...patch.computerUse } as never }).computerUse)
    ctx.emit('loader/volatile-update', [['computerUse']])
    return Promise.resolve()
  })
  ctx.provide('settings' as never, { update: saveSettings } as never)
  const records: FakeEnvRecord[] = [
    {
      id: brandString<EnvironmentId>('env-scout-1'),
      provider: 'docker',
      isolation: 'container',
      state: 'running',
      workspacePath: '/workspace',
      owner: { kind: 'resident', id: 'res-scout' },
    },
    {
      id: brandString<EnvironmentId>('env-writer-1'),
      provider: 'docker',
      isolation: 'container',
      state: 'suspended',
      workspacePath: '/workspace',
      owner: { kind: 'resident', id: 'res-writer' },
    },
  ]
  const setIdleSuspendDefault = vi.fn()
  const updateRecord = vi.fn((_id: EnvironmentId, _revision: number, _patch: object) => Promise.resolve())
  const guiRunning = new Set<string>(['env-scout-1'])
  const amendCharter = vi.fn().mockResolvedValue(undefined)
  const resolveSpec = vi.fn((req: Record<string, unknown>) => Promise.resolve(req))
  const provision = vi.fn().mockImplementation((spec: { provider: string }, owner: { kind: 'resident' | 'session'; id: string }) => {
    const created: FakeEnvRecord = {
      id: brandString<EnvironmentId>(`env-new-${records.length + 1}`),
      provider: spec.provider,
      isolation: 'container',
      state: 'running',
      workspacePath: '/workspace',
      owner,
    }
    records.push(created)
    guiRunning.add(created.id)
    return Promise.resolve(created)
  })
  const lease = vi.fn().mockImplementation((id: EnvironmentId) => {
    const rec = records.find(item => item.id === id)
    if (rec !== undefined) rec.state = 'running'
    return Promise.resolve({ release: vi.fn().mockResolvedValue(undefined) })
  })
  const suspend = vi.fn().mockImplementation((id: EnvironmentId) => {
    const rec = records.find(item => item.id === id)
    if (rec !== undefined) rec.state = 'suspended'
    return Promise.resolve()
  })
  const restart = vi.fn().mockResolvedValue(undefined)
  const leases: { environmentId: string; state: string; holder: { kind: string } }[] = []
  const listLeases = (id: EnvironmentId) => leases.filter(item => item.environmentId === id)
  const destroy = vi.fn().mockImplementation((id: EnvironmentId) => {
    const rec = records.find(item => item.id === id)
    if (rec !== undefined) rec.state = 'destroyed'
    guiRunning.delete(id)
    return Promise.resolve()
  })
  const ensureGui = vi.fn().mockImplementation((id: EnvironmentId) => {
    guiRunning.add(id)
    return Promise.resolve({ services: ['display', 'vnc'] })
  })
  const stopGui = vi.fn().mockImplementation((id: EnvironmentId) => {
    guiRunning.delete(id)
    return Promise.resolve()
  })

  ctx.provide('environments' as never, {
    list: () => records,
    get: (id: EnvironmentId) => records.find(item => item.id === id),
    setIdleSuspendDefault,
    updateRecord,
    listProviders: () => options.localRuntimeAvailable === false ? ['host', 'ssh'] : ['host', 'docker', 'ssh'],
    guiStatus: (id: EnvironmentId) => ({ running: guiRunning.has(id) }),
    resolve: resolveSpec,
    provision,
    lease,
    suspend,
    restart,
    listLeases,
    destroy,
    ensureGui,
    stopGui,
  } as never)

  ctx.provide('environmentBindings' as never, {
    current: () => options.binding === undefined ? undefined : { data: options.binding },
  } as never)

  // Charter sections a member wrote during a test.
  const writtenEnvironments = new Map<string, Record<string, unknown>>()
  const residents: readonly Record<string, unknown>[] = options.residents ?? [
    {
      id: 'res-scout',
      charterRevision: 3,
      charter: {
        name: 'Scout',
        role: 'Research',
        environment: { mode: 'own', profile: 'gui', request: { provider: 'docker', resources: { cpus: 4, memoryMiB: 8192 } } },
      },
    },
    {
      id: 'res-writer',
      charterRevision: 2,
      charter: {
        name: 'Writer',
        role: 'Docs',
        environment: { mode: 'own', profile: 'gui', request: { provider: 'docker', resources: { cpus: 2, memoryMiB: 4096 } } },
      },
    },
    {
      id: 'res-analyst',
      charterRevision: 1,
      charter: { name: 'Analyst', role: 'Data' },
    },
  ]
  const currentResidents = (): readonly Record<string, unknown>[] => residents.map((found) => {
    const written = writtenEnvironments.get(String(found['id']))
    return written === undefined ? found : { ...found, charter: { ...found['charter'] as object, environment: written } }
  })
  ctx.provide('residents' as never, {
    list: currentResidents,
    get: (id: string) => currentResidents().find(r => r['id'] === id),
    amendCharter,
  } as never)

  const localAvailable = options.localRuntimeAvailable ?? true
  const reprobe = vi.fn().mockResolvedValue(undefined)
  const getStatus = vi.fn().mockResolvedValue(options.containerRuntimeStatus ?? {
    localContainer: localAvailable
      ? { available: true, runtime: 'OrbStack', message: 'OrbStack is running.' }
      : { available: false, errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE', message: 'Docker is not installed.' },
    canProvisionLocalContainer: localAvailable,
    hasAlternativeIsolatedProvider: true,
    otherProviders: ['ssh'],
    defaultSizePreset: 'medium',
  })
  const useRegistryMirror = vi.fn()
  ctx.provide('containerRuntime' as never, { getStatus, reprobe, useRegistryMirror } as never)

  const captureThumbnail = vi.fn().mockResolvedValue({
    mimeType: 'image/jpeg',
    data: 'dGh1bWI=',
    width: 152,
    height: 95,
    capturedAt: 1_700_000_000_000,
  })
  ctx.provide('computerEnvironmentThumbnails' as never, {
    capture: captureThumbnail,
  } as never)

  const openScreen = vi.fn().mockResolvedValue({ id: 'screen-1' })
  const configureScreen = vi.fn(() => Promise.resolve())
  const preferences = [{ factId: 'other', key: 'other', statement: 'Keep unrelated rules' }]
  const listPreferences = vi.fn(async () => [...preferences])
  const addPreference = vi.fn(async (statement: string, { key }: { key: string }) => {
    const preference = { factId: 'draft', statement, key }
    preferences.push(preference)
    return preference
  })
  const updatePreference = vi.fn(async (factId: string, statement: string, { key }: { key: string }) => {
    const preference = { factId: 'edited', statement, key }
    preferences.splice(preferences.findIndex(p => p.factId === factId), 1, preference)
    return { preference }
  })
  const removePreference = vi.fn(async (factId: string) => {
    preferences.splice(preferences.findIndex(p => p.factId === factId), 1)
  })
  ctx.provide('screenSession' as never, {
    findBySession: () => undefined,
    list: () => [],
    resolveWithModelCheck: (req: Record<string, unknown>) => Promise.resolve(req),
    open: openScreen,
    configure: configureScreen,
    listPreferences, addPreference, updatePreference, removePreference,
  } as never)

  const clearPartition = vi.fn().mockResolvedValue(undefined)
  let sitePolicy = { mode: 'all' as 'all' | 'allowlist' | 'denylist', allow: [] as string[], deny: [] as string[] }
  const openTab = {
    tabId: 'tab-1',
    url: 'https://github.com/login',
    title: 'Sign in to GitHub',
    inputLocked: false,
    signInState: { active: false, reparentedToDock: false },
  }
  ctx.provide('agentBrowserTabs' as never, {
    inspect: () => openTab,
    open: vi.fn().mockResolvedValue(openTab),
    beginSignInHandoff: vi.fn().mockResolvedValue({ active: true, tabId: 'tab-1', kind: 'password', reparentedToDock: true }),
    completeSignInHandoff: vi.fn().mockResolvedValue({ state: { active: false, tabId: 'tab-1', reparentedToDock: false } }),
    getSitePolicy: () => sitePolicy,
    updateSitePolicy: (next: typeof sitePolicy) => { sitePolicy = next; return next },
    clearPartition,
  } as never)

  const agent = { id: 'session-1', session: { header: { cwd: '/tmp/project' } } } as Agent

  return {
    resolveSpec,
    writeCharterEnvironment: (id: string, environment: Record<string, unknown>) => { writtenEnvironments.set(id, environment) },
    ctx,
    agent,
    records,
    config,
    saveSettings,
    setIdleSuspendDefault,
    updateRecord,
    useRegistryMirror,
    configureScreen,
    amendCharter,
    provision,
    lease,
    suspend,
    restart,
    leases,
    destroy,
    ensureGui,
    stopGui,
    captureThumbnail,
    openScreen,
    preferences, listPreferences, addPreference, updatePreference, removePreference,
    clearPartition,
    reprobe,
    getStatus,
  }
}

describe('DK-2 / DK-3 / CU-11 host desk lifecycle and settings coordinators', () => {
  it('lists desks, captures 152x95 thumbnails only for running GUI VMs, and never wakes sleeping VMs', async () => {
    const h = createHostHarness()
    Object.assign(h.ctx.environmentBindings, { current: () => ({ data: { isolation: 'same-world' } }) })
    const coordinator = new DeskCoordinator(h.ctx, Config({ allowHostBrowser: true }), systemClock)
    const signal = new AbortController().signal

    const snapshot = await coordinator.listDesks(h.agent, signal)
    expect(snapshot.desks.map(d => d.id)).toEqual(['tab', 'mine', 'vm:res-scout', 'vm:res-writer'])
    expect(snapshot.desks.find(d => d.id === 'tab')?.runState).toBe('idle')
    expect(snapshot.agentsWithoutComputer).toEqual([{ residentId: 'res-analyst', name: 'Analyst', role: 'Data' }])
    expect(snapshot.containerRuntime.available).toBe(true)
    expect(snapshot.thumbnailWidth).toBe(152)
    expect(snapshot.thumbnailHeight).toBe(95)
    expect(snapshot.thumbnailIntervalMs).toBe(2000)

    const thumbs = await coordinator.captureDeskThumbnails(h.agent, ['vm:res-scout', 'vm:res-writer', 'vm:res-scout'], signal)
    expect(h.getStatus).toHaveBeenCalledOnce()
    expect(h.captureThumbnail).toHaveBeenCalledTimes(1)
    expect(h.captureThumbnail).toHaveBeenCalledWith('env-scout-1', '/workspace', signal, {
      width: 152,
      height: 95,
      format: 'jpeg',
      quality: 70,
    })
    expect(thumbs.frames['vm:res-scout']).toMatchObject({ width: 152, height: 95, data: 'dGh1bWI=' })
    expect(thumbs.frames['vm:res-writer']).toBeUndefined()
    expect(h.lease).not.toHaveBeenCalled()

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('avoids host encoding during list and VM polling and never shares cached host images across sessions', async () => {
    const h = createHostHarness()
    const signal = new AbortController().signal
    let isolation = 'same-world'
    Object.assign(h.ctx.environmentBindings, { current: () => ({ data: { isolation, owner: { kind: 'session', id: h.agent.id } } }) })
    const hostScreen = {
      checkPermissions: vi.fn().mockResolvedValue({ screenRecording: true }),
      listDisplays: vi.fn().mockResolvedValue([{ id: 'main', primary: true, bounds: { width: 800, height: 600 } }]),
      cropLatestFrame: vi.fn().mockResolvedValue({ mimeType: 'image/jpeg', dataBase64: 'AA==', pixelWidth: 800, pixelHeight: 600 }),
    }
    h.ctx.provide('hostScreen' as never, hostScreen as never)
    const coordinator = new DeskCoordinator(h.ctx, Config({ allowHostDesktop: true }), systemClock)
    await coordinator.listDesks(h.agent, signal)
    await coordinator.captureDeskThumbnails(h.agent, ['vm:res-scout'], signal)
    expect(hostScreen.cropLatestFrame).not.toHaveBeenCalled()
    expect(hostScreen.checkPermissions).toHaveBeenCalledOnce()
    const batch = await coordinator.captureDeskThumbnails(h.agent, ['mine', 'mine'], signal)
    expect(hostScreen.cropLatestFrame).toHaveBeenCalledOnce()
    expect(batch.frames['mine']?.data).toBe('AA==')
    const other = { ...h.agent, id: 'another' } as Agent
    expect((await coordinator.listDesks(other, signal)).desks.find(desk => desk.id === 'mine')?.thumbnail).toBeUndefined()
    isolation = 'container'
    expect((await coordinator.captureDeskThumbnails(h.agent, ['mine'], signal)).frames).toEqual({})
    expect(hostScreen.cropLatestFrame).toHaveBeenCalledOnce()
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('refuses local-docker Give a computer when container runtime is missing (no silent host fallback)', async () => {
    const h = createHostHarness({ localRuntimeAvailable: false })
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const signal = new AbortController().signal

    await expect(
      coordinator.executeLifecycle(h.agent, {
        action: 'give',
        residentId: 'res-analyst',
        sizePreset: 'medium',
        source: 'local-docker',
      }, signal),
    ).rejects.toSatisfy((error: unknown) =>
      error instanceof EnvironmentViewError && error.code === 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(h.provision).not.toHaveBeenCalled()

    // The charter does not yet name a computer for this agent, so nothing is created and nothing is amended.
    await expect(coordinator.executeLifecycle(h.agent, {
      action: 'give', residentId: 'res-analyst', sizePreset: 'large', source: 'remote-ssh',
    }, signal)).rejects.toSatisfy((error: unknown) =>
      error instanceof EnvironmentViewError && error.code === 'ENVIRONMENT_NOT_IN_CHARTER')
    expect(h.provision).not.toHaveBeenCalled()

    // After the member wrote it, Remote SSH succeeds even without local Docker.
    h.writeCharterEnvironment('res-analyst', {
      mode: 'own', profile: 'gui', request: { provider: 'ssh', resources: { cpus: 8, memoryMiB: 16384 }, image: sshImageRef('studio-01') },
    })
    await coordinator.executeLifecycle(h.agent, {
      action: 'give',
      residentId: 'res-analyst',
      sizePreset: 'large',
      source: 'remote-ssh',
    }, signal)
    expect(h.amendCharter).not.toHaveBeenCalled()
    expect(h.resolveSpec).toHaveBeenCalledWith(
      { provider: 'ssh', desktopProfile: 'gui', resources: { cpus: 8, memoryMiB: 16384 }, image: sshImageRef('studio-01') }, signal)
    expect(h.provision).toHaveBeenCalledTimes(1)

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('resets a remote computer on the same SSH host with its size, and keeps it when the new one is refused', async () => {
    const h = createHostHarness()
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const signal = new AbortController().signal
    const image = sshImageRef('studio-01')
    const resources = { cpus: 8, memoryMiB: 16384 }
    const remote = await h.provision({ provider: 'ssh' }, { kind: 'resident', id: 'res-analyst' }) as { id: string }
    Object.assign(remote, { image, resources })
    const reset = { action: 'reset', environmentId: remote.id, confirmed: true } as const

    h.resolveSpec.mockRejectedValueOnce(new Error('host is not configured'))
    await expect(coordinator.executeLifecycle(h.agent, reset, signal)).rejects.toThrow('host is not configured')
    expect(h.destroy).not.toHaveBeenCalled()

    await coordinator.executeLifecycle(h.agent, reset, signal)
    expect(h.resolveSpec).toHaveBeenLastCalledWith({ provider: 'ssh', desktopProfile: 'gui', resources, image }, signal)
    expect(h.destroy).toHaveBeenCalledTimes(1)
    expect(h.provision).toHaveBeenCalledTimes(2)
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('opens the live desktop when a prior race left an older stopped record for the same resident', async () => {
    const h = createHostHarness()
    const running = h.records[0]!
    h.records.unshift({ ...running, id: brandString<EnvironmentId>('old'), state: 'stopped' })
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const snapshot = await coordinator.executeLifecycle(h.agent, {
      action: 'give', residentId: 'res-scout', sizePreset: 'medium', source: 'local-docker',
    }, new AbortController().signal)
    expect(h.provision).not.toHaveBeenCalled()
    expect(h.ensureGui).toHaveBeenCalledWith(running.id, expect.any(AbortSignal))
    expect(snapshot.desks.find(item => item.residentId === 'res-scout')).toMatchObject({ environmentId: running.id })
    expect(snapshot.desks.some(item => item.environmentId === 'old')).toBe(false)
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const status = await settings.snapshot(h.agent, new AbortController().signal)
    expect(status.agentsComputers.agents[0]).toMatchObject({ environmentId: running.id, status: 'running' })
    expect(h.destroy).not.toHaveBeenCalled()
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('lists the apps agents may control and takes one back from the provider entry', async () => {
    const h = createHostHarness({})
    const editor = { id: 'b'.repeat(64), name: 'Editor', executablePath: 'C:\\Program Files\\Editor\\editor.exe', grantedAt: 1000 }
    const notes = { id: 'a'.repeat(64), name: 'Notes', executablePath: '/usr/bin/notes' }
    let allowedApps = [notes, editor]
    const mutate = vi.fn(async (_ns: string, ops: readonly { value: typeof allowedApps }[], _revision: number) => {
      allowedApps = ops[0]!.value
    })
    const service = (h.ctx as { get: (name: string) => unknown }).get('settings') as object
    Object.assign(service, {
      describe: () => [{ ns: 'cua', revision: 4, value: { allowedApps } }, { ns: 'other', revision: 1, value: {} }],
      mutate,
    })
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    expect((await settings.snapshot(h.agent, signal)).allowedApps).toEqual([editor, notes])
    const after = await settings.update(h.agent, { removeAllowedApp: editor.id }, signal)
    expect(mutate).toHaveBeenCalledWith('cua', [{ op: 'set', path: ['allowedApps'], value: [notes] }], 4)
    expect(after.allowedApps).toEqual([notes])
    await h.ctx.fiber.dispose()
  })

  it('lets only the owner of this computer take an application decision back', () => {
    const caller = (kind: string): never => ({ peer: { principal: { kind } } }) as never
    const patch = { removeAllowedApp: 'a'.repeat(64) }
    expect(() => { assertMayChangeAllowedApps(patch, caller('member')) }).toThrow('Only the owner')
    expect(() => { assertMayChangeAllowedApps(patch, caller('owner')) }).not.toThrow()
    expect(() => { assertMayChangeAllowedApps(patch, undefined) }).not.toThrow()
    expect(() => { assertMayChangeAllowedApps({}, caller('member')) }).not.toThrow()
  })

  it('shows no permission rows for a Windows screen and says why it is not usable', async () => {
    const h = createHostHarness({})
    h.ctx.provide('hostScreen' as never, {
      driverCapabilities: { platform: 'windows' },
      checkPermissions: async () => ({
        screenRecording: false, accessibility: false, listenEvent: false, sessionLocked: true,
        problem: { code: 'SCREEN_LOCKED', stopsCapture: true },
      }),
      listDisplays: async () => [],
      cropLatestFrame: async () => { throw new Error('unused') },
    } as never)
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const { fullScreen } = await settings.snapshot(h.agent, new AbortController().signal)
    expect(fullScreen).toMatchObject({ permissions: [], screenState: 'HOST_SCREEN_LOCKED' })
    expect(fullScreen.grantHolder).toBeUndefined()
    await h.ctx.fiber.dispose()
  })

  it('joins repeated first-use requests while the packaged engine is offline', async () => {
    const h = createHostHarness({ containerRuntimeStatus: {
      localContainer: { status: 'unavailable' }, canProvisionLocalContainer: false, canBootstrapLocalContainer: true,
      hasAlternativeIsolatedProvider: false, otherProviders: [], defaultSizePreset: 'medium',
    } })
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    h.writeCharterEnvironment('res-analyst', { mode: 'own', profile: 'gui', request: { provider: 'docker' } })
    const give = () => coordinator.executeLifecycle(h.agent, {
      action: 'give', residentId: 'res-analyst', sizePreset: 'small', source: 'local-docker',
    }, new AbortController().signal)
    h.ensureGui.mockRejectedValueOnce(new Error('desktop starting failed'))
    const attempts = await Promise.allSettled([give(), give()])
    expect(attempts.map(result => result.status)).toEqual(['rejected', 'rejected'])
    await give()
    expect(h.ensureGui).toHaveBeenCalledTimes(2)
    expect(h.provision).toHaveBeenCalledTimes(1)
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('creates a computer with the provider alone, and creates nothing when the one to reset or remove is gone', async () => {
    const h = createHostHarness()
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const signal = new AbortController().signal
    h.writeCharterEnvironment('res-analyst', { mode: 'own', profile: 'gui', request: { provider: 'docker' } })
    await coordinator.executeLifecycle(h.agent, {
      action: 'give', residentId: 'res-analyst', sizePreset: 'small', source: 'local-docker',
    }, signal)
    expect(h.resolveSpec).toHaveBeenLastCalledWith({
      provider: 'docker', profile: 'isolated', desktopProfile: 'gui',
      volumes: [
        { name: 'workspace', scope: 'owner', mountPath: '/workspace', readOnly: false },
        { name: 'chromium-profile', scope: 'owner', mountPath: '/workspace/.chromium-profile', readOnly: false },
      ],
    }, expect.any(AbortSignal))

    h.provision.mockClear()
    await coordinator.executeLifecycle(h.agent, { action: 'reset', environmentId: 'env-gone', confirmed: true }, signal)
    expect(h.provision).not.toHaveBeenCalled()
    await coordinator.executeLifecycle(h.agent, { action: 'remove', environmentId: 'env-writer-1', confirmed: true }, signal)
    expect(h.destroy).toHaveBeenLastCalledWith('env-writer-1', { kind: 'human', id: 'session-1' }, { keepVolumes: false }, signal)
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('stores the VPN permission only through the member action', async () => {
    const h = createHostHarness({})
    const setVpnConsent = vi.fn(async () => {})
    const get = h.ctx.get.bind(h.ctx)
    vi.spyOn(h.ctx, 'get').mockImplementation((name: string): unknown => name === 'egress'
      ? { setVpnConsent, networkStatus: async () => ({ route: 'vpn', vpnConsent: true }) }
      : get(name))
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const listed = await coordinator.executeLifecycle(h.agent, { action: 'vpn-access', allowed: true }, new AbortController().signal)
    expect(setVpnConsent).toHaveBeenCalledWith(true)
    expect(listed.containerRuntime.network).toEqual({ route: 'vpn', vpnConsent: true })
  })

  it('saves the registry mirror a new computer names, and reports a charter refusal as invalid input', async () => {
    const h = createHostHarness()
    provideRequestContext(h.ctx)
    const controller = new EnvironmentViewController(h.ctx, h.config)
    const signal = new AbortController().signal
    const give = { action: 'give', residentId: 'res-analyst', sizePreset: 'small', source: 'local-docker' } as const
    await expect(controller.deskLifecycle(h.agent, { ...give, registryMirror: ' mirror.example.com ' }, signal))
      .rejects.toMatchObject({ code: 'environmentView/invalid-input' })
    expect(h.config.computerUse.get().registryMirror).toBe('mirror.example.com')
    await expect(controller.deskLifecycle(h.agent, {
      action: 'remove', residentId: 'res-writer', environmentId: 'env-writer-1', confirmed: true,
    }, signal)).rejects.toMatchObject({ code: 'environmentView/invalid-input' })
    await h.ctx.fiber.dispose()
  })

  it('shows each Agent computer in the size its charter asks for, and keeps one whose idle time cannot change', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    const registry = h.ctx.get('residents' as string) as { list(): { id: string; charter: { environment?: object } }[] }
    const scout = registry.list().find(resident => resident.id === 'res-scout')!
    const sized = async (cpus: number | undefined): Promise<unknown> => {
      scout.charter.environment = {
        mode: 'own', profile: 'gui', request: { provider: 'docker', ...(cpus === undefined ? {} : { resources: { cpus, memoryMiB: 4096 } }) },
      }
      const snapshot = await settings.snapshot(h.agent, signal)
      return snapshot.agentsComputers.agents.find(agent => agent.residentId === 'res-scout')?.sizePreset
    }
    expect([await sized(undefined), await sized(2), await sized(4), await sized(8)]).toEqual(['medium', 'small', 'medium', 'large'])

    const warn = vi.spyOn(h.ctx.logger, 'warn')
    h.updateRecord.mockRejectedValueOnce(new Error('changed meanwhile'))
    await settings.update(h.agent, { agentsComputers: { idleSleep: '1h' } }, signal)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('keeps its earlier idle time'), expect.any(Error))
    await h.ctx.fiber.dispose()
  })

  it('keeps the site mode and lists a change of blocked sites does not name, and clears a shortcut conflict', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    await settings.update(h.agent, { browser: { sitePolicyMode: 'listed-only', allowedOrigins: ['docs.rs'] } }, signal)
    const after = await settings.update(h.agent, { browser: { blockedOrigins: ['ads.example'] } }, signal)
    expect(after.browser).toMatchObject({ sitePolicyMode: 'listed-only', allowedOrigins: ['docs.rs'], blockedOrigins: ['ads.example'] })

    const bus = h.ctx.root as Context & { emit(name: string, payload: unknown): void }
    const accelerator = after.fullScreen.shortcut
    bus.emit('screen/shortcut-status', { accelerator, conflict: true, reason: 'taken by another app' })
    expect((await settings.snapshot(h.agent, signal)).fullScreen.shortcutConflict).toBe('taken by another app')
    bus.emit('screen/shortcut-status', { accelerator, conflict: false })
    expect((await settings.snapshot(h.agent, signal)).fullScreen.shortcutConflict).toBeUndefined()
    await h.ctx.fiber.dispose()
  })

  it.each([
    ['already in that mode', 'builtin-tab', ['builtin-tab'], 0],
    ['able to take it', 'external-browser', ['builtin-tab', 'external-browser'], 1],
    ['without that mode', 'external-browser', ['external-browser'], 0],
  ] as const)('applies the saved browser mode to a Host %s only when it must', async (_name, mode, modes, calls) => {
    const h = createHostHarness({ computerUse: { browserMode: 'builtin-tab' } as ComputerUseChoices })
    const setHostBrowserMode = vi.fn()
    h.ctx.provide('browserEnvironment' as never, {
      hostBrowserMode: () => mode, hostBrowserModes: () => modes, setHostBrowserMode,
    } as never)
    new ComputerUseSettingsCoordinator(h.ctx, h.config)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(setHostBrowserMode.mock.calls.length > 0).toBe(calls > 0)
    await h.ctx.fiber.dispose()
  })

  it('executes Wake, Sleep, Restart, Reset, Remove, and Expand full-screen actions cleanly', async () => {
    const h = createHostHarness()
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const signal = new AbortController().signal

    await coordinator.executeLifecycle(h.agent, { action: 'wake', environmentId: 'env-writer-1' }, signal)
    expect(h.lease).toHaveBeenCalledTimes(1)
    expect(h.ensureGui).toHaveBeenCalledWith('env-writer-1', signal)

    await coordinator.executeLifecycle(h.agent, { action: 'sleep', environmentId: 'env-scout-1' }, signal)
    expect(h.stopGui).toHaveBeenCalledWith('env-scout-1')
    expect(h.suspend).toHaveBeenCalledTimes(1)

    await coordinator.executeLifecycle(h.agent, { action: 'restart', environmentId: 'env-scout-1' }, signal)
    expect(h.ensureGui).toHaveBeenCalledWith('env-scout-1', signal)
    // A restart keeps the leases of the computer, so it never suspends it.
    expect(h.restart).toHaveBeenCalledWith('env-scout-1', { signal })
    expect(h.suspend).toHaveBeenCalledTimes(1)

    await coordinator.executeLifecycle(h.agent, { action: 'reset', environmentId: 'env-scout-1', confirmed: true }, signal)
    expect(h.destroy).toHaveBeenCalledWith('env-scout-1', { kind: 'human', id: 'session-1' }, { keepVolumes: false }, signal)
    expect(h.provision).toHaveBeenCalledTimes(1)

    const remove = { action: 'remove', residentId: 'res-writer', environmentId: 'env-writer-1', confirmed: true } as const
    await expect(coordinator.executeLifecycle(h.agent, remove, signal)).rejects.toSatisfy((error: unknown) =>
      error instanceof EnvironmentViewError && error.code === 'ENVIRONMENT_STILL_IN_CHARTER')
    expect(h.destroy).toHaveBeenCalledTimes(1)
    h.writeCharterEnvironment('res-writer', { mode: 'host' })
    await coordinator.executeLifecycle(h.agent, remove, signal)
    expect(h.destroy).toHaveBeenCalledTimes(2)
    expect(h.amendCharter).not.toHaveBeenCalled()

    const fullScreen = await coordinator.openFullScreen(h.agent, signal)
    expect(fullScreen).toEqual({ opened: true, screenSessionId: 'screen-1', state: 'ready' })
    expect(h.openScreen).toHaveBeenCalledTimes(1)

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('refuses to put a computer that a conversation is using to sleep, and leaves its screen running', async () => {
    const h = createHostHarness()
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    h.leases.push({ environmentId: 'env-scout-1', state: 'active', holder: { kind: 'resident' } })

    const sleep = { action: 'sleep', environmentId: 'env-scout-1' } as const
    await expect(coordinator.executeLifecycle(h.agent, sleep, new AbortController().signal)).rejects.toMatchObject({
      code: 'ENVIRONMENT_IN_USE',
    })
    expect(h.stopGui).not.toHaveBeenCalled()
    expect(h.suspend).not.toHaveBeenCalled()

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('does not list a record that a removed SSH host left behind', async () => {
    const h = createHostHarness()
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    h.records.push({ ...h.records[0], id: 'env-gone', provider: 'ssh', image: `ssh/gone@sha256:${'0'.repeat(64)}`, state: 'running', owner: { kind: 'project', id: 'p' } } as never)
    const listed = async () => (await coordinator.listDesks(h.agent, new AbortController().signal)).desks.map(desk => desk.environmentId)
    expect(await listed()).toContain('env-gone')
    h.ctx.provide('sshProfiles' as never, { isRemovedHost: (alias: string) => alias === 'gone' } as never)
    expect(await listed()).not.toContain('env-gone')

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('reads and updates Computer Use settings across Browser, Full screen, and Agents computers', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal

    const initial = await settings.snapshot(h.agent, signal)
    expect(initial.browser.mode).toBe('builtin-tab')
    expect(initial.fullScreen.shortcut).toBe('Control+Alt+Space')
    expect(initial.fullScreen.voiceMode).toBe('local')
    expect(initial.agentsComputers.defaultSizePreset).toBe('medium')
    expect(initial.agentsComputers.agents).toHaveLength(3)

    const updated = await settings.update(h.agent, {
      browser: { sitePolicyMode: 'listed-only', allowedOrigins: ['github.com', 'docs.rs'], blockedOrigins: ['ads.example'] },
      fullScreen: { speed: 'deliberate', preferencesText: 'Always ask before submitting forms.' },
      agentsComputers: { defaultSizePreset: 'large', defaultSource: 'remote-ssh', idleSleep: '1h', registryMirror: 'https://mirror.example.com' },
    }, signal)

    expect(updated.browser.sitePolicyMode).toBe('listed-only')
    expect(updated.browser.allowedOrigins).toEqual(['github.com', 'docs.rs'])
    expect(updated.fullScreen.speed).toBe('deliberate')
    expect(updated.fullScreen.preferencesText).toBe('Always ask before submitting forms.')
    expect(h.addPreference).toHaveBeenCalledWith('Always ask before submitting forms.', { key: 'computer-use-settings' })
    expect(updated.agentsComputers.defaultSizePreset).toBe('large')
    expect(updated.agentsComputers.defaultSource).toBe('remote-ssh')
    expect(updated.agentsComputers.idleSleep).toBe('1h')
    expect(updated.agentsComputers.registryMirror).toBe('https://mirror.example.com')

    await settings.clearBrowserPartition('res-scout', signal)
    expect(h.clearPartition).toHaveBeenCalledWith('res-scout')

    await h.ctx.fiber.dispose()
  })

  it('saves each choice in the profile entry and hands it to the service that carries it out', async () => {
    const h = createHostHarness()
    const signal = new AbortController().signal
    const shortcuts: unknown[] = []
    ;(h.ctx.root as Context & { on(name: string, listener: (payload: unknown) => void): () => void })
      .on('screen/shortcut-configure', (payload) => { shortcuts.push(payload) })
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    expect(shortcuts).toEqual([{ accelerator: 'Control+Alt+Space', enabled: true }])

    await settings.update(h.agent, {
      browser: { sitePolicyMode: 'listed-only', allowedOrigins: [' docs.rs ', 'docs.rs', 'two words'] },
      fullScreen: { enabled: false, speed: 'fast', shortcut: ' Control+Alt+K ' },
      agentsComputers: { registryMirror: ' mirror.example.com ', idleSleep: 'never' },
    }, signal)

    expect(h.saveSettings).toHaveBeenCalledOnce()
    expect(h.saveSettings).toHaveBeenCalledWith('client-ui-environment-view', { computerUse: {
      sitePolicyMode: 'listed-only', allowedOrigins: ['docs.rs'], blockedOrigins: [],
      fullScreenEnabled: false, speed: 'fast', shortcut: 'Control+Alt+K',
      registryMirror: 'mirror.example.com', idleSleep: 'never',
    } })
    expect(h.configureScreen).toHaveBeenLastCalledWith({ enabled: false, speed: 'fast' })
    expect(h.useRegistryMirror).toHaveBeenLastCalledWith('mirror.example.com')
    expect(shortcuts.at(-1)).toEqual({ accelerator: 'Control+Alt+K', enabled: false })
    expect(settings.sitePolicy()).toEqual({ mode: 'listed-only', allowed: ['docs.rs'], blocked: [] })
    // "Never" is 24 days; the two computers that exist take it as well.
    expect(h.setIdleSuspendDefault).toHaveBeenLastCalledWith(34_560)
    expect(h.updateRecord.mock.calls.map(([id, , patch]) => [id, patch])).toEqual([
      ['env-scout-1', { idleSuspendMinutes: 34_560 }], ['env-writer-1', { idleSuspendMinutes: 34_560 }],
    ])
    await h.ctx.fiber.dispose()
  })

  it('applies the saved choices when the Host starts again and offers them for a new computer', async () => {
    const h = createHostHarness({ computerUse: {
      allowedOrigins: [], blockedOrigins: ['ads.example'], fullScreenEnabled: false, shortcut: 'Control+Alt+K', speed: 'deliberate',
      defaultSizePreset: 'large', defaultSource: 'remote-ssh', registryMirror: 'mirror.example.com', idleSleep: '1h',
    } })
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    await vi.waitFor(() => { expect(h.configureScreen).toHaveBeenCalledWith({ enabled: false, speed: 'deliberate' }) })
    expect(h.useRegistryMirror).toHaveBeenCalledWith('mirror.example.com')
    expect(h.setIdleSuspendDefault).toHaveBeenCalledWith(60)
    expect(settings.sitePolicy()).toEqual({ mode: 'any', allowed: [], blocked: ['ads.example'] })
    expect(await settings.snapshot(h.agent, signal)).toMatchObject({
      fullScreen: { enabled: false, shortcut: 'Control+Alt+K', speed: 'deliberate' },
      agentsComputers: { defaultSizePreset: 'large', defaultSource: 'remote-ssh', registryMirror: 'mirror.example.com', idleSleep: '1h' },
    })
    const desks = new DeskCoordinator(h.ctx, h.config, systemClock)
    expect((await desks.listDesks(h.agent, signal)).newComputer)
      .toEqual({ sizePreset: 'large', source: 'remote-ssh', registryMirror: 'mirror.example.com' })
    desks.dispose()

    // The Desktop shell attaches later and learns the shortcut; a conflict of another accelerator is not this one's.
    const root = h.ctx.root as Context & {
      on(name: string, listener: (payload: unknown) => void): () => void
      emit(name: string, payload: unknown): void
    }
    const shortcuts = vi.fn()
    root.on('screen/shortcut-configure', shortcuts)
    root.emit('screen/shell-attached', {})
    expect(shortcuts).toHaveBeenCalledWith({ accelerator: 'Control+Alt+K', enabled: false })
    root.emit('screen/shortcut-status', { accelerator: 'Control+Alt+Space', registered: false, conflict: true, reason: 'taken' })
    expect((await settings.snapshot(h.agent, signal)).fullScreen.shortcutConflict).toBeUndefined()
    root.emit('screen/shortcut-status', { accelerator: 'Control+Alt+K', registered: false, conflict: true, reason: 'taken' })
    expect((await settings.snapshot(h.agent, signal)).fullScreen).toMatchObject({ shortcut: 'Control+Alt+K', shortcutConflict: 'taken' })
    await h.ctx.fiber.dispose()
  })

  it('saves nothing when a service refuses a choice, and restores it when saving fails', async () => {
    const h = createHostHarness()
    const signal = new AbortController().signal
    let mode = 'external-browser'
    let modes = ['external-browser']
    h.ctx.provide('browserEnvironment' as never, {
      hostBrowserMode: () => mode,
      hostBrowserModes: () => modes,
      setHostBrowserMode: (next: string) => {
        if (!modes.includes(next)) throw new Error('The built-in browser requires the Desktop Agent tab service.')
        mode = next
      },
    } as never)
    const reconnected = vi.fn()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config, reconnected)
    expect((await settings.snapshot(h.agent, signal)).browser).toMatchObject({ mode: 'external-browser', modes: ['external-browser'] })
    await expect(settings.update(h.agent, { browser: { mode: 'builtin-tab' } }, signal)).rejects.toThrow('Desktop Agent tab')
    h.useRegistryMirror.mockImplementationOnce(() => { throw new Error('not a registry') })
    await expect(settings.update(h.agent, { agentsComputers: { registryMirror: 'no registry' } }, signal)).rejects.toThrow('not a registry')
    expect(h.saveSettings).not.toHaveBeenCalled()

    modes = ['builtin-tab', 'external-browser']
    h.saveSettings.mockRejectedValueOnce(new Error('disk full'))
    await expect(settings.update(h.agent, {
      browser: { mode: 'builtin-tab' }, agentsComputers: { registryMirror: 'mirror.example.com' },
    }, signal)).rejects.toThrow('disk full')
    expect(mode).toBe('external-browser')
    expect(h.useRegistryMirror).toHaveBeenLastCalledWith('')
    expect(reconnected).not.toHaveBeenCalled()

    await settings.update(h.agent, { browser: { mode: 'builtin-tab' } }, signal)
    expect(mode).toBe('builtin-tab')
    expect(h.config.computerUse.get().browserMode).toBe('builtin-tab')
    expect(reconnected).toHaveBeenCalledOnce()
    await h.ctx.fiber.dispose()
  })

  it('refuses to change a choice it cannot save', async () => {
    const h = createHostHarness()
    Object.defineProperty(h.ctx.fiber, 'entry', { configurable: true, value: undefined })
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    await expect(settings.update(h.agent, { fullScreen: { speed: 'fast' } }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'VIEW_SURFACE_UNAVAILABLE' })
    expect(h.config.computerUse.get().speed).toBe('balanced')
    await h.ctx.fiber.dispose()
  })

  it('uses the selected streaming provider readiness and never infers microphone access from input monitoring', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    h.ctx.provide('hostScreen' as never, {
      checkPermissions: async () => ({ screenRecording: true, accessibility: false, listenEvent: true }),
      listDisplays: vi.fn(),
      cropLatestFrame: vi.fn(),
    } as never)
    const absent = await settings.snapshot(h.agent, signal)
    expect(absent.fullScreen.permissions).toEqual([
      { id: 'screen-recording', required: true, granted: true, status: 'granted' },
      { id: 'accessibility', required: true, granted: false, status: 'missing' },
    ])
    expect(absent.fullScreen).toMatchObject({ voiceModelLabel: '', voiceModelStatus: 'unavailable' })
    let phase = 'standby'
    let providerId = 'selected'
    const configure = vi.fn(async (patch: { providerId: string }) => { providerId = patch.providerId })
    h.ctx.provide('speechToText' as never, {
      configure,
      snapshot: () => ({
        providers: [
          { id: 'dictation', name: 'Dictation', location: 'host-local', streaming: false, preparation: { phase: 'ready' } },
          { id: 'other', name: 'Other local', location: 'host-local', languages: ['zh'], streaming: true, preparation: { phase: 'ready' } },
          { id: 'selected', name: 'Selected local', location: 'host-local', languages: ['zh'], streaming: true, preparation: { phase } },
          { id: 'cloud', name: 'Cloud', location: 'cloud', languages: ['zh'], streaming: true, preparation: { phase: 'ready' } },
        ],
        selection: { providerId, language: 'zh' },
      }),
    } as never)
    for (const [observed, expected] of [
      ['standby', 'standby'], ['loading', 'preparing'], ['failed', 'unavailable'],
      ['unprepared', 'not-installed'], ['downloading', 'downloading'], ['ready', 'ready'],
    ] as const) {
      phase = observed
      expect((await settings.snapshot(h.agent, signal)).fullScreen)
        .toMatchObject({ voiceModelLabel: 'Selected local', voiceModelStatus: expected })
    }
    expect(configure).not.toHaveBeenCalled()
    await settings.update(h.agent, { fullScreen: { voiceMode: 'local' } }, signal)
    expect(configure).not.toHaveBeenCalled()
    const cloud = await settings.update(h.agent, { fullScreen: { voiceMode: 'cloud' } }, signal)
    expect(configure).toHaveBeenCalledWith({ providerId: 'cloud' })
    expect(cloud.fullScreen).toMatchObject({ voiceMode: 'cloud', voiceModelLabel: 'Cloud', voiceModelStatus: 'selected' })
    const reopened = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    expect((await reopened.snapshot(h.agent, signal)).fullScreen.voiceMode).toBe('cloud')
    configure.mockResolvedValueOnce(undefined)
    await expect(settings.update(h.agent, { fullScreen: { voiceMode: 'local' } }, signal)).rejects.toThrow('could not be confirmed')
    expect((await settings.snapshot(h.agent, signal)).fullScreen.voiceMode).toBe('cloud')
    await settings.update(h.agent, { fullScreen: { voiceMode: 'local' } }, signal)
    expect(configure).toHaveBeenLastCalledWith({ providerId: 'other' })
    expect((await reopened.snapshot(h.agent, signal)).fullScreen.voiceMode).toBe('local')
    await h.ctx.fiber.dispose()
  })

  it('rejects cloud mode without a matching streaming language and keeps the default provider', async () => {
    const h = createHostHarness()
    const configure = vi.fn()
    h.ctx.provide('speechToText' as never, {
      configure,
      snapshot: () => ({
        providers: [
          { id: 'local', name: 'Local', location: 'host-local', languages: ['zh'], streaming: true, preparation: { phase: 'ready' } },
          { id: 'cloud', name: 'Cloud', location: 'cloud', languages: ['en'], streaming: true, preparation: { phase: 'ready' } },
        ],
        selection: { providerId: 'local', language: 'zh' },
      }),
    } as never)
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    await expect(settings.update(h.agent, { fullScreen: { voiceMode: 'cloud' } }, signal)).rejects.toThrow('mode and language')
    expect((await settings.snapshot(h.agent, signal)).fullScreen).toMatchObject({ voiceModes: ['local'], voiceMode: 'local' })
    expect(configure).not.toHaveBeenCalled()
    await h.ctx.fiber.dispose()
  })

  it('names the desk of the resident a Session is bound to when the registry has no record of the computer', async () => {
    const h = createHostHarness({
      binding: { environmentId: 'env-unlisted', isolation: 'container', owner: { kind: 'resident', id: 'res-writer' } },
    })
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const { desks } = await coordinator.listDesks(h.agent, new AbortController().signal)
    expect(desks.find(desk => desk.activeSessionId === h.agent.id)).toMatchObject({ id: 'vm:res-writer', agentName: 'Writer' })
    expect(desks.find(desk => desk.id === 'vm:res-scout')?.activeSessionId).toBeUndefined()
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('selects the first active resident environment and skips destroyed and session-owned records', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const original = h.records[0]!
    h.records.unshift(
      { ...original, id: brandString<EnvironmentId>('destroyed'), state: 'destroyed' },
      { ...original, id: brandString<EnvironmentId>('session'), owner: { kind: 'session', id: 'res-scout' } },
    )
    h.records.push({ ...original, id: brandString<EnvironmentId>('later'), state: 'failed' })
    const snapshot = await settings.snapshot(h.agent, new AbortController().signal)
    expect(snapshot.agentsComputers.agents[0]).toMatchObject({ environmentId: original.id, status: 'running' })
    await h.ctx.fiber.dispose()
  })

  it('saves only its preference slot, serializes edits, reloads and keeps failures visible', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    await Promise.all([settings.savePreferences(' Original ', signal), settings.savePreferences(' Revised ', signal)])
    expect(h.addPreference).toHaveBeenCalledTimes(1)
    expect(h.updatePreference).toHaveBeenCalledWith('draft', 'Revised', { key: 'computer-use-settings' })
    const reloaded = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    expect((await reloaded.snapshot(h.agent, signal)).fullScreen.preferencesText).toBe('Revised')
    h.updatePreference.mockRejectedValueOnce(new Error('Write failed'))
    await expect(reloaded.savePreferences('Fail', signal)).rejects.toThrow('Write failed')
    expect((await reloaded.snapshot(h.agent, signal)).fullScreen.preferencesText).toBe('Revised')
    h.listPreferences.mockRejectedValueOnce(new Error('Read failed'))
    expect((await reloaded.snapshot(h.agent, signal)).fullScreen).toMatchObject({ preferencesUnavailable: true, preferencesText: '' })
    expect(await reloaded.savePreferences('  ', signal)).toBe('')
    expect(h.removePreference).toHaveBeenCalledWith('edited', { key: 'computer-use-settings' })
    expect(h.preferences).toEqual([{ factId: 'other', key: 'other', statement: 'Keep unrelated rules' }])
    await h.ctx.fiber.dispose()
  })

  it('offers wizard-created residents for assignment until a provider is saved', async () => {
    const h = createHostHarness({ residents: ['olive', 'pine'].map(id => ({
      id, name: id, state: 'active', charterRevision: 2,
      charter: { environment: { mode: 'own', profile: 'gui', persistentVolumes: true, autoFallbackToHost: true } },
    })) })
    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal
    const desks = await coordinator.listDesks(h.agent, signal)
    expect(desks.agentsWithoutComputer.map(item => item.residentId)).toEqual(['olive', 'pine'])
    expect((await settings.snapshot(h.agent, signal)).agentsComputers.agents.every(agent => !agent.hasComputer)).toBe(true)
    h.writeCharterEnvironment('olive', { mode: 'own', profile: 'gui', request: { provider: 'docker' } })
    const updated = await coordinator.listDesks(h.agent, signal)
    expect(updated.agentsWithoutComputer.map(item => item.residentId)).toEqual(['pine'])
    expect(updated.desks.find(item => item.residentId === 'olive')).toMatchObject({ provider: 'docker' })
    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('normalizes DK-4 ContainerRuntimeStatusSnapshot runtime objects, top-level resident names, and archived residents', async () => {
    const h = createHostHarness({
      containerRuntimeStatus: {
        localContainer: {
          status: 'available',
          runtime: {
            kind: 'colima',
            displayName: 'Colima',
            socketPath: '/tmp/colima.sock',
            engineVersion: '29.5.2',
            apiVersion: '1.54',
            arch: 'arm64',
            rootless: false,
            securityOptions: [],
            runtimes: ['runc'],
          },
          checked: [],
          sizePresets: [],
          defaultSizePreset: 'medium',
          probedAt: 1_700_000_000_000,
        },
        canProvisionLocalContainer: true,
        hasAlternativeIsolatedProvider: true,
        otherProviders: [
          { kind: 'host', category: 'host', isHost: true },
          { kind: 'ssh', category: 'remote-ssh', isHost: false },
        ],
        defaultSizePreset: 'medium',
      },
      residents: [
        {
          id: '0cad5eda-cb72-42c4-be1f-6153db7726ec',
          name: 'test role A',
          state: 'active',
          charterRevision: 1,
          charter: { environment: { mode: 'own', request: { provider: 'docker' } } },
        },
        {
          id: 'archived-res-1',
          name: 'Retired Agent',
          state: 'archived',
          charterRevision: 1,
          charter: { environment: { mode: 'own' } },
        },
      ],
    })

    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
    const signal = new AbortController().signal

    const desks = await coordinator.listDesks(h.agent, signal)
    expect(desks.containerRuntime.available).toBe(true)
    expect(desks.containerRuntime.runtime).toBe('Colima')
    expect(desks.containerRuntime.errorCode).toBeUndefined()
    expect(desks.containerRuntime.otherProviders).toEqual(['ssh'])
    expect(desks.containerRuntime.message).toBe('Colima is ready.')
    expect(desks.desks.find(d => d.id === 'vm:0cad5eda-cb72-42c4-be1f-6153db7726ec')).toMatchObject({
      agentName: 'test role A',
      label: "test role A's computer",
    })
    expect(desks.desks.some(d => d.residentId === 'archived-res-1')).toBe(false)

    const settingsSnap = await settings.snapshot(h.agent, signal)
    expect(settingsSnap.agentsComputers.containerRuntime.available).toBe(true)
    expect(settingsSnap.agentsComputers.containerRuntime.runtime).toBe('Colima')
    expect(settingsSnap.agentsComputers.agents).toEqual([
      expect.objectContaining({ residentId: '0cad5eda-cb72-42c4-be1f-6153db7726ec', name: 'test role A', hasComputer: true }),
    ])
    expect(settingsSnap.browser.partitions).toEqual([
      expect.objectContaining({ residentId: '0cad5eda-cb72-42c4-be1f-6153db7726ec', name: 'test role A' }),
    ])

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('bounds initial ComputerUseSettingsCoordinator probes so stalled runtime/permission checks settle calmly', async () => {
    vi.useFakeTimers()
    try {
      const h = createHostHarness()
      const stalledRuntime = vi.fn((signal: AbortSignal) => new Promise(() => { void signal }))
      const stalledPerms = vi.fn((signal: AbortSignal) => new Promise(() => { void signal }))
      const runtimeService = (h.ctx as { get(name: string): object }).get('containerRuntime')
      Object.assign(runtimeService, { getStatus: stalledRuntime })
      h.ctx.provide('hostScreen' as never, {
        checkPermissions: stalledPerms,
        listDisplays: vi.fn().mockResolvedValue([]),
        cropLatestFrame: vi.fn().mockResolvedValue(undefined),
      } as never)
      const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
      const pending = settings.snapshot(h.agent, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(2_100)
      const snapshot = await pending
      expect(stalledRuntime).toHaveBeenCalledOnce()
      expect(stalledPerms).toHaveBeenCalledOnce()
      expect(stalledRuntime.mock.calls[0]?.[0].aborted).toBe(true)
      expect(stalledPerms.mock.calls[0]?.[0].aborted).toBe(true)
      expect(snapshot.agentsComputers.containerRuntime).toMatchObject({
        available: false,
        canProvisionLocalContainer: false,
        errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        hasAlternativeIsolatedProvider: true,
        otherProviders: ['ssh'],
      })
      expect(snapshot.agentsComputers.containerRuntime.runtime).toBeUndefined()
      expect(snapshot.agentsComputers.containerRuntime.message).toMatch(/timed out/i)
      expect(snapshot.fullScreen.permissions).toEqual([
        { id: 'screen-recording', granted: false, status: 'unknown', required: true },
        { id: 'accessibility', granted: false, status: 'unknown', required: true },
      ])
      Object.assign(runtimeService, { getStatus: h.getStatus })
      const refreshed = await readContainerRuntimeReadiness(h.ctx, new AbortController().signal, true)
      expect(h.reprobe).toHaveBeenCalledOnce()
      expect(refreshed.available).toBe(true)
      expect(refreshed.canProvisionLocalContainer).toBe(true)
      await h.ctx.fiber.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports unconfirmed container runtime when only provider registration exists', async () => {
    const h = createHostHarness()
    const fallbackWithLocal = fallbackContainerRuntimeReadiness(h.ctx)
    expect(fallbackWithLocal).toMatchObject({
      available: false,
      canProvisionLocalContainer: false,
      errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      hasAlternativeIsolatedProvider: true,
      otherProviders: ['ssh'],
    })
    expect(fallbackWithLocal.runtime).toBeUndefined()
    expect(fallbackWithLocal.message).toMatch(/has not been confirmed/i)

    Object.assign(h.ctx.environments, { listProviders: () => ['host'] })
    const fallbackWithoutLocal = fallbackContainerRuntimeReadiness(h.ctx)
    expect(fallbackWithoutLocal).toMatchObject({
      available: false,
      canProvisionLocalContainer: false,
      errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      hasAlternativeIsolatedProvider: false,
      otherProviders: [],
    })
    expect(fallbackWithoutLocal.message).toMatch(/Install Docker Desktop/i)
    await h.ctx.fiber.dispose()
  })

  it('ignores late probe rejection when the outer signal aborts after timeout', async () => {
    vi.useFakeTimers()
    try {
      const h = createHostHarness()
      const outer = new AbortController()
      const outerReason = new Error('outer-cancelled')
      const lateProbe = vi.fn((probeSignal: AbortSignal) => new Promise((_resolve, reject) => {
        probeSignal.addEventListener('abort', () => {
          outer.abort(outerReason)
          reject(new Error('late-probe-rejection'))
        }, { once: true })
      }))
      const runtimeService = (h.ctx as { get(name: string): object }).get('containerRuntime')
      Object.assign(runtimeService, { getStatus: lateProbe })
      const settings = new ComputerUseSettingsCoordinator(h.ctx, h.config)
      const pending = settings.snapshot(h.agent, outer.signal)
      const assertion = expect(pending).rejects.toBe(outerReason)
      await vi.advanceTimersByTimeAsync(2_100)
      await assertion
      expect(lateProbe).toHaveBeenCalledOnce()
      await h.ctx.fiber.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('omits browser partitions without clearPartition, refuses clearBrowserPartition/resetFirstUseSheet when unavailable, and maps failed non-resident environments accurately', async () => {
    const bareCtx = new Context()
    const failedEnv = {
      id: brandString<EnvironmentId>('env-nonres-failed'),
      provider: 'ssh',
      isolation: 'remote',
      state: 'failed',
      owner: { kind: 'session', id: 'other-session' },
      image: sshImageRef('deadbox'),
      revision: 1,
    }
    bareCtx.provide('environments' as never, {
      list: () => [failedEnv],
      listProviders: () => ['host', 'ssh'],
      setIdleSuspendDefault: vi.fn(),
    } as never)
    bareCtx.provide('environmentBindings' as never, {
      current: () => ({ data: { isolation: 'same-world' } }),
    } as never)
    const config = Config({})
    const settings = new ComputerUseSettingsCoordinator(bareCtx, config)
    const coordinator = new DeskCoordinator(bareCtx, config, systemClock)
    const agent = { id: 'session-web', session: { header: { cwd: '/tmp/web' } } } as Agent
    const signal = new AbortController().signal

    const snap = await settings.snapshot(agent, signal)
    expect(snap.browser.partitions).toEqual([])
    expect(snap.fullScreen.permissions).toEqual([
      { id: 'screen-recording', granted: false, status: 'unknown', required: true },
      { id: 'accessibility', granted: false, status: 'unknown', required: true },
    ])
    await expect(settings.clearBrowserPartition('session-web', signal)).rejects.toMatchObject({ code: 'AGENT_TAB_UNAVAILABLE' })
    expect(() => { settings.resetFirstUseSheet() }).toThrow(expect.objectContaining({ code: 'VIEW_SURFACE_UNAVAILABLE' }))

    const root = bareCtx.root as Context & { emit(name: string, payload: unknown): void }
    root.emit('screen/shell-attached', {})
    expect(() => { settings.resetFirstUseSheet() }).not.toThrow()

    const desks = await coordinator.listDesks(agent, signal)
    const nonRes = desks.desks.find(d => d.id === 'vm:env-nonres-failed')
    expect(nonRes).toMatchObject({
      status: 'unavailable',
      runState: 'unavailable',
    })
    expect(nonRes?.sizePreset).toBeUndefined()
    expect(nonRes?.specSummary).toBeUndefined()

    coordinator.dispose()
    await bareCtx.fiber.dispose()
  })

  it('answers listDesks from memory while runtime, egress, and host-screen probes hang, and notifies followers on completion', async () => {
    const h = createHostHarness()
    Object.assign(h.ctx.environmentBindings, { current: () => ({ data: { isolation: 'same-world' } }) })
    const hangingRuntime = Promise.withResolvers<unknown>()
    const hangingNetwork = Promise.withResolvers<{ route: 'direct' | 'vpn'; vpnConsent: boolean }>()
    const hangingPerms = Promise.withResolvers<{ screenRecording: boolean }>()

    const getStatus = vi.fn(() => hangingRuntime.promise)
    Object.assign((h.ctx as { get(name: string): object }).get('containerRuntime'), { getStatus })
    const baseGet = h.ctx.get.bind(h.ctx)
    vi.spyOn(h.ctx, 'get').mockImplementation((name: string): unknown => {
      if (name === 'egress') {
        return {
          networkStatus: vi.fn(() => hangingNetwork.promise),
          setVpnConsent: vi.fn(async () => undefined),
        }
      }
      return baseGet(name)
    })
    h.ctx.provide('hostScreen' as never, {
      checkPermissions: vi.fn(() => hangingPerms.promise),
      listDisplays: vi.fn(async () => [{ id: 'main', primary: true, bounds: { width: 1280, height: 800 } }]),
      cropLatestFrame: vi.fn(),
    } as never)

    const onStateChanged = vi.fn()
    const coordinator = new DeskCoordinator(h.ctx, Config({ allowHostDesktop: true }), systemClock, onStateChanged)
    const signal = new AbortController().signal

    let ticks = 0
    let settled = false
    const ticker = (async () => {
      while (!settled && ticks < 20) {
        ticks += 1
        await Promise.resolve()
      }
    })()
    const first = await coordinator.listDesks(h.agent, signal)
    settled = true
    await ticker

    expect(ticks).toBeLessThanOrEqual(6)
    expect(getStatus).toHaveBeenCalledOnce()
    expect(first.containerRuntime.available).toBe(false)
    expect(first.containerRuntime.refreshing).toBe(true)
    expect(first.desks.find(item => item.id === 'mine')?.status).toBe('unavailable')
    expect(onStateChanged).not.toHaveBeenCalled()

    hangingRuntime.resolve({
      localContainer: { available: true, runtime: 'OrbStack', message: 'OrbStack is running.' },
      canProvisionLocalContainer: true,
      hasAlternativeIsolatedProvider: true,
      otherProviders: ['ssh'],
      defaultSizePreset: 'medium',
    })
    hangingNetwork.resolve({ route: 'vpn', vpnConsent: true })
    hangingPerms.resolve({ screenRecording: true })

    await vi.waitFor(() => {
      expect(onStateChanged).toHaveBeenCalled()
    })
    const second = await coordinator.listDesks(h.agent, signal)
    expect(second.containerRuntime.available).toBe(true)
    expect(second.containerRuntime.refreshing).toBeUndefined()
    expect(second.containerRuntime.network).toEqual({ route: 'vpn', vpnConsent: true })
    expect(second.desks.find(item => item.id === 'mine')?.status).toBe('running')

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })
})
