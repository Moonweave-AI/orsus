/** Installs a private QQ bridge from profile-owned paths without launching it. */
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { MessageError } from './errors.ts'
import type { QQBridgeConfig } from './qq-bridge.ts'

function preparationScript(): string {
  const path = fileURLToPath(new URL('../native/qq/prepare_macos.py', import.meta.url))
  const archive = resolve(dirname(process.execPath), '..', 'Resources', 'app.asar')
  // A system Python process opens the unpacked script and its adjacent bridge entry as ordinary files.
  return process.versions.electron && path.startsWith(`${archive}${sep}`)
    ? `${archive}.unpacked${path.slice(archive.length)}` : path
}

/**
 * Prepares a bridge or verifies an installation already pinned in the profile.
 * @param config - accepted bridge settings, including the target account and paths.
 * @param processes - owner of the preparation subprocess and its descendants.
 * @param signal - runtime lifetime.
 * @returns launch settings that the profile owner can stage without enabling capture.
 */
export async function prepareQQBridge(
  config: QQBridgeConfig, processes: Pick<SubprocessRuntime, 'spawn'>, signal: AbortSignal,
): Promise<NonNullable<QQBridgeConfig['launch']>> {
  const spec = config.preparation
  if (spec === undefined || process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new MessageError('unsupported_client', 'Configure QQ bridge preparation on a macOS arm64 Host.')
  }
  const state = dirname(config.socket)
  const python = spec.python ?? '/Library/Developer/CommandLineTools/usr/bin/python3'
  if (![python, spec.source, spec.output, state].every(isAbsolute) || config.socket !== join(state, 'bridge.sock')) {
    throw new MessageError('invalid_argument', 'Use absolute QQ preparation paths and the bridge.sock filename.')
  }
  const script = preparationScript()
  const args = [python, '-I', script, '--source', spec.source, '--output', spec.output, '--state-directory', state,
    '--account', config.account, '--stop-timeout-ms', String(spec.stopTimeoutMs)]
  if (config.launch?.executable === join(spec.output, 'Contents/MacOS/QQ') && config.launch.stateDirectory === state) {
    args.push('--reuse-pinned', config.launch.sha256, config.launch.entrySha256)
  }
  const operation = AbortSignal.any([signal, AbortSignal.timeout(spec.timeoutMs)])
  operation.throwIfAborted()
  const child = processes.spawn({ argv: args, cwd: dirname(spec.output), signal: operation, graceMs: spec.stopTimeoutMs,
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } })
  child.stderr?.resume()
  try {
    const output = child.stdout
    if (output === undefined) throw new Error('Missing QQ preparation output')
    const collect = async () => {
      const parts: Buffer[] = []
      let length = 0
      for await (const part of output as AsyncIterable<Buffer>) {
        length += part.length
        if (length > 16384) throw new Error('QQ preparation output limit')
        parts.push(part)
      }
      return Buffer.concat(parts).toString('utf8')
    }
    const [raw, outcome] = await Promise.all([collect(), child.done])
    operation.throwIfAborted()
    if (outcome.exitCode !== 0) throw new Error('QQ preparation failed')
    const value: unknown = JSON.parse(raw)
    if (value === null || typeof value !== 'object'
      || !('executable' in value) || value.executable !== join(spec.output, 'Contents/MacOS/QQ')
      || !('entry' in value) || value.entry !== join(spec.output, 'Contents/Resources/app/cantilune-probe.cjs')
      || !('sha256' in value) || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)
      || !('entrySha256' in value) || typeof value.entrySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.entrySha256)
      || !('stateDirectory' in value) || value.stateDirectory !== state
      || !('stopTimeoutMs' in value) || value.stopTimeoutMs !== spec.stopTimeoutMs) {
      throw new Error('Unexpected QQ preparation result')
    }
    return { mode: 'application', executable: value.executable, entry: value.entry, sha256: value.sha256, entrySha256: value.entrySha256,
      stateDirectory: state, stopTimeoutMs: spec.stopTimeoutMs }
  } catch (_error) {
    throw new MessageError('unsupported_client', 'QQ preparation failed. Check the configured QQ build, destination and pinned files.')
  } finally {
    child.terminate()
    if (!await child.waitForExit()) throw new MessageError('source_busy', 'QQ preparation did not exit cleanly.')
  }
}
