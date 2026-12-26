import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { JobId } from '@moonweaveai/orsus-jobs'
import type { JobHandle, JobHooks, JobSpec } from '@moonweaveai/orsus-jobs'
import { SessionId } from '@moonweaveai/orsus-session'
import { startFileWatchJob } from '../src/index.ts'
import type { FileWatcher } from '../src/index.ts'

function harness() {
  const appended: { text: string; channel: string | undefined }[] = []
  const progress: string[] = []
  let spec!: JobSpec
  let hooks!: JobHooks
  const handle: JobHandle = {
    id: JobId('file-watch-1'),
    append: (text, options) => { appended.push({ text, channel: options?.channel }) },
    updateProgress: (line) => { progress.push(line) },
  }
  const jobs = { start: (next: JobSpec) => { spec = next; hooks = next.run(handle); return handle.id } }
  let listener!: (eventType: string, filename: string | null) => void
  let onError!: (error: Error) => void
  const close = vi.fn()
  const watcher: FileWatcher = {
    close,
    on(_event, handler) { onError = handler; return watcher },
  }
  const open = vi.fn((_path: string, _options: { recursive: boolean }, next: typeof listener) => { listener = next; return watcher })
  return {
    appended, progress, close, open, jobs,
    spec: () => spec, hooks: () => hooks,
    change: (eventType: string, filename: string | null) => { listener(eventType, filename) },
    fail: (error: Error) => { onError(error) },
  }
}

describe('startFileWatchJob', () => {
  it('reports each change and settles killed with the reason', async () => {
    const h = harness()
    const id = startFileWatchJob(h.jobs, { path: '/work/notes', recursive: true, owner: SessionId('s1') }, h.open)
    expect(id).toBe('file-watch-1')
    expect(h.spec()).toMatchObject({ kind: 'file-watch', label: 'watch /work/notes', owner: 's1' })
    expect(h.open).toHaveBeenCalledWith('/work/notes', { recursive: true }, expect.any(Function))
    h.change('change', 'a.md')
    h.change('rename', null)
    expect(h.appended).toEqual([{ text: 'change a.md\n', channel: 'stdout' }, { text: 'rename /work/notes\n', channel: 'stdout' }])
    expect(h.progress).toEqual(['1 change', '2 changes'])
    h.hooks().cancel('stop')
    await expect(h.hooks().done).resolves.toEqual({ status: 'killed', detail: 'stop' })
    expect(h.close).toHaveBeenCalled()
  })

  it('completes after the requested number of changes', async () => {
    const h = harness()
    startFileWatchJob(h.jobs, { path: '/work/a.md', stopAfter: 1 }, h.open)
    expect(h.open).toHaveBeenCalledWith('/work/a.md', { recursive: false }, expect.any(Function))
    h.change('change', 'a.md')
    await expect(h.hooks().done).resolves.toEqual({ status: 'completed', detail: '1 change' })
    expect(h.close).toHaveBeenCalledTimes(1)
  })

  it('pluralizes the completion detail after several changes', async () => {
    const h = harness()
    startFileWatchJob(h.jobs, { path: '/work/a.md', stopAfter: 2 }, h.open)
    h.change('change', 'a.md')
    h.change('change', 'a.md')
    await expect(h.hooks().done).resolves.toEqual({ status: 'completed', detail: '2 changes' })
  })

  it('fails when the watcher errors and carries a tool call', async () => {
    const h = harness()
    const toolCall = { callId: 'c' as never, rootCallId: 'c' as never }
    startFileWatchJob(h.jobs, { path: '/work', toolCall }, h.open)
    expect(h.spec().toolCall).toBe(toolCall)
    h.fail(new Error('path removed'))
    await expect(h.hooks().done).resolves.toEqual({ status: 'failed', detail: 'path removed' })
    expect(h.appended.at(-1)).toEqual({ text: 'path removed\n', channel: 'stderr' })
    h.hooks().cancel()
    expect(h.close).toHaveBeenCalledTimes(2)
  })

  it('watches a real file with fs.watch and refuses a missing path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-file-watch-'))
    try {
      const file = join(dir, 'f.txt')
      writeFileSync(file, 'a')
      const h = harness()
      startFileWatchJob(h.jobs, { path: file, stopAfter: 1 })
      // Native watchers report with a delay, so keep touching the file until the change arrives.
      const touch = setInterval(() => { writeFileSync(file, String(Date.now())) }, 50)
      try {
        await expect(h.hooks().done).resolves.toMatchObject({ status: 'completed' })
      } finally {
        clearInterval(touch)
      }
      expect(() => startFileWatchJob(harness().jobs, { path: join(dir, 'missing') })).toThrow(/ENOENT/)
      if (process.platform !== 'darwin' && process.platform !== 'win32') {
        expect(() => startFileWatchJob(harness().jobs, { path: dir, recursive: true })).toThrow(/subdirectories is unavailable/)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
