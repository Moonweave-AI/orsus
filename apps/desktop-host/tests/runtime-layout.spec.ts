/** Desktop runtime directory of each Orsus package tree layout. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { desktopSupportDir } from '../src/runtime-layout.ts'

const resources = join('/Applications', 'Orsus.app', 'Contents', 'Resources')

describe('desktopSupportDir', () => {
  it('uses the resources runtime directory for a tree inside the application archive', () => {
    expect(desktopSupportDir(join(resources, 'app.asar', 'orsus'))).toBe(join(resources, 'runtime'))
  })

  it('uses the resources runtime directory for the unpacked copy of the tree', () => {
    expect(desktopSupportDir(join(resources, 'app.asar.unpacked', 'orsus'))).toBe(join(resources, 'runtime'))
  })

  it('uses the runtime directory beside a prepared tree', () => {
    expect(desktopSupportDir(join('/build', 'development', 'project'))).toBe(join('/build', 'development', 'runtime'))
  })
})
