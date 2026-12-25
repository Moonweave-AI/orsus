import { describe, expect, it } from 'vitest'
import { workspaceRecordId, workspaceRecordPath } from '../src/workspace-record.ts'

describe('workspace record reads', () => {
  it('prefers path over cwd and id over workspaceId, trimmed', () => {
    expect(workspaceRecordPath({ path: ' /a ', cwd: '/b' })).toBe('/a')
    expect(workspaceRecordPath({ path: ' ', cwd: ' /b ' })).toBe('/b')
    expect(workspaceRecordId({ id: ' one ', workspaceId: 'two' })).toBe('one')
    expect(workspaceRecordId({ id: '', workspaceId: ' two ' })).toBe('two')
  })

  it('returns undefined for a missing record or blank fields', () => {
    expect(workspaceRecordPath(undefined)).toBeUndefined()
    expect(workspaceRecordPath({ cwd: '' })).toBeUndefined()
    expect(workspaceRecordId(undefined)).toBeUndefined()
    expect(workspaceRecordId({})).toBeUndefined()
  })
})
