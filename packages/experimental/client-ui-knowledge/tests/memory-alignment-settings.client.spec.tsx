// @vitest-environment jsdom
/**
 * Client UI tests for Track 7 (MU-2, MM-7, MM-8, MU-3):
 * - CUA learned procedures with structured environmentFingerprint & approve/reject/deprecate/supersede/delete
 * - Explicit flushSession toolbar action
 * - forgetWithClosure structured deletion receipt banner
 * - Deep-link factId & recalledFactIds focus via CustomEvent and plugin slot navigation
 * - Summaries triggerReflect inline error + retry
 * - Settings -> Memory slot registration (`id: 'memory'`, `order: 26`) and standalone MemorySettingsSection
 */

import type { ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import type {
  KnowledgeAnswer,
  MemoryExplorerEngineStatus,
  MemoryExplorerFact,
  MemoryExplorerSnapshot,
} from '../src/types.ts'
import {
  MEMORY_EXPLORER_PANEL_ID,
  MEMORY_SETTINGS_SECTION_ID,
  MemoryExplorer,
  MemorySettingsSection,
  apply,
  dispatchMemoryFocus,
} from '../src/client/index.ts'
import { createEngineReads, EngineReadsContext } from '../src/client/memory/state/engine-reads.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { DEFAULT_STUB_ENGINE_STATUS, makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

vi.mock('@moonweaveai/orsus-experimental-client-ui-knowledge/remote', () => ({ default: {} }))

afterEach(() => { cleanup() })

const t = ((key: KnowledgeKey, params?: Record<string, unknown>) => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })
}) as KnowledgeTranslate

const spaceId = brandString<KnowledgeAnswer['spaceId']>('space-track7')

const baseFact: MemoryExplorerFact = {
  id: 'fact-main-1',
  statement: 'Production memory runs on embedded SQLite by default.',
  entities: ['Orsus', 'SQLite'],
  entity: 'Orsus',
  predicate: 'storage',
  scopeLayer: 'space',
  scopeId: 'space-track7',
  kind: 'fact',
  trust: 'verified',
  pinned: false,
  accessCount: 2,
  validFrom: '2026-11-05T08:00:00.000Z',
  sourceSessionId: 'ses-alpha',
  sourceTitle: 'Architecture sync',
  sourceSeq: 3,
}

const baseSnapshot: MemoryExplorerSnapshot = {
  spaceId,
  facts: [baseFact],
  episodes: [],
  procedures: [],
  edges: [],
  contradictions: [],
  consolidationRuns: [],
  proceduralSkills: [
    {
      procedureId: 'proc-cua-safari',
      backedByCuaFact: true,
      scopeLayer: 'space',
      scopeId: 'space-track7',
      goalType: 'Export Safari reading list',
      preconditions: ['Safari window is open'],
      steps: ['Open File menu', 'Select Export Bookmarks'],
      postconditions: ['Bookmarks HTML written'],
      failureSignals: ['Menu item disabled'],
      recovery: ['Focus main browser tab'],
      environmentFingerprint: JSON.stringify({
        os: 'darwin',
        arch: 'arm64',
        appBundleId: 'com.apple.Safari',
        appName: 'Safari',
        appVersion: '18.2',
        displayScale: 2,
      }),
      parsedEnvironment: {
        os: 'darwin',
        arch: 'arm64',
        appBundleId: 'com.apple.Safari',
        appName: 'Safari',
        appVersion: '18.2',
        displayScale: 2,
        raw: 'darwin/arm64 Safari 18.2',
      },
      validationStatus: 'in_use',
      supportRunsCount: 4,
      counterexamplesCount: 0,
      revision: 2,
      createdAt: '2026-11-04T00:00:00.000Z',
      updatedAt: '2026-11-05T00:00:00.000Z',
    },
  ],
}

