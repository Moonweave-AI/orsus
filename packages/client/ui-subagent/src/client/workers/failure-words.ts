/** Puts the fixed failure line of a worker into words a person can act on. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from '../locales.ts'

const WORDS = {
  'sign-in': 'worker.failure.signIn',
  configuration: 'worker.failure.configuration',
  'process-start': 'worker.failure.start',
  process: 'worker.failure.exit',
  'process-exit': 'worker.failure.exit',
  transport: 'worker.failure.connection',
  protocol: 'worker.failure.connection',
  'missing-terminal': 'worker.failure.connection',
  'invalid-result': 'worker.failure.connection',
  limit: 'worker.failure.limit',
  'remote-limit': 'worker.failure.limit',
} as const

/** A failure in words, and whether signing in solves it. */
export interface FailureWords {
  readonly text: string
  readonly signIn: boolean
}

/**
 * Word a recorded failure.
 * @param recorded - text of the transcript entry; Orsus writes `Subagent failure (…; category: <category>…)`.
 * @param name - name of the program.
 * @param t - copy.
 * @returns the words, or `undefined` when the program wrote the text itself.
 */
export function failureWords(recorded: string, name: string, t: TranslateNS<typeof NS>): FailureWords | undefined {
  const category = /[Ss]ubagent failure \([^)]*category: ([a-z-]+)/u.exec(recorded)?.[1]
  if (category === undefined) return undefined
  const key = Object.entries(WORDS).find(([known]) => known === category)?.[1] ?? 'worker.failure.other'
  return { text: t(key, { name }), signIn: category === 'sign-in' }
}
