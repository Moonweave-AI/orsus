/** Flow registry (LAB-ARCH). The lab's flow player walks the steps. */
import type { Text } from '../store/types.ts'
import type { Actions } from '../store/actions.ts'

export interface FlowStep {
  route: string
  caption: Text
  /** Runs when the step is entered (seed state, e.g. make sure a task exists). */
  setup?: (actions: Actions) => void | Promise<void>
}
export interface Flow { id: string; title: Text; area: string; steps: FlowStep[] }

const flows = new Map<string, Flow>()
export function registerFlow(f: Flow): void { flows.set(f.id, f) }
export function getFlows(): Flow[] { return [...flows.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })) }
export function getFlow(id: string): Flow | undefined { return flows.get(id) }
