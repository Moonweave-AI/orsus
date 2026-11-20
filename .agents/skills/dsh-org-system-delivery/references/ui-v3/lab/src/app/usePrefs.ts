import { useSyncExternalStore } from 'react'
import { shared, type Prefs } from '../shared.ts'
/** Lab prefs (theme, accent, density, language, device, sidebar collapse), re-rendering on change. */
export function usePrefs(): Prefs { return useSyncExternalStore(shared.prefs.subscribe, () => shared.prefs.state) }
