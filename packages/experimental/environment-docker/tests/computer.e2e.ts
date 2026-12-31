/**
 * A whole agent computer on this machine's engine, without the app: start, import, create, run, open a terminal,
 * convert office files, reach a website, take a picture of the desktop, stop, remove. It only creates and removes
 * objects under its own name prefix, and reads one public page (`example.com`) through the egress service.
 * On Linux it also starts the image's browser without the managed policy, as in a computer made from an older image.
 * `ORSUS_E2E_COMPUTER_PIN` names a `computer-image.json` with its archive in `computer-image/` beside it.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { expect, it } from 'vitest'
import { EnvironmentId, ImageRef, withClearServerNames, type EnvironmentSpec } from '@moonweaveai/orsus-experimental-environment'
import { Config as EgressConfig, createEnvironmentEgressPlugin } from '@moonweaveai/orsus-experimental-environment-egress'
import { createComputerEngine } from '../src/computer-engine.ts'
import { COMPUTER_IMAGE_BUNDLE_DIRECTORY, ComputerImages, parseComputerImagePin } from '../src/computer-image.ts'
import { Config, resolveDockerSpec } from '../src/config.ts'
import { EngineClient } from '../src/engine.ts'
import { DockerEnvironmentProvider } from '../src/provider.ts'
import { normalizeContainerArch } from '../src/runtime.ts'
import type { HostFacts } from '../src/types.ts'
import { FixedCredentials } from './support/egress-host.ts'

const pinFile = process.env.ORSUS_E2E_COMPUTER_PIN

const PAGE = '<title>Orsus computer</title><body style="background:#1f7a5c;color:#fff;font:64px sans-serif">Orsus</body>'

/** Start a display, open the page in Chromium on it, and print the screen as base64. */
const PICTURE = [
  'export HOME=/tmp DISPLAY=:99',
  'Xvfb :99 -screen 0 1280x800x24 >/tmp/xvfb.log 2>&1 &',
  'sleep 2',
  `printf '%s' '${PAGE}' >/tmp/page.html`,
  'chromium --no-sandbox --no-first-run --user-data-dir=/tmp/profile --window-size=1280,800 file:///tmp/page.html >/tmp/chromium.log 2>&1 &',
  'for i in $(seq 1 30); do xdotool search --name "Orsus computer" >/dev/null 2>&1 && break; sleep 1; done',
  'xdotool search --name "Orsus computer" >/dev/null || { cat /tmp/chromium.log >&2; exit 1; }',
  'sleep 2',
  'import -window root png:/tmp/screen.png',
  'base64 -w0 /tmp/screen.png',
].join('\n')

/** Make a Word, a PowerPoint and an Excel file, turn each into a PDF, and print the text of the Word file. */
const OFFICE = [
  'set -e',
  'mkdir -p /workspace/office/pdf && cd /workspace/office',
  'printf "# Orsus office check\\n\\nForty-two\\n" >note.md',
  'pandoc note.md -o note.docx',
  'pandoc note.md -o slides.pptx',
  'printf "Name,Value\\nOrsus,42\\n" >table.csv',
  'soffice --headless --convert-to xlsx table.csv >/tmp/office.log 2>&1',
  'soffice --headless --convert-to pdf --outdir pdf note.docx slides.pptx table.xlsx >>/tmp/office.log 2>&1',
  'for name in note slides table; do head -c 5 "pdf/$name.pdf" | grep -q "%PDF-" || { cat /tmp/office.log >&2; exit 1; }; done',
  'pandoc note.docx -t plain',
].join('\n')

/** Read a public page with the command line and with the browser, both over HTTPS and only through the computer's own proxy. */
const INTERNET = [
  'export HOME=/tmp',
  'curl -fsS --retry 3 --retry-all-errors --max-time 30 https://example.com/ | grep -o "Example Domain" | head -1',
  'chromium --headless --no-sandbox --no-first-run --user-data-dir=/tmp/net-profile --dump-dom https://example.com/ 2>/tmp/net.log | grep -o "Example Domain" | head -1',
].join('\n')

/**
 * Node program: starts each browser command of its JSON argument in turn against its own listener, and prints for each
 * whether the first TLS message carries the encrypted server name field (extension 0xfe0d), or `silent`.
 */
