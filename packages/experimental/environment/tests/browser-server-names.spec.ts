/** The settings step runs for real: `sh`, `node`, and a stand-in for the browser. */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withClearServerNames } from '../src/browser-server-names.ts'

const run = promisify(execFile)

it('leaves a command without a profile directory as it is', () => {
  const argv = ['env', 'DISPLAY=:99', 'x11vnc']
  expect(withClearServerNames(argv)).toBe(argv)
  const empty = ['chromium', '--user-data-dir=']
  expect(withClearServerNames(empty)).toBe(empty)
})

describe.skipIf(process.platform === 'win32')('a browser start inside an environment', () => {
  let root: string
  let profile: string
  const settings = (): Promise<string> => readFile(join(profile, 'Local State'), 'utf8')

  /** Start a stand-in that prints its arguments and the process id it was started with. */
  async function start(): Promise<{ readonly args: readonly string[]; readonly stderr: string }> {
    const [command, ...rest] = withClearServerNames([
      'env', 'MARK=a b', 'sh', '-c', 'printf "%s\\n" "$MARK" "$@"', 'browser', `--user-data-dir=${profile}`, 'about:blank',
    ])
    const { stdout, stderr } = await run(command ?? '', rest)
    return { args: stdout.trimEnd().split('\n'), stderr }
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orsus-names-'))
    profile = join(root, 'a profile')
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('writes the setting into a new profile and starts the same command', async () => {
    expect((await start()).args).toEqual(['a b', `--user-data-dir=${profile}`, 'about:blank'])
    expect(JSON.parse(await settings())).toEqual({ ssl: { ech_enabled: false } })
    expect(await readdir(profile)).toEqual(['Local State'])
  })

  it('keeps the other settings of a used profile and leaves a finished file alone', async () => {
    await mkdir(profile)
    await writeFile(join(profile, 'Local State'), '{"browser":{"enabled":["x"]},"ssl":{"ech_enabled":true,"rev":1}}')
    await start()
    expect(JSON.parse(await settings())).toEqual({ browser: { enabled: ['x'] }, ssl: { ech_enabled: false, rev: 1 } })
    const finished = '{ "ssl": { "ech_enabled": false } }'
    await writeFile(join(profile, 'Local State'), finished)
    await start()
    expect(await settings()).toBe(finished)
  })

  it('reports an unreadable settings file, leaves it alone, and still starts the browser', async () => {
    await mkdir(profile)
    await writeFile(join(profile, 'Local State'), '{"browser":')
    const { args, stderr } = await start()
    expect(args.at(-1)).toBe('about:blank')
    expect(stderr).toContain('SyntaxError')
    expect(await settings()).toBe('{"browser":')
  })
})
