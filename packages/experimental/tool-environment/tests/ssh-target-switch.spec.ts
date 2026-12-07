/**
 * Unit and integration tests for SSH target awareness in `tool-environment`:
 * `status` targetKind/host/latency/health/sshTargets, SSH `forward_port` direct
 * subprocess fallback, and approved `request_change` `switch_target` transitions.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { EnvironmentProvider } from '@moonweaveai/orsus-experimental-environment'
import { createFakeProvider } from '../../environment/tests/support.ts'
import { boot, fakeAgent, type Harness } from './harness.ts'

let harness: Harness | undefined
afterEach(async () => {
  await harness?.dispose()
  harness = undefined
})

const SSH_GPU_IMAGE = `ssh/gpu-box@sha256:${'0'.repeat(64)}`

function mountFakeSsh(h: Harness): {
  readonly sshProvider: ReturnType<typeof createFakeProvider>
  readonly profiles: {
    readonly id: string
    readonly alias: string
    readonly host: string
    readonly port: number
    readonly username: string
    readonly connectionState: 'connected' | 'disconnected'
    readonly lastHealth: { readonly ok: boolean; readonly latencyMs: number; readonly checkedAt: number; readonly remoteOs: string }
  }[]
} {
  const sshProvider = createFakeProvider({ kind: 'ssh', isolation: 'remote', reconfigure: false })
  h.ctx.environments.registerProvider(sshProvider.provider as EnvironmentProvider)
  const profiles = [{
    id: 'prof-gpu',
    alias: 'gpu-box',
    host: 'gpu.example.internal',
    port: 2222,
    username: 'ml',
    connectionState: 'connected' as const,
    lastHealth: { ok: true, latencyMs: 14, checkedAt: 1_700_000_000_000, remoteOs: 'Linux x86_64' },
  }]
  h.ctx.provide('sshProfiles', {
    listProfiles: vi.fn(async () => profiles),
    getProfile: vi.fn((idOrAlias: string) => profiles.find(p => p.id === idOrAlias || p.alias === idOrAlias)),
  } as never)
  return { sshProvider, profiles }
}

describe('tool-environment: SSH status, port forwarding, and switch_target', () => {
  it('reports targetKind, SSH host/latency/health, and available sshTargets in status', async () => {
    harness = await boot()
    mountFakeSsh(harness)
    const { agent } = fakeAgent('s-ssh-status')
    harness.agents.set(agent.id, agent)

    // Unbound status includes targetKind: 'host' and configured sshTargets when ctx.sshProfiles is mounted.
    const unbound = await harness.run(agent, { action: 'status' })
    expect(unbound).toMatchObject({
      action: 'status',
      bound: false,
      targetKind: 'host',
      sshTargets: [{
        id: 'prof-gpu',
        alias: 'gpu-box',
        host: 'gpu.example.internal',
        port: 2222,
        username: 'ml',
        connectionState: 'connected',
      }],
    })

    // Container binding reports targetKind: 'container'.
    await harness.bind(agent)
    const containerStatus = await harness.run(agent, { action: 'status' })
    expect(containerStatus).toMatchObject({
      action: 'status',
      bound: true,
      targetKind: 'container',
      provider: 'docker',
    })

    // Rebind to SSH and confirm targetKind: 'ssh' with host/latency/health metadata.
    await harness.bindings.rebind(
      agent,
      { mode: 'own', request: { provider: 'ssh', image: SSH_GPU_IMAGE } },
      { source: 'command' },
      'command',
    )
    const sshStatus = await harness.run(agent, { action: 'status' })
    expect(sshStatus).toMatchObject({
      action: 'status',
      bound: true,
      targetKind: 'ssh',
      provider: 'ssh',
      image: SSH_GPU_IMAGE,
      ssh: {
        id: 'prof-gpu',
        alias: 'gpu-box',
        host: 'gpu.example.internal',
        port: 2222,
        username: 'ml',
        connectionState: 'connected',
        health: { ok: true, latencyMs: 14, remoteOs: 'Linux x86_64' },
      },
    })
  })

  it('forwards ports over an SSH-bound session using the Agent subprocess service fallback when mcpPlacement is absent', async () => {
    harness = await boot()
    mountFakeSsh(harness)
    const { agent } = fakeAgent('s-ssh-forward')
    harness.agents.set(agent.id, agent)
    await harness.bindings.bind(
      agent,
      { mode: 'own', request: { provider: 'ssh', image: SSH_GPU_IMAGE } },
      { source: 'command' },
    )

    const remoteSubprocess = {
      spawn: vi.fn(async () => ({
        pid: 4242,
        stdin: null,
        stdout: null,
        stderr: null,
        done: Promise.resolve({ outcome: { exitCode: 0, signal: null }, spills: {}, collected: {} }),
        wait: async () => true,
        terminate: async () => {},
      })),
    }
    const presets = harness.ctx.agentPresets as { serviceFor?: ((targetAgent: Agent, key: string) => unknown) | undefined }
    const previousServiceFor = presets.serviceFor
    presets.serviceFor = (targetAgent: Agent, key: string) => (
      targetAgent.id === agent.id && key === 'subprocess' ? remoteSubprocess : undefined
    )
    try {
      const forwarded = await harness.run(agent, { action: 'forward_port', port: 8080 })
      expect(forwarded).toMatchObject({
        action: 'forward_port',
        port: 8080,
        url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
      })

      const stopped = await harness.run(agent, { action: 'forward_port', port: 8080, close: true })
      expect(stopped).toMatchObject({ action: 'forward_port', port: 8080, closed: true })
    } finally {
      presets.serviceFor = previousServiceFor
    }
  })

  it('gates switch_target behind approval, validates target arguments, and switches between host, container, and ssh', async () => {
    harness = await boot()
    mountFakeSsh(harness)
    const { agent } = fakeAgent('s-switch')
    harness.agents.set(agent.id, agent)

    // Refuses switch_target to ssh without sshProfile.
    await expect(harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'ssh',
      reason: 'need gpu',
    })).rejects.toThrow('sshProfile')

    // Refuses unknown SSH profile.
    await expect(harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'ssh',
      sshProfile: 'nonexistent',
      reason: 'need gpu',
    })).rejects.toThrow('was not found')

    // Refuses no-op switch from host to host when unbound.
    await expect(harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'host',
      reason: 'already host',
    })).rejects.toThrow('already executes on the Host target')

    // Refuses execution without recorded approval.
    await expect(harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'ssh',
      sshProfile: 'gpu-box',
      reason: 'run training on remote gpu',
    }, new AbortController().signal, 'call-unapproved')).rejects.toThrow('approval')

    // Approved switch from host -> ssh applies immediately when idle.
    harness.approve(agent, 'call-to-ssh')
    const toSsh = await harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'ssh',
      sshProfile: 'gpu-box',
      reason: 'run training on remote gpu',
    }, new AbortController().signal, 'call-to-ssh')
    expect(toSsh).toMatchObject({
      action: 'request_change',
      change: 'switch_target',
      target: 'ssh',
      sshProfile: 'gpu-box',
      applied: 'applied',
    })
    expect(harness.bindings.current(agent)?.data.provider).toBe('ssh')

    // Approved switch from ssh -> container applies immediately.
    harness.approve(agent, 'call-to-container')
    const toContainer = await harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'container',
      reason: 'local build verification',
    }, new AbortController().signal, 'call-to-container')
    expect(toContainer).toMatchObject({
      action: 'request_change',
      change: 'switch_target',
      target: 'container',
      applied: 'applied',
    })
    expect(harness.bindings.current(agent)?.data.provider).toBe('docker')

    // Approved switch from container -> host releases the binding back to host.
    harness.approve(agent, 'call-to-host')
    const toHost = await harness.run(agent, {
      action: 'request_change',
      change: 'switch_target',
      target: 'host',
      reason: 'return to host workspace',
    }, new AbortController().signal, 'call-to-host')
    expect(toHost).toMatchObject({
      action: 'request_change',
      change: 'switch_target',
      target: 'host',
      applied: 'applied',
    })
    expect(harness.bindings.current(agent)?.data.provider).toBe('host')
    expect(harness.bindings.current(agent)?.data.isolation).toBe('same-world')
  })
})
