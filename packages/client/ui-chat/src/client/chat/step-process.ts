/** Localized titles for projected step-process activity. */
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { ProcessActivitySummary } from '../contract/process-groups.ts'

/**
 * Name what a closed group did: the browser or computer steps, else the number of tools used, else the thinking.
 * @param summary - ranked work and measured calls for this range.
 * @param t - Chat namespace translator.
 * @returns the disclosure title, followed by the failure count when a call failed.
 */
export function processTitle(
  summary: ProcessActivitySummary,
  t: ChatViewSlotProps['t'],
): string {
  const { counts, tools } = summary
  if (tools === undefined) return t(summary.waiting === undefined ? 'message.turnProcess.thought' : 'message.stepProcess.waiting')
  const only = counts.length === 1 ? counts[0] : undefined
  const title = only?.kind === 'browser'
    ? only.count === 1 ? t('message.stepProcess.done.browserOne')
      : t('message.stepProcess.done.browserSteps', { count: only.count })
    : only?.kind === 'ownComputer'
      ? only.count === 1 ? t('message.stepProcess.done.ownComputerOne')
        : t('message.stepProcess.done.ownComputerSteps', { count: only.count })
      : only?.kind === 'computer'
        ? only.count === 1 ? t('message.stepProcess.done.computerOne')
          : t('message.stepProcess.done.computerSteps', { count: only.count })
        : t(tools.calls === 1 ? 'message.turnProcess.usedTools.one' : 'message.turnProcess.usedTools.other', { count: tools.calls })
  return tools.errors === 0 ? title
    : `${title}${t('message.turnProcess.separator')}${t('message.stepProcess.failed', { count: tools.errors })}`
}

/**
 * Format measured tool time: tenths of a second below a minute, then whole minutes and seconds.
 * @param ms - elapsed milliseconds.
 * @param t - Chat namespace translator.
 * @returns the localized duration.
 */
export function toolDuration(ms: number, t: ChatViewSlotProps['t']): string {
  const tenths = Math.round(ms / 100)
  if (tenths < 600) return t('duration.tenths', { seconds: (tenths / 10).toFixed(1) })
  const seconds = Math.round(ms / 1000)
  return t('duration.compactMinutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
}
