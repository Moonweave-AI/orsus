import { describe, expect, it } from 'vitest'
import {
  formatReadableSessionTitle,
  formatReadableWorkspaceName,
  isOpaqueIdentifier,
} from '../src/readable-names.ts'

describe('readable-names SSOT', () => {
  it('detects UUIDs, internal prefixes, chat handles, and default-workspace as opaque identifiers', () => {
    expect(isOpaqueIdentifier('550e8400-e29b-41d4-a716-446655440000')).toBe(true)
    expect(isOpaqueIdentifier('550e8400e29b41d4a716446655440000')).toBe(true)
    expect(isOpaqueIdentifier('resident-550e8400-e29b-41d4-a716-446655440000')).toBe(true)
    expect(isOpaqueIdentifier('session-1234abcd')).toBe(true)
    expect(isOpaqueIdentifier('ses-abcdef01')).toBe(true)
    expect(isOpaqueIdentifier('sess-abcdef01')).toBe(true)
    expect(isOpaqueIdentifier('local-owner-abc')).toBe(true)
    expect(isOpaqueIdentifier('account-42')).toBe(true)
    expect(isOpaqueIdentifier('chat:team-general')).toBe(true)
    expect(isOpaqueIdentifier('default-workspace')).toBe(true)
    expect(isOpaqueIdentifier('DEFAULT-WORKSPACE')).toBe(true)

    expect(isOpaqueIdentifier('default')).toBe(true)
    expect(isOpaqueIdentifier('workspace')).toBe(true)
    expect(isOpaqueIdentifier('')).toBe(false)
    expect(isOpaqueIdentifier('   ')).toBe(false)
    expect(isOpaqueIdentifier('Release checklist')).toBe(false)
    expect(isOpaqueIdentifier('orsus')).toBe(false)
  })

  it('sanitizes session titles without leaking opaque identifiers', () => {
    expect(formatReadableSessionTitle('  Quarterly planning  ')).toBe('Quarterly planning')
    expect(formatReadableSessionTitle('Orion · automation:550e8400-e29b-41d4-a716-446655440000')).toBe('Orion')
    expect(formatReadableSessionTitle('automation:550e8400-e29b-41d4-a716-446655440000', 'Task')).toBe('Task')
    expect(formatReadableSessionTitle('My automation: notes')).toBe('My automation: notes')
    expect(formatReadableSessionTitle(undefined)).toBe('')
    expect(formatReadableSessionTitle('   ')).toBe('')
    expect(formatReadableSessionTitle('resident-550e8400-e29b-41d4-a716-446655440000')).toBe('')
    expect(formatReadableSessionTitle('550e8400-e29b-41d4-a716-446655440000', 'Untitled')).toBe('Untitled')
    expect(formatReadableSessionTitle('default-workspace', 'New chat')).toBe('New chat')
    expect(formatReadableSessionTitle('default', 'New chat')).toBe('New chat')
  })

  it('formats workspace paths and maps default-workspace, default, or Space UUIDs to Space title or fallback', () => {
    expect(formatReadableWorkspaceName('/Users/dev/.orsus/workspaces/default', { spaceTitle: '本地空间', fallback: '默认工作区' })).toBe('本地空间')
    expect(formatReadableWorkspaceName('default', { fallback: '默认工作区' })).toBe('默认工作区')
    expect(formatReadableWorkspaceName('default-workspace', { fallback: '默认工作区' })).toBe('默认工作区')
    expect(formatReadableWorkspaceName('default-workspace', { spaceTitle: '个人空间', fallback: '默认工作区' })).toBe('个人空间')
    expect(formatReadableWorkspaceName('/Users/dev/.orsus/workspaces/550e8400-e29b-41d4-a716-446655440000', {
      spaceTitle: '研发空间',
      fallback: '默认工作区',
    })).toBe('研发空间')
    expect(formatReadableWorkspaceName('/Users/dev/.orsus/workspaces/550e8400-e29b-41d4-a716-446655440000', {
      fallback: 'Default workspace',
    })).toBe('Default workspace')
    expect(formatReadableWorkspaceName('/Users/dev/projects/orsus/', { fallback: 'Default workspace' })).toBe('orsus')
    expect(formatReadableWorkspaceName('C:\\projects\\demo\\', { fallback: 'Default workspace' })).toBe('demo')
    expect(formatReadableWorkspaceName('Product / Design', { fallback: 'Default workspace' })).toBe('Product / Design')
  })
})
