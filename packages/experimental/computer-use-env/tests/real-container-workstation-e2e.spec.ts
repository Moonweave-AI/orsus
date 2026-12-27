/**
 * Real live Colima Docker Agent Desktop Container Workstation & Container Desktop CUA end-to-end suite.
 * Exercises the built local `orsus/env-gui:local` image with Xvfb (`:99`), XFCE4, `x11vnc` (`:5900`),
 * `orsus-container-daemon` (`:17700`), AT-SPI2 + xdotool CUA, headed persistent Chromium CDP (`:9222`),
 * persistent `/shell/exec` & `/workspace` deliverables, zero-token skill compilation & replay,
 * built-in `/opt/orsus/helper` (`exec-stdio`), and real `DockerEnvironmentProvider` snapshot/mutate/restore rollback.
 * Skips cleanly only when Docker is unavailable or `orsus/env-gui:local` is absent.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import { brandString } from '@moonweaveai/orsus-brand'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import {
  assignStableShortIds,
  CuaTraceRecorder,
  compileTraceToSkill,
  computeTreeStateHash,
  replayCompiledSkill,
  type CompressedUiNode,
  type SkillReplayRuntime,
} from '@moonweaveai/orsus-cua'
import {
  EnvironmentId,
  ImageRef,
  type EnvironmentBinding,
  type EnvironmentSpec,
} from '@moonweaveai/orsus-experimental-environment'
import type { RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/orsus-tools'
import { systemClock } from '@moonweaveai/orsus-util-time'
import {
  Config as DockerConfig,
  DockerEnvironmentProvider,
  resolveDockerSpec,
  type DockerSnapshotMetadata,
} from '../../environment-docker/src/index.ts'
import { dockerExecRuntime } from '../../browser-use-env/tests/support/docker-exec.ts'
import {
  Config,
  ContainerDaemonClient,
  createComputerEnvironmentPlugin,
  desktopEnv,
  resolveConfig,
} from '../src/index.ts'
import { pngSize } from '../src/operations.ts'

const IMAGE = 'orsus/env-gui:local'
const LONG_RUNNING = ['Xvfb', 'startxfce4', 'xfce4-session', 'xfwm4', 'x11vnc', 'dbus-daemon']

function resolveDockerBin(): string {
  const pathCheck = spawnSync('docker', ['--version'], { encoding: 'utf8' })
  if (pathCheck.status === 0) return 'docker'
  const brewCheck = spawnSync('/opt/homebrew/bin/docker', ['--version'], { encoding: 'utf8' })
  if (brewCheck.status === 0) return '/opt/homebrew/bin/docker'
  return 'docker'
}

const DOCKER_BIN = resolveDockerBin()

function dockerCli(...args: string[]): string {
  const result = spawnSync(DOCKER_BIN, args, { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed (${String(result.status)}): ${result.stderr || result.stdout}`)
  }
  return result.stdout
}

function liveWorkstationAvailable(): boolean {
  if (spawnSync(DOCKER_BIN, ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' }).status !== 0) {
    return false
  }
  return spawnSync(DOCKER_BIN, ['image', 'inspect', IMAGE], { encoding: 'utf8' }).status === 0
}

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe.skipIf(!liveWorkstationAvailable())('real live Colima Docker workstation & container desktop CUA e2e', () => {
  const run = randomUUID().replace(/-/gu, '').slice(0, 8)
  const containerName = `orsus-real-ws-${run}`
  const runLabel = `orsus-test=real-workstation-${run}`
  const runtimeDir = '/tmp/orsus-desktop'

  let ctx: Context
  let tool: ToolDefinition | undefined
  let agent: Agent
  let daemon: ContainerDaemonClient | undefined
  let thunarAppHandle = ''
  let thunarPid = 0
  let chromiumStarted = false
  let tempRoot = ''

  const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

  const inside = (command: string): string => dockerCli('exec', containerName, 'bash', '-c', command)

  const cua = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    if (tool === undefined) throw new Error('cua tool not registered')
    return await tool.execute({ method, params }, fakeOf<ToolRunContext>({ agent, signal: new AbortController().signal }))
  }

  const waitFor = async (what: string, check: () => Promise<boolean>, timeoutMs = 45_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs
    while (!await check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await pause(400)
    }
  }

  const httpControl = async (
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> => {
    const script = `
const http = require('node:http');
const payload = process.env.REQ_BODY ? Buffer.from(process.env.REQ_BODY, 'utf8') : undefined;
const req = http.request({
  host: '127.0.0.1',
  port: 17700,
  path: process.env.REQ_PATH,
  method: process.env.REQ_METHOD,
  headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {},
}, (res) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    process.stdout.write(JSON.stringify({ status: res.statusCode ?? 0, json: JSON.parse(text) }));
  });
});
req.on('error', (err) => { process.stderr.write(String(err)); process.exit(1); });
if (payload) req.write(payload);
req.end();
`
    const args = [
      'exec',
      '-e', `REQ_METHOD=${method}`,
      '-e', `REQ_PATH=${path}`,
      ...(body === undefined ? [] : ['-e', `REQ_BODY=${JSON.stringify(body)}`]),
      containerName,
      'node', '-e', script,
    ]
    const out = dockerCli(...args).trim()
    return JSON.parse(out) as { readonly status: number; readonly json: Record<string, unknown> }
  }

  beforeAll(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), `orsus-real-ws-${run}-`))
    dockerCli(
      'run', '-d',
      '--name', containerName,
      '--label', runLabel,
      '--shm-size=512m',
      '--init',
      '--entrypoint', 'sleep',
      IMAGE,
      'infinity',
    )

    const runtime = dockerExecRuntime(
      containerName,
      argv => LONG_RUNNING.includes(argv[0] ?? '') ? ['pkill', '-TERM', '-x', argv[0] ?? ''] : undefined,
    )
    const liveAgents = new Map<string, Agent>()
    agent = fakeOf<Agent>({
      id: brandString<SessionId>(`ws-agent-${run}`),
      ctx: new Context(),
      session: { requestHeader: () => undefined },
      options: { name: 'OrsusWorkstation', provider: 'test', model: 'vision' },
    })
    liveAgents.set(agent.id, agent)

    ctx = new Context()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => liveAgents.get(id) }))
    ctx.provide('environments', fakeOf<Context['environments']>({
      ensureGui: () => Promise.reject(Object.assign(new Error('use desktop-owned stack'), { code: 'ENVIRONMENT_GUI_UNAVAILABLE' })),
      guiStatus: () => ({ running: false }),
      touchGui: () => undefined,
      getSupervisedBrowser: () => undefined,
      acquireInputLease: () => ({ release: () => undefined }),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: () => fakeOf<EnvironmentBinding>({
        data: {
          environmentId: EnvironmentId(`ws-env-${run}`),
          isolation: 'container',
          workspacePath: '/workspace',
        },
      }),
    }))
    ctx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { tool = definition; return () => {} },
      attestEffect: () => () => {},
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({ getSectionOrder: () => 1, section: () => () => {} }))
    // A screenshot keeps its captured pixels: the model reads the display at its own size.
    let saved: Uint8Array | undefined
    ctx.provide('attachments', fakeOf<Context['attachments']>({
      saveImages: (images: readonly { data: Uint8Array }[]) => {
        saved = images[0]?.data
        const size = pngSize(Buffer.from(saved ?? []))
        return Promise.resolve([fakeOf<ImageAttachmentRef>({ attachmentId: 'shot', ...size, originalDimensions: size })])
      },
      readImageRequest: () => {
        const size = pngSize(Buffer.from(saved ?? []))
        return Promise.resolve({ mediaType: 'image/png', data: saved, ...size })
      },
    }))
    ctx.provide('llm', fakeOf<Context['llm']>({
      resolveModelInfo: () => Promise.resolve({ inputModalities: ['text', 'image'] }),
      imageRequestTarget: () => ({ maxWidth: 4096 }),
    }))

    await ctx.plugin(ComputerUseRegistry)
    const desktopConfig = Config({
      display: 'x11',
      displayName: ':99',
      width: 1280,
      height: 800,
      vncPort: 5900,
      runtimeDir,
      sessionCommand: 'startxfce4',
      persistentDaemon: true,
      startTimeoutMs: 90_000,
      commandTimeoutMs: 45_000,
      launchTimeoutMs: 60_000,
      idleStopMs: 300_000,
      pollIntervalMs: 400,
    })
    await ctx.plugin(createComputerEnvironmentPlugin({
      worlds: () => Promise.resolve({ subprocess: runtime, workspace: '/workspace', close: () => Promise.resolve() }),
    }), desktopConfig)

    // Boot the live desktop stack (Xvfb :99 + D-Bus + XFCE4 + x11vnc :5900) through the real plugin.
    const capabilities = await cua('getCapabilities') as { platform: string; methods: string[] }
    expect(capabilities.platform).toBe('linux')

    // Start a dedicated persistent `orsus-container-daemon` bound to ORSUS_CONTROL_PORT=17700 over the live :99 desktop.
    const resolved = resolveConfig(desktopConfig)
    daemon = new ContainerDaemonClient({
      subprocess: runtime,
      cwd: '/workspace',
      env: {
        ...desktopEnv(resolved),
        ORSUS_CONTROL_PORT: '17700',
        CHROMIUM_CDP_PORT: '9222',
        WORKSPACE: '/workspace',
      },
      pythonCommand: '/usr/bin/python3',
      display: 'x11',
      clock: systemClock,
      requestTimeoutMs: 30_000,
      maxResponseBytes: 32 * 1024 * 1024,
      stopGraceMs: 3000,
    })
    // Eagerly start the persistent daemon so its HTTP control server on :17700 is listening before tests run.
    const initialPing = await daemon.call('ping', {}) as { ok: boolean; controlServer: { port: number } }
    expect(initialPing.ok).toBe(true)
    expect(initialPing.controlServer.port).toBe(17700)
  }, 180_000)

  afterAll(async () => {
    if (chromiumStarted) {
      spawnSync(DOCKER_BIN, ['exec', containerName, 'pkill', '-TERM', '-f', 'chromium'], { encoding: 'utf8' })
    }
    await daemon?.dispose().catch(() => undefined)
    if (ctx !== undefined) {
      await ctx.fiber.dispose().catch(() => undefined)
    }
    spawnSync(DOCKER_BIN, ['rm', '-f', containerName], { encoding: 'utf8' })
    if (tempRoot.length > 0) {
      await rm(tempRoot, { recursive: true, force: true })
    }
    const remaining = spawnSync(
      DOCKER_BIN,
      ['ps', '-aq', '--filter', `label=${runLabel}`],
      { encoding: 'utf8' },
    ).stdout.trim()
    expect(remaining).toBe('')
  }, 120_000)

  it('verifies Xvfb :99 + XFCE4 + x11vnc :5900 RFB handshake + built-in /opt/orsus/helper + container daemon :17700', async () => {
    // 1. Verify built-in helper binary integrity matches /opt/orsus/helper.sha256.
    const actualSha = inside('sha256sum /opt/orsus/helper | cut -d" " -f1').trim()
    const recordedSha = inside('cat /opt/orsus/helper.sha256').trim()
    expect(actualSha).toMatch(/^[0-9a-f]{64}$/u)
    expect(actualSha).toBe(recordedSha)

    // 2. Verify live Xvfb :99, XFCE4, and x11vnc processes are running inside the container.
    const psOut = inside('ps -eo comm=')
    expect(psOut).toContain('Xvfb')
    expect(psOut).toContain('x11vnc')
    expect(psOut).toMatch(/xfwm4|xfce4-session/u)

    // 3. Verify real VNC RFB server handshake on TCP port 5900 (`RFB 003.008\n`).
    const rfbBanner = dockerCli('exec', containerName, 'node', '-e', `
const net = require('node:net');
const sock = net.createConnection({ host: '127.0.0.1', port: 5900 });
const timer = setTimeout(() => { process.stderr.write('timeout'); process.exit(1); }, 10000);
let buf = Buffer.alloc(0);
sock.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  if (buf.length >= 12) {
    clearTimeout(timer);
    process.stdout.write(buf.subarray(0, 12).toString('ascii'));
    sock.destroy();
  }
});
sock.on('error', (err) => { clearTimeout(timer); process.stderr.write(String(err)); process.exit(1); });
`)
    expect(rfbBanner).toMatch(/^RFB 003\.\d{3}\n$/u)

    // 4. Verify persistent `orsus-container-daemon` JSON-RPC + HTTP control server on :17700.
    const ping = await daemon!.call('ping', {}) as {
      ok: boolean
      atspi: boolean
      display: string
      controlServer: { port: number; endpoints: string[] }
    }
    expect(ping.ok).toBe(true)
    expect(ping.atspi).toBe(true)
    expect(ping.display).toBe('x11')
    expect(ping.controlServer.port).toBe(17700)
    expect(ping.controlServer.endpoints).toContain('/screen/capture')
    expect(ping.controlServer.endpoints).toContain('/shell/exec')
    expect(ping.controlServer.endpoints).toContain('/browser/cdp')
  }, 60_000)

  it('captures a real live container desktop PNG screenshot (> 2 KB, PNG magic bytes, >= 800x600)', async () => {
    // Capture via HTTP control daemon `/screen/capture` on :17700.
    const httpShot = await httpControl('GET', '/screen/capture')
    expect(httpShot.status).toBe(200)
    expect(httpShot.json.mimeType).toBe('image/png')
    const pngBuffer = Buffer.from(String(httpShot.json.data), 'base64')
    expect(pngBuffer.length).toBeGreaterThan(2048)
    expect(pngBuffer.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    const dims = pngSize(pngBuffer)
    expect(dims.width).toBeGreaterThanOrEqual(800)
    expect(dims.height).toBeGreaterThanOrEqual(600)

    // Capture via JSON-RPC `screen.capture` over persistent stdio daemon.
    const rpcShot = await daemon!.call('screen.capture', {}) as { mimeType: string; data: string; bytes: number }
    expect(rpcShot.mimeType).toBe('image/png')
    const rpcPng = Buffer.from(rpcShot.data, 'base64')
    expect(rpcPng.length).toBeGreaterThan(2048)
    expect(rpcPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(pngSize(rpcPng)).toEqual(dims)
  }, 60_000)

  it('lists X11/AT-SPI windows, dispatches real CUA mouse + keyboard input on :99, and launches headed Chromium with live CDP', async () => {
    // Prepare a real marker file in /workspace and open a visible Thunar window on :99
    // (XFCE4 starts `thunar --daemon` headless, so opening a folder creates a real visible X11 window).
    inside(
      'mkdir -p /workspace/cua-check && echo "live-desktop-ok" > /workspace/cua-check/marker.txt && '
      + 'nohup env DISPLAY=:99 DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/orsus-desktop/bus '
      + 'HOME=/tmp/orsus-desktop/home XDG_CONFIG_HOME=/tmp/orsus-desktop/home/.config '
      + 'XDG_CACHE_HOME=/tmp/orsus-desktop/home/.cache XDG_DATA_HOME=/tmp/orsus-desktop/home/.local/share '
      + 'XDG_RUNTIME_DIR=/tmp/orsus-desktop GNOME_ACCESSIBILITY=1 NO_AT_BRIDGE=0 '
      + 'thunar /workspace >/tmp/thunar-launch.log 2>&1 </dev/null &',
    )

    // Attach to the live Thunar instance inside :99 via the `cua` tool (`getApp`).
    const app = await cua('getApp', { selector: 'thunar' }) as { appHandle: string; pid: number; name: string }
    expect(app.appHandle).toMatch(/^app:\d+:\d+$/u)
    expect(app.pid).toBeGreaterThan(0)
    thunarAppHandle = app.appHandle
    thunarPid = app.pid

    // Verify real X11 window listing via `cua('listWindows')` and AT-SPI app listing via `/a11y/tree`.
    await waitFor('Thunar X11 window', async () => {
      const windows = await cua('listWindows', { appHandle: thunarAppHandle }) as { title: string; windowId: number }[]
      return windows.some(win => win.title.includes('Thunar'))
    })
    const windows = await cua('listWindows', { appHandle: thunarAppHandle }) as {
      windowId: number
      title: string
      bounds: { x: number; y: number; width: number; height: number }
    }[]
    expect(windows.length).toBeGreaterThan(0)
    const mainWin = windows.find(win => win.title.includes('Thunar')) ?? windows[0]!
    expect(mainWin.bounds.width).toBeGreaterThan(200)
    expect(mainWin.bounds.height).toBeGreaterThan(150)

    const a11yHttp = await httpControl('GET', '/a11y/tree')
    expect(a11yHttp.status).toBe(200)
    const listedApps = a11yHttp.json.apps as { pid: number; name: string }[]
    expect(listedApps.some(candidate => candidate.pid === thunarPid)).toBe(true)

    // Real CUA mouse move/click via `/input/mouse` on :17700 targeting the Thunar window center.
    const centerX = Math.round(mainWin.bounds.x + mainWin.bounds.width / 2)
    const centerY = Math.round(mainWin.bounds.y + mainWin.bounds.height / 2)
    const mouseRes = await httpControl('POST', '/input/mouse', { action: 'click', x: centerX, y: centerY })
    expect(mouseRes.status).toBe(200)
    expect(mouseRes.json.ok).toBe(true)

    // Real CUA keyboard shortcut + typing via `cua` tool & `/input/keyboard`: Ctrl+L -> `/workspace/cua-check` -> Return.
    await cua('pressKey', { appHandle: thunarAppHandle, key: 'l', modifiers: ['control'] })
    await pause(300)
    const kbTypeRes = await httpControl('POST', '/input/keyboard', { action: 'type', text: '/workspace/cua-check' })
    expect(kbTypeRes.status).toBe(200)
    expect(kbTypeRes.json.ok).toBe(true)
    await cua('pressKey', { appHandle: thunarAppHandle, key: 'Return' })

    // Verify Thunar actually navigated to `/workspace/cua-check` in the live X11/AT-SPI state!
    await waitFor('Thunar navigated to cua-check', async () => {
      const state = await cua('getState', { appHandle: thunarAppHandle }) as { tree: string }
      return /cua-check - Thunar/u.test(state.tree)
    })

    // Launch headed persistent Chromium inside :99 and verify live CDP on :9222 through `/browser/cdp`!
    inside(
      'mkdir -p /workspace/.chromium-profile /tmp/gui-browser/xdg-cache && '
      + 'nohup env DISPLAY=:99 DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/orsus-desktop/bus '
      + 'XDG_CONFIG_HOME=/workspace/.chromium-profile/.xdg-config XDG_CACHE_HOME=/tmp/gui-browser/xdg-cache '
      + 'chromium --no-sandbox --disable-dev-shm-usage --disable-gpu --no-first-run --no-default-browser-check '
      + '--user-data-dir=/workspace/.chromium-profile --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 '
      + 'about:blank >/tmp/chromium-cdp.log 2>&1 </dev/null &',
    )
    chromiumStarted = true

    let cdpVersion: { readonly Browser?: string; readonly webSocketDebuggerUrl?: string } | undefined
    await waitFor('Chromium CDP /json/version on :9222', async () => {
      const res = await httpControl('POST', '/browser/cdp', { port: 9222, path: '/json/version' })
      if (res.status !== 200 || res.json.ok !== true) return false
      const data = res.json.data as { readonly Browser?: string; readonly webSocketDebuggerUrl?: string }
      cdpVersion = data
      return typeof data.webSocketDebuggerUrl === 'string'
    }, 45_000)

    expect(cdpVersion?.Browser ?? '').toMatch(/Chrom/iu)
    expect(cdpVersion?.webSocketDebuggerUrl ?? '').toMatch(/^ws:\/\/127\.0\.0\.1:9222\/devtools\/browser\//u)
    // Confirm persistent Chromium user-data-dir was populated inside /workspace.
    expect(inside('test -d /workspace/.chromium-profile && ls -A /workspace/.chromium-profile | wc -l').trim()).not.toBe('0')
  }, 120_000)

  it('persists bash cwd and /workspace deliverables across multiple /shell/exec and /mcp calls', async () => {
    const step1 = await httpControl('POST', '/shell/exec', {
      command: 'mkdir -p /workspace/deliverables && cd /workspace/deliverables && printf "deliverable-line-1\\n" > report.md',
    })
    expect(step1.status).toBe(200)
    expect(step1.json.exitCode).toBe(0)
    expect(step1.json.cwd).toBe('/workspace/deliverables')

    // Second call omits `cwd` and relies on the persistent shell cwd tracked by the daemon.
    const step2 = await httpControl('POST', '/shell/exec', {
      command: 'printf "deliverable-line-2\\n" >> report.md && pwd && cat report.md',
    })
    expect(step2.status).toBe(200)
    expect(step2.json.exitCode).toBe(0)
    expect(step2.json.cwd).toBe('/workspace/deliverables')
    expect(String(step2.json.stdout)).toContain('/workspace/deliverables')
    expect(String(step2.json.stdout)).toContain('deliverable-line-1')
    expect(String(step2.json.stdout)).toContain('deliverable-line-2')

    // Verify MCP JSON-RPC `/mcp` endpoint (`initialize`, `tools/list`, `tools/call` `shell_exec`).
    const mcpInit = await httpControl('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    expect(mcpInit.status).toBe(200)
    expect((mcpInit.json.result as { serverInfo: { name: string } }).serverInfo.name).toBe('orsus-container-daemon')

    const mcpRead = await httpControl('POST', '/mcp', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'shell_exec', arguments: { command: 'cat /workspace/deliverables/report.md' } },
    })
    expect(mcpRead.status).toBe(200)
    const structured = (mcpRead.json.result as { structuredContent: { exitCode: number; stdout: string } }).structuredContent
    expect(structured.exitCode).toBe(0)
    expect(structured.stdout).toBe('deliverable-line-1\ndeliverable-line-2')
  }, 60_000)

  it('compiles a live container CUA trace into a deterministic skill and replays it with tokensUsed: 0', async () => {
    expect(thunarAppHandle).not.toBe('')

    const observeLiveState = async (): Promise<{
      readonly nodes: readonly CompressedUiNode[]
      readonly stateHash: string
      readonly windowTitle: string
    }> => {
      const state = await cua('getState', { appHandle: thunarAppHandle, compressed: true }) as {
        tree: string
        compressedTree?: string
        stateHash?: string
        windows: { title: string }[]
      }
      const treeReply = await daemon!.call('tree', {
        pid: thunarPid,
        maxElements: 2000,
        maxDepth: 25,
        scope: null,
      }) as {
        status: string
        elements?: {
          index: number
          depth: number
          role: string
          name: string
          text: string | null
          states: string[]
          actions: string[]
          bounds: [number, number, number, number] | null
        }[]
      }
      const nodes = assignStableShortIds(treeReply.elements ?? [])
      return {
        nodes,
        stateHash: state.stateHash ?? computeTreeStateHash(nodes),
        windowTitle: state.windows[0]?.title ?? 'Thunar',
      }
    }

    const before = await observeLiveState()
    expect(before.nodes.length).toBeGreaterThan(0)
    const targetNode = before.nodes.find(
      node => node.name.length > 0 && node.bounds !== undefined && node.bounds.width > 0 && node.bounds.height > 0,
    ) ?? before.nodes[0]!

    // Record a verified 2-step routine against the live container desktop:
    // Step 1 (L0): daemon IPC `windows` check; Step 2 (L1): AT-SPI semantic hover by shortId on the observed node.
    const recorder = new CuaTraceRecorder()
    const traceId = recorder.startTrace({
      name: 'Container Workstation Inspect Routine',
      description: 'Zero-token deterministic replay over live container desktop',
      appSelector: 'thunar',
    })
    const t0 = performance.now()
    const rpcWindows = await daemon!.call('windows', { pid: thunarPid }) as { windows: unknown[] }
    expect(rpcWindows.windows.length).toBeGreaterThan(0)
    recorder.recordStep(traceId, {
      preStateHash: before.stateHash,
      postStateHash: before.stateHash,
      intent: 'Query Thunar windows over persistent container daemon L0 IPC',
      action: 'click',
      tier: 'L0',
      semanticAnchor: { role: targetNode.role, name: targetNode.name, shortId: targetNode.shortId },
      postAssertion: { expectedNodeShortId: targetNode.shortId },
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      verified: true,
    })

    const t1 = performance.now()
    await cua('hover', {
      appHandle: thunarAppHandle,
      targetId: targetNode.shortId,
    })
    const afterStep2 = await observeLiveState()
    recorder.recordStep(traceId, {
      preStateHash: before.stateHash,
      postStateHash: afterStep2.stateHash,
      intent: `Hover [${targetNode.shortId}] on live container desktop`,
      action: 'hover',
      tier: 'L1',
      semanticAnchor: {
        shortId: targetNode.shortId,
        role: targetNode.role,
        name: targetNode.name,
        semanticPath: targetNode.semanticPath,
      },
      postAssertion: { expectedNodeShortId: targetNode.shortId },
      latencyMs: Math.max(1, Math.round(performance.now() - t1)),
      verified: true,
    })

    const trace = recorder.finishTrace(traceId)
    const compiled = compileTraceToSkill(trace, {
      skillName: 'container-workstation-zero-token-skill',
      maxRetries: 2,
    })
    expect(compiled.name).toBe('container-workstation-zero-token-skill')
    expect(compiled.steps).toHaveLength(2)
    expect(compiled.sourceCode).toContain('verify_and_retry')

    let replayExecutions = 0
    const replayRuntime: SkillReplayRuntime = {
      observeState: observeLiveState,
      async executeStep(step, tier) {
        replayExecutions += 1
        if (tier === 'L0') {
          const reply = await daemon!.call('windows', { pid: thunarPid }) as { windows: unknown[] }
          expect(reply.windows.length).toBeGreaterThan(0)
          return
        }
        const live = await observeLiveState()
        const matched = live.nodes.find(n => n.shortId === step.semanticAnchor.shortId) ?? targetNode
        await cua('hover', {
          appHandle: thunarAppHandle,
          targetId: matched.shortId,
        })
      },
    }

    const replay = await replayCompiledSkill(compiled, replayRuntime)
    expect(replay.ok, replay.failure).toBe(true)
    expect(replay.tokensUsed).toBe(0)
    expect(replay.stepsExecuted).toBe(2)
    expect(replay.tiersUsed).toEqual(['L0', 'L1'])
    expect(replay.stepOutcomes.every(outcome => outcome.ok)).toBe(true)
    expect(replayExecutions).toBe(2)
  }, 90_000)

  it('exercises real DockerEnvironmentProvider connect(/opt/orsus/helper) + snapshot + mutate + time-travel restore rollback', async () => {
    const prefix = `orsus-rws-${run}`
    const envId = EnvironmentId(`snap-${run}`)
    const dockerSpec = resolveDockerSpec(DockerConfig({
      socketPath: '',
      socketRoot: tempRoot,
      namePrefix: prefix,
      dataStreams: 'admin-only',
      pull: 'never',
      requestTimeoutMs: 120_000,
    }), {
      dockerHost: process.env.DOCKER_HOST,
      homeDir: homedir(),
      platform: process.platform,
    })
    const provider = new DockerEnvironmentProvider({ spec: dockerSpec })
    let instanceId: string | undefined
    const snapshotImages: string[] = []

    try {
      const probed = await provider.probe()
      expect(probed.available, probed.available ? undefined : probed.reason).toBe(true)

      // A pinned reference names exactly one image: here the id of the one under test.
      const envSpec: EnvironmentSpec = {
        provider: 'docker',
        isolation: 'container',
        image: ImageRef(`orsus/env-gui@${dockerCli('image', 'inspect', '--format', '{{.Id}}', IMAGE).trim()}`),
        network: { posture: 'disabled' },
        resources: { cpus: 2, memoryMiB: 1024, gpus: 0 },
        volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
        idleSuspendMinutes: 30,
        destroyAfterDays: 7,
        guiIdleStopMinutes: 15,
      }
      const created = await provider.create(envSpec, envId)
      instanceId = created.instanceId
      await provider.start(instanceId)

      // Verify built-in `/opt/orsus/helper` connects over `exec-stdio` and answers heartbeat + fs.list.
      const conn = await (provider as {
        connect(id: string): Promise<{
          readonly kind: 'remote-helper'
          readonly transport: string
          readonly connection: RemoteHelperConnection
          close(): Promise<void>
        }>
      }).connect(instanceId)
      try {
        expect(conn.kind).toBe('remote-helper')
        expect(conn.transport).toBe('exec-stdio')
        const hello = await conn.connection.ready
        expect(hello.platform).toBe('linux')
        expect(hello.hash).toMatch(/^[0-9a-f]{64}$/u)
        expect(await conn.connection.request('heartbeat', {}, z.null())).toBeNull()
      } finally {
        await conn.close()
      }

      // 1. Write baseline deliverable inside /workspace.
      const writeV1 = await provider.exec(instanceId, [
        'sh', '-c', 'printf "baseline-deliverable-v1\\n" > /workspace/deliverable.txt && cat /workspace/deliverable.txt',
      ])
      expect(writeV1.exitCode).toBe(0)
      expect(writeV1.stdout.trim()).toBe('baseline-deliverable-v1')

      // 2. Snapshot container + persistent /workspace volume.
      const snapshotRef = await provider.snapshot(instanceId, 'baseline-deliverable')
      const meta = JSON.parse(snapshotRef) as DockerSnapshotMetadata
      snapshotImages.push(meta.imageRef)
      expect(meta.version).toBe(1)
      expect(meta.volumes.some(v => v.mountPath === '/workspace')).toBe(true)

      // 3. Mutate /workspace/deliverable.txt and add an extra file that must disappear on rollback.
      const mutate = await provider.exec(instanceId, [
        'sh', '-c', 'printf "mutated-corrupted-v2\\n" > /workspace/deliverable.txt && echo extra > /workspace/extra.txt && cat /workspace/deliverable.txt',
      ])
      expect(mutate.exitCode).toBe(0)
      expect(mutate.stdout.trim()).toBe('mutated-corrupted-v2')

      // 4. Time-travel restore snapshot and assert /workspace/deliverable.txt rolled back cleanly!
      await provider.restore(instanceId, snapshotRef)
      const afterRestore = await provider.exec(instanceId, [
        'sh', '-c', 'cat /workspace/deliverable.txt && test ! -e /workspace/extra.txt && echo CLEAN_ROLLBACK',
      ])
      expect(afterRestore.exitCode).toBe(0)
      expect(afterRestore.stdout).toContain('baseline-deliverable-v1')
      expect(afterRestore.stdout).toContain('CLEAN_ROLLBACK')
    } finally {
      if (instanceId !== undefined) {
        await provider.remove(instanceId, false).catch(() => undefined)
      }
      const owned = await provider.listOwned().catch(() => ({ containers: [], networks: [], volumes: [] }))
      for (const name of owned.containers) spawnSync(DOCKER_BIN, ['rm', '-f', name], { encoding: 'utf8' })
      for (const name of owned.networks) spawnSync(DOCKER_BIN, ['network', 'rm', name], { encoding: 'utf8' })
      for (const name of owned.volumes) spawnSync(DOCKER_BIN, ['volume', 'rm', '-f', name], { encoding: 'utf8' })
      for (const imageRef of snapshotImages) {
        spawnSync(DOCKER_BIN, ['rmi', '-f', imageRef], { encoding: 'utf8' })
      }
      await provider.dispose().catch(() => undefined)
      const remainingOwned = await provider.listOwned().catch(() => ({ containers: [], networks: [], volumes: [] }))
      expect(remainingOwned).toEqual({ containers: [], networks: [], volumes: [] })
    }
  }, 180_000)

  it('clicks a point of a whole-display screenshot and reads the system pointer back at that display point', async () => {
    const shot = await cua('screenshot') as { pixelWidth: number; pixelHeight: number; coordinateSpace: string }
    expect(shot.coordinateSpace).toBe('screenshot-pixels')
    const x = Math.round(shot.pixelWidth * 0.9)
    const y = Math.round(shot.pixelHeight * 0.6)
    expect(await cua('click', { x, y })).toMatchObject({ dispatched: true, pointerAtTarget: true })
    const location = inside('DISPLAY=:99 xdotool getmouselocation --shell')
    const at = (axis: 'X' | 'Y'): number => Number(new RegExp(`^${axis}=(\\d+)$`, 'm').exec(location)?.[1])
    expect(Math.abs(at('X') - x * 1280 / shot.pixelWidth)).toBeLessThanOrEqual(1)
    expect(Math.abs(at('Y') - y * 800 / shot.pixelHeight)).toBeLessThanOrEqual(1)
  }, 60_000)

  it('glides the system pointer through intermediate display points to the next target', async () => {
    const shot = await cua('screenshot') as { pixelWidth: number; pixelHeight: number }
    await cua('hover', { x: Math.round(shot.pixelWidth * 0.9), y: Math.round(shot.pixelHeight * 0.6) })
    dockerCli('exec', '-d', containerName, 'bash', '-c',
      'for i in $(seq 1 80); do DISPLAY=:99 xdotool getmouselocation --shell | head -1; sleep 0.003; done > /tmp/orsus-glide-samples')
    const started = Date.now()
    expect(await cua('hover', { x: Math.round(shot.pixelWidth * 0.1), y: Math.round(shot.pixelHeight * 0.2) }))
      .toMatchObject({ dispatched: true, pointerAtTarget: true })
    const elapsed = Date.now() - started
    await new Promise(resolve => setTimeout(resolve, 1500))
    const xs = new Set(inside('cat /tmp/orsus-glide-samples').split('\n').map(line => /^X=(\d+)$/.exec(line)?.[1]).filter(Boolean).map(Number))
    const between = [...xs].filter(value => value > 128 + 2 && value < 1152 - 2)
    expect(between.length).toBeGreaterThanOrEqual(3)
    expect(elapsed).toBeGreaterThanOrEqual(140)
  }, 60_000)
})
