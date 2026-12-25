/** Preparation uses the existing compiler cache and publishes only successful build output. */
import { chmod, mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import { buildNativeExecutable, isSourcePackage, nativeExecutablePath, nativeHostArchitecture, prepareNativeExecutable, resolveNativeExecutable } from '../src/native-build.ts'

async function fixture(diagnostics = true) {
  const root = await mkdtemp(join(tmpdir(), 'cua-native-build-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'packages/experimental/cua-macos')
  await mkdir(packageRoot, { recursive: true })
  const controller = new AbortController()
  let output: Buffer = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 255, 128])
  let outcome: SubprocessOutcome = { exitCode: 0, signal: null }
  let beforeExit = async () => {}
  const terminate = vi.fn()
  const waitForExit = vi.fn(async () => true)
  const spawn = vi.fn((request: SubprocessSpawnSpec): SubprocessHandle => {
    const scratch = request.argv[request.argv.indexOf('--scratch-path') + 1]!
    return {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: diagnostics ? {
        stdout: { readFrom: () => ({ text: 'build output', nextOffset: 12, lossy: false }) },
        stderr: { readFrom: () => ({ text: 'compiler diagnostic', nextOffset: 19, lossy: false }) },
      } : {},
      done: (async () => {
        await beforeExit()
        if (outcome.exitCode === 0) {
          await mkdir(join(scratch, 'release'), { recursive: true })
          await writeFile(join(scratch, 'release/orsus-cua-native'), output)
        }
        return outcome
      })(), terminate, waitForExit,
    }
  })
  const spec = { packageRoot, architecture: 'arm64' as const, subprocess: { spawn }, signal: controller.signal, timeoutMs: 60_000, graceMs: 100 }
  return { root, spec, spawn, output, controller, terminate, waitForExit,
    setOutput: (value: Buffer) => { output = value },
    setOutcome: (value: SubprocessOutcome) => { outcome = value },
    beforeExit: (callback: () => Promise<void>) => { beforeExit = callback },
  }
}

it('recognizes only the repository-owned package location as a source build', async () => {
  const f = await fixture()
  expect(await isSourcePackage(f.spec.packageRoot)).toBe(false)
  for (const value of [null, 2, {}, { name: 'another-project' }, { name: '@moonweaveai/orsus-root' }]) {
    await writeFile(join(f.root, 'package.json'), JSON.stringify(value))
    expect(await isSourcePackage(f.spec.packageRoot)).toBe(typeof value === 'object' && value !== null && 'name' in value && value.name === '@moonweaveai/orsus-root')
  }
  expect(await isSourcePackage(join(f.root, 'node_modules/@moonweaveai/orsus-cua'))).toBe(false)
  await writeFile(join(f.root, 'package.json'), '{')
  await expect(isSourcePackage(f.spec.packageRoot)).rejects.toThrow()
})

it.each([['darwin', 'arm64'], ['darwin', 'x64']])('selects the %s/%s executable', (platform, architecture) => {
  expect(nativeHostArchitecture(platform, architecture)).toBe(architecture)
})
it.each([['linux', 'arm64'], ['win32', 'x64'], ['darwin', 'ia32']])('refuses unsupported %s/%s hosts', (platform, architecture) => {
  expect(() => nativeHostArchitecture(platform, architecture)).toThrow('requires macOS')
})

it('publishes exact bytes and leaves an unchanged executable inode intact', async () => {
  const f = await fixture()
  const path = await buildNativeExecutable(f.spec)
  const first = await stat(path)
  expect(await readFile(path)).toEqual(f.output)
  await buildNativeExecutable(f.spec)
  expect((await stat(path)).ino).toBe(first.ino)
  expect(f.spawn).toHaveBeenCalledTimes(2)
  expect(f.spawn.mock.calls[0]![0].argv).toContain('arm64')
  expect(f.terminate).toHaveBeenCalledTimes(2)
  expect(f.waitForExit).toHaveBeenCalledTimes(2)
})

it('shares one source build across clients and preserves it when one caller cancels', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'package.json'), '{"name":"@moonweaveai/orsus-root"}')
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  f.beforeExit(async () => { entered.resolve(); await release.promise })
  const first = resolveNativeExecutable(f.spec)
  const remaining = { ...f.spec, signal: new AbortController().signal }
  const second = resolveNativeExecutable(remaining)
  await entered.promise
  try {
    f.controller.abort(new Error('first disconnected'))
    await expect(first).rejects.toThrow('first disconnected')
    expect(f.spawn.mock.calls[0]![0].signal?.aborted).toBe(false)
  } finally {
    release.resolve()
  }
  const path = await second
  expect(await resolveNativeExecutable(remaining)).toBe(path)
  expect(f.spawn).toHaveBeenCalledTimes(1)
})

