/** Natural-language native lifecycle acceptance against an actual model and the shipped web profile. */
import { spawn } from 'node:child_process'
import { access, copyFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const credentials = process.env['CANTILUNE_SPACE_TEST_CREDENTIALS']
const available = Boolean(credentials || process.env['CANTILUNE_API_KEY'])

it.skipIf(!available)('uses native reads for an ambiguous workspace request and completes independently reviewed native project delivery', {
  timeout: 660_000, retry: 0,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-native-language-'))
  const workspace = join(home, 'workspace')
  const hostWorkspace = join(home, 'host-workspace')
  let closed: Promise<void> | undefined
  let child: ReturnType<typeof spawn> | undefined
  try {
    await mkdir(hostWorkspace)
    await mkdir(join(workspace, 'filesystem-context'), { recursive: true })
    await writeFile(join(workspace, 'filesystem-context', 'directory-only.txt'), 'Filesystem context only; this directory is independent of application project records.\n')
    if (credentials !== undefined) await copyFile(credentials, join(home, '.credentials.yaml'))
    child = spawn(process.execPath, ['--import', import.meta.resolve('tsx/esm'),
      fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url)), '--profile', 'web', '--patch',
      fileURLToPath(new URL('./fixtures/native-language.patch.yml', import.meta.url)), '--no-open', '--port', '0'], {
      cwd: hostWorkspace,
      env: { ...process.env, DSH_HOME: home, CANTILUNE_NATIVE_LANGUAGE_WORKSPACE: workspace,
        TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url)) }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    closed = new Promise(resolve => child!.once('close', () => { resolve() }))
    let output = ''
    let diagnostic = ''
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`native language profile exceeded its bounded run: ${diagnostic.slice(-2000)}`)) }, 640_000)
      child!.stdout!.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-16_000)
        const failure = /NATIVE_LANGUAGE_FAILURE (.+)\n/.exec(output)
        if (failure !== null) { clearTimeout(timer); reject(new Error(failure[1])); return }
        const receipt = /NATIVE_LANGUAGE_RESULT (.+)\n/.exec(output)
        if (receipt !== null) { clearTimeout(timer); resolve(JSON.parse(receipt[1]!)) }
      })
      child!.stderr!.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-4000) })
      child!.once('error', (error) => { clearTimeout(timer); reject(error) })
      child!.once('close', (code) => { clearTimeout(timer); reject(new Error(`native language profile exited ${String(code)}: ${diagnostic.slice(-2000)}`)) })
    })
    expect(result).toMatchObject({ readOnly: true, projectCreated: true, businessTasks: 2,
      stageCount: 2, milestoneAcceptances: 2, projectCompleted: true, deliveryAccepted: true })
    if (result === null || typeof result !== 'object' || !('stageCount' in result) || typeof result.stageCount !== 'number'
      || !('independentAcceptances' in result) || typeof result.independentAcceptances !== 'number'
      || !('milestoneAcceptances' in result) || typeof result.milestoneAcceptances !== 'number') {
      throw new Error('native language result lacks its actual stage and independent acceptance counts')
    }
    expect(Number.isInteger(result.stageCount) && result.stageCount >= 0).toBe(true)
    expect(result.independentAcceptances).toBe(2 + result.stageCount + 1)
    expect(result.milestoneAcceptances).toBe(result.stageCount)
  } finally {
    try {
      if (child !== undefined && closed !== undefined) {
        child.kill('SIGTERM')
        const force = setTimeout(() => child!.kill('SIGKILL'), 5_000)
        await closed
        clearTimeout(force)
      }
      const recording = process.env['CANTILUNE_NATIVE_LANGUAGE_RECORDING']
      if (recording !== undefined) {
        await mkdir(recording, { recursive: true })
        for (const entry of ['sessions', 'native-language-observations.json', 'native-language-state.json']) {
          const source = join(home, entry)
          try { await access(source) } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue
            throw error
          }
          await cp(source, join(recording, entry), { recursive: true })
        }
      }
    } finally { await rm(home, { recursive: true, force: true }) }
  }
})
