/** What an ACP permission request would do, read from the tool call's own fields. */
import { describe, expect, it } from 'vitest'
import { acpAction } from '../src/action.ts'

describe('acpAction', () => {
  it('names a command only when the harness sent one', () => {
    expect(acpAction({ rawInput: { command: 'git push', cwd: '/w' } }, 'execute'))
      .toEqual({ kind: 'command', command: 'git push', cwd: '/w' })
    expect(acpAction({ rawInput: { command: 'rm', args: ['-rf', '/'] } }, 'execute'))
      .toEqual({ kind: 'command', command: 'rm -rf /' })
    expect(acpAction({ rawInput: { command: ['ls', '-l'] } }, 'execute')).toEqual({ kind: 'command', command: 'ls -l' })
    for (const rawInput of [undefined, 'git push', [], {}, { command: '' }, { command: [] }, { command: 'rm', args: [1] }]) {
      expect(acpAction({ rawInput }, 'execute')).toEqual({ kind: 'other', input: rawInput })
    }
    expect(acpAction({ rawInput: { command: 'create' } }, 'other')).toEqual({ kind: 'other', input: { command: 'create' } })
  })

  it('names written and read files from diffs, locations, and path fields', () => {
    const call = {
      content: [{ type: 'diff', path: '/w/a' }, { type: 'content' }, 'odd', { type: 'diff' }],
      locations: [{ path: '/w/a' }, { path: '/w/b' }, null],
      rawInput: { file_path: '/w/c', destination: '/w/d', path: 3 },
    }
    expect(acpAction(call, 'unknown')).toEqual({ kind: 'write', paths: ['/w/a', '/w/b', '/w/c', '/w/d'] })
    for (const kind of ['edit', 'delete', 'move']) {
      expect(acpAction({ locations: [{ path: '/x' }] }, kind)).toEqual({ kind: 'write', paths: ['/x'] })
      expect(acpAction({ locations: 'odd' }, kind)).toEqual({ kind: 'other', input: undefined })
    }
    for (const kind of ['read', 'search']) {
      expect(acpAction({ rawInput: { path: '/x' } }, kind)).toEqual({ kind: 'read', paths: ['/x'] })
      expect(acpAction({}, kind)).toEqual({ kind: 'other', input: undefined })
    }
  })

  it('names a fetched address, and calls everything else `other`', () => {
    expect(acpAction({ rawInput: { url: 'https://example.test' } }, 'fetch'))
      .toEqual({ kind: 'fetch', url: 'https://example.test' })
    expect(acpAction({ rawInput: { query: 'x' } }, 'fetch')).toEqual({ kind: 'other', input: { query: 'x' } })
    expect(acpAction({ locations: [{ path: '/x' }] }, 'think')).toEqual({ kind: 'other', input: undefined })
  })
})
