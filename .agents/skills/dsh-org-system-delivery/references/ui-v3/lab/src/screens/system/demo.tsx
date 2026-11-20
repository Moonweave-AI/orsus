/** Helpers shared by the Foundations and Catalog screens: bilingual demo copy, live contrast, section chrome. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import css from './system.module.css'

/** Track the document language so demo copy re-renders when the lab toggles it. */
export function useLang(): 'zh' | 'en' {
  const read = () => (document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en')
  const [lang, setLang] = useState<'zh' | 'en'>(read)
  useEffect(() => {
    const observer = new MutationObserver(() => { setLang(read()) })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => { observer.disconnect() }
  }, [])
  return lang
}

/** Pick demo copy for the active language. */
export function useTx(): (en: string, zh: string) => string {
  const lang = useLang()
  return (en, zh) => (lang === 'zh' ? zh : en)
}

/** Re-render when theme, accent or density attributes change so live computed values refresh. */
export function useThemeEpoch(): number {
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    const observer = new MutationObserver(() => { setEpoch(e => e + 1) })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'data-accent'] })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-density', 'data-theme', 'lang'] })
    return () => { observer.disconnect() }
  }, [])
  return epoch
}

type Rgba = [number, number, number, number]

/** Parse the computed-colour strings Chromium returns (rgb, rgba, color(srgb ...)). */
export function parseColor(value: string): Rgba | null {
  const m = /^(rgba?|color)\(([^)]+)\)$/.exec(value.trim())
  if (m === null) return null
  const body = (m[2] as string).replace('srgb', '').replace('/', ' ').replace(/,/g, ' ').trim().split(/\s+/).map(part => (part.endsWith('%') ? Number.parseFloat(part) / 100 : Number.parseFloat(part)))
  const isColorFn = m[1] === 'color'
  const [r = 0, g = 0, b = 0, a = 1] = body
  return isColorFn ? [r * 255, g * 255, b * 255, a] : [r, g, b, a]
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3]
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1]
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of `fg` over `bg` (both may carry alpha; bg composites over opaque white or the page). */
export function ratio(fg: Rgba, bg: Rgba, page: Rgba): number {
  const solidBg = composite(bg, page)
  const solidFg = composite(fg, solidBg)
  const a = luminance(solidFg)
  const b = luminance(solidBg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** Resolve a CSS colour expression (token reference) to RGBA through a probe element. */
export function resolveColor(expr: string, host: HTMLElement): Rgba | null {
  const probe = document.createElement('span')
  probe.style.color = expr
  host.appendChild(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return parseColor(value)
}

/**
 * Live contrast of a token pair as the page currently renders it.
 * @returns the ratio, or null before layout.
 */
export function useContrast(fg: string, bg: string, page = 'var(--dsw-alias-bg-layer-1)'): number | null {
  const ref = useRef<HTMLSpanElement>(null)
  const epoch = useThemeEpoch()
  const [value, setValue] = useState<number | null>(null)
  useEffect(() => {
    const host = ref.current?.parentElement
    if (host === null || host === undefined) return
    const f = resolveColor(fg, host)
    const b = resolveColor(bg, host)
    const p = resolveColor(page, host)
    if (f !== null && b !== null && p !== null) setValue(ratio(f, b, p))
  }, [fg, bg, page, epoch])
  return value === null ? null : value
}

/** Hidden anchor so useContrast can find its host element. */
export function ContrastProbe({ fg, bg, min, page }: { fg: string; bg: string; min: number; page?: string }) {
  const v = useContrast(fg, bg, page)
  return <span className={css.ratio} data-pass={v !== null ? (v >= min ? 'ok' : 'fail') : undefined}>{v === null ? '…' : `${v.toFixed(2)} : 1`}<span className={css.ratioMin}> ≥ {min}</span></span>
}

/** Section frame with an anchor id. */
export function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section className={css.section} id={id} aria-labelledby={`${id}-h`}>
      <header className={css.sectionHead}>
        <h2 className={css.sectionTitle} id={`${id}-h`}>{title}</h2>
        {note !== undefined && <p className={css.sectionNote}>{note}</p>}
      </header>
      {children}
    </section>
  )
}

/** Labelled demo cell. */
export function Demo({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? css.demoWide : css.demo}>
      <div className={css.demoLabel}>{label}</div>
      <div className={css.demoBody}>{children}</div>
    </div>
  )
}
