/** Verify macOS VirtualCursorOverlay Swift source and compiled release binary presence. */
import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { nativeExecutablePath, nativeHostArchitecture } from '../src/native-build.ts'

const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

describe('macOS VirtualCursorOverlay and release binary', () => {
  it('ships VirtualCursorOverlay.swift configured as a click-through transparent floating NSPanel with headless fallback', async () => {
    const source = await readFile(resolve(packageRoot, 'native/Sources/CuaNative/VirtualCursorOverlay.swift'), 'utf8')
    expect(source).toContain('NSPanel')
    expect(source).toContain('ignoresMouseEvents = true')
    expect(source).toContain('level = .screenSaver')
    expect(source).toContain('.canJoinAllSpaces')
    expect(source).toContain('.fullScreenAuxiliary')
    expect(source).toContain('isOpaque = false')
    expect(source).toContain('backgroundColor = .clear')
    expect(source).toContain('isHeadlessEnvironment')
    expect(source).not.toContain('CGWarpMouseCursorPosition')
    const mainSource = await readFile(resolve(packageRoot, 'native/Sources/CuaNative/Main.swift'), 'utf8')
    expect(mainSource).toContain('app.setActivationPolicy(.accessory)')
  })

  it.skipIf(process.platform !== 'darwin')('ships the compiled release orsus-cua-native binary for the current macOS arch', async () => {
    const arch = nativeHostArchitecture(process.platform, process.arch)
    const binPath = nativeExecutablePath(packageRoot, arch)
    await expect(access(binPath, constants.X_OK)).resolves.toBeUndefined()
  })
})
