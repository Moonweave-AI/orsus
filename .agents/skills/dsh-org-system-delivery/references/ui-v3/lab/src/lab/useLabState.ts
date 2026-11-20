import { useSyncExternalStore } from 'react'
import { shared, type LabBusState, type SimState } from '../shared.ts'
export function useLabBus(): LabBusState { return useSyncExternalStore(shared.lab.subscribe, () => shared.lab.state) }
export function useSim(): SimState { return useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state) }
