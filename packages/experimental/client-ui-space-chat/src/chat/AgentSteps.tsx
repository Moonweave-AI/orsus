/** Current step of the agents that are working in the open conversation. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/**
 * Activity of one agent, as the `residentProfile.agentActivity` Remote reports it. Only the state and the title of
 * the task being worked on cross this boundary: tool names, arguments, and output never do.
 */
export interface ChatAgentActivity {
  /** Resident id, equal to the chat member id of the agent. */
  readonly residentId: string
  /** What the agent is doing now. */
  readonly state: 'working' | 'idle' | 'paused' | 'refused' | 'archived'
  /** The task of the open run, present while the agent works. */
  readonly task?: { readonly title: string }
}

/** Read access to the agent activity projection. Absent where the Client does not mount `residentProfile`. */
export interface ChatActivityPort {
  /**
   * Read what every agent the member can see is doing now.
   * @param signal - cancels the call when the conversation stops needing it.
   * @returns one entry per readable agent, or the failure the controller reported.
   */
  agentActivity(signal?: AbortSignal): Promise<RemoteResult<readonly ChatAgentActivity[]>>
}

/** Milliseconds between reads while an agent works. */
export const STEP_POLL_MS = 4_000

/**
 * Keep the current step of working agents fresh and hand it to a renderer. It reads once when mounted and then every
 * {@link STEP_POLL_MS} while mounted, so a caller mounts it only while an agent works. A failed read keeps the last steps.
 * @param props - the activity port, the resident ids to show, and the renderer.
 * @returns the rendered children, called with the task title of each working agent by resident id.
 */
export function AgentSteps({ activity, residentIds, children }: {
  readonly activity: ChatActivityPort | undefined
  readonly residentIds: readonly string[]
  readonly children: (steps: ReadonlyMap<string, string>) => ReactNode
}): ReactNode {
  const [steps, setSteps] = useState<ReadonlyMap<string, string>>(new Map())
  const wanted = useRef(residentIds)
  wanted.current = residentIds
  useEffect(() => {
    if (activity === undefined) return undefined
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async (): Promise<void> => {
      try {
        const result = await activity.agentActivity(abort.signal)
        if (abort.signal.aborted) return
        if (result.ok) {
          setSteps(new Map(result.value.flatMap(item => item.state === 'working' && item.task !== undefined
            && wanted.current.includes(item.residentId) ? [[item.residentId, item.task.title] as const] : [])))
        }
      } catch {
        // A failed read keeps the previous steps; the next interval tries again.
      }
      if (!abort.signal.aborted) timer = setTimeout(() => { void read() }, STEP_POLL_MS)
    }
    void read()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [activity])
  return children(steps)
}
