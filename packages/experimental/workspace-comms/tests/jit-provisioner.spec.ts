/** Runtime JIT capability provisioner: admits core Space/research + domain-pack tools on turn start and releases on turn end. */
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import { createJitProvisioner } from '../src/jit-provisioner.ts'

describe('createJitProvisioner', () => {
  it('admits workspace-domain, scholar, and domain-pack tools for active turns and releases them on turn/end', () => {
    const ctx = new Context()
    const workspaceActDef = { name: 'workspace_act', description: 'act', parameters: {}, execute: vi.fn() }
    const feedSearchDef = { name: 'feed_search', description: 'feed', parameters: {}, execute: vi.fn() }
    const packScienceDef = { name: 'science_calc', description: 'calc', parameters: {}, execute: vi.fn() }
    const unrelatedDef = { name: 'other_tool', description: 'other', parameters: {}, execute: vi.fn() }

    const defs = new Map<string, typeof workspaceActDef>([
      ['workspace_act', workspaceActDef],
      ['feed_search', feedSearchDef],
      ['science_calc', packScienceDef],
      ['other_tool', unrelatedDef],
    ])
    const attestations = new Map<object, { plugin: string; effect: 'read' | 'write' | 'varies'; intrinsic: boolean }>([
      [workspaceActDef, { plugin: '@moonweaveai/cantilune-experimental-workspace-domain', effect: 'write', intrinsic: false }],
      [feedSearchDef, { plugin: '@moonweaveai/cantilune-feed-collector', effect: 'read', intrinsic: false }],
      [packScienceDef, { plugin: '@moonweaveai/cantilune-experimental-pack-science', effect: 'read', intrinsic: false }],
      [unrelatedDef, { plugin: '@moonweaveai/cantilune-unrelated', effect: 'write', intrinsic: false }],
    ])

    const disposedPlugins: string[] = []
    const admissions: { plugin: string; open: () => boolean; toolNames: string[] }[] = []

    ctx.provide('tools', {
      schemas: () => [...defs.keys()].map(name => ({ name })),
      get: (name: string) => defs.get(name),
      attestedEffect: (def: object) => attestations.get(def),
    } as never)
    ctx.provide('residentToolPolicy', {
      admit: (req: { plugin: string; open: () => boolean; tools: readonly { definition: { name: string } }[] }) => {
        admissions.push({ plugin: req.plugin, open: req.open, toolNames: req.tools.map(t => t.definition.name) })
        return () => { disposedPlugins.push(req.plugin) }
      },
    } as never)
    ctx.provide('residents', {
      get: () => ({ id: ResidentId('res-1'), state: 'active' }),
    } as never)

    const sessionId = SessionId('sess-1')
    const residentId = ResidentId('res-1')
    const provisioner = createJitProvisioner(ctx, sid => sid === sessionId ? residentId : undefined)

    const count = provisioner.admitForTurn(sessionId, residentId, 'create space doc and run science calc')
    expect(count).toBe(3)
    expect(admissions.map(a => a.plugin).sort()).toEqual([
      '@moonweaveai/cantilune-experimental-pack-science',
      '@moonweaveai/cantilune-experimental-workspace-domain',
      '@moonweaveai/cantilune-feed-collector',
    ])
    expect(admissions.every(a => a.open())).toBe(true)

    provisioner.releaseTurn(sessionId)
    expect(admissions.every(a => !a.open())).toBe(true)
    expect(disposedPlugins.sort()).toEqual([
      '@moonweaveai/cantilune-experimental-pack-science',
      '@moonweaveai/cantilune-experimental-workspace-domain',
      '@moonweaveai/cantilune-feed-collector',
    ])

    provisioner.dispose()
  })
})
