/** The server script that looks for Node.js, run by this machine's `/bin/sh` against stand-in programs. */

import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFinished } from 'vitest'
import { HELPER_NODE_SHELL_PATTERN, helperRunsOn } from '../src/node-runtime.ts'
import { buildProbeCommand } from '../src/probe.ts'

const run = promisify(execFile)

async function search(programs: Record<string, string>): Promise<{ found: string[]; asked: string[] }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-node search-')))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  for (const [path, body] of Object.entries(programs)) {
    await mkdir(dirname(join(home, path)), { recursive: true })
    await writeFile(join(home, path), `#!/bin/sh\necho "${path}" >> "${join(home, 'asked')}"\n${body}\n`)
    await chmod(join(home, path), 0o755)
  }
  await writeFile(join(home, 'probe.sh'), buildProbeCommand(undefined, []))
  const { stdout } = await run('/bin/sh', [join(home, 'probe.sh')], { env: { HOME: home, PATH: '/usr/bin:/bin' } })
  const asked = await readFile(join(home, 'asked'), 'utf8')
  return {
    found: stdout.split('\n').filter(line => line.startsWith('orsus-node ')).map(line => line.replace(`${home}/`, '')),
    asked: asked.trim().split('\n'),
  }
}

const nvm = (version: string): string => `.nvm/versions/node/v${version}/bin/node`

describe.skipIf(process.platform === 'win32')('the search for Node.js on a server', () => {
  it('asks release folders newest first and stops at the first that can run the helper', async () => {
    const { found, asked } = await search({
      [nvm('9.9.0')]: 'echo v9.9.0',
      [nvm('22.20.0')]: 'echo v22.20.0',
      [nvm('100.0.0')]: 'exit 1',
      [nvm('24.1.0')]: 'echo v24.1.0',
    })
    expect(found).toEqual([`orsus-node v24.1.0 ${nvm('24.1.0')}`])
    expect(asked).toEqual([nvm('100.0.0'), nvm('24.1.0')])
  })

  it('ends a program that hangs and goes on', async () => {
    const { found } = await search({
      [nvm('24.9.0')]: 'exec sleep 60',
      [nvm('22.14.0')]: 'echo v22.14.0',
    })
    expect(found).toEqual([`orsus-node v22.14.0 ${nvm('22.14.0')}`])
  }, 20_000)

  it('matches the same releases in the shell as in the Host', async () => {
    const versions = ['18.20.0', '22.13.9', '22.14.0', '22.99.0', '23.6.0', '23.7.0', '23.11.0', '24.0.0', '30.1.0', '100.0.0']
    const script = `for v in ${versions.map(version => `v${version}`).join(' ')}; do case $v in ${HELPER_NODE_SHELL_PATTERN}) echo "$v";; esac; done`
    const { stdout } = await run('/bin/sh', ['-c', script])
    expect(stdout.trim().split('\n')).toEqual(versions.filter(helperRunsOn).map(version => `v${version}`))
  })
})
