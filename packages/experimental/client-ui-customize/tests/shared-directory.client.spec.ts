/** The directory is read once for every part that shows it, kept until the Host reports a change, in every window. */
import { expect, it, vi } from 'vitest'
import { IntegrationsSource, type IntegrationsClientRemote } from '../src/client/directory/source.ts'
import { SharedDirectory, type DirectoryStreams } from '../src/client/directory/shared-directory.ts'

/** A Host whose change stream every window follows. */
function host() {
  const windows = new Set<(revision: number) => void>()
  let revision = 1
  let apps: string[] = []
  const directory = vi.fn(async () => ({ ok: true as const, value: { apps: [...apps] } as never }))
  const streams: DirectoryStreams = {
    $stream: () => {
      const queue = [revision]
      let wake = (): void => {}
      let disposed = false
      windows.add((next) => { queue.push(next); wake() })
      return {
        async *[Symbol.asyncIterator]() {
          while (!disposed) {
            const value = queue.shift()
            if (value === undefined) await new Promise<void>((resolve) => { wake = resolve })
            else yield { value: value as never, accept: () => {} }
          }
        },
        dispose: async () => { disposed = true; wake() },
      }
    },
  }
  const change = (app: string): void => {
    apps = [...apps, app]
    revision += 1
    for (const notify of windows) notify(revision)
  }
  return { directory, streams, change }
}

function openWindow(remote: ReturnType<typeof host>) {
  const shared = new SharedDirectory()
  // Only the two methods these parts call.
  const integrations = { directory: remote.directory, changes: () => (async function* () {})() } as never as
    IntegrationsClientRemote
  const pages = [new IntegrationsSource(integrations, shared), new IntegrationsSource(integrations, shared)]
  const stop = shared.watch(remote.streams, integrations)
  shared.subscribe(() => { for (const page of pages) void page.reload() })
  return { shared, pages, stop }
}

const appsOf = (page: IntegrationsSource) => page.source.getSnapshot().data?.apps

it('joins and keeps reads, and shows one change in two windows', async () => {
  const remote = host()
  const first = openWindow(remote)
  const second = openWindow(remote)
  await new Promise(resolve => setTimeout(resolve, 0))
  const readAll = () => Promise.all([...first.pages, ...second.pages].map(page => page.reload()))

  await readAll()
  await readAll()
  expect(remote.directory).toHaveBeenCalledTimes(2)

  remote.change('mail')
  await vi.waitFor(() => {
    for (const page of [...first.pages, ...second.pages]) expect(appsOf(page)).toEqual(['mail'])
  }, { timeout: 1_000 })
  expect(remote.directory).toHaveBeenCalledTimes(4)

  // Without the stream nothing is kept, so an open page reads again.
  first.stop()
  await first.pages[0]?.reload()
  await first.pages[0]?.reload()
  expect(remote.directory).toHaveBeenCalledTimes(6)
  second.stop()
})

it('does not keep a failed answer', async () => {
  const shared = new SharedDirectory()
  const failed = { ok: false as const, error: { code: 'x', message: 'no', details: {} } as never }
  const fetch = vi.fn(async () => failed)
  await shared.read(fetch)
  await shared.read(fetch)
  expect(fetch).toHaveBeenCalledTimes(2)
})
