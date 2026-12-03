import { describe, expect, it } from 'vitest'
import { ancestors, copyName, fmtSize, fuzzy, kids, kindOf, langOf, pathOf, pathStr } from '../src/client/data.ts'
import type { FNode } from '../src/client/data.ts'
import { file } from './harness.client.ts'

const tree = [
  file('src', { kind: 'folder' }),
  file('auth', { kind: 'folder', parent: 'src' }),
  file('login.ts', { parent: 'auth' }),
  file('README.md', { kind: 'md' }),
] as never as FNode[]

describe('file tree helpers', () => {
  it('derives paths, ancestors and children from parent links', () => {
    expect(pathStr(tree, 'login.ts')).toBe('src/auth/login.ts')
    expect(pathOf(tree, 'missing')).toEqual([])
    expect(ancestors(tree, 'login.ts')).toEqual(['src', 'auth'])
    expect(kids(tree, null).map(f => f.id)).toEqual(['src', 'README.md'])
  })

  it('classifies names and languages', () => {
    expect(kindOf('a.MD')).toBe('md')
    expect(kindOf('a.html')).toBe('html')
    expect(kindOf('a.csv')).toBe('csv')
    expect(kindOf('a.PNG')).toBe('image')
    expect(kindOf('a.ts')).toBe('text')
    expect(langOf(tree[2]!)).toBe('langTypescript')
    expect(langOf(tree[3]!)).toBe('langMarkdown')
    expect(langOf(file('a.tsx') as never as FNode)).toBe('langTsx')
    expect(langOf(file('a.js') as never as FNode)).toBe('langJavascript')
    expect(langOf(file('a.jsx') as never as FNode)).toBe('langJsx')
    expect(langOf(file('a.json') as never as FNode)).toBe('langJson')
    expect(langOf(file('a.css') as never as FNode)).toBe('langCss')
    expect(langOf(file('a.py') as never as FNode)).toBe('langPython')
    expect(langOf(file('a.sh') as never as FNode)).toBe('langShell')
    expect(langOf(file('a.yml') as never as FNode)).toBe('langYaml')
    expect(langOf(file('a.yaml') as never as FNode)).toBe('langYaml')
    expect(langOf(file('dir', { kind: 'folder' }) as never as FNode)).toBe('langFolder')
  })

  it('scores fuzzy matches and formats sizes', () => {
    expect(fuzzy('xyz', 'login.ts')).toBe(-1)
    expect(fuzzy('lt', 'login.ts')).toBeGreaterThan(-1)
    expect(fuzzy('lg', 'a/login.ts')).toBeLessThan(fuzzy('lo', 'a/login.ts'))
    expect([fmtSize(undefined), fmtSize(5), fmtSize(2048), fmtSize(3 * 1048576)]).toEqual(['', '5 B', '2.0 KB', '3.0 MB'])
  })

  it('picks the next free copy name', () => {
    expect(copyName('a.md', () => false)).toBe('a copy.md')
    expect(copyName('a.md', n => n === 'a copy.md')).toBe('a copy 2.md')
    expect(copyName('Makefile', n => n === 'Makefile copy')).toBe('Makefile copy 2')
  })
})
