/** The prompt section lists exactly the parts the app draws, is the same bytes every time, and can be turned off. */
import { expect, it, vi } from 'vitest'
import { createParser } from '@openuidev/lang-core'
import { Context } from '@moonweaveai/cordis'
import { apply, Config, interfacePrompt, SECTION_NAME } from '../src/index.ts'
import { interfaceLibrary, PARTS } from '../src/schema.ts'
import { cutOpenUi } from '../bundle-plugin.ts'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const example = /```openui\n([\s\S]*?)\n```/g

it('generates the same text every time, naming every part and the connection action', () => {
  const text = interfacePrompt()
  expect(interfacePrompt()).toBe(text)
  for (const name of Object.keys(PARTS)) expect(text).toContain(`\n${name}(`)
  expect(text).toContain('@Call(connection: string, operation: string')
  expect(text).not.toContain('Query(')
  expect(text).not.toContain('Mutation(')
  expect(text.length).toBeLessThan(10_000)
})

it('gives two examples that parse without errors', () => {
  const library = interfaceLibrary(() => null)
  const parser = createParser(library.toJSONSchema(), library.root)
  const examples = [...interfacePrompt().matchAll(example)].map(match => match[1]!).filter(code => code.startsWith('root'))
  expect(examples).toHaveLength(2)
  for (const code of examples) {
    const { root, meta } = parser.parse(code)
    expect(root?.typeName).toBe('Stack')
    expect(meta.errors).toEqual([])
    expect(meta.unresolved).toEqual([])
  }
})

it('registers one literal section, and none when disabled', () => {
  const section = vi.fn(() => () => {})
  const effect = vi.fn((run: () => unknown) => run())
  const ctx = { effect, systemPrompt: { section, getSectionOrder: () => 9500 } } as never as Context
  apply(ctx, Config({ enabled: false }))
  expect(section).not.toHaveBeenCalled()
  apply(ctx, Config({} as never))
  expect(section).toHaveBeenCalledExactlyOnceWith({ name: SECTION_NAME, order: 9500, interpolate: false, text: interfacePrompt() })
})

it('cuts the developer widget and the usage report out of the installed libraries', () => {
  const require = createRequire(join(import.meta.dirname, '../package.json'))
  const react = realpathSync(require.resolve('@openuidev/react-lang').replace(/index\.cjs$/, 'index.mjs'))
  const cut = cutOpenUi(readFileSync(react, 'utf8'), react)
  expect(cut).toContain('if (false) {')
  expect(cut).not.toContain('NODE_ENV === "development"')

  const core = dirname(realpathSync(require.resolve('@openuidev/lang-core')))
  const chunk = readdirSync(core).find(file => /^validation-[\w-]+\.mjs$/.test(file))!
  const path = join(core, chunk)
  expect(cutOpenUi(readFileSync(path, 'utf8'), path)).toContain('(event, properties, runtime) {\n\treturn;')

  expect(cutOpenUi('anything', '/elsewhere/index.mjs')).toBeNull()
  expect(() => cutOpenUi('moved', react)).toThrow(/review the upgrade/)
})
