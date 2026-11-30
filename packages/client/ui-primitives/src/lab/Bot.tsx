/** Agent face from open-bot-avatar, with a deterministic look per agent name. */
import { createContext, useContext, useEffect, useMemo, useRef } from 'react'
import { examples, renderAvatarSvg } from 'open-bot-avatar'
import { mountAvatar, type MountedAvatar } from 'open-bot-avatar/dom'
import css from './lab.module.css'

/** Agent states the avatar library animates; `online` and `none` render as idle. */
export type BotState = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done'

/** Color scheme the agent body palette follows. */
export type LabTheme = 'dark' | 'light'

/** Supplies the active color scheme to agent faces; without a provider the document's `data-theme` decides. */
export const LabThemeContext = createContext<LabTheme | null>(null)

/**
 * Read the color scheme for agent faces.
 * @returns the provided scheme, else the document `data-theme`, else `light`.
 */
export function useLabTheme(): LabTheme {
  const provided = useContext(LabThemeContext)
  if (provided !== null) return provided
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

/** Body colors passed to the avatar library as palette data (they are not CSS). */
const AGENT_BODIES: Record<LabTheme, readonly string[]> = {
  dark: ['#c695ff', '#81aee8', '#00bebf', '#caa66a', '#b3a3d6', '#a4abba'],
  light: ['#874cc9', '#3d6da3', '#007778', '#846630', '#716392', '#6a7080'],
}

/** The six lab agents get fixed, distinct body colors; other names fall back to the hash. */
const FIXED_BODY: Record<string, number> = { Scout: 5, Atlas: 3, Ledger: 0, Quill: 2, Nova: 1, Echo: 4 }

const hash = (s: string): number => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h }

/**
 * Character and body color for an agent name, so one agent looks the same everywhere.
 * @param name - agent name.
 * @param theme - color scheme.
 * @returns the avatar definition and body color.
 */
export function botLook(name: string, theme: LabTheme) {
  const h = hash(name)
  const bodies = AGENT_BODIES[theme]
  return { def: examples[h % examples.length] as (typeof examples)[number], color: bodies[FIXED_BODY[name] ?? (h >> 3) % 6] as string }
}

/** Props of {@link Bot}. */
export interface BotProps {
  name: string
  state?: BotState | undefined
  /** Pixel box. */
  size: number
  /** Mount the animated renderer; otherwise a static SVG frame is rendered. */
  live?: boolean | undefined
  mood?: 'neutral' | 'happy' | undefined
  lookAt?: { x: number; y: number } | null | undefined
  /** Hold the pose without animating. */
  still?: boolean | undefined
}

/**
 * Render an agent face. `live` mounts the animated renderer (honors reduced motion) for the focused conversation,
 * peeks and the org chart; the default static frame is cheap enough for dense lists.
 * @param props - agent name, state, size and live mode.
 * @returns the decorative face element.
 */
export function Bot({ name, state = 'idle', size, live, mood = 'neutral', lookAt = null, still }: BotProps) {
  const theme = useLabTheme()
  const look = useMemo(() => botLook(name, theme), [name, theme])
  const host = useRef<HTMLSpanElement>(null)
  const mounted = useRef<MountedAvatar | null>(null)
  useEffect(() => {
    if (live !== true || host.current === null) return
    mounted.current = mountAvatar(host.current, { definition: look.def, color: look.color, state, mood, lookAt, ...(still === undefined ? {} : { still }), label: '', reducedMotion: 'system' })
    return () => { mounted.current?.destroy(); mounted.current = null }
    // Later state changes go through `update` below; remounting on each would restart the animation.
  }, [live, look])
  useEffect(() => {
    mounted.current?.update({ state, mood, lookAt, ...(still === undefined ? {} : { still }) })
  }, [state, mood, lookAt, still])
  const svg = useMemo(() => (live === true ? '' : renderAvatarSvg(look.def, { color: look.color, state, mood, size, time: 1.2, stateAge: 1.2, reducedMotion: true })), [live, look, state, mood, size])
  if (live === true) return <span ref={host} className={css.bot} style={{ width: size, height: size }} aria-hidden="true" />
  return <span className={css.bot} style={{ width: size, height: size }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
}
