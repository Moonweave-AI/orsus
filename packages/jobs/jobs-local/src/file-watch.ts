/**
 * The `file-watch` job producer: watches a path and reports each change in the job's output until it is
 * killed, a change count is reached, or the watcher fails. It is the producer behind the Session page's
 * "watch" background task.
 * @module @moonweaveai/cantilune-jobs-local/file-watch
 */

import { watch as fsWatch } from 'node:fs'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { JobId, JobOutcome, JobRegistry, JobToolCall } from '@moonweaveai/cantilune-jobs'

declare module '@moonweaveai/cantilune-jobs' {
  interface JobKindMap {
    'file-watch': 'file-watch'
  }
}

/** One open watcher. Node's `FSWatcher` satisfies it. */
export interface FileWatcher {
  /** Stop watching and release the handle. */
  close(): void
  /**
   * Observe watcher errors, such as the watched path being removed.
   * @param event - always `error`.
   * @param listener - receives the failure.
   * @returns this watcher.
   */
  on(event: 'error', listener: (error: Error) => void): this
}

/** Opens a watcher. Tests replace it; the default is `fs.watch`. */
export type FileWatchOpen = (
  path: string,
  options: { readonly recursive: boolean },
  listener: (eventType: string, filename: string | null) => void,
) => FileWatcher

/** What to watch and when the job completes. */
export interface FileWatchSpec {
  /** File or directory to watch. A path that does not exist fails the start. */
  readonly path: string
  /** Watch a directory's subdirectories too. Defaults to false. */
  readonly recursive?: boolean | undefined
  /** Complete after this many changes. Absent keeps watching until the job is killed. */
  readonly stopAfter?: number | undefined
  /** Owning session; the job is open to every caller when absent. */
  readonly owner?: SessionId | undefined
  /** Tool invocation that created the job. */
  readonly toolCall?: JobToolCall | undefined
}

/**
 * Start a file-watch job.
 * @param jobs - the registry (`ctx.jobs`); only `start` is used.
 * @param spec - path, recursion, completion count, owner, and creating tool call.
 * @param open - watcher factory; defaults to `fs.watch`.
 * @returns the id of the registered job.
 * @throws the filesystem error when the path cannot be watched; nothing is registered.
 */
export function startFileWatchJob(jobs: Pick<JobRegistry, 'start'>, spec: FileWatchSpec, open: FileWatchOpen = fsWatch): JobId {
  return jobs.start({
    kind: 'file-watch',
    label: `watch ${spec.path}`,
    ...(spec.owner === undefined ? {} : { owner: spec.owner }),
    ...(spec.toolCall === undefined ? {} : { toolCall: spec.toolCall }),
    run: (job) => {
      let changes = 0
      let finish!: (outcome: JobOutcome) => void
      const done = new Promise<JobOutcome>((resolve) => { finish = resolve })
      const watcher = open(spec.path, { recursive: spec.recursive ?? false }, (eventType, filename) => {
        changes += 1
        job.append(`${eventType} ${filename ?? spec.path}\n`, { channel: 'stdout' })
        job.updateProgress(`${String(changes)} change${changes === 1 ? '' : 's'}`)
        if (spec.stopAfter !== undefined && changes >= spec.stopAfter) {
          watcher.close()
          finish({ status: 'completed', detail: `${String(changes)} change${changes === 1 ? '' : 's'}` })
        }
      })
      watcher.on('error', (error) => {
        watcher.close()
        job.append(`${error.message}\n`, { channel: 'stderr' })
        finish({ status: 'failed', detail: error.message })
      })
      return {
        cancel: (reason?: string) => {
          watcher.close()
          finish({ status: 'killed', ...(reason === undefined ? {} : { detail: reason }) })
        },
        done,
      }
    },
  })
}
