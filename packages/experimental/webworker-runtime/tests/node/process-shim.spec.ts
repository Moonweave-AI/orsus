/**
 * The worker's process shim: the layout-derived environment and the Node 22
 * `getBuiltinModule` face, which must answer the loader's module proxies for
 * builtin ids and undefined for everything else — never an image resolution.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { installProcessGlobal } from '../../src/node/globals/process.ts'
import { setActiveModuleLoader, WorkerModuleLoader } from '../../src/module-system/module-loader.ts'
import { MemoryVfs } from '../../src/storage/memory.ts'
import { spawnSync } from '../../src/node/builtin_modules/implemented/child_process.ts'

const realProcess = globalThis.process
const realGlobal = globalThis.global

afterEach(() => {
  ;(globalThis as { process: unknown }).process = realProcess
  ;(globalThis as { global: unknown }).global = realGlobal
})

describe('process shim', () => {
  it('publishes cwd, env, and the Node release its internal modules follow', () => {
    const shim = installProcessGlobal({ cwd: '/orsus', env: { ORSUS_HOME: '/orsus/home' } })
    expect(shim.cwd()).toBe('/orsus')
    expect(shim.env.ORSUS_HOME).toBe('/orsus/home')
    expect(shim.title).toBe('orsus-webworker')
    // The vendored Loader reaches Node internals from Node 22 on; execArgv carries no --expose-internals.
    expect(shim.versions.node).toBe('24.18.0')
    expect(shim.execArgv).toEqual([])
  })

  it("answers the global object under Node's name", () => {
    ;(globalThis as { global?: unknown }).global = undefined
    installProcessGlobal({ cwd: '/orsus', env: {} })
    expect(globalThis.global).toBe(globalThis)
  })

  it('exposes an executable identity without enabling Node programs', () => {
    const shim = installProcessGlobal({ cwd: '/orsus', env: {} })
    expect(shim.execPath).toBe('/orsus/bin/node')
    // No entry script: consumers that read argv[1] as the main module find none.
    expect(shim.argv).toEqual([shim.execPath])
    expect(spawnSync(shim.execPath, ['--eval', 'throw new Error("must not execute")']).error?.code).toBe('ENOENT')
  })

  it('answers getBuiltinModule from the module proxies and undefined otherwise', () => {
    const fs = { marker: 'fs-proxy' }
    // The table holds factories, and a builtin must keep one identity across
    // requires (`instanceof`, `Buffer.isBuffer`), so this one answers with the
    // same object every time.
    const factory = (): unknown => fs
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/orsus')
    const loader = new WorkerModuleLoader({
      vfs,
      root: '/orsus',
      staticModules: { 'node:fs': factory, 'fs': factory },
    })
    setActiveModuleLoader(loader)
    const shim = installProcessGlobal({ cwd: '/orsus', env: {} })
    // The shim calls the factory: a caller receives the module, never the thunk.
    expect(shim.getBuiltinModule('fs')).toBe(fs)
    expect(shim.getBuiltinModule('node:fs')).toBe(fs)
    expect(shim.getBuiltinModule('no-such-builtin')).toBeUndefined()
  })
})
