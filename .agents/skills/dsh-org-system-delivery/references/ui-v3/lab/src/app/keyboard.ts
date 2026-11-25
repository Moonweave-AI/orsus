/** Global keyboard: ⌘/Ctrl+K palette, ⌘/Ctrl+B sidebar, `g` then a letter to jump (g h Home, g i Inbox, …). */
import { useEffect } from 'react'
import { shared } from '../shared.ts'
import { ALL_NAV } from './nav.ts'
import { chrome, closePalette, openPalette, setDrawer } from './chrome.ts'
import { navigate } from './router.ts'

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

export function useGlobalKeyboard(): void {
  useEffect(() => {
    let pendingG = 0
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); if (chrome.state.palette) closePalette(); else openPalette(); return }
      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        if (window.matchMedia('(max-width: 1023px)').matches) setDrawer(!chrome.state.drawer)
        else shared.prefs.set({ sidebarCollapsed: !shared.prefs.state.sidebarCollapsed })
        return
      }
      if (mod && e.key === ',') { e.preventDefault(); navigate('/settings'); return }
      if (e.key === 'Escape' && chrome.state.drawer) { e.preventDefault(); e.stopImmediatePropagation(); setDrawer(false); return }
      if (mod || e.altKey || isTyping(e.target) || chrome.state.palette) return
      if (pendingG && Date.now() - pendingG < 1200) {
        pendingG = 0
        const hit = ALL_NAV.find((n) => n.shortcut === e.key)
        if (hit) { e.preventDefault(); navigate(hit.route) }
        return
      }
      if (e.key === 'g') pendingG = Date.now()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])
}
