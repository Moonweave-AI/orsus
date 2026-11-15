/** Actual kernel network denial, when the platform's native confinement runner is usable. */
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { LocalSandboxProvider } from '../src/index.ts'
import { bwrapProfileArgs, seatbeltProfileArgs } from '../src/profiles.ts'

const nativeRunner = process.platform === 'darwin' ? 'sandbox-exec' : 'bwrap'
const args = process.platform === 'darwin'
  ? seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: '/' })
  : bwrapProfileArgs({ mode: 'read-only', workspaceRoot: '/' })
const supported = process.platform === 'darwin' || process.platform === 'linux'
const usable = supported && spawnSync(nativeRunner, [...args, '--', 'true'], {
  timeout: 5000, stdio: 'ignore',
}).status === 0
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

it.skipIf(!usable)('blocks an IP connection that succeeds without the per-call denial', async () => {
  const server = createServer((socket) => { socket.destroy() })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve() })
  })
  try {
    const address = server.address()
    if (typeof address !== 'object' || address === null) throw new Error('test server has no TCP address')
    const code = `const net = require('node:net'); const socket = net.connect(${String(address.port)}, '127.0.0.1');`
      + "socket.once('connect', () => { socket.destroy(); process.exit(0) }); socket.once('error', () => process.exit(2));"
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LocalSandboxProvider, {})
    const sandbox = ctx.sandbox
    const plain = await sandbox.confine([process.execPath, '-e', code], { mode: 'read-only', workspaceRoot: '/' })
    const allowed = spawnSync(plain.argv[0]!, plain.argv.slice(1), { encoding: 'utf8', timeout: 5000 })
    expect(allowed.signal).toBeNull()
    expect(allowed.status, allowed.stderr).toBe(0)
    const denied = await sandbox.confine([process.execPath, '-e', code], { mode: 'read-only', workspaceRoot: '/', network: 'deny' })
    const blocked = spawnSync(denied.argv[0]!, denied.argv.slice(1), { encoding: 'utf8', timeout: 5000 })
    expect(blocked.signal).toBeNull()
    expect(blocked.status, blocked.stderr).toBe(2)
  } finally {
    await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
  }
})