function choose(label: string, option: string): void {
  fireEvent.click(screen.getByRole('button', { name: label }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

describe('MU-2 engine-to-UI alignment (procedures, flushSession, closure receipt, deep-link, reflect errors)', () => {
  it('surfaces CUA learned procedures with environmentFingerprint chips and full review actions', async () => {
    const reviewProcedure = vi.fn(async ({ procedureId, decision }: { procedureId: string; decision: string }) => ({
      ok: true as const,
      value: {
        ok: true as const,
        factId: procedureId,
        operation: decision === 'delete' ? ('DELETE' as const) : ('UPDATE' as const),
        ...(decision === 'delete'
          ? {
            deletionReceipt: {
              deletionReceiptId: 'rcpt-del-proc',
              deletionEpoch: 9,
              purgedFactsCount: 1,
              purgedEpisodesCount: 0,
              purgedChunksCount: 2,
              purgedEdgesCount: 1,
              purgedObservationsCount: 1,
              revalidatedSurvivorsCount: 2,
              purgedProjections: ['facts', 'vectors'],
              backupRetentionNotice: 'Tombstone stored for restore replay.',
            },
          }
          : {}),
      },
    }))
    const port = makeStubKnowledgePort({ reviewProcedure }, { snapshot: baseSnapshot })

    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText(baseFact.statement)

    fireEvent.click(document.querySelector('[data-memory-nav="procedures"]')!)
    expect(await screen.findByText('Export Safari reading list')).toBeTruthy()
    expect(screen.getByText(/OS: darwin/)).toBeTruthy()
    expect(screen.getByText(/Arch: arm64/)).toBeTruthy()
    expect(screen.getByText(/App: Safari/)).toBeTruthy()
    expect(screen.getByText(/Bundle: com.apple.Safari/)).toBeTruthy()
    expect(screen.getByText(/Version: 18.2/)).toBeTruthy()
    expect(screen.getByText(/Scale: 2x/)).toBeTruthy()
    expect(screen.getByText('Menu item disabled')).toBeTruthy()
    expect(screen.getByText('Focus main browser tab')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['memory.procedures.supersede'] }))
    expect(reviewProcedure).not.toHaveBeenCalled()
    expect(screen.getByText(en['memory.procedures.textOnly'])).toBeTruthy()
    const editor = screen.getByRole('textbox')
    fireEvent.change(editor, { target: { value: '\n' } })
    const save = screen.getByRole('button', { name: en['memory.fact.save'] })
    expect(save.hasAttribute('disabled')).toBe(true)
    fireEvent.change(editor, { target: { value: 'Open File\nConfirm export' } })
    fireEvent.click(save)
    await waitFor(() => {
      expect(reviewProcedure).toHaveBeenCalledWith(
        { procedureId: 'proc-cua-safari', decision: 'supersede', replacementSteps: ['Open File', 'Confirm export'] },
        expect.any(AbortSignal),
      )
    })

    fireEvent.click(await screen.findByRole('button', { name: en['memory.procedures.delete'] }))
    const question = await screen.findByRole('dialog', { name: en['memory.forget.procedure'] })
    expect(reviewProcedure).not.toHaveBeenCalledWith(expect.objectContaining({ decision: 'delete' }), expect.anything())
    fireEvent.click(within(question).getByRole('button', { name: en['memory.map.confirmForget'] }))
    await waitFor(() => {
      expect(reviewProcedure).toHaveBeenCalledWith(
        { procedureId: 'proc-cua-safari', decision: 'delete' },
        expect.any(AbortSignal),
      )
    })

    // The deletion message names its number and leaves out engine internals.
    const receiptBanner = await waitFor(() => {
      const el = document.querySelector('[data-deletion-receipt]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(receiptBanner.textContent).toContain('rcpt-del-proc')
    expect(receiptBanner.textContent).not.toContain('facts, vectors')
    fireEvent.click(screen.getByRole('button', { name: en['memory.receipt.dismiss'] }))
    expect(document.querySelector('[data-deletion-receipt]')).toBeNull()
  })

  it('flushes active sessions via toolbar action and shows inline error + retry on Reflect failure', async () => {
    const flushSession = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true,
        flushedSessions: 2,
        memcellsWritten: 3,
        factsExtracted: 5,
        projectionStatus: 'ready' as const,
      },
    }))
    const triggerReflect = vi.fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: new RemoteError('knowledge/unavailable', 'Reflect worker busy', { stage: 'publication' }),
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: { updatedModels: [] },
      })

    const port = makeStubKnowledgePort({ flushSession, triggerReflect }, { snapshot: baseSnapshot })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText(baseFact.statement)

    // Explicit Flush session button
    fireEvent.click(screen.getAllByRole('button', { name: en['memory.toolbar.more'] })[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.toolbar.flushSession'] }))
    await waitFor(() => { expect(flushSession).toHaveBeenCalledWith({}, expect.any(AbortSignal)) })
    expect(await screen.findByText('Sessions saved: 2. Episodes: 3. Memories: 5.')).toBeTruthy()

    // Summaries inline error banner + Retry
    fireEvent.click(document.querySelector('[data-memory-nav="models"]')!)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.models.refresh'] }))
    const errBanner = await waitFor(() => {
      const el = document.querySelector('[data-models-refresh-error]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(errBanner.textContent).toContain(en['error.unavailable'])

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(triggerReflect).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(document.querySelector('[data-models-refresh-error]')).toBeNull() })
  })

  it('handles deep-link factId & recalledFactIds focus from chat memory chips even when fact is outside page 1', async () => {
    const remoteFact: MemoryExplorerFact = {
      ...baseFact,
      id: 'fact-deep-42',
      statement: 'Deep-linked recalled fact from earlier sprint.',
    }
    const getFactHistory = vi.fn(async ({ factId }: { factId: string }) => ({
      ok: true as const,
      value: {
        factId,
        versions: factId === 'fact-deep-42' ? [remoteFact] : [baseFact],
      },
    }))
    const port = makeStubKnowledgePort({ getFactHistory }, { snapshot: baseSnapshot })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText(baseFact.statement)

    act(() => {
      dispatchMemoryFocus({ factId: 'fact-deep-42', recalledFactIds: ['fact-main-1', 'fact-deep-42'] })
    })

    // Inspector opens with deep-linked fact resolved via getFactHistory, and recalled banner + chip show
    const inspector = await screen.findByLabelText(en['memory.aria.detail'])
    await waitFor(() => {
      expect(inspector.textContent).toContain('Deep-linked recalled fact from earlier sprint.')
    })
    expect(document.querySelector('[data-recalled-banner]')?.textContent).toContain('Memories recalled in the conversation, highlighted: 2')
    expect(document.querySelector('[data-memory-card="fact-main-1"]')?.getAttribute('data-recalled')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: en['memory.focus.clearRecalled'] }))
    expect(document.querySelector('[data-recalled-banner]')).toBeNull()
  })
})

