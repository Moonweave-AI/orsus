/** Explicit source authorization; background workers never request system interaction. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { WeChatSourceConfig } from './capture-types.ts'

/**
 * Validates a paused source's fixed reader and authorizes its keys in the native process.
 * @param source - accepted source configuration; no caller-supplied paths are admitted.
 * @param conversations - current Host conversation grants.
 * @param processes - managed process owner.
 * @param signal - configuration and Host lifetime cancellation.
 */
export async function authorizeWeChat(
  source: WeChatSourceConfig, conversations: readonly string[], processes: Pick<SubprocessRuntime, 'spawn'>, signal: AbortSignal,
): Promise<void> {
  if (!isAbsolute(source.readerExecutable) || !isAbsolute(source.root)) throw new Error('wechat_authorization_absolute_paths_required')
  const bytes = await readFile(source.readerExecutable)
  if (createHash('sha256').update(bytes).digest('hex') !== source.readerSha256) throw new Error('wechat_authorization_hash_mismatch')
  signal.throwIfAborted()
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]))
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  const scan = { root: source.root, account: source.accountId, conversations,
    media: source.media, max_text_bytes: source.maxTextBytes, batch_rows: source.batchRows, batch_bytes: source.batchBytes }
  const child = processes.spawn({ argv: [source.readerExecutable, '--authorize-credentials', JSON.stringify(scan)],
    cwd: dirname(source.readerExecutable), env, graceMs: source.checkIntervalMs,
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } })
  child.stdout?.resume()
  child.stderr?.resume()
  const timeout = { expired: false }
  const cancel = () => { child.terminate() }
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) cancel()
  const timer = setTimeout(() => { timeout.expired = true; child.terminate() }, source.timeoutMs)
  try {
    const outcome = await child.done
    if (signal.aborted || timeout.expired || outcome.exitCode !== 0) throw new Error('wechat_authorization_failed')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    child.terminate()
    if (!await child.waitForExit()) throw new Error('wechat_authorization_cleanup_failed')
  }
}
