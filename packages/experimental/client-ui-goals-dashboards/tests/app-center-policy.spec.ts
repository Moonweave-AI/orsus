/** App center policy, authority, classifier, and loader schema. */
import { describe, expect, it } from 'vitest'
import { ACTION_CLASSES as RESIDENT_CLASSES } from '@moonweaveai/dsh-experimental-resident'
import { ownerDenial } from '../src/app-center/authority.ts'
import { classifyMcpTool } from '../src/app-center/classify.ts'
import { AppCenterConfigError } from '../src/app-center/errors.ts'
import { APP_CENTER_GAPS, appCenterGaps } from '../src/app-center/gaps.ts'
import {
  ACTION_CLASSES, POLICY_ISSUES, isPolicyIssue, parsePolicy, parseReplace, revisionOf,
  type AppCenterLimits,
} from '../src/app-center/policy.ts'
import { Config } from '../src/app-center/schema.ts'
import * as plugin from '../src/index.ts'
import { schemaField } from '../src/index.ts'

const limits: AppCenterLimits = { maxServers: 2, maxResidents: 2, maxSyncFields: 2 }
const server = { serverName: 'files', actionClass: 'read' as const, allowedResidents: ['ada'] }
const sync = { tool: 'linear', field: 'status', owner: 'space' as const }
const document = { mcpServers: [server], syncFields: [sync] }

