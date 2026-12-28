import { describe, expect, it } from 'vitest'
import { cliFailureEn, cliFailureWords, cliFailureZh, type CliFailureKey } from '../src/cli-failure.ts'

const words = (dictionary: Record<CliFailureKey, string>, category: string): string | undefined => cliFailureWords(
  `Subagent failure (program: Codex; stage: start; category: ${category})`, 'Codex',
  (key, values) => dictionary[key].replaceAll(/\{(\w+)\}/gu, (_whole, name: string) => values[name] ?? ''),
)?.text

describe('the words for a recorded CLI failure', () => {
  it.each([
    ['proxy', 'through the proxy', '通过代理'],
    ['wsl-only', 'only inside WSL', '只安装在 WSL'],
    ['script-blocked', 'execution policy', '执行策略'],
    ['other', 'does not recognise', '无法识别的错误'],
    ['product-error', 'does not recognise', '无法识别的错误'],
  ])('tells %s', (category, english, chinese) => {
    expect(words(cliFailureEn, category)).toContain(english)
    expect(words(cliFailureZh, category)).toContain(chinese)
  })
})
