/** One engine interface on every system: the platform is injected, so no system can fall behind the others. */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createComputerEngine, fileMarker, type SetupMarker } from '../src/computer-engine.ts'
import { Config, resolveDockerSpec } from '../src/config.ts'
import { LinuxEngine, type LinuxProcesses } from '../src/linux-engine.ts'
import { desktopRuntimeRoot } from '../src/managed-engine.ts'
import { WslEngine } from '../src/wsl-engine.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

const signal = (): AbortSignal => new AbortController().signal

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'engine-'))
  cleanup.push(() => rm(path, { recursive: true, force: true }))
  return path
}

describe('createComputerEngine', () => {
  const host = (platform: NodeJS.Platform, arch: string) => ({ dockerHost: undefined, homeDir: '/home/orsus', platform, arch })

  it.each(['x64', 'arm64'])('gives every system a starter on %s', (arch) => {
    const spec = resolveDockerSpec(Config({ dataStreams: 'admin-only' }), host('linux', arch))
    expect(createComputerEngine(host('win32', arch), spec, false)).toBeInstanceOf(WslEngine)
    expect(createComputerEngine(host('linux', arch), spec, false)).toBeInstanceOf(LinuxEngine)
    expect(createComputerEngine(host('darwin', arch), spec, true)?.ready()).toBe(true)
    expect(createComputerEngine(host('darwin', arch), spec, false)).toBeUndefined()
  })

  it.each(['darwin', 'linux', 'win32'] as const)('finds the Desktop runtime beside its Node on %s', (platform) => {
    const node = platform === 'win32' ? 'node.exe' : 'node'
    const exec = join('/app/resources/runtime/primary-runtime/dependencies/node/bin', node)
    expect(desktopRuntimeRoot(exec, platform)).toBe(join('/app/resources/runtime'))
    expect(desktopRuntimeRoot(join('/usr/bin', node), platform)).toBeUndefined()
  })

  it('finds the Windows Desktop runtime from a drive-letter path regardless of executable casing', () => {
    const exec = 'C:\\Program Files\\Orsus\\resources\\runtime\\primary-runtime\\dependencies\\node\\bin\\Node.exe'
    expect(desktopRuntimeRoot(exec, 'win32')).toBe('C:\\Program Files\\Orsus\\resources\\runtime')
  })

  it('remembers a setup between launches', async () => {
    const marker = fileMarker(join(await directory(), 'state', 'engine-state'))
    expect(marker.read()).toBeUndefined()
    marker.write('restart')
    expect(marker.read()).toBe('restart')
  })
})

describe('LinuxEngine', () => {
  async function engine(facts: { podman: boolean; managers?: string[]; installCode?: number; starts?: boolean; answers?: boolean }) {
    const calls: string[] = []
    const pids: number[] = []
    let serving = false
    const processes: LinuxProcesses = {
      find: (program) => {
        const present = program === 'podman' ? facts.podman : (facts.managers ?? ['apt-get', 'pkexec']).includes(program)
        return present ? `/usr/bin/${program}` : undefined
      },
      run: async (file, args) => {
        calls.push(`${file} ${args.join(' ')}`)
        if ((facts.installCode ?? 0) === 0) facts.podman = true
        return { code: facts.installCode ?? 0, output: '' }
      },
      start: (file, args) => {
        calls.push(`start ${file} ${args.join(' ')}`)
        serving = facts.starts !== false
        const child = spawn(process.execPath, ['-e', facts.starts === false ? '' : 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
        if (child.pid !== undefined) pids.push(child.pid)
        cleanup.push(async () => { child.kill() })
        return child
      },
      reachable: async () => serving && facts.answers !== false,
    }
    const marks: string[] = []
    const marker: SetupMarker = { read: () => undefined, write: (state) => { marks.push(state) } }
    const socket = join(await directory(), 'engine.sock')
    const linux = new LinuxEngine(socket, 10_000, marker, processes, 1)
    cleanup.push(() => linux.stop())
    return { linux, calls, socket, marks, pids }
  }

  it('starts a rootless service of an installed Podman without asking', async () => {
    const { linux, calls, socket, marks } = await engine({ podman: true })
    expect(await linux.ensure()).toBe(socket)
    expect(calls).toEqual([`start /usr/bin/podman system service --time=0 unix://${socket}`])
    expect(marks).toEqual(['ready'])
  })

  it('asks for administrator rights only on the person’s setup, through the system prompt', async () => {
    const { linux, calls } = await engine({ podman: false })
    await expect(linux.ensure()).rejects.toThrow('Set up')
    expect(calls).toEqual([])
    await linux.setup(signal())
    expect(calls[0]).toBe('/usr/bin/pkexec /bin/sh -c apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y podman uidmap')
  })

  it('says what happened when the permission is refused or nothing can install', async () => {
    const refused = await engine({ podman: false, installCode: 126 })
    await expect(refused.linux.setup(signal())).rejects.toThrow('permission was not given')
    expect(refused.linux.status()).toEqual({ stage: 'install-linux-engine', failed: true })
    const bare = await engine({ podman: false, managers: [] })
    await expect(bare.linux.setup(signal())).rejects.toThrow('Install Podman with your package manager')
  })

  it('does not leave a cancelled start shown as running or its child process alive', async () => {
    const { linux, pids } = await engine({ podman: true, answers: false })
    const controller = new AbortController()
    setTimeout(() => { controller.abort() }, 20)
    await expect(linux.ensure(controller.signal)).rejects.toThrow()
    expect(linux.status()).toEqual({ stage: 'start-engine', failed: true })
    expect(pids).toHaveLength(1)
    expect(() => process.kill(pids[0]!, 0)).toThrow()
  })

  it('reports a service that ends at once', async () => {
    const { linux } = await engine({ podman: true, starts: false })
    await expect(linux.ensure()).rejects.toThrow('podman info')
    expect(linux.status()).toEqual({ stage: 'start-engine', failed: true })
  })
})
