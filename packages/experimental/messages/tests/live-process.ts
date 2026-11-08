/** Process identity evidence for opt-in macOS WeChat acceptance; never reads account data or messages. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
/**
 * Read the externally supplied WeChat process identity without restarting or signalling it.
 * @returns PID, launch time, and executable identity for before/after equality checks.
 */
export async function wechatProcessIdentity(): Promise<string> {
  const pid = process.env.CANTILUNE_MESSAGE_LIVE_PID
  if (process.platform !== 'darwin' || pid === undefined || !/^[1-9][0-9]*$/.test(pid)) throw new Error('macOS WeChat acceptance requires its running PID')
  const { stdout } = await promisify(execFile)('/bin/ps', ['-p', pid, '-o', 'pid=,lstart=,comm='])
  if (!stdout.includes('WeChat')) throw new Error('the selected WeChat process is unavailable')
  return stdout.trim()
}
