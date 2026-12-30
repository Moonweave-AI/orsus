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
    ['product-error', 'returned an error', '返回了错误'],
    ['service', 'service outage', '服务暂时不可用'],
    ['access-policy', 'access policy', '访问策略'],
    ['timeout', 'timed out', '超时中止'],
  ])('tells %s', (category, english, chinese) => {
    expect(words(cliFailureEn, category)).toContain(english)
    expect(words(cliFailureZh, category)).toContain(chinese)
  })

  it('surfaces sanitized error output details alongside the localized message', () => {
    const recorded = 'Product subagent failure (product: Codex; stage: turn; category: product-error)\nError output:\nmodel not supported'
    const result = cliFailureWords(
      recorded,
      'Codex',
      (key, values) => cliFailureEn[key].replaceAll(/\{(\w+)\}/gu, (_whole, name: string) => values[name] ?? ''),
    )
    expect(result).toEqual({
      text: 'Codex returned an error while running the task. Check Details for its error output.',
      signIn: false,
      details: 'model not supported',
    })
  })
})