const HELLO = `
const { spawn } = require('node:child_process')
const { createServer } = require('node:net')
const encrypted = (hello) => {
  let at = 5 + 4 + 2 + 32
  at += 1 + hello.readUInt8(at)
  at += 2 + hello.readUInt16BE(at)
  at += 1 + hello.readUInt8(at)
  const end = at + 2 + hello.readUInt16BE(at)
  for (at += 2; at < end; at += 4 + hello.readUInt16BE(at + 2)) if (hello.readUInt16BE(at) === 0xfe0d) return true
  return false
}
const first = (command) => new Promise((resolve) => {
  let browser
  const finish = (answer) => { clearTimeout(limit); server.close(); browser?.kill('SIGKILL'); resolve(answer) }
  const limit = setTimeout(() => finish('silent'), 45000)
  const server = createServer((socket) => {
    let hello = Buffer.alloc(0)
    socket.on('error', () => {}).on('data', (chunk) => {
      hello = Buffer.concat([hello, chunk])
      if (hello.length < 5 || hello.length < 5 + hello.readUInt16BE(3)) return
      socket.destroy()
      finish(encrypted(hello))
    })
  }).listen(0, '127.0.0.1', () => {
    const [name, ...rest] = command
    browser = spawn(name, [...rest, 'https://names.test:' + server.address().port + '/'], { stdio: ['ignore', 'ignore', 'inherit'] })
  })
})
;(async () => {
  const answers = []
  for (const command of JSON.parse(process.argv[1])) answers.push(await first(command))
  console.log(JSON.stringify(answers))
  process.exit(0)
})()
`

/** Fails a step that stands still with its name, before the time of the whole test is used up. */
async function within<T>(minutes: number, step: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new Error(`computer e2e: ${step} did not finish in ${String(minutes)} minutes`)) }, minutes * 60_000)
  })
  try { return await Promise.race([work, limit]) }
  finally { clearTimeout(timer) }
}

