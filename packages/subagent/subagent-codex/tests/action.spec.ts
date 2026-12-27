/** What a Codex approval request would do, read from its parameters and the item announced before it. */
import { describe, expect, it } from 'vitest'
import { codexApprovalAction } from '../src/action.ts'

const command = (params: Record<string, unknown>, item?: Record<string, unknown>) =>
  codexApprovalAction('commandExecution', params, item)
const change = (params: Record<string, unknown>, item?: Record<string, unknown>) =>
  codexApprovalAction('fileChange', params, item)

describe('codexApprovalAction', () => {
  it('names the command and its folder, from the request or else from the item', () => {
    expect(command({ command: 'git push', cwd: '/w' })).toEqual({ kind: 'command', command: 'git push', cwd: '/w' })
    expect(command({ command: ['git', 'push'] })).toEqual({ kind: 'command', command: 'git push' })
    expect(command({ command: null }, { command: 'ls', cwd: '/i' })).toEqual({ kind: 'command', command: 'ls', cwd: '/i' })
    for (const params of [{}, { command: [] }, { command: ['a', 1] }, { command: 5 }]) {
      expect(command(params)).toEqual({ kind: 'other', input: params })
    }
  })

  it('names the address of a network request', () => {
    expect(command({ networkApprovalContext: { host: 'example.test', protocol: 'https' } }))
      .toEqual({ kind: 'fetch', url: 'https://example.test' })
    expect(command({ networkApprovalContext: { host: 'example.test' }, command: 'curl' }))
      .toEqual({ kind: 'fetch', url: 'example.test' })
    expect(command({ networkApprovalContext: {}, command: 'curl' })).toEqual({ kind: 'command', command: 'curl' })
  })

  it('names every changed file, move targets and a requested write root', () => {
    const item = { changes: [
      { path: '/w/a', kind: { type: 'update', move_path: '/w/b' } },
      { path: '/w/c', kind: { type: 'update', movePath: '/w/d' } },
      { path: '/w/a', kind: { type: 'add' } },
      'odd', { kind: 'delete' },
    ] }
    expect(change({}, item)).toEqual({ kind: 'write', paths: ['/w/a', '/w/b', '/w/c', '/w/d'] })
    expect(change({ grantRoot: '/w' }, item)).toEqual({ kind: 'write', paths: ['/w/a', '/w/b', '/w/c', '/w/d', '/w'] })
    expect(change({ grantRoot: '/w' })).toEqual({ kind: 'write', paths: ['/w'] })
    for (const odd of [undefined, {}, { changes: 'x' }, { changes: [] }]) {
      expect(change({ itemId: 'i' }, odd)).toEqual({ kind: 'other', input: { itemId: 'i' } })
    }
  })
})
