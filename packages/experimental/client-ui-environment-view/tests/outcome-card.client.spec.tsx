// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { en } from '../src/client/locales.ts'
import { ComputerDoneStatus, OutcomeCard, outcomeOfAnswer, type OutcomeCardProps } from '../src/client/OutcomeCard.tsx'

afterEach(cleanup)

const ANSWER = '**Submitted HR-2291**\n\n- The page shows Submitted\n- Balance shows 10 days\n'

function card(doneTurns: readonly number[], text = ANSWER) {
  return render(
    <OutcomeCard
      turn={2}
      text={text}
      useDoneTurns={selector => selector(doneTurns)}
      t={((key: keyof typeof en) => en[key]) as OutcomeCardProps['t']}
    >
      <p>as written</p>
    </OutcomeCard>,
  )
}

describe('outcome card', () => {
  it('reads the first line as the headline and the list as what was checked', () => {
    expect(outcomeOfAnswer(ANSWER)).toEqual({
      headline: 'Submitted HR-2291', checks: ['The page shows Submitted', 'Balance shows 10 days'],
    })
    expect(outcomeOfAnswer('# Sent to Yuki')).toEqual({ headline: 'Sent to Yuki', checks: [] })
    expect(outcomeOfAnswer('Sent.\n\nAnd one more remark.')).toBeUndefined()
    expect(outcomeOfAnswer('  ')).toBeUndefined()
  })

  it('shows the card for a completed computer turn only', () => {
    card([2])
    expect(screen.getByRole('region', { name: en['control.done'] }).querySelectorAll('li')).toHaveLength(2)
    expect(screen.queryByText('as written')).toBeNull()
    cleanup()
    card([1])
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByText('as written')).not.toBeNull()
  })

  it('leaves a text that closes no finished turn as written', () => {
    render(
      <OutcomeCard turn={undefined} text={ANSWER} useDoneTurns={selector => selector([2])}
        t={((key: keyof typeof en) => en[key]) as OutcomeCardProps['t']}>
        <p>as written</p>
      </OutcomeCard>,
    )
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByText('as written')).not.toBeNull()
  })

  it('says Done in the header only once the task finished', () => {
    const header = (finished: boolean) => render(
      <ComputerDoneStatus useFinished={selector => selector(finished)} t={((key: keyof typeof en) => en[key]) as OutcomeCardProps['t']} />,
    ).container.textContent
    expect(header(true)).toBe(en['control.done'])
    cleanup()
    expect(header(false)).toBe('')
  })

  it('keeps the Markdown of an answer that says more than a result', () => {
    card([2], 'Sent.\n\nAnd one more remark.')
    expect(screen.getByText('as written')).not.toBeNull()
  })
})
