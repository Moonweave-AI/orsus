/** Which face of a package the worker loader takes when its manifest offers several. */
import { expect, it } from 'vitest'
import { WorkerModuleLoader } from '../../src/module-system/module-loader.ts'
import { MemoryVfs } from '../../src/storage/memory.ts'

/** Resolve a one-file-per-condition package with the given `exports`. */
function entryOf(conditions: Record<string, string>): string {
  const vfs = new MemoryVfs()
  vfs.seedDirectory('/orsus/node_modules/faces')
  vfs.writeFileSync('/orsus/node_modules/faces/package.json', JSON.stringify({ exports: conditions }))
  for (const file of Object.values(conditions)) vfs.writeFileSync(`/orsus/node_modules/faces/${file.slice(2)}`, 'module.exports = {}\n')
  return new WorkerModuleLoader({ vfs, root: '/orsus', staticModules: {} }).internal.resolveSync('faces', 'file:///orsus/app.js').url
}

it('takes the worker face before a browser face that needs a document', () => {
  expect(entryOf({ worker: './index.js', browser: './index.dom.js', default: './index.js' }))
    .toBe('file:///orsus/node_modules/faces/index.js')
})

it('takes the browser face when no worker face exists, and never the node face', () => {
  expect(entryOf({ node: './node.js', browser: './browser.js', default: './index.js' }))
    .toBe('file:///orsus/node_modules/faces/browser.js')
})
