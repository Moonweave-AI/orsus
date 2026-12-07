import { PassThrough, Writable } from 'node:stream'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { describe, expect, it, vi } from 'vitest'
import { relayChannelOpener } from '../src/channel.ts'
import { Config, resolveConfig, type ConfigInput } from '../src/config.ts'

function settings(input: Partial<ConfigInput> = {}): Config {
  return Config({ environment: 'env-gpu', ...input })
}

describe('config', () => {
  it('fills defaults and freezes the result', () => {
    const config = resolveConfig(settings())
    expect(config).toMatchObject({
      environment: 'env-gpu', providerId: 'comfyui', host: '127.0.0.1', port: 8188, relayCommand: 'node', pollIntervalMs: 1000,
      jobTimeoutMs: 600_000, requestTimeoutMs: 60_000, maxConnections: 4, imageMicros: 0,
    })
    expect(config.templateDirectory).toBeUndefined()
    expect(Object.isFrozen(config)).toBe(true)
  })

  it('accepts an absolute template directory and an IPv6 loopback address', () => {
    const directory = process.platform === 'win32' ? 'C:\\templates' : '/templates'
    expect(resolveConfig(settings({ templateDirectory: directory, host: '::1', port: 9000 }))).toMatchObject({ templateDirectory: directory, host: '::1', port: 9000 })
  })

  it.each(['comfy.internal', 'localhost', '192.0.2.9', 'http://comfy', '127.0.0.1:8188'])('rejects %s before the relay can acquire an environment', (host) => {
    const config = settings({ host })
    const open = vi.fn()
    expect(() => resolveConfig(config)).toThrow('must be the environment loopback address')
    expect(() => relayChannelOpener(open, config)).toThrow('must be the environment loopback address')
    expect(open).not.toHaveBeenCalled()
  })

  it('uses the validated loopback address when settings change during environment acquisition', async () => {
    const config = settings({ host: '::1' })
    const acquired = Promise.withResolvers<undefined>()
    const stdout = new PassThrough()
    let request = ''
    const stdin = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        request += chunk.toString('utf8')
        if (request.includes('\r\n\r\n')) stdout.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
        callback()
      },
    })
    const spawn = vi.fn<SubprocessRuntime['spawn']>((): SubprocessHandle => ({
      stdin, stdout, stderr: undefined, control: undefined, collected: {},
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate: () => { stdin.destroy(); stdout.destroy() },
      waitForExit: () => Promise.resolve(true),
    }))
    const subprocess: Partial<SubprocessRuntime> = { spawn }
    const opener = relayChannelOpener(async () => {
      await acquired.promise
      return { subprocess: subprocess as SubprocessRuntime, workspace: process.cwd(), close: () => Promise.resolve() }
    }, config)
    const guard = new AbortController().signal
    const opening = opener(guard)
    config.host = '192.0.2.9'
    acquired.resolve(undefined)
    const channel = await opening
    try {
      expect((await channel.transport({ method: 'GET', path: '/queue' }, guard)).status).toBe(200)
      expect(spawn).toHaveBeenCalledOnce()
      expect(spawn.mock.calls[0]?.[0].argv.slice(-2)).toEqual(['::1', '8188'])
      expect(request).toContain('host: [::1]:8188\r\n')
    } finally {
      await channel.close()
    }
  })

  it('requires an environment', () => {
    expect(() => Config({} as ConfigInput)).toThrow()
    expect(() => resolveConfig(settings({ environment: '  ' }))).toThrow('`environment` is required')
  })

  it('rejects an unknown key', () => {
    const withExtra: Config = Object.assign(settings(), { surprise: 1 })
    expect(() => resolveConfig(withExtra)).toThrow('unknown config key "surprise"')
  })

  it('rejects out-of-range numbers at the schema', () => {
    expect(() => settings({ port: 0 })).toThrow()
    expect(() => settings({ port: 70_000 })).toThrow()
    expect(() => settings({ pollIntervalMs: 10 })).toThrow()
    expect(() => settings({ maxConnections: 0 })).toThrow()
    expect(() => settings({ imageMicros: -1 })).toThrow()
    expect(() => settings({ jobTimeoutMs: 0 })).toThrow()
  })

  it('rejects blank names, relative directories, and a poll slower than the job', () => {
    expect(() => resolveConfig(settings({ providerId: ' ' }))).toThrow('`providerId` must not be empty')
    expect(() => resolveConfig(settings({ relayCommand: '' }))).toThrow('`relayCommand` must not be empty')
    expect(() => resolveConfig(settings({ templateDirectory: 'templates' }))).toThrow('absolute path')
    expect(() => resolveConfig(settings({ pollIntervalMs: 5000, jobTimeoutMs: 1000 }))).toThrow('shorter than `jobTimeoutMs`')
  })
})
