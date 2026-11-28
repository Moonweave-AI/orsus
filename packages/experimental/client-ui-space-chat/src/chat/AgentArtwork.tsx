/** Agent artwork from open-bot-avatar: a cached static image for list rows, a live animated avatar for the open conversation. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { examples, renderAvatarSvg, type AvatarDefinition } from 'open-bot-avatar'
import { mountAvatar } from 'open-bot-avatar/dom'
import type { AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'

/** Body colors an agent can take; the choice is a pure function of the resident id. */
const BODY_COLORS = ['#ff6a1a', '#4f7cff', '#1fa971', '#c05ad6', '#e0457b', '#2aa7c9', '#d9a21b', '#7a6cf0'] as const

/** Identity of one agent's artwork: the same resident id always yields the same body and color. */
export interface AgentLook {
  readonly definition: AvatarDefinition
  readonly color: string
}

/**
 * Pick an agent's body and color from its resident id.
 * @param residentId - stable resident id.
 * @returns the definition and body color.
 */
export function agentLook(residentId: string): AgentLook {
  let hash = 5381
  for (const char of residentId) hash = ((hash << 5) + hash + (char.codePointAt(0) ?? 0)) | 0
  const index = Math.abs(hash)
  // The examples list is a non-empty constant, so both indexes resolve.
  return {
    definition: examples[index % examples.length] as AvatarDefinition,
    color: BODY_COLORS[(index >> 4) % BODY_COLORS.length] as string,
  }
}

const stills = new Map<string, string>()

/**
 * Static SVG of an agent as a data URI, rendered once per resident id.
 * @param residentId - stable resident id.
 * @returns a URI usable as an image source.
 */
export function stillSource(residentId: string): string {
  let source = stills.get(residentId)
  if (source === undefined) {
    const look = agentLook(residentId)
    source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderAvatarSvg(look.definition, { color: look.color, size: 64 }))}`
    stills.set(residentId, source)
  }
  return source
}

/**
 * Static artwork for list rows and message bylines.
 * @param props - the resident id.
 * @returns an image that is never animated.
 */
export function StillArtwork({ residentId }: { readonly residentId: string }): ReactNode {
  return <img src={stillSource(residentId)} alt="" draggable={false} width="100%" height="100%" />
}

/**
 * Animated artwork for the open conversation. It follows the browser's reduced-motion setting and falls back to the still
 * image where the browser cannot draw it.
 * @param props - the resident id and its current state.
 * @returns a host element the avatar draws into.
 */
export function LiveArtwork({ residentId, state }: { readonly residentId: string; readonly state: AgentAvatarState }): ReactNode {
  const host = useRef<HTMLSpanElement>(null)
  const mounted = useRef<ReturnType<typeof mountAvatar>>()
  const look = useMemo(() => agentLook(residentId), [residentId])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const node = host.current
    if (node === null) return
    try {
      mounted.current = mountAvatar(node, { definition: look.definition, color: look.color, state, reducedMotion: 'system', label: '' })
    } catch {
      // Without canvas or scene support the still image takes the avatar's place.
      mounted.current = undefined
      setFailed(true)
    }
    return () => {
      mounted.current?.destroy()
      mounted.current = undefined
    }
  }, [look])
  useEffect(() => { mounted.current?.update({ state }) }, [state])
  return <span ref={host} style={{ display: 'block', width: '100%', height: '100%' }}>{failed ? <StillArtwork residentId={residentId} /> : null}</span>
}
