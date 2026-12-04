/** Port forwards through a placement target whose subprocess runtime is the local one. */

import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { McpPlacementProvider, McpPlacementTarget } from '@moonweaveai/dsh-mcp-client'
import LocalSubprocessRuntime from '@moonweaveai/dsh-subprocess-local'
import { boot, fakeAgent, type Harness } from './harness.ts'

let harness: Harness | undefined
const servers: Server[] = []

afterEach(async () => {
  await harness?.dispose()
  harness = undefined
  for (const server of servers.splice(0)) server.close()
})

async function echoServer(): Promise<number> {
  const server = createServer((socket) => { socket.pipe(socket) })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return typeof address === 'object' && address !== null ? address.port : 0
}

function roundTrip(url: string, text: string): Promise<string> {
  const { port } = new URL(url)
  return new Promise((resolve, reject) => {
    const socket: Socket = createConnection({ host: '127.0.0.1', port: Number(port) })
    socket.once('error', reject)
    socket.once('close', () => { reject(new Error('connection closed')) })
    socket.once('connect', () => { socket.write(text) })
    socket.once('data', (data) => { socket.destroy(); resolve(data.toString('utf8')) })
  })
}

interface Placement { readonly opened: string[]; readonly closed: string[]; end: () => void }

async function withPlacement(ctx: Context, options: { failOpen?: boolean; abortAfterOpen?: AbortController } = {}): Promise<Placement> {
  await ctx.plugin(LocalSubprocessRuntime)
  const opened: string[] = []
  const closed: string[] = []
  let end = (): void => {}
  const ended = new Promise<void>((resolve) => { end = resolve })
  const provider: McpPlacementProvider = {
    open: (request) => {
      opened.push(request.serverName)
      if (options.failOpen === true) return Promise.reject(new Error('placement refused'))
      const target: McpPlacementTarget = {
        subprocess: ctx.subprocess, workspace: process.cwd(), closed: ended,
        close: () => { closed.push(request.serverName); return Promise.resolve() },
      }
      options.abortAfterOpen?.abort()
      return Promise.resolve(target)
    },
  }
  ctx.provide('mcpPlacement', provider)
  return { opened, closed, end }
}

