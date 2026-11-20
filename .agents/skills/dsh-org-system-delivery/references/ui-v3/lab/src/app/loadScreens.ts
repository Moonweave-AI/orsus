/** Imports every screen area (side-effect registration) and registers the system screens from foundation-visual when present. */
import { registerScreen, type ScreenDef } from './registry.ts'

import.meta.glob('../screens/*/index.{ts,tsx}', { eager: true })
const system = import.meta.glob('../screens/system/{Foundations,Catalog,Charts}.tsx', { eager: true }) as Record<string, Record<string, unknown>>
for (const mod of Object.values(system)) {
  for (const key of ['foundationsScreen', 'catalogScreen', 'chartsScreen']) {
    const def = mod[key]
    if (def && typeof def === 'object') registerScreen(def as ScreenDef)
  }
}
