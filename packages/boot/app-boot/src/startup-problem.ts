/**
 * Start failures a person can act on, found in the failure chain of a start and worded in English and Chinese.
 * Plugins name a database failure with a `startupProblem` property; a taken listen port is read from the driver error.
 * @module @moonweaveai/orsus-app-boot/startup-problem
 */

/** The program that holds the data folder, as it recorded itself. */
export interface DataFolderOwner {
  /** Profile name, for example `web` or `desktop`. */
  readonly program: string
  /** Process id. */
  readonly pid: number
  /** ISO time at which it took the data folder. */
  readonly since: string
  /** Its local Web address without an access token. */
  readonly address?: string
}

/** One start failure with the facts needed to act on it. */
export type StartupProblem =
  | { readonly kind: 'data-folder-in-use'; readonly databasePath: string; readonly owner?: DataFolderOwner }
  | { readonly kind: 'database-busy'; readonly databasePath: string; readonly waitedMs: number }
  | {
    readonly kind: 'database-damaged'
    readonly databasePath: string
    readonly backup?: { readonly path: string; readonly createdAt: string }
  }
  | { readonly kind: 'port-in-use'; readonly address: string; readonly port: number }

/** Language of a problem description. */
export type StartupProblemLocale = 'en' | 'zh'

/** Which problem explains the others when one start fails in several ways. */
const PRIORITY = ['data-folder-in-use', 'database-damaged', 'database-busy', 'port-in-use'] as const

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function owner(value: unknown): DataFolderOwner | undefined {
  const fields = record(value)
  if (fields === undefined) return undefined
  const { program, pid, since, address } = fields
  if (typeof program !== 'string' || typeof pid !== 'number' || typeof since !== 'string') return undefined
  return { program, pid, since, ...(typeof address === 'string' ? { address } : {}) }
}

/**
 * Validate a problem received from another process or attached by a plugin.
 * @param value - unknown value.
 * @returns the problem with only its declared fields, or `undefined` when `value` is none.
 */
export function parseStartupProblem(value: unknown): StartupProblem | undefined {
  const fields = record(value)
  if (fields === undefined) return undefined
  const { kind, databasePath } = fields
  if (kind === 'port-in-use') {
    const { address, port } = fields
    return typeof address === 'string' && typeof port === 'number' ? { kind, address, port } : undefined
  }
  if (typeof databasePath !== 'string') return undefined
  if (kind === 'data-folder-in-use') {
    const holder = owner(fields['owner'])
    return { kind, databasePath, ...(holder === undefined ? {} : { owner: holder }) }
  }
  if (kind === 'database-busy') {
    return typeof fields['waitedMs'] === 'number' ? { kind, databasePath, waitedMs: fields['waitedMs'] } : undefined
  }
  if (kind !== 'database-damaged') return undefined
  const backup = record(fields['backup'])
  return {
    kind,
    databasePath,
    ...(typeof backup?.['path'] === 'string' && typeof backup['createdAt'] === 'string'
      ? { backup: { path: backup['path'], createdAt: backup['createdAt'] } }
      : {}),
  }
}

/** The problem one error carries by itself. */
function ownProblem(error: Record<string, unknown>): StartupProblem | undefined {
  if (error['code'] === 'EADDRINUSE' && error['syscall'] === 'listen') {
    return parseStartupProblem({ kind: 'port-in-use', address: error['address'], port: error['port'] })
  }
  return parseStartupProblem(error['startupProblem'])
}

/**
 * Find what a person can act on in a failed start.
 * @param error - a {@link StartupError}, or any error with `cause` and `AggregateError` members.
 * @returns the most explanatory problem, or `undefined` when the failure names none.
 */
export function startupProblemOf(error: unknown): StartupProblem | undefined {
  const found: StartupProblem[] = []
  const seen = new Set<object>()
  const visit = (value: unknown): void => {
    const fields = record(value)
    if (fields === undefined || seen.has(fields)) return
    seen.add(fields)
    const problem = ownProblem(fields)
    if (problem !== undefined) found.push(problem)
    visit(fields['cause'])
    if (Array.isArray(fields['errors'])) fields['errors'].forEach(visit)
  }
  visit(error)
  return PRIORITY.map(kind => found.find(problem => problem.kind === kind)).find(problem => problem !== undefined)
}

type ProgramNames = { readonly other: string; readonly [program: string]: string | undefined }

const PROGRAM_NAMES: Record<StartupProblemLocale, ProgramNames> = {
  en: { desktop: 'the Orsus desktop app', web: 'Orsus in the browser (`orsus web`)', other: 'another Orsus program' },
  zh: { desktop: 'Orsus 桌面应用', web: '网页版 Orsus（`orsus web`）', other: '另一个 Orsus 程序' },
}

