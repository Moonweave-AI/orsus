/** Entry: the lab window (index panel, flow player, device frames) or, with ?embed=1, the bare app shell inside a device frame. */
import { createRoot } from 'react-dom/client'
import './theme-next/theme.css'
import './app/global.css'
import './i18n/dict/shell.ts'
import './app/loadScreens.ts'
import { isEmbed } from './shared.ts'
import { AppRoot } from './app/AppRoot.tsx'
import { LabRoot } from './lab/LabRoot.tsx'

createRoot(document.getElementById('root')!).render(isEmbed ? <AppRoot /> : <LabRoot />)
