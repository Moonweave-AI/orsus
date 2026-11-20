/** App-window chrome state: mobile drawer, command palette. */
import { useSyncExternalStore } from 'react'
import { Emitter } from '../shared.ts'

class Chrome extends Emitter {
  state = { drawer: false, palette: false, paletteMode: 'all' as 'all' | 'ask' }
  set(p: Partial<Chrome['state']>): void { this.state = { ...this.state, ...p }; this.emit() }
}
export const chrome = new Chrome()
export function useChrome(): Chrome['state'] { return useSyncExternalStore(chrome.subscribe, () => chrome.state) }
export const openPalette = (mode: 'all' | 'ask' = 'all'): void => chrome.set({ palette: true, paletteMode: mode })
export const closePalette = (): void => chrome.set({ palette: false })
export const setDrawer = (open: boolean): void => chrome.set({ drawer: open })
