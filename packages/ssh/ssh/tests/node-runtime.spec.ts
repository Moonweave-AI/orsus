import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { bootstrapRemoteHelper, type SshBootstrapTarget } from '../src/bootstrap.ts'
import { compareVersions, helperRunsOn, runtimeSystemOf, selectTarMembers, type SshSetupProgress } from '../src/node-runtime.ts'
import { execSshCommand, probeHost } from '../src/probe.ts'

const PIN_VERSION = '24.24.0'
const script = (version: string): string => `#!/bin/sh\necho ${version}\n`

/** One tar member with a ustar header, as the official archives have. */
function member(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0)
  header.write('0000755\0', 100)
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
  header.write('0', 156)
  header.write('ustar\u000000', 257)
  header.fill(' ', 148, 156)
  header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148)
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)])
}

describe('the Node.js the helper needs', () => {
  it.each([
    ['v18.19.1', false], ['v20.19.0', false], ['v22.13.1', false], ['v22.14.0', true],
    ['v23.6.0', false], ['v23.7.0', true], ['v24.0.0', true], ['v26.1.0', true],
  ])('%s', (version, runs) => {
    expect(helperRunsOn(version)).toBe(runs)
  })

  it('orders versions by number', () => {
    expect(compareVersions('v24.10.0', 'v24.9.1')).toBeGreaterThan(0)
  })

  it.each([
    [{ remoteOs: 'Linux x86_64', libc: 'glibc 2.39' }, 'linux-x64'],
    [{ remoteOs: 'Linux aarch64' }, 'linux-arm64'],
    [{ remoteOs: 'Darwin arm64', macosVersion: '14.6' }, 'darwin-arm64'],
    [{ remoteOs: 'Darwin x86_64', macosVersion: '13.5' }, 'darwin-x64'],
    [{ remoteOs: 'Darwin x86_64', macosVersion: '12.7' }, { reason: 'old-macos' }],
    [{ remoteOs: 'Linux x86_64', libc: 'musl' }, { reason: 'musl' }],
    [{ remoteOs: 'Linux x86_64', libc: 'glibc 2.17' }, { reason: 'old-glibc' }],
    [{ remoteOs: 'Linux armv7l' }, { reason: 'unsupported-system' }],
    [{ remoteOs: 'FreeBSD amd64' }, { reason: 'unsupported-system' }],
  ])('names the official build for %j', (facts, expected) => {
    const system = runtimeSystemOf(facts)
    if (typeof expected === 'string') expect(system).toBe(expected)
    else expect(system).toMatchObject(expected)
  })

  it('keeps only the named archive members', () => {
    const tar = Buffer.concat([
      member('r/README.md', Buffer.from('no')), member('r/bin/node', Buffer.from('program')),
      member('r/LICENSE', Buffer.from('licence')), Buffer.alloc(1024),
    ])
    const kept = selectTarMembers(tar, ['r/bin/node', 'r/LICENSE'])
    expect(kept.includes('README')).toBe(false)
    expect(kept.length).toBe(4 * 512 + 1024)
    expect(() => selectTarMembers(tar, ['r/absent'])).toThrow('lacks r/absent')
  })
})

