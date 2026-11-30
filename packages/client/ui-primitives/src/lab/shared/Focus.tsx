/** Remembered state per page key, the height-animated Collapse and the CollapsedSummary row. */
import { useCallback, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Glyph } from '../glyphs.tsx'
import { cx } from '../cx.ts'
import css from '../lab.module.css'

const memory = new Map<string, unknown>()
const listeners = new Set<() => void>()
const storageKey = (key: string): string => `cantilune.focus.${key}`

function read<T>(key: string, fallback: T): T {
  if (memory.has(key)) return memory.get(key) as T
  let value = fallback
  try {
    const raw = localStorage.getItem(storageKey(key))
    if (raw !== null) value = JSON.parse(raw) as T
  } catch (error) { void error } // storage is a per-viewer convenience; a blocked or corrupt entry falls back to the default
  memory.set(key, value)
  return value
}

/**
 * Remembered open/closed (or any small JSON) state per page key. The first visit returns `fallback`; once the user changes it,
 * the choice persists in localStorage and is shared by every component using the same key.
 * @param pageKey - key of the remembered state.
 * @param fallback - value before any choice; keep it referentially stable.
 * @returns the value and a setter that accepts a value or an updater.
 */
export function useRemembered<T>(pageKey: string, fallback: T): [T, (value: T | ((previous: T) => T)) => void] {
  const value = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => read(pageKey, fallback),
  )
  const set = useCallback((next: T | ((previous: T) => T)) => {
    const resolved = typeof next === 'function' ? (next as (previous: T) => T)(read(pageKey, fallback)) : next
    memory.set(pageKey, resolved)
    try { localStorage.setItem(storageKey(pageKey), JSON.stringify(resolved)) } catch (error) { void error } // see read()
    listeners.forEach((listener) => { listener() })
  }, [pageKey, fallback])
  return [value, set]
}

/**
 * Height-animated container (grid rows 0fr to 1fr). Hidden content is inert and not focusable.
 * @param props.open - whether the content is shown.
 * @param props.children - content.
 * @param props.className - extra class on the outer element.
 * @returns the collapsible region.
 */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string | undefined }) {
  return <div className={cx(css.collapse, className)} data-open={open} {...(open ? {} : { inert: '' } as object)}><div className={css.collapseIn}>{children}</div></div>
}

/** Props of {@link CollapsedSummary}. */
export interface CollapsedSummaryProps {
  label: ReactNode
  /** Count or value shown after the label so nothing is hidden silently. */
  state?: ReactNode | undefined
  /** Makes the open state remembered per page. */
  pageKey?: string | undefined
  defaultOpen?: boolean | undefined
  children: ReactNode
  className?: string | undefined
}

/**
 * One quiet row "Label · state" that expands its content inline. Use it for secondary content;
 * never for risk, errors or items waiting on the user.
 * @param props - label, state, remembered key and content.
 * @returns the summary row and its collapsible content.
 */
export function CollapsedSummary({ label, state, pageKey, defaultOpen = false, children, className }: CollapsedSummaryProps) {
  const id = useId()
  const [local, setLocal] = useState(defaultOpen)
  const [remembered, setRemembered] = useRemembered<boolean>(pageKey ?? `_${id}`, defaultOpen)
  const open = pageKey === undefined ? local : remembered
  return (
    <div className={cx(css.csum, className)} data-open={open}>
      <button type="button" className={css.csumH} aria-expanded={open} aria-controls={id} onClick={() => { if (pageKey === undefined) setLocal(!local); else setRemembered(!remembered) }}>
        <span>{label}</span>
        {state !== undefined && state !== null && <><span className={css.c3} aria-hidden="true">·</span><span className={css.csumS}>{state}</span></>}
        <span className={css.csumIc}><Glyph.chevronRight size={14} /></span>
      </button>
      <Collapse open={open}><div id={id} className={css.csumB}>{children}</div></Collapse>
    </div>
  )
}
