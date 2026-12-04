import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TEST_KEY, loadFixture } from './support.ts'

const dir = new URL('./fixtures/', import.meta.url)
const files = readdirSync(dir).filter(file => file.endsWith('.json'))

const FORBIDDEN: readonly [string, RegExp][] = [
  ['the test credential', new RegExp(TEST_KEY, 'u')],
  ['an OpenAI-style key', /sk-[A-Za-z0-9_-]{8,}/u],
  ['a Google API key', /AIza[0-9A-Za-z_-]{20,}/u],
  ['an authorization header', /bearer\s|authorization|x-key|x-goog-api-key/iu],
  ['a fal key', /\bKey [A-Za-z0-9:_-]{8,}/u],
  ['a Host path', /\/Users\/|\/home\/|[A-Z]:\\/u],
]

describe('recorded fixtures', () => {
  it('exist for every adapter', () => {
    expect(files.length).toBeGreaterThanOrEqual(10)
    for (const prefix of ['openai-', 'google-', 'bfl-']) expect(files.some(file => file.startsWith(prefix))).toBe(true)
  })

  it.each(files)('%s carries no credential, header secret or Host path', (file) => {
    const text = readFileSync(new URL(file, dir), 'utf8')
    for (const [label, pattern] of FORBIDDEN) expect(pattern.test(text), `${file} contains ${label}`).toBe(false)
  })

  it.each(files)('%s lists exchanges with a method, a path and a status', (file) => {
    const exchanges = loadFixture(file)
    expect(exchanges.length).toBeGreaterThan(0)
    for (const exchange of exchanges) {
      expect(['GET', 'POST']).toContain(exchange.request.method)
      expect(exchange.request.path.length).toBeGreaterThan(0)
      expect(exchange.response.status).toBeGreaterThanOrEqual(200)
    }
  })
})