it('awaits compiler cleanup on final cancellation and retries after cancellation and failure', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'package.json'), '{"name":"@moonweaveai/orsus-root"}')
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  f.beforeExit(async () => { entered.resolve(); await release.promise })
  const canceled = resolveNativeExecutable(f.spec)
  await entered.promise
  const compilerSignal = f.spawn.mock.calls[0]![0].signal!
  const aborted = new Promise<void>((resolve) => {
    compilerSignal.addEventListener('abort', () => { resolve() }, { once: true })
  })
  f.controller.abort(new Error('closing'))
  await aborted
  release.resolve()
  await expect(canceled).rejects.toThrow('closing')
  expect(f.waitForExit).toHaveBeenCalledTimes(1)
  const retry = { ...f.spec, signal: new AbortController().signal }
  f.setOutcome({ exitCode: 1, signal: null })
  await expect(resolveNativeExecutable(retry)).rejects.toThrow('compiler diagnostic')
  f.setOutcome({ exitCode: 0, signal: null })
  const path = await resolveNativeExecutable(retry)
  expect(await readFile(path)).toEqual(f.output)
  expect(f.spawn).toHaveBeenCalledTimes(3)
})

it('checks source builds on demand and maps Intel architecture to the compiler target', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'package.json'), '{"name":"@moonweaveai/orsus-root"}')
  const path = await prepareNativeExecutable({ ...f.spec, architecture: 'x64' })
  expect(f.spawn.mock.calls[0]![0].argv).toContain('x86_64')
  expect(path).toContain(join('native', '.build', 'prepared', 'x64'))
  expect(await readFile(nativeExecutablePath(f.spec.packageRoot, 'x64'))).toEqual(f.output)
})

it('uses an installed executable without starting a compiler', async () => {
  const f = await fixture()
  const path = nativeExecutablePath(f.spec.packageRoot, 'arm64')
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, f.output, { mode: 0o755 })
  expect(await prepareNativeExecutable(f.spec)).toBe(path)
  expect(f.spawn).not.toHaveBeenCalled()
})

it('keeps the previous executable when a build fails and reports compiler output', async () => {
  const f = await fixture()
  const path = await buildNativeExecutable(f.spec)
  f.setOutcome({ exitCode: 1, signal: null })
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow('compiler diagnostic')
  expect(await readFile(path)).toEqual(f.output)
  f.setOutcome({ exitCode: null, signal: 'SIGTERM' })
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow('SIGTERM')
})

