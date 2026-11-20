/** Standalone mount of the design-system screens (open /system.html). The app shell registers the same screens. */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import './theme-next/theme.css'
import { DsHost } from './ds/index.ts'
import { Foundations } from './screens/system/Foundations.tsx'
import { Catalog } from './screens/system/Catalog.tsx'

function App() {
  const [page, setPage] = useState<'foundations' | 'catalog'>(location.hash === '#catalog' ? 'catalog' : 'foundations')
  const go = (p: 'foundations' | 'catalog') => { location.hash = p; setPage(p) }
  return (
    <>
      <nav style={{ display: 'flex', gap: 8, padding: '8px 24px', background: 'var(--dsw-alias-bg-base)' }}>
        <button type="button" onClick={() => { go('foundations') }} aria-current={page === 'foundations'}>Foundations</button>
        <button type="button" onClick={() => { go('catalog') }} aria-current={page === 'catalog'}>Catalog</button>
      </nav>
      {page === 'foundations' ? <Foundations /> : <Catalog />}
      <DsHost />
    </>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