describe('MU-3 + MM-7 + MM-8 Settings -> Memory slot and standalone MemorySettingsSection', () => {
  it('registers settings.section (id: memory, order: 26) cleanly via client plugin apply() and navigates on focus event', async () => {
    const ctx = new Context()
    const remote = makeStubKnowledgePort()
    const registeredSlots: Array<{
      readonly name: string
      readonly id?: string
      readonly order?: number
      readonly label?: () => string
    }> = []
    const selectPanel = vi.fn()
    const panelListeners = new Set<() => void>()
    let activePanelId = 'chat'
    const settingsViews: ComponentType[] = []

    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }) } as never)
    ctx.provide('commandPalette', { registerMode: () => () => {} } as never)
    const lease = new AbortController()
    const membership = { signal: lease.signal, revision: 1 }
    ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => membership,
      subscribe: () => () => {},
    })
    ctx.provide('remote.knowledgePage', remote)
    ctx.provide('remote', { knowledgePage: remote, $mount: vi.fn(async () => async () => {}) } as never)
    ctx.provide('uiSpaceOpenPage', vi.fn(async () => {}))
    ctx.provide('uiSpaceOpenSession', vi.fn(async () => {}))
    ctx.provide('layout', {
      selectPanel,
      panelInfo: {
        getSnapshot: () => ({ activePanelId }),
        subscribe(listener: () => void) {
          panelListeners.add(listener)
          return () => { panelListeners.delete(listener) }
        },
      },
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, register: () => () => void) => { register() },
      register: (descriptor: typeof registeredSlots[number], component: ComponentType) => {
        if (descriptor.name === 'settings.section') settingsViews.push(component)
        registeredSlots.push(descriptor)
        return () => {}
      },
    } as never)

    const fiber = ctx.plugin({ name: 'knowledge-settings-slot-test', apply })
    await fiber.await()

    const memorySettingsSlot = registeredSlots.find(s => s.name === 'settings.section' && s.id === MEMORY_SETTINGS_SECTION_ID)
    expect(memorySettingsSlot).toBeDefined()
    expect(memorySettingsSlot?.order).toBe(26)
    expect(memorySettingsSlot?.label?.()).toBe(en['memory.settings.nav'])

    dispatchMemoryFocus({ factId: 'fact-chip-7' })
    expect(selectPanel).toHaveBeenCalledWith(MEMORY_EXPLORER_PANEL_ID)

    expect(remote.getEngineStatus).not.toHaveBeenCalled()
    activePanelId = 'settings'
    await act(async () => { panelListeners.forEach((listener) => { listener() }) })
    expect(remote.getEngineStatus).toHaveBeenCalledOnce()
    const [SettingsView] = settingsViews
    if (SettingsView === undefined) throw new Error('Missing memory settings slot')
    const view = render(<SettingsView />)
    expect(screen.getByText(en['memory.settings.storageEmbedded'])).toBeTruthy()
    view.unmount()
    await fiber.dispose()
    expect(panelListeners.size).toBe(0)
  })

  it('renders model packs (verify/remove/reindex cancel), PostgreSQL SSL/pool/test connection, backups/export, and doctor retainFlush + repair', async () => {
    const engineStatus: MemoryExplorerEngineStatus = {
      storageMode: 'embedded',
      embeddedPath: '/Users/demo/.orsus/memory/agent-memory.sqlite',
      postgresConfigured: false,
      tokenUsage: { totalCalls: 2, totalPromptTokens: 504, totalCompletionTokens: 100, estimatedCostUsd: 0 },
      llm: {
        configured: true,
        defaultProvider: 'openai',
        defaultModel: 'gpt-4o-mini',
        availableModels: [{ provider: 'openai', model: 'gpt-4o-mini' }],
        roleOverrides: {},
        offlineFallbackActive: false,
      },
      localModel: {
        tier: 'tier1_local_pack',
        resolvedHardwareTier: 'tier1_eco',
        recommendedHardwareTier: 'tier1_balanced',
        diskMb: 395,
        ramMb: 550,
        maxRecommendedDiskMb: 1100,
        maxRecommendedRamMb: 1200,
        lowRamProtected: false,
        state: 'ready',
        verified: true,
        tiers: [
          { tier: 'tier0_zero_download', diskMb: 0, ramMb: 0, installed: true, verified: true, offlineReady: true, recommended: false, eligible: true },
          { tier: 'tier1_eco', diskMb: 395, ramMb: 550, installed: true, verified: true, offlineReady: true, recommended: false, eligible: true },
          { tier: 'tier1_balanced', diskMb: 1013, ramMb: 1100, installed: false, verified: false, offlineReady: false, recommended: true, eligible: true },
        ],
        reindex: {
          jobId: 'job-reindex-9',
          phase: 'running',
          fromTier: 'tier0_zero_download',
          toTier: 'tier1_eco',
          fromSpaceId: null,
          toSpaceId: 'space-eco',
          processedItems: 40,
          totalItems: 100,
          percent: 40,
          startedAt: '2026-11-05T00:00:00.000Z',
          completedAt: null,
          error: null,
        },
      },
      doctor: {
        status: 'degraded',
        checkedAt: '2026-11-05T00:00:00.000Z',
        database: { ready: true, detail: 'Embedded SQLite ready' },
        models: { ready: true, detail: 'Tier 1-Eco active' },
        indexes: { ready: true, detail: 'FTS5 + angular vectors ready' },
        retainFlush: { ready: false, degraded: true, detail: '1 pending session flush' },
        remediationAction: 'reindex_storage',
      },
    }

    const testPostgresConnection = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true,
        latencyMs: 9,
        sanitizedHostDisplay: 'pg.example.internal:5439/orsus_memory',
        detail: 'PostgreSQL + pgvector + pg_search reachable',
      },
    }))
    const manageLocalModel = vi.fn(async () => ({ ok: true as const, value: engineStatus }))
    const repairEngine = vi.fn(async () => ({
      ok: true as const,
      value: {
        ...engineStatus,
        doctor: {
          ...engineStatus.doctor,
          status: 'ready' as const,
          retainFlush: { ready: true, detail: 'Retain flush healthy' },
          remediationAction: undefined,
        },
      },
    }))
    const exportMemories = vi.fn(async () => ({
      ok: true as const,
      value: { format: 'json' as const, filename: 'orsus-memory.json', content: '{}', factCount: 4, edgeCount: 1 },
    }))
    const createBackup = vi.fn(async () => ({
      ok: true as const,
      value: { ok: true, backupPath: '/tmp/orsus-bak.sqlite', bytes: 8192, tombstonesCount: 2, createdAt: '2026-11-05T00:00:00.000Z', detail: 'ok' },
    }))

    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({ ok: true as const, value: engineStatus })),
      testPostgresConnection,
      manageLocalModel,
      repairEngine,
      exportMemories,
      createBackup,
    })

    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)

    // Verify SHA-256 badge, offline ready badge, retainFlush doctor cell, and background reindex progress
    expect(await screen.findByText(en['memory.settings.doctorRetainFlush'])).toBeTruthy()
    expect(screen.getByText('1 pending session flush')).toBeTruthy()
    expect(screen.getByText(t('memory.settings.tierEstimate', { disk: 1013, ram: 1100 }))).toBeTruthy()
    expect(screen.getByText(t('memory.settings.usageTokensCount', { count: '604' }))).toBeTruthy()
    expect(screen.queryByText(en['memory.settings.usageCost'])).toBeNull()
    expect(document.querySelector('[data-local-reindex-status="running"]')).not.toBeNull()

    // Verify pack SHA-256 & cancel background reindex
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.verifyPack'] }))
    await waitFor(() => {
      expect(manageLocalModel).toHaveBeenCalledWith({ action: 'verify', tier: 'tier1_eco' }, expect.any(AbortSignal))
    })
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.cancelReindex'] }))
    await waitFor(() => {
      expect(manageLocalModel).toHaveBeenCalledWith({ action: 'cancel-reindex' }, expect.any(AbortSignal))
    })

    // External PostgreSQL config with masked password input, SSL mode, pool size, and Test connection
    fireEvent.click(screen.getByLabelText(en['memory.settings.storagePostgres']))
    const urlInput = screen.getByLabelText(en['memory.settings.storagePostgresUrl']) as HTMLInputElement
    expect(urlInput.type).toBe('password')
    fireEvent.change(urlInput, { target: { value: 'postgresql://memory_app:topsecret@pg.example.internal:5439/orsus_memory' } })
    choose(en['memory.settings.storagePostgresSsl'], en['memory.settings.sslMode.require'])
    fireEvent.change(screen.getByLabelText(en['memory.settings.storagePostgresPool']), { target: { value: '16' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.testConnection'] }))
    await waitFor(() => {
      expect(testPostgresConnection).toHaveBeenCalledWith(
        {
          connectionString: 'postgresql://memory_app:topsecret@pg.example.internal:5439/orsus_memory',
          sslMode: 'require',
          maxPoolSize: 16,
        },
        expect.any(AbortSignal),
      )
    })
    expect(await screen.findByText(/pg\.example\.internal:5439\/orsus_memory/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('topsecret')

    // Backups, export, and doctor Auto-fix
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.createBackup'] }))
    await waitFor(() => { expect(createBackup).toHaveBeenCalledOnce() })
    fireEvent.click(screen.getByRole('button', { name: en['memory.toolbar.exportJson'] }))
    await waitFor(() => { expect(exportMemories).toHaveBeenCalledOnce() })
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.doctorRepair'] }))
    await waitFor(() => {
      expect(repairEngine).toHaveBeenCalledWith({ action: 'reindex_storage' }, expect.any(AbortSignal))
    })
  })
})

describe('Memory engine settings responses', () => {
  it('joins an outstanding read across repeated visits and renders the next visit before revalidation completes', async () => {
    const reads = createEngineReads()
    const lease = new AbortController()
    const result = { ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS }
    const first = Promise.withResolvers<typeof result>()
    const check = Promise.withResolvers<typeof result>()
    const standalone = makeStubKnowledgePort({ getEngineStatus: vi.fn(() => first.promise) })
    for (let i = 0; i < 5; i++) {
      render(<MemorySettingsSection port={standalone} lease={lease.signal} t={t} />).unmount()
    }
    expect(standalone.getEngineStatus).toHaveBeenCalledTimes(5)
    const getEngineStatus = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(check.promise)
    const port = makeStubKnowledgePort({ getEngineStatus })
    const show = () => render(
      <EngineReadsContext.Provider value={reads}>
        <MemorySettingsSection port={port} lease={lease.signal} t={t} />
      </EngineReadsContext.Provider>,
    )
    for (let i = 0; i < 4; i++) show().unmount()
    const final = show()
    expect(getEngineStatus).toHaveBeenCalledOnce()
    expect(screen.getByRole('status', { name: en['memory.loading'] })).toBeTruthy()
    await act(async () => { first.resolve(result) })
    expect(screen.getByText(en['memory.settings.storageEmbedded'])).toBeTruthy()
    final.unmount()
    show()
    expect(getEngineStatus).toHaveBeenCalledTimes(2)
    expect(screen.getByText(en['memory.settings.storageEmbedded'])).toBeTruthy()
    expect(screen.queryByRole('status', { name: en['memory.loading'] })).toBeNull()
    await act(async () => { check.reject(new Error('offline')) })
    expect(screen.getByRole('button', { name: en.retry })).toBeTruthy()
    getEngineStatus.mockResolvedValueOnce(result)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
    expect(screen.queryByRole('alert')).toBeNull()
    lease.abort()
    expect(reads.peek(port, lease.signal)).toBeUndefined()
  })

  it('discards revoked reads and prevents an earlier request from undoing a saved setting', async () => {
    const reads = createEngineReads()
    const first = new AbortController()
    const second = new AbortController()
    const result = { ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS }
    const old = Promise.withResolvers<typeof result>()
    const checking = Promise.withResolvers<typeof result>()
    const getEngineStatus = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(checking.promise)
    const port = makeStubKnowledgePort({ getEngineStatus })
    const warm = reads.load(port, first.signal)
    first.abort()
    expect(getEngineStatus).toHaveBeenCalledWith({}, expect.objectContaining({ aborted: true }))
    const next = reads.load(port, second.signal)
    old.resolve(result)
    await expect(warm).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads.peek(port, second.signal)).toBeUndefined()
    const saved = { ...result.value, embeddedPath: '/new/location' }
    reads.publish(port, second.signal, saved)
    checking.resolve(result)
    await expect(next).resolves.toEqual({ ok: true, value: saved })
    expect(reads.peek(port, second.signal)).toBe(saved)
    expect(reads.peek(makeStubKnowledgePort(), second.signal)).toBeUndefined()
    reads.reset()
    expect(reads.peek(port, second.signal)).toBeUndefined()
  })

  it('waits for a live status before enabling any engine actions and retries a failed read', async () => {
    const getEngineStatus = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, value: DEFAULT_STUB_ENGINE_STATUS })
    const port = makeStubKnowledgePort({ getEngineStatus })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)

    expect(screen.queryByText(en['memory.settings.storageEmbedded'])).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: en.retry }))
    expect(await screen.findByText(en['memory.settings.storageEmbedded'])).toBeTruthy()
    expect(getEngineStatus).toHaveBeenCalledTimes(2)
  })

  it.each([
    { kept: false, shown: true },
    { kept: true, shown: false },
  ])('says the storage choice ends at restart only when it is not kept (kept: $kept)', async ({ kept, shown }) => {
    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({
        ok: true as const, value: { ...DEFAULT_STUB_ENGINE_STATUS, storageChoiceKept: kept },
      })),
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText(en['memory.settings.storageEmbedded'])
    expect(screen.queryByText(en['memory.settings.runtimeScope']) !== null).toBe(shown)
  })

  it('shows one sentence instead of zero rows when memory has used no model', async () => {
    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({
        ok: true as const,
        value: {
          ...DEFAULT_STUB_ENGINE_STATUS,
          tokenUsage: { totalCalls: 0, totalPromptTokens: 0, totalCompletionTokens: 0, estimatedCostUsd: 0 },
        },
      })),
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText(en['memory.settings.usageNone'])).toBeTruthy()
    expect(screen.queryByText(en['memory.settings.usageCalls'])).toBeNull()
    expect(screen.queryByText(en['memory.settings.usageTokens'])).toBeNull()
    expect(screen.queryByText(en['memory.settings.usageCost'])).toBeNull()
  })

  it('does not claim that memory used no model when its recent calls failed', async () => {
    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({
        ok: true as const,
        value: {
          ...DEFAULT_STUB_ENGINE_STATUS,
          tokenUsage: { totalCalls: 0, totalPromptTokens: 0, totalCompletionTokens: 0, estimatedCostUsd: 0 },
          modelUse: { limit: 1200, requests: 7, tokens: 0, byTask: { extract_window: 7 } },
        },
      })),
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText(en['memory.settings.usageUnfinished'])).toBeTruthy()
    expect(screen.queryByText(en['memory.settings.usageNone'])).toBeNull()
  })

  it('displays active model fallbacks and lets users clear an unlisted role without changing other bindings', async () => {
    const status: MemoryExplorerEngineStatus = {
      ...DEFAULT_STUB_ENGINE_STATUS,
      llm: {
        configured: true, offlineFallbackActive: false,
        availableModels: [{ provider: 'local', model: 'first' }],
        roleOverrides: { writer: 'old/removed', resolver: 'local/first' },
      },
    }
    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({ ok: true as const, value: status })),
      updateEngineSettings: vi.fn(async () => ({
        ok: true as const, value: { ...status, llm: { ...status.llm, roleOverrides: { resolver: 'local/first' } } },
      })),
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    const writer = await screen.findByRole('button', { name: en['memory.settings.llmRoleWriter'] })
    expect(screen.queryByText(en['memory.settings.llmOfflineLabel'])).toBeNull()
    expect(writer.textContent).toContain('old/removed')
    expect(screen.getByText(t('memory.settings.llmUseResolver', { model: 'local/first' }))).toBeTruthy()
    choose(en['memory.settings.llmRoleWriter'], en['memory.settings.llmCatalogFallback'])
    await waitFor(() => { expect(writer.textContent).toContain(en['memory.settings.llmCatalogFallback']) })
    expect(port.updateEngineSettings).toHaveBeenCalledWith(
      { llmRoleOverrides: { resolver: 'local/first' } }, expect.any(AbortSignal),
    )
  })

  it.each(['pack', 'runtime'])('keeps an in-flight %s installation cancellable and discards late progress and results', async (kind) => {
    const status: MemoryExplorerEngineStatus = {
      ...DEFAULT_STUB_ENGINE_STATUS,
      doctor: { ...DEFAULT_STUB_ENGINE_STATUS.doctor, remediationAction: 'provision_runtime' },
    }
    const result = { ok: true as const, value: status }
    const pending = Promise.withResolvers<typeof result>()
    const progress = Promise.withResolvers<{ ok: true; value: MemoryExplorerEngineStatus['localModel'] }>()
    const getEngineStatus = vi.fn(async () => result)
    const getLocalModelStatus = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: {
        ...result.value.localModel, state: 'downloading', progressPercent: 45,
      } })
      .mockImplementationOnce(() => progress.promise)
    const manageLocalModel = vi.fn().mockResolvedValue(result)
    if (kind === 'pack') manageLocalModel.mockImplementationOnce(() => pending.promise)
    const repairEngine = vi.fn(() => pending.promise)
    const port = makeStubKnowledgePort({ getEngineStatus, getLocalModelStatus, manageLocalModel, repairEngine })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    const download = await screen.findByRole('button', {
      name: kind === 'pack' ? en['memory.settings.downloadPack'] : en['memory.settings.doctorRepair'],
    })
    vi.useFakeTimers()
    try {
      fireEvent.click(download)
      if (kind === 'runtime') {
        expect(repairEngine).toHaveBeenCalledWith({ action: 'provision_runtime' }, expect.any(AbortSignal))
      }
      const cancel = screen.getByRole('button', { name: en['memory.settings.cancelDownload'] })
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(screen.getByRole('progressbar').getAttribute('value')).toBe('45')
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(getEngineStatus).toHaveBeenCalledOnce()
      expect(getLocalModelStatus).toHaveBeenCalledTimes(2)
      await act(async () => { fireEvent.click(cancel) })
      expect(manageLocalModel).toHaveBeenLastCalledWith({ action: 'cancel' }, expect.any(AbortSignal))
      const stale = { ...result, value: { ...result.value, storageMode: 'postgres' as const } }
      await act(async () => {
        pending.resolve(stale)
        progress.resolve({ ok: true, value: { ...result.value.localModel, state: 'downloading', progressPercent: 98 } })
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.queryByRole('progressbar')).toBeNull()
      expect(screen.queryByLabelText(en['memory.settings.storagePostgresUrl'])).toBeNull()
      expect(getEngineStatus).toHaveBeenCalledOnce()
      expect(getLocalModelStatus).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses only model progress during reindex and refreshes diagnostics once after completion', async () => {
    const status = DEFAULT_STUB_ENGINE_STATUS
    const running: MemoryExplorerEngineStatus['localModel'] = {
      ...status.localModel,
      reindex: {
        jobId: 'job-index', phase: 'running', fromTier: 'tier0_zero_download', toTier: 'tier1_eco',
        fromSpaceId: null, toSpaceId: null, processedItems: 1, totalItems: 2, percent: 50,
        startedAt: '2026-12-01T00:00:00.000Z', completedAt: null, error: null,
      },
    }
    const getEngineStatus = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { ...status, localModel: running } })
      .mockResolvedValueOnce({ ok: true, value: status })
    const getLocalModelStatus = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: running })
      .mockResolvedValueOnce({ ok: true, value: status.localModel })
    const port = makeStubKnowledgePort({ getEngineStatus, getLocalModelStatus })
    vi.useFakeTimers()
    try {
      await act(async () => { render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />) })
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(getEngineStatus).toHaveBeenCalledOnce()
      expect(getLocalModelStatus).toHaveBeenCalledOnce()
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(screen.queryByRole('progressbar')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(getLocalModelStatus).toHaveBeenCalledTimes(2)
      expect(getEngineStatus).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects invalid PostgreSQL pool sizes and forgets a probe when its target changes', async () => {
    const probe = Promise.withResolvers<{ ok: true; value: { ok: boolean; detail: string; sanitizedHostDisplay: string } }>()
    const port = makeStubKnowledgePort({ testPostgresConnection: vi.fn(() => probe.promise) })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByLabelText(en['memory.settings.storagePostgres']))
    const url = screen.getByLabelText(en['memory.settings.storagePostgresUrl'])
    const pool = screen.getByLabelText(en['memory.settings.storagePostgresPool'])
    fireEvent.change(url, { target: { value: 'postgresql://db.example.test/one' } })
    const test = screen.getByRole('button', { name: en['memory.settings.testConnection'] })
    const save = screen.getByRole('button', { name: en['memory.settings.saveStorage'] })
    for (const value of ['0', '1.5', '129']) {
      fireEvent.change(pool, { target: { value } })
      expect(test.hasAttribute('disabled')).toBe(true)
      expect(save.hasAttribute('disabled')).toBe(true)
    }
    fireEvent.change(pool, { target: { value: '12' } })
    fireEvent.click(test)
    fireEvent.change(url, { target: { value: 'postgresql://db.example.test/two' } })
    await act(async () => { probe.resolve({ ok: true, value: { ok: true, detail: 'ok', sanitizedHostDisplay: 'db.example.test/one' } }) })
    expect(document.querySelector('[data-postgres-test-result]')).toBeNull()
  })

  it('uses the new PostgreSQL URL without carrying over the previous database’s SSL and pool options', async () => {
    const status: MemoryExplorerEngineStatus = {
      ...DEFAULT_STUB_ENGINE_STATUS, storageMode: 'postgres', postgresConfigured: true,
      postgresSslMode: 'disable', postgresMaxPoolSize: 8,
    }
    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({ ok: true as const, value: status })),
      updateEngineSettings: vi.fn(async () => ({ ok: true as const, value: { ...status, postgresSslMode: 'verify-full' as const } })),
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    const ssl = await screen.findByRole('button', { name: en['memory.settings.storagePostgresSsl'] })
    const pool = screen.getByLabelText(en['memory.settings.storagePostgresPool']) as HTMLInputElement
    expect(ssl.textContent).toContain(en['memory.settings.sslMode.disable'])
    expect(pool.value).toBe('8')
    const url = 'postgresql://db.example.test/two?sslmode=verify-full'
    fireEvent.change(screen.getByLabelText(en['memory.settings.storagePostgresUrl']), { target: { value: url } })
    expect(ssl.textContent).toContain(en['memory.settings.sslMode.fromUrl'])
    expect(pool.value).toBe('')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['memory.settings.testConnection'] })) })
    expect(port.testPostgresConnection).toHaveBeenCalledWith({ connectionString: url }, expect.any(AbortSignal))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['memory.settings.saveStorage'] })) })
    expect(port.updateEngineSettings).toHaveBeenCalledWith(
      { storageMode: 'postgres', postgresUrl: url }, expect.any(AbortSignal),
    )
    expect(ssl.textContent).toContain(en['memory.settings.sslMode.verify-full'])
  })

  it('rejects failed backup receipts and restores that cannot confirm the deletion barrier', async () => {
    const port = makeStubKnowledgePort({
      createBackup: vi.fn(async () => ({
        ok: true as const,
        value: { ok: false, backupPath: '/invalid.sqlite', bytes: 0, tombstonesCount: 0, createdAt: '', detail: 'internal details' },
      })),
      restoreBackup: vi.fn(async () => ({
        ok: true as const,
        value: {
          ok: true, readBarrierLifted: false, factsPurgedByTombstones: 0,
          restoredAt: '', restoredFromPath: '/invalid.sqlite', detail: 'internal details',
        },
      })),
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.settings.createBackup'] }))
    expect(await screen.findByText(en['memory.settings.backupError'])).toBeTruthy()
    const path = screen.getByLabelText(en['memory.settings.restorePathLabel']) as HTMLInputElement
    expect(path.value).toBe('')
    fireEvent.change(path, { target: { value: '/tmp/test.sqlite' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.restoreAction'] }))
    expect(await screen.findByText(en['memory.settings.restoreError'])).toBeTruthy()
    expect(port.restoreBackup).toHaveBeenCalledWith({ backupPath: '/tmp/test.sqlite', replayTombstones: true }, expect.any(AbortSignal))
    expect(document.body.textContent).not.toContain('internal details')
    expect(document.body.textContent).not.toContain('Backup restored.')
  })

  it('activates installed tiers and reports checksum and activation failures without a success toast', async () => {
    const status: MemoryExplorerEngineStatus = {
      ...DEFAULT_STUB_ENGINE_STATUS,
      localModel: {
        ...DEFAULT_STUB_ENGINE_STATUS.localModel,
        tiers: [{
          tier: 'tier1_eco', installed: true, verified: false, diskMb: 380, ramMb: 512, recommended: true, eligible: true,
        }],
      },
    }
    const manageLocalModel = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: status })
      .mockResolvedValueOnce({ ok: true, value: status })
      .mockResolvedValueOnce({ ok: true, value: {
        ...status, localModel: { ...status.localModel, state: 'error', errorMessage: 'Asset checksum mismatch' },
      } })
    const port = makeStubKnowledgePort({
      getEngineStatus: vi.fn(async () => ({ ok: true as const, value: status })),
      manageLocalModel,
    })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.settings.verifyPack'] }))
    expect(await screen.findByText(en['memory.settings.packError'])).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['memory.settings.activateTier'] })) })
    expect(screen.queryByText(en['memory.toast.localModelUpdated'])).toBeNull()
    expect(screen.getByText(en['memory.settings.packError'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.activateTier'] }))
    expect(await screen.findByText('Asset checksum mismatch')).toBeTruthy()
    expect(manageLocalModel).toHaveBeenLastCalledWith(
      { action: 'download', tier: 'tier1_eco', provisionRuntimeIfMissing: true },
      expect.any(AbortSignal),
    )
    expect(screen.queryByText(en['memory.toast.localModelUpdated'])).toBeNull()
  })

  it('clears credentials after switching storage and reloads the workspace on the newly active backend', async () => {
    const updateEngineSettings = vi.fn(async () => ({
      ok: true as const,
      value: { ...DEFAULT_STUB_ENGINE_STATUS, storageMode: 'postgres' as const, postgresConfigured: true },
    }))
    const port = makeStubKnowledgePort({ updateEngineSettings }, { snapshot: baseSnapshot })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText(baseFact.statement)
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.settings'] }))
    fireEvent.click(await screen.findByLabelText(en['memory.settings.storagePostgres']))
    const input = screen.getByLabelText(en['memory.settings.storagePostgresUrl']) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'postgresql://test:test@db.example.test/one' } })
    const before = vi.mocked(port.listMemories).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.saveStorage'] }))
    await waitFor(() => { expect(input.value).toBe('') })
    expect(updateEngineSettings).toHaveBeenCalledWith(
      { storageMode: 'postgres', postgresUrl: 'postgresql://test:test@db.example.test/one' },
      expect.any(AbortSignal),
    )
    expect(vi.mocked(port.listMemories).mock.calls.length).toBeGreaterThan(before)
    fireEvent.click(screen.getByRole('tab', { name: en['memory.settings.tabEngine'] }))
    expect(screen.queryByRole('button', { name: en['memory.settings.createBackup'] })).toBeNull()
    expect(screen.getByText(en['memory.settings.embeddedOnly'])).toBeTruthy()
  })

  it('refreshes a mounted workspace after a standalone restore only on the same member lease', async () => {
    const lease = new AbortController().signal
    const port = makeStubKnowledgePort({
      restoreBackup: vi.fn(async () => ({
        ok: true as const,
        value: {
          ok: true, readBarrierLifted: true, factsPurgedByTombstones: 0,
          restoredAt: '', restoredFromPath: '/tmp/data.sqlite', detail: 'Backup restored',
        },
      })),
    }, { snapshot: baseSnapshot })
    const other = makeStubKnowledgePort({}, { snapshot: baseSnapshot })
    render(<MemoryExplorer port={port} lease={lease} t={t} />)
    render(<MemoryExplorer port={other} lease={new AbortController().signal} t={t} />)
    render(<MemorySettingsSection port={port} lease={lease} t={t} />)
    await waitFor(() => { expect(screen.getAllByText(baseFact.statement)).toHaveLength(2) })
    const path = await screen.findByLabelText(en['memory.settings.restorePathLabel'])
    fireEvent.change(path, { target: { value: '/tmp/data.sqlite' } })
    // Each workspace reads its list, then once more for the sidebar counts.
    await waitFor(() => { expect(other.listMemories).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(port.listMemories).toHaveBeenCalledTimes(2) })
    const before = vi.mocked(port.listMemories).mock.calls.length
    const unrelated = vi.mocked(other.listMemories).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.restoreAction'] }))
    await screen.findAllByText(t('memory.toast.backupRestored', { purged: 0 }))
    expect(screen.queryByText('Backup restored')).toBeNull()
    await waitFor(() => { expect(port.listMemories).toHaveBeenCalledTimes(before + 2) })
    expect(other.listMemories).toHaveBeenCalledTimes(unrelated)
  })

  it('releases the object URL and reports download dispatch failure instead of success', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('blocked') })
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    try {
      render(<MemorySettingsSection port={makeStubKnowledgePort()} lease={new AbortController().signal} t={t} />)
      fireEvent.click(await screen.findByRole('button', { name: en['memory.toolbar.exportJson'] }))
      expect(await screen.findByText(en['memory.settings.exportError'])).toBeTruthy()
      expect(revoke).toHaveBeenCalledOnce()
      expect(screen.queryByText(/Exported .* memories/)).toBeNull()
    } finally {
      click.mockRestore()
      revoke.mockRestore()
    }
  })
})

