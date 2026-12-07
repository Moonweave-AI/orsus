/** Unit tests for Stage 2 pack installation delegation through `capability_request`. */

import { describe, expect, it } from 'vitest'
import {
  installStage2PackThroughCapabilityRequest,
  MarketBundleError,
  PLACEHOLDER_SHA256_DIGEST,
  requireStage2PackEntry,
  STAGE2_MARKET_CATALOG,
  STAGE2_PACK_NAMES,
  validateStage2MarketCatalog,
  type CapabilityRequestInvocation,
  type CapabilityRequestToolResult,
} from '../src/index.ts'

async function captureError(run: () => Promise<unknown>): Promise<MarketBundleError> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof MarketBundleError) return error
    throw error
  }
  throw new Error('Expected MarketBundleError')
}

describe('installStage2PackThroughCapabilityRequest', () => {
  it.each(STAGE2_PACK_NAMES)('delegates %s through capability_request with agent scope and verifies outcome', async (packName) => {
    const entry = requireStage2PackEntry(packName)
    const calls: CapabilityRequestInvocation[] = []
    const outcome = await installStage2PackThroughCapabilityRequest({
      pack: packName,
      reason: `Enable ${packName} for target agent`,
      agent: { id: 'agent-target' },
      expectedDigest: entry.digest,
      callId: `call-${packName}`,
      executeCapabilityRequest: (invocation): Promise<CapabilityRequestToolResult> => {
        calls.push(invocation)
        return Promise.resolve({
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              status: 'installed',
              entry: entry.id,
              scope: 'agent',
              packageName: entry.packageName,
              version: entry.version,
              availableFrom: 'your next step',
            }),
          }],
        })
      },
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      callId: `call-${packName}`,
      name: 'capability_request',
      arguments: {
        entry: entry.id,
        scope: 'agent',
        reason: `Enable ${packName} for target agent`,
      },
      agent: { id: 'agent-target' },
    })
    expect(outcome).toEqual({
      status: 'installed',
      entry,
      agentId: 'agent-target',
      scope: 'agent',
      digest: entry.digest,
      packageName: entry.packageName,
      version: entry.version,
    })
  })

  it('fills default reason, callId, packageName, and version when omitted', async () => {
    const entry = requireStage2PackEntry('pack-algorithms')
    const calls: CapabilityRequestInvocation[] = []
    const outcome = await installStage2PackThroughCapabilityRequest({
      pack: entry.id,
      reason: '   ',
      agent: { id: 'agent-1' },
      executeCapabilityRequest: (invocation) => {
        calls.push(invocation)
        return Promise.resolve({
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ status: 'installed', scope: 'agent' }) }],
        })
      },
    })
    expect(calls[0]?.arguments.reason).toBe(`Install pack-algorithms (${entry.version})`)
    expect(calls[0]?.callId).toMatch(/^[0-9a-f-]{36}$/u)
    expect(outcome.packageName).toBe(entry.packageName)
    expect(outcome.version).toBe(entry.version)
  })

  it('fails loud before calling capability_request on unknown pack, unpinned/mismatched digest, or missing agent', async () => {
    let executed = 0
    const neverCalled = (): Promise<CapabilityRequestToolResult> => {
      executed += 1
      return Promise.resolve({ isError: false, content: [] })
    }

    expect((await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-does-not-exist',
      reason: 'test',
      agent: { id: 'agent-1' },
      executeCapabilityRequest: neverCalled,
    }))).code).toBe('MARKET_ENTRY_NOT_FOUND')

    for (const badDigest of ['latest', 'sha256:short', PLACEHOLDER_SHA256_DIGEST]) {
      expect((await captureError(() => installStage2PackThroughCapabilityRequest({
        pack: 'pack-finance',
        reason: 'test',
        agent: { id: 'agent-1' },
        expectedDigest: badDigest,
        executeCapabilityRequest: neverCalled,
      }))).code).toBe('MARKET_DIGEST_INVALID')
    }

    expect((await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-finance',
      reason: 'test',
      agent: { id: 'agent-1' },
      expectedDigest: `sha256:${'f'.repeat(64)}`,
      executeCapabilityRequest: neverCalled,
    }))).code).toBe('MARKET_DIGEST_MISMATCH')

    for (const badAgent of [undefined, { id: '   ' }]) {
      expect((await captureError(() => installStage2PackThroughCapabilityRequest({
        pack: 'pack-finance',
        reason: 'test',
        agent: badAgent,
        executeCapabilityRequest: neverCalled,
      }))).code).toBe('MARKET_TARGET_AGENT_REQUIRED')
    }

    expect(executed).toBe(0)
  })

  it('classifies approval denials and malformed or failing capability_request results', async () => {
    const approvalDenied = await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-hardware',
      reason: 'analyze waveform',
      agent: { id: 'agent-hw' },
      executeCapabilityRequest: () => Promise.resolve({
        isError: true,
        content: [{ type: 'text', text: 'Tool execution rejected by user' }],
      }),
    }))
    expect(approvalDenied.code).toBe('MARKET_APPROVAL_REQUIRED')

    const noChannel = await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-hardware',
      reason: 'analyze waveform',
      agent: { id: 'agent-hw' },
      executeCapabilityRequest: () => Promise.resolve({
        isError: true,
        content: [{ type: 'text', text: 'no approval channel' }],
      }),
    }))
    expect(noChannel.code).toBe('MARKET_APPROVAL_REQUIRED')

    const emptyFailure = await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-hardware',
      reason: 'analyze waveform',
      agent: { id: 'agent-hw' },
      executeCapabilityRequest: () => Promise.resolve({
        isError: true,
        content: [{ type: 'image' }],
      }),
    }))
    expect(emptyFailure.code).toBe('MARKET_INSTALL_FAILED')

    const nonJson = await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-hardware',
      reason: 'analyze waveform',
      agent: { id: 'agent-hw' },
      executeCapabilityRequest: () => Promise.resolve({
        isError: false,
        content: [{ type: 'text', text: 'not-json' }],
      }),
    }))
    expect(nonJson.code).toBe('MARKET_INSTALL_FAILED')

    const nonObject = await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-hardware',
      reason: 'analyze waveform',
      agent: { id: 'agent-hw' },
      executeCapabilityRequest: () => Promise.resolve({
        isError: false,
        content: [{ type: 'text', text: '[]' }],
      }),
    }))
    expect(nonObject.code).toBe('MARKET_INSTALL_FAILED')

    const wrongScope = await captureError(() => installStage2PackThroughCapabilityRequest({
      pack: 'pack-hardware',
      reason: 'analyze waveform',
      agent: { id: 'agent-hw' },
      executeCapabilityRequest: () => Promise.resolve({
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ status: 'installed', scope: 'deployment' }) }],
      }),
    }))
    expect(wrongScope.code).toBe('MARKET_INSTALL_FAILED')
  })

  it('installs a dynamically added 10th pack (pack-robotics) from a validated open catalog through capability_request', async () => {
    const roboticsImageHex = 'd'.repeat(64)
    const roboticsImageDigest = `sha256:${roboticsImageHex}`
    const roboticsPackDigest = `sha256:${'e'.repeat(64)}`
    const customCatalog = validateStage2MarketCatalog({
      ...STAGE2_MARKET_CATALOG,
      images: [
        ...STAGE2_MARKET_CATALOG.images,
        {
          id: 'environment-image:env-robotics@0.1.0',
          name: 'env-robotics',
          kind: 'image',
          publisher: '@moonweaveai',
          version: '0.1.0',
          description: 'Robotics simulation environment.',
          ref: `cantilune/env-robotics@${roboticsImageDigest}`,
          digest: roboticsImageDigest,
          recipeDigest: roboticsImageHex,
          buildStatus: 'recipe-pinned',
          platforms: ['linux/amd64', 'linux/arm64'],
          lazyServices: [],
          permissions: {
            routine: ['execute-in-environment'],
            sensitive: [],
            never: ['physical-actuator-control'],
            network: [],
            filesystem: ['workspace'],
            capabilityTags: ['runs-in-environment'],
          },
        },
      ],
      packs: [
        ...STAGE2_MARKET_CATALOG.packs,
        {
          id: 'pack:@moonweaveai/cantilune-experimental-pack-robotics@0.1.0',
          name: 'pack-robotics',
          kind: 'pack',
          packageName: '@moonweaveai/cantilune-experimental-pack-robotics',
          publisher: '@moonweaveai',
          version: '0.1.0',
          description: 'Robotics domain pack.',
          digest: roboticsPackDigest,
          image: {
            ref: `cantilune/pack-robotics@${roboticsPackDigest}`,
            baseImage: 'env-robotics',
            baseImageDigest: roboticsImageDigest,
          },
          patchPath: 'packages/experimental/pack-robotics/cordis.patch.yml',
          cordisPatch: './cordis.patch.yml',
          suiteExport: './eval',
          skills: ['trajectory-safety'],
          permissions: {
            routine: ['simulate-kinematics'],
            sensitive: ['publish'],
            never: ['physical-actuator-control'],
            network: [],
            filesystem: ['workspace'],
            capabilityTags: ['runs-in-environment'],
          },
          evaluatorResults: {
            suiteId: 'pack-robotics',
            suiteVersion: '1.0.0',
            mode: 'keyless-deterministic',
            verdict: 'pass',
            passed: true,
            passRate: 1,
            taskCount: 6,
            passedTasks: 6,
            costPerTaskUsd: 0.04,
            thresholds: { minPassRate: 0.85, maxCostUsd: 0.5 },
          },
        },
      ],
    })

    const calls: CapabilityRequestInvocation[] = []
    const outcome = await installStage2PackThroughCapabilityRequest({
      pack: 'pack-robotics',
      reason: 'Run kinematic trajectory checks',
      agent: { id: 'agent-robotics' },
      expectedDigest: roboticsPackDigest,
      catalog: customCatalog,
      executeCapabilityRequest: (invocation) => {
        calls.push(invocation)
        return Promise.resolve({
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              status: 'installed',
              scope: 'agent',
              packageName: '@moonweaveai/cantilune-experimental-pack-robotics',
              version: '0.1.0',
            }),
          }],
        })
      },
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.arguments).toEqual({
      entry: 'pack:@moonweaveai/cantilune-experimental-pack-robotics@0.1.0',
      scope: 'agent',
      reason: 'Run kinematic trajectory checks',
    })
    expect(outcome).toMatchObject({
      status: 'installed',
      agentId: 'agent-robotics',
      scope: 'agent',
      digest: roboticsPackDigest,
      packageName: '@moonweaveai/cantilune-experimental-pack-robotics',
      version: '0.1.0',
    })
  })
})
