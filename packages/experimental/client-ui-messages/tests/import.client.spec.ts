import { expect, it, vi } from 'vitest'
import { importArchive } from '../src/client/import.ts'

function file(text: string) {
  const bytes = new TextEncoder().encode(text)
  return { stream: () => new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7))
      controller.close()
    },
  }) }
}

it('streams UTF-8 archive rows and commits only after the entire file is staged', async () => {
  const operations: string[] = []
  const actions = { begin: vi.fn(async () => 'job'), append: vi.fn(async (_job: string, text: string) => { operations.push(text) }), finish: vi.fn(async () => { operations.push('commit') }), cancel: vi.fn(async () => {}) }
  await importArchive('a', file('{"archive_version":1,"account":"a","records":1}\n{"text":"中文🙂"}\n'), actions, new AbortController().signal)
  expect(actions.begin).toHaveBeenCalledWith(1)
  expect(operations).toEqual(['{"text":"中文🙂"}\n', 'commit'])
  expect(actions.cancel).not.toHaveBeenCalled()
})

it('refuses another account and cancels staging on an interrupted or oversized input', async () => {
  const actions = { begin: vi.fn(async () => 'job'), append: vi.fn(async () => {}), finish: vi.fn(async () => {}), cancel: vi.fn(async () => {}) }
  await expect(importArchive('a', file('{"archive_version":1,"account":"b","records":0}\n'), actions, new AbortController().signal)).rejects.toThrow('invalid_archive_header')
  expect(actions.begin).not.toHaveBeenCalled()
  await expect(importArchive('a', file('{"archive_version":1,"account":"a","records":1}\n' + 'x'.repeat(262145)), actions, new AbortController().signal)).rejects.toThrow('archive_row_exceeds_frame')
  expect(actions.finish).not.toHaveBeenCalled(); expect(actions.cancel).toHaveBeenCalledWith('job')
})
