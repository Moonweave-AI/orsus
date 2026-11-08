import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const packageRoot = resolve(import.meta.dirname, '..')
const entryPath = join(packageRoot, 'lib/client.js')

describe('terminal client artifacts', () => {
  it.skipIf(!existsSync(entryPath))('keeps xterm outside the startup bundle', () => {
    const entry = readFileSync(entryPath, 'utf8')
    const lazyChunks = [...entry.matchAll(/require\.async\("(\.\/client[^"/]*\.js)"\)/gu)].map(match => match[1])
    expect(lazyChunks).toEqual([expect.stringMatching(/^\.\/client\.terminal-[\w-]+\.js$/u)])
    const [terminalSpecifier] = lazyChunks
    if (terminalSpecifier === undefined) throw new Error('Terminal lazy chunk reference is missing')
    const terminalPath = join(packageRoot, 'lib', terminalSpecifier.slice(2))
    expect(existsSync(terminalPath)).toBe(true)
    const terminal = readFileSync(terminalPath, 'utf8')
    expect(entry).not.toMatch(/\brequire\("\.\/client[^"/]*\.js"\)/u)
    expect([...terminal.matchAll(/require\("(\.\/client[^"/]*\.js)"\)/gu)].map(match => match[1]))
      .toEqual([])
    expect(entry).not.toContain('/@xterm+xterm@')
    expect(terminal).toContain('/@xterm+xterm@')
  })
})
