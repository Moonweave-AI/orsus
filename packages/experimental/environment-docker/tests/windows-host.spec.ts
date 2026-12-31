/**
 * Everything of an agent computer on Windows that needs no WSL: the engine pipe, real child processes for the
 * `wsl.exe` commands (a stand-in program answers them), the image download with resume and check, and clean-up.
 * On macOS and Linux the same code runs on a socket path.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { ComputerImages } from '../src/computer-image.ts'
import { wslProcesses, WslEngine, type WslProcesses } from '../src/wsl-engine.ts'

/** A space and non-ASCII letters, as in many Windows profile paths. */
async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orsus 测试-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

const STAND_IN = `
const { appendFileSync, existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const [, , directory, ...args] = process.argv
const line = args.join(' ')
appendFileSync(join(directory, 'calls'), line + '\\n')
const created = join(directory, 'created')
if (args.includes('--list')) process.stdout.write(existsSync(created) ? 'orsus-computer\\r\\n' : '')
if (args.includes('--install')) writeFileSync(created, '')
if (line.endsWith('dial-stdio')) process.stdin.pipe(process.stdout)
if (line.includes('sleep infinity')) { writeFileSync(join(directory, 'keep-alive'), String(process.pid)); setInterval(() => {}, 1000) }
`

const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch (_gone) {
    return false
  }
}

const echo = (path: string) => new Promise<string>((resolve, reject) => {
  const socket = connect(path, () => { socket.write('GET /_ping') })
  socket.once('data', (chunk: Buffer) => { resolve(chunk.toString()); socket.destroy() })
  socket.once('error', reject)
})

it('runs the wsl.exe commands as real processes, relays the engine pipe and leaves nothing behind', async () => {
  const root = await folder()
  const program = join(root, 'wsl stand-in.cjs')
  await writeFile(program, STAND_IN)
  const processes: WslProcesses = {
    run: (file, args, signal, variables) => wslProcesses.run(process.execPath, [program, root, file, ...args], signal, variables),
    start: (file, args) => wslProcesses.start(process.execPath, [program, root, file, ...args]),
  }
  const pipePath = process.platform === 'win32' ? `\\\\.\\pipe\\orsus-engine-test-${randomUUID()}` : join(root, 'e.sock')
  const spec = { distribution: 'orsus-computer', source: 'Ubuntu-24.04', setupTimeoutMs: 60_000, startTimeoutMs: 60_000, pipePath }
  const engine = new WslEngine(spec, processes)
  onTestFinished(() => engine.stop())
  expect(await engine.ensure()).toBe(pipePath)
  expect(await echo(pipePath)).toBe('GET /_ping')
  const calls = (await readFile(join(root, 'calls'), 'utf8')).split('\n')
  expect(calls.slice(0, 4)).toEqual([
    'wsl.exe --status',
    'wsl.exe --list --quiet',
    'wsl.exe --install --distribution Ubuntu-24.04 --name orsus-computer --no-launch',
    expect.stringContaining('apt-get install -y docker.io'),
  ])
  expect(calls).toContain('wsl.exe --distribution orsus-computer --user root --exec docker system dial-stdio')
  await expect.poll(() => readdir(root)).toContain('keep-alive')
  const keepAlive = Number(await readFile(join(root, 'keep-alive'), 'utf8'))
  await engine.stop()
  await expect.poll(() => alive(keepAlive), { timeout: 5000 }).toBe(false)
  await expect(echo(pipePath)).rejects.toThrow()
  // The name is free again for the next start.
  await engine.ensure()
  expect(await echo(pipePath)).toBe('GET /_ping')
// A dozen real Node processes, started one after another.
}, 20_000)

it('resumes a broken download over real HTTP, checks its sha256 and keeps only the finished file', async () => {
  const data = Buffer.alloc(3 * 1024 * 1024, 'orsus')
  const ranges: (string | undefined)[] = []
  const server = createServer((req, res) => {
    ranges.push(req.headers.range)
    const from = Number(/^bytes=(\d+)-$/u.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(req.headers.range === undefined ? 200 : 206, { 'content-length': data.length - from })
    if (ranges.length === 1) res.write(data.subarray(0, data.length / 2), () => { setTimeout(() => { res.destroy() }, 50) })
    else res.end(data.subarray(from))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => { server.closeAllConnections(); server.close() })
  const root = await folder()
  const archive = 'orsus-1.0.0-computer-linux-amd64.tar.gz'
  const pinFile = join(root, 'computer-image.json')
  await writeFile(pinFile, JSON.stringify({
    version: 1, tag: 'v1.0.0', images: {
      'linux/amd64': {
        archive, url: 'https://release.invalid/image', size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'), ids: [`sha256:${'a'.repeat(64)}`],
      },
    },
  }))
  const cacheDirectory = join(root, 'cache')
  const local = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/image`
  const images = new ComputerImages({ pinFile, cacheDirectory, attempts: 3, fetch: (_url, init) => fetch(local, init) })
  let loaded = 0
  await images.install('linux/amd64', async (path) => { loaded = (await readFile(path)).length }, new AbortController().signal)
  expect(loaded).toBe(data.length)
  expect(ranges).toHaveLength(2)
  expect(ranges[1]).toMatch(/^bytes=[1-9]\d*-$/u)
  expect(await readdir(cacheDirectory)).toEqual([archive])
})
