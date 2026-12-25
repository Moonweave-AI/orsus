/** Native recovery for the first fatal failure in one Desktop process. */

import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { CrashReportSource } from './crash-report.ts'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'
import { desktopErrorState } from './startup-error.ts'

interface RecoveryOperations {
  messages(): DesktopMessages
  show(options: MessageBoxOptions): Promise<MessageBoxReturnValue>
  stop(): Promise<void>
  disablePlugins(): Promise<void>
  exit(): void
  restart(): void
  /** Persist the complete diagnostic; resolves with the file path, or `undefined` when nothing was written. */
  writeReport(error: unknown, source: CrashReportSource): Promise<string | undefined>
}

/** Upper bound on waiting for the crash report before the dialog opens. */
export const CRASH_REPORT_WAIT_MS = 1_000

/** The dialog's `detail` budget in characters, within which the native message box stays readable. */
const DETAIL_BUDGET = 1200

const DETAIL_LINES = 8
const DIAGNOSTIC_RESERVE = 512
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/gu
const STACK_FRAME = /^\s+(?:at\s|\.{3} \d+ lines matching cause stack trace)/u
const INSPECT_PLACEHOLDER = /^\s*(?:\[cause\]:\s*)?\[[\w.]+Error\][,}]?\s*$/u

function middleEllipsis(text: string, budget: number): string {
  if (text.length <= budget) return text
  const head = Math.ceil((budget - 1) / 2)
  const tail = budget - 1 - head
  return `${text.slice(0, head).replace(/[\uD800-\uDBFF]$/u, '')}…${tail > 0 ? text.slice(-tail).replace(/^[\uDC00-\uDFFF]/u, '') : ''}`
}

/**
 * Prefer the summary and closing causes when a stack or repeated diagnostic would crowd them out.
 * The crash report still receives the original error and diagnostic data.
 */
function dialogDetail(error: string, messages: DesktopMessages, reportPath: string | undefined): string {
  const advice = `\n\n${messages.startupReinstallAdvice}`
  const notice = `${messages.diagnosticTruncated}\n`
  const detail = error.toWellFormed()
  const report = reportLine(messages, reportPath,
    DETAIL_BUDGET - advice.length - notice.length - Math.min(DIAGNOSTIC_RESERVE, detail.length))
  const lines = detail.split(LINE_BREAK)
  if (lines.length <= DETAIL_LINES && detail.length + report.length + advice.length <= DETAIL_BUDGET) {
    return `${detail}${report}${advice}`
  }

  const distinct = [...new Set(lines.filter(line => line.trim() !== ''))]
  const diagnostic = distinct.filter(line => !STACK_FRAME.test(line) && !INSPECT_PLACEHOLDER.test(line))
  const candidates = diagnostic.length > 0 ? diagnostic : distinct
  const selected = candidates.length <= DETAIL_LINES ? candidates
    : [...candidates.slice(0, DETAIL_LINES / 2), ...candidates.slice(-DETAIL_LINES / 2)]
  let remaining = DETAIL_BUDGET - report.length - advice.length - notice.length - Math.max(0, selected.length - 1)
  const shortened = selected.map((line, index) => {
    const fitted = middleEllipsis(line, Math.floor(remaining / (selected.length - index)))
    remaining -= fitted.length
    return fitted
  }).join('\n')
  return `${notice}${shortened}${report}${advice}`
}

function reportLine(messages: DesktopMessages, reportPath: string | undefined, budget: number): string {
  if (reportPath === undefined) return ''
  const prefixLength = formatDesktopMessage(messages.reportWrittenTo, { path: '' }).length + 1
  const path = middleEllipsis(reportPath.toWellFormed().replaceAll(LINE_BREAK, '\\n'), budget - prefixLength)
  return `\n${formatDesktopMessage(messages.reportWrittenTo, { path })}`
}

/** Deduplicates fatal reports while keeping explicit recovery-operation failures actionable. */
export class DesktopFatalRecovery {
  private reported = false

  /** @param operations - Native presentation, report persistence, and application-owned shutdown operations. */
  constructor(private readonly operations: RecoveryOperations) {}

  /** Whether this process requires a native recovery action before further plugin changes. */
  get active(): boolean { return this.reported }

  /**
   * Show the first fatal error; later reports cannot replace it or open another dialog.
   * The crash report is written first, bounded by {@link CRASH_REPORT_WAIT_MS}, so the dialog can name it;
   * a slow or failed write shows the dialog without a path.
   * @param error - Fatal failure, including nested diagnostic causes.
   * @param source - Where the failure surfaced, recorded in the report.
   * @returns Completion of the user's recovery action; duplicate reports resolve immediately.
   */
  async report(error: unknown, source: CrashReportSource): Promise<void> {
    if (this.reported) return
    this.reported = true
    const messages = this.operations.messages()
    const reportPath = await this.persist(error, source)
    let detail = desktopErrorState(error).message
    let message = messages.fatalSummary
    for (;;) {
      const addressInUse = /\blisten EADDRINUSE\b/u.test(detail)
      const { response } = await this.operations.show({
        type: 'error',
        title: messages.startupFailed,
        message,
        detail: addressInUse
          ? `${messages.startupAddressInUse}${reportLine(messages, reportPath, DETAIL_BUDGET - messages.startupAddressInUse.length)}`
          : dialogDetail(detail, messages, reportPath),
        buttons: addressInUse
          ? [messages.exitApplication, messages.restartApplication]
          : [messages.exitApplication, messages.restartApplication, messages.disableThirdPartyPlugins],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
      })
      if (response === 0) {
        try { await this.operations.stop() } catch (failure) { console.error(failure) }
        this.operations.exit()
        return
      }
      try {
        await this.operations.stop()
        if (response === 2) await this.operations.disablePlugins()
        this.operations.restart()
        return
      } catch (failure) {
        console.error(failure)
        message = messages.recoveryOperationFailed
        detail = desktopErrorState(failure).message
      }
    }
  }

  private async persist(error: unknown, source: CrashReportSource): Promise<string | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.operations.writeReport(error, source),
        new Promise<undefined>((resolve) => { timer = setTimeout(() => { resolve(undefined) }, CRASH_REPORT_WAIT_MS) }),
      ])
    } catch (failure) {
      console.error('orsus desktop: crash report failed', failure)
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }
}
