/** The lab copy codemod turns inline bilingual pairs into a typed locale dictionary. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  assignKeys, collectSources, extractLabCopy, parseArguments, renderLocales, rewriteLabCalls, run,
} from './extract-lab-i18n.ts'

const page = `
import { useT } from '../prefs'
export function Home() {
  const t = useT()
  const name = 'Ada'
  const n = 3
  return <div title={t('首页', 'Home')}>{t('等你处理', 'Needs you')}{t(\`你好，\${name}\`, \`Hello, \${name}\`)}
    <b>{t(\`\${n} 项\`, \`\${n} items\`)}</b></div>
}
`

describe('extractLabCopy', () => {
  it('finds t(zh, en) calls with literal and template arguments in source order', () => {
    const { pairs, skipped } = extractLabCopy(page)
    expect(skipped).toEqual([])
    expect(pairs.map(pair => [pair.zh, pair.en, pair.form])).toEqual([
      ['首页', 'Home', 'call'], ['等你处理', 'Needs you', 'call'], ['你好，{name}', 'Hello, {name}', 'call'], ['{n} 项', '{n} items', 'call'],
    ])
    expect(pairs[2]?.params).toEqual([{ name: 'name', expression: 'name' }])
    expect(pairs[0]?.line).toBe(7)
  })

  it('names substitutions by property or falls back to numbered placeholders', () => {
    const { pairs } = extractLabCopy('const x = t(`${a.owner.name} 完成`, `${a.owner.name} done`); const y = t(`${f(1)} 项`, `${f(1)} items`)')
    expect(pairs.map(pair => pair.en)).toEqual(['{name} done', '{p1} items'])
    expect(pairs[1]?.params).toEqual([{ name: 'p1', expression: 'f(1)' }])
  })

  it('renames a repeated placeholder that stands for two different expressions', () => {
    const { pairs } = extractLabCopy('t(`${a.id} 与 ${b.id}`, `${a.id} and ${b.id}`)', 'a.ts')
    expect(pairs[0]?.en).toBe('{id} and {p2}')
    expect(pairs[0]?.params.map(param => param.name)).toEqual(['id', 'p2'])
  })

  it('merges languages that order the same substitutions differently', () => {
    const { pairs, skipped } = extractLabCopy('t(`${b} 在 ${a}`, `${a} in ${b}`)', 'a.ts')
    expect(skipped).toEqual([])
    expect(pairs[0]?.zh).toBe('{b} 在 {a}')
    expect(pairs[0]?.en).toBe('{a} in {b}')
    expect(pairs[0]?.params.map(param => param.expression)).toEqual(['b', 'a'])
  })

  it('finds object pairs and tuples typed Bi', () => {
    const { pairs } = extractLabCopy("const NAV = { home: { zh: '首页', en: 'Home' } }; const g: Bi = ['目标', 'Goals']; const h = ['收件箱', 'Inbox'] as Bi; const k = ['a', 'b']")
    expect(pairs.map(pair => [pair.form, pair.en])).toEqual([['object', 'Home'], ['tuple', 'Goals'], ['tuple', 'Inbox']])
  })

  it('finds tuples satisfying Bi and ignores other satisfies targets', () => {
    const { pairs } = extractLabCopy("const a = ['一', 'One'] satisfies Bi; const b = ['二', 'Two'] satisfies Other; const c = ['三', 'Three'] as const", 'a.ts')
    expect(pairs.map(pair => pair.en)).toEqual(['One'])
  })

  it('skips pairs that are not static text and pairs whose languages substitute different values', () => {
    const { pairs, skipped } = extractLabCopy("t(label, 'X'); t('甲', other); t(`${a} 个`, `${b} items`); t(`${a} 个`, 'items'); t('x', 'y', 'z')")
    expect(pairs).toEqual([])
    expect(skipped.map(skip => skip.reason)).toEqual([
      'expected a string, found Identifier', 'expected a string, found Identifier',
      'the two languages substitute different values', 'the two languages substitute different values',
    ])
  })

  it('leaves objects with extra properties and calls to other functions alone', () => {
    expect(extractLabCopy("const a = { zh: '甲', en: 'A', id: 1 }; u('乙', 'B'); const t2 = x.t('丙', 'C')").pairs).toEqual([])
  })

  it('uses the TS grammar for .ts files', () => {
    expect(extractLabCopy("const v = <string>'x'; t('甲', 'A')", 'a.ts').pairs).toHaveLength(1)
  })
})

describe('assignKeys and renderLocales', () => {
  it('shares a key between equal pairs and numbers colliding stems', () => {
    const { entries, keyOf } = assignKeys([
      { zh: '首页', en: 'Home' }, { zh: '首页', en: 'Home' }, { zh: '家', en: 'Home' }, { zh: '一二三四五六', en: 'One two three four five six seven' },
      { zh: '？', en: '?' }, { zh: '{n} 项', en: '{n} items' },
    ])
    expect(entries.map(entry => entry.key)).toEqual(['home', 'home2', 'oneTwoThreeFourFive', 'copy', 'items'])
    expect(keyOf({ zh: '首页', en: 'Home' })).toBe('home')
    expect(keyOf({ zh: '家', en: 'Home' })).toBe('home2')
  })

  it('renders a dictionary module with a key union checked against the English dictionary', () => {
    const text = renderLocales('space-chat', [{ key: 'home', zh: '首页', en: "It's home" }, { key: 'items', zh: '{n} 项', en: '{n} items' }])
    expect(text).toBe([
      '/** `space-chat` dictionaries extracted from the design lab. */',
      '',
      '/** Locale namespace of this page. */',
      "export const NS = 'space-chat'",
      '',
      '/** Simplified Chinese dictionary and key source. */',
      'export const zh = {',
      "  'home': '首页',",
      "  'items': '{n} 项',",
      '} satisfies Record<string, string>',
      '',
      '/** Keys of the `space-chat` namespace. */',
      'export type SpaceChatKey = keyof typeof zh',
      '',
      '/** English dictionary, checked complete against the Chinese key set. */',
      'export const en = {',
      "  'home': 'It\\'s home',",
      "  'items': '{n} items',",
      '} satisfies Record<SpaceChatKey, string>',
      '',
    ].join('\n'))
  })
})

