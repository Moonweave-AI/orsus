/** Which approvals may outlast one call, and what an allowance covers. */

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ACTION_CLASSES, AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS, approvalScopesOf, isSensitiveCall, matcherCovers, matcherOf } from '../src/index.ts'
import { ResidentId } from './harness.ts'

const NON_SENSITIVE = ['read', 'write-domain', 'task', 'message-agent'] as const
const SENSITIVE = ['message-human', 'external-send', 'merge-deploy', 'spend', 'workforce'] as const

describe('sensitive calls', () => {
  it('partitions every action class', () => {
    expect([...NON_SENSITIVE, ...SENSITIVE].sort()).toEqual([...ACTION_CLASSES].sort())
  })

  it.each(SENSITIVE)('treats a %s call as sensitive', (actionClass) => {
    expect(isSensitiveCall('save', actionClass)).toBe(true)
    expect(approvalScopesOf('save', actionClass)).toEqual(['once', 'always'])
  })

  it.each(NON_SENSITIVE)('lets a %s call take every scope', (actionClass) => {
    expect(isSensitiveCall('save', actionClass)).toBe(false)
    expect(approvalScopesOf('save', actionClass)).toEqual(['once', 'session', 'hour', 'always'])
  })

  it.each(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code', 'terminal_write', 'terminal_open'])(
    'treats %s as sensitive whatever class it has', (toolName) => {
      expect(isSensitiveCall(toolName, 'write-domain')).toBe(true)
      expect(approvalScopesOf(toolName, 'read')).toEqual(['once', 'always'])
    })
})

describe('the matcher of an approved call', () => {
  it('names the operation when the arguments carry one, preferring `operation` over `action`', () => {
    expect(matcherOf({ operation: 'create', action: 'x' })).toEqual({ kind: 'operation', field: 'operation', value: 'create' })
    expect(matcherOf({ action: 'delete', id: 1 })).toEqual({ kind: 'operation', field: 'action', value: 'delete' })
  })

  it.each([
    ['an empty operation', { operation: '' }],
    ['a non-text operation', { operation: 3 }],
    ['no operation', { path: 'a' }],
    ['no arguments', undefined],
    ['null arguments', null],
    ['text arguments', 'plain'],
  ])('falls back to the exact arguments for %s', (_name, args) => {
    const sha256 = createHash('sha256').update(JSON.stringify(args ?? null)).digest('hex')
    const matcher = matcherOf(args)
    expect(matcher).toEqual({ kind: 'arguments', sha256 })
    expect(matcherCovers(matcher, args)).toBe(true)
  })

  it('covers only the approved operation or arguments', () => {
    expect(matcherCovers(matcherOf({ action: 'create', a: 1 }), { action: 'create', a: 2 })).toBe(true)
    expect(matcherCovers(matcherOf({ action: 'create' }), { action: 'delete' })).toBe(false)
    expect(matcherCovers(matcherOf({ path: 'a' }), { path: 'b' })).toBe(false)
  })
})

describe('approvalScopes of the service', () => {
  const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
  const ada = ResidentId('ada')

  it('judges a tool by the class its declaration gives it', () => {
    service.declare('save', 'write-domain')
    service.declare('mail', 'external-send')
    expect(service.approvalScopes(ada, 'save', {})).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'mail', {})).toEqual(['once', 'always'])
  })

  it('treats shell tools, merges, and undeclared tools as sensitive, and reads and file writes as repeatable', () => {
    expect(service.approvalScopes(ada, 'bash', { command: 'ls' })).toEqual(['once', 'always'])
    expect(service.approvalScopes(ada, 'bash', { command: 'git push' })).toEqual(['once', 'always'])
    expect(service.approvalScopes(ada, 'undeclared', {})).toEqual(['once', 'always'])
    expect(service.approvalScopes(ada, 'read', { file_path: 'a' })).toEqual(['once', 'session', 'hour', 'always'])
    expect(service.approvalScopes(ada, 'write', { file_path: '/outside/a' })).toEqual(['once', 'session', 'hour', 'always'])
  })
})