it('awaits compiler cleanup and refuses to publish after cancellation', async () => {
  const f = await fixture()
  f.beforeExit(async () => { f.controller.abort() })
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow()
  expect(f.waitForExit).toHaveBeenCalledTimes(1)
  await expect(readFile(nativeExecutablePath(f.spec.packageRoot, 'arm64'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow()
  expect(f.spawn).toHaveBeenCalledTimes(1)
})

it('reports failed compiler range observation before publishing', async () => {
  const f = await fixture()
  f.waitForExit.mockRejectedValue(new Error('compiler range observation failed'))
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow('compiler range observation failed')
  await expect(readFile(nativeExecutablePath(f.spec.packageRoot, 'arm64'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('serializes publication and cancels a competing preparation without starting another compiler', async () => {
  const f = await fixture()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { release.resolve() })
  f.beforeExit(async () => { entered.resolve(); await release.promise })
  const first = buildNativeExecutable(f.spec)
  await entered.promise
  const competing = new AbortController()
  const second = buildNativeExecutable({ ...f.spec, signal: competing.signal })
  const rejected = expect(second).rejects.toThrow()
  competing.abort()
  try {
    await rejected
    expect(f.spawn).toHaveBeenCalledTimes(1)
  } finally { release.resolve(); await first }
  expect(await readFile(nativeExecutablePath(f.spec.packageRoot, 'arm64'))).toEqual(f.output)
})

it('reports an unsuccessful compiler even when no collected diagnostics are available', async () => {
  const f = await fixture(false)
  f.setOutcome({ exitCode: 2, signal: null })
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow('preparation failed (2, null)')
})

it('preserves an invalid existing artifact location instead of treating every read error as a missing file', async () => {
  const f = await fixture()
  const target = nativeExecutablePath(f.spec.packageRoot, 'arm64')
  await mkdir(target, { recursive: true })
  await expect(buildNativeExecutable(f.spec)).rejects.toMatchObject({ code: 'EISDIR' })
  expect((await stat(target)).isDirectory()).toBe(true)
})

it('keeps running generations immutable while publishing a newer package payload', async () => {
  const f = await fixture()
  const first = await buildNativeExecutable(f.spec)
  const firstInode = (await stat(first)).ino
  const replacement = Buffer.from('new executable')
  f.setOutput(replacement)
  const second = await buildNativeExecutable(f.spec)
  expect(second).not.toBe(first)
  expect(await readFile(first)).toEqual(f.output)
  expect((await stat(first)).ino).toBe(firstInode)
  expect(await readFile(second)).toEqual(replacement)
  expect(await readFile(nativeExecutablePath(f.spec.packageRoot, 'arm64'))).toEqual(replacement)
})

it('refuses a corrupted retained generation without replacing it', async () => {
  const f = await fixture()
  const path = await buildNativeExecutable(f.spec)
  await writeFile(path, 'corrupted')
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow('does not match its content digest')
  expect(await readFile(path, 'utf8')).toBe('corrupted')
  await rm(path)
  await mkdir(path)
  await expect(buildNativeExecutable(f.spec)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('reports an actionable build instruction when an installed package lacks its native binary', async () => {
  const f = await fixture()
  await expect(prepareNativeExecutable(f.spec)).rejects.toThrow(/build:native/u)
})

it('reuses a fresh prebuilt source executable without invoking swift build, and rebuilds when sources change', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'package.json'), '{"name":"@moonweaveai/orsus-root"}')
  const nativeRoot = join(f.spec.packageRoot, 'native')
  const sourcesDir = join(nativeRoot, 'Sources', 'CuaNative')
  await mkdir(sourcesDir, { recursive: true })
  const manifest = join(nativeRoot, 'Package.swift')
  const swiftFile = join(sourcesDir, 'Main.swift')
  await writeFile(manifest, '// swift-tools-version: 5.9\n')
  await writeFile(swiftFile, 'print("v1")\n')
  const oldTime = new Date(Date.now() - 60_000)
  await utimes(manifest, oldTime, oldTime)
  await utimes(swiftFile, oldTime, oldTime)
  await utimes(sourcesDir, oldTime, oldTime)
  await utimes(join(nativeRoot, 'Sources'), oldTime, oldTime)

  const prebuilt = nativeExecutablePath(f.spec.packageRoot, 'arm64')
  await mkdir(join(prebuilt, '..'), { recursive: true })
  await writeFile(prebuilt, f.output, { mode: 0o755 })

  const cached = await prepareNativeExecutable(f.spec)
  expect(cached).toContain(join('native', '.build', 'prepared', 'arm64'))
  expect(await readFile(cached)).toEqual(f.output)
  expect(f.spawn).not.toHaveBeenCalled()

  const futureTime = new Date(Date.now() + 60_000)
  await utimes(swiftFile, futureTime, futureTime)
  await prepareNativeExecutable(f.spec)
  expect(f.spawn).toHaveBeenCalledTimes(1)

  await chmod(prebuilt, 0o644)
  await prepareNativeExecutable(f.spec)
  expect(f.spawn).toHaveBeenCalledTimes(2)

  const badBinFixture = await fixture()
  await writeFile(join(badBinFixture.root, 'package.json'), '{"name":"@moonweaveai/orsus-root"}')
  await mkdir(join(badBinFixture.spec.packageRoot, 'native'), { recursive: true })
  await writeFile(join(badBinFixture.spec.packageRoot, 'native', 'bin'), 'not-a-dir')
  await expect(prepareNativeExecutable(badBinFixture.spec)).rejects.toMatchObject({ code: 'ENOTDIR' })
})