describe('sending bytes to the SSH client', () => {
  it('passes every byte value unchanged to a slow reader and reports progress', async () => {
    const payload = randomBytes(3 * 1024 * 1024)
    for (let byte = 0; byte < 256; byte++) payload[byte] = byte
    const seen: number[] = []
    const reader = "const {createHash}=require('node:crypto');const h=createHash('sha256');setTimeout(()=>{process.stdin.on('data',d=>h.update(d));process.stdin.on('end',()=>console.log(h.digest('hex')))},200)"
    const output = await execSshCommand(process.execPath, ['-e', reader], {
      stdin: payload, onStdinProgress: (sent, total) => { seen.push(sent / total) },
    })
    expect(output.stdout.trim()).toBe(createHash('sha256').update(payload).digest('hex'))
    expect(seen.at(-1)).toBe(1)
    expect(seen.length).toBeGreaterThan(10)
  })

  it('stops a transfer that is cancelled', async () => {
    const cancel = new AbortController()
    const running = execSshCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      stdin: randomBytes(4 * 1024 * 1024), signal: cancel.signal,
      onStdinProgress: () => { cancel.abort(new Error('cancelled by the person')) },
    })
    await expect(running).rejects.toThrow('cancelled by the person')
  })

  it('runs ssh.exe without connection sharing and hands it the script on standard input', async () => {
    let seen: { binary: string; args: readonly string[]; stdin: unknown } | undefined
    await probeHost({ host: 'sys01', platform: 'win32' }, undefined, async (binary, args, options) => {
      seen = { binary, args, stdin: options.stdin }
      return { exitCode: 0, stdout: 'orsus-ok\r\nLinux x86_64\r\norsus-node v24.1.0 /home/a b/node\r\n', stderr: '' }
    })
    expect(seen?.binary).toBe('ssh.exe')
    expect(seen?.args).not.toContain('-M')
    expect(seen?.args.at(-1)).toBe('/bin/sh -s')
    expect(seen?.stdin).not.toContain('\r')
  })
})

/**
 * A stand-in `ssh`: it runs the remote command on this machine, through the given login shell, with a
 * throw-away home folder and a `PATH` of its own, after the words a startup file printed.
 */
