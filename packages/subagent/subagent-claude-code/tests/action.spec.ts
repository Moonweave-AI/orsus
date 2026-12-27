/** What a Claude Code tool call would do, as its `canUseTool` input says it. */
import { describe, expect, it } from 'vitest'
import { claudeCodeAction } from '../src/action.ts'

const act = (tool: string, input: unknown) => claudeCodeAction(tool, input, '/work')

describe('claudeCodeAction', () => {
  it('names commands, written files, read places, and addresses', () => {
    expect(act('Bash', { command: 'git push' })).toEqual({ kind: 'command', command: 'git push', cwd: '/work' })
    for (const tool of ['Write', 'Edit', 'MultiEdit']) {
      expect(act(tool, { file_path: '/work/a' })).toEqual({ kind: 'write', paths: ['/work/a'] })
    }
    expect(act('NotebookEdit', { notebook_path: '/work/n.ipynb' })).toEqual({ kind: 'write', paths: ['/work/n.ipynb'] })
    expect(act('Read', { file_path: '/etc/hosts' })).toEqual({ kind: 'read', paths: ['/etc/hosts'] })
    expect(act('WebFetch', { url: 'https://example.test' })).toEqual({ kind: 'fetch', url: 'https://example.test' })
    expect(act('Grep', { pattern: '../x', path: '/var' })).toEqual({ kind: 'read', paths: ['/var'] })
    expect(act('LS', {})).toEqual({ kind: 'read', paths: ['/work'] })
    expect(act('Glob', { pattern: 'src/**/*.ts' })).toEqual({ kind: 'read', paths: ['/work'] })
    expect(act('Glob', {})).toEqual({ kind: 'read', paths: ['/work'] })
  })

  it('also names a Glob pattern that leaves the searched folder', () => {
    for (const pattern of ['/etc/*', '~/.ssh/*', 'C:\\Users\\*', 'a/../../*']) {
      expect(act('Glob', { pattern })).toEqual({ kind: 'read', paths: ['/work', pattern] })
    }
  })

  it('calls anything it cannot read `other`, with the input as sent', () => {
    for (const [tool, input] of [
      ['Bash', { command: 7 }], ['Write', {}], ['NotebookEdit', { file_path: '/a' }], ['Read', { file_path: '' }],
      ['WebFetch', {}], ['mcp__mail__send', { to: 'x' }], ['constructor', { a: 1 }], ['Bash', null], ['Bash', 'ls'],
    ] as const) {
      expect(act(tool, input)).toEqual({ kind: 'other', input })
    }
  })
})
