/**
 * Why a coding agent of another vendor failed, in words a person can act on. The dictionaries hold one key set that every
 * namespace showing such a failure spreads into its own.
 */

/** Simplified Chinese (the key-set source of truth). */
export const cliFailureZh = {
  'worker.failure.signIn': '{name} 还没有登录。请先登录，再重新发送。',
  'worker.failure.configuration': '{name} 无法用当前设置启动。请在设置的“CLI 智能体”中检查。',
  'worker.failure.folder': '{name} 无法在当前文件夹中工作，所以没有启动。请为这个对话选择另一个文件夹后重试；文件夹和原因见“详细信息”。',
  'worker.failure.folderRemote': '这个对话的文件夹在另一台电脑上，而 {name} 只能在本机运行，所以没有启动。请选择本机上的文件夹后重试。',
  'worker.failure.start': '{name} 没有启动。请确认它已安装，并且能在终端中运行。',
  'worker.failure.startCode': '操作系统没有启动 {name}（错误代码 {code}）。请在设置的“CLI 智能体”中检查程序位置和权限，并确认它能在终端中运行。',
  'worker.failure.notInstalled': '这台电脑上找不到 {name}。请安装它（Orsus 无法启动只装在 WSL 里的副本），然后在设置的“CLI 智能体”中重新检查。',
  'worker.failure.tooOld': '{name} 的版本太旧，不支持 Orsus 使用的连接方式。请把它更新到最新版本后重试。',
  'worker.failure.timeLimit': '{name} 在时限内没有启动完成。请在终端中运行它，看它是否在等待登录、网络或代理，然后重试。',
  'worker.failure.protocol': '{name} 的回应与 Orsus 预期的不一致。请把它更新到最新版本后重试。',
  'worker.failure.exit': '{name} 中途退出了。再发一条消息即可重试。',
  'worker.failure.exitCode': '{name} 中途退出了（退出代码 {code}）。请查看详细信息中的错误输出，处理后再发一条消息重试。',
  'worker.failure.connection': '与 {name} 的连接中断了。再发一条消息即可重试。',
  'worker.failure.limit': '{name} 已达到用量上限。',
  'worker.failure.productError': '{name} 执行时返回了错误。请查看详细信息中的错误输出。',
  'worker.failure.service': '{name} 的后端服务暂时不可用或过载。请稍后重试。',
  'worker.failure.accessPolicy': '{name} 因访问策略或沙箱限制拒绝了此次操作。请查看详细信息。',
  'worker.failure.timeout': '{name} 长时间没有响应，已超时中止。再发一条消息即可重试。',
  'worker.failure.other': '{name} 报告了 Orsus 无法识别的错误。它自己的信息在“详细信息”中。',
  'worker.failure.proxy': '{name} 无法通过代理连接网络。请确认代理软件正在运行，然后重试。',
  'worker.failure.wslOnly': '{name} 只安装在 WSL 里，Orsus 无法在那里启动它。请在 Windows 中也安装它。',
  'worker.failure.scriptBlocked': 'Windows 的 PowerShell 执行策略不允许运行 {name} 的启动脚本。请改用它的 .exe 或 .cmd 安装方式，或让管理员允许运行本地脚本。',
  'worker.failure.details': '详细信息',
} as const

/** Keys of the failure words. */
export type CliFailureKey = keyof typeof cliFailureZh

/** English. */
export const cliFailureEn = {
  'worker.failure.signIn': '{name} is not signed in. Sign in, then send your request again.',
  'worker.failure.configuration': '{name} could not start with its current settings. Check them under CLI agents in Settings.',
  'worker.failure.folder': '{name} did not start because it cannot work in the current folder. Choose another folder for this conversation, then try again. Details names the folder and the reason.',
  'worker.failure.folderRemote': 'The folder of this conversation is on another computer, and {name} runs only on this one, so it did not start. Choose a folder on this computer, then try again.',
  'worker.failure.start': '{name} did not start. Check that it is installed and runs in a terminal.',
  'worker.failure.startCode': 'The operating system did not start {name} (error code {code}). Check its program path and permissions under CLI agents in Settings, and that it runs in a terminal.',
  'worker.failure.notInstalled': '{name} was not found on this computer. Install it (Orsus cannot start a copy that is only inside WSL), then check again under CLI agents in Settings.',
  'worker.failure.tooOld': 'This version of {name} is too old for the way Orsus connects to it. Update it, then try again.',
  'worker.failure.timeLimit': '{name} did not finish starting in time. Run it in a terminal to see whether it waits for a sign-in, the network or a proxy, then try again.',
  'worker.failure.protocol': '{name} answered in a way Orsus does not expect. Update it, then try again.',
  'worker.failure.exit': '{name} stopped before it finished. Send another message to try again.',
  'worker.failure.exitCode': '{name} stopped before it finished (exit code {code}). Read its error output under Details, fix that, then send another message.',
  'worker.failure.connection': 'The connection to {name} was lost. Send another message to try again.',
  'worker.failure.limit': '{name} has reached its usage limit.',
  'worker.failure.productError': '{name} returned an error while running the task. Check Details for its error output.',
  'worker.failure.service': '{name} reported a temporary service outage or overload. Try again shortly.',
  'worker.failure.accessPolicy': '{name} blocked this operation due to an access policy or sandbox restriction. Check Details.',
  'worker.failure.timeout': '{name} stopped responding and timed out. Send another message to try again.',
  'worker.failure.other': '{name} reported an error that Orsus does not recognise. Its own message is under Details.',
  'worker.failure.proxy': '{name} could not reach the network through the proxy. Check that the proxy program is running, then try again.',
  'worker.failure.wslOnly': '{name} is installed only inside WSL, where Orsus cannot start it. Install it in Windows too.',
  'worker.failure.scriptBlocked': 'The PowerShell execution policy of Windows does not allow the script that starts {name}. Install it as an .exe or .cmd program, or allow local scripts.',
  'worker.failure.details': 'Details',
} as const satisfies Record<CliFailureKey, string>

