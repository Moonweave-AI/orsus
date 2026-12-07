import { Socket } from 'node:net'
import { SSH_PROTOCOL_VERSION, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import type { z } from 'zod'

const PROCESS_ID = 'a7b17d9c-5ebf-40d8-9e82-3d1ddae8517b'
const b64 = (text: string): string => Buffer.from(text).toString('base64')

function pathOf(params: unknown): string {
  return (params as { path?: string }).path ?? '/workspace'
}

function targetOf(params: unknown): string {
  return (params as { target: { targetKey: string } }).target.targetKey
}

/** Helper connection that serves process and file requests from a script, recording every call. */
export interface Helper extends HelperConnection {
  readonly prepared: unknown[]
  readonly calls: string[]
}

export interface HelperScript {
  /** Process outcome; absent keeps the process running until it is terminated. */
  readonly exit?: { readonly exitCode: number | null; readonly stdout?: string; readonly stderr?: string; readonly totalBytes?: number }
  readonly streamFailure?: Error
  readonly prepareFailure?: Error
}

export function fakeHelper(script: HelperScript, files: Readonly<Record<string, string>> = {}): Helper {
  const calls: string[] = []
  const prepared: unknown[] = []
  const finished = Promise.withResolvers<unknown>()
  void finished.promise.catch(() => {})
  const done = (exitCode: number | null, stdout = '', stderr = '', totalBytes?: number): unknown => ({
    outcome: { exitCode, signal: null },
    spills: {},
    collected: {
      stdout: { tail: b64(stdout), totalBytes: totalBytes ?? stdout.length },
      stderr: { tail: b64(stderr), totalBytes: stderr.length },
    },
  })
  const { exit } = script
  if (exit !== undefined) finished.resolve(done(exit.exitCode, exit.stdout, exit.stderr, exit.totalBytes))
  return {
    calls,
    prepared,
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
      executable: '/opt/cantilune/helper', root: '/run/cantilune-helper', workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/cantilune/helper' },
    request: <T>(method: string, params: unknown, schema: z.ZodType<T>): Promise<T> => {
      calls.push(method)
      const endpoint = { path: '/run/cantilune-helper/s', capability: '0'.repeat(64) }
      switch (method) {
        case 'process.prepare':
          prepared.push(params)
          if (script.prepareFailure !== undefined) return Promise.reject(script.prepareFailure)
          return Promise.resolve(schema.parse({ id: PROCESS_ID, streams: { stdin: endpoint, stdout: endpoint, stderr: endpoint } }))
        case 'process.start': return Promise.resolve(schema.parse({}))
        case 'process.done': return finished.promise.then(value => schema.parse(value))
        case 'process.wait': return Promise.resolve(schema.parse(true))
        case 'process.terminate':
          finished.resolve(done(null))
          return Promise.resolve(schema.parse(null))
        case 'fs.resolve': return Promise.resolve(schema.parse({ targetKey: pathOf(params), displayPath: pathOf(params) }))
        case 'fs.stat': {
          const path = targetOf(params)
          const content = files[path]
          if (content === undefined) return Promise.resolve(schema.parse(path === '/workspace' ? { version: 'v1', type: 'directory', size: 0 } : null))
          return Promise.resolve(schema.parse({ version: 'v1', type: 'file', size: content.length }))
        }
        case 'fs.readBytes': return Promise.resolve(schema.parse(b64(files[targetOf(params)] ?? '')))
        default: return Promise.reject(new Error(`unexpected ${method}`))
      }
    },
    connectStream: () => script.streamFailure === undefined ? Promise.resolve(new Socket()) : Promise.reject(script.streamFailure),
    dispose: () => Promise.resolve(),
  }
}
