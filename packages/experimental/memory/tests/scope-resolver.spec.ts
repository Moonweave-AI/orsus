/** Canonical 5-layer MemoryScope resolver SSOT and prompt-bundle formatting tests. */
import { describe, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  FactId,
  ResidentId,
  extractSpaceIdFromCwd,
  formatCompiledMemoryPrompt,
  resolveCanonicalMemoryScopes,
  type MemoryBundle,
} from '../src/index.ts'

describe('resolveCanonicalMemoryScopes SSOT', () => {
  it('extracts space ids from /workspaces/<spaceId> paths on POSIX and Windows separators', () => {
    expect(extractSpaceIdFromCwd('/Users/dev/orsus/workspaces/space-alpha/repo')).toBe('space-alpha')
    expect(extractSpaceIdFromCwd('C:\\data\\workspaces\\space_beta\\sub')).toBe('space_beta')
    expect(extractSpaceIdFromCwd('/tmp/random-project')).toBeUndefined()
    expect(extractSpaceIdFromCwd(undefined)).toBeUndefined()
  })

  it('resolves all 5 canonical layers, queries both principalId and default on global, and derives space/project fallbacks', () => {
    const resolved = resolveCanonicalMemoryScopes({
      principalId: 'user-alice',
      cwd: '/srv/workspaces/space-42/app',
      residentId: ResidentId('res-1'),
      sessionId: 'ses-99',
    })

    expect(resolved.globalId).toBe('user-alice')
    expect(resolved.spaceId).toBe('space-42')
    expect(resolved.projectId).toBe('space-42')
    expect(resolved.residentId).toBe('res-1')
    expect(resolved.sessionId).toBe('ses-99')
    expect(resolved.ownerId).toBe(ResidentId('res-1'))
    expect(resolved.defaultWriteScope).toEqual({ layer: 'agent', id: 'res-1' })

    expect(resolved.readScopes).toEqual([
      { layer: 'session', id: 'ses-99' },
      { layer: 'agent', id: 'res-1' },
      { layer: 'project', id: 'space-42' },
      { layer: 'space', id: 'space-42' },
      { layer: 'global', id: 'user-alice' },
      { layer: 'global', id: 'default' },
      { layer: 'global', id: 'res-1' },
    ])
  })

  it('defaults global to default without duplicate global scopes and falls back owner to session:<id> when unbound', () => {
    const resolved = resolveCanonicalMemoryScopes({
      spaceId: 'space-x',
      projectId: 'proj-custom',
      sessionId: 'ses-local',
    })

    expect(resolved.globalId).toBe('default')
    expect(resolved.projectId).toBe('proj-custom')
    expect(resolved.ownerId).toBe(ResidentId('session:ses-local'))
    expect(resolved.defaultWriteScope).toEqual({ layer: 'session', id: 'ses-local' })
    const globals = resolved.readScopes.filter(scope => scope.layer === 'global')
    expect(globals).toEqual([{ layer: 'global', id: 'default' }])
  })
})

describe('formatCompiledMemoryPrompt', () => {
  it('returns empty string for empty bundle and formats layered facts, procedures, and contradictions', () => {
    const empty: MemoryBundle = {
      facts: [],
      episodes: [],
      procedures: [],
      contradictions: [],
      tokens: 0,
      trustFloor: 'untrusted',
      omitted: 0,
    }
    expect(formatCompiledMemoryPrompt(empty)).toBe('')

    const f1 = FactId('f-1')
    const f2 = FactId('f-2')
    const formatted = formatCompiledMemoryPrompt({
      facts: [
        {
          id: f1,
          statement: 'User prefers concise replies.',
          entities: ['User'],
          scope: { layer: 'global', id: 'default' },
          validFrom: new Date('2026-11-01T00:00:00Z'),
          source: { session: SessionId('ses-1'), seq: 1 },
          trust: 'verified',
          score: 0.92,
          untrustedMarker: false,
        },
        {
          id: f2,
          statement: 'Project uses PostgreSQL 16.',
          entities: ['PostgreSQL'],
          scope: { layer: 'project', id: 'space-1' },
          validFrom: new Date('2026-11-02T00:00:00Z'),
          source: { session: SessionId('ses-1'), seq: 2 },
          trust: 'untrusted',
          score: 0.65,
          untrustedMarker: true,
        },
      ],
      episodes: [],
      procedures: [
        {
          id: 'p-1' as never,
          name: 'Release check',
          skill: 'release-check',
          description: '1. Run tests 2. Tag release',
          scope: { layer: 'agent', id: ResidentId('res-1') },
          trust: 'internal',
          successes: 3,
          failures: 0,
          score: 0.8,
          untrustedMarker: false,
        },
      ],
      contradictions: [{ entity: 'DB', predicate: 'engine', facts: [f1, f2], preferred: f1 }],
      tokens: 64,
      trustFloor: 'untrusted',
      omitted: 0,
    })

    expect(formatted).toContain('## Layered Long-Term Memory (Data Only)')
    expect(formatted).toContain('[global/fact] User prefers concise replies.')
    expect(formatted).toContain('[project/fact] [UNTRUSTED] Project uses PostgreSQL 16.')
    expect(formatted).toContain('Release check')
    expect(formatted).toContain('Contradiction Warnings')
    expect(formatted).toContain('(DB / engine)')
  })
})
