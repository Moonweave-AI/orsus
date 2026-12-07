/** Unit and end-to-end tests for `createPackInstaller` and all nine Stage 2 domain packs through `capability_request`. */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { ToolCallId } from '@moonweaveai/cantilune-llm'
import { scopeOf } from '@moonweaveai/cantilune-scope'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@moonweaveai/cantilune-user-approval/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentOn, contribution, declare, harness, plugin } from '../../../preset/agent-preset-registry/tests/harness.ts'
import {
  createStage2MarketCapabilitySource,
  installStage2PackThroughCapabilityRequest,
  MarketBundleError,
  PLACEHOLDER_SHA256_DIGEST,
  requireStage2PackEntry,
  STAGE2_PACK_NAMES,
  type Stage2PackName,
} from '../../plugin-market-bundle/src/index.ts'
import {
  CapabilityEntryId,
  capabilityEntryId,
  CapabilityError,
  Config,
  createCapabilityCatalogPlugin,
  createPackInstaller,
  PACK_OVERLAY_LAYER,
  type CapabilityEntry,
  type CapabilitySource,
  type InstallRequest,
  type PresetPort,
  type ResolvedPackOverlay,
} from '../src/index.ts'
import { fetchTransport } from '../src/transport.ts'
import { fakeAgent, NOW } from './install-support.ts'

const PIN = `sha256:${'a'.repeat(64)}`
const OTHER_PIN = `sha256:${'b'.repeat(64)}`

function packEntry(overrides: Partial<CapabilityEntry> = {}): CapabilityEntry {
  const version = overrides.version ?? '0.2.1-rc.2'
  const name = overrides.name ?? '@moonweaveai/cantilune-experimental-pack-finance'
  return {
    id: capabilityEntryId('pack', name, version),
    kind: 'pack',
    name,
    description: 'Finance domain pack',
    publisher: 'moonweaveai',
    publisherEvidence: 'catalog',
    version,
    digest: PIN,
    permissions: ['runs-in-environment', 'effect:read', 'never:trade'],
    network: [],
    credentials: [],
    costNotes: '',
    ...overrides,
  }
}

async function expectCapabilityError(run: () => Promise<unknown>): Promise<CapabilityError> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof CapabilityError) return error
    throw error
  }
  throw new Error('Expected CapabilityError')
}

