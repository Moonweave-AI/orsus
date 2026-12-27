// @vitest-environment jsdom
/** Member picker over humans and resident agents. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceMemberRef, SpaceResidentId } from '@moonweaveai/orsus-space/types'
import { en, zh } from '../src/client/locales.ts'
import { MemberAvatar } from '../src/member/MemberAvatar.tsx'
import { MemberPicker, type MemberOption } from '../src/member/MemberPicker.tsx'

afterEach(cleanup)

const human: SpaceMemberRef = { kind: 'human', principal: 'p1' }
const agent: SpaceMemberRef = { kind: 'agent', resident: 'r1' as SpaceResidentId }
const options: readonly MemberOption[] = [{ ref: human, name: 'Ada' }, { ref: agent, name: 'Reviewer' }]

function picker(value: readonly SpaceMemberRef[], multiple: boolean, locale: typeof en | typeof zh = en) {
  const onChange = vi.fn()
  render(<MemberPicker t={makeTranslate(locale)} options={options} value={value} multiple={multiple} onChange={onChange} />)
  return onChange
}

describe('MemberAvatar', () => {
  it('delegates to canonical ds/Avatar at 24px and syncs agent looks by stable id', async () => {
    const { container } = render(
      <>
        <MemberAvatar kind="human" name="Ada" />
        <MemberAvatar kind="human" name="" />
        <MemberAvatar kind="agent" name="Reviewer" agentId="res-v04" />
      </>,
    )
    const avatars = [...container.querySelectorAll('[data-kind]')]
    expect(avatars.map(node => node.getAttribute('data-kind'))).toEqual(['human', 'human', 'agent'])
    expect(avatars.map(node => node.getAttribute('data-size'))).toEqual(['24', '24', '24'])
    expect(avatars[0]?.textContent).toBe('A')
    expect(avatars[1]?.textContent).toBe('?')
    expect(avatars[2]?.querySelector('img')?.src).toContain('data:image/svg+xml')

    await act(async () => {
      kit.syncAgentLooks([{ id: 'res-v04', avatar: 'crown:coral' }])
      await Promise.resolve()
    })
    expect(avatars[2]?.getAttribute('data-kind')).toBe('agent')
    kit.setAgentLook('res-v04', undefined)
  })
})

describe('MemberPicker', () => {
  it('lists humans and agents with the same options and labels their kind', () => {
    picker([agent], true)
    const rows = screen.getAllByRole('button')
    expect(rows.map(row => row.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
    expect(rows[0]?.textContent).toContain(en['member.kind.human'])
    expect(rows[1]?.textContent).toContain(en['member.kind.agent'])
  })

  it('replaces the selection in single mode and clears a selected member', () => {
    const onChange = picker([human], false)
    fireEvent.click(screen.getByText('Reviewer'))
    expect(onChange).toHaveBeenLastCalledWith([agent])
    fireEvent.click(screen.getByText('Ada'))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('adds and removes members in multiple mode through native toggle buttons', () => {
    const onChange = picker([human], true)
    const [first, second] = screen.getAllByRole('button')
    fireEvent.click(second as HTMLElement)
    expect(onChange).toHaveBeenLastCalledWith([human, agent])
    fireEvent.click(first as HTMLElement)
    expect(onChange).toHaveBeenLastCalledWith([])
    fireEvent.keyDown(first as HTMLElement, { key: 'a' })
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('filters by name and says when nothing matches', () => {
    picker([], true, zh)
    const search = screen.getByLabelText(zh['member.search'])
    fireEvent.change(search, { target: { value: ' rev ' } })
    const members = () => screen.queryAllByRole('button').filter(button => button.hasAttribute('aria-pressed'))
    expect(members()).toHaveLength(1)
    expect(screen.getByRole('button', { name: zh['member.clearSearch'] })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(members()).toHaveLength(0)
    expect(screen.getByRole('status').textContent).toBe(zh['member.empty'])
  })
})
