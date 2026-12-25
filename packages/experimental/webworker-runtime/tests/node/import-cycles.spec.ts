/** Import bindings between lowered modules that import each other. */
import { expect, it } from 'vitest'
import { lowerModuleSource } from '../../src/compile/transform.ts'
import { WorkerModuleLoader } from '../../src/module-system/module-loader.ts'
import { MemoryVfs } from '../../src/storage/memory.ts'

/** Load `/orsus/entry.js` from ES module sources lowered the way the packer lowers them. */
function load(sources: Record<string, string>): unknown {
  const vfs = new MemoryVfs()
  vfs.seedDirectory('/orsus')
  for (const [filename, source] of Object.entries(sources)) {
    vfs.writeFileSync(`/orsus/${filename}`, lowerModuleSource({ filename, source }).code)
  }
  const loader = new WorkerModuleLoader({ vfs, root: '/orsus', staticModules: {} })
  return loader.load(loader.resolve('/orsus/entry.js', '/orsus'))
}

it('binds classes, constants and defaults of a module that is still loading once it has run', () => {
  const loaded = load({
    'entry.js': "import { read } from './reader.js'\nexport class Final {}\nexport const limit = 3\nexport default 'entry'\nexport { read }\n",
    'reader.js': "import name, { Final, limit } from './entry.js'\nexport const read = () => [new Final(), limit, name]\n",
  }) as { Final: new () => object; read: () => unknown[] }
  expect(loaded.read()).toEqual([expect.any(loaded.Final), 3, 'entry'])
})

it('passes on an error that a CommonJS export raises while its module is loading', () => {
  expect(() => load({
    'entry.js': "Object.defineProperty(exports, 'broken', { get() { throw new TypeError('no value') } })\nrequire('./reader.js')\n",
    'reader.js': "import { broken } from './entry.js'\nexport const read = () => broken\n",
  })).toThrow('no value')
})
