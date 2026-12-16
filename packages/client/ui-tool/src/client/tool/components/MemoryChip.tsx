/** Quiet inline Memory chip deep-linking to Memory Studio from settled recall/remember results. */

import type { KeyboardEvent, MouseEvent } from 'react'
import {
  IconDatabaseOutlineRegular, IconRightUpOutlineRegular, IconSparkleRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import {
  memoryChipTarget, type MemoryChipModel, type MemoryChipNavigationTarget,
} from '../models/memory-chip-model.ts'
import css from './MemoryChip.module.css'

/** Props for {@link MemoryChip}. */
export interface MemoryChipProps {
  /** Pure chip model derived from persisted tool result metadata. */
  readonly model: MemoryChipModel
  /** Localized memory tool translator. */
  readonly tm: TranslateNS<'toolMemory'>
  /** Invoked with the target fact id(s) when the user activates the chip. */
  readonly onOpen: (target: MemoryChipNavigationTarget) => void
}

function formatChipLabel(model: MemoryChipModel, tm: TranslateNS<'toolMemory'>): string {
  if (model.kind === 'recall') {
    return model.count === 1
      ? tm('chip.recalledOne')
      : tm('chip.recalled', { count: model.count })
  }
  return model.shortText === ''
    ? tm('chip.rememberedFallback')
    : tm('chip.remembered', { text: model.shortText })
}

/**
 * Quiet, non-intrusive inline chip for `memory_recall` and `memory_remember` results.
 * Activating the chip deep-links directly to Memory Studio focused on the referenced fact(s).
 * @param props - Chip model, translator, and navigation callback.
 * @returns Inline memory chip container.
 */
export function MemoryChip({ model, tm, onOpen }: MemoryChipProps) {
  const label = formatChipLabel(model, tm)
  const target = memoryChipTarget(model)

  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    onOpen(target)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }

  return (
    <div className={css.wrap} data-memory-chip-container>
      <button
        type="button"
        className={css.chip}
        data-memory-chip={model.kind}
        data-memory-fact-id={target.factId}
        data-memory-fact-ids={target.factIds.join(',')}
        aria-label={tm('chip.openMemoryAria', { label })}
        title={label}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
      >
        <span className={css.icon} aria-hidden="true">
          {model.kind === 'recall'
            ? <IconDatabaseOutlineRegular size={12} />
            : <IconSparkleRegular size={12} />}
        </span>
        <span className={css.label}>{label}</span>
        <span className={css.arrow} aria-hidden="true">
          <IconRightUpOutlineRegular size={11} />
        </span>
      </button>
    </div>
  )
}
