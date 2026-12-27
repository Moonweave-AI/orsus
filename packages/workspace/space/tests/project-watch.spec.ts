/** Observation of a project directory on platforms with and without a tree watch. */

import { mkdirSync, rmSync, writeFileSync, type watch as watchFolder } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { watchProjectDirectory } from '../src/project-watch.ts'

/** When set, `watch` opens no system observation; the test sends its events and failures. */
const scripted = vi.hoisted(() => ({
  opened: undefined as undefined | { event: (name: string) => void; fail: (error: Error) => void }[],
  refuse: false,
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<{ watch: typeof watchFolder }>()
  return {
    ...fs,
    watch: (...args: Parameters<typeof watchFolder>) => {
      if (scripted.opened !== undefined) {
        if (scripted.refuse) throw new Error('still unobservable')
        const callback = args.at(-1)
        if (typeof callback !== 'function') throw new Error('watch was called without a listener')
        let failure: (error: Error) => void = () => {}
        scripted.opened.push({ event: (name) => { callback('change', name) }, fail: (error) => { failure(error) } })
        return { on: (_name: string, listener: (error: Error) => void) => { failure = listener }, close: () => {} }
      }
      if (String(args[0]).endsWith('over-the-limit')) throw Object.assign(new Error('no space left on device, watch'), { code: 'ENOSPC' })
      return fs.watch(...args)
    },
  }
})

async function observed(platform: NodeJS.Platform) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'orsus-project-watch-')))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'notes', 'deep'), { recursive: true })
  const paths = new Set<string>()
  const failed = vi.fn()
  const watcher = watchProjectDirectory(directory, { changed: (path) => { paths.add(path) }, failed }, platform)
  onTestFinished(() => { watcher.close() })
  /** Writes until the change is reported, because the system may start its reports after the watch was opened. */
  const reports = async (path: string): Promise<void> => {
    await vi.waitFor(async () => {
      await writeFile(join(directory, path), String(Math.random()))
      expect(paths).toContain(path)
    }, { timeout: 10_000, interval: 100 })
  }
  return { directory, paths, failed, watcher, reports }
}

const unreadable = it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)

describe.each([...new Set([process.platform, 'linux' as const])])('observing a project directory on %s', (platform) => {
  it('reports changes in new and existing folders but none of version control or installed packages', async () => {
    const { directory, paths, failed, reports } = await observed(platform)
    await reports('notes/deep/a.md')
    await mkdir(join(directory, 'later', 'inner'), { recursive: true })
    await mkdir(join(directory, 'node_modules', 'tool'), { recursive: true })
    await writeFile(join(directory, 'node_modules', 'tool', 'index.js'), '')
    await reports('later/inner/b.md')
    expect([...paths].filter(path => path.includes('node_modules'))).toEqual([])
    expect(failed).not.toHaveBeenCalled()
  })

  unreadable('keeps observing beside a folder that it cannot read, and in it once it can', async () => {
    const { directory, failed, reports } = await observed(platform)
    const locked = join(directory, 'locked')
    await mkdir(locked, { mode: 0o000 })
    onTestFinished(() => chmod(locked, 0o700))
    await reports('c.md')
    await chmod(locked, 0o700)
    await reports('locked/d.md')
    expect(failed).not.toHaveBeenCalled()
  })

  unreadable('keeps observing when an observed folder becomes unreadable', async () => {
    const { directory, failed, reports } = await observed(platform)
    await reports('notes/before.md')
    onTestFinished(() => chmod(join(directory, 'notes'), 0o700))
    await chmod(join(directory, 'notes'), 0o000)
    await reports('e.md')
    await chmod(join(directory, 'notes'), 0o700)
    await reports('notes/after.md')
    expect(failed).not.toHaveBeenCalled()
  })

  it('keeps observing when a file takes the place of an observed folder', async () => {
    const { directory, failed, reports } = await observed(platform)
    await reports('notes/before.md')
    rmSync(join(directory, 'notes'), { recursive: true })
    writeFileSync(join(directory, 'notes'), '')
    await reports('f.md')
    await reports('notes')
    expect(failed).not.toHaveBeenCalled()
  })

  it('stops observing a folder that left the project, also one with the name of its parent', async () => {
    const { directory, paths, reports } = await observed(platform)
    const { directory: outside } = await observed(platform)
    await reports('notes/first.md')
    await mkdir(join(directory, 'notes', 'notes'))
    await reports('notes/notes/before.md')
    await rename(join(directory, 'notes', 'notes'), join(outside, 'away'))
    await reports('g.md')
    await writeFile(join(outside, 'away', 'after.md'), '')
    await reports('h.md')
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect([...paths].filter(path => path.endsWith('after.md'))).toEqual([])
  })

  it('observes a folder that was replaced or moved', async () => {
    const { directory, failed, reports } = await observed(platform)
    await reports('notes/before.md')
    rmSync(join(directory, 'notes'), { recursive: true })
    mkdirSync(join(directory, 'notes'))
    await reports('notes/after.md')
    await rename(join(directory, 'notes'), join(directory, 'moved'))
    await reports('moved/again.md')
    expect(failed).not.toHaveBeenCalled()
  })

  it('reports nothing after it was closed and refuses a missing directory', async () => {
    const { directory, paths, watcher } = await observed(platform)
    watcher.close()
    paths.clear()
    await writeFile(join(directory, 'after.md'), '')
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect([...paths]).toEqual([])
    expect(() => watchProjectDirectory(join(directory, 'missing'), { changed: vi.fn(), failed: vi.fn() }, platform)).toThrow('ENOENT')
  })
})