describe('what memory costs and why a refresh failed', () => {
  it('shows the hourly use and saves preset or custom limits, recall budgets, custom models, and advanced tuning', async () => {
    const status = {
      ...DEFAULT_STUB_ENGINE_STATUS,
      recallSize: 'auto' as const,
      modelUse: { limit: 240, requests: 7, tokens: 900, byTask: { extract_window: 4, synthesize_community: 3 } },
      pipelineTuning: {
        idleFlushMs: 30_000,
        consolidateTriggerTokens: 24_000,
        maxContextTokens: 48_000,
        rerankCandidates: 96,
        maxGapRounds: 3,
        llmDeadlineMs: 180_000,
        rerankDeadlineMs: 15_000,
        pgMaxConnections: 20,
      },
    }
    const answer = vi.fn(async () => ({ ok: true as const, value: status }))
    const updateEngineSettings = vi.fn(answer)
    const port = makeStubKnowledgePort({ getEngineStatus: answer, updateEngineSettings })
    render(<MemorySettingsSection port={port} lease={new AbortController().signal} t={t} />)
    const use = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-memory-use]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(use.textContent).toContain(t('memory.settings.lastHour', { count: 7 }))
    expect(use.textContent).toContain(t('memory.settings.use.organise', { count: 4 }))
    expect(use.textContent).toContain(en['memory.settings.recallSize.autoHint'])

    // Quick preset pill for hourly limit
    const hourlyGroup = within(use).getByRole('group', { name: en['memory.settings.hourlyLimit'] })
    fireEvent.click(within(hourlyGroup).getByRole('button', { name: en['memory.settings.noLimit'] }))
    await waitFor(() => {
      expect(updateEngineSettings).toHaveBeenCalledWith({ modelCallsPerHour: 0 }, expect.any(AbortSignal))
    })

    // Free custom numeric entry for hourly limit
    const hourlyInput = within(use).getByRole('spinbutton', { name: en['memory.settings.hourlyLimit'] })
    fireEvent.change(hourlyInput, { target: { value: '42' } })
    fireEvent.keyDown(hourlyInput, { key: 'Enter' })
    await waitFor(() => {
      expect(updateEngineSettings).toHaveBeenCalledWith({ modelCallsPerHour: 42 }, expect.any(AbortSignal))
    })

    // Free custom numeric entry for recall token budget
    const recallInput = within(use).getByRole('spinbutton', { name: en['memory.settings.recallSize'] })
    fireEvent.change(recallInput, { target: { value: '4200' } })
    fireEvent.keyDown(recallInput, { key: 'Enter' })
    await waitFor(() => {
      expect(updateEngineSettings).toHaveBeenCalledWith({ recallSize: 4200 }, expect.any(AbortSignal))
    })

    // Free custom provider/model entry for memoryModel
    const customModelInput = within(use).getByLabelText(
      `${en['memory.settings.memoryModel']} (${en['memory.settings.customModelPlaceholder']})`,
    )
    fireEvent.change(customModelInput, { target: { value: 'custom/my-memory-model' } })
    fireEvent.keyDown(customModelInput, { key: 'Enter' })
    await waitFor(() => {
      expect(updateEngineSettings).toHaveBeenCalledWith({
        llmRoleOverrides: {
          router: 'custom/my-memory-model',
          writer: 'custom/my-memory-model',
          resolver: 'custom/my-memory-model',
          judge: 'custom/my-memory-model',
          answer: 'custom/my-memory-model',
        },
      }, expect.any(AbortSignal))
    })

    // Advanced tuning collapsible section with custom numeric input
    const advanced = document.querySelector<HTMLElement>('[data-advanced-tuning]')!
    expect(advanced).not.toBeNull()
    const rerankInput = within(advanced).getByRole('spinbutton', { name: en['memory.settings.tuning.rerankCandidates'] })
    fireEvent.change(rerankInput, { target: { value: '128' } })
    fireEvent.keyDown(rerankInput, { key: 'Enter' })
    await waitFor(() => {
      expect(updateEngineSettings).toHaveBeenCalledWith(
        { pipelineTuning: { rerankCandidates: 128 } },
        expect.any(AbortSignal),
      )
    })
  })

  it('says why the summaries could not be refreshed', async () => {
    const triggerReflect = vi.fn(async () => ({
      ok: true as const, value: { updatedModels: [], failure: 'credential' as const },
    }))
    const port = makeStubKnowledgePort({ triggerReflect }, { snapshot: baseSnapshot })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText(baseFact.statement)
    fireEvent.click(document.querySelector('[data-memory-nav="models"]')!)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.models.refresh'] }))
    const banner = await waitFor(() => {
      const found = document.querySelector('[data-models-refresh-error]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(banner.textContent).toContain(t('memory.models.failure.credential'))
  })
})