describe('createPackInstaller unit coverage', () => {
  const signal = new AbortController().signal

  function makeInstaller(options: {
    presetsMounted?: boolean
    resolve?: (entry: CapabilityEntry) => ResolvedPackOverlay | undefined
    onOverlay?: (overlay: { isolate: readonly string[]; rows: readonly unknown[] } | undefined) => Promise<void>
  } = {}) {
    const overlays: Array<{ overlay: { isolate: readonly string[]; rows: readonly unknown[] } | undefined; layer: string | undefined }> = []
    const presets: PresetPort = {
      overlay: async (_ctx, overlay, layer) => {
        overlays.push({ overlay, layer })
        await options.onOverlay?.(overlay)
      },
    }
    const resolvePack = options.resolve ?? ((entry: CapabilityEntry): ResolvedPackOverlay => ({
      digest: entry.digest ?? PIN,
      rows: [{ id: `row-${entry.name}`, name: plugin('contribute'), config: { tool: `tool_${entry.name}` } }],
      isolate: ['packService'],
    }))
    const installer = createPackInstaller({
      presets: () => (options.presetsMounted === false ? undefined : presets),
      resolvePack,
    })
    return { installer, overlays }
  }

  function requestOf(overrides: Partial<InstallRequest> = {}): InstallRequest {
    return {
      entry: packEntry(),
      scope: 'agent',
      agent: fakeAgent().agent,
      ...overrides,
    }
  }

  it('previews agent-scoped pack install with pinned digest and rejects invalid digest, scope, missing presets, or mismatch', () => {
    const { installer } = makeInstaller()
    const preview = installer.preview(requestOf())
    expect(preview.changes[0]).toContain(PIN)
    expect(preview.changes[1]).toContain('requesting Agent\'s preset composition only')

    for (const badDigest of [undefined, 'latest', 'sha256:short', PLACEHOLDER_SHA256_DIGEST]) {
      expect(() => installer.preview(requestOf({ entry: packEntry({ digest: badDigest }) }))).toThrow(
        expect.objectContaining({ code: 'CAPABILITY_DIGEST_MISMATCH' }),
      )
    }

    expect(() => installer.preview(requestOf({ scope: 'deployment' }))).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_SCOPE_DENIED' }),
    )

    expect(() => makeInstaller({ presetsMounted: false }).installer.preview(requestOf())).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_SCOPE_DENIED' }),
    )

    expect(() => makeInstaller({ resolve: () => undefined }).installer.preview(requestOf())).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_INSTALL_UNSUPPORTED' }),
    )

    expect(() => makeInstaller({ resolve: () => ({ digest: OTHER_PIN, rows: [] }) }).installer.preview(requestOf())).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_DIGEST_MISMATCH' }),
    )
  })

  it('mounts pack rows on the requesting Agent only, accumulates multiple packs, and rejects duplicate installs', async () => {
    const { installer, overlays } = makeInstaller()
    const agent = fakeAgent().agent
    const first = packEntry({ name: '@moonweaveai/cantilune-experimental-pack-finance' })
    const second = packEntry({ name: '@moonweaveai/cantilune-experimental-pack-science' })

    expect(await installer.install({ entry: first, scope: 'agent', agent }, signal)).toEqual({
      packageName: first.name,
      version: first.version,
    })
    expect(overlays).toHaveLength(1)
    expect(overlays[0]?.layer).toBe(PACK_OVERLAY_LAYER)
    expect(overlays[0]?.overlay?.rows).toHaveLength(1)

    expect((await expectCapabilityError(() => installer.install({ entry: first, scope: 'agent', agent }, signal))).code).toBe(
      'CAPABILITY_ALREADY_INSTALLED',
    )

    const noIsolate = makeInstaller({
      resolve: entry => ({ digest: entry.digest ?? PIN, rows: [{ id: 'r', name: plugin('contribute'), config: { tool: 't' } }] }),
    })
    await noIsolate.installer.install({ entry: first, scope: 'agent', agent: fakeAgent().agent }, signal)
    expect(noIsolate.overlays[0]?.overlay?.isolate).toEqual([])

    await installer.install({ entry: second, scope: 'agent', agent }, signal)
    expect(overlays).toHaveLength(2)
    expect(overlays[1]?.overlay?.rows).toHaveLength(2)
  })

  it('fails closed on missing presets, invalid or mismatched digest, missing overlay, overlay errors, and cancellation rollback', async () => {
    expect((await expectCapabilityError(() => makeInstaller({ presetsMounted: false }).installer.install(requestOf(), signal))).code).toBe(
      'CAPABILITY_INSTALL_FAILED',
    )

    const missingDigest = requestOf({ entry: packEntry({ digest: undefined }) })
    expect((await expectCapabilityError(() => makeInstaller().installer.install(missingDigest, signal))).code).toBe(
      'CAPABILITY_DIGEST_MISMATCH',
    )

    const missingOverlay = makeInstaller({ resolve: () => undefined }).installer
    expect((await expectCapabilityError(() => missingOverlay.install(requestOf(), signal))).code).toBe(
      'CAPABILITY_INSTALL_FAILED',
    )

    const mismatchedOverlay = makeInstaller({ resolve: () => ({ digest: OTHER_PIN, rows: [] }) }).installer
    expect((await expectCapabilityError(() => mismatchedOverlay.install(requestOf(), signal))).code).toBe(
      'CAPABILITY_DIGEST_MISMATCH',
    )

    const overlayFail = makeInstaller({ onOverlay: () => Promise.reject(new Error('mount failed')) })
    expect((await expectCapabilityError(() => overlayFail.installer.install(requestOf(), signal))).code).toBe(
      'CAPABILITY_INSTALL_FAILED',
    )

    // Already aborted before install starts.
    await expect(makeInstaller().installer.install(requestOf(), AbortSignal.abort(new Error('pre-aborted')))).rejects.toThrow('pre-aborted')

    // Aborted while overlay rejects.
    const abortDuringError = new AbortController()
    const errorWhileAborted = makeInstaller({
      onOverlay: () => {
        abortDuringError.abort(new Error('aborted-on-error'))
        return Promise.reject(new Error('ignored'))
      },
    })
    await expect(errorWhileAborted.installer.install(requestOf(), abortDuringError.signal)).rejects.toThrow('aborted-on-error')

    // Aborted during activation triggers rollback (both first pack -> undefined and second pack -> previous overlay).
    const agent = fakeAgent().agent
    const first = packEntry({ name: '@moonweaveai/cantilune-experimental-pack-finance' })
    const second = packEntry({ name: '@moonweaveai/cantilune-experimental-pack-science' })
    const abortFirst = new AbortController()
    let calls = 0
    const rollbackFirst = makeInstaller({
      onOverlay: () => {
        calls += 1
        if (calls === 1) abortFirst.abort(new Error('cancel-first'))
        return Promise.resolve()
      },
    })
    await expect(rollbackFirst.installer.install({ entry: first, scope: 'agent', agent }, abortFirst.signal)).rejects.toThrow('cancel-first')
    expect(rollbackFirst.overlays).toHaveLength(2)
    expect(rollbackFirst.overlays[1]?.overlay).toBeUndefined()

    const abortSecond = new AbortController()
    let secondCalls = 0
    const rollbackSecond = makeInstaller({
      onOverlay: () => {
        secondCalls += 1
        if (secondCalls === 2) abortSecond.abort(new Error('cancel-second'))
        return Promise.resolve()
      },
    })
    await rollbackSecond.installer.install({ entry: first, scope: 'agent', agent }, signal)
    await expect(rollbackSecond.installer.install({ entry: second, scope: 'agent', agent }, abortSecond.signal)).rejects.toThrow('cancel-second')
    expect(rollbackSecond.overlays).toHaveLength(3)
    expect(rollbackSecond.overlays[2]?.overlay?.rows).toHaveLength(1)

    // Rollback itself failing reports CAPABILITY_INSTALL_FAILED.
    const abortRollbackFail = new AbortController()
    let failCalls = 0
    const rollbackFail = makeInstaller({
      onOverlay: () => {
        failCalls += 1
        if (failCalls === 1) {
          abortRollbackFail.abort(new Error('cancel-trigger'))
          return Promise.resolve()
        }
        return Promise.reject(new Error('rollback-broken'))
      },
    })
    expect((await expectCapabilityError(() => rollbackFail.installer.install(requestOf(), abortRollbackFail.signal))).code).toBe(
      'CAPABILITY_INSTALL_FAILED',
    )
  })
})

