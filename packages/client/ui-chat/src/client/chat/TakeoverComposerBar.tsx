/** Calm inline composer bar shown while human takeover is active (`computer/takeover` active/started). */

import { Button,
  IconPauseOutlineRegular, IconPlayOutlineRegular, IconUserOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ComputerTakeoverState } from './computer-control-state.ts'
import css from './TakeoverComposerBar.module.css'

/** Injected state and controls for {@link TakeoverComposerBar}. */
export interface TakeoverComposerBarInjected {
  /** Hand control back to the agent so it can resume from the updated screen state. */
  readonly handBack: () => void
  /** Toggle whether the agent should remain paused until explicitly handed back. */
  readonly setStayPaused: (pinned: boolean) => void
  readonly hooks: {
    readonly takeover: {
      getSnapshot(): ComputerTakeoverState | null
      subscribe(listener: () => void): () => void
    }
  }
}

/** Props passed to {@link TakeoverComposerBar} through `conversation.input.dock`. */
export type TakeoverComposerBarProps =
  PropsRuntime<'conversation.input.dock'>
  & PropsLocale<'chat'>
  & InjectFace<TakeoverComposerBarInjected>

/**
 * Calm inline bar above the composer rendered whenever `computer/takeover` is active.
 * Offers `"Hand back"` and `"Stay paused"` controls without shifting layout aggressively.
 * @param props - Reactive takeover hook, control callbacks, and chat translator.
 * @returns The takeover bar or `null` when takeover is inactive.
 */
export function TakeoverComposerBar({ handBack, setStayPaused, useTakeover, t }: TakeoverComposerBarProps) {
  const takeover = useTakeover(state => state)
  // A sign-in handoff is asked by the Environment view's card.
  if (takeover === null || takeover.reason === 'signin') return null

  const failed = takeover.handBack === 'failed'
  const hint = failed ? t('takeover.handBackFailed')
    : takeover.pinned ? t('takeover.hint.pinned') : t('takeover.hint.default')

  return (
    <div className={css.inset}>
      <div
        className={css.bar}
        role="status"
        aria-label={t('takeover.aria')}
        data-computer-takeover-bar
        data-takeover-target={takeover.target}
        data-takeover-pinned={takeover.pinned ? 'true' : 'false'}
      >
        <div className={css.lead}>
          <span className={css.icon} aria-hidden="true">
            <IconUserOutlineRegular size={14} />
          </span>
          <div className={css.copy}>
            <span className={css.title}>{t('takeover.inControl')}</span>
            <span className={css.hint} role={failed ? 'alert' : undefined} data-failed={failed || undefined}>{hint}</span>
          </div>
        </div>

        <div className={css.actions}>
          <Button variant="secondary" size="sm" icon={<IconPlayOutlineRegular size={14} aria-hidden="true" />}
            data-takeover-hand-back
            disabled={takeover.handBack === 'pending'}
            onClick={handBack}
          >
            <span>{t('takeover.action.handBack')}</span>
          </Button>
          <Button variant="ghost" size="sm" icon={<IconPauseOutlineRegular size={14} aria-hidden="true" />}
            aria-pressed={takeover.pinned}
            data-takeover-stay-paused
            onClick={() => { setStayPaused(!takeover.pinned) }}
          >
            <span>{takeover.pinned ? t('takeover.action.autoResume') : t('takeover.action.stayPaused')}</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