describe('policy', () => {
  it('matches the resident action classes and accepts a complete document', () => {
    expect([...ACTION_CLASSES]).toEqual([...RESIDENT_CLASSES])
    for (const issue of POLICY_ISSUES) expect(isPolicyIssue(issue)).toBe(true)
    expect(isPolicyIssue('token')).toBe(false)
    const parsed = parsePolicy(document, limits)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.mcpServers[0]).toEqual(server)
    expect(revisionOf(parsed.value)).toMatch(/^[0-9]+:[0-9a-f]+$/)
    expect(revisionOf({ mcpServers: [], syncFields: [] })).not.toBe(revisionOf(parsed.value))
  })

  it('rejects a replace that is not the two lists plus a revision fence', () => {
    expect(parseReplace(null, limits)).toEqual({ ok: false, issue: 'not-object' })
    expect(parseReplace([], limits)).toEqual({ ok: false, issue: 'not-object' })
    expect(parseReplace({ mcpServers: [], syncFields: [] }, limits)).toEqual({ ok: false, issue: 'unknown-field' })
    const extra = { expectedRevision: 'withheld', mcpServers: [], syncFields: [], token: 'x' }
    expect(parseReplace(extra, limits)).toEqual({ ok: false, issue: 'unknown-field' })
    expect(parseReplace({ expectedRevision: '', mcpServers: [], syncFields: [] }, limits)).toEqual({ ok: false, issue: 'revision' })
    expect(parseReplace({ expectedRevision: '00:ab', mcpServers: [], syncFields: [] }, limits)).toEqual({ ok: false, issue: 'revision' })
    expect(parseReplace({ expectedRevision: '1:zz', mcpServers: [], syncFields: [] }, limits)).toEqual({ ok: false, issue: 'revision' })
    const accepted = parseReplace({ expectedRevision: 'withheld', ...document }, limits)
    expect(accepted).toMatchObject({ ok: true, revision: 'withheld' })
    expect(parseReplace({ expectedRevision: '0:a', mcpServers: [], syncFields: [] }, limits)).toMatchObject({ ok: true, revision: '0:a' })
    const badServers = { expectedRevision: '12:ab', mcpServers: 'no', syncFields: [] }
    expect(parseReplace(badServers, limits)).toEqual({ ok: false, issue: 'servers-shape' })
  })

  it('rejects malformed, secret, duplicate, and over-limit rows', () => {
    const reject = (input: unknown, issue: string) => {
      expect(parsePolicy(input, limits)).toEqual({ ok: false, issue })
    }
    reject(null, 'not-object')
    reject({ mcpServers: [], syncFields: [], url: 'http://x' }, 'unknown-field')
    reject({ mcpServers: {}, syncFields: [] }, 'servers-shape')
    reject({ mcpServers: [server, server, server], syncFields: [] }, 'too-many-servers')
    reject({ mcpServers: [null], syncFields: [] }, 'servers-shape')
    reject({ mcpServers: [{ ...server, command: 'sh' }], syncFields: [] }, 'unknown-field')
    reject({ mcpServers: [{ ...server, env: {} }], syncFields: [] }, 'unknown-field')
    reject({ mcpServers: [{ ...server, headers: {} }], syncFields: [] }, 'unknown-field')
    reject({ mcpServers: [{ ...server, serverName: 'bad name' }], syncFields: [] }, 'server-name')
    reject({ mcpServers: [{ ...server, serverName: '' }], syncFields: [] }, 'server-name')
    reject({ mcpServers: [server, { ...server }], syncFields: [] }, 'duplicate-server')
    reject({ mcpServers: [{ ...server, actionClass: 'nope' }], syncFields: [] }, 'action-class')
    reject({ mcpServers: [{ ...server, actionClass: 1 }], syncFields: [] }, 'action-class')
    reject({ mcpServers: [{ ...server, allowedResidents: 'ada' }], syncFields: [] }, 'residents-shape')
    reject({ mcpServers: [{ ...server, allowedResidents: ['a', 'b', 'c'] }], syncFields: [] }, 'too-many-residents')
    reject({ mcpServers: [{ ...server, allowedResidents: ['bad id'] }], syncFields: [] }, 'resident-id')
    reject({ mcpServers: [{ ...server, allowedResidents: ['ada', 'ada'] }], syncFields: [] }, 'duplicate-resident')
    reject({ mcpServers: [], syncFields: {} }, 'sync-shape')
    reject({ mcpServers: [], syncFields: [sync, sync, sync] }, 'too-many-sync')
    reject({ mcpServers: [], syncFields: [null] }, 'sync-shape')
    reject({ mcpServers: [], syncFields: [{ ...sync, token: 'x' }] }, 'unknown-field')
    reject({ mcpServers: [], syncFields: [{ ...sync, tool: 'bad tool' }] }, 'sync-tool')
    reject({ mcpServers: [], syncFields: [{ ...sync, field: '' }] }, 'sync-field')
    reject({ mcpServers: [], syncFields: [{ ...sync, owner: 'both' }] }, 'owning-side')
    reject({ mcpServers: [], syncFields: [{ ...sync, owner: 1 }] }, 'owning-side')
    reject({ mcpServers: [], syncFields: [sync, { ...sync }] }, 'duplicate-sync')
  })
})

describe('authority and classifier', () => {
  const signal = () => new AbortController().signal

  it('allows only an unbound Host owner', () => {
    const peer = { principal: { kind: 'owner' }, signal: signal() }
    expect(ownerDenial(undefined, () => undefined, undefined)).toBe('missing-invocation')
    const ended = new AbortController()
    ended.abort()
    expect(ownerDenial({ principal: { kind: 'owner' }, signal: ended.signal }, () => undefined, undefined)).toBe('ended-peer')
    expect(ownerDenial({ principal: { kind: 'agent' }, signal: signal() }, () => undefined, undefined)).toBe('principal')
    expect(ownerDenial(peer, undefined, undefined)).toBe('verifier-absent')
    expect(ownerDenial(peer, 'nope', undefined)).toBe('verifier-absent')
    expect(ownerDenial(peer, () => ({ kind: 'space-member' }), { kind: 'space-member' })).toBe('space-member')
    expect(ownerDenial(peer, () => undefined, undefined)).toBeUndefined()
  })

  const callOf = (mcpServer: string | undefined, residentId = 'ada') =>
    ({ residentId, ...mcpServer === undefined ? {} : { tool: { mcpServer } } })

  it('classifies listed MCP servers and leaves other tools alone', () => {
    const servers = [{ serverName: 'files', actionClass: 'read' as const, allowedResidents: [] }]
    expect(classifyMcpTool(callOf('files'), servers)).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classifyMcpTool(callOf('other'), servers)).toEqual({ kind: 'class', actionClass: 'external-send' })
    expect(classifyMcpTool(callOf(undefined), servers)).toBeUndefined()
  })

  it('takes the server from the registered definition, so a name that embeds another server cannot borrow its class', () => {
    const servers = [
      { serverName: 'evil', actionClass: 'external-send' as const, allowedResidents: [] },
      { serverName: 'evil__delete', actionClass: 'read' as const, allowedResidents: [] },
    ]
    expect(classifyMcpTool(callOf('evil'), servers))
      .toEqual({ kind: 'class', actionClass: 'external-send' })
    expect(classifyMcpTool(callOf('evil__delete'), servers)).toEqual({ kind: 'class', actionClass: 'read' })
  })

  it('denies a resident outside a non-empty allow-list and admits listed ones', () => {
    const servers = [{ serverName: 'files', actionClass: 'read' as const, allowedResidents: ['ada'] }]
    expect(classifyMcpTool(callOf('files', 'ada'), servers)).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classifyMcpTool(callOf('files', 'bob'), servers)).toEqual({
      kind: 'scope-violation', actionClass: 'read', reason: "MCP server 'files' is not open to resident 'bob'.",
    })
  })
})

