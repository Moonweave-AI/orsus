/**
 * English and Simplified Chinese text of the notices the work area sends to members.
 * @module @moonweaveai/orsus-experimental-workspace-work/locales
 */

/** One notice text in both languages. */
export interface WorkLocalText {
  readonly en: string
  readonly zh: string
}

/** Simplified Chinese copy and key source. */
const workZh = {
  'planned.missed': '计划于 {time} 开始的运行没有启动，因为当时 Orsus 没有打开。你可以在日历中立即启动，或改到新的时间。',
  'planned.failed': '计划于 {time} 开始的运行没有启动，因为无法联系到智能体。你可以在日历中再试一次。',
} as const

const workEn: Readonly<Record<keyof typeof workZh, string>> = {
  'planned.missed': 'The run planned for {time} did not start because Orsus was not open. Start it now from the calendar, or move it to a new time.',
  'planned.failed': 'The run planned for {time} did not start because the agent could not be reached. Try again from the calendar.',
}

/**
 * Notice text in both languages.
 * @param key - notice key.
 * @param params - values for the `{name}` placeholders.
 * @returns the filled English and Simplified Chinese text.
 */
export function workMessage(key: keyof typeof workZh, params: Readonly<Record<string, string>> = {}): WorkLocalText {
  const fill = (text: string): string => text.replace(/\{(\w+)\}/gu, (whole, name: string) => params[name] ?? whole)
  return { en: fill(workEn[key]), zh: fill(workZh[key]) }
}