it('runs one agent computer from import to removal', async (test) => {
  const skip = (reason: string): never => {
    // A CI job that must test fails here; a skipped test would leave the job green.
    if (process.env.ORSUS_E2E_COMPUTER_REQUIRED === '1') throw new Error(`computer e2e NOT TESTED: ${reason}`)
    console.log(`computer e2e NOT TESTED: ${reason}`)
    return test.skip()
  }
  if (!pinFile) skip('ORSUS_E2E_COMPUTER_PIN is not set, so there is no computer image to import')
  const host: HostFacts = {
    dockerHost: process.env.DOCKER_HOST, homeDir: homedir(), platform: process.platform, arch: process.arch,
    xdgRuntimeDir: process.env.XDG_RUNTIME_DIR, uid: process.getuid?.(),
  }
  const root = await mkdtemp(join(tmpdir(), 'orsus-e2e-'))
  const spec = resolveDockerSpec(Config({
    namePrefix: `orsus-e2e-${randomUUID().slice(0, 8)}`, computerDirectory: root, requestTimeoutMs: 120_000,
    dataStreams: 'admin-only', pull: 'never',
  }), host)
  const managed = process.env.DOCKER_HOST ? undefined : createComputerEngine(host, spec)
  const images = new ComputerImages({
    pinFile, bundledDirectory: join(dirname(pinFile ?? ''), COMPUTER_IMAGE_BUNDLE_DIRECTORY),
    cacheDirectory: spec.computer.cacheDirectory, attempts: spec.computer.downloadAttempts,
  })
  // The egress service with its own defaults, as the app mounts it.
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(FixedCredentials)
  await ctx.plugin(createEnvironmentEgressPlugin({}), EgressConfig({}))
  const provider = new DockerEnvironmentProvider({
    spec, host, images, egress: () => ctx.egress, ...(managed === undefined ? {} : { managed }),
  })
  const environmentId = EnvironmentId(`env_${randomUUID().slice(0, 8)}`)
  let instance: string | undefined
  try {
    let probe = await within(2, 'the search for an engine', provider.probe())
    if (!probe.available) {
      try {
        probe = await within(12, 'the start of the engine', provider.prepareRuntime())
      } catch (error) {
        skip(`no engine: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (!probe.available) skip(`no engine: ${probe.reason ?? 'unavailable'}`)

    const arch = normalizeContainerArch(host.arch)
    const pin = parseComputerImagePin(await readFile(pinFile ?? '', 'utf8'))
    const entry = pin.images[arch === 'arm64' ? 'linux/arm64' : 'linux/amd64']
    if (entry === undefined) skip(`the pin has no image for ${arch ?? 'this machine'}`)
    const environment: EnvironmentSpec = {
      provider: 'docker', isolation: 'container', image: ImageRef(`orsus/env-gui@${entry?.ids[0] ?? ''}`),
      volumes: [], network: { posture: 'balanced' }, resources: { cpus: 2, memoryMiB: 4096, gpus: 0 },
      idleSuspendMinutes: 5, destroyAfterDays: 1, guiIdleStopMinutes: 10,
    }
    instance = (await within(8, 'the import of the image', provider.create(environment, environmentId))).instanceId
    await within(3, 'the start of the computer', provider.start(instance))

    const engine = new EngineClient(spec)
    const detection = await within(1, 'the second search for the engine', provider.detectRuntime())
    if (detection.status !== 'available') throw new Error('The engine stopped answering.')
    engine.setSocketPath(detection.runtime.socketPath)
    const computer = instance
    const run = (step: string, argv: readonly string[]) =>
      within(4, step, engine.exec(computer, argv, { signal: AbortSignal.timeout(230_000) }))
    const command = await run('the first command', ['sh', '-c', 'echo "$((6 * 7))"'])
    expect(command.stdout.trim()).toBe('42')
    const terminal = await run('the terminal', ['node', '/opt/orsus/helper-terminal-smoke.mjs', '/opt/orsus/helper'])
    expect(terminal.exitCode, terminal.stderr).toBe(0)
    const office = await run('the office files', ['sh', '-c', OFFICE])
    expect(office.exitCode, office.stderr).toBe(0)
    expect(office.stdout).toContain('Forty-two')
    const internet = await run('the website', ['sh', '-c', INTERNET])
    expect(internet.stdout.trim().split('\n'), internet.stderr).toEqual(['Example Domain', 'Example Domain'])
    const picture = await run('the picture of the desktop', ['sh', '-c', PICTURE])
    expect(picture.exitCode, picture.stderr).toBe(0)
    const png = Buffer.from(picture.stdout.trim(), 'base64')
    expect(png.subarray(1, 4).toString()).toBe('PNG')
    expect(png.length).toBeGreaterThan(5000)

    await within(2, 'the stop of the computer', provider.stop(instance))
    await within(2, 'the removal of the computer', provider.remove(instance, false))
    instance = undefined
  } finally {
    try {
      if (instance !== undefined) await provider.remove(instance, false)
    } finally {
      await provider.dispose()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }
}, 1_800_000)

it.skipIf(process.platform !== 'linux' || !pinFile)('turns encrypted server names off in a computer whose image has no policy for them', async () => {
  const run = promisify(execFile)
  const pin = parseComputerImagePin(await readFile(pinFile ?? '', 'utf8'))
  const entry = pin.images[normalizeContainerArch(process.arch) === 'arm64' ? 'linux/arm64' : 'linux/amd64']
  if (entry === undefined) throw new Error('The pin has no image for this machine.')
  const archive = join(dirname(pinFile ?? ''), COMPUTER_IMAGE_BUNDLE_DIRECTORY, entry.archive)
  const loaded = await within(8, 'the load of the image', run('docker', ['load', '--input', archive]))
  const image = /^Loaded image(?: ID)?: (\S+)$/mu.exec(loaded.stdout)?.[1]
  if (image === undefined) throw new Error(`docker load named no image: ${loaded.stdout}`)
  const browser = (profile: string): string[] => [
    'chromium', '--headless=new', '--no-sandbox', '--no-first-run', `--user-data-dir=/tmp/${profile}`, '--host-resolver-rules=MAP names.test 127.0.0.1',
  ]
  const commands = [browser('plain'), withClearServerNames(browser('cleared'))]
  const { stdout, stderr } = await within(4, 'the two browser starts', run('docker', [
    'run', '--rm', '--name', `orsus-e2e-${randomUUID().slice(0, 8)}`, '--tmpfs', '/etc/chromium/policies/managed', '--entrypoint', 'node', image,
    '-e', HELLO, '--', JSON.stringify(commands),
  ]))
  // The first answer shows that the test sees the field at all.
  expect(JSON.parse(stdout), stderr).toEqual([true, false])
}, 900_000)
