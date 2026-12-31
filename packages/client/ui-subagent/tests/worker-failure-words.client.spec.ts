import { describe, expect, it } from 'vitest'
import { cliFailureWords } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { en, zh, type NS } from '../src/client/locales.ts'

const translate = (dictionary: Readonly<Record<string, string>>): TranslateNS<typeof NS> =>
  ((key: string, values: Record<string, string> = {}) =>
    (dictionary[key] ?? key).replaceAll(/\{(\w+)\}/gu, (_whole, name: string) => values[name] ?? '')) as TranslateNS<typeof NS>

const recorded = (fields: string): string => `subagent-codex: Product subagent failure (product: Codex; stage: initialize; ${fields})\nError output:\nboom`

describe('why a CLI agent failed, in words', () => {
  it.each([
    ['category: not-installed', 'was not found', '找不到'],
    ['category: too-old; exit code: 2', 'too old', '版本太旧'],
    ['category: process-start; code: EACCES', 'error code EACCES', '错误代码 EACCES'],
    ['category: process-exit; exit code: 1', 'exit code 1', '退出代码 1'],
    ['category: process; exit code: 7', 'exit code 7', '退出代码 7'],
    ['category: time-limit', 'in time', '时限'],
    ['category: protocol', 'does not expect', '不一致'],
    ['category: folder; code: ENOENT', 'cannot work in the current folder', '无法在当前文件夹中工作'],
    ['category: folder-remote', 'on another computer', '另一台电脑'],
  ])('%s', (fields, english, chinese) => {
    expect(cliFailureWords(recorded(fields), 'Codex', translate(en))?.text).toContain(english)
    expect(cliFailureWords(recorded(fields), 'Codex', translate(zh))?.text).toContain(chinese)
  })

  it('offers signing in only for a missing sign-in', () => {
    expect(cliFailureWords(recorded('category: sign-in'), 'Codex', translate(en))?.signIn).toBe(true)
    expect(cliFailureWords(recorded('category: too-old'), 'Codex', translate(en))?.signIn).toBe(false)
  })
})
