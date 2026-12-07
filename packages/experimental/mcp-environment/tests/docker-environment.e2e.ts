/**
 * MCP servers inside a real container: the server process and its port are visible only in the container.
 * Skips without a Docker engine. Uses `node:22-alpine`, labelled containers, and removes everything it creates.
 */
import { spawnSync } from 'node:child_process'
import { hostname } from 'node:os'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import McpResources from '@moonweaveai/cantilune-mcp-resources'
import { createScope } from '@moonweaveai/cantilune-scope'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import * as McpClient from '@moonweaveai/cantilune-mcp-client'
import { DockerExecRuntime, docker, dockerAvailable, E2E_LABEL } from './support/docker-exec.ts'

const fixture = fileURLToPath(new URL('../../../mcp/mcp-client/tests/fixtures/placed-server.mjs', import.meta.url))
const IMAGE = 'node:22-alpine'
const run = randomUUID().slice(0, 8)
const owner = { id: brandString<SessionId>('e2e-agent') } as Agent

describe.skipIf(!dockerAvailable())('MCP servers inside a container environment', () => {
  const name = `cantilune-s1-13-${run}`
  let containerHostname = ''
  let ctx: Context

  /**
   * Whether a process whose command line contains the marker is visible to the Host or to the container. On the Host
   * the Docker CLI clients that carry the marker as an argument are not the server and are ignored.
   */
  const visible = (marker: string, where: 'host' | 'container'): boolean => where === 'host'
    ? spawnSync('ps', ['-axo', 'args='], { encoding: 'utf8' }).stdout.split('\n').some(line => line.includes(marker) && !/\bdocker\b/u.test(line))
    : docker('exec', name, 'sh', '-c', `ps -o args | grep -c '[${marker[0]}]${marker.slice(1)}' || true`).trim() !== '0'

  beforeAll(async () => {
    docker('run', '-d', '--name', name, '--label', `${E2E_LABEL}=${run}`, '--network', 'none', IMAGE, 'sleep', 'infinity')
    docker('cp', fixture, `${name}:/tmp/placed-server.mjs`)
    containerHostname = docker('inspect', '-f', '{{.Config.Hostname}}', name).trim()
    ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(McpResources)
    const runtime = new DockerExecRuntime(ctx, name)
    ctx.provide('mcpPlacement', {
      open: () => Promise.resolve({ world: 'environment' as const, subprocess: runtime, workspace: '/tmp', closed: new Promise<void>(() => {}), close: () => Promise.resolve() }),
    })
  }, 120_000)

  afterAll(async () => {
    await ctx.fiber.dispose()
    docker('rm', '-f', name)
  }, 60_000)

  async function where(): Promise<{ hostname: string; pid: number }> {
    const result = await ctx.tools.execute({
      name: 'mcp__placed__where', arguments: {}, agent: owner, callId: ToolCallId('where'), signal: new AbortController().signal,
    })
    const text = JSON.stringify(result).replaceAll('\\"', '"')
    return { hostname: /"hostname":"([^"]+)"/u.exec(text)?.[1] ?? '', pid: Number(/"pid":(\d+)/u.exec(text)?.[1]) }
  }

  it('runs a stdio server in the container only', async () => {
    const marker = `stdio-${run}`
    const scope = createScope(ctx, owner)
    onTestFinished(() => scope.dispose())
    await scope.ctx.plugin(McpClient, McpClient.Config({
      transport: 'stdio', serverName: 'placed', command: 'node', args: ['/tmp/placed-server.mjs', 'stdio', marker],
      placement: 'environment', failOnStartupError: true,
    }))
    const answer = await where()
    expect(answer.hostname).toBe(containerHostname)
    expect(answer.hostname).not.toBe(hostname())
    expect(visible(marker, 'container')).toBe(true)
    expect(visible(marker, 'host')).toBe(false)
    await scope.dispose()
    await expect.poll(() => visible(marker, 'container'), { timeout: 10_000 }).toBe(false)
  }, 60_000)

  it('reaches an HTTP server on container loopback through port forwarding', async () => {
    const marker = `http-${run}`
    docker('exec', '-d', name, 'node', '/tmp/placed-server.mjs', 'http', '8931', marker)
    await expect.poll(() => visible(marker, 'container'), { timeout: 10_000 }).toBe(true)
    const scope = createScope(ctx, owner)
    onTestFinished(() => scope.dispose())
    await scope.ctx.plugin(McpClient, McpClient.Config({
      transport: 'streamable-http', serverName: 'placed', url: 'http://127.0.0.1:8931/mcp', placement: 'environment', failOnStartupError: true,
    }))
    expect((await where()).hostname).toBe(containerHostname)
    // The Host has nothing listening on the server's port.
    const hostReachable = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port: 8931 }, () => { socket.destroy(); resolve(true) })
      socket.on('error', () => { resolve(false) })
    })
    expect(hostReachable).toBe(false)
    expect(visible(marker, 'host')).toBe(false)
    await scope.dispose()
    await expect.poll(() => visible('placed-server.mjs http', 'container'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => docker('exec', name, 'sh', '-c', "ps -o args | grep -c '[-]e const net'|| true").trim(), { timeout: 10_000 }).toBe('0')
  }, 60_000)

  it('shows the same server on the Host when it is placed there', async () => {
    const marker = `host-${run}`
    const scope = createScope(ctx, owner)
    onTestFinished(() => scope.dispose())
    await scope.ctx.plugin(McpClient, McpClient.Config({
      transport: 'stdio', serverName: 'placed', command: process.execPath, args: [fixture, 'stdio', marker], failOnStartupError: true,
    }))
    expect((await where()).hostname).toBe(hostname())
    expect(visible(marker, 'host')).toBe(true)
    expect(visible(marker, 'container')).toBe(false)
  }, 60_000)
})