describe('the delivery and recovery of an observation', () => {
  const scriptedWatch = () => {
    vi.useFakeTimers()
    scripted.opened = []
    const changed = vi.fn()
    const failed = vi.fn()
    const watcher = watchProjectDirectory('/project', { changed, failed }, 'darwin')
    onTestFinished(() => { watcher.close(); scripted.opened = undefined; scripted.refuse = false; vi.useRealTimers() })
    return { opened: scripted.opened, changed, failed, watcher }
  }

  it('delivers the changes of one window once per path', () => {
    const { opened, changed } = scriptedWatch()
    for (let write = 0; write < 20; write += 1) opened[0]?.event(write % 2 ? 'a.md' : 'b.md')
    expect(changed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(changed.mock.calls).toEqual([['b.md'], ['a.md']])
    for (let file = 0; file < 500; file += 1) opened[0]?.event(`many/${String(file)}`)
    vi.advanceTimersByTime(200)
    expect(changed.mock.calls.slice(2)).toEqual([['']])
  })

  it('opens a failed observation again with growing pauses and reports that anything may have changed', () => {
    const { opened, changed, failed, watcher } = scriptedWatch()
    scripted.refuse = true
    opened[0]?.fail(new Error('drive gone'))
    expect(failed).toHaveBeenCalledOnce()
    // Refused after one and after three seconds.
    vi.advanceTimersByTime(3_000)
    scripted.refuse = false
    vi.advanceTimersByTime(3_999)
    expect(opened).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(opened).toHaveLength(2)
    vi.advanceTimersByTime(200)
    expect(changed.mock.calls).toEqual([['']])
    opened[1]?.fail(new Error('drive gone again'))
    watcher.close()
    vi.advanceTimersByTime(120_000)
    expect(opened).toHaveLength(2)
  })

  it('reports the watch limit of the system', async () => {
    const { directory, failed, reports } = await observed('linux')
    await reports('a.md')
    await mkdir(join(directory, 'over-the-limit'))
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledOnce() }, 10_000)
    expect(failed.mock.calls[0]?.[0]).toMatchObject({ code: 'ENOSPC' })
    expect(() => watchProjectDirectory(directory, { changed: vi.fn(), failed: vi.fn() }, 'linux')).toThrow('no space left')
  }, 20_000)

  it.runIf(process.platform === 'linux')('follows a directory that was replaced and reports one that was removed', async () => {
    const { directory, paths, failed, reports } = await observed('linux')
    rmSync(directory, { recursive: true })
    mkdirSync(directory)
    await vi.waitFor(() => { expect(paths).toContain('') }, 10_000)
    await reports('new.md')
    expect(failed).not.toHaveBeenCalled()
    rmSync(directory, { recursive: true })
    await vi.waitFor(() => { expect(failed).toHaveBeenCalledOnce() }, 10_000)
    expect(failed.mock.calls[0]?.[0]).toMatchObject({ code: 'ENOENT' })
  })
})
