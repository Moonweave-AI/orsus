/**
 * The page's one copy of what the Host says each agent does now. One writer follows the Host's pushed frames; every
 * view reads this copy, so two places on a page never disagree.
 */

import { useSyncExternalStore } from 'react'
import type { Activity } from '../avatar/Agent.tsx'

const READ_TOOLS: ReadonlySet<string> = new Set([
  'read', 'read_file', 'glob', 'grep', 'workspace_list', 'workspace_get', 'workspace_activity',
  'web_fetch', 'web_search', 'feed_list', 'feed_read', 'feed_search', 'mcp_read_resource', 'read_messages',
])
const WRITE_TOOLS: ReadonlySet<string> = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'workspace_act', 'todo_write', 'present',
])

/** The task a working agent is on. */
export interface LiveTask {
  readonly runId: string
  readonly taskId: string
  readonly title: string
}

/** One running Session. */
export interface LiveSession {
  readonly sessionId: string
  readonly agentId: string
  readonly state: 'thinking' | 'tool' | 'waiting'
  readonly tool?: string
  /** Epoch milliseconds at which the running turn was first seen. */
  readonly since: number
  readonly step?: number
  /** Start of the newest text of the running turn, present only for the viewer's own Session. */
  readonly text?: string
  readonly task?: LiveTask
}

/**
 * How running work is drawn.
 * @param state - what the Session or its agent does.
 * @param tool - tool in use, while `state` is `tool`.
 * @returns the activity every surface renders.
 */
export function activityOfWork(state: LiveSession['state'], tool = ''): Activity {
  switch (state) {
    case 'thinking': return 'thinking'
    case 'tool': return READ_TOOLS.has(tool) ? 'reading' : WRITE_TOOLS.has(tool) ? 'writing' : 'tool'
    case 'waiting': return 'approval'
  }
}

/** One agent's state in task vocabulary. */
export interface LiveActivity {
  readonly residentId: string
  readonly state: 'working' | 'idle' | 'paused' | 'refused' | 'archived'
  readonly task?: LiveTask
  readonly sessionId?: string
  readonly waiting?: true
}

/** The newest frame. */
export interface LiveWork {
  /** The Host's change counter; two readers with the same number show the same change. */
  readonly revision: number
  readonly activities: readonly LiveActivity[]
  readonly sessions: readonly LiveSession[]
}

let current: LiveWork | undefined
const listeners = new Set<() => void>()

/**
 * Replace the frame. Only the follower of the Host's stream writes.
 * @param next - newest frame, or undefined while nothing current is known.
 */
export function setLiveWork(next: LiveWork | undefined): void {
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

/**
 * Read the newest frame.
 * @returns the frame, or undefined before the first one and while the stream is lost.
 */
export function getLiveWork(): LiveWork | undefined {
  return current
}

/**
 * Observe frames.
 * @param listener - called after the frame changed.
 * @returns disposer.
 */
export function subscribeLiveWork(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Render from the newest frame.
 * @returns the frame, or undefined while nothing current is known.
 */
export function useLiveWork(): LiveWork | undefined {
  return useSyncExternalStore(subscribeLiveWork, getLiveWork, getLiveWork)
}