/** The coding agent behind each tool that hands a task to one; names are the vendors' own. */
export const CLI_AGENT_TOOLS: Readonly<Record<string, { readonly id: string; readonly name: string }>> = {
  subagent_codex: { id: 'codex', name: 'Codex' },
  subagent_claude_code: { id: 'claude-code', name: 'Claude Code' },
}

const WORDS = {
  'sign-in': 'worker.failure.signIn',
  configuration: 'worker.failure.configuration',
  folder: 'worker.failure.folder',
  'folder-remote': 'worker.failure.folderRemote',
  'process-start': 'worker.failure.start',
  process: 'worker.failure.exit',
  'process-exit': 'worker.failure.exit',
  transport: 'worker.failure.connection',
  protocol: 'worker.failure.protocol',
  'not-installed': 'worker.failure.notInstalled',
  'too-old': 'worker.failure.tooOld',
  'time-limit': 'worker.failure.timeLimit',
  'missing-terminal': 'worker.failure.connection',
  'invalid-result': 'worker.failure.connection',
  limit: 'worker.failure.limit',
  'product-error': 'worker.failure.productError',
  service: 'worker.failure.service',
  'access-policy': 'worker.failure.accessPolicy',
  timeout: 'worker.failure.timeout',
  proxy: 'worker.failure.proxy',
  'wsl-only': 'worker.failure.wslOnly',
  'script-blocked': 'worker.failure.scriptBlocked',
  other: 'worker.failure.other',
  'remote-limit': 'worker.failure.limit',
} as const

/** A failure in words, and whether signing in solves it. */
export interface CliFailureWords {
  readonly text: string
  readonly signIn: boolean
  /** Sanitized CLI error output extracted from the recorded failure, when present. */
  readonly details?: string | undefined
}

function extractRecordedDetails(recorded: string): string | undefined {
  const marker = /\r?\nError output:\r?\n([\s\S]+)$/u.exec(recorded)
  const details = marker?.[1]?.trim()
  return details !== undefined && details.length > 0 ? details : undefined
}

/**
 * Word a recorded failure.
 * @param recorded - text of the transcript entry; Orsus writes `Subagent failure (…; category: <category>…)`,
 *   followed by the program's error output.
 * @param name - name of the program.
 * @param t - copy.
 * @returns the words, or `undefined` when the program wrote the text itself.
 */
export function cliFailureWords(
  recorded: string, name: string, t: (key: CliFailureKey, values: Record<string, string>) => string,
): CliFailureWords | undefined {
  const found = /[Ss]ubagent failure \(([^)]*category: ([a-z-]+)[^)]*)\)/u.exec(recorded)
  if (found === null) return undefined
  const [, fields = '', category = ''] = found
  const key = Object.entries(WORDS).find(([known]) => known === category)?.[1] ?? 'worker.failure.other'
  const osCode = /(?:^|; )code: ([A-Z0-9_]+)/u.exec(fields)?.[1]
  const exitCode = /exit code: (-?\d+)/u.exec(fields)?.[1]
  const signIn = category === 'sign-in'
  const details = extractRecordedDetails(recorded)
  const extra = details === undefined ? {} : { details }
  if (key === 'worker.failure.start' && osCode !== undefined) return { text: t('worker.failure.startCode', { name, code: osCode }), signIn, ...extra }
  if (key === 'worker.failure.exit' && exitCode !== undefined) return { text: t('worker.failure.exitCode', { name, code: exitCode }), signIn, ...extra }
  return { text: t(key, { name }), signIn, ...extra }
}