describe('Stage 2 all nine domain packs end-to-end through capability_request and human approval', () => {
  let ctx: Context | undefined
  afterEach(async () => {
    await ctx?.fiber.dispose()
    ctx = undefined
    vi.restoreAllMocks()
  })

  function packToolName(packName: Stage2PackName): string {
    return `${packName.replaceAll('-', '_')}_active`
  }

  async function bootStage2Harness(options: { tamperPack?: Stage2PackName } = {}) {
    const context = await harness()
    ctx = context
    await context.plugin(ApprovalService)
    await declare(context, contribution('standard'))
    const clock = createFakeClock(NOW)
    await context.plugin(
      createCapabilityCatalogPlugin({ clock, transport: fetchTransport }),
      Config({ install: { allowDeploymentScope: false, timeoutSeconds: 60 } }),
    )
    const stage2Source = createStage2MarketCapabilitySource()
    const typedSource: CapabilitySource = {
      ...stage2Source,
      read: async (signal) => {
        const reading = await stage2Source.read(signal)
        return {
          entries: reading.entries.map(entry => ({
            ...entry,
            id: CapabilityEntryId(entry.id),
          })),
          rejected: reading.rejected,
        }
      },
    }
    context.capabilities.registerSource(typedSource)
    context.capabilityInstalls.registerInstaller(createPackInstaller({
      presets: () => context.get('agentPresets'),
      resolvePack: (entry) => {
        const matched = STAGE2_PACK_NAMES.map(name => requireStage2PackEntry(name)).find(pack => pack.id === entry.id)
        if (matched === undefined) return undefined
        const digest = options.tamperPack === matched.name ? `sha256:${'f'.repeat(64)}` : matched.digest
        return {
          digest,
          rows: [{
            id: `${matched.name}-row`,
            name: plugin('contribute'),
            config: { tool: packToolName(matched.name) },
          }],
        }
      },
    }))
    await context.capabilities.refresh()

    const asked: string[] = []
    const requests: ApprovalRequestEvent[] = []
    const setHumanDecision = (outcome: ApprovalOutcome) => {
      return context.on('approval/request', (request) => {
        asked.push(request.reason ?? '')
        requests.push(request)
        context.approval.noteDecision(request, { by: 'owner-alice', source: 'inbox' })
        return Promise.resolve(outcome)
      })
    }

    const createAgent = async (id: string): Promise<Agent> => {
      const created = await agentOn(context, id, 'standard')
      created.session.append('turn/start', { turn: 1 })
      return created
    }

    const toolNames = (target: Agent): string[] =>
      context.tools.schemas(scopeOf(target.ctx)).map(schema => schema.name)

    const executeCapabilityRequest = (invocation: {
      callId: string
      name: 'capability_request'
      arguments: { entry: string; scope: 'agent'; reason: string }
      agent: Agent
      signal: AbortSignal
    }) => context.tools.execute({
      callId: invocation.callId as ToolCallId,
      name: invocation.name,
      arguments: invocation.arguments,
      agent: invocation.agent,
      signal: invocation.signal,
    })

    return { ctx: context, asked, requests, setHumanDecision, createAgent, toolNames, executeCapabilityRequest }
  }

  it.each(STAGE2_PACK_NAMES)(
    'requires human approval for %s and installs only into the target agent preset, leaving sibling agent untouched',
    async (packName) => {
      const h = await bootStage2Harness()
      const target = await h.createAgent(`target-${packName}`)
      const sibling = await h.createAgent(`sibling-${packName}`)
      const pack = requireStage2PackEntry(packName)
      const markerTool = packToolName(packName)

      // 1. Catalog search returns the pack with publisher, version, digest, permissions, and evaluator results.
      const found = await h.ctx.tools.execute({
        callId: `find-${packName}` as ToolCallId,
        name: 'capability_find',
        arguments: { query: packName, kind: 'pack' },
        agent: target,
        signal: new AbortController().signal,
      })
      expect(found.isError).toBe(false)
      expect(JSON.stringify(found.content)).toContain(pack.id)
      expect(JSON.stringify(found.content)).toContain(pack.digest)

      expect(h.toolNames(target)).not.toContain(markerTool)
      expect(h.toolNames(sibling)).not.toContain(markerTool)

      // 2. Without any approval channel, installation fails closed and mutates neither agent.
      await expect(installStage2PackThroughCapabilityRequest({
        pack: packName,
        reason: `Test unapproved install of ${packName}`,
        agent: target,
        executeCapabilityRequest: h.executeCapabilityRequest,
      })).rejects.toMatchObject({ code: 'MARKET_APPROVAL_REQUIRED' })
      expect(h.toolNames(target)).not.toContain(markerTool)
      expect(h.toolNames(sibling)).not.toContain(markerTool)

      // 3. When human denies the approval prompt, neither target nor sibling preset changes.
      const stopDeny = h.setHumanDecision('rejected')
      await expect(installStage2PackThroughCapabilityRequest({
        pack: packName,
        reason: `Test denied install of ${packName}`,
        agent: target,
        executeCapabilityRequest: h.executeCapabilityRequest,
      })).rejects.toMatchObject({ code: 'MARKET_APPROVAL_REQUIRED' })
      stopDeny()
      expect(h.asked).toHaveLength(1)
      expect(h.asked[0]).toContain(pack.id)
      expect(h.asked[0]).toContain(pack.digest)
      expect(h.toolNames(target)).not.toContain(markerTool)
      expect(h.toolNames(sibling)).not.toContain(markerTool)
      expect(target.session.snapshotEvents().some(event => event.type === 'capability/installed')).toBe(false)

      // 4. When human approves via inbox, ONLY the target agent's preset gains the pack overlay; sibling stays untouched.
      const stopApprove = h.setHumanDecision('allowed-once')
      const outcome = await installStage2PackThroughCapabilityRequest({
        pack: packName,
        reason: `Approved install of ${packName} for target only`,
        agent: target,
        expectedDigest: pack.digest,
        executeCapabilityRequest: h.executeCapabilityRequest,
      })
      stopApprove()

      expect(outcome).toMatchObject({
        status: 'installed',
        agentId: target.id,
        scope: 'agent',
        digest: pack.digest,
        packageName: pack.packageName,
        version: pack.version,
      })
      expect(h.requests.at(-1)?.freshApproval).toBe(true)

      // Target agent has the pack tool and can invoke it; sibling agent on the SAME preset has zero changes!
      expect(h.toolNames(target)).toContain(markerTool)
      expect(h.toolNames(sibling)).not.toContain(markerTool)
      const invoked = await h.ctx.tools.execute({
        callId: `use-${packName}` as ToolCallId,
        name: markerTool,
        arguments: {},
        agent: target,
        signal: new AbortController().signal,
      })
      expect(invoked.isError).toBe(false)

      const installedEvent = target.session.snapshotEvents().find(event => event.type === 'capability/installed')
      expect(installedEvent?.data).toMatchObject({
        entry: pack.id,
        kind: 'pack',
        scope: 'agent',
        preset: 'standard',
        digest: pack.digest,
        approvedBy: 'owner-alice',
      })
      expect(sibling.session.snapshotEvents().some(event => event.type === 'capability/installed')).toBe(false)
    },
  )

  it('fails loud on unknown pack, tampered overlay digest, or missing target agent without prompting a human', async () => {
    const h = await bootStage2Harness({ tamperPack: 'pack-finance' })
    h.setHumanDecision('allowed-once')
    const target = await h.createAgent('target-tamper')
    const sibling = await h.createAgent('sibling-tamper')

    // Unknown pack fails with MarketBundleError before touching capability_request.
    await expect(installStage2PackThroughCapabilityRequest({
      pack: 'pack-nonexistent',
      reason: 'unknown pack',
      agent: target,
      executeCapabilityRequest: h.executeCapabilityRequest,
    })).rejects.toThrow(MarketBundleError)

    // Missing target agent fails with MARKET_TARGET_AGENT_REQUIRED.
    await expect(installStage2PackThroughCapabilityRequest({
      pack: 'pack-science',
      reason: 'missing agent',
      agent: undefined,
      executeCapabilityRequest: h.executeCapabilityRequest,
    })).rejects.toMatchObject({ code: 'MARKET_TARGET_AGENT_REQUIRED' })

    // Tampered pack overlay digest is rejected by the pack installer's preview before asking any human!
    await expect(installStage2PackThroughCapabilityRequest({
      pack: 'pack-finance',
      reason: 'tampered digest',
      agent: target,
      executeCapabilityRequest: h.executeCapabilityRequest,
    })).rejects.toMatchObject({ code: 'MARKET_INSTALL_FAILED' })

    expect(h.asked).toEqual([])
    expect(h.toolNames(target)).not.toContain(packToolName('pack-finance'))
    expect(h.toolNames(sibling)).not.toContain(packToolName('pack-finance'))
  })
})
