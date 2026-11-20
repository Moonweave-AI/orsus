/** Per-screen simulated state (loading/empty/error/offline/forbidden/conflict) read by every screen. */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { shared } from '../shared.ts'
import type { ScreenState } from '../store/types.ts'

export const ScreenIdContext = createContext<string>('')
const INITIAL_LOAD = { instant: 0, fast: 140, normal: 380, slow: 1100 } as const

/** The state this screen should render: forced by the lab simulator, else a short initial `loading`, else `normal`. */
export function useScreenState(): ScreenState {
  const id = useContext(ScreenIdContext)
  const forced = useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.screenStates[id])
  const offline = useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.offline)
  const latency = useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.latency)
  const [loaded, setLoaded] = useState(INITIAL_LOAD[latency] === 0)
  useEffect(() => {
    setLoaded(false)
    const timer = setTimeout(() => { setLoaded(true) }, INITIAL_LOAD[latency])
    return () => { clearTimeout(timer) }
  }, [id, latency])
  if (forced) return forced
  if (!loaded) return 'loading'
  return offline ? 'offline' : 'normal'
}
export function useScreenId(): string { return useContext(ScreenIdContext) }

/** Clears the forced state of the current screen (used when the user resolves a simulated conflict). */
export function clearForcedState(): void { shared.sim.setScreenState(shared.lab.state.screenId, 'normal') }
