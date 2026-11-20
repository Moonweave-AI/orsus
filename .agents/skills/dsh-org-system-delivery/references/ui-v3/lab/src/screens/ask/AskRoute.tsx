/** Route that shows Home with the command palette opened on the Ask tab (flow D7). */
import { useEffect } from 'react'
import { HomeScreen } from '../personal/Home.tsx'
import { closePalette, openPalette } from '../../app/chrome.ts'

export function AskRoute() {
  useEffect(() => { openPalette('ask'); return closePalette }, [])
  return <HomeScreen />
}
