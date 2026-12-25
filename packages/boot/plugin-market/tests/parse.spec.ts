/** Index body parsing as the parse Worker runs it. */
import { expect, it } from 'vitest'
import { parseIndexBody } from '../src/parse.ts'

const URL_A = 'https://market.example/index.json'
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

it('validates a body and resolves relative icons against the index URL', () => {
  const body = { format: 1, title: 'M', plugins: [{ name: 'p', icon: 'p.svg', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' } }] }] }
  const result = parseIndexBody(bytes(JSON.stringify(body)), URL_A)
  expect(result.ok && result.index.plugins[0]?.icon).toBe('https://market.example/p.svg')
})

it.each([
  ['malformed UTF-8', new Uint8Array([0xff, 0xfe]), { path: '$', reason: 'must be UTF-8', message: 'must be UTF-8' }],
  ['malformed JSON', bytes('{'), { path: '$', reason: expect.stringMatching(/^must be JSON: /) as string }],
  ['a format violation', bytes('{"format":2}'), { path: '$.format', reason: 'must be 1', message: '$.format must be 1' }],
])('reports %s', (_label, body, failure) => {
  expect(parseIndexBody(body, URL_A)).toMatchObject({ ok: false, ...failure })
})

it('omits externalInstallSpecs for format-1 entries and drops unsafe external marketplace sources', () => {
  const format1 = {
    format: 1,
    title: 'M',
    plugins: [{
      name: 'pinned',
      homepage: 'https://github.com/acme/pinned',
      versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' } }],
    }],
  }
  const f1 = parseIndexBody(bytes(JSON.stringify(format1)), URL_A)
  expect(f1.ok && f1.externalInstallSpecs).toBeUndefined()

  const external = {
    name: 'Ext',
    plugins: [
      { name: 'safe-one', source: './plugins/safe-one', version: '1.2.3' },
      { name: 'dot-dot', source: '../../etc/passwd', version: '1.0.0' },
      { name: 'encoded', source: './plugins/%2e%2e/secret', version: '1.0.0' },
      { name: 'backslash', source: 'plugins\\escape', version: '1.0.0' },
      { name: 'creds', source: 'https://user:pass@evil.example/plugin', version: '1.0.0' },
      { name: 'bad-obj', source: { repo: 'acme/repo', path: '../escape' }, version: '1.0.0' },
      { name: 'cafe\u0301', source: './plugins/cafe-nfd', version: '1.0.0' },
      { name: 'café', source: './plugins/cafe-nfc', version: '1.0.0' },
    ],
  }
  const ext = parseIndexBody(
    bytes(JSON.stringify(external)),
    'https://raw.githubusercontent.com/acme/catalog/main/.claude-plugin/marketplace.json',
  )
  expect(ext.ok).toBe(true)
  if (ext.ok) {
    // sanitizePackageId folds NFC before stripping non-ASCII chars, so NFD 'cafe\u0301' and NFC 'café' deduplicate.
    expect(ext.index.plugins.map(p => p.name)).toEqual(['safe-one', 'caf'])
    expect(ext.externalInstallSpecs).toEqual({
      'safe-one@1.2.3': 'https://github.com/acme/catalog/tree/main/plugins/safe-one',
      'caf@1.0.0': 'https://github.com/acme/catalog/tree/main/plugins/cafe-nfd',
    })
  }
})

const install = (source: unknown, indexUrl = URL_A): string | undefined => {
  const result = parseIndexBody(bytes(JSON.stringify({ plugins: [{ name: 'p', source }] })), indexUrl)
  return result.ok ? result.externalInstallSpecs?.['p@1.0.0'] : undefined
}

it('keeps a plain external source URL and drops one with an encoded separator', () => {
  expect(install('https://git.example/acme/plugin')).toBe('https://git.example/acme/plugin')
  expect(install({ url: 'https://git.example/acme/plugin' })).toBe('https://git.example/acme/plugin')
  expect(install('https://git.example/acme%2fplugin')).toBeUndefined()
  expect(install('ftp://git.example/acme/plugin')).toBeUndefined()
})

it('drops relative sources when the catalog URL names an unsafe git ref', () => {
  expect(install('./p', 'https://raw.githubusercontent.com/acme/catalog/a%5cb/marketplace.json')).toBeUndefined()
})