describe('forward_port', () => {
  it('keeps several forwards ordered by port and closes them one by one', async () => {
    harness = await boot()
    await withPlacement(harness.ctx)
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const high = await echoServer()
    const low = await echoServer()
    await harness.run(agent, { action: 'forward_port', port: Math.max(high, low) })
    await harness.run(agent, { action: 'forward_port', port: Math.min(high, low) })
    const status = await harness.run(agent, { action: 'status' })
    expect((status.forwards as { port: number }[]).map(forward => forward.port)).toEqual([Math.min(high, low), Math.max(high, low)])
    await harness.run(agent, { action: 'forward_port', port: low, close: true })
    expect(await harness.run(agent, { action: 'status' })).toMatchObject({ forwards: [{ port: high }] })
  }, 20_000)

  it('releases the target when the open is cancelled before the listener starts', async () => {
    harness = await boot()
    const controller = new AbortController()
    const placement = await withPlacement(harness.ctx, { abortAfterOpen: controller })
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    await expect(harness.run(agent, { action: 'forward_port', port: 3000 }, controller.signal)).rejects.toThrow()
    expect(placement.closed).toEqual(['forward:3000'])
  }, 20_000)

  it('forwards a Host loopback port to a server in the environment and closes on request', async () => {
    harness = await boot()
    const placement = await withPlacement(harness.ctx)
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const port = await echoServer()
    const opened = await harness.run(agent, { action: 'forward_port', port })
    expect(opened).toMatchObject({ action: 'forward_port', port, url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u) as string })
    expect(await roundTrip(String(opened.url), 'ping')).toBe('ping')
    expect(await harness.run(agent, { action: 'forward_port', port })).toEqual(opened)
    expect(placement.opened).toEqual([`forward:${port}`])
    expect(await harness.run(agent, { action: 'status' })).toMatchObject({ forwards: [{ port, url: opened.url }] })
    expect(await harness.run(agent, { action: 'forward_port', port, close: true })).toEqual({ action: 'forward_port', port, closed: true })
    expect(placement.closed).toEqual([`forward:${port}`])
    expect(await harness.run(agent, { action: 'forward_port', port, close: true })).toMatchObject({ closed: false })
    await expect(roundTrip(String(opened.url), 'x')).rejects.toThrow()
  }, 20_000)

  it('refuses a connection to a closed port without ending the forward', async () => {
    harness = await boot()
    await withPlacement(harness.ctx)
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const dead = await echoServer()
    servers.pop()?.close()
    await new Promise(resolve => setTimeout(resolve, 50))
    const opened = await harness.run(agent, { action: 'forward_port', port: dead })
    await expect(roundTrip(String(opened.url), 'x')).rejects.toThrow()
    expect(await harness.run(agent, { action: 'status' })).toMatchObject({ forwards: [{ port: dead }] })
  }, 20_000)

  it('limits forwards, refuses the Host and a missing placement provider, and reports a refused placement', async () => {
    harness = await boot({ config: { maxForwards: 1, maxForwardedConnections: 1 } })
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    await expect(harness.run(agent, { action: 'forward_port', port: 3000 })).rejects.toThrow('needs a placement provider')
    const placement = await withPlacement(harness.ctx)
    const first = await echoServer()
    await harness.run(agent, { action: 'forward_port', port: first })
    await expect(harness.run(agent, { action: 'forward_port', port: first + 1 })).rejects.toThrow('limited to 1 forwards')
    const host = fakeAgent('s2')
    await harness.bind(host.agent, 'host')
    await expect(harness.run(host.agent, { action: 'forward_port', port: 3000 })).rejects.toThrow('open http://127.0.0.1:3000 directly')
    expect(placement.opened).toHaveLength(1)
  }, 20_000)

  it('releases the target when the listener cannot start, and counts an open in flight', async () => {
    harness = await boot()
    const refused = await withPlacement(harness.ctx, { failOpen: true })
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    await expect(harness.run(agent, { action: 'forward_port', port: 3000 })).rejects.toThrow('placement refused')
    expect(refused.opened).toHaveLength(1)
    await expect(harness.run(agent, { action: 'forward_port', port: 3000 }, AbortSignal.abort())).rejects.toThrow()
  })

  it('closes a forward when its target ends, when the Agent is disposed, and when the plugin stops', async () => {
    harness = await boot()
    const placement = await withPlacement(harness.ctx)
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const port = await echoServer()
    const opened = await harness.run(agent, { action: 'forward_port', port })
    placement.end()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(placement.closed).toEqual([`forward:${port}`])
    expect(await harness.run(agent, { action: 'status' })).toMatchObject({ forwards: [] })
    await expect(roundTrip(String(opened.url), 'x')).rejects.toThrow()
  }, 20_000)

  it('closes forwards on Agent disposal and plugin disposal', async () => {
    harness = await boot()
    const placement = await withPlacement(harness.ctx)
    const one = fakeAgent('s1')
    const two = fakeAgent('s2')
    await harness.bind(one.agent)
    await harness.bind(two.agent, 'project')
    const port = await echoServer()
    await harness.run(one.agent, { action: 'forward_port', port })
    await harness.run(two.agent, { action: 'forward_port', port })
    harness.ctx.emit('agent/disposed', { agent: one.agent })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(placement.closed).toHaveLength(1)
    await harness.dispose()
    harness = undefined
    expect(placement.closed).toHaveLength(2)
  }, 20_000)

  it('refuses connections past the connection cap', async () => {
    harness = await boot({ config: { maxForwardedConnections: 1 } })
    await withPlacement(harness.ctx)
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const port = await echoServer()
    const opened = await harness.run(agent, { action: 'forward_port', port })
    const url = new URL(String(opened.url))
    const held = createConnection({ host: '127.0.0.1', port: Number(url.port) })
    await new Promise(resolve => held.once('connect', resolve))
    held.write('a')
    await new Promise(resolve => held.once('data', resolve))
    await expect(roundTrip(String(opened.url), 'b')).rejects.toThrow()
    held.destroy()
  }, 20_000)
})
