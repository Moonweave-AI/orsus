/** Project labels: readable folder names, Space titles, and opaque paths kept out of sight. */
import { describe, expect, it } from 'vitest'
import { workspaceHoverTitle, workspaceName } from '../src/client/skeleton/workspace-display.ts'

describe('workspaceName', () => {
  it('uses the folder name, a known Space title for a Space path, and the fallback for opaque folders', () => {
    expect(workspaceName('/Users/me/web', 'Project')).toBe('web')
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(workspaceName(`/data/spaces/${id}`, 'Project', { spaceTitlesById: { [id]: 'Acme' } })).toBe('Acme')
    expect(workspaceName(`/data/spaces/${id}`, 'Project', {
      activeSpaceId: id.toUpperCase(), activeSpaceTitle: 'Beta',
    })).toBe('Beta')
    expect(workspaceName(`/data/spaces/${id}`, 'Project')).toBe('Project')
  })
})

describe('workspaceHoverTitle', () => {
  it('shows the path, or the label when the path holds only an internal segment', () => {
    expect(workspaceHoverTitle('/Users/me/web', 'web')).toBe('/Users/me/web')
    expect(workspaceHoverTitle('/data/default-workspace', 'Project')).toBe('Project')
  })
})
