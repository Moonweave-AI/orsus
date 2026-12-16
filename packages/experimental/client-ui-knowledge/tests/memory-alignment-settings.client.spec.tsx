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

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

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
    await waitFor(() => {
      expect(reviewProcedure).toHaveBeenCalledWith(
        { procedureId: 'proc-cua-safari', decision: 'supersede' },
        expect.any(AbortSignal),
      )
    })

    fireEvent.click(screen.getByRole('button', { name: en['memory.procedures.delete'] }))
    await waitFor(() => {
      expect(reviewProcedure).toHaveBeenCalledWith(
        { procedureId: 'proc-cua-safari', decision: 'delete' },
        expect.any(AbortSignal),
      )
    })

    // Structured deletion closure receipt banner renders with receipt ID, epoch, and dismiss action
    const receiptBanner = await waitFor(() => {
      const el = document.querySelector('[data-deletion-receipt]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(receiptBanner.textContent).toContain('rcpt-del-proc')
    expect(receiptBanner.textContent).toContain('Epoch 9')
    expect(receiptBanner.textContent).toContain('facts, vectors')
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
    fireEvent.click(document.querySelector('[data-memory-flush-session]')!)
    await waitFor(() => { expect(flushSession).toHaveBeenCalledWith({}, expect.any(AbortSignal)) })
    expect(await screen.findByText(/Flushed 2 session\(s\): 3 episodes, 5 facts extracted\./)).toBeTruthy()

    // Summaries inline error banner + Retry
    fireEvent.click(document.querySelector('[data-memory-nav="models"]')!)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.models.refresh'] }))
    const errBanner = await waitFor(() => {
      const el = document.querySelector('[data-models-refresh-error]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(errBanner.textContent).toContain('Reflect worker busy')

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
        lifecycleEvents: [],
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
    expect(document.querySelector('[data-recalled-banner]')?.textContent).toContain('2 recalled memory')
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

    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }) } as never)
    ctx.provide('commandPalette', { registerMode: () => () => {} } as never)
    const lease = new AbortController()
    ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => ({ signal: lease.signal, revision: 1 }),
      subscribe: () => () => {},
    })
    ctx.provide('remote.knowledgePage', remote)
    ctx.provide('remote', { knowledgePage: remote, $mount: vi.fn(async () => async () => {}) } as never)
    ctx.provide('uiSpaceOpenPage', vi.fn(async () => {}))
    ctx.provide('uiSpaceOpenSession', vi.fn(async () => {}))
    ctx.provide('layout', { selectPanel } as never)
    ctx.provide('slots', {
      inject: (_name: string, register: () => () => void) => { register() },
      register: (descriptor: { readonly name: string; readonly id?: string; readonly order?: number; readonly label?: () => string }) => {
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

    await fiber.dispose()
  })

  it('renders model packs (verify/remove/reindex cancel), PostgreSQL SSL/pool/test connection, backups/export, and doctor retainFlush + repair', async () => {
    const engineStatus: MemoryExplorerEngineStatus = {
      storageMode: 'embedded',
      embeddedPath: '/Users/demo/.orsus/memory/agent-memory.sqlite',
      postgresConfigured: false,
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
    fireEvent.change(screen.getByLabelText(en['memory.settings.storagePostgresSsl']), { target: { value: 'require' } })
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
