import { useState } from 'react'
import { ActivityGlyph, type AgentActivityKind } from './ActivityGlyph.tsx'
import css from './StepList.module.css'

/** Words of the control that shows a step's picture large and small again. */
export interface StepPictureLabels {
  readonly show: string
  readonly hide: string
}

/** One finished step of an agent on a computer, already worded by its owner. */
export interface StepListItem {
  readonly id: string | number
  /** Epoch milliseconds, shown as local wall-clock time. */
  readonly at: number
  readonly kind: AgentActivityKind
  readonly text: string
  readonly picture?: string | undefined
}

/**
 * A step's small picture; click shows it across its container.
 * @param props - image source and the two labels of the control.
 * @returns the picture button.
 */
export function StepPicture({ src, labels }: { readonly src: string; readonly labels: StepPictureLabels }) {
  const [large, setLarge] = useState(false)
  const label = large ? labels.hide : labels.show
  return (
    <button type="button" className={css.picture} data-large={large || undefined} aria-expanded={large}
      aria-label={label} title={label} onClick={() => { setLarge(!large) }}>
      <img src={src} alt="" />
    </button>
  )
}

/**
 * The step list shared by the screen bar and the view of an agent's computer.
 * @param props - steps newest first, the list's accessible name, and picture labels when steps carry pictures.
 * @returns a scrolling ordered list.
 */
export function StepList({ steps, label, pictureLabels }: {
  readonly steps: readonly StepListItem[]
  readonly label: string
  readonly pictureLabels?: StepPictureLabels | undefined
}) {
  return (
    <ol className={css.list} aria-label={label}>
      {steps.map(step => (
        <li key={step.id}>
          <ActivityGlyph kind={step.kind} size={13} still />
          <span>
            {step.text}
            {step.picture !== undefined && pictureLabels !== undefined
              && <StepPicture src={step.picture} labels={pictureLabels} />}
          </span>
          <time className={css.time} dateTime={new Date(step.at).toISOString()}>{new Date(step.at).toTimeString().slice(0, 8)}</time>
        </li>
      ))}
    </ol>
  )
}
