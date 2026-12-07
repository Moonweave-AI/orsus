/** Small presentation atoms shared by the projects and tasks workbench: progress ring, status chip, and avatar stack. */
import type { ReactNode } from 'react'
import { StateDot } from '@moonweaveai/cantilune-client-ui-primitives'
import { Avatar } from './SpaceConversationIdentity.tsx'
import type { ParticipantAvatar, WorkTone } from './team-view.ts'
import css from './SpaceWorkVisuals.module.css'

const RING_RADIUS = 15

/**
 * Draw a circular completion indicator.
 * @param props.ratio - completion between zero and one, or null for an unmeasured ring drawn as an empty track.
 * @param props.tone - color family of the arc.
 * @param props.size - outer diameter in CSS pixels.
 * @param props.label - accessible name; omitted for a decorative ring beside its own text.
 * @param props.children - optional centered content.
 * @returns the ring element.
 */
export function ProgressRing({ ratio, tone, size = 36, label, children }: {
  readonly ratio: number | null
  readonly tone: WorkTone
  readonly size?: number
  readonly label?: string
  readonly children?: ReactNode
}) {
  const circumference = 2 * Math.PI * RING_RADIUS
  const filled = ratio === null ? 0 : circumference * ratio
  return <span className={css.ring} data-tone={tone} data-measured={ratio !== null} data-empty={filled === 0} style={{ '--ring-size': `${size}px` } as React.CSSProperties}
    {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}>
    <svg viewBox="0 0 36 36" focusable="false" aria-hidden="true">
      <circle className={css.track} cx="18" cy="18" r={RING_RADIUS} />
      <circle className={css.arc} cx="18" cy="18" r={RING_RADIUS} strokeDasharray={`${filled} ${circumference}`} />
    </svg>
    {children === undefined ? null : <span className={css.center}>{children}</span>}
  </span>
}

/**
 * Render a compact status capsule with a leading state mark.
 * @param props.tone - status tone.
 * @param props.children - localized status text.
 * @returns the chip element.
 */
export function StatusChip({ tone, children }: { readonly tone: WorkTone; readonly children: ReactNode }) {
  return <span className={css.chip} data-tone={tone}><StateDot state={tone} size={8} />{children}</span>
}

/**
 * Overlap up to a few participant avatars and summarize the remainder.
 * @param props.people - resolved participants in display order.
 * @param props.limit - number of avatars drawn before the overflow count.
 * @param props.label - accessible name listing the participants.
 * @returns the stack, or null when there are no participants.
 */
export function AvatarStack({ people, limit = 3, label }: {
  readonly people: readonly ParticipantAvatar[]
  readonly limit?: number
  readonly label: string
}) {
  if (people.length === 0) return null
  return <span className={css.stack} role="img" aria-label={label}>
    {people.slice(0, limit).map(person => <span className={css.stackItem} key={person.id}>
      <Avatar kind={person.kind} avatar={person.avatar} name={person.name} src={person.src} /></span>)}
    {people.length <= limit ? null : <span className={css.stackMore} aria-hidden="true">+{people.length - limit}</span>}
  </span>
}
