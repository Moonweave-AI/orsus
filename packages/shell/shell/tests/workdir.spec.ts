/** A tool call runs in the Session directory unless it names its own. */
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveSessionWorkdir } from '../src/index.ts'

describe('resolveSessionWorkdir', () => {
  const never = (): string => { throw new Error('only win32 combines directories this way') }

  it('uses the Session directory without an override', () => {
    expect(resolveSessionWorkdir(undefined, '/work', never, 'linux')).toBe('/work')
    expect(resolveSessionWorkdir(undefined, undefined, never, 'win32')).toBeUndefined()
  })

  it('reads a relative override from the Session directory with POSIX rules outside win32', () => {
    expect(resolveSessionWorkdir('../other', '/work/app', never, 'linux')).toBe('/work/other')
    expect(resolveSessionWorkdir('/tmp', '/work/app', never, 'darwin')).toBe('/tmp')
    expect(resolveSessionWorkdir('app', undefined, never, 'linux')).toBe('app')
  })

  it('lets the caller combine a relative override on win32', () => {
    expect(resolveSessionWorkdir('app', 'C:\\work', (base, path) => `${base}|${path}`, 'win32')).toBe('C:\\work|app')
    expect(resolveSessionWorkdir('app', undefined, never, 'win32')).toBe('app')
    const absolute = resolve(join('any', 'folder'))
    expect(resolveSessionWorkdir(absolute, 'C:\\work', never, 'win32')).toBe(absolute)
  })
})
