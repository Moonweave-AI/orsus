/** Opt-in cold-process acceptance through the real built dsh profile launcher and message tools. */
import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { wechatProcessIdentity } from './live-process.ts'
import { resolveExampleLaunch } from '@moonweaveai/cantilune-loader-smoke'

const enabled = process.env.CANTILUNE_MESSAGE_PROFILE_LIVE_TEST === '1'
const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const required = (name: string) => { const value = process.env[name]; if (value === undefined || value === '') throw new Error('live profile configuration missing'); return value }
function parseReport(raw: string) {
  const value: unknown = JSON.parse(raw)
  if (typeof value !== 'object' || value === null || !('visible' in value) || value.visible !== true || !('counters' in value) || !('pid' in value) || typeof value.pid !== 'number') throw new Error('profile acquisition failed')
  const counters = value.counters
  if (typeof counters !== 'object' || counters === null || !('messages' in counters) || typeof counters.messages !== 'number' || !('duplicate_versions' in counters) || !('redundant_revisions' in counters)) throw new Error('invalid profile audit')
  const metricAt = (field: string): number => {
    const metric: unknown = Reflect.get(value, field)
    if (typeof metric !== 'number' || !Number.isSafeInteger(metric) || metric < 0) throw new Error('invalid profile metric')
    return metric
  }
  const metrics = { names: metricAt('names'), nicknames: metricAt('nicknames'), conversations: metricAt('conversations'),
    observations: metricAt('observations'), lastSuccess: metricAt('lastSuccess') }
  return { messages: counters.messages, duplicate: counters.duplicate_versions,
    redundant: counters.redundant_revisions, pid: value.pid, metrics }
}

it.skipIf(!enabled)('restarts the complete dsh process with continuous WeChat capture and preserves query visibility without duplicate revisions', async () => {
  const wechatBefore = await wechatProcessIdentity()
  const executable = required('CANTILUNE_MESSAGE_SERVICE_TEST_BINARY')
  const reader = required('CANTILUNE_MESSAGE_LIVE_READER')
  const root = required('CANTILUNE_MESSAGE_LIVE_ROOT')
  const home = required('CANTILUNE_MESSAGE_LIVE_HOME') + '-profile'
  const account = basename(dirname(root))
  const temporary = await mkdtemp(join(tmpdir(), 'cantilune-real-profile-'))
  let child: ChildProcess | undefined
  let stopped: Promise<[number | null, NodeJS.Signals | null]> | undefined
  try {
    const profile = join(temporary, 'profiles/capture')
    const bundle = join(profile, 'node_modules/capture-validation-bundle')
    await mkdir(bundle, { recursive: true })
    const dependencies = {
      '@moonweaveai/cantilune-subprocess-local': join(repo, 'packages/subprocess/subprocess-local'),
      '@moonweaveai/cantilune-system-prompt': join(repo, 'packages/core/system-prompt'),
      '@moonweaveai/cantilune-tools': join(repo, 'packages/core/tools'),
      '@moonweaveai/cantilune-experimental-messages': join(repo, 'packages/experimental/messages'),
    }
    for (const [name, target] of Object.entries(dependencies)) {
      const link = join(bundle, 'node_modules', name)
      await mkdir(dirname(link), { recursive: true })
      await symlink(target, link, 'junction')
    }
    await writeFile(join(bundle, 'package.json'), JSON.stringify({ name: 'capture-validation-bundle', version: '1.0.0', type: 'module', dependencies: Object.fromEntries(Object.entries(dependencies).map(([name, target]) => [name, `file:${target}`])), dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'capture-validation-profile', private: true, dependencies: {}, dsh: { profile: { bundles: ['capture-validation-bundle'] } } }))
    await writeFile(join(profile, 'cordis.patch.yml'), '[]\n')
    const report = join(temporary, 'report.json')
    const disposed = join(temporary, 'disposed')
    const observer = { account, report, disposed, afterSuccess: 0 }
    const entries = [
      { id: 'subprocess', name: '@moonweaveai/cantilune-subprocess-local' },
      { id: 'prompt', name: '@moonweaveai/cantilune-system-prompt' },
      { id: 'tools', name: '@moonweaveai/cantilune-tools' },
      { id: 'messages', name: '@moonweaveai/cantilune-experimental-messages', config: {
        runtimeEnabled: true, home, accountIds: [account], conversationIds: [],
        native: { executable, sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), timeoutMs: 30000, maxInflight: 4, stopTimeoutMs: 10000 },
        wechatSources: [{ id: 'profile-wechat', enabled: true, root, accountId: account, readerExecutable: reader, readerSha256: createHash('sha256').update(await readFile(reader)).digest('hex'), intervalMs: 5000, timeoutMs: 180000, checkIntervalMs: 100, maxTextBytes: 65536, batchRows: 100, batchBytes: 131072 }],
      } },
      { id: 'observe', name: new URL('./fixtures/profile/monitor.mjs', import.meta.url).href, config: observer },
    ]
    const launch = resolveExampleLaunch({ srcBin: join(repo, 'apps/cli/src/bin.ts'), mode: 'lib', configArgs: ['--profile', 'capture'] })
    const results = []
    for (let generation = 0; generation < 2; generation++) {
      await rm(report, { force: true }); await rm(disposed, { force: true })
      await writeFile(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: entries }]))
      child = spawn(launch.command, launch.args, { cwd: repo, env: { ...process.env, ...launch.env, DSH_HOME: temporary }, stdio: ['ignore', 'ignore', 'pipe'] })
      let diagnostic = ''
      child.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-4096) })
      stopped = new Promise((resolve) => { child?.once('close', (code, signal) => { resolve([code, signal]) }) })
      await Promise.race([expect.poll(async () => { try { return parseReport(await readFile(report, 'utf8')).messages > 0 } catch { return false } }, { timeout: 210000, interval: 500 }).toBe(true), stopped.then(() => { throw new Error('dsh exited before acquisition readiness: ' + diagnostic) })])
      const result = parseReport(await readFile(report, 'utf8'))
      expect(result.duplicate).toBe(0); expect(result.redundant).toBe(0)
      expect(result.metrics.names).toBeGreaterThan(0)
      expect(result.metrics.nicknames).toBeGreaterThan(0)
      expect(result.metrics.conversations).toBeGreaterThan(0)
      observer.afterSuccess = result.metrics.lastSuccess
      results.push(result)
      child.kill('SIGTERM')
      const deadline = setTimeout(() => { child?.kill('SIGKILL') }, 15000)
      try { expect(await stopped).toEqual([0, null]) } finally { clearTimeout(deadline) }
      expect(await readFile(disposed, 'utf8')).toBe('disposed\n')
      child = undefined; stopped = undefined
    }
    expect(await wechatProcessIdentity()).toBe(wechatBefore)
    expect(results[0]?.pid).not.toBe(results[1]?.pid)
    expect((results[1]?.messages ?? 0) >= (results[0]?.messages ?? 0)).toBe(true)
    expect(results[1]?.metrics.observations).toBeLessThan(results[0]?.metrics.observations ?? 0)
    const reportPath = process.env.CANTILUNE_MESSAGE_PROFILE_REPORT
    if (reportPath !== undefined) await writeFile(reportPath, JSON.stringify(results, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } finally {
    if (child !== undefined) { child.kill('SIGTERM'); const target = child; const deadline = setTimeout(() => { target.kill('SIGKILL') }, 15000); try { await stopped } finally { clearTimeout(deadline) } }
    await rm(temporary, { recursive: true, force: true })
  }
}, 500000)
