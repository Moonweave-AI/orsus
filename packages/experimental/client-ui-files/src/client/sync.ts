/** Reconciliation of the Space folder, and the report of what it could not read. */

import { reasonKey } from './read-failure.ts'
import { pushToast, runtime, type FilesRuntime } from './runtime.tsx'
import { getFs } from './store.ts'

/** Entries named in one message; the rest are counted in its title. */
const NAMED = 3
/** The last report shown per runtime, so that a background sync does not repeat it. */
const shown = new WeakMap<FilesRuntime, string>()

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>)[name] : undefined

/**
 * Show what a reconciliation left unread.
 * @param value - value of the `syncFiles` action, as received over the wire.
 * @param asked - whether the person asked for this reconciliation, which shows an unchanged report again.
 * @param rt - runtime that ran it.
 */
export function reportSync(value: unknown, asked: boolean, rt: FilesRuntime = runtime()): void {
  const listed = field(value, 'problems')
  const problems = Array.isArray(listed) ? listed as readonly unknown[] : []
  const truncated = field(value, 'truncated') === true
  const signature = JSON.stringify([problems, truncated])
  if (!asked && shown.get(rt) === signature) return
  shown.set(rt, signature)
  const { t } = rt
  if (problems.length > 0) {
    const count = field(value, 'problemCount')
    pushToast({
      v: 'warning',
      title: t('syncProblems', { count: typeof count === 'number' ? count : problems.length }),
      desc: problems.slice(0, NAMED).map((problem) => {
        const path = field(problem, 'path')
        return `${typeof path === 'string' && path !== '' ? path : t('spaceFolder')}: ${t(reasonKey(field(problem, 'reason')))}`
      }).join(' '),
    })
  }
  if (truncated) pushToast({ v: 'warning', title: t('syncTruncated'), desc: t('syncTruncatedHelp') })
}

/**
 * Reconcile the Space folder with the disk and show what could not be read.
 * @param options - `folder` reads one level of a folder that is skipped otherwise; `asked` marks a request by the person.
 */
export async function syncFiles(options: { readonly folder?: string; readonly asked?: boolean } = {}): Promise<void> {
  const rt = runtime()
  const wf = rt.workingFolder?.getSnapshot()
  if (wf?.phase === 'pending') return
  const activeLocation = wf?.location ?? getFs().mountedFolder?.location
  if (activeLocation !== undefined && activeLocation.kind !== 'host') return
  const result = await rt.ws.act('syncFiles', options.folder === undefined ? {} : { folder: options.folder })
  if (result.ok) reportSync(result.value, options.asked === true, rt)
  else if (options.asked === true) pushToast({ v: 'warning', title: rt.t('refreshFailed') })
}
