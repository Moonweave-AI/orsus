/** A standalone orsus monitor controls a keyless Host through the real unary SDK and Gateway. */

import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveExampleLaunch } from '@moonweaveai/orsus-loader-smoke'
import { materializeProfilePatch } from '@moonweaveai/orsus-session-snapshot'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { Config, createWatchdogPlugin } from '@moonweaveai/orsus-experimental-watchdog'
import { expect, it, vi } from 'vitest'
import { mountWatchdogTransportHost, WATCHDOG_FIXTURE_TOKEN } from '../../watchdog/tests/transport-host.ts'

const repo = new URL('../../../../', import.meta.url)
const binScript = fileURLToPath(new URL('apps/cli/src/bin.ts', repo))
const tsconfigPath = fileURLToPath(new URL('tsconfig.json', repo))
const bundlePatch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))

it('cancels a looping turn from a separate orsus process and reports loss of the Host', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'orsus-watchdog-process-')))
  try {
    const { ctx, url } = await mountWatchdogTransportHost()
    try {
      await ctx.plugin(createWatchdogPlugin({
        env: {
          ORSUS_WATCHDOG_TOKEN: WATCHDOG_FIXTURE_TOKEN,
          ORSUS_WATCHDOG_TOKEN_EXPIRES_AT: String(Date.now() + 120_000),
        },
      }), Config({}))
      const session = ctx.sessions.create()
      session.append('turn/start', { turn: 1 })
      for (let call = 0; call < 4; call += 1) {
        session.append('tool/call', {
          turn: 1, step: 1, callId: ToolCallId(String(call)), name: 'fixture-loop', arguments: '{}',
        })
      }
      const cancel = vi.fn(() => { session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }) })
      ctx.provide('agents', { get: () => ({ session, status: 'running', cancel }) } as never)

      const patchDirectory = join(cwd, '.patches')
      await mkdir(patchDirectory)
      const overlay = join(cwd, 'watchdog-overlay.patch.yml')
      await writeFile(overlay, [
        '- id: watchdog',
        '  config:',
        `    hostUrl: ${url}`,
        '    checkIntervalSeconds: 1',
        '    hostHeartbeatTimeoutSeconds: 1',
        '    requestTimeoutSeconds: 2',
        '',
      ].join('\n'))
      const patch = materializeProfilePatch(bundlePatch, cwd, 'sdk-minimal', patchDirectory, 0)
      const launch = resolveExampleLaunch({
        srcBin: binScript,
        tsconfigPath,
        sourceImport: 'tsx/esm',
        configArgs: ['--profile', 'sdk-minimal', '--patch', patch, '--patch', overlay],
        env: {
          ORSUS_HOME: join(cwd, '.orsus'),
          ORSUS_AGENTS_HOME: join(cwd, '.agents'),
          ORSUS_TELEMETRY_DISABLED: '1',
          ORSUS_WATCHDOG_TOKEN: WATCHDOG_FIXTURE_TOKEN,
        },
      })
      const child = spawn(launch.command, launch.args, { cwd, env: { ...process.env, ...launch.env }, stdio: ['pipe', 'pipe', 'pipe'] })
      let output = ''
      child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
      child.on('error', (error) => { output += error.message })
      const closed = new Promise<number | null>((resolve) => { child.once('close', resolve) })
      try {
        await vi.waitFor(() => {
          expect(ctx.watchdog.listIncidents(), output).toMatchObject([{ rule: 'loop-repeat-threshold', action: 'cancel-turn', target: session.id }])
        }, { timeout: 30_000 })
        expect(cancel).toHaveBeenCalledOnce()
        expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })

        await ctx.fiber.dispose()
        await vi.waitFor(() => { expect(output).toContain('host-heartbeat-missing') }, { timeout: 10_000 })
        child.stdin.end()
        await expect(closed).resolves.toBe(0)
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await closed
      }
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}, 120_000)
