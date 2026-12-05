/** Unit tests for Stage 2 pack installation delegation through `capability_request`. */

import { describe, expect, it } from 'vitest'
import {
  installStage2PackThroughCapabilityRequest,
  MarketBundleError,
  PLACEHOLDER_SHA256_DIGEST,
  requireStage2PackEntry,
  STAGE2_PACK_NAMES,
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
})
