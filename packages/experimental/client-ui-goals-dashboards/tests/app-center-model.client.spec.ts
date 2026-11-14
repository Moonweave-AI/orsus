/** Draft checks and failure copy for the app center. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { appCenterGaps } from '../src/app-center/gaps.ts'
import {
  actionChoice, addedKey, blankServer, blankSync, draftFrom, failureKey, issueKey, ownerChoice, requestFrom, splitResidents,
} from '../src/app-center/model.ts'
import { POLICY_ISSUES } from '../src/app-center/policy.ts'
import type { AppCenterView } from '../src/app-center/types.ts'

const limits = { maxServers: 4, maxResidents: 4, maxSyncFields: 4 }

function view(patch: Partial<AppCenterView> = {}): AppCenterView {
  return {
    mcpServers: [{ serverName: 'files', actionClass: 'read', allowedResidents: ['ada', 'beau'] }],
    syncFields: [{ tool: 'linear', field: 'status', owner: 'external' }],
    gaps: appCenterGaps(), limits, writable: true, revision: '9:abc', withheld: false, ...patch,
  }
}

describe('app center row keys', () => {
  it('keeps added rows distinct from loaded rows, so editing or removing one cannot touch another', () => {
    const draft = draftFrom(view({
      mcpServers: [
        { serverName: 'a', actionClass: 'read', allowedResidents: [] },
        { serverName: 'b', actionClass: 'read', allowedResidents: [] },
      ],
      syncFields: [
        { tool: 't1', field: 'f', owner: 'space' },
        { tool: 't2', field: 'f', owner: 'space' },
      ],
    }))
    const servers = [...draft.servers, blankServer(addedKey('server', 1)), blankServer(addedKey('server', 2))]
    const sync = [...draft.sync, blankSync(addedKey('sync', 1)), blankSync(addedKey('sync', 2))]
    expect(new Set(servers.map(row => row.key)).size).toBe(servers.length)
    expect(new Set(sync.map(row => row.key)).size).toBe(sync.length)
    const edited = servers.map(row => row.key === addedKey('server', 1) ? { ...row, serverName: 'new' } : row)
    expect(edited.filter(row => row.serverName === 'new')).toHaveLength(1)
    expect(servers.filter(row => row.key !== addedKey('server', 1))).toHaveLength(3)
  })
})

describe('app center draft', () => {
  it('copies a view into rows and checks them before a save', () => {
    const draft = draftFrom(view())
    expect(draft.servers).toEqual([{ key: 'loaded-server-0', serverName: 'files', actionClass: 'read', residents: 'ada, beau' }])
    expect(draft.sync).toEqual([{ key: 'loaded-sync-0', tool: 'linear', field: 'status', owner: 'external' }])
    expect(splitResidents(' ada, beau\ncy ')).toEqual(['ada', 'beau', 'cy'])
    expect(splitResidents('  ')).toEqual([])
    expect(blankServer('s')).toEqual({ key: 's', serverName: '', actionClass: 'external-send', residents: '' })
    expect(blankSync('f')).toEqual({ key: 'f', tool: '', field: '', owner: 'space' })
    expect(actionChoice('task')).toBe('task')
    expect(actionChoice('nope')).toBeUndefined()
    expect(ownerChoice('space')).toBe('space')
    expect(ownerChoice('both')).toBeUndefined()
    const body = requestFrom(draft, '9:abc', limits)
    expect(body).toMatchObject({ ok: true, revision: '9:abc' })
    const invalid = requestFrom({ ...draft, servers: [{ ...draft.servers[0]!, serverName: 'bad name' }] }, '9:abc', limits)
    expect(invalid).toEqual({ ok: false, issue: 'server-name' })
    for (const issue of POLICY_ISSUES) expect(issueKey(issue)).toBe(`issue.${issue}`)
  })

  it('maps controller failures onto dictionary keys', () => {
    expect(failureKey(new RemoteError('app-center/unauthenticated', 'x', { reason: 'missing-invocation' }))).toBe('error.unauthenticated')
    expect(failureKey(new RemoteError('app-center/forbidden', 'x', { reason: 'principal' }))).toBe('error.forbidden')
    expect(failureKey(new RemoteError('app-center/conflict', 'x', { expected: '1', actual: '2' }))).toBe('error.conflict')
    expect(failureKey(new RemoteError('app-center/read-only', 'x', { reason: 'settings-absent' }))).toBe('error.readOnly')
    expect(failureKey(new RemoteError('app-center/invalid', 'x', { reason: 'server-name' }))).toBe('issue.server-name')
    expect(failureKey(new RemoteError('app-center/invalid', 'x', { reason: 'nope' }))).toBe('error.invalid')
    expect(failureKey(new RemoteError('gateway/internal', 'x', {}))).toBe('error.generic')
  })
})
