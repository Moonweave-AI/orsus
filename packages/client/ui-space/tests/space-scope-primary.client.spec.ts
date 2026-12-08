/** Regression tests for deterministic primarySpaceId selection and Space title propagation. */

import { describe, expect, it } from 'vitest'
import { deriveWorkspaceSpaceScope, sameWorkspaceSpaceScope } from '../src/client/space-scope.ts'
import type { SpaceScreen } from '../src/client/store-types.ts'

type SpaceListEntry = SpaceScreen['spaces'][number]

function makeSpace(
  fields: Pick<SpaceListEntry, 'id' | 'title' | 'titleSource' | 'createdAt'>,
): SpaceListEntry {
  return {
    revision: 1,
    homeNodeId: null,
    mountWorkspaceId: null,
    deleted: null,
    archived: false,
    lifecycle: 'active',
    archivedAt: null,
    archivedBy: null,
    createdBy: null,
    settings: {
      revision: 1,
      memberCanReadInherited: true,
      memberCanWriteOwn: true,
      orgStructureMinRole: 'admin',
      agentDefaultRead: 'none',
      guestDefaultRead: 'none',
      agentMayStartRuns: false,
      confirm: { purge: 'confirm', share: 'confirm', publish: 'confirm', crossSpace: 'confirm', edit: 'auto', move: 'auto', restore: 'auto' },
      residency: '',
      samlMetadataUrl: '',
      scimEndpoint: '',
      scimToken: '',
      directoryUrl: '',
      inputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      auditEnabled: true,
    },
    updatedAt: fields.createdAt,
    ...fields,
  }
}

describe('deriveWorkspaceSpaceScope', () => {
  it('anchors primarySpaceId to earliest createdAt even after renaming the initial Space and exposes spaceTitlesById', () => {
    const screen: Pick<SpaceScreen, 'spaceId' | 'spaces' | 'snapshot' | 'bindings' | 'spaceWorkspaces' | 'spaceSessions'> = {
      spaceId: 'space-new',
      spaces: [
        makeSpace({
          id: 'space-new',
          title: 'Research Space',
          titleSource: 'automatic',
          createdAt: '2026-06-15T00:00:00.000Z',
        }),
        makeSpace({
          id: 'space-initial',
          title: 'Renamed Local Space',
          titleSource: 'manual',
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
      ],
      snapshot: null,
      bindings: [],
      spaceWorkspaces: {},
      spaceSessions: {},
    }

    const scope = deriveWorkspaceSpaceScope(screen, [])
    expect(scope.primarySpaceId).toBe('space-initial')
    expect(scope.activeSpaceId).toBe('space-new')
    expect(scope.activeSpaceTitle).toBe('Research Space')
    expect(scope.spaceTitlesById).toEqual({
      'space-new': 'Research Space',
      'space-initial': 'Renamed Local Space',
    })

    const renamed = deriveWorkspaceSpaceScope({
      ...screen,
      spaces: [
        { ...screen.spaces[0]!, title: 'Research Space v2' },
        screen.spaces[1]!,
      ],
    }, [])
    expect(sameWorkspaceSpaceScope(scope, renamed)).toBe(false)
    expect(renamed.activeSpaceTitle).toBe('Research Space v2')
  })
})