const TEXT = {
  en: {
    inUseWhat: 'Orsus did not start: {holder} is already using this data folder. Only one program can use it at a time.',
    holder: '{name} (process {pid}, started {since})',
    database: 'Database: {path}',
    todoDesktop: 'What to do: switch to the Orsus window (Dock, taskbar or tray), or quit that app and start again.',
    todoWeb: 'What to do: keep using it in the browser, or stop it (Ctrl+C in its terminal) and start again.',
    todoOther: 'What to do: close that program and start again.',
    openAt: 'It is running at {address} (open it in the browser you already used for it).',
    leftover: 'If you see no Orsus window or terminal, a background process was left over: end process {pid} '
      + '(Task Manager on Windows, Activity Monitor on macOS, `kill {pid}` on Linux), then start again.',
    busy: 'Orsus did not start: another program kept the database locked for more than {seconds} seconds.',
    busyTodo: 'What to do: a virus scanner, a backup or sync tool, or a database viewer usually holds it. '
      + 'Close it or let it finish, then start again.',
    damaged: 'Orsus did not start: the database is damaged and cannot be read. Nothing was changed or deleted.',
    damagedBackup: 'What to do: a good copy saved at {time} exists ({path}). To restore it, create an empty file named '
      + '"{request}" and start Orsus again. The damaged file is kept next to it. Changes made after {time} are not in the copy.',
    damagedButton: 'What to do: a good copy saved at {time} exists ({path}). Choose "Restore copy" to use it. The damaged '
      + 'file is kept next to it. Changes made after {time} are not in the copy.',
    damagedNoBackup: 'What to do: there is no saved copy. Keep the damaged file. To start with empty data, rename it '
      + '(for example to "{path}.damaged") and start again.',
    port: 'Orsus did not start: port {port} on {address} is already in use by another program.',
    portTodo: 'What to do: if it is Orsus, use the one that is running. Otherwise close that program, or start with '
      + '`orsus web --port 0` to take a free port.',
  },
  zh: {
    inUseWhat: 'Orsus 未能启动：{holder} 正在使用这个数据文件夹。同一时间只能有一个程序使用它。',
    holder: '{name}（进程 {pid}，启动于 {since}）',
    database: '数据库：{path}',
    todoDesktop: '怎么办：切换到 Orsus 窗口（程序坞、任务栏或托盘），或者退出该应用后重新启动。',
    todoWeb: '怎么办：继续在浏览器里使用它，或者停止它（在它的终端按 Ctrl+C）后重新启动。',
    todoOther: '怎么办：关闭那个程序后重新启动。',
    openAt: '它运行在 {address}（请用之前打开过它的浏览器访问）。',
    leftover: '如果看不到任何 Orsus 窗口或终端，说明有后台进程残留：请结束进程 {pid}'
      + '（Windows 用任务管理器，macOS 用活动监视器，Linux 用 `kill {pid}`），然后重新启动。',
    busy: 'Orsus 未能启动：另一个程序锁住数据库超过了 {seconds} 秒。',
    busyTodo: '怎么办：通常是杀毒软件、备份或同步工具、数据库查看器占用了它。关闭它或等它完成，然后重新启动。',
    damaged: 'Orsus 未能启动：数据库已损坏，无法读取。没有改动或删除任何内容。',
    damagedBackup: '怎么办：存在 {time} 保存的完好备份（{path}）。如需恢复，请新建一个名为 "{request}" 的空文件，'
      + '然后重新启动 Orsus。损坏的文件会保留在旁边。{time} 之后的改动不在备份里。',
    damagedButton: '怎么办：存在 {time} 保存的完好备份（{path}）。点击“恢复备份”即可使用它。损坏的文件会保留在旁边。'
      + '{time} 之后的改动不在备份里。',
    damagedNoBackup: '怎么办：没有可用的备份。请保留损坏的文件。如需以空数据启动，请将它改名'
      + '（例如改为 "{path}.damaged"）后重新启动。',
    port: 'Orsus 未能启动：{address} 的端口 {port} 已被另一个程序占用。',
    portTodo: '怎么办：如果占用者是 Orsus，请直接使用正在运行的那个。否则关闭该程序，'
      + '或用 `orsus web --port 0` 启动以自动选择空闲端口。',
  },
} as const

function fill(template: string, values: Record<string, string>): string {
  return template.replaceAll(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match)
}

function localTime(iso: string, locale: StartupProblemLocale): string {
  const time = new Date(iso)
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US')
}

/**
 * Say what happened and what to do.
 * @param problem - the start failure.
 * @param locale - language of the text.
 * @param surface - `dialog` words a restore as the dialog's button instead of the file a terminal reader creates.
 * @returns lines for a terminal or a dialog, without a trailing newline.
 */
export function describeStartupProblem(
  problem: StartupProblem,
  locale: StartupProblemLocale,
  surface: 'terminal' | 'dialog' = 'terminal',
): string {
  const text = TEXT[locale]
  switch (problem.kind) {
    case 'data-folder-in-use': {
      const holder = problem.owner
      const names = PROGRAM_NAMES[locale]
      const name = names[holder?.program ?? 'other'] ?? names.other
      const lines = [
        fill(text.inUseWhat, {
          holder: holder === undefined
            ? name
            : fill(text.holder, { name, pid: String(holder.pid), since: localTime(holder.since, locale) }),
        }),
        holder?.program === 'desktop' ? text.todoDesktop : holder?.program === 'web' ? text.todoWeb : text.todoOther,
      ]
      if (holder?.address !== undefined && holder.program !== 'desktop') lines.push(fill(text.openAt, { address: holder.address }))
      if (holder !== undefined) lines.push(fill(text.leftover, { pid: String(holder.pid) }))
      lines.push(fill(text.database, { path: problem.databasePath }))
      return lines.join('\n')
    }
    case 'database-busy':
      return [
        fill(text.busy, { seconds: String(Math.round(problem.waitedMs / 1_000)) }),
        text.busyTodo,
        fill(text.database, { path: problem.databasePath }),
      ].join('\n')
    case 'database-damaged':
      return [
        text.damaged,
        problem.backup === undefined
          ? fill(text.damagedNoBackup, { path: problem.databasePath })
          : fill(surface === 'dialog' ? text.damagedButton : text.damagedBackup, {
            time: localTime(problem.backup.createdAt, locale),
            path: problem.backup.path,
            request: `${problem.databasePath}.restore-request`,
          }),
        fill(text.database, { path: problem.databasePath }),
      ].join('\n')
    case 'port-in-use':
      return [fill(text.port, { address: problem.address, port: String(problem.port) }), text.portTodo].join('\n')
    default:
      problem satisfies never
      throw new Error('app-boot: unknown startup problem')
  }
}
