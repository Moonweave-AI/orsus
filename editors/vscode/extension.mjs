/** VS Code commands for one-shot Orsus tasks and selection diffs. */
import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

function envGet(env, name) {
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper && value !== undefined) return value
  }
  return undefined
}

function findOnWindowsPath(name, env, isFile) {
  const extensions = (envGet(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const inherited = (envGet(env, 'PATH') ?? '').split(win32.delimiter).map(dir => dir.replace(/^"|"$/gu, '')).filter(Boolean)
  const appData = envGet(env, 'APPDATA')
  const localAppData = envGet(env, 'LOCALAPPDATA')
  const fallbacks = name === 'orsus'
    ? [...(appData ? [win32.join(appData, 'npm')] : []), ...(localAppData ? [win32.join(localAppData, 'pnpm')] : [])]
    : []
  const hasExt = /\.[a-z0-9]{2,4}$/iu.test(name)
  for (const folder of [...inherited, ...fallbacks]) {
    for (const ext of hasExt ? [''] : extensions) {
      const candidate = win32.join(folder, name + ext)
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Resolve the executable and argument vector without invoking a shell over untrusted text.
 * @param {string} executable - Configured CLI name or absolute path.
 * @param {readonly string[]} args - Fixed CLI arguments.
 * @param {{
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   execPath?: string,
 *   versions?: Record<string, string | undefined>,
 *   isFile?: (path: string) => boolean,
 *   readText?: (path: string) => string | undefined,
 * }} [host] - Host platform environment.
 * @returns {{ file: string, args: string[], env?: Record<string, string | undefined> }}
 */
export function resolveCommand(executable, args, host = process) {
  const windows = host.platform === 'win32'
  const path = windows ? win32 : posix
  if (executable !== 'orsus' && !path.isAbsolute(executable)) {
    throw new Error('Set orsus.executable to an absolute executable path.')
  }
  if (!windows) return { file: executable, args: [...args] }
  const env = host.env ?? process.env
  const isFile = host.isFile ?? ((candidate) => {
    try { return statSync(candidate).isFile() } catch (_missing) { return false }
  })
  const resolved = executable === 'orsus' ? (findOnWindowsPath('orsus', env, isFile) ?? executable) : executable
  if (!/\.(?:cmd|bat)$/iu.test(resolved)) return { file: resolved, args: [...args] }
  const readText = host.readText ?? ((file) => {
    try { return readFileSync(file, 'utf8') } catch (_unreadable) { return undefined }
  })
  const targets = [...(readText(resolved) ?? '').matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+?\.(?:exe|c?js|mjs))"/giu)]
    .map(match => match[1])
    .filter(target => !/(?:^|\\)node\.exe$/iu.test(target))
  const target = targets.at(-1)
  if (target !== undefined) {
    const full = win32.join(win32.dirname(resolved), target)
    if (/\.exe$/iu.test(full)) return { file: full, args: [...args] }
    const adjacentNode = win32.join(win32.dirname(resolved), 'node.exe')
    const nodeBin = isFile(adjacentNode) ? adjacentNode : findOnWindowsPath('node', env, isFile)
    if (nodeBin !== undefined) return { file: nodeBin, args: [full, ...args] }
    const execPath = host.execPath ?? process.execPath
    const electron = Boolean((host.versions ?? process.versions)?.electron)
    return {
      file: execPath,
      args: [full, ...args],
      ...(electron ? { env: { ...env, ELECTRON_RUN_AS_NODE: '1' } } : {}),
    }
  }
  const unsafe = [resolved, ...args].find(arg => /[\r\n%"^]/u.test(arg) || (!/[ \t]/u.test(arg) && /[&|<>()]/u.test(arg)))
  if (unsafe !== undefined) {
    throw new Error('Set orsus.executable to a direct executable or standard CLI shim.')
  }
  return { file: envGet(env, 'COMSPEC') ?? 'cmd.exe', args: ['/d', '/c', 'call', resolved, ...args] }
}

/**
 * Run one headless task with a fresh working directory.
 * @param {string} executable - Machine-selected CLI.
 * @param {string} task - Approved input.
 * @param {AbortSignal} signal - Cancel the CLI.
 * @param {Parameters<typeof resolveCommand>[2]} [host] - Host platform environment.
 * @returns {Promise<string>} Final answer on stdout.
 */
export async function run(executable, task, signal, host = process) {
  const command = resolveCommand(executable, ['--profile', 'headless', '-'], host)
  const cwd = await mkdtemp(join(tmpdir(), 'orsus-editor-'))
  try {
    const pending = execute(command.file, command.args, {
      cwd, shell: false, windowsHide: true, signal, maxBuffer: 4 * 1024 * 1024,
      ...(command.env === undefined ? {} : { env: command.env }),
    })
    const input = pending.child.stdin
    // A CLI that exits before reading stdin reports its own failure through execFile.
    let writeError
    input?.on('error', error => { writeError = error })
    input?.end(task)
    const { stdout } = await pending
    if (!input || writeError) throw new Error('The CLI did not accept the task.')
    if (!stdout.trim()) throw new Error('Orsus returned an empty response.')
    return stdout
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

/**
 * Register commands for the lifetime of this extension host.
 * @param {import('vscode')} code - VS Code API.
 * @param {import('vscode').ExtensionContext} context - Registration owner.
 * @param {typeof run} invoke - CLI runner.
 */
export function register(code, context, invoke = run) {
  const { window, workspace, commands } = code
  const output = window.createOutputChannel('Orsus')
  const active = new Set()
  context.subscriptions.push(output, { dispose: () => { for (const job of active) job.abort() } })

  async function ask(mode) {
    if (!workspace.isTrusted) return
    const editor = window.activeTextEditor
    let source
    if (mode !== 'ask') {
      if (!editor || editor.selection.isEmpty || editor.selections.length !== 1) {
        await window.showErrorMessage('Select one range of code first.')
        return
      }
      const { document, selection } = editor
      source = {
        file: win32.basename(document.fileName), language: document.languageId,
        line: selection.start.line + 1, text: document.getText(selection),
      }
    }
    const compare = mode === 'compareSelection'
    const question = await window.showInputBox({ prompt: compare ? 'What change should Orsus propose?' : 'Ask Orsus' })
    if (!question?.trim()) return
    const executable = workspace.getConfiguration('orsus').get('executable', 'orsus')
    const task = [
      'Source: VS Code. Respond directly. Do not run commands or edit files.',
      ...(compare ? ['Return only the exact replacement text for the selection without fences or commentary.'] : []),
      JSON.stringify({ question, source }),
    ].join('\n')
    const answer = await window.showWarningMessage(
      source ? 'Share this selection and question with Orsus?' : 'Send this question to Orsus?',
      { modal: true, detail: [executable, 'The configured headless profile may use tools and store sessions.', task].join('\n\n') },
      'Send',
    )
    if (answer !== 'Send' || !workspace.isTrusted) return
    const job = new AbortController()
    active.add(job)
    try {
      const result = await window.withProgress({
        location: code.ProgressLocation.Notification, title: 'Asking Orsus', cancellable: true,
      }, async (_, token) => {
        const stop = token.onCancellationRequested(() => job.abort())
        try {
          return await invoke(executable, task, job.signal)
        } finally {
          stop.dispose()
        }
      })
      if (job.signal.aborted) return
      output.appendLine([new Date().toISOString(), source ? source.file + ':' + source.line : 'Question', question, result].join('\n'))
      output.show(true)
      if (compare && source) {
        const before = await workspace.openTextDocument({ content: source.text, language: source.language })
        const after = await workspace.openTextDocument({ content: result, language: source.language })
        await commands.executeCommand('vscode.diff', before.uri, after.uri, 'Orsus · ' + source.file)
      }
    } catch (error) {
      if (!job.signal.aborted) {
        const message = error.code === 'ENOENT' ? 'Set orsus.executable to the installed Orsus CLI.'
          : error.code ? 'Check the headless profile and CLI settings. Exit: ' + error.code : error.message
        await window.showErrorMessage('Orsus: ' + message)
      }
    } finally {
      active.delete(job)
    }
  }
  for (const command of ['ask', 'askSelection', 'compareSelection']) {
    context.subscriptions.push(commands.registerCommand('orsus.' + command, () => ask(command)))
  }
}
