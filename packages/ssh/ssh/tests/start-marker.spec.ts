/** What a server's start-up files print never reaches the reader of the helper's frames. */

import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RemoteHelperClient } from '@moonweaveai/orsus-remote-helper'
import { describe, expect, it, onTestFinished } from 'vitest'
import { classifySshFailure } from '../src/probe.ts'
import { START_NOISE_LIMIT, StartMarkerFilter, noStartText } from '../src/start-marker.ts'
import { SshTransport } from '../src/transport.ts'

async function through(filter: StartMarkerFilter, parts: readonly (string | Buffer)[]): Promise<string> {
  let said = ''
  filter.on('data', (chunk: Buffer) => { said += chunk.toString('utf8') })
  const done = new Promise<void>((resolve, reject) => { filter.once('end', resolve); filter.once('error', reject) })
  for (const part of parts) filter.write(part)
  filter.end()
  await done
  return said
}

const markerOf = (filter: StartMarkerFilter): string => `${filter.print.slice('echo '.length, -1)}\n`

describe('the start marker', () => {
  it('drops everything before it, also when it arrives in pieces, and passes the rest unchanged', async () => {
    const filter = new StartMarkerFilter()
    const marker = markerOf(filter)
    const said = await through(filter, ['conda activated\n(base) ', marker.slice(0, 7), marker.slice(7, 20), `${marker.slice(20)}frame`, ' two'])
    expect(said).toBe('frame two')
    expect(filter.fault()).toBeUndefined()
  })

  it('is another one for every connection', () => {
    expect(new StartMarkerFilter().print).not.toBe(new StartMarkerFilter().print)
  })

  it('says what the server printed instead when it never comes', async () => {
    const filter = new StartMarkerFilter()
    expect(await through(filter, ['Please choose a shell:\x1b[1m\n'])).toBe('')
    expect(filter.fault()).toMatch(/^\x1eorsus-ssh:no-start-marker Please choose a shell: \[1m\n/u)
    expect(filter.fault()).toContain('.bashrc')
    expect(noStartText('')).toContain('printed nothing')
    expect(classifySshFailure(filter.fault() ?? '')).toBe('other')
  })

  it('refuses a server that prints more than the limit', async () => {
    const filter = new StartMarkerFilter()
    await expect(through(filter, [Buffer.alloc(START_NOISE_LIMIT, 'y'), 'y'])).rejects.toThrow('did not start')
  })
})

describe.skipIf(process.platform === 'win32')('a connection whose helper never starts', () => {
  it('says what the server printed instead of only timing out', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orsus-start-'))
    const sshBinary = join(directory, 'ssh')
    // A start-up file that opens a menu and waits for input.
    await writeFile(sshBinary, `#!${process.execPath}\nprocess.stdout.write('pick a shell> '); setInterval(() => {}, 1000)\n`)
    await chmod(sshBinary, 0o755)
    const config = { launch: { kind: 'executable' as const }, requestTimeoutMs: 1500 }
    const client = new RemoteHelperClient(
      new SshTransport({ ...config, host: 'box', helper: '/opt/orsus/helper', sshBinary }),
      { ...config, helperHash: 'a'.repeat(64), workspace: '/w', maxFrameBytes: 4096, maxPending: 4, leaseMs: 30_000 },
    )
    onTestFinished(async () => {
      await client.dispose()
      await rm(directory, { recursive: true, force: true })
    })
    await expect(client.ready).rejects.toThrow('\x1eorsus-ssh:no-start-marker pick a shell>')
  })
})
