/** Copied messages carry the text form of drawn fences and every other line unchanged. */
import { expect, it } from 'vitest'
import { readableFences } from '../src/client/model/fence-text.ts'

it('rewrites only the fences an owner can write as text', () => {
  const readable = (lang: string, code: string) => (lang === 'openui' && code !== 'broken' ? `[${code}]` : undefined)
  const message = 'a\n```openui\nx\ny\n```\n```ts\nconst a = 1\n```\n~~~openui\nbroken\n~~~\n```\nplain\n```\n```openui\nopen'
  expect(readableFences(message, readable))
    .toBe('a\n[x\ny]\n```ts\nconst a = 1\n```\n~~~openui\nbroken\n~~~\n```\nplain\n```\n[open]')
})
