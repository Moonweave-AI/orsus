/** Flow player state machine (runs in the lab window; drives the app iframe through the shared bus). */
import { shared } from '../shared.ts'
import { actions } from '../store/index.ts'
import { getFlow } from '../app/flows.ts'

export async function enterStep(flowId: string, step: number): Promise<void> {
  const flow = getFlow(flowId)
  const s = flow?.steps[step]
  if (!flow || !s) return
  shared.lab.patch({ flowId, flowStep: step })
  try { await s.setup?.(actions) } catch (e) { console.warn('[flow] setup failed', e) }
  shared.lab.go(s.route)
}
export function startFlow(id: string): Promise<void> { return enterStep(id, 0) }
export function stopFlow(): void { shared.lab.patch({ flowId: null, flowStep: 0 }) }