describe.skipIf(process.platform === 'win32')('a server reached through a stand-in ssh', () => {
  let root = ''
  let counter = 0
  beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'orsus-runtime-')) })
  afterAll(async () => { await rm(root, { recursive: true, force: true }) })

  async function server(options: { shell?: string; path?: string } = {}) {
    const base = join(root, `s${String(++counter)}`)
    const home = join(base, 'home of a person')
    await mkdir(home, { recursive: true })
    const ssh = join(base, 'ssh')
    const path = options.path ?? '/usr/bin:/bin'
    await writeFile(ssh, [
      '#!/bin/sh',
      'for last; do :; done',
      'echo "motd: welcome"',
      `cd '${home}' && exec env -i HOME='${home}' PATH='${path}' ${options.shell ?? '/bin/sh'} -c "$last"`,
      '',
    ].join('\n'))
    await chmod(ssh, 0o700)
    const install = async (relative: string, content: string): Promise<string> => {
      const target = join(home, relative)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
      await chmod(target, 0o755)
      return target
    }
    const target: SshBootstrapTarget = { host: 'box', sshBinary: ssh, systemNodePaths: [] }
    return { base, home, install, target }
  }

  it.each([
    '.nvm/versions/node/v24.3.0/bin/node',
    '.local/share/fnm/node-versions/v24.3.0/installation/bin/node',
    '.fnm/node-versions/v24.3.0/installation/bin/node',
    'Library/Application Support/fnm/node-versions/v24.3.0/installation/bin/node',
    '.volta/tools/image/node/24.3.0/bin/node',
    '.asdf/installs/nodejs/24.3.0/bin/node',
    '.local/share/mise/installs/node/24.3.0/bin/node',
    'n/bin/node',
    'miniconda3/bin/node',
    'anaconda3/envs/web/bin/node',
    'miniforge3/bin/node',
    '.linuxbrew/bin/node',
    '.local/bin/node',
    '.cache/orsus/node-24.3.0/bin/node',
  ])('finds the node in ~/%s', async (relative) => {
    const { install, target } = await server()
    const path = await install(relative, script('v24.3.0'))
    expect(await probeHost(target)).toMatchObject({ ok: true, hasNode: true, nodePath: path, nodeVersion: 'v24.3.0' })
  })

  it('takes a release folder before other places, else the first program that can run the helper', async () => {
    const { base, install, target } = await server()
    await install('.nvm/versions/node/v18.0.0/bin/node', script('v18.0.0'))
    await install('.local/bin/node', script('v22.14.0'))
    const system = join(base, 'opt node')
    await writeFile(system, script('v24.9.0'))
    await chmod(system, 0o755)
    await install('broken/bin/node', '#!/bin/sh\nexit 1\n')
    const listed = { ...target, systemNodePaths: [system] }
    expect(await probeHost(listed)).toMatchObject({ nodeVersion: 'v22.14.0' })
    const named = await install('.nvm/versions/node/v22.20.0/bin/node', script('v22.20.0'))
    expect(await probeHost(listed)).toMatchObject({ nodePath: named, nodeVersion: 'v22.20.0' })
  })

  it('looks through PATH, and a node that reads its input does not swallow the script', async () => {
    const { base, target } = await server({ path: '' })
    const bin = join(base, 'path bin')
    await mkdir(bin)
    await writeFile(join(bin, 'node'), '#!/bin/sh\ncat >/dev/null\necho v24.2.0\n')
    await chmod(join(bin, 'node'), 0o755)
    for (const tool of ['uname', 'cat', 'getconf', 'sw_vers']) {
      const real = ['/usr/bin', '/bin'].map(dir => join(dir, tool)).find(path => existsSync(path))
      if (real !== undefined) await symlink(real, join(bin, tool))
    }
    const found = await server({ path: bin })
    expect(await probeHost({ ...found.target, helperPath: join(bin, 'node') }))
      .toMatchObject({ nodePath: join(bin, 'node'), hasHelper: true })
    expect((await probeHost(target)).hasNode).toBe(false)
  })

  it.skipIf(!existsSync('/bin/csh'))('works when the login shell is csh', async () => {
    const { install, home, target } = await server({ shell: '/bin/csh' })
    await install('.nvm/versions/node/v24.3.0/bin/node', script('v24.3.0'))
    const booted = await bootstrapRemoteHelper(target)
    expect(booted.mode).toBe('bootstrapped-node')
    if (booted.mode === 'bootstrapped-node') expect(booted.helper.startsWith(join(home, '.cache/orsus/'))).toBe(true)
    const files = await server({ shell: '/bin/csh' })
    expect((await bootstrapRemoteHelper(files.target)).mode).toBe('posix-fallback')
  })

  /** A stand-in release: a shell script where the program is, and a member that must not be sent. */
  async function release(base: string, node = script(`v${PIN_VERSION}`)) {
    const probed = runtimeSystemOf({
      remoteOs: `${process.platform === 'darwin' ? 'Darwin' : 'Linux'} ${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`,
    })
    const system = typeof probed === 'string' ? probed : 'linux-x64'
    const top = `node-v${PIN_VERSION}-${system}`
    const archive = gzipSync(Buffer.concat([
      member(`${top}/bin/node`, Buffer.from(node)), member(`${top}/LICENSE`, Buffer.from('licence')),
      member(`${top}/README.md`, Buffer.from('not sent')), Buffer.alloc(1024),
    ]))
    const requests: string[] = []
    const fetchStub: typeof fetch = async (input) => {
      requests.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      return new Response(new Uint8Array(archive), { headers: { 'content-length': String(archive.length) } })
    }
    const runtime = {
      cacheDirectory: join(base, 'host cache'),
      pin: { version: PIN_VERSION, archives: { [system]: createHash('sha256').update(archive).digest('hex') } },
      fetch: fetchStub,
    }
    return { runtime, requests, system }
  }

  it('brings the pinned Node.js to a server without one, reporting each step, and reuses it', async () => {
    const { base, home, install, target } = await server()
    await install('.local/bin/node', script('v18.0.0'))
    const { runtime, requests, system } = await release(base)
    const steps: SshSetupProgress[] = []
    const booted = await bootstrapRemoteHelper({ ...target, runtime, onProgress: (step) => { steps.push(step) } })
    const node = join(home, `.cache/orsus/node-${PIN_VERSION}/bin/node`)
    expect(booted).toMatchObject({ mode: 'bootstrapped-node', launch: { kind: 'node-script', node } })
    expect(requests).toEqual([`https://nodejs.org/dist/v${PIN_VERSION}/node-v${PIN_VERSION}-${system}.tar.gz`])
    expect(await readFile(join(home, `.cache/orsus/node-${PIN_VERSION}/LICENSE`), 'utf8')).toBe('licence')
    expect(existsSync(join(home, `.cache/orsus/node-${PIN_VERSION}/README.md`))).toBe(false)
    expect((await readdir(join(home, '.cache/orsus'))).filter(name => name.startsWith('.'))).toEqual([])
    expect(steps.map(step => step.stage)).toEqual(expect.arrayContaining(['examine', 'download', 'send']))
    expect(steps).toContainEqual({ stage: 'send', percent: 100 })
    await bootstrapRemoteHelper({ ...target, runtime })
    expect(requests).toHaveLength(1)
  })

  it.skipIf(!existsSync('/bin/csh'))('brings Node.js to a server whose login shell is csh', async () => {
    const { base, home, target } = await server({ shell: '/bin/csh' })
    const { runtime } = await release(base)
    expect(await bootstrapRemoteHelper({ ...target, runtime })).toMatchObject({
      mode: 'bootstrapped-node', launch: { node: join(home, `.cache/orsus/node-${PIN_VERSION}/bin/node`) },
    })
  })

  it('keeps what the account prints at sign-in out of the files it reads and edits', async () => {
    const { home, target } = await server()
    const file = join(home, 'note.txt')
    await writeFile(file, 'old words\n')
    const booted = await bootstrapRemoteHelper(target)
    if (booted.mode !== 'posix-fallback') throw new Error(booted.mode)
    const ask = <T>(method: string, params: object, schema: z.ZodType<T>): Promise<T> =>
      booted.connection.request(method, params, schema)
    const at = { targetKey: file }
    expect(await ask('fs.stat', { target: at }, z.unknown())).toEqual({ version: 'posix:10', type: 'file', size: 10 })
    expect(await ask('fs.list', { target: { targetKey: home } }, z.array(z.object({ name: z.string() })))).toEqual([{ name: 'note.txt' }])
    expect(await ask('fs.readText', { target: at }, z.string())).toBe('old words\n')
    expect(Buffer.from(await ask('fs.readBytes', { target: at }, z.string()), 'base64').toString()).toBe('old words\n')
    await ask('fs.edit', {
      target: at, edit: { oldString: 'old', newString: 'new' }, policy: { mode: 'workspace-write', workspaceRoot: home },
    }, z.unknown())
    expect(await readFile(file, 'utf8')).toBe('new words\n')
    expect(await ask('executable', { command: 'cat' }, z.string())).toMatch(/^\/.*\/cat$/u)
  })

  it('lets two connections prepare one server at the same time', async () => {
    const { base, home, target } = await server()
    const { runtime } = await release(base)
    const both = await Promise.all([bootstrapRemoteHelper({ ...target, runtime }), bootstrapRemoteHelper({ ...target, runtime })])
    expect(both.map(result => result.mode)).toEqual(['bootstrapped-node', 'bootstrapped-node'])
    const folder = join(home, `.cache/orsus/node-${PIN_VERSION}`)
    expect((await readdir(folder)).sort()).toEqual(['LICENSE', 'bin'])
    expect((await readdir(join(home, '.cache/orsus'))).filter(name => name.startsWith('.'))).toEqual([])
  })

  it('leaves no half copy when the transfer breaks, and replaces a folder that does not run', async () => {
    const { base, home, install, target } = await server()
    const { runtime } = await release(base)
    const broken: Parameters<typeof bootstrapRemoteHelper>[2] = (binary, args, options) => execSshCommand(binary, args, {
      ...options,
      ...(options.stdin instanceof Uint8Array ? { stdin: options.stdin.subarray(0, options.stdin.length / 2) } : {}),
    })
    await expect(bootstrapRemoteHelper({ ...target, runtime }, undefined, broken)).rejects.toThrow()
    expect(await readdir(join(home, '.cache/orsus'))).toEqual([])
    await install(`.cache/orsus/node-${PIN_VERSION}/bin/node`, '#!/bin/sh\nexit 1\n')
    expect((await bootstrapRemoteHelper({ ...target, runtime })).mode).toBe('bootstrapped-node')
    expect((await stat(join(home, `.cache/orsus/node-${PIN_VERSION}/LICENSE`))).isFile()).toBe(true)
  })

  it('keeps a download whose connection broke after its last byte', async () => {
    const { base, target } = await server()
    const { runtime, requests } = await release(base)
    let calls = 0
    const fetchStub: typeof fetch = async (input, init) => {
      calls++
      // A server answers a range that starts at the end of the file with 416.
      if (new Headers(init?.headers).has('range')) return new Response(null, { status: 416 })
      const whole = await runtime.fetch(input)
      if (calls > 1) return whole
      const bytes = new Uint8Array(await whole.arrayBuffer())
      let pulls = 0
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls++ === 0) controller.enqueue(bytes)
          else controller.error(new Error('other side closed'))
        },
      }))
    }
    expect((await bootstrapRemoteHelper({ ...target, runtime: { ...runtime, fetch: fetchStub } })).mode).toBe('bootstrapped-node')
    expect(requests).toHaveLength(1)
  })

  it('refuses a download with another digest', async () => {
    const { base, target } = await server()
    const { runtime, system } = await release(base)
    const wrong = { ...runtime, pin: { version: PIN_VERSION, archives: { [system]: '0'.repeat(64) } } }
    await expect(bootstrapRemoteHelper({ ...target, runtime: wrong })).rejects.toThrow('could not be downloaded')
    expect(await readdir(runtime.cacheDirectory)).toEqual([])
  })

  it('serves files only, and says why to a command, when the sent Node.js does not run', async () => {
    const { base, home, target } = await server()
    const { runtime } = await release(base, '#!/bin/sh\necho "Illegal instruction"\nexit 132\n')
    const booted = await bootstrapRemoteHelper({ ...target, runtime })
    expect(booted).toMatchObject({ mode: 'posix-fallback', limit: { reason: 'cannot-run', detail: 'Illegal instruction' } })
    expect(await readdir(join(home, '.cache/orsus'))).toEqual([])
    if (booted.mode !== 'posix-fallback') return
    await expect(booted.connection.request('process.prepare', {}, { parse: (value: unknown) => value } as never))
      .rejects.toThrow(/serves files only, because the Node\.js that Orsus sent does not run.*22\.14 or later/u)
  })

  it.each([
    ['home-unwritable', undefined],
    ['noexec', ['chmod', '#!/bin/sh\nexit 0\n']],
    ['no-space', ['df', '#!/bin/sh\necho head\necho "disk 100 99 1000 99% /"\n']],
  ] as const)('names %s before anything is downloaded', async (reason, tool) => {
    const bin = join(root, `tools-${reason}`)
    await mkdir(bin)
    if (tool !== undefined) {
      await writeFile(join(bin, tool[0]), tool[1])
      await chmod(join(bin, tool[0]), 0o755)
    }
    const { base, home, target } = await server({ path: `${bin}:/usr/bin:/bin` })
    if (tool === undefined) await writeFile(join(home, '.cache'), '')
    const { runtime, requests } = await release(base)
    expect(await bootstrapRemoteHelper({ ...target, runtime })).toMatchObject({ mode: 'posix-fallback', limit: { reason } })
    expect(requests).toEqual([])
  })
})
