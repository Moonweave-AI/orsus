/** Which approvals may outlast one call, and what an allowance covers. */

import { describe, expect, it } from 'vitest'
import { ACTION_CLASSES, AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS, approvalScopesOf, isSensitiveCall, matcherCovers, matcherOf } from '../src/index.ts'
import { ResidentId } from './harness.ts'

const NON_SENSITIVE = ['read', 'write-domain', 'task', 'message-agent'] as const
const SENSITIVE = ['message-human', 'external-send', 'merge-deploy', 'spend', 'workforce'] as const

describe('approval scopes and sensitivity classification', () => {
  it('partitions every action class', () => {
    expect([...NON_SENSITIVE, ...SENSITIVE].sort()).toEqual([...ACTION_CLASSES].sort())
  })

  it.each(SENSITIVE)('treats a %s call as sensitive while still offering session, hour, and always scopes', (actionClass) => {
    expect(isSensitiveCall('save', actionClass)).toBe(true)
    expect(approvalScopesOf('save', actionClass)).toEqual(['once', 'session', 'hour', 'always'])
  })

  it.each(NON_SENSITIVE)('lets a %s call take every scope', (actionClass) => {
    expect(isSensitiveCall('save', actionClass)).toBe(false)
    expect(approvalScopesOf('save', actionClass)).toEqual(['once', 'session', 'hour', 'always'])
  })

  it.each(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code', 'terminal_write', 'terminal_open'])(
    'treats %s as sensitive while allowing session, hour, and always scopes', (toolName) => {
      expect(isSensitiveCall(toolName, 'write-domain')).toBe(true)
      expect(approvalScopesOf(toolName, 'read')).toEqual(['once', 'session', 'hour', 'always'])
    })
})

describe('the matcher of an approved call', () => {
  it('scopes allowances by tool rather than hashing exact arguments', () => {
    for (const args of [
      { operation: 'create', action: 'x' },
      { action: 'delete', id: 1 },
      { path: 'a' },
      undefined,
      null,
      'plain',
    ]) {
      const matcher = matcherOf(args)
      expect(matcher).toEqual({ kind: 'any' })
      expect(matcherCovers(matcher, args)).toBe(true)
    }
    expect(matcherCovers(matcherOf({ path: 'a.txt' }), { path: 'b.txt' })).toBe(true)
    expect(matcherCovers(matcherOf({ command: 'ls' }), { command: 'pnpm test' })).toBe(true)
  })

  it('still honors explicit legacy operation and arguments matchers when evaluated', () => {
    expect(matcherCovers({ kind: 'operation', field: 'action', value: 'create' }, { action: 'create', a: 2 })).toBe(true)
    expect(matcherCovers({ kind: 'operation', field: 'action', value: 'create' }, { action: 'delete' })).toBe(false)
  })
})

describe('approvalScopes of the service', () => {
  const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
  const ada = ResidentId('ada')

  it('offers session, hour, and always scopes for declared and undeclared tools alike', () => {
    service.declare('save', 'write-domain')
    service.declare('mail', 'external-send')
    expect(service.approvalScopes(ada, 'save', {})).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'mail', {})).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'bash', { command: 'ls' })).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'bash', { command: 'git push' })).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'undeclared', {})).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'read', { file_path: 'a' })).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'write', { file_path: '/outside/a' })).toEqual(['once', 'session', 'hour', 'always'])
  })
})