describe('rewriteLabCalls', () => {
  it('replaces calls with keyed calls and passes substitutions as parameters', () => {
    const { pairs } = extractLabCopy(page)
    const { keyOf } = assignKeys(pairs)
    const out = rewriteLabCalls(page, pairs, keyOf)
    expect(out).toContain("title={t('home')}")
    expect(out).toContain("{t('needsYou')}")
    expect(out).toContain("{t('hello', { name })}")
    expect(out).toContain("<b>{t('items', { n })}</b>")
    expect(out).not.toContain('等你处理')
  })

  it('renames parameters whose expression is not a bare identifier and keeps object pairs in place', () => {
    const source = "const a = t(`${x.owner.name} 完成`, `${x.owner.name} done`); const b = { zh: '甲', en: 'A' }"
    const { pairs } = extractLabCopy(source, 'a.ts')
    expect(rewriteLabCalls(source, pairs, assignKeys(pairs).keyOf)).toBe("const a = t('done', { name: x.owner.name }); const b = { zh: '甲', en: 'A' }")
  })
})

describe('command line', () => {
  const directory = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'lab-i18n-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    return dir
  }

  it('validates arguments', () => {
    expect(parseArguments(['--out', 'x'])).toBe('--namespace <name> is required (lowercase, dot or dash separated)')
    expect(parseArguments(['--namespace', 'Bad Name', '--out', 'x', 'a'])).toBe('--namespace <name> is required (lowercase, dot or dash separated)')
    expect(parseArguments(['--namespace', 'home'])).toBe('--out <locales.ts> is required')
    expect(parseArguments(['--namespace', 'home', '--out', 'x'])).toBe('at least one source file or directory is required')
    expect(parseArguments(['--namespace', 'home', '--out', 'x', '--bogus', 'a'])).toBe('unknown option --bogus')
    expect(parseArguments(['--namespace', 'home', '--out', 'x', '--rewrite', 'a'])).toEqual({ namespace: 'home', out: 'x', rewrite: true, paths: ['a'] })
    expect(run(['--out', 'x'])).toEqual({ code: 2, lines: ['--namespace <name> is required (lowercase, dot or dash separated)'] })
  })

  it('collects sources and skips tests and declarations', () => {
    const dir = directory()
    mkdirSync(join(dir, 'sub'))
    for (const name of ['a.tsx', 'b.ts', 'c.spec.ts', 'd.d.ts', 'e.css', 'sub/f.tsx']) writeFileSync(join(dir, name), '')
    expect(collectSources([dir]).map(file => file.slice(dir.length + 1))).toEqual(['a.tsx', 'b.ts', 'sub/f.tsx'])
  })

  it('writes the dictionary and rewrites calls only when asked', () => {
    const dir = directory()
    const file = join(dir, 'Home.tsx')
    writeFileSync(file, "export const x = [t('首页', 'Home'), t(label, 'Y')]")
    const out = join(dir, 'out', 'locales.ts')
    const plain = run(['--namespace', 'home', '--out', out, dir])
    expect(plain.code).toBe(0)
    expect(plain.lines[0]).toContain('1 entries from 1 pairs in 1 files')
    expect(plain.lines[1]).toContain('Home.tsx:1: expected a string, found Identifier')
    expect(readFileSync(out, 'utf8')).toContain("'home': '首页'")
    expect(readFileSync(file, 'utf8')).toContain("t('首页', 'Home')")
    run(['--namespace', 'home', '--out', out, '--rewrite', dir])
    expect(readFileSync(file, 'utf8')).toContain("t('home')")
  })

  it('leaves a source without calls untouched when rewriting', () => {
    const dir = directory()
    const file = join(dir, 'Data.ts')
    writeFileSync(file, "export const g: Bi = ['目标', 'Goals']\n")
    run(['--namespace', 'goals', '--out', join(dir, 'locales.ts'), '--rewrite', file])
    expect(readFileSync(file, 'utf8')).toBe("export const g: Bi = ['目标', 'Goals']\n")
  })
})