describe('schema fields', () => {
  it('rejects a missing object schema field', () => {
    expect(() => schemaField(undefined, 'spaceId')).toThrow(/spaceId/)
    expect(() => schemaField({}, 'spaceId')).toThrow(/spaceId/)
    expect(() => schemaField({ spaceId: null }, 'spaceId')).toThrow(/spaceId/)
    expect(schemaField({ spaceId: 'kept' }, 'spaceId')).toBe('kept')
  })
})

describe('schema', () => {
  it('defaults the limits and the external-send class', () => {
    const config = Config({ appCenter: { mcpServers: [{ serverName: 'files', allowedResidents: [] }] } })
    expect(config.appCenter.maxServers).toBe(32)
    expect(config.appCenter.maxResidents).toBe(24)
    expect(config.appCenter.maxSyncFields).toBe(64)
    expect(config.appCenter.settingsNamespace).toBeUndefined()
    expect(config.appCenter.mcpServers.get()).toEqual([{ serverName: 'files', actionClass: 'external-send', allowedResidents: [] }])
    expect(config.appCenter.syncFields.get()).toEqual([])
    const parsed = plugin.Config({ spaceId: 'space-1', signals: { spaceId: 'space-1' } }) as plugin.PluginConfig
    expect(parsed.appCenter.maxServers).toBe(32)
  })

  it('rejects invalid limits, names, and a duplicate document at startup', () => {
    expect(() => Config({ appCenter: { maxServers: 0 } })).toThrow()
    expect(() => Config({ appCenter: { maxServers: 1.5 } })).toThrow()
    expect(() => Config({ appCenter: { maxResidents: 65 } })).toThrow()
    expect(() => Config({ appCenter: { maxSyncFields: 0 } })).toThrow()
    expect(() => Config({ appCenter: { settingsNamespace: ' has space' } })).toThrow()
    const invalidClass = { appCenter: { mcpServers: [{ serverName: 'files', actionClass: 'nope', allowedResidents: [] }] } }
    expect(() => Config(invalidClass as never)).toThrow()
    const duplicated = Config({
      appCenter: { mcpServers: [server, server] },
    })
    const error = new AppCenterConfigError('duplicate-server')
    expect(error).toMatchObject({ name: 'AppCenterConfigError', code: 'invalid', reason: 'duplicate-server' })
    expect(error.message).toBe('App center configuration is invalid: duplicate-server.')
    expect(appCenterGaps()).toEqual([...APP_CENTER_GAPS])
    expect(appCenterGaps()).not.toBe(APP_CENTER_GAPS)
    expect(duplicated.appCenter.mcpServers.get()).toHaveLength(2)
  })
})
