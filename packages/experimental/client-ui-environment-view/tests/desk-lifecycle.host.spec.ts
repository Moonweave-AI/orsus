import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { describe, expect, it, vi } from 'vitest'
import { ComputerUseSettingsCoordinator } from '../src/computer-use-settings.ts'
import { Config } from '../src/config.ts'
import {
  DeskCoordinator,
  fallbackContainerRuntimeReadiness,
  readContainerRuntimeReadiness,
} from '../src/desks.ts'
import { EnvironmentViewError } from '../src/errors.ts'

interface FakeEnvRecord {
  id: EnvironmentId
  provider: string
  isolation: string
  state: 'running' | 'suspended' | 'provisioning' | 'failed' | 'destroyed'
  workspacePath: string
  owner?: { kind: 'resident' | 'session'; id: string }
}

function createHostHarness(options: {
  localRuntimeAvailable?: boolean
  containerRuntimeStatus?: unknown
  residents?: readonly Record<string, unknown>[]
} = {}) {
  const ctx = new Context()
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
  const guiRunning = new Set<string>(['env-scout-1'])
  const amendCharter = vi.fn().mockResolvedValue(undefined)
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
    listProviders: () => options.localRuntimeAvailable === false ? ['host', 'ssh'] : ['host', 'docker', 'ssh'],
    guiStatus: (id: EnvironmentId) => ({ running: guiRunning.has(id) }),
    resolve: (req: Record<string, unknown>) => Promise.resolve(req),
    provision,
    lease,
    suspend,
    destroy,
    ensureGui,
    stopGui,
  } as never)

  ctx.provide('environmentBindings' as never, {
    current: () => undefined,
  } as never)

  const residents: readonly Record<string, unknown>[] = options.residents ?? [
    {
      id: 'res-scout',
      revision: 3,
      charter: {
        name: 'Scout',
        role: 'Research',
        environment: { mode: 'own', profile: 'gui', request: { provider: 'docker', resources: { cpus: 4, memoryMiB: 8192 } } },
      },
    },
    {
      id: 'res-writer',
      revision: 2,
      charter: {
        name: 'Writer',
        role: 'Docs',
        environment: { mode: 'own', profile: 'gui', request: { provider: 'docker', resources: { cpus: 2, memoryMiB: 4096 } } },
      },
    },
    {
      id: 'res-analyst',
      revision: 1,
      charter: { name: 'Analyst', role: 'Data' },
    },
  ]
  ctx.provide('residents' as never, {
    list: () => residents,
    get: (id: string) => residents.find(r => r.id === id),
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
  ctx.provide('containerRuntime' as never, { getStatus, reprobe } as never)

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
    ctx,
    agent,
    records,
    amendCharter,
    provision,
    lease,
    suspend,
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
    Object.assign(h.ctx.environmentBindings, { current: () => ({ data: { isolation } }) })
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

    // Selecting Remote SSH succeeds even without local Docker.
    await coordinator.executeLifecycle(h.agent, {
      action: 'give',
      residentId: 'res-analyst',
      sizePreset: 'large',
      source: 'remote-ssh',
    }, signal)
    expect(h.amendCharter).toHaveBeenCalledTimes(1)
    const firstCall = h.amendCharter.mock.calls[0]
    expect(firstCall?.[0]).toBe('res-analyst')
    expect(firstCall?.[2]).toBe(1)
    expect(firstCall?.[1]).toMatchObject({
      environment: {
        mode: 'own',
        autoFallbackToHost: false,
        request: {
          provider: 'ssh',
          resources: { cpus: 8, memoryMiB: 16384 },
        },
      },
    })
    expect(h.provision).toHaveBeenCalledTimes(1)

    coordinator.dispose()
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

    await coordinator.executeLifecycle(h.agent, { action: 'reset', environmentId: 'env-scout-1', confirmed: true }, signal)
    expect(h.destroy).toHaveBeenCalledWith('env-scout-1', { kind: 'human', id: 'session-1' }, { keepVolumes: false }, signal)
    expect(h.provision).toHaveBeenCalledTimes(1)

    await coordinator.executeLifecycle(h.agent, {
      action: 'remove',
      residentId: 'res-writer',
      environmentId: 'env-writer-1',
      confirmed: true,
    }, signal)
    expect(h.amendCharter).toHaveBeenCalledWith('res-writer', { environment: { mode: 'host' } }, 2)

    const fullScreen = await coordinator.openFullScreen(h.agent, signal)
    expect(fullScreen).toEqual({ opened: true, screenSessionId: 'screen-1', state: 'ready' })
    expect(h.openScreen).toHaveBeenCalledTimes(1)

    coordinator.dispose()
    await h.ctx.fiber.dispose()
  })

  it('reads and updates Computer Use settings across Browser, Full screen, and Agents computers', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx)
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

  it('uses the selected streaming provider readiness and never infers microphone access from input monitoring', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx)
    const signal = new AbortController().signal
    h.ctx.provide('hostScreen' as never, {
      checkPermissions: async () => ({ screenRecording: true, accessibility: false, listenEvent: true }),
      listDisplays: vi.fn(),
      cropLatestFrame: vi.fn(),
    } as never)
    const absent = await settings.snapshot(h.agent, signal)
    expect(absent.fullScreen.permissions).toEqual([
      { id: 'screen-recording', required: true, granted: true },
      { id: 'accessibility', required: true, granted: false },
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
    const reopened = new ComputerUseSettingsCoordinator(h.ctx)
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
    const settings = new ComputerUseSettingsCoordinator(h.ctx)
    const signal = new AbortController().signal
    await expect(settings.update(h.agent, { fullScreen: { voiceMode: 'cloud' } }, signal)).rejects.toThrow('mode and language')
    expect((await settings.snapshot(h.agent, signal)).fullScreen).toMatchObject({ voiceModes: ['local'], voiceMode: 'local' })
    expect(configure).not.toHaveBeenCalled()
    await h.ctx.fiber.dispose()
  })

  it('selects the first active resident environment and skips destroyed and session-owned records', async () => {
    const h = createHostHarness()
    const settings = new ComputerUseSettingsCoordinator(h.ctx)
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
    const settings = new ComputerUseSettingsCoordinator(h.ctx)
    const signal = new AbortController().signal
    await Promise.all([settings.savePreferences(' Original ', signal), settings.savePreferences(' Revised ', signal)])
    expect(h.addPreference).toHaveBeenCalledTimes(1)
    expect(h.updatePreference).toHaveBeenCalledWith('draft', 'Revised', { key: 'computer-use-settings' })
    const reloaded = new ComputerUseSettingsCoordinator(h.ctx)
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
          revision: 1,
          charter: { environment: { mode: 'own' } },
        },
        {
          id: 'archived-res-1',
          name: 'Retired Agent',
          state: 'archived',
          revision: 1,
          charter: { environment: { mode: 'own' } },
        },
      ],
    })

    const coordinator = new DeskCoordinator(h.ctx, Config({}), systemClock)
    const settings = new ComputerUseSettingsCoordinator(h.ctx)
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
      const settings = new ComputerUseSettingsCoordinator(h.ctx)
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
        { id: 'screen-recording', granted: false, required: true },
        { id: 'accessibility', granted: false, required: true },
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
      const settings = new ComputerUseSettingsCoordinator(h.ctx)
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
})
